/**
 * Grimmory MCP Server - Library entry
 *
 * For programs that embed the server: build it with createGrimmoryServer and connect it to any MCP transport. To serve
 * protocol version 2026-07-28 as well, hand the SDK's serveStdio a function that builds one, as index.ts does.
 * Importing this module starts nothing, logs nothing and reads no environment variable; the command line uses
 * index.ts.
 */

export { createGrimmoryServer, SERVER_NAME, SERVER_VERSION, type GrimmoryServerOptions } from './server.js';
export {
  ConfigurationError,
  GrimmoryClient,
  parseHeaders,
  readClientConfig,
  type ApiErrorKind,
  type ApiResponse,
  type GrimmoryClientConfig,
  type QueryParams,
  type QueryValue,
  type RequestOptions,
  type SignInMethod,
  type SignInStatus,
  type SseResult,
} from './services/grimmory-client.js';
export { loadServedSkills } from './skills.js';
export { ResponseFormatter, type FormattedResponse, type ResponseFormat } from './services/response-formatter.js';
export { PERMISSION_LABELS, type Account, type Permission } from './permissions.js';
export {
  parseReadOnly,
  parseToolNames,
  type GatedToolServer,
  type ToolConfig,
  type ToolSelection,
  type ToolServer,
} from './tools/common.js';
export { DISABLE_TOOLS_ENV, READ_ONLY_ENV, TESTED_GRIMMORY_VERSIONS } from './constants.js';
