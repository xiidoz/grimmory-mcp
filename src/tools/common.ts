// ============================================================================
// Grimmory MCP Server — Shared tool plumbing
// ============================================================================

import type { McpServer, ToolAnnotations } from '@modelcontextprotocol/server';
import { READ_ONLY_ENV } from '../constants.js';
import { ConfigurationError, type ApiResponse, type GrimmoryClient, type SseResult } from '../services/grimmory-client.js';
import type { FormattedResponse, ResponseFormatter } from '../services/response-formatter.js';
import type { AppSettingsSubset, Book, BookFile } from '../types.js';

// ---------------------------------------------------------------------------
// Turning tools off
// ---------------------------------------------------------------------------

/** The part of McpServer the tool modules use. */
export interface ToolServer {
  registerTool: McpServer['registerTool'];
}

/** Which tools stay off. Every tool is on unless it is named here or GRIMMORY_MCP_READ_ONLY leaves it out. */
export interface ToolSelection {
  /** Leave only the tools annotated read-only: every tool that changes something is off. */
  readOnly?: boolean;
  /** Full tool names, with the `grimmory_` prefix, to turn off. */
  disabled?: ReadonlySet<string>;
}

/** A ToolServer that also records what was registered. */
export interface GatedToolServer extends ToolServer {
  /** Every registered tool name, in order. */
  readonly registered: string[];
  /** The registered names that are off: named in GRIMMORY_MCP_DISABLE_TOOLS, or writes under GRIMMORY_MCP_READ_ONLY. */
  readonly disabled: string[];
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
 * tools/list and cannot be called.
 */
export function createToolServer(server: McpServer, selection: ToolSelection = {}): GatedToolServer {
  const register = server.registerTool.bind(server) as (...args: unknown[]) => ReturnType<McpServer['registerTool']>;
  const registered: string[] = [];
  const disabled: string[] = [];
  const registerTool = ((name: string, config: { annotations?: ToolAnnotations }, callback: unknown) => {
    const tool = register(name, config, callback);
    registered.push(name);
    const changesSomething = config.annotations?.readOnlyHint !== true;
    if (selection.disabled?.has(name) || (selection.readOnly && changesSomething)) {
      tool.disable();
      disabled.push(name);
    }
    return tool;
  }) as McpServer['registerTool'];
  return { registerTool, registered, disabled };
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
    };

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
 * @param books The books whose files the change writes into, or 'any' when this server cannot tell which.
 */
export async function checkFileSettings(
  client: GrimmoryClient,
  signal: AbortSignal | undefined,
  books: readonly Book[] | 'any',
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

  // Grimmory treats a missing setting as off.
  if (settings?.saveToOriginalFile?.cbx?.enabled !== true) return { ok: true, autoMove };
  if (books === 'any') {
    return {
      ok: false,
      refusal:
        `Refused: ${CBX_SETTING} is on. This change writes into the files of books this server cannot check ` +
        'first, and Grimmory v3.6.0 rebuilds a .cbr or .cb7 comic as a .cbz file of the same name when it writes ' +
        'metadata into it, replacing any file already there, and deletes the original. Nothing was changed. Turn ' +
        'the setting off and call this tool again.',
    };
  }
  const comics = books.filter(convertsToCbz);
  if (comics.length === 0) return { ok: true, autoMove };
  const which = comics.map((book) => `book ${book.id}`).join(', ');
  return {
    ok: false,
    refusal:
      `Refused: ${CBX_SETTING} is on, and ${which} ${comics.length === 1 ? 'is a .cbr or .cb7 comic' : 'are .cbr or .cb7 comics'}. ` +
      'Grimmory v3.6.0 would rebuild such a file as a .cbz file of the same name, replacing any file already ' +
      'there, and delete the original. Nothing was changed. Make this change in Grimmory itself, or turn the ' +
      'setting off and call this tool again.',
  };
}

/** The place of a file within its library: its folder and its name, joined with `/`. */
export function libraryPath(file: BookFile): string | undefined {
  if (!file.fileName) return undefined;
  const folder = (file.fileSubPath ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  return folder ? `${folder}/${file.fileName}` : file.fileName;
}

/** Every file of a book that Grimmory moves with it: the book file, other formats and supplementary files. */
function bookFiles(book: Book): BookFile[] {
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
    const nowFiles = bookFiles(now);
    for (const file of bookFiles(old)) {
      const match =
        file.id !== undefined
          ? nowFiles.find((candidate) => candidate.id === file.id)
          : file === old.primaryFile
            ? now.primaryFile
            : undefined;
      const from = libraryPath(file);
      const to = match && libraryPath(match);
      if (from && to && from !== to) moves.push({ bookId: old.id, from, to });
    }
  }
  return moves;
}

/** Paths that more than one of these books point at, as Grimmory leaves them when a move replaced a file. */
export function sharedPaths(books: readonly Book[]): { path: string; bookIds: number[] }[] {
  const owners = new Map<string, { path: string; bookIds: Set<number> }>();
  for (const book of books) {
    if (book.id === undefined || book.libraryId === undefined) continue;
    for (const file of bookFiles(book)) {
      const path = libraryPath(file);
      if (!path) continue;
      // Paths are compared within a library and without regard to case, as on most volumes Grimmory runs on.
      const key = `${book.libraryId}:${path.normalize('NFC').toLowerCase()}`;
      const owner = owners.get(key) ?? { path, bookIds: new Set<number>() };
      owners.set(key, { path: owner.path, bookIds: owner.bookIds.add(book.id) });
    }
  }
  return [...owners.values()]
    .filter((owner) => owner.bookIds.size > 1)
    .map((owner) => ({ path: owner.path, bookIds: [...owner.bookIds].sort((a, b) => a - b) }));
}

/** "1", "1 and 2", "1, 2 and 3". */
function andList(items: readonly (number | string)[]): string {
  return items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/**
 * What to tell the user about the files of a change, after it was made: the files Grimmory moved, books that now
 * share a file, and books whose files could not be read again. Undefined when there is nothing to tell.
 */
export function movesNote(
  autoMove: boolean | undefined,
  moves: readonly FileMove[],
  after: readonly Book[],
  unread: readonly number[] = [],
): string | undefined {
  const lines: string[] = [];
  if (moves.length > 0) {
    lines.push(
      `Grimmory moved ${moves.length === 1 ? 'this file' : `these ${moves.length} files`} to the library's naming ` +
        `pattern${autoMove === true ? ` (${AUTO_MOVE_SETTING} is on)` : ''}:`,
      ...moves.map((move) => `- book ${move.bookId}: \`${move.from}\` → \`${move.to}\``),
    );
  } else if (autoMove === true && unread.length === 0) {
    lines.push(`${AUTO_MOVE_SETTING} is on; Grimmory moved no file, as the paths already follow the naming pattern.`);
  }
  for (const shared of sharedPaths(after)) {
    lines.push(
      `Books ${andList(shared.bookIds)} now point at the same file, \`${shared.path}\`: Grimmory v3.6.0 ` +
        'replaced the file of one with another. Restore the lost file from a backup, and give the books metadata ' +
        'that leads to different paths.',
    );
  }
  if (unread.length > 0 && autoMove !== false) {
    lines.push(
      `Grimmory may have moved the files of book ${andList(unread)} (${AUTO_MOVE_SETTING}), but reading ` +
        `${unread.length === 1 ? 'it' : 'them'} again failed; grimmory_get_book shows where the files are now.`,
    );
  }
  return lines.length > 0 ? lines.join('\n') : undefined;
}

/**
 * For changes across many books, whose files this server does not read before and after: what Grimmory may have
 * done to the files. Undefined when auto-move is off.
 */
export function unlistedMovesNote(autoMove: boolean | undefined): string | undefined {
  if (autoMove === false) return undefined;
  return (
    `${autoMove === true ? `${AUTO_MOVE_SETTING} is on: Grimmory also moved` : `If ${AUTO_MOVE_SETTING} is on, Grimmory also moved`} ` +
    "and renamed the files of the changed books to the library's naming pattern, replacing any file already at a " +
    'new path. This tool does not list them; grimmory_get_book shows where the files of a book are now.'
  );
}

/** Add a note as a text block of its own after a tool's answer. */
export function withNote(response: FormattedResponse, note: string | undefined): FormattedResponse {
  if (!note) return response;
  return { ...response, content: [...response.content, { type: 'text', text: note }] };
}
