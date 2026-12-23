// ============================================================================
// Grimmory MCP Server — Shared tool plumbing
// ============================================================================

import type {
  McpServer,
  RegisteredTool,
  StandardSchemaWithJSON,
  ToolAnnotations,
  ToolCallback,
} from '@modelcontextprotocol/server';
import { checkToken, CONFIRM_ARGUMENT, issueToken } from '../confirmation.js';
import { CONFIRM_ABOVE, CONFIRM_TTL_MS, MAX_PAGE_SIZE, READ_ONLY_ENV } from '../constants.js';
import { allows, PERMISSION_LABELS, type Account, type Permission } from '../permissions.js';
import {
  apiPath,
  ConfigurationError,
  type ApiResponse,
  type GrimmoryClient,
  type SseResult,
} from '../services/grimmory-client.js';
import { bookTitle, type Extras, type FormattedResponse, type ResponseFormat, type ResponseFormatter } from '../services/response-formatter.js';
import type { AppSettingsSubset, Book, BookFile, BrowsePage } from '../types.js';
import { andList, mapWithLimit } from '../utils.js';
import { libraryPath, pathsInCommon } from '../naming-pattern.js';

// ---------------------------------------------------------------------------
// Turning tools off
// ---------------------------------------------------------------------------

/** How a tool module describes a tool. */
export interface ToolConfig<InputArgs extends StandardSchemaWithJSON | undefined> {
  title?: string;
  description: string;
  inputSchema?: InputArgs;
  /** The structured content of the tool's answers, which the SDK checks every answer against. */
  outputSchema: StandardSchemaWithJSON;
  annotations?: ToolAnnotations;
  /**
   * The Grimmory permission the tool needs, or the permissions it needs all of; admins have every permission. Left
   * out when any account may use the tool. The tool's description gets a sentence that names them.
   */
  permission?: Permission | readonly Permission[];
}

/** What the tool modules register their tools with. */
export interface ToolServer {
  registerTool<InputArgs extends StandardSchemaWithJSON | undefined = undefined>(
    name: string,
    config: ToolConfig<InputArgs>,
    callback: ToolCallback<InputArgs>,
  ): RegisteredTool;
}

/** Which tools stay off. Every tool is on unless it is named here or GRIMMORY_MCP_READ_ONLY leaves it out. */
export interface ToolSelection {
  /** Leave only the tools annotated read-only: every tool that changes something is off. */
  readOnly?: boolean;
  /** Full tool names, with the `grimmory_` prefix, to turn off. */
  disabled?: ReadonlySet<string>;
}

/** A ToolServer that also records what was registered, and turns tools on and off for the account. */
export interface GatedToolServer extends ToolServer {
  /** Every registered tool name, in order. */
  readonly registered: string[];
  /** The registered names that are off: named in GRIMMORY_MCP_DISABLE_TOOLS, or writes under GRIMMORY_MCP_READ_ONLY. */
  readonly disabled: string[];
  /** The permissions each tool needs all of, by name; the tools any account may use are not in it. */
  readonly permissions: ReadonlyMap<string, readonly Permission[]>;
  /** The registered names that are off because the account lacks their permission. */
  readonly unpermitted: string[];
  /**
   * Turn off the tools whose permission the account lacks, and turn on the others that the settings leave on.
   * Without an account every tool is on, as far as the settings allow. Tells the client when its list changed.
   */
  applyAccount(account: Account | undefined): void;
}

/** The sentence a tool's description ends with when the tool needs permissions. */
export function permissionSentence(permissions: readonly Permission[]): string {
  if (permissions.includes('admin')) return 'Admins only.';
  const labels = permissions.map((permission) => `"${PERMISSION_LABELS[permission]}"`);
  return labels.length === 1 ? `Needs the ${labels[0]} permission or admin.` : `Needs the ${andList(labels)} permissions, or admin.`;
}

