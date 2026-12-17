// ============================================================================
// Grimmory MCP Server — Shelf Tools
// ============================================================================

import type { GrimmoryClient } from '../services/grimmory-client.js';
import { apiPath } from '../services/grimmory-client.js';
import type { ResponseFormatter } from '../services/response-formatter.js';
import { GetShelfBooksInputSchema, ListShelvesInputSchema } from '../schemas/index.js';
import type { Book, BrowsePage, Shelf } from '../types.js';
import { sortParam } from './books.js';
import { asArray, failure, READ_ONLY, type ToolServer } from './common.js';

/**
 * Register all shelf-related tools on the MCP server.
 */
export function registerShelfTools(server: ToolServer, client: GrimmoryClient, formatter: ResponseFormatter): void {
  // -- grimmory_list_shelves -------------------------------------------------

  server.registerTool(
    'grimmory_list_shelves',
    {
      description: "List this account's own shelves and the public shelves of other users, with IDs and book counts.",
      inputSchema: ListShelvesInputSchema,
      annotations: READ_ONLY,
    },
    async (args, ctx) => {
      const result = await client.get<Shelf[]>('shelves', undefined, { signal: ctx.mcpReq.signal });
      if (!result.success) return failure(formatter, result);
      return formatter.formatShelfList(asArray(result.data), args.response_format);
    },
  );

  // -- grimmory_get_shelf_books ---------------------------------------------

  server.registerTool(
    'grimmory_get_shelf_books',
    {
      description:
        'List the books on a shelf, one page at a time. Only books in libraries this account can see are listed, ' +
        'so a shared shelf may show fewer books than its count.',
      inputSchema: GetShelfBooksInputSchema,
      annotations: READ_ONLY,
    },
    async (args, ctx) => {
      // Reading the shelf first checks that it exists and is visible, and gives its name.
      const shelf = await client.get<Shelf>(apiPath`shelves/${args.shelfId}`, undefined, { signal: ctx.mcpReq.signal });
      if (!shelf.success) {
        return failure(formatter, shelf, {
          notFound: `No shelf with ID ${args.shelfId}`,
          forbidden: `Shelf ${args.shelfId} does not exist or belongs to another user and is not public`,
        });
      }
      const result = await client.get<BrowsePage<Book>>(
        'books/page',
        {
          page: args.page,
          size: args.size,
          sort: sortParam(args.sort, args.dir),
          facet: [`shelf:${args.shelfId}`],
        },
        { signal: ctx.mcpReq.signal },
      );
      if (!result.success) return failure(formatter, result);
      const name = shelf.data?.name ?? `Shelf ${args.shelfId}`;
      return formatter.formatBookPage(result.data, args.response_format, `Books on "${name}"`);
    },
  );
}
