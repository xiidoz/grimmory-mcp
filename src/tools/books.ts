// ============================================================================
// Grimmory MCP Server — Book Tools
// ============================================================================

import type { GrimmoryClient } from '../services/grimmory-client.js';
import { apiPath } from '../services/grimmory-client.js';
import type { ResponseFormatter, SeriesReport } from '../services/response-formatter.js';
import { MAX_IDS_READ } from '../constants.js';
import { SEARCHABLE_FACET_KEYS } from '../enums.js';
import { GetBookInputSchema, GetBooksInputSchema, GetSeriesInputSchema, ListBooksInputSchema, ListFacetsInputSchema } from '../schemas/index.js';
import { GetBookOutputSchema, GetBooksOutputSchema, GetSeriesOutputSchema, ListBooksOutputSchema, ListFacetsOutputSchema } from '../schemas/output.js';
import type { Book, BrowsePage, FacetGroupsResponse } from '../types.js';
import { andList } from '../utils.js';
import { asArray, facetParam, failure, READ_ONLY, type ToolServer } from './common.js';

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

/** The most books of one series that grimmory_get_series reads: ten pages of the book list. */
const SERIES_PAGES = 10;
const SERIES_PAGE_SIZE = 100;
/** Whole numbers beyond this are not checked for gaps. */
const SERIES_GAP_LIMIT = 10_000;

/**
 * The books of a series in the order of their numbers, the books without a number last, with the numbers missing up
 * to the total or the highest number and the numbers that several books share.
 */
export function orderSeries(books: Book[], total: number | undefined): Pick<SeriesReport, 'books' | 'missing' | 'shared'> {
  const numberOf = (book: Book) => book.metadata?.seriesNumber ?? undefined;
  const ordered = [...books].sort((a, b) => {
    const [x, y] = [numberOf(a), numberOf(b)];
    if (x === undefined || y === undefined) return x === y ? (a.id ?? 0) - (b.id ?? 0) : x === undefined ? 1 : -1;
    return x - y || (a.id ?? 0) - (b.id ?? 0);
  });
  const byNumber = new Map<number, number[]>();
  for (const book of ordered) {
    const number = numberOf(book);
    if (number !== undefined && book.id !== undefined) byNumber.set(number, [...(byNumber.get(number) ?? []), book.id]);
  }
  const highest = Math.max(0, ...byNumber.keys());
  const last = Math.min(Math.max(total ?? 0, Math.floor(highest)), SERIES_GAP_LIMIT);
  const missing: number[] = [];
  for (let number = 1; number <= last; number++) if (!byNumber.has(number)) missing.push(number);
  const shared = [...byNumber]
    .filter(([, ids]) => ids.length > 1)
    .map(([number, bookIds]) => ({ number, bookIds }));
  return { books: ordered, missing, shared };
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
      outputSchema: ListBooksOutputSchema,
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
      outputSchema: ListFacetsOutputSchema,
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

  // -- grimmory_get_books ----------------------------------------------------

  server.registerTool(
    'grimmory_get_books',
    {
      description:
        `Get up to ${MAX_IDS_READ} books by ID in one request, in the order given, as grimmory_list_books summarises ` +
        'them, and name the IDs that do not exist or that this account cannot see. grimmory_get_book reads one book in full.',
      inputSchema: GetBooksInputSchema,
      outputSchema: GetBooksOutputSchema,
      annotations: READ_ONLY,
    },
    async (args, ctx) => {
      const result = await client.get<Book[]>('books/batch', { ids: args.bookIds }, { signal: ctx.mcpReq.signal });
      if (!result.success) return failure(formatter, result);
      const found = asArray(result.data);
      const returned = new Set(found.map((book) => book.id));
      const missing = args.bookIds.filter((id) => !returned.has(id));
      return formatter.formatBooksById(found, missing, args.response_format);
    },
  );

  // -- grimmory_get_series ---------------------------------------------------

  server.registerTool(
    'grimmory_get_series',
    {
      description:
        'Get the books of a series in the order of their numbers, with the series total that its first book ' +
        'gives, the numbers missing up to the total or the highest number, and the numbers that several books ' +
        'share, such as two formats of one volume. Takes the series name in any case; grimmory_list_facets with ' +
        'facet "series" names the series with their numbers of books.',
      inputSchema: GetSeriesInputSchema,
      outputSchema: GetSeriesOutputSchema,
      annotations: READ_ONLY,
    },
    async (args, ctx) => {
      const signal = ctx.mcpReq.signal;
      const facet = facetParam([
        ...(args.libraryId === undefined ? [] : [`library:${args.libraryId}`]),
        `series:${args.series}`,
      ]);
      const books: Book[] = [];
      let totalBooks = 0;
      for (let page = 0; page < SERIES_PAGES; page++) {
        const result = await client.get<BrowsePage<Book>>(
          'books/page',
          { page, size: SERIES_PAGE_SIZE, sort: 'seriesNumber', facet },
          { signal },
        );
        if (!result.success) return failure(formatter, result);
        books.push(...(result.data.content ?? []));
        totalBooks = result.data.page?.totalElements ?? books.length;
        if (page + 1 >= (result.data.page?.totalPages ?? 0)) break;
      }
      if (books.length === 0) {
        return formatter.formatError(
          `No series "${args.series}" among the books this account can see${args.libraryId === undefined ? '' : ` in library ${args.libraryId}`}. ` +
            'grimmory_list_facets with facet "series" and valueSearch finds series by part of their name.',
        );
      }
      // The book list leaves out the series total; the full record of the first book gives it.
      const ordered = orderSeries(books, undefined);
      const first = ordered.books[0]!;
      const full = first.id === undefined ? undefined : await client.get<Book>(apiPath`books/${first.id}`, undefined, { signal });
      const total = full?.success ? (full.data.metadata?.seriesTotal ?? undefined) : undefined;
      const report: SeriesReport = {
        series: first.metadata?.seriesName ?? args.series,
        ...(args.libraryId === undefined ? {} : { libraryId: args.libraryId }),
        ...(total === undefined ? {} : { total, totalFrom: first.id }),
        ...orderSeries(books, total),
        ...(totalBooks > books.length ? { notRead: totalBooks - books.length } : {}),
      };
      return formatter.formatSeries(report, args.response_format);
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
      outputSchema: GetBookOutputSchema,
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
