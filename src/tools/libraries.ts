// ============================================================================
// Grimmory MCP Server — Library Tools
// ============================================================================

import type { GrimmoryClient } from '../services/grimmory-client.js';
import { apiPath } from '../services/grimmory-client.js';
import type { ResponseFormatter } from '../services/response-formatter.js';
import { FindDuplicatesInputSchema, GetLibraryInputSchema, ListLibrariesInputSchema } from '../schemas/index.js';
import { FindDuplicatesOutputSchema, GetLibraryOutputSchema, ListLibrariesOutputSchema } from '../schemas/output.js';
import type { DuplicateGroup, Library } from '../types.js';
import { DUPLICATE_MATCHES } from '../enums.js';
import { asArray, failure, READ_ONLY, type ToolServer } from './common.js';

/** The answers to a library that is missing or not the account's. */
function libraryHints(libraryId: number) {
  return { notFound: `No library with ID ${libraryId}`, forbidden: `Library ${libraryId} is not assigned to this account` };
}

/**
 * Register all library-related tools on the MCP server.
 */
export function registerLibraryTools(server: ToolServer, client: GrimmoryClient, formatter: ResponseFormatter): void {
  // -- grimmory_list_libraries ----------------------------------------------

  server.registerTool(
    'grimmory_list_libraries',
    {
      description:
        'List the libraries this account can see, with their IDs and folders, and whether the folders of each ' +
        'can be reached. Admins see every library, other accounts the libraries assigned to them.',
      inputSchema: ListLibrariesInputSchema,
      outputSchema: ListLibrariesOutputSchema,
      annotations: READ_ONLY,
    },
    async (args, ctx) => {
      const signal = ctx.mcpReq.signal;
      const result = await client.get<Library[]>('libraries', undefined, { signal });
      if (!result.success) return failure(formatter, result);
      // Grimmory's own check, every 30 seconds; the list stands without it.
      const health = await client.get<Record<string, boolean>>('libraries/health', undefined, { signal });
      return formatter.formatLibraryList(asArray(result.data), args.response_format, health.success ? (health.data ?? undefined) : undefined);
    },
  );

  // -- grimmory_get_library -------------------------------------------------

  server.registerTool(
    'grimmory_get_library',
    {
      description:
        'Get one library by its ID: name, folders, allowed formats, settings and its number of books per format, where a ' +
        'book with files in several formats counts in each. grimmory_list_libraries gives the IDs, ' +
        'grimmory_get_library_stats counts by language, genre, author and more, and grimmory_list_books lists the books. ' +
        'A library that does not exist, or is not assigned to this account, gives an error.',
      inputSchema: GetLibraryInputSchema,
      outputSchema: GetLibraryOutputSchema,
      annotations: READ_ONLY,
    },
    async (args, ctx) => {
      const signal = ctx.mcpReq.signal;
      const result = await client.get<Library>(apiPath`libraries/${args.libraryId}`, undefined, { signal });
      if (!result.success) return failure(formatter, result, libraryHints(args.libraryId));
      const counts = await client.get<Record<string, number>>(apiPath`libraries/${args.libraryId}/format-counts`, undefined, { signal });
      return formatter.formatLibrary(result.data, args.response_format, counts.success ? (counts.data ?? undefined) : undefined);
    },
  );

  // -- grimmory_find_duplicates ----------------------------------------------

  server.registerTool(
    'grimmory_find_duplicates',
    {
      description:
        'Find possible duplicates in a library, in groups, by the matches given: the same ISBN, provider ID, ' +
        'title with an author in common, folder or file name. Each group names the book Grimmory suggests keeping. ' +
        'It changes nothing.',
      inputSchema: FindDuplicatesInputSchema,
      outputSchema: FindDuplicatesOutputSchema,
      annotations: READ_ONLY,
      permission: 'canManageLibrary',
    },
    async (args, ctx) => {
      const signal = ctx.mcpReq.signal;
      // Reading the library first refuses one the account cannot see, and gives its name.
      const library = await client.get<Library>(apiPath`libraries/${args.libraryId}`, undefined, { signal });
      if (!library.success) return failure(formatter, library, libraryHints(args.libraryId));
      const has = (match: (typeof args.matches)[number]) => args.matches.includes(match);
      const result = await client.post<DuplicateGroup[]>(
        'books/duplicates',
        {
          libraryId: args.libraryId,
          matchByIsbn: has('isbn'),
          matchByExternalId: has('external_id'),
          matchByTitleAuthor: has('title_author'),
          matchByDirectory: has('directory'),
          matchByFilename: has('filename'),
        },
        { signal },
      );
      if (!result.success) return failure(formatter, result);
      // Listed in the order in which Grimmory tries the matches.
      const order = DUPLICATE_MATCHES.filter(has);
      return formatter.formatDuplicates(asArray(result.data), args.response_format, {
        libraryId: args.libraryId,
        libraryName: library.data?.name ?? `Library ${args.libraryId}`,
        matches: order,
      });
    },
  );
}