/**
 * Read a list of tool names such as GRIMMORY_MCP_DISABLE_TOOLS: separated by commas, semicolons or spaces, in any
 * case, with or without the `grimmory_` prefix. Returns the full names; whether a tool of that name exists is checked
 * once the tools are registered.
 */
export function parseToolNames(raw: string | undefined): Set<string> {
  const names = new Set<string>();
  for (const token of (raw ?? '').split(/[\s,;]+/)) {
    const name = token.trim().toLowerCase();
    if (!name) continue;
    names.add(name.startsWith('grimmory_') ? name : `grimmory_${name}`);
  }
  return names;
}

/**
 * Read GRIMMORY_MCP_READ_ONLY: true, 1, yes or on, and false, 0, no or off, in any case. Unset or empty is false.
 * Any other value is an error, so that a misspelt "true" does not leave the write tools on.
 */
export function parseReadOnly(raw: string | undefined): boolean {
  const value = (raw ?? '').trim().toLowerCase();
  if (['', 'false', '0', 'no', 'off'].includes(value)) return false;
  if (['true', '1', 'yes', 'on'].includes(value)) return true;
  throw new ConfigurationError(`${READ_ONLY_ENV} must be true or false, not "${raw}".`);
}

/**
 * Wrap the server so that tools left out by the selection are registered disabled: they then do not appear in
 * tools/list and cannot be called. applyAccount does the same for the tools the account lacks the permission for.
 */
export function createToolServer(server: McpServer, selection: ToolSelection = {}): GatedToolServer {
  const register = server.registerTool.bind(server) as (...args: unknown[]) => RegisteredTool;
  const registered: string[] = [];
  const disabled: string[] = [];
  const permissions = new Map<string, readonly Permission[]>();
  const unpermitted: string[] = [];
  const tools = new Map<string, RegisteredTool>();
  const registerTool = ((name: string, config: ToolConfig<StandardSchemaWithJSON | undefined>, callback: unknown) => {
    const { permission, ...rest } = config;
    const needed: readonly Permission[] = permission === undefined ? [] : typeof permission === 'string' ? [permission] : permission;
    const description = needed.length > 0 ? `${rest.description} ${permissionSentence(needed)}` : rest.description;
    const tool = register(name, { ...rest, description }, callback);
    registered.push(name);
    tools.set(name, tool);
    if (needed.length > 0) permissions.set(name, needed);
    const changesSomething = config.annotations?.readOnlyHint !== true;
    if (selection.disabled?.has(name) || (selection.readOnly && changesSomething)) {
      tool.disable();
      disabled.push(name);
    }
    return tool;
  }) as ToolServer['registerTool'];

  const applyAccount = (account: Account | undefined) => {
    let changed = false;
    unpermitted.length = 0;
    for (const [name, tool] of tools) {
      if (disabled.includes(name)) continue;
      const needed = permissions.get(name) ?? [];
      const permitted = account === undefined || needed.every((permission) => allows(account, permission));
      if (!permitted) unpermitted.push(name);
      // Set directly, so that the client hears of the change once and not once per tool.
      if (tool.enabled !== permitted) {
        tool.enabled = permitted;
        changed = true;
      }
    }
    if (changed) server.sendToolListChanged();
  };
  return { registerTool, registered, disabled, permissions, unpermitted, applyAccount };
}

// ---------------------------------------------------------------------------
// Annotations
// ---------------------------------------------------------------------------

export const READ_ONLY: ToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

/** A read that makes Grimmory call an outside service. */
export const READ_ONLY_EXTERNAL: ToolAnnotations = { ...READ_ONLY, openWorldHint: true };

export function writeHints(options: { destructive: boolean; idempotent: boolean; external?: boolean }): ToolAnnotations {
  return {
    readOnlyHint: false,
    destructiveHint: options.destructive,
    idempotentHint: options.idempotent,
    openWorldHint: options.external ?? false,
  };
}

