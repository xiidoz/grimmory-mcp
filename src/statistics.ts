/**
 * Grimmory MCP Server - Statistics
 *
 * Grimmory gives the statistics as the cells of its charts, such as one number of books for each pair of page count
 * band and rating. The functions here condense them into one row per band, decade, name, weekday or hour.
 */

import { METADATA_SCORE_BANDS, PAGE_BANDS, type LibraryDistribution, type TopKind, type TopMeasure } from './enums.js';
import type { Period } from './period.js';
import type {
  ActivityMonth,
  ComparisonCell,
  DecadeCell,
  Distribution,
  FinishedBook,
  FinishTimes,
  LengthCell,
  ProfileRow,
  ReadingSlots,
  SeriesStats,
  SeriesTotals,
  TopName,
} from './types.js';

/** The statistics of grimmory_get_stats: those asked for, and the books they count. */
export interface ReadingStatistics {
  selection: string;
  status?: Distribution;
  rating?: Distribution;
  stopped?: Distribution;
  length?: RatedGroup[];
  decade?: RatedGroup[];
  outside?: OutsideComparison;
  profile?: Record<string, Record<string, number>>;
}

/** The statistics of grimmory_get_library_stats, with the top lists asked for and what they are ranked by. */
export interface LibraryStatistics {
  selection: string;
  distributions: Record<LibraryDistribution, Distribution>;
  rankedBy?: TopMeasure;
  top?: Partial<Record<TopKind, RankedName[]>>;
}

/** Rated books of a page count band or decade. */
export interface RatedGroup {
  value: string | number;
  books: number;
  averageRating: number;
}

/** The account's ratings against the outside ones, on the 1-10 scale. */
export interface OutsideComparison {
  books: number;
  higher: number;
  same: number;
  lower: number;
  /** Left out when no book has both ratings. */
  averageDifference?: number;
}

/** A name of a top list, with how many of its books the account has read and its average rating of them. */
export interface RankedName {
  name: string;
  books: number;
  read: number;
  averageRating?: number;
}

/** The answer of grimmory_get_reading_activity: what Grimmory has for the period. */
export interface ReadingActivity {
  period: string;
  timeZone: string;
  selection: string;
  readingTime: ReadingTime;
  books?: BookActivity;
  /** The number of days with a session. */
  readingDays?: number;
  sessionsPerDay?: Record<string, number>;
  streaks?: { current: number; longest: number };
  genres?: Array<{ genre: string; minutes: number }>;
  daysToFinish?: DaysToFinish;
  sessions?: Array<{ bookId: number; title: string; start: string; end: string }>;
  notes: string[];
}

/** A series of grimmory_list_series, with the account's progress in it. */
export interface SeriesProgress {
  series: string;
  state: string;
  books: number;
  read: number;
  percentRead?: number;
  averageRating?: number;
  nextToRead?: string;
}

/** All series of a selection, by their state. */
export interface SeriesCounts {
  series: number;
  completed: number;
  inProgress: number;
  notStarted: number;
  averagePercentRead?: number;
}

export interface ReadingTime {
  minutes: number;
  /** All seven, with how many of them the period had since the first session. */
  weekdays: Array<{ weekday: string; minutes: number; days: number }>;
  /** The hours in which reading began. */
  hours: Array<{ hour: number; minutes: number }>;
}

interface BookCounts {
  added: number;
  finished: number;
  pagesFinished: number;
  backlogChange: number;
}

/** The books of a period, and of each of its months or years with any. */
export interface BookActivity extends BookCounts {
  breakdown?: Array<{ period: string } & BookCounts>;
}

export interface DaysToFinish {
  books: number;
  median?: number;
  quickest?: { title: string; days: number };
  longest?: { title: string; days: number };
  /** With up to five titles each, the quickest first. */
  bands: Array<{ band: string; books: number; titles: Array<{ title: string; days: number }> }>;
}

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

const round = (value: number) => Math.round(value * 100) / 100;

/** Where a value stands: in the order given, then the values Grimmory may add, then the books without one. */
function rank(value: string | number | null, order: readonly string[]): number {
  if (value === null) return order.length + 1;
  const index = order.indexOf(String(value));
  return index === -1 ? order.length : index;
}

/** The average rating per group, of cells that count books per group and rating. */
function rateGroups(cells: Array<{ value: string | number; rating: number; books: number }>): RatedGroup[] {
  const groups = new Map<string | number, { books: number; ratings: number }>();
  for (const { value, rating, books } of cells) {
    const group = groups.get(value) ?? { books: 0, ratings: 0 };
    groups.set(value, { books: group.books + books, ratings: group.ratings + rating * books });
  }
  return [...groups].map(([value, { books, ratings }]) => ({ value, books, averageRating: round(ratings / books) }));
}

/** The average rating per page count band, from the shortest books to the longest. */
export function ratingsByLength(cells: LengthCell[]): RatedGroup[] {
  return rateGroups(cells.map(({ band, ...cell }) => ({ value: band, ...cell }))).sort(
    (a, b) => rank(a.value, PAGE_BANDS) - rank(b.value, PAGE_BANDS),
  );
}

/** The average rating per publication decade, the oldest first. */
export function ratingsByDecade(cells: DecadeCell[]): RatedGroup[] {
  return rateGroups(cells.map(({ decade, ...cell }) => ({ value: decade, ...cell }))).sort((a, b) => Number(a.value) - Number(b.value));
}

