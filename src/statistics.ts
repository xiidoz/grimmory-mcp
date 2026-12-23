/**
 * Grimmory MCP Server - Statistics
 *
 * Grimmory gives the statistics as the cells of its charts, such as one number of books for each pair of page count
 * band and rating. The functions here condense them into one row per band, decade or name.
 */

import { METADATA_SCORE_BANDS, PAGE_BANDS, type LibraryDistribution, type TopKind, type TopMeasure } from './enums.js';
import type { ComparisonCell, DecadeCell, Distribution, LengthCell, ProfileRow, TopName } from './types.js';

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