/** Appended to every write tool's description. */
export const RETRY_NOTE =
  'If the call is cancelled or times out, Grimmory may already have applied the change: read the item again before retrying.';

// ---------------------------------------------------------------------------
// Progress
// ---------------------------------------------------------------------------

/** The part of a tool call's context that progress needs. */
export interface ProgressContext {
  mcpReq: {
    _meta?: { progressToken?: string | number };
    notify(notification: { method: string; params?: Record<string, unknown> }): Promise<void>;
  };
}

/**
 * The progress of a tool call, sent only when the client asked for it with a progress token. Each step counts one;
 * `total`, when known, is the number of steps in all, and may be raised as the call learns more.
 */
export class Progress {
  private done = 0;

  constructor(
    private readonly ctx: ProgressContext,
    public total?: number,
  ) {}

  /** Count one more step done, with what it was. */
  step(message?: string): void {
    this.done += 1;
    const progressToken = this.ctx.mcpReq._meta?.progressToken;
    if (progressToken === undefined) return;
    const total = this.total !== undefined && this.total >= this.done ? this.total : undefined;
    this.ctx.mcpReq
      .notify({
        method: 'notifications/progress',
        params: { progressToken, progress: this.done, ...(total !== undefined ? { total } : {}), ...(message ? { message } : {}) },
      })
      // A client that has gone away misses the progress; the call itself goes on.
      .catch(() => undefined);
  }
}

// ---------------------------------------------------------------------------
// Reading books
// ---------------------------------------------------------------------------

/** Read books by ID, five at a time. IDs that are missing or that the account cannot see are listed apart. */
export async function readBooks(
  client: GrimmoryClient,
  bookIds: readonly number[],
  signal: AbortSignal,
  progress?: Progress,
  options: { withDescription?: boolean } = {},
): Promise<{ books: Book[]; missing: number[]; failed: Extract<ApiResponse<Book>, { success: false }> | undefined }> {
  const query = options.withDescription ? { withDescription: true } : undefined;
  const reads = await mapWithLimit(bookIds, 5, async (id) => {
    const read = await client.get<Book>(apiPath`books/${id}`, query, { signal });
    progress?.step(`Read ${read.success ? `"${bookTitle({ ...read.data, id })}"` : `book ${id}`}`);
    return read;
  });
  const books: Book[] = [];
  const missing: number[] = [];
  let failed: Extract<ApiResponse<Book>, { success: false }> | undefined;
  reads.forEach((read, index) => {
    const id = bookIds[index]!;
    if (read.success) books.push({ ...read.data, id: read.data?.id ?? id });
    else if (read.kind === 'http' && (read.status === 404 || read.status === 403)) missing.push(id);
    else failed ??= read;
  });
  return { books, missing, failed };
}

// ---------------------------------------------------------------------------
// Confirming large writes
// ---------------------------------------------------------------------------

const TOKEN_MINUTES = CONFIRM_TTL_MS / 60_000;

const confirmSteps = (the: string) =>
  `${the} first call changes nothing: it answers with what would change and a token. Show that to the user, and only ` +
  `once they agree make the same call again with the token as ${CONFIRM_ARGUMENT}, within ${TOKEN_MINUTES} minutes.`;

/** The description sentence of a tool that always answers its first call with a preview. */
export const CONFIRM_NOTE = confirmSteps('The');

/** The description sentence of a tool that answers with a preview in some cases: "With …" or "When …". */
export function confirmWhenNote(when: string): string {
  return `${when}, ${confirmSteps('the')}`;
}

/** The description sentence of a tool that answers with a preview when it would change more than CONFIRM_ABOVE items. */
export function confirmAboveNote(items: string): string {
  return confirmWhenNote(`With more than ${CONFIRM_ABOVE} ${items}`);
}

/** A preview's note while Grimmory's "Auto-Move Files on Metadata Update" is on. */
export const PREVIEW_MOVES_NOTE = 'Auto-move is on: Grimmory may then move and rename the files of these books.';