/** How the account rates against the outside ratings. */
export function compareRatings(cells: ComparisonCell[]): OutsideComparison {
  const count = (kept: (cell: ComparisonCell) => boolean) => cells.filter(kept).reduce((sum, cell) => sum + cell.books, 0);
  const books = count(() => true);
  // Grimmory adds the differences up in stars, of which two points of a personal rating make one.
  const difference = 2 * cells.reduce((sum, cell) => sum + cell.gapSum, 0);
  return {
    books,
    higher: count((cell) => cell.rating > cell.outside),
    same: count((cell) => cell.rating === cell.outside),
    lower: count((cell) => cell.rating < cell.outside),
    ...(books > 0 ? { averageDifference: round(difference / books) } : {}),
  };
}

/** The scores by profile and trait, such as {dna: {adventurous: 80}}. */
export function scoresByProfile(rows: ProfileRow[]): Record<string, Record<string, number>> {
  const profiles: Record<string, Record<string, number>> = {};
  for (const { profile, trait, score } of rows) (profiles[profile] ??= {})[trait] = score;
  return profiles;
}

function sortRows(distribution: Distribution, order: readonly string[]): Distribution {
  return { ...distribution, rows: [...distribution.rows].sort((a, b) => rank(a.value, order) - rank(b.value, order)) };
}

/** Books per page count band, from the shortest books to the longest, the books without a page count last. */
export function byPageBand(distribution: Distribution): Distribution {
  return sortRows(distribution, PAGE_BANDS);
}

/** Books per band of the metadata score, from the best to the worst, with the average score. */
export function byMetadataScore(distribution: Distribution): Distribution {
  const { average, ...rest } = sortRows(distribution, METADATA_SCORE_BANDS);
  return { ...rest, ...(average == null ? {} : { average: round(average) }) };
}

/** Books per publication decade, the oldest first, the books without a date last. */
export function byDecade(distribution: Distribution): Distribution {
  const decades = new Map<number | null, number>();
  for (const { value, books } of distribution.rows) {
    const decade = value === null ? null : Math.floor(Number(value) / 10) * 10;
    decades.set(decade, (decades.get(decade) ?? 0) + books);
  }
  const rows: Distribution['rows'] = [...decades].map(([value, books]) => ({ value, books }));
  return { rows: rows.sort((a, b) => Number(a.value ?? Infinity) - Number(b.value ?? Infinity)) };
}

/** The names of a top list, in Grimmory's order. */
export function rankedNames(rows: TopName[]): RankedName[] {
  return rows.map(({ name, books, statuses, rating }) => ({
    name,
    books,
    read: (statuses ?? []).find(({ status }) => status === 'READ')?.books ?? 0,
    ...(rating == null ? {} : { averageRating: round(rating) }),
  }));
}

export const minutes = (seconds: number) => Math.round(seconds / 60);

export function seriesProgress({ series, state, books, read, completion, rating, nextUnread }: SeriesStats): SeriesProgress {
  return {
    series,
    state,
    books,
    read,
    ...(completion == null ? {} : { percentRead: round(completion * 100) }),
    ...(rating == null ? {} : { averageRating: round(rating) }),
    ...(nextUnread == null ? {} : { nextToRead: nextUnread }),
  };
}

export function seriesCounts({ total, completed, inProgress, notStarted, averageCompletion }: SeriesTotals): SeriesCounts {
  return {
    series: total,
    completed,
    inProgress,
    notStarted,
    ...(averageCompletion == null ? {} : { averagePercentRead: round(averageCompletion * 100) }),
  };
}

/** The title of a book, which Grimmory may not have. */
export const titleOf = (book: { title: string | null }) => book.title ?? 'Untitled';

/** The reading time in all, per weekday and per hour. */
export function readingTime({ rows, days }: ReadingSlots): ReadingTime {
  const sum = (kept: (row: ReadingSlots['rows'][number]) => boolean) =>
    minutes(rows.filter(kept).reduce((seconds, row) => seconds + row.seconds, 0));
  const hours = [...new Set(rows.map((row) => row.hour))].sort((a, b) => a - b);
  return {
    minutes: sum(() => true),
    weekdays: WEEKDAYS.map((weekday, index) => ({ weekday, minutes: sum((row) => row.weekday === index + 1), days: days[index] ?? 0 })),
    hours: hours.map((hour) => ({ hour, minutes: sum((row) => row.hour === hour) })),
  };
}

/** The books of a period: of all time per year, of a year per month. */
export function bookActivity({ kind, text }: Period, months: ActivityMonth[]): BookActivity {
  const count = (rows: ActivityMonth[]): BookCounts => {
    const sum = (value: (row: ActivityMonth) => number) => rows.reduce((total, row) => total + value(row), 0);
    return {
      added: sum((row) => row.added),
      finished: sum((row) => row.finished),
      pagesFinished: sum((row) => row.finishedPages),
      backlogChange: sum((row) => row.backlogChange),
    };
  };
  const rows = kind === 'all' ? months : months.filter(({ month }) => month.startsWith(text));
  if (kind === 'month') return count(rows);
  const partOf = ({ month }: ActivityMonth) => (kind === 'all' ? month.slice(0, 4) : month);
  const parts = [...new Set(rows.map(partOf))];
  return { ...count(rows), breakdown: parts.map((period) => ({ period, ...count(rows.filter((row) => partOf(row) === period)) })) };
}

/** The days from the first session of a book to its finish date. */
export function daysToFinish({ rows, median, quickest, longest }: FinishTimes): DaysToFinish {
  const finished = (book: FinishedBook) => ({ title: titleOf(book), days: book.days });
  return {
    books: rows.reduce((sum, row) => sum + row.books, 0),
    ...(median == null ? {} : { median }),
    ...(quickest ? { quickest: finished(quickest) } : {}),
    ...(longest ? { longest: finished(longest) } : {}),
    bands: rows.map(({ band, books, titles }) => ({ band, books, titles: titles.map(finished) })),
  };
}
