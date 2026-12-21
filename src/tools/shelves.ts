// ============================================================================
// Grimmory MCP Server — Shelf Tools
// ============================================================================

import type { GrimmoryClient } from '../services/grimmory-client.js';
import { apiPath } from '../services/grimmory-client.js';
import { magicShelfEntry, type ResponseFormatter } from '../services/response-formatter.js';
import { GetShelfBooksInputSchema, ListShelvesInputSchema } from '../schemas/index.js';
import { GetShelfBooksOutputSchema, ListShelvesOutputSchema } from '../schemas/output.js';
import type { Book, BrowsePage, FacetGroupsResponse, MagicShelf, Shelf } from '../types.js';
import { sortParam } from './books.js';
import { asArray, failure, READ_ONLY, type ToolServer } from './common.js';

/** Grimmory serves the magic shelves outside /api/v1: the account's own and the public ones. */
const MAGIC_SHELVES = '/api/magic-shelves';

/** The value of a magic shelf in the shelf facet of the book list. */
function magicFacet(id: number | undefined): string {
  return `magic:${id}`;
}

/**
 * Register all shelf-related tools on the MCP server.
 */
export function registerShelfTools(server: ToolServer, client: GrimmoryClient, formatter: ResponseFormatter): void {
  // -- grimmory_list_shelves -------------------------------------------------

  server.registerTool(
    'grimmory_list_shelves',
    {
      description:
        "List this account's own shelves and the public shelves of other users, with IDs and book counts, and " +
        'apart from them the magic shelves, own and public, with their rules and book counts. A magic shelf holds ' +
        'the books that match its rules; its ID is of its own, for grimmory_get_shelf_books as magicShelfId.',
      inputSchema: ListShelvesInputSchema,
      outputSchema: ListShelvesOutputSchema,
      annotations: READ_ONLY,
    },
    async (args, ctx) => {
      const signal = ctx.mcpReq.signal;
      const result = await client.get<Shelf[]>('shelves', undefined, { signal });
      if (!result.success) return failure(formatter, result);
      const magic = await client.get<MagicShelf[]>(MAGIC_SHELVES, undefined, { signal });
      if (!magic.success) return failure(formatter, magic);
      const magicShelves = asArray(magic.data);
      // The shelf facet counts the books of every magic shelf at once; it leaves out those with none.
      let counts: Map<string, number> | undefined;
      if (magicShelves.length > 0) {
        const facet = await client.get<FacetGroupsResponse>('books/facets/shelf', undefined, { signal });
        if (facet.success) {
          const links = facet.data.facets?.find((group) => group.metadata.key === 'shelf')?.links ?? [];
          counts = new Map(links.map((link) => [link.value ?? '', link.properties?.numberOfItems ?? 0]));
        }
      }
      return formatter.formatShelfList(
        asArray(result.data),
        magicShelves.map((shelf) => magicShelfEntry(shelf, counts && (counts.get(magicFacet(shelf.id)) ?? 0))),
        args.response_format,
      );
    },
  );

  // -- grimmory_get_shelf_books ---------------------------------------------

  server.registerTool(
    'grimmory_get_shelf_books',
    {
      description:
        'List the books on a shelf, or on a magic shelf by magicShelfId, one page at a time. Only books in ' +
        'libraries this account can see are listed, so a shared shelf may show fewer books than its count. A ' +
        'magic shelf holds the books that match its rules.',
      inputSchema: GetShelfBooksInputSchema,
      outputSchema: GetShelfBooksOutputSchema,
      annotations: READ_ONLY,
    },
    async (args, ctx) => {
      const signal = ctx.mcpReq.signal;
      let facet: string;
      let title: string;
      if (args.magicShelfId !== undefined) {
        // Grimmory's list holds exactly the magic shelves this account may use.
        const magic = await client.get<MagicShelf[]>(MAGIC_SHELVES, undefined, { signal });
        if (!magic.success) return failure(formatter, magic);
        const shelf = asArray(magic.data).find((candidate) => candidate.id === args.magicShelfId);
        if (!shelf) {
          return formatter.formatError(
            `No magic shelf with ID ${args.magicShelfId} among this account's own and the public ones; grimmory_list_shelves names them.`,
          );
        }
        facet = `shelf:${magicFacet(args.magicShelfId)}`;
        title = `Books on the magic shelf "${shelf.name ?? args.magicShelfId}"`;
      } else {
        // Reading the shelf first checks that it exists and is visible, and gives its name.
        const shelfId = args.shelfId!;
        const shelf = await client.get<Shelf>(apiPath`shelves/${shelfId}`, undefined, { signal });
        if (!shelf.success) {
          return failure(formatter, shelf, {
            notFound: `No shelf with ID ${shelfId}`,
            forbidden: `Shelf ${shelfId} does not exist or belongs to another user and is not public`,
          });
        }
        facet = `shelf:${shelfId}`;
        title = `Books on "${shelf.data?.name ?? `Shelf ${shelfId}`}"`;
      }
      const result = await client.get<BrowsePage<Book>>(
        'books/page',
        { page: args.page, size: args.size, sort: sortParam(args.sort, args.dir), facet: [facet] },
        { signal },
      );
      if (!result.success) return failure(formatter, result);
      return formatter.formatBookPage(result.data, args.response_format, title);
    },
  );
}