/** Whether a write to this many items answers with a preview first. */
export function isLarge(items: readonly unknown[]): boolean {
  return items.length > CONFIRM_ABOVE;
}

/** What a preview shows. */
export interface PreviewContent {
  /** What the call would change, in one or two sentences. */
  change: string;
  /** The books, authors or values it would change. */
  items?: string[];
  note?: string;
}

export interface Confirmation {
  /** Set when the call gives a token that does not confirm it: the tool answers with this and changes nothing. */
  refusal?: FormattedResponse;
  /** Whether a token confirms the call. */
  confirmed: boolean;
  /** The answer to a call that is not confirmed yet: what it would change, and the token that confirms it. */
  preview(content: PreviewContent): FormattedResponse;
}

const AGAIN = `Make the call again without ${CONFIRM_ARGUMENT} for a new preview.`;
const TOKEN_REFUSALS = {
  invalid: `The ${CONFIRM_ARGUMENT} token was not issued by this server, or the server has restarted since; nothing was changed. ${AGAIN}`,
  expired: `The ${CONFIRM_ARGUMENT} token has expired (a token is valid for ${TOKEN_MINUTES} minutes); nothing was changed. ${AGAIN}`,
  'other-call': `The ${CONFIRM_ARGUMENT} token was issued for other arguments; nothing was changed. A token confirms only the exact call it was issued for. ${AGAIN}`,
  'other-caller': `The ${CONFIRM_ARGUMENT} token was issued to another client or account; nothing was changed. A token confirms only calls of the client and account it was issued to. ${AGAIN}`,
};

/** Read the confirmation of a write that may answer with a preview first. */
export function confirmation(
  formatter: ResponseFormatter,
  tool: string,
  args: Record<string, unknown> & { confirm?: string; response_format?: ResponseFormat },
): Confirmation {
  const preview = (content: PreviewContent): FormattedResponse => {
    const { token, expires } = issueToken(tool, args);
    const until = new Date(expires).toISOString();
    const next = `To make the change, call ${tool} again with the same arguments and ${CONFIRM_ARGUMENT} set to this token, before ${until}.`;
    const summary = {
      changed: false,
      preview: content.change,
      ...(content.items ? { items: content.items } : {}),
      ...(content.note ? { note: content.note } : {}),
      [CONFIRM_ARGUMENT]: token,
      expires: until,
      next,
    };
    return formatter.format(summary, args.response_format ?? 'json', {
      markdown: () =>
        [
          `Nothing was changed yet. ${content.change}`,
          content.items?.length ? content.items.map((item) => `- ${item}`).join('\n') : undefined,
          content.note,
          `To make the change, call ${tool} again with the same arguments and ${CONFIRM_ARGUMENT}: "${token}", before ${until}.`,
        ]
          .filter(Boolean)
          .join('\n\n'),
    });
  };
  if (args.confirm === undefined) return { confirmed: false, preview };
  const check = checkToken(tool, args, args.confirm);
  if (check === 'valid') return { confirmed: true, preview };
  return { confirmed: false, refusal: formatter.formatError(TOKEN_REFUSALS[check]), preview };
}

/**
 * The facet parameter of Grimmory's book list and statistics, such as ["author:Austen, Jane"]. Grimmory v3.6.0 splits a
 * lone facet at its commas, and v3.7.0 still does for the library statistics, so a single facet is sent twice; where
 * Grimmory takes it whole, the second copy changes nothing.
 */
export function facetParam(facets: readonly string[]): string[] | undefined {
  if (facets.length === 0) return undefined;
  return facets.length === 1 ? [facets[0]!, facets[0]!] : [...facets];
}

/** The books that a call selects, for the book list, its facets or a statistic. */
export interface BookSelection {
  libraryId?: number | undefined;
  search?: string | undefined;
  facets?: string[] | undefined;
}

