// ============================================================================
// Grimmory MCP Server — Statistics, Recommendation and Notebook Tools
// ============================================================================

import type { ApiResponse, GrimmoryClient } from '../services/grimmory-client.js';
import { apiPath } from '../services/grimmory-client.js';
import type { FormattedResponse, ResponseFormatter } from '../services/response-formatter.js';
import { RECOMMENDATION_LIMIT } from '../constants.js';
import { NOTEBOOK_ENTRY_TYPES, type ReadingStatistic } from '../enums.js';
import { localClock, mondayOf, parsePeriod, serverTimeZone } from '../period.js';
import { PERMISSION_LABELS } from '../permissions.js';
import {
  GetLibraryStatsInputSchema,
  GetNotebookInputSchema,
  GetReadingActivityInputSchema,
  GetSimilarBooksInputSchema,
  GetStatsInputSchema,
  ListSeriesInputSchema,
} from '../schemas/index.js';
import {
  GetLibraryStatsOutputSchema,
  GetNotebookOutputSchema,
  GetReadingActivityOutputSchema,
  GetSimilarBooksOutputSchema,
  GetStatsOutputSchema,
  ListSeriesOutputSchema,
} from '../schemas/output.js';
import {
  bookActivity,
  byDecade,
  byMetadataScore,
  byPageBand,
  compareRatings,
  daysToFinish,
  minutes,
  rankedNames,
  ratingsByDecade,
  ratingsByLength,
  readingTime,
  scoresByProfile,
  seriesCounts,
  seriesProgress,
  titleOf,
  type LibraryStatistics,
  type ReadingActivity,
  type ReadingStatistics,
} from '../statistics.js';
import type {
  ActivityMonth,
  Book,
  Distribution,
  FinishTimes,
  GenreTime,
  NotebookEntry,
  PagedModel,
  ReadingDays,
  ReadingSlots,
  ReadingWeek,
  SeriesStatsPage,
  SeriesTotals,
  StatRows,
  TopName,
} from '../types.js';
import { asArray, failure, READ_ONLY, selectionNote, selectionParams, type BookSelection, type ToolServer } from './common.js';

/** What a statistic without a selection covers. */
const ALL_BOOKS = 'For all books this account can see.';

/** What the figures of grimmory_get_reading_activity rest on. */
const SESSIONS_ONLY =
  "Reading time counts only recorded sessions: those in Grimmory's web reader and those that other apps send. Progress synced from a " +
  'Kobo or KOReader has none. A session counts in full for the day and hour in which it began.';
const FINISH_DATE = 'A book counts as finished on its finish date: the day it was marked as read, unless another date was set.';
const FROM_FIRST_SESSION = 'The days to finish run from the first session of a book, and leave out books without one.';
const ALL_TIME_STREAKS = 'The streaks are of all time, not only of the year.';
const PER_GENRE = 'The time of a book counts for each of its genres.';
const WEEK_FULL = 'Grimmory lists at most 200 sessions of a week, the earliest first; the reading time counts all of them.';
const BEGAN_BEFORE = 'The first session began before the week, so the reading time does not count it.';

