// ============================================================================
// Grimmory MCP Server — Statistics, Recommendation and Notebook Tools
// ============================================================================

import type { GrimmoryClient } from '../services/grimmory-client.js';
import { apiPath } from '../services/grimmory-client.js';
import type { ResponseFormatter } from '../services/response-formatter.js';
import { RECOMMENDATION_LIMIT } from '../constants.js';
import { NOTEBOOK_ENTRY_TYPES, READING_DISTRIBUTION_DIMENSIONS } from '../enums.js';
import { GetNotebookInputSchema, GetSimilarBooksInputSchema, GetStatsInputSchema } from '../schemas/index.js';
import { GetNotebookOutputSchema, GetSimilarBooksOutputSchema, GetStatsOutputSchema } from '../schemas/output.js';
import type { Book, Distribution, NotebookEntry, PagedModel } from '../types.js';
import { asArray, failure, READ_ONLY, type ToolServer } from './common.js';

/**
 * Register statistics, recommendation and notebook tools on the MCP server.
 */
export function registerStatsTools(server: ToolServer, client: GrimmoryClient, formatter: ResponseFormatter): void {
  // -- grimmory_get_stats ----------------------------------------------------

  server.registerTool(
    'grimmory_get_stats',
    {
      description:
        "Reading statistics of this account: books per read status, per personal rating (1-10), and the progress " +
        'at which unfinished books were left.',
      inputSchema: GetStatsInputSchema,
      outputSchema: GetStatsOutputSchema,
      annotations: READ_ONLY,
      permission: 'canAccessUserStats',
    },
    async (args, ctx) => {
      const results = await Promise.all(
        READING_DISTRIBUTION_DIMENSIONS.map((dimension) =>
          client.get<Distribution>(apiPath`stats/reading/distribution/${dimension}`, undefined, { signal: ctx.mcpReq.signal }),
        ),
      );
      const distributions: Record<string, Distribution> = {};
      for (const [index, result] of results.entries()) {
        if (!result.success) {
          return failure(formatter, result, {
            forbidden: 'This account may not see reading statistics (the "View User Reading Statistics" permission is missing)',
          });
        }
        distributions[READING_DISTRIBUTION_DIMENSIONS[index]!] = result.data ?? { rows: [] };
      }
      return formatter.formatDistributions(distributions, args.response_format);
    },
  );

  // -- grimmory_get_similar_books (and its old name) --------------------------

  const similarBooks = async (
    args: { bookId: number; limit: number; response_format: 'json' | 'markdown' },
    ctx: { mcpReq: { signal: AbortSignal } },
  ) => {
    // Grimmory caches the result with the first limit asked for, so always ask for the maximum.
    const result = await client.get<Book[]>(
      apiPath`books/${args.bookId}/recommendations`,
      { limit: RECOMMENDATION_LIMIT },
      { signal: ctx.mcpReq.signal },
    );
    if (!result.success) return failure(formatter, result, { notFound: `No book with ID ${args.bookId}` });
    const books = asArray(result.data).slice(0, args.limit);
    return formatter.formatBookList(books, args.response_format, `Books similar to book ${args.bookId}`);
  };

  const similarDescription =
    "Find books in the library that Grimmory's recommender considers similar to a given book. Returns at most 25.";

  server.registerTool(
    'grimmory_get_similar_books',
    {
      description: similarDescription,
      inputSchema: GetSimilarBooksInputSchema,
      outputSchema: GetSimilarBooksOutputSchema,
      annotations: READ_ONLY,
    },
    similarBooks,
  );

  server.registerTool(
    'grimmory_get_recommendations',
    {
      description: `Deprecated name of grimmory_get_similar_books; it will be removed in a later release. ${similarDescription}`,
      inputSchema: GetSimilarBooksInputSchema,
      outputSchema: GetSimilarBooksOutputSchema,
      annotations: READ_ONLY,
    },
    similarBooks,
  );

  // -- grimmory_get_notebook -------------------------------------------------

  server.registerTool(
    'grimmory_get_notebook',
    {
      description:
        "This account's highlights, notes and bookmarks made in Grimmory's reader, across all books or for one " +
        'book, newest first. Book notes from grimmory_create_note are not included; use grimmory_list_notes.',
      inputSchema: GetNotebookInputSchema,
      outputSchema: GetNotebookOutputSchema,
      annotations: READ_ONLY,
    },
    async (args, ctx) => {
      const result = await client.get<PagedModel<NotebookEntry>>(
        'notebook',
        {
          page: args.page,
          size: args.size,
          // Without types Grimmory filters on an empty set and finds nothing.
          types: args.types ?? [...NOTEBOOK_ENTRY_TYPES],
          bookId: args.bookId,
          search: args.search,
          sort: args.dir,
        },
        { signal: ctx.mcpReq.signal },
      );
      if (!result.success) return failure(formatter, result);
      const page = result.data ?? { content: [], page: { number: args.page, size: args.size, totalElements: 0, totalPages: 0 } };
      return formatter.formatNotebook(page, args.response_format);
    },
  );
}