/** Grimmory's parameters for a selection of books: the library is one more facet. */
export function selectionParams(selection: BookSelection) {
  const facets = [...(selection.libraryId === undefined ? [] : [`library:${selection.libraryId}`]), ...(selection.facets ?? [])];
  return { facet: facetParam(facets), query: selection.search };
}

/** 'For library 3, the search "holmes" and the facets "genre:Poetry", "-read_status:READ".', or undefined for all books. */
export function selectionNote(selection: BookSelection): string | undefined {
  const parts = [
    selection.libraryId === undefined ? undefined : `library ${selection.libraryId}`,
    selection.search === undefined ? undefined : `the search "${selection.search}"`,
    selection.facets?.length ? `the facet${selection.facets.length === 1 ? '' : 's'} ${selection.facets.map((facet) => `"${facet}"`).join(', ')}` : undefined,
  ].filter((part): part is string => part !== undefined);
  return parts.length > 0 ? `For ${andList(parts)}.` : undefined;
}

/**
 * How many books this account can see, in all or with one facet of Grimmory's book list, such as "library:3".
 * Undefined when the list cannot be read.
 */
export async function countBooks(client: GrimmoryClient, signal: AbortSignal, facet?: string): Promise<number | undefined> {
  const page = await client.get<BrowsePage<Book>>(
    'books/page',
    { page: 0, size: 1, facet: facetParam(facet === undefined ? [] : [facet]) },
    { signal },
  );
  return page.success ? page.data?.page?.totalElements : undefined;
}

/**
 * Every book this account can see with these facets of Grimmory's book list, such as "library:3" and "file_type:CBX",
 * as the list gives them. Undefined when a page cannot be read. `onPage` is called after each page.
 */
export async function listBooks(
  client: GrimmoryClient,
  facets: readonly string[],
  signal: AbortSignal,
  onPage?: () => void,
): Promise<Book[] | undefined> {
  const books: Book[] = [];
  for (let page = 0; ; page++) {
    // Sending `sort` makes Grimmory page in a defined order.
    const list = await client.get<BrowsePage<Book>>(
      'books/page',
      { page, size: MAX_PAGE_SIZE, sort: 'addedOn', facet: facetParam(facets) },
      { signal },
    );
    if (!list.success) return undefined;
    onPage?.();
    books.push(...asArray(list.data?.content));
    if (page + 1 >= (list.data?.page?.totalPages ?? 1)) return books;
  }
}

/** A function that calls `load` the first time and gives its result every time. */
export function once<T>(load: () => Promise<T>): () => Promise<T> {
  let result: Promise<T> | undefined;
  return () => (result ??= load());
}

/** "1 book", "3 books". */
export function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

/** Turn a failed API call into a tool error, with a hint for common statuses. */
export function failure(
  formatter: ResponseFormatter,
  result: Extract<ApiResponse<unknown>, { success: false }>,
  hints: { notFound?: string; forbidden?: string; badRequest?: string } = {},
): FormattedResponse {
  let message = result.error;
  // Only Grimmory's answer to the request itself; a refused sign-in has a status too.
  if (result.kind === 'http') {
    if (result.status === 404 && hints.notFound) message = `${hints.notFound} (${result.error})`;
    if (result.status === 403 && hints.forbidden) message = `${hints.forbidden} (${result.error})`;
    if (result.status === 400 && hints.badRequest) message = `${hints.badRequest} (${result.error})`;
  }
  return formatter.formatError(message);
}

/**
 * Read the book that a write names before writing, so that a wrong ID, or a book outside the account's libraries,
 * is refused before anything changes. Gives the book, or the answer that refuses the write.
 */
