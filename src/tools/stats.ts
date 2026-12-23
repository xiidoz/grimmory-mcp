// ============================================================================
// Grimmory MCP Server — Statistics, Recommendation and Notebook Tools
// ============================================================================

import type { ApiResponse, GrimmoryClient } from '../services/grimmory-client.js';
import { apiPath } from '../services/grimmory-client.js';
import type { FormattedResponse, ResponseFormatter } from '../services/response-formatter.js';
import { RECOMMENDATION_LIMIT } from '../constants.js';
import { NOTEBOOK_ENTRY_TYPES, type ReadingStatistic } from '../enums.js';
import { PERMISSION_LABELS } from '../permissions.js';
import { GetLibraryStatsInputSchema, GetNotebookInputSchema, GetSimilarBooksInputSchema, GetStatsInputSchema } from '../schemas/index.js';
import { GetLibraryStatsOutputSchema, GetNotebookOutputSchema, GetSimilarBooksOutputSchema, GetStatsOutputSchema } from '../schemas/output.js';
import {
  byDecade,
  byMetadataScore,
  byPageBand,
  compareRatings,
  rankedNames,
  ratingsByDecade,
  ratingsByLength,
  scoresByProfile,
  type LibraryStatistics,
  type ReadingStatistics,
} from '../statistics.js';
import type { Book, Distribution, NotebookEntry, PagedModel, StatRows, TopName } from '../types.js';
import { asArray, failure, READ_ONLY, selectionNote, selectionParams, type BookSelection, type ToolServer } from './common.js';

/** What a statistic without a selection covers. */
const ALL_BOOKS = 'For all books this account can see.';

/** Grimmory did not give a statistic. */
class StatisticRefused extends Error {
  constructor(readonly result: Extract<ApiResponse<unknown>, { success: false }>) {
    super(result.error);
  }
}

/**
 * Register statistics, recommendation and notebook tools on the MCP server.
 */
export function registerStatsTools(server: ToolServer, client: GrimmoryClient, formatter: ResponseFormatter): void {
  /** Reads Grimmory's statistics for the books of a selection. Throws StatisticRefused when Grimmory refuses one. */
  const statistics = (selection: BookSelection, signal: AbortSignal) => {
    const read = async <T>(path: string, params: Record<string, string> = {}): Promise<T | undefined> => {
      const result = await client.get<T>(`stats/${path}`, { ...selectionParams(selection), ...params }, { signal });
      if (!result.success) throw new StatisticRefused(result);
      return result.data;
    };
    return {
      distribution: async (path: string): Promise<Distribution> => (await read<Distribution>(path)) ?? { rows: [] },
      rows: async <T>(path: string, params?: Record<string, string>): Promise<T[]> => (await read<StatRows<T>>(path, params))?.rows ?? [],
    };
  };

  /** The answer, or the refusal of the statistic that Grimmory did not give. */
  const orRefusal = async (permission: 'canAccessUserStats' | 'canAccessLibraryStats', answer: () => Promise<FormattedResponse>) => {
    try {
      return await answer();
    } catch (error) {
      if (!(error instanceof StatisticRefused)) throw error;
      const what = permission === 'canAccessUserStats' ? 'reading' : 'library';
      return failure(formatter, error.result, {
        forbidden: `This account may not see ${what} statistics (the "${PERMISSION_LABELS[permission]}" permission is missing)`,
      });
    }
  };

  // -- grimmory_get_stats ----------------------------------------------------

  server.registerTool(
    'grimmory_get_stats',
    {
      description:
        "Reading statistics of this account, for all books or a selection: books per read status and per personal " +
        'rating (1-10), and the progress at which unfinished books were left. On request also the average rating by ' +
        'book length and by decade, the comparison with outside ratings, and the reading profile. For what the library ' +
        'holds, use grimmory_get_library_stats.',
      inputSchema: GetStatsInputSchema,
      outputSchema: GetStatsOutputSchema,
      annotations: READ_ONLY,
      permission: 'canAccessUserStats',
    },
    async (args, ctx) => {
      const { distribution, rows } = statistics(args, ctx.mcpReq.signal);
      const sources: Record<ReadingStatistic, () => Promise<Omit<ReadingStatistics, 'selection'>>> = {
        status: async () => ({ status: await distribution('reading/distribution/status') }),
        rating: async () => ({ rating: await distribution('reading/distribution/rating') }),
        stopped: async () => ({ stopped: await distribution('reading/distribution/stopped') }),
        length: async () => ({ length: ratingsByLength(await rows('reading/length')) }),
        decade: async () => ({ decade: ratingsByDecade(await rows('reading/decade')) }),
        outside: async () => ({ outside: compareRatings(await rows('reading/comparison')) }),
        profile: async () => ({ profile: scoresByProfile(await rows('reading/profile')) }),
      };
      return orRefusal('canAccessUserStats', async () => {
        const read = await Promise.all(args.statistics.map((name) => sources[name]()));
        const report: ReadingStatistics = { selection: selectionNote(args) ?? ALL_BOOKS };
        Object.assign(report, ...read);
        return formatter.formatReadingStatistics(report, args.response_format);
      });
    },
  );

  // -- grimmory_get_library_stats --------------------------------------------

  server.registerTool(
    'grimmory_get_library_stats',
    {
      description:
        'What the library holds, for all books this account can see or a selection: books per format, language, ' +
        'metadata score, page count band and publication decade, and the top 10 authors, genres, series, publishers, ' +
        'tags or moods by number of books, books read or average rating. A book with several formats counts for each. ' +
        'To count the books of every author, genre or other value, use grimmory_list_facets.',
      inputSchema: GetLibraryStatsInputSchema,
      outputSchema: GetLibraryStatsOutputSchema,
      annotations: READ_ONLY,
      permission: 'canAccessLibraryStats',
    },
    async (args, ctx) => {
      const { distribution, rows } = statistics(args, ctx.mcpReq.signal);
      return orRefusal('canAccessLibraryStats', async () => {
        const [format, language, metadataScore, pages, publicationYear, ...rankings] = await Promise.all([
          distribution('library/distribution/format'),
          distribution('library/distribution/language'),
          distribution('library/distribution/metadata_score'),
          distribution('library/distribution/page_band'),
          distribution('library/distribution/publication_year'),
          ...args.top.map((kind) => rows<TopName>(apiPath`library/top/${kind}`, { by: args.by })),
        ]);
        const report: LibraryStatistics = {
          selection: selectionNote(args) ?? ALL_BOOKS,
          distributions: {
            format,
            language,
            metadataScore: byMetadataScore(metadataScore),
            pages: byPageBand(pages),
            publicationDecade: byDecade(publicationYear),
          },
        };
        if (args.top.length > 0) {
          report.rankedBy = args.by;
          report.top = Object.fromEntries(args.top.map((kind, index) => [kind, rankedNames(rankings[index]!)]));
        }
        return formatter.formatLibraryStatistics(report, args.response_format);
      });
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
