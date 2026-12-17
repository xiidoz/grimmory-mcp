// ============================================================================
// Grimmory MCP Server — Book Tools
// ============================================================================

import type { GrimmoryClient } from '../services/grimmory-client.js';
import { apiPath } from '../services/grimmory-client.js';
import type { ResponseFormatter } from '../services/response-formatter.js';
import { GetBookInputSchema, ListBooksInputSchema } from '../schemas/index.js';
import type { Book, BrowsePage } from '../types.js';
import { failure, READ_ONLY, type ToolServer } from './common.js';

/** Grimmory's sort parameter: the key, with `-` in front for descending. */
export function sortParam(sort: string, dir: 'asc' | 'desc'): string {
  return dir === 'desc' ? `-${sort}` : sort;
}

/**
 * Register all book-related tools on the MCP server.
 */
export function registerBookTools(server: ToolServer, client: GrimmoryClient, formatter: ResponseFormatter): void {
  // -- grimmory_list_books --------------------------------------------------

  server.registerTool(
    'grimmory_list_books',
    {
      description:
        'List or search the books this account can see, one page at a time. Optionally limit to one library ' +
        'or search by text; sort by any of Grimmory\'s sort keys. Returns a short summary per book with its ID; ' +
        'use grimmory_get_book for the full record.',
      inputSchema: ListBooksInputSchema,
      annotations: READ_ONLY,
    },
    async (args, ctx) => {
      // Sending `sort` makes Grimmory use its browse mode, which pages in a defined order.
      const result = await client.get<BrowsePage<Book>>(
        'books/page',
        {
          page: args.page,
          size: args.size,
          sort: sortParam(args.sort, args.dir),
          facet: args.libraryId !== undefined ? [`library:${args.libraryId}`] : undefined,
          query: args.search,
        },
        { signal: ctx.mcpReq.signal },
      );
      if (!result.success) return failure(formatter, result);
      return formatter.formatBookPage(result.data, args.response_format, 'Books');
    },
  );

  // -- grimmory_get_book -----------------------------------------------------

  server.registerTool(
    'grimmory_get_book',
    {
      description:
        'Get the full record of one book: metadata with description, files, reading status, progress, ' +
        'personal rating and shelves.',
      inputSchema: GetBookInputSchema,
      annotations: READ_ONLY,
    },
    async (args, ctx) => {
      const result = await client.get<Book>(apiPath`books/${args.bookId}`, { withDescription: true }, { signal: ctx.mcpReq.signal });
      if (!result.success) {
        return failure(formatter, result, { notFound: `No book with ID ${args.bookId}` });
      }
      return formatter.formatBook(result.data, args.response_format);
    },
  );
}
