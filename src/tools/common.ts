// ============================================================================
// Grimmory MCP Server — Shared tool plumbing
// ============================================================================

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import { ENABLE_TOOLS_ENV } from '../constants.js';
import type { ApiResponse, GrimmoryClient } from '../services/grimmory-client.js';
import type { FormattedResponse, ResponseFormatter } from '../services/response-formatter.js';
import type { AppSettingsSubset } from '../types.js';
import { logInfo } from '../utils.js';

// ---------------------------------------------------------------------------
// Opt-in tools
// ---------------------------------------------------------------------------

/**
 * Write tools that did not work in earlier releases. They are registered only
 * when named in GRIMMORY_MCP_ENABLE_TOOLS, so an update does not hand every
 * account working metadata, author and reading-state writes unasked.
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
  if (result.status === 404 && hints.notFound) message = `${hints.notFound} (${result.error})`;
  if (result.status === 403 && hints.forbidden) message = `${hints.forbidden} (${result.error})`;
  if (result.status === 400 && hints.badRequest) message = `${hints.badRequest} (${result.error})`;
  return formatter.formatError(message);
}

/** Format a list of items: `null` or a missing body means an empty list. */
export function asArray<T>(data: T[] | null | undefined): T[] {
  return Array.isArray(data) ? data : [];
}

// ---------------------------------------------------------------------------
// Auto-move stopgap
// ---------------------------------------------------------------------------

/**
 * Grimmory can move a book's file after a metadata change ("move files to
 * library pattern"). It overwrites any file already at the target path, so
 * two books that resolve to the same name can lose a file. Until this server
 * can check the target paths itself, tools that may trigger such a move
 * refuse while the setting is on.
 *
 * The settings response holds secrets for admins: only the one flag is read
 * and nothing of it is returned to the model.
 *
 * @returns null when the write may go ahead, otherwise the reason it may not.
 */
export async function autoMoveRefusal(client: GrimmoryClient, signal?: AbortSignal): Promise<string | null> {
  const result = await client.get<AppSettingsSubset>('settings', undefined, { signal });
  if (!result.success) {
    return (
      'This change could move book files, so this server first checks whether Grimmory moves files after metadata changes. ' +
      `That check failed: ${result.error}. Nothing was changed.`
    );
  }
  const move = result.data?.metadataPersistenceSettings?.moveFilesToLibraryPattern;
  if (move === false) return null;
  if (move === true) {
    return (
      'Refused: Grimmory is set to move book files to the library pattern after metadata changes ' +
      '("Auto-Move Files on Metadata Update" in the metadata settings). In Grimmory v3.6.0 such a move overwrites ' +
      'any file already at the target path, so this change could lose a book file. Nothing was changed. ' +
      'Make this change in Grimmory itself, or turn the setting off and call this tool again.'
    );
  }
  return (
    'This change could move book files, and this server could not read whether Grimmory moves files after metadata ' +
    'changes. Nothing was changed.'
  );
}