export async function readBookFirst(
  client: GrimmoryClient,
  formatter: ResponseFormatter,
  bookId: number,
  signal: AbortSignal,
): Promise<{ ok: true; book: Book } | { ok: false; response: FormattedResponse }> {
  const read = await client.get<Book>(apiPath`books/${bookId}`, undefined, { signal });
  if (read.success) return { ok: true, book: { ...read.data, id: read.data?.id ?? bookId } };
  const status = read.kind === 'http' ? read.status : undefined;
  const reason =
    status === 404
      ? `No book with ID ${bookId}`
      : status === 403
        ? `Book ${bookId} is not in a library assigned to this account`
        : `Book ${bookId} could not be read first`;
  return { ok: false, response: formatter.formatError(`${reason}; nothing was changed. ${read.error}`) };
}

/** A note for an event stream that ended early, or undefined when it ended normally. */
export function cutShortNote(result: SseResult<unknown>, what: string): string | undefined {
  if (result.complete) return undefined;
  if (result.endedBy === 'error') return `The connection to Grimmory broke off; these are the ${what} received so far.`;
  if (result.endedBy === 'aborted') return `The request was cancelled; these are the ${what} received so far.`;
  return `The search was cut short by the time limit; these are the ${what} received so far.`;
}

/** Format a list of items: `null` or a missing body means an empty list. */
export function asArray<T>(data: T[] | null | undefined): T[] {
  return Array.isArray(data) ? data : [];
}

// ---------------------------------------------------------------------------
// Book files: the CBX guard and the moves of auto-move
// ---------------------------------------------------------------------------

const AUTO_MOVE_SETTING = '"Auto-Move Files on Metadata Update"';

/** What Grimmory does with "Auto-Move Files on Metadata Update" on, for the descriptions of the tools it affects. */
export const AUTO_MOVE_NOTE =
  'With "Auto-Move Files on Metadata Update" on, Grimmory then moves and renames the book files to the ' +
  "library's naming pattern, for example into the folder of a new author, and replaces a file that already sits " +
  'at a new path: two books that lead to the same path end up as one file.';
const CBX_SETTING = '"Write Metadata to CBX" in the Metadata Persistence settings';

/**
 * Whether Grimmory v3.6.0 rebuilds this book's file as a .cbz file when it writes metadata into it. With "Write
 * Metadata to CBX" on, it writes a .cbr or .cb7 comic as a .cbz file of the same name, replacing any file already
 * there, and deletes the original, whatever its CBR/CB7 conversion setting says.
 */
export function convertsToCbz(book: Book | undefined): boolean {
  const file = book?.primaryFile;
  const extension = (file?.fileName?.match(/\.([^./\\]+)$/)?.[1] ?? file?.extension)?.toLowerCase();
  if (extension === undefined) return file?.bookType === 'CBX';
  return extension === 'cbr' || extension === 'cb7';
}

/** What Grimmory does to book files after a metadata change, or why the change may not go ahead. */
export type FileSettingsCheck =
  | { ok: false; refusal: string }
  | {
      ok: true;
      /** "Auto-Move Files on Metadata Update": on, off, or undefined when Grimmory's answer does not say. */
      autoMove: boolean | undefined;
      /** The default naming pattern, for libraries without one of their own. */
      uploadPattern: string | null | undefined;
      /** "Write Metadata to CBX" is on, and none of the books the check was given is a .cbr or .cb7 comic. */
      writesComics: boolean;
      /** Whether Grimmory writes into the files of each format, and up to which size. */
      fileWrites: FileWriteSettings | undefined;
    };

/** "Save to Original File" of Grimmory's Metadata Persistence settings, per format. */
export type FileWriteSettings = NonNullable<NonNullable<AppSettingsSubset['metadataPersistenceSettings']>['saveToOriginalFile']>;

/**
 * The books whose files a change writes into, or a function that lists them, which is called only while Grimmory
 * writes into comics and gives undefined when they cannot be listed.
 */
export type ChangedBooks = readonly Book[] | (() => Promise<readonly Book[] | undefined>);