/** Grimmory gives ten series per page; grimmory_list_series puts five of its pages into one. */
const GRIMMORY_SERIES_PAGE = 10;
const SERIES_PAGES = 5;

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
      read,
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

  // -- grimmory_get_reading_activity -----------------------------------------

  server.registerTool(
    'grimmory_get_reading_activity',
    {
      description:
        'How much this account read in a period, and when, for all books or a selection: reading time in all, per weekday and per ' +
        'hour, books added and finished, pages finished, the change of the backlog and the days with reading. A month adds the ' +
        'sessions per day, a year the reading streaks and the days it took to finish the books, all time the streaks and the ' +
        'reading time per genre. A week has only the reading time and its single sessions. For the finished books themselves, ' +
        'use grimmory_list_books with sort "dateFinished".',
      inputSchema: GetReadingActivityInputSchema,
      outputSchema: GetReadingActivityOutputSchema,
      annotations: READ_ONLY,
      permission: 'canAccessUserStats',
    },
    async (args, ctx) => {
      const timeZone = args.timeZone ?? serverTimeZone();
      const clock = localClock(timeZone);
      const thisYear = clock(new Date()).slice(0, 4);
      const period = args.period ?? parsePeriod(thisYear)!;
      const { read, rows } = statistics(args, ctx.mcpReq.signal);
      const tz = { tz: timeZone };

      const time = async () => readingTime((await read<ReadingSlots>('reading/slots', { ...tz, period: period.text })) ?? { rows: [], days: [] });
      const books = async () => bookActivity(period, await rows<ActivityMonth>('reading/activity', tz));
      /** The days of a year with reading, with the streaks and the number of such days of all time. */
      const days = async (year: string) => {
        const answer = await read<ReadingDays>('reading/days', { ...tz, year });
        const { readingDays, ...streaks } = answer?.streaks ?? { current: 0, longest: 0, readingDays: 0 };
        return { rows: answer?.rows ?? [], streaks, readingDays };
      };

      const figures: Record<typeof period.kind, () => Promise<Omit<ReadingActivity, 'period' | 'timeZone' | 'selection'>>> = {
        all: async () => {
          const [readingTime, counts, { streaks, readingDays }, genres] = await Promise.all([
            time(),
            books(),
            days(thisYear),
            rows<GenreTime>('reading/genres', tz),
          ]);
          return {
            readingTime,
            books: counts,
            readingDays,
            streaks,
            genres: genres.map(({ genre, seconds }) => ({ genre, minutes: minutes(seconds) })),
            notes: [SESSIONS_ONLY, FINISH_DATE, PER_GENRE],
          };
        },
        year: async () => {
          const [readingTime, counts, year, times] = await Promise.all([
            time(),
            books(),
            days(period.text),
            read<FinishTimes>('reading/days-to-finish', { ...tz, year: period.text }),
          ]);
          return {
            readingTime,
            books: counts,
            readingDays: year.rows.length,
            streaks: year.streaks,
            daysToFinish: daysToFinish(times ?? { rows: [] }),
            notes: [SESSIONS_ONLY, FINISH_DATE, FROM_FIRST_SESSION, ALL_TIME_STREAKS],
          };
        },
        month: async () => {
          const [readingTime, counts, year] = await Promise.all([time(), books(), days(period.text.slice(0, 4))]);
          const month = year.rows.filter(({ day }) => day.startsWith(period.text));
          return {
            readingTime,
            books: counts,
            readingDays: month.length,
            sessionsPerDay: Object.fromEntries(month.map(({ day, sessions }) => [day, sessions])),
            notes: [SESSIONS_ONLY, FINISH_DATE],
          };
        },
        week: async () => {
          const [readingTime, week] = await Promise.all([time(), read<ReadingWeek>('reading/week', { ...tz, week: period.text })]);
          const sessions = (week?.rows ?? []).map((session) => ({
            bookId: session.bookId,
            title: titleOf(session),
            start: clock(new Date(session.start)),
            end: clock(new Date(session.end)),
          }));
          const early = sessions[0] !== undefined && sessions[0].start < mondayOf(period.text)!;
          return { readingTime, sessions, notes: [SESSIONS_ONLY, ...(early ? [BEGAN_BEFORE] : []), ...(week?.truncated ? [WEEK_FULL] : [])] };
        },
      };

      return orRefusal('canAccessUserStats', async () => {
        const report = { period: period.text, timeZone, selection: selectionNote(args) ?? ALL_BOOKS, ...(await figures[period.kind]()) };
        return formatter.formatReadingActivity(report, args.response_format);
      });
    },
  );

  // -- grimmory_list_series --------------------------------------------------

  server.registerTool(
    'grimmory_list_series',
    {
      description:
        "This account's progress in each series, for all books or a selection, 50 series per page: the state of the series, its books, " +
        'how many are read, the share read, the average personal rating (1-10) and the title to read next. The first page adds the ' +
        'totals of all series of the selection, whatever name and state ask for. For the books of one series, use grimmory_get_series.',
      inputSchema: ListSeriesInputSchema,
      outputSchema: ListSeriesOutputSchema,
      annotations: READ_ONLY,
      permission: 'canAccessUserStats',
    },
    async (args, ctx) => {
      const { read } = statistics(args, ctx.mcpReq.signal);
      const filter = { ...(args.name ? { search: args.name } : {}), ...(args.state ? { state: args.state } : {}), sort: args.sort };
      const seriesPage = async (page: number) =>
        (await read<SeriesStatsPage>('reading/series', { ...filter, page: String(page) })) ?? { rows: [], matching: 0 };

      return orRefusal('canAccessUserStats', async () => {
        const first = args.page * SERIES_PAGES;
        const [start, totals] = await Promise.all([
          seriesPage(first),
          args.page === 0 ? read<SeriesTotals>('reading/series/summary') : undefined,
        ]);
        const last = Math.min(first + SERIES_PAGES, Math.ceil(start.matching / GRIMMORY_SERIES_PAGE));
        const rest = await Promise.all(Array.from({ length: Math.max(0, last - first - 1) }, (_, index) => seriesPage(first + 1 + index)));
        const size = SERIES_PAGES * GRIMMORY_SERIES_PAGE;
        return formatter.formatSeriesList(
          [start, ...rest].flatMap(({ rows }) => rows).map(seriesProgress),
          { number: args.page, size, totalElements: start.matching, totalPages: Math.ceil(start.matching / size) },
          selectionNote(args) ?? ALL_BOOKS,
          totals && seriesCounts(totals),
          args.response_format,
        );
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

  server.registerTool(
    'grimmory_get_similar_books',
    {
      description:
        "Find books in the library that are similar to a given book, as Grimmory's recommender ranks them: the best match " +
        "first, none of the same series, at most 3 per author and 25 in all. It goes by the book, not by the user's taste, " +
        'and includes books they have read. For the other books of its series use grimmory_get_series, and for books by ' +
        'author or genre grimmory_list_books. Grimmory keeps a list until it next works out its recommendations, so new ' +
        'books can be missing; an empty list means that it found none.',
      inputSchema: GetSimilarBooksInputSchema,
      outputSchema: GetSimilarBooksOutputSchema,
      annotations: READ_ONLY,
    },
    similarBooks,
  );

  server.registerTool(
    'grimmory_get_recommendations',
    {
      description:
        'Deprecated: use grimmory_get_similar_books, which takes the same arguments and gives the same answer. Finds books ' +
        'in the library that are similar to a given book, the best match first, at most 25. This old name will be removed ' +
        'in a later release.',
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
