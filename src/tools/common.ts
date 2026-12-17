// ============================================================================
// Grimmory MCP Server — Shared tool plumbing
// ============================================================================

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import { ENABLE_TOOLS_ENV } from '../constants.js';
import type { ApiResponse, GrimmoryClient, SseResult } from '../services/grimmory-client.js';
import type { FormattedResponse, ResponseFormatter } from '../services/response-formatter.js';
import type { AppSettingsSubset, Book } from '../types.js';
import { logInfo } from '../utils.js';

// ---------------------------------------------------------------------------
// Opt-in tools
// ---------------------------------------------------------------------------

/**
 * Write tools registered only when named in GRIMMORY_MCP_ENABLE_TOOLS. The
 * first fourteen did not work with Grimmory until they were repaired for
 * v3.6.0, so an update does not hand every account working metadata, author
 * and reading-state writes unasked. The other seven delete data, or replace it
 * with what Audible, the review providers or a sidecar file hold. Asking before
 * each call is the client's job; the annotations mark every write tool.
 */
export const OPT_IN_TOOLS = [
  'grimmory_update_read_status',
  'grimmory_update_rating',
  'grimmory_update_progress',
  'grimmory_match_author',
  'grimmory_unmatch_authors',
  'grimmory_set_author_photo_url',
  'grimmory_delete_authors',
  'grimmory_auto_match_authors',
  'grimmory_update_book_metadata',
  'grimmory_bulk_edit_metadata',
  'grimmory_toggle_all_locks',
  'grimmory_toggle_field_locks',
  'grimmory_consolidate_metadata',
  'grimmory_delete_metadata_values',
  'grimmory_quick_match_author',
  'grimmory_refresh_reviews',
  'grimmory_delete_review',
  'grimmory_delete_all_book_reviews',
  'grimmory_delete_note',
  'grimmory_import_sidecar',
  'grimmory_bulk_import_sidecar',
] as const;

const OPT_IN = new Set<string>(OPT_IN_TOOLS);

/** The part of McpServer the tool modules use. */
export interface ToolServer {
  registerTool: McpServer['registerTool'];
}

/** A ToolServer that also records what was registered. */
export interface GatedToolServer extends ToolServer {
  /** Every registered tool name, in order. */
  readonly registered: string[];
  /** The registered names that stay disabled because they were not opted in. */
  readonly disabled: string[];
}

/**
 * Read GRIMMORY_MCP_ENABLE_TOOLS: names separated by commas or spaces, with
 * or without the `grimmory_` prefix.
 */
export function parseEnabledTools(raw: string | undefined): { enabled: Set<string>; ignored: string[] } {
  const enabled = new Set<string>();
  const ignored: string[] = [];
  for (const token of (raw ?? '').split(/[\s,;]+/)) {
    const name = token.trim().toLowerCase();
    if (!name) continue;
    const full = name.startsWith('grimmory_') ? name : `grimmory_${name}`;
    if (OPT_IN.has(full)) enabled.add(full);
    else ignored.push(token.trim());
  }
  return { enabled, ignored };
}

/** Log what GRIMMORY_MCP_ENABLE_TOOLS turned on, and any name it did not know. */
export function reportEnabledTools(enabled: ReadonlySet<string>, ignored: string[]): void {
  if (enabled.size > 0) {
    logInfo(`${ENABLE_TOOLS_ENV} enables: ${[...enabled].join(', ')}`);
  }
  if (ignored.length > 0) {
    logInfo(
      `${ENABLE_TOOLS_ENV} ignores ${ignored.join(', ')}: not an opt-in tool. ` +
        `Opt-in tools: ${OPT_IN_TOOLS.map((name) => name.replace(/^grimmory_/, '')).join(', ')}.`,
    );
  }
}

/**
 * Wrap the server so that opt-in tools are registered disabled unless
 * enabled: they then do not appear in tools/list and cannot be called.
 */
export function createToolServer(server: McpServer, enabled: ReadonlySet<string>): GatedToolServer {
  const register = server.registerTool.bind(server) as (...args: unknown[]) => ReturnType<McpServer['registerTool']>;
  const registered: string[] = [];
  const disabled: string[] = [];
  const registerTool = ((name: string, config: unknown, callback: unknown) => {
    const tool = register(name, config, callback);
    registered.push(name);
    if (OPT_IN.has(name) && !enabled.has(name)) {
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
// Book file guard
// ---------------------------------------------------------------------------

const AUTO_MOVE_SETTING = '"Auto-Move Files on Metadata Update" in the metadata settings';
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

/**
 * Check Grimmory's file settings before a metadata change that it may write into book files.
 *
 * - "Auto-Move Files on Metadata Update" moves the file to the library pattern afterwards. The move overwrites
 *   any file already at the target path, so two books that resolve to the same name can lose a file.
 * - "Write Metadata to CBX" rebuilds .cbr and .cb7 comics as .cbz files (see convertsToCbz).
 *
 * The settings response holds secrets for admins: only these flags are read and nothing of it is returned to the
 * model.
 *
 * @param books The books whose files the change writes into, or 'any' when this server cannot tell which.
 * @returns null when the write may go ahead, otherwise the reason it may not.
 */
export async function fileChangeRefusal(
  client: GrimmoryClient,
  signal: AbortSignal | undefined,
  books: readonly Book[] | 'any',
): Promise<string | null> {
  const result = await client.get<AppSettingsSubset>('settings', undefined, { signal });
  if (!result.success) {
    return (
      'This change could move or convert book files, so this server first reads what Grimmory does to book files ' +
      `after metadata changes. That failed: ${result.error}. Nothing was changed.`
    );
  }
  const settings = result.data?.metadataPersistenceSettings;
  const move = settings?.moveFilesToLibraryPattern;
  if (move === true) {
    return (
      `Refused: Grimmory is set to move book files to the library pattern after metadata changes (${AUTO_MOVE_SETTING}). ` +
      'In Grimmory v3.6.0 such a move overwrites any file already at the target path, so this change could lose a ' +
      'book file. Nothing was changed. Make this change in Grimmory itself, or turn the setting off and call this ' +
      'tool again.'
    );
  }
  if (move !== false) {
    return (
      'This change could move book files, and this server could not read whether Grimmory moves files after metadata ' +
      'changes. Nothing was changed.'
    );
  }

  // Grimmory treats a missing setting as off.
  if (settings?.saveToOriginalFile?.cbx?.enabled !== true) return null;
  if (books === 'any') {
    return (
      `Refused: ${CBX_SETTING} is on. This change writes into the files of books this server cannot check first, and ` +
      'Grimmory v3.6.0 rebuilds a .cbr or .cb7 comic as a .cbz file of the same name when it writes metadata into it, ' +
      'replacing any file already there, and deletes the original. Nothing was changed. Turn the setting off and call ' +
      'this tool again.'
    );
  }
  const comics = books.filter(convertsToCbz);
  if (comics.length === 0) return null;
  const which = comics.map((book) => `book ${book.id}`).join(', ');
  return (
    `Refused: ${CBX_SETTING} is on, and ${which} ${comics.length === 1 ? 'is a .cbr or .cb7 comic' : 'are .cbr or .cb7 comics'}. ` +
    'Grimmory v3.6.0 would rebuild such a file as a .cbz file of the same name, replacing any file already there, and ' +
    'delete the original. Nothing was changed. Make this change in Grimmory itself, or turn the setting off and call ' +
    'this tool again.'
  );
}
