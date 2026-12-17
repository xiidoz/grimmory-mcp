// ============================================================================
// Grimmory MCP Server — Library Tools
// ============================================================================

import type { GrimmoryClient } from '../services/grimmory-client.js';
import { apiPath } from '../services/grimmory-client.js';
import type { ResponseFormatter } from '../services/response-formatter.js';
import { GetLibraryInputSchema, ListLibrariesInputSchema } from '../schemas/index.js';
import type { Library } from '../types.js';
import { asArray, failure, READ_ONLY, type ToolServer } from './common.js';

/**
 * Register all library-related tools on the MCP server.
 */
export function registerLibraryTools(server: ToolServer, client: GrimmoryClient, formatter: ResponseFormatter): void {
  // -- grimmory_list_libraries ----------------------------------------------

  server.registerTool(
    'grimmory_list_libraries',
    {
      description:
        'List the libraries this account can see, with their IDs and folders. Admins see every library, ' +
        'other accounts the libraries assigned to them.',
      inputSchema: ListLibrariesInputSchema,
      annotations: READ_ONLY,
    },
    async (args, ctx) => {
      const result = await client.get<Library[]>('libraries', undefined, { signal: ctx.mcpReq.signal });
      if (!result.success) return failure(formatter, result);
      return formatter.formatLibraryList(asArray(result.data), args.response_format);
    },
  );

  // -- grimmory_get_library -------------------------------------------------

  server.registerTool(
    'grimmory_get_library',
    {
      description: 'Get one library by its numeric ID: name, folders, allowed formats and settings.',
      inputSchema: GetLibraryInputSchema,
      annotations: READ_ONLY,
    },
    async (args, ctx) => {
      const result = await client.get<Library>(apiPath`libraries/${args.libraryId}`, undefined, { signal: ctx.mcpReq.signal });
      if (!result.success) {
        return failure(formatter, result, {
          notFound: `No library with ID ${args.libraryId}`,
          forbidden: `Library ${args.libraryId} is not assigned to this account`,
        });
      }
      return formatter.formatLibrary(result.data, args.response_format);
    },
  );
}