/**
 * Check Grimmory's file settings before a metadata change that it may write into book files.
 *
 * - "Write Metadata to CBX" rebuilds .cbr and .cb7 comics as .cbz files (see convertsToCbz): refused.
 * - "Auto-Move Files on Metadata Update" moves and renames the book's files to the library's naming pattern
 *   afterwards. The change goes ahead; the tool tells which files moved (see fileMoves and movesNote). The move
 *   replaces any file already at the new path.
 *
 * The settings response holds secrets for admins: only these flags are read and nothing of it is returned to the
 * model.
 *
 * @param books The books whose files the change writes into, or a function that lists them.
 */
export async function checkFileSettings(
  client: GrimmoryClient,
  signal: AbortSignal | undefined,
  books: ChangedBooks,
): Promise<FileSettingsCheck> {
  const result = await client.get<AppSettingsSubset>('settings', undefined, { signal });
  if (!result.success) {
    return {
      ok: false,
      refusal:
        'This change could convert comics, so this server first reads what Grimmory does to book files after ' +
        `metadata changes. That failed: ${result.error}. Nothing was changed.`,
    };
  }
  const settings = result.data?.metadataPersistenceSettings;
  const move = settings?.moveFilesToLibraryPattern;
  const autoMove = typeof move === 'boolean' ? move : undefined;
  const uploadPattern = result.data?.uploadPattern;
  const fileWrites = settings?.saveToOriginalFile ?? undefined;

  // Grimmory treats a missing setting as off.
  if (settings?.saveToOriginalFile?.cbx?.enabled !== true) return { ok: true, autoMove, uploadPattern, writesComics: false, fileWrites };
  const listed = typeof books === 'function' ? await books() : books;
  if (!listed) {
    return {
      ok: false,
      refusal:
        `Refused: ${CBX_SETTING} is on, and the books this change writes into could not be listed and read to ` +
        'check them first. Grimmory rebuilds a .cbr or .cb7 comic as a .cbz file of the same name when it ' +
        'writes metadata into it, replacing any file already there, and deletes the original. Nothing was changed. ' +
        'Call this tool again, or turn the setting off first.',
    };
  }
  const comics = listed.filter(convertsToCbz);
  if (comics.length === 0) return { ok: true, autoMove, uploadPattern, writesComics: true, fileWrites };
  const which = comics.map((book) => `book ${book.id}`).join(', ');
  return {
    ok: false,
    refusal:
      `Refused: ${CBX_SETTING} is on, and ${which} ${comics.length === 1 ? 'is a .cbr or .cb7 comic' : 'are .cbr or .cb7 comics'}. ` +
      'Grimmory would rebuild such a file as a .cbz file of the same name, replacing any file already ' +
      'there, and delete the original. Nothing was changed. Make this change in Grimmory itself, or turn the ' +
      'setting off and call this tool again.',
  };
}

/** Every file of a book that Grimmory moves with it: the book file, other formats and supplementary files. */
export function bookFiles(book: Book): BookFile[] {
  return [book.primaryFile, ...(book.alternativeFormats ?? []), ...(book.supplementaryFiles ?? [])].filter(
    (file): file is BookFile => file !== undefined,
  );
}

/** A file whose path changed between two reads of its book. */
export interface FileMove {
  bookId: number;
  from: string;
  to: string;
}

/**
 * Compare the files of books read before and after a change. Files are matched by their ID; the book file also by
 * its role, in case Grimmory's answer leaves out the ID.
 */
export function fileMoves(before: readonly Book[], after: readonly Book[]): FileMove[] {
  const moves: FileMove[] = [];
  for (const old of before) {
    const now = after.find((book) => book.id === old.id);
    if (old.id === undefined || !now) continue;
    for (const { from, to } of filePaths(old, now)) if (from !== to) moves.push({ bookId: old.id, from, to });
  }
  return moves;
}

/**
 * The paths inside the library folder of each file of a book, as two reads of it give them. Files are matched by their
 * ID; the book file also by its role, in case Grimmory's answer leaves out the ID. Files without a match are left out.
 */
