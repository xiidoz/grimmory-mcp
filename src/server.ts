/**
 * Grimmory MCP Server - Server assembly
 */

import { McpServer } from '@modelcontextprotocol/server';
import type { SkillsExtension } from '@modelcontextprotocol/server/ext/skills';
import type { GrimmoryClient } from './services/grimmory-client.js';
import { ResponseFormatter } from './services/response-formatter.js';
import { registerAuthorTools } from './tools/authors.js';
import { registerBookTools } from './tools/books.js';
import { createToolServer, type GatedToolServer, type ToolSelection } from './tools/common.js';
import { registerFileTools } from './tools/files.js';
import { registerCoverTools } from './tools/covers.js';
import { registerFetchJobTools } from './tools/fetch-jobs.js';
import { registerLibraryTools } from './tools/libraries.js';
import { registerMetadataTools } from './tools/metadata.js';
import { registerNotesTools } from './tools/notes.js';
import { registerReadingTools } from './tools/reading.js';
import { registerReviewTools } from './tools/reviews.js';
import { registerShelfTools } from './tools/shelves.js';
import { registerSidecarTools } from './tools/sidecar.js';
import { registerSignInTools } from './tools/sign-in.js';
import { registerStatsTools } from './tools/stats.js';

/**
 * The name and version the server reports to clients: package.json's. They are written out rather than read at run
 * time, so that the library works wherever it is copied or bundled to; tests/server.test.ts and the smoke test check
 * that they match package.json. release-please sets the version here and in package.json alike, by the marker.
 */
export const SERVER_NAME = 'grimmory-mcp-server';
export const SERVER_VERSION = '0.1.0'; // x-release-please-version

export interface GrimmoryServerOptions extends ToolSelection {
  formatter?: ResponseFormatter;
  /** The skills to serve besides the tools, from loadServedSkills. One set does for any number of servers. */
  skills?: SkillsExtension;
}

/**
 * Build the MCP server with every tool registered and on. Tools that `readOnly` or `disabled` leave out are
 * registered disabled, so they are neither listed nor callable, and so are the tools whose permission the account
 * lacks, as the client last read it from Grimmory. When that changes, the tools follow until the server closes.
 */
export function createGrimmoryServer(
  client: GrimmoryClient,
  options: GrimmoryServerOptions = {},
): { server: McpServer; tools: GatedToolServer } {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION }, { extensions: options.skills ? [options.skills] : [] });
  const tools = createToolServer(server, { readOnly: options.readOnly, disabled: options.disabled });
  const formatter = options.formatter ?? new ResponseFormatter();

  registerBookTools(tools, client, formatter);
  registerLibraryTools(tools, client, formatter);
  registerShelfTools(tools, client, formatter);
  registerAuthorTools(tools, client, formatter);
  registerReadingTools(tools, client, formatter);
  registerNotesTools(tools, client, formatter);
  registerReviewTools(tools, client, formatter);
  registerMetadataTools(tools, client, formatter);
  registerFileTools(tools, client, formatter);
  registerCoverTools(tools, client, formatter);
  registerFetchJobTools(tools, client, formatter);
  registerStatsTools(tools, client, formatter);
  registerSidecarTools(tools, client, formatter);
  registerSignInTools(tools, client, formatter);

  tools.applyAccount(client.account);
  const stop = client.onAccountChange((account) => tools.applyAccount(account));
  const onclose = server.server.onclose;
  server.server.onclose = () => {
    stop();
    onclose?.();
  };

  return { server, tools };
}
