// ============================================================================
// Grimmory MCP Server — Book Tools
// ============================================================================

import type { GrimmoryClient } from '../services/grimmory-client.js';
import { apiPath } from '../services/grimmory-client.js';
import type { ResponseFormatter } from '../services/response-formatter.js';
import { SEARCHABLE_FACET_KEYS } from '../enums.js';
import { GetBookInputSchema, ListBooksInputSchema, ListFacetsInputSchema } from '../schemas/index.js';
import type { Book, BrowsePage, FacetGroupsResponse } from '../types.js';
import { andList } from '../utils.js';
import { facetParam, failure, READ_ONLY, type ToolServer } from './common.js';

/** Grimmory's sort parameter: the key, with `-` in front for descending. */
export function sortParam(sort: string, dir: 'asc' | 'desc'): string {
  return dir === 'desc' ? `-${sort}` : sort;
}

/** The books that a call of grimmory_list_books or grimmory_list_facets selects. */
interface BookSelection {
  libraryId?: number | undefined;
  search?: string | undefined;
  facets?: string[] | undefined;
}

/** Grimmory's parameters for a selection of books: the library is one more facet. */
function selectionParams(selection: BookSelection) {
  const facets = [...(selection.libraryId === undefined ? [] : [`library:${selection.libraryId}`]), ...(selection.facets ?? [])];
  return { facet: facetParam(facets), query: selection.search };
}

/** 'For library 3, the search "holmes" and the facets "genre:Poetry", "-read_status:READ".', or undefined for all books. */
function selectionNote(selection: BookSelection): string | undefined {
  const parts = [
    selection.libraryId === undefined ? undefined : `library ${selection.libraryId}`,
    selection.search === undefined ? undefined : `the search "${selection.search}"`,
    selection.facets?.length ? `the facet${selection.facets.length === 1 ? '' : 's'} ${selection.facets.map((facet) => `"${facet}"`).join(', ')}` : undefined,
  ].filter((part): part is string => part !== undefined);
  return parts.length > 0 ? `For ${andList(parts)}.` : undefined;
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
        'List or search the books this account can see, one page at a time. Optionally limit to one library, ' +
        'search by text or select by facets such as authors, genres, series, read status or page count; sort by ' +
        'any of Grimmory\'s sort keys, and list each series as one item. Returns a short summary per book with its ' +
        'ID; use grimmory_get_book for the full record, and grimmory_list_facets for the facets and their values.',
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
          ...selectionParams(args),
          collapse_series: args.collapseSeries || undefined,
        },
        { signal: ctx.mcpReq.signal },
      );
      if (!result.success) return failure(formatter, result);
      return formatter.formatBookPage(result.data, args.response_format, 'Books');
    },
  );

  // -- grimmory_list_facets -------------------------------------------------

  server.registerTool(
    'grimmory_list_facets',
    {
      description:
        'List the facets of the book list, or the values of one facet with their numbers of books, for the same ' +
        'library, search and facets that grimmory_list_books takes. Without facet: each facet, and whether any of ' +
        'the books has a value for it. With facet: its values, such as the authors or series with their numbers ' +
        'of books, in pages for names and whole for the others; a number facet also gives its lowest and highest ' +
        'value. The counts of a facet leave out that facet\'s own plain values, so they show what each value ' +
        'would give. The values of library and shelf are IDs, "magic:<id>" for a magic shelf.',
      inputSchema: ListFacetsInputSchema,
      annotations: READ_ONLY,
    },
    async (args, ctx) => {
      const selection = selectionNote(args);
      if (args.facet === undefined) {
        const result = await client.get<FacetGroupsResponse>('books/facets', selectionParams(args), { signal: ctx.mcpReq.signal });
        if (!result.success) return failure(formatter, result);
        return formatter.formatFacets(result.data, args.response_format, selection);
      }
      const paged = (SEARCHABLE_FACET_KEYS as readonly string[]).includes(args.facet);
      const result = await client.get<FacetGroupsResponse>(
        apiPath`books/facets/${args.facet}`,
        { ...selectionParams(args), ...(paged ? { page: args.page, size: args.size, search: args.valueSearch } : {}) },
        { signal: ctx.mcpReq.signal },
      );
      if (!result.success) return failure(formatter, result);
      return formatter.formatFacetValues(result.data, args.facet, args.response_format, {
        ...(paged ? { page: { number: args.page, size: args.size } } : {}),
        ...(selection ? { selection } : {}),
      });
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