export function filePaths(old: Book, now: Book): { from: string; to: string }[] {
  const nowFiles = bookFiles(now);
  return bookFiles(old).flatMap((file) => {
    const match =
      file.id !== undefined ? nowFiles.find((candidate) => candidate.id === file.id) : file === old.primaryFile ? now.primaryFile : undefined;
    const from = libraryPath(file);
    const to = match && libraryPath(match);
    return from && to ? [{ from, to }] : [];
  });
}

/** Paths that more than one of these books point at, as Grimmory leaves them when a move replaced a file. */
export function sharedPaths(books: readonly Book[]): { path: string; bookIds: number[] }[] {
  return pathsInCommon(
    books.flatMap((book) =>
      book.id === undefined || book.libraryId === undefined
        ? []
        : bookFiles(book).flatMap((file) => {
            const path = libraryPath(file);
            return path ? [{ bookId: book.id!, libraryId: book.libraryId!, path }] : [];
          }),
    ),
  );
}

/**
 * What to tell the user about the files of a change, after it was made: the files Grimmory moved (`movedFiles`), books
 * that now share a file (`sharedPaths`), and books whose files could not be read again (`notReadAgain`).
 */
export function movesExtras(
  autoMove: boolean | undefined,
  moves: readonly FileMove[],
  after: readonly Book[],
  unread: readonly number[] = [],
): Extras {
  const fields: Record<string, unknown> = {};
  const notes: string[] = [];
  const markdown: string[] = [];
  const setting = autoMove === true ? ` (${AUTO_MOVE_SETTING} is on)` : '';
  if (moves.length > 0) {
    fields.movedFiles = moves;
    notes.push(`Grimmory moved the files in movedFiles to the library's naming pattern${setting}.`);
    markdown.push(
      [
        `Grimmory moved ${moves.length === 1 ? 'this file' : `these ${moves.length} files`} to the library's naming pattern${setting}:`,
        ...moves.map((move) => `- book ${move.bookId}: \`${move.from}\` → \`${move.to}\``),
      ].join('\n'),
    );
  } else if (autoMove === true && unread.length === 0) {
    const none = `${AUTO_MOVE_SETTING} is on; Grimmory moved no file, as the paths already follow the naming pattern.`;
    notes.push(none);
    markdown.push(none);
  }
  const shared = sharedPaths(after);
  if (shared.length > 0) fields.sharedPaths = shared;
  for (const entry of shared) {
    const lost =
      `Books ${andList(entry.bookIds)} now point at the same file, \`${entry.path}\`: Grimmory ` +
      'replaced the file of one with another. Restore the lost file from a backup, and give the books metadata ' +
      'that leads to different paths.';
    notes.push(lost);
    markdown.push(lost);
  }
  if (unread.length > 0 && autoMove !== false) {
    fields.notReadAgain = [...unread];
    const unknown =
      `Grimmory may have moved the files of book ${andList(unread)} (${AUTO_MOVE_SETTING}), but reading ` +
      `${unread.length === 1 ? 'it' : 'them'} again failed; grimmory_get_book shows where the files are now.`;
    notes.push(unknown);
    markdown.push(unknown);
  }
  return { fields, notes, markdown };
}

/**
 * For changes across many books, whose files this server does not read before and after: what Grimmory may have
 * done to the files. Nothing when auto-move is off.
 */
export function unlistedMovesExtras(autoMove: boolean | undefined): Extras {
  if (autoMove === false) return {};
  return {
    notes: [
      `${autoMove === true ? `${AUTO_MOVE_SETTING} is on: Grimmory also moved` : `If ${AUTO_MOVE_SETTING} is on, Grimmory also moved`} ` +
        "and renamed the files of the changed books to the library's naming pattern, replacing any file already at a " +
        'new path. This tool does not list them; grimmory_get_book shows where the files of a book are now.',
    ],
  };
}
