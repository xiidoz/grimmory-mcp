// ============================================================================
// Grimmory MCP Server — Response formatting
// ============================================================================
//
// Every answer carries its data as structured content, an object, and a text:
// the same object as compact JSON, or a Markdown summary, as response_format
// asks. JSON is never cut in the middle: lists lose items from the end (and say
// how many), long strings are shortened. Markdown output is built item by item
// in the same way.

import { CHARACTER_LIMIT } from '../constants.js';
import type {
  AuthorDetails,
  AuthorSummary,
  Book,
  BookFile,
  BookMetadata,
  BookNote,
  BookReview,
  BrowsePage,
  Distribution,
  DuplicateGroup,
  FacetGroupsResponse,
  FacetLink,
  Library,
  MagicShelf,
  MagicShelfGroup,
  MagicShelfRule,
  MetadataProviderStatus,
  NotebookEntry,
  PagedModel,
  Shelf,
} from '../types.js';
import { TOP_KINDS } from '../enums.js';
import type { BookMoves, PatternSource } from '../naming-pattern.js';
import type { LibraryStatistics, RatedGroup, ReadingActivity, ReadingStatistics, SeriesCounts, SeriesProgress } from '../statistics.js';
import type { PathCollisions, PathMeeting } from '../tools/path-check.js';
import { andList, fitCount, fitItems, fitValue, stripHtml, truncateText, type FittedValue } from '../utils.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type ResponseFormat = 'json' | 'markdown';

export interface FormattedResponse {
  content: Array<{
    type: 'text';
    text: string;
  }>;
  /** The answer's data. Only an error without a report has none. */
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
  /** Index signature required for MCP CallToolResult compatibility. */
  [key: string]: unknown;
}

/** Paging facts shown with a list. */
export interface PageInfo {
  /** Zero-based page number. */
  number: number;
  size: number;
  totalElements: number;
  totalPages: number;
  /** With each series listed as one item: the number of books that the items of all pages hold. */
  totalBooks?: number;
}

interface ListOptions<T> {
  title: string;
  /** One markdown block per item. */
  markdown: (item: T) => string;
  /** The JSON form of one item; defaults to the item itself. */
  json?: (item: T) => unknown;
  page?: PageInfo;
  /** Extra lines under the title (markdown) or an extra `note` (JSON). */
  note?: string;
  /** Lines under the title in Markdown only, for facts that the JSON form has as fields. */
  header?: string;
  /** Fields added to the JSON form, beside the items. */
  fields?: Record<string, unknown>;
  /** How to see the items that the size limit leaves out; by default with a smaller page size. */
  advice?: string;
  empty?: string;
}

/**
 * What a tool adds to the object it answers with: fields of its own, and advice for the reader. In the structured
 * content they stand beside the object's fields, the advice as entries of `notes`; in Markdown they follow it.
 */
export interface Extras {
  fields?: Record<string, unknown>;
  notes?: string[];
  /** The paragraphs that the Markdown shows for the fields and the notes; the notes when not given. */
  markdown?: string[];
}

/** Several tools' extras as one. */
export function joinExtras(...all: Array<Extras | undefined>): Extras {
  const given = all.filter((extras): extras is Extras => extras !== undefined);
  return {
    fields: Object.assign({}, ...given.map((extras) => extras.fields)) as Record<string, unknown>,
    notes: given.flatMap((extras) => extras.notes ?? []),
    markdown: given.flatMap((extras) => extras.markdown ?? extras.notes ?? []),
  };
}

interface FormatOptions<T> {
  /** For Markdown without a renderer: the heading above the JSON. */
  title?: string;
  markdown?: (data: T) => string;
  isError?: boolean;
  /**
   * The key that the object stands under, beside the extras. Give it for Grimmory's own objects, so that a field
   * Grimmory adds can never meet one of the server's; without it, the extras join the object's own fields.
   */
  key?: string;
  extras?: Extras;
}

/** Where the files of books would go after a metadata change. */
export interface FilePreview {
  /** "Auto-Move Files on Metadata Update": on, off, or undefined when Grimmory's answer does not say. */
  autoMove: boolean | undefined;
  books: Array<{ bookId: number; title: string; libraryId?: number; pattern: string; patternSource: PatternSource } & BookMoves>;
  /** IDs of books that are missing or that the account cannot see. */
  missing: number[];
  /** Paths at which files of more than one of the books would end up. */
  sharedPaths: { path: string; bookIds: number[] }[];
}

/** A book that grimmory_move_files left out of a whole library, because where its files would go cannot be told. */
export interface LeftOutBook {
  bookId: number;
  title: string;
  reason: string;
}

/** What grimmory_move_files did, as it read the books again afterwards. Its lists hold at most MOVE_LIST_LIMIT books. */
export interface FileMoveReport {
  /** The books whose files moved; `from` and `to` name the library, or library folder, when the book changed it. */
  moved: Array<{ bookId: number; title: string; from?: string; to?: string; files: Array<{ from: string; to: string }> }>;
  /** How many books moved, also those the list leaves out. */
  movedCount: number;
  /** Books Grimmory was asked to move, and left as they were. */
  notMoved: Array<{ bookId: number; title: string }>;
  notMovedCount: number;
  /** Books asked to move that could not be read again. */
  unread: number[];
  /** Books that were not sent, after a request failed. */
  notSent: number[];
  /** Paths that files of several of the books now point at. */
  sharedPaths: Array<{ path: string; bookIds: number[] }>;
  /** Why the tool sent no further requests. */
  stopped?: string;
  /** For a whole library: the books left out, because where their files would go cannot be told. */
  leftOut?: LeftOutBook[];
  leftOutCount?: number;
  /** For a whole library: the books whose files still need moving after this call. */
  remaining?: number;
}

/** "book 4 "Emma" (why), book 5 "Persuasion" (why)" and how many more, for books left out of a whole library. */
export function leftOutText(books: readonly LeftOutBook[], total: number): string {
  const named = andList(books.map((book) => `book ${book.bookId} "${book.title}" (${book.reason.replace(/\.$/, '')})`));
  return total > books.length ? `${named}, and ${total - books.length} more` : named;
}

/** What grimmory_find_path_collisions found, with the libraries it went through. */
export interface PathCollisionReport extends PathCollisions {
  /** "Auto-Move Files on Metadata Update": on, off, or undefined when Grimmory's answer does not say. */
  autoMove: boolean | undefined;
  libraries: { libraryId: number; name?: string; pattern: string; patternSource: PatternSource }[];
  /** How many books were compared. */
  books: number;
}

/** Where a naming pattern comes from, as the file tools say it. */
export const PATTERN_SOURCE_WORDS: Record<PatternSource, string> = {
  library: "the library's own pattern",
  default: 'the default pattern',
  none: 'no pattern: files keep their names',
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Personal ratings run from 1 to 10. */
export function stars(rating: number | null | undefined): string {
  if (rating == null || Number.isNaN(rating)) return 'not rated';
  const full = Math.min(10, Math.max(0, Math.round(rating)));
  return `${'★'.repeat(full)}${'☆'.repeat(10 - full)} ${rating}/10`;
}

/** A book's title: Grimmory keeps it in the metadata, never in `Book.title`. */
export function bookTitle(book: Book): string {
  return book.metadata?.title || book.title || book.primaryFile?.fileName || `Book ${book.id ?? '?'}`;
}

/** The reading progress Grimmory reports, as a percentage, or undefined. */
export function bookProgress(book: Book): number | undefined {
  const candidates = [
    book.epubProgress,
    book.pdfProgress,
    book.cbxProgress,
    book.audiobookProgress,
    book.koreaderProgress,
    book.koboProgress,
  ];
  for (const progress of candidates) {
    if (progress && typeof progress.percentage === 'number') return progress.percentage;
  }
  return undefined;
}

function seriesLabel(metadata: BookMetadata | undefined): string | undefined {
  if (!metadata?.seriesName) return undefined;
  return metadata.seriesNumber != null ? `${metadata.seriesName} #${metadata.seriesNumber}` : metadata.seriesName;
}

function fileLabel(file: BookFile | undefined): string | undefined {
  if (!file) return undefined;
  const folder = file.fileSubPath?.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  const name = folder && file.fileName ? `${folder}/${file.fileName}` : file.fileName;
  const parts = [file.bookType, name, file.fileSizeKb != null ? `${file.fileSizeKb} KB` : undefined];
  const text = parts.filter(Boolean).join(', ');
  return text || undefined;
}

function line(label: string, value: string | number | boolean | null | undefined | readonly unknown[]): string | undefined {
  if (value == null || value === '') return undefined;
  if (Array.isArray(value)) return value.length ? `- **${label}:** ${value.join(', ')}` : undefined;
  return `- **${label}:** ${String(value)}`;
}

/** A book's IDs at the metadata providers, by the field names grimmory_update_book_metadata takes. */
const PROVIDER_ID_FIELDS = [
  'openlibraryId',
  'goodreadsId',
  'comicvineId',
  'hardcoverId',
  'hardcoverBookId',
  'googleId',
  'lubimyczytacId',
  'ranobedbId',
  'audibleId',
  'applebooksId',
  'doubanId',
] as const;

/** The providers' ratings and review counts, by the field names grimmory_update_book_metadata takes. */
const PROVIDER_RATING_FIELDS = [
  'amazonRating',
  'amazonReviewCount',
  'goodreadsRating',
  'goodreadsReviewCount',
  'hardcoverRating',
  'hardcoverReviewCount',
  'lubimyczytacRating',
  'ranobedbRating',
  'audibleRating',
  'audibleReviewCount',
  'applebooksRating',
  'applebooksReviewCount',
  'doubanRating',
  'doubanReviewCount',
] as const;

/** "goodreadsId 2956, googleId abc" for the fields that have a value. */
function namedValues(m: BookMetadata, fields: readonly string[]): string[] {
  return fields.flatMap((field) => {
    const value = m[field];
    return typeof value === 'string' || typeof value === 'number' ? (value === '' ? [] : [`${field} ${value}`]) : [];
  });
}

function lines(...entries: Array<string | undefined | false>): string {
  return entries.filter((entry): entry is string => typeof entry === 'string').join('\n');
}

function pageInfoFrom(page: BrowsePage<unknown>['page']): PageInfo {
  return {
    number: page.number,
    size: page.size,
    totalElements: page.totalElements,
    totalPages: page.totalPages,
    ...(page.totalMembers === undefined ? {} : { totalBooks: page.totalMembers }),
  };
}

/** "Book 7", "Books 7 and 8". */
function someBooks(ids: readonly number[]): string {
  return ids.length === 1 ? `Book ${ids[0]}` : `Books ${andList(ids)}`;
}

function books(n: number): string {
  return `${n} book${n === 1 ? '' : 's'}`;
}

function moreBooks(n: number): string {
  return `${n} more book${n === 1 ? '' : 's'}`;
}

function relations(link: { rel: string | string[] }): string[] {
  return Array.isArray(link.rel) ? link.rel : [link.rel];
}

/** Grimmory's match reasons of duplicates, in words. */
const DUPLICATE_REASONS: Record<string, string> = {
  ISBN: 'the same ISBN',
  EXTERNAL_ID: 'the same provider ID',
  TITLE_AUTHOR: 'the same title and an author in common',
  DIRECTORY: 'the same folder',
  FILENAME: 'the same file name',
};

/** The matches of grimmory_find_duplicates, in words. */
const DUPLICATE_MATCH_WORDS: Record<string, string> = {
  isbn: 'ISBN',
  external_id: 'provider ID',
  title_author: 'title with an author',
  directory: 'folder',
  filename: 'file name',
};

const RULE_OPERATORS: Record<string, string> = {
  equals: 'is',
  not_equals: 'is not',
  greater_than_equal_to: 'at least',
  less_than_equal_to: 'at most',
  includes_any: 'includes any of',
  includes_all: 'includes all of',
  excludes_all: 'includes none of',
};

function isRuleGroup(rule: MagicShelfRule | MagicShelfGroup): rule is MagicShelfGroup {
  return rule.type === 'group' || Array.isArray((rule as MagicShelfGroup).rules);
}

/** A value of a rule as text, without quotes. */
function plain(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value) ?? '';
}

function ruleValue(value: unknown): string {
  if (Array.isArray(value)) return value.map(ruleValue).join(', ');
  return typeof value === 'string' ? `"${value}"` : plain(value);
}

/** A magic shelf's rules in words, such as 'pageCount less than 10 and (categories includes any of "Poetry")'. */
export function describeRules(rule: MagicShelfRule | MagicShelfGroup, nested = false): string {
  if (isRuleGroup(rule)) {
    const parts = (rule.rules ?? []).map((entry) => describeRules(entry, true));
    if (parts.length === 0) return 'no rules';
    const text = parts.join(` ${rule.join ?? 'and'} `);
    return nested && parts.length > 1 ? `(${text})` : text;
  }
  const field = rule.field ?? 'field';
  switch (rule.operator) {
    case 'in_between':
      return `${field} between ${ruleValue(rule.valueStart)} and ${ruleValue(rule.valueEnd)}`;
    case 'is_empty':
    case 'is_not_empty':
      return `${field} ${rule.operator.replace(/_/g, ' ')}`;
    case 'within_last':
    case 'older_than':
      return `${field} ${rule.operator === 'within_last' ? 'within the last' : 'older than'} ${plain(rule.value)} ${plain(rule.valueEnd ?? 'days')}`;
    case 'this_period':
      return `${field} this ${plain(rule.value ?? 'year')}`;
    default:
      return `${field} ${RULE_OPERATORS[rule.operator ?? ''] ?? (rule.operator ?? '').replace(/_/g, ' ')} ${ruleValue(rule.value)}`;
  }
}

/** A magic shelf with its rules, and how many of the account's books it holds. */
export interface MagicShelfEntry {
  id?: number;
  name?: string;
  isPublic: boolean;
  bookCount?: number;
  /** The rules, or their JSON text when it cannot be read. */
  rules: MagicShelfGroup | string;
}

export function magicShelfEntry(shelf: MagicShelf, bookCount: number | undefined): MagicShelfEntry {
  let rules: MagicShelfGroup | string = shelf.filterJson ?? '';
  try {
    rules = JSON.parse(shelf.filterJson ?? '') as MagicShelfGroup;
  } catch {
    // Kept as text.
  }
  return { id: shelf.id, name: shelf.name, isPublic: shelf.isPublic === true, ...(bookCount === undefined ? {} : { bookCount }), rules };
}

/** The books of a series in the order of their numbers, as grimmory_get_series gives them. */
export interface SeriesReport {
  series: string;
  libraryId?: number;
  /** The total that the series' first book gives, and that book. */
  total?: number;
  totalFrom?: number;
  books: Book[];
  /** Whole numbers from 1 to the total, or to the highest number, that no book has. */
  missing: number[];
  /** Numbers that several books have. */
  shared: { number: number; bookIds: number[] }[];
  /** Books beyond the ones listed, when the series has more than the tool reads. */
  notRead?: number;
}

/** One value of a facet, as grimmory_list_facets gives it. */
export interface FacetValue {
  value: string;
  books: number;
  /** The request selected the value. */
  selected?: true;
}

function facetValue(link: FacetLink): FacetValue {
  return {
    value: link.value ?? '',
    books: link.properties?.numberOfItems ?? 0,
    ...(relations(link).includes('self') ? { selected: true as const } : {}),
  };
}

/** Compact view of a book for lists. `get_book` returns the full record. */
export function summariseBook(book: Book): Record<string, unknown> {
  const m = book.metadata;
  const summary: Record<string, unknown> = {
    id: book.id,
    title: bookTitle(book),
    subtitle: m?.subtitle,
    authors: m?.authors,
    series: m?.seriesName ? { name: m.seriesName, number: m.seriesNumber } : undefined,
    publishedDate: m?.publishedDate,
    language: m?.language,
    pageCount: m?.pageCount,
    genres: m?.categories,
    tags: m?.tags,
    readStatus: book.readStatus,
    personalRating: book.personalRating,
    progressPercent: bookProgress(book),
    library: book.libraryId != null ? { id: book.libraryId, name: book.libraryName } : undefined,
    fileType: book.primaryFile?.bookType,
    addedOn: book.addedOn,
    lastReadTime: book.lastReadTime,
    dateFinished: book.dateFinished,
    seriesBookIds: book.seriesBookIds,
  };
  for (const key of Object.keys(summary)) {
    const value = summary[key];
    if (value === undefined || value === null || (Array.isArray(value) && value.length === 0)) delete summary[key];
  }
  return summary;
}

/** A Markdown table, or a sentence when it has no rows. */
function table(columns: string[], rows: Array<Array<string | number>>): string {
  if (rows.length === 0) return 'No data.';
  const line = (cells: Array<string | number>) => `| ${cells.map((cell) => String(cell).replaceAll('|', '\\|')).join(' | ')} |`;
  return [line(columns), `|${'---|'.repeat(columns.length)}`, ...rows.map(line)].join('\n');
}

function distributionTable({ rows, other, average }: Distribution): string {
  const counts = (rows ?? []).map((row): [string | number, number] => [row.value ?? 'none', row.books]);
  if (other) counts.push(['other', other]);
  return table(['Value', 'Books'], counts) + (average == null ? '' : `\n\nAverage: ${average}`);
}

/** "45 min", "2 h", "2 h 5 min". */
function duration(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return [hours > 0 ? `${hours} h` : '', rest > 0 || hours === 0 ? `${rest} min` : ''].filter(Boolean).join(' ');
}

function inDays(n: number): string {
  return `${n} day${n === 1 ? '' : 's'}`;
}

function ratingTable(groups: RatedGroup[]): string {
  return table(['Value', 'Books', 'Average rating'], groups.map((group) => [group.value, group.books, group.averageRating]));
}

// ---------------------------------------------------------------------------
// ResponseFormatter
// ---------------------------------------------------------------------------

export class ResponseFormatter {
  constructor(private readonly limit: number = CHARACTER_LIMIT) {}

  // -- generic ---------------------------------------------------------------

  /**
   * Answer with an object: as structured content, and as compact JSON or Markdown from `markdown` (a JSON code block
   * when no renderer is given). A result too large to fit even with its strings shortened becomes an error.
   */
  format<T extends object>(data: T, format: ResponseFormat, options: FormatOptions<T> = {}): FormattedResponse {
    const { extras, key } = options;
    const notes = extras?.notes ?? [];
    const structured: Record<string, unknown> = {
      ...(key ? { [key]: data } : (data as Record<string, unknown>)),
      ...extras?.fields,
      ...(notes.length > 0 ? { notes } : {}),
    };
    const fitted = fitValue(structured, this.limit);
    if (!fitted) return this.tooLarge(structured);
    if (format === 'json') return this.answer(fitted, fitted.json, options.isError);

    let text: string;
    if (options.markdown) {
      text = options.markdown(data);
    } else {
      const header = options.title ? `# ${options.title}\n\n` : '';
      const json = (fitValue(data, this.limit - header.length - 12) ?? fitted).json;
      text = `${header}\`\`\`json\n${json}\n\`\`\``;
    }
    const after = extras?.markdown ?? notes;
    if (after.length > 0) text = [text, ...after].join('\n\n');
    return this.answer(fitted, truncateText(text, this.limit), options.isError);
  }

  /**
   * A sentence, such as a confirmation, as `{message, ...details}`: the details are what the tool knows of what it
   * did, such as the IDs it changed. Markdown shows the sentence.
   */
  message(message: string, format: ResponseFormat = 'json', details: Record<string, unknown> = {}, extras?: Extras): FormattedResponse {
    return this.format({ message, ...details }, format, { markdown: () => message, ...(extras ? { extras } : {}) });
  }

  /** A tool error the model can read and act on. */
  formatError(error: string): FormattedResponse {
    return {
      content: [{ type: 'text', text: truncateText(`Error: ${error}`, this.limit) }],
      isError: true,
    };
  }

  /** The structured content is read back from the JSON, so that it holds exactly what the JSON text holds. */
  private answer(fitted: FittedValue<Record<string, unknown>>, text: string, isError?: boolean): FormattedResponse {
    const structuredContent = JSON.parse(fitted.json) as Record<string, unknown>;
    return { content: [{ type: 'text', text }], structuredContent, ...(isError ? { isError: true } : {}) };
  }

  private tooLarge(value: unknown): FormattedResponse {
    const size = (JSON.stringify(value) ?? '').length;
    return this.formatError(
      `The result is too large to show (${size} characters of JSON, more than ${this.limit}). Ask for fewer items or a single item.`,
    );
  }

  /**
   * The largest leading part of a list whose JSON fits: `body(count)` builds the object with the first `count` items.
   * When not even the first item fits, it is shown with its strings shortened rather than not at all.
   */
  private fitList(total: number, body: (count: number) => Record<string, unknown>): FittedValue<Record<string, unknown>> | undefined {
    const count = fitCount(total, (n) => JSON.stringify(body(n)).length <= this.limit);
    return fitValue(body(total > 0 ? Math.max(count, 1) : 0), this.limit);
  }

  /**
   * Format a list, dropping items from the end when the output would be too
   * long, and saying how many were left out. When not even the first item
   * fits, it is shown shortened rather than not at all.
   */
  list<T>(items: T[], format: ResponseFormat, options: ListOptions<T>): FormattedResponse {
    const total = items.length;
    const toJson = options.json ?? ((item: T) => item);
    const jsonItems = items.map(toJson);
    const advice = options.advice ?? 'ask for a smaller page size';
    const body = (count: number) => {
      const out: Record<string, unknown> = { content: jsonItems.slice(0, count) };
      if (options.page) {
        out.page = options.page;
        out.hasNext = options.page.number + 1 < options.page.totalPages;
      }
      if (count < total) {
        out.omitted = total - count;
        out.omittedNote = `Output limit reached: ${advice} to see these items.`;
      }
      if (options.note) out.note = options.note;
      Object.assign(out, options.fields);
      return out;
    };
    const fitted = this.fitList(total, body);
    if (!fitted) return this.tooLarge(body(Math.min(total, 1)));
    if (format === 'json') return this.answer(fitted, fitted.json);

    const header = [`# ${options.title}`];
    if (options.page) {
      const { number, totalPages, totalElements } = options.page;
      header.push(
        `Page ${number + 1} of ${Math.max(totalPages, 1)} · ${totalElements} in total` +
          (number + 1 < totalPages ? ` · next page: ${number + 1}` : ''),
      );
    }
    if (options.header) header.push(options.header);
    if (options.note) header.push(options.note);

    if (total === 0) return this.answer(fitted, `${header.join('\n\n')}\n\n${options.empty ?? 'Nothing found.'}`);

    const blocks = items.map((item) => options.markdown(item));
    const build = (count: number) => {
      const parts = [header.join('\n\n'), blocks.slice(0, count).join('\n')];
      if (count < total) {
        parts.push(`… ${total - count} more not shown (output limit). ${advice.charAt(0).toUpperCase()}${advice.slice(1)} to see them.`);
      }
      return parts.join('\n\n');
    };
    const tooLong = build(1).length - this.limit;
    if (tooLong > 0) {
      blocks[0] = truncateText(blocks[0]!, Math.max(0, blocks[0]!.length - tooLong));
      return this.answer(fitted, truncateText(build(1), this.limit));
    }
    return this.answer(fitted, fitItems(total, build, this.limit));
  }

  // -- books -----------------------------------------------------------------

  formatBook(book: Book, format: ResponseFormat): FormattedResponse {
    return this.format(book, format, { markdown: (b) => this.bookToMarkdown(b) });
  }

  formatBookPage(page: BrowsePage<Book>, format: ResponseFormat, title = 'Books', note?: string): FormattedResponse {
    const { totalElements, totalMembers } = page.page;
    const collapsed =
      totalMembers === undefined ? undefined : `Each series is one item: ${totalElements} items hold ${books(totalMembers)}.`;
    const notes = [collapsed, note].filter(Boolean).join('\n\n');
    return this.list(page.content ?? [], format, {
      title,
      page: pageInfoFrom(page.page),
      json: summariseBook,
      markdown: (book) => this.bookLine(book),
      empty: 'No books found.',
      ...(notes ? { note: notes } : {}),
    });
  }

  // -- facets -----------------------------------------------------------------

  /** The facets of the book list, each with whether any of the books has a value for it. */
  formatFacets(response: FacetGroupsResponse, format: ResponseFormat, selection?: string): FormattedResponse {
    const facets = (response.facets ?? [])
      .filter((group) => group.metadata.rel === 'facet')
      .map((group) => ({ key: group.metadata.key, title: group.metadata.title, hasValues: group.metadata.hasItems === true }));
    return this.format({ facets, ...(selection ? { selection } : {}) }, format, {
      markdown: () => {
        const withValues = facets.filter((facet) => facet.hasValues);
        const without = facets.filter((facet) => !facet.hasValues).map((facet) => facet.key);
        return lines(
          '# Facets',
          '',
          selection && `${selection}\n`,
          withValues.length > 0 ? 'The books have values for these facets:' : 'The books have no value for any facet.',
          ...withValues.map((facet) => `- ${facet.key}: ${facet.title}`),
          withValues.length > 0 && without.length > 0 && `\nNo value for: ${without.join(', ')}`,
        );
      },
    });
  }

  /**
   * The values of one facet with their numbers of books, and for a number facet its lowest and highest value. `page`
   * is given for the facets that Grimmory pages.
   */
  formatFacetValues(
    response: FacetGroupsResponse,
    key: string,
    format: ResponseFormat,
    options: { page?: { number: number; size: number }; selection?: string } = {},
  ): FormattedResponse {
    const group = (response.facets ?? []).find((candidate) => candidate.metadata.key === key);
    const links = group?.links ?? [];
    const values = links.filter((link) => !link.templated && link.value !== undefined).map(facetValue);
    const bounds = links.find((link) => link.templated)?.properties;
    const range = bounds?.min === undefined ? undefined : { min: bounds.min, max: bounds.max };
    const page = options.page && {
      ...options.page,
      hasNext: (response.links ?? []).some((link) => relations(link).includes('next')),
    };
    const rangeAdvice = range && `Select a range of values, such as "${key}:${range.min}..${range.max}".`;
    const notes = [
      page && `Page ${page.number + 1}${page.hasNext ? ` · next page: ${page.number + 1}` : ''}`,
      range && `Values from ${range.min} to ${range.max}`,
      options.selection,
    ].filter(Boolean);
    return this.list(values, format, {
      title: `${group?.metadata.title ?? key} (${key})`,
      markdown: (value) => `- ${value.value}: ${books(value.books)}${value.selected ? ' (selected)' : ''}`,
      empty: rangeAdvice ?? 'No book has a value for this facet.',
      fields: {
        facet: key,
        ...(range ? { range } : {}),
        ...(page ? { page } : {}),
        ...(options.selection ? { selection: options.selection } : {}),
      },
      // The JSON form has these facts as fields.
      ...(notes.length > 0 ? { header: notes.join('\n\n') } : {}),
      ...(values.length === 0 && rangeAdvice ? { note: rangeAdvice } : {}),
    });
  }

  formatBookList(books: Book[], format: ResponseFormat, title = 'Books', note?: string): FormattedResponse {
    return this.list(books, format, {
      title,
      json: summariseBook,
      markdown: (book) => this.bookLine(book),
      empty: 'No books found.',
      ...(note ? { note } : {}),
    });
  }

  /**
   * Metadata, or `{metadata: null, note}` when there is none. With extras, the metadata stands under the key
   * `metadata`, beside them.
   */
  formatMetadata(
    metadata: BookMetadata | null | undefined,
    format: ResponseFormat,
    title: string,
    empty: string,
    extras?: Extras,
  ): FormattedResponse {
    if (metadata == null || (typeof metadata === 'object' && Object.keys(metadata).length === 0)) {
      return this.format({ metadata: null, note: empty }, format, {
        markdown: () => `# ${title}\n\n${empty}`,
        ...(extras ? { extras } : {}),
      });
    }
    return this.format(metadata, format, {
      title,
      markdown: (m) => this.metadataToMarkdown(m, title),
      ...(extras ? { key: 'metadata', extras } : {}),
    });
  }

  formatMetadataList(results: BookMetadata[], format: ResponseFormat, title: string, note?: string): FormattedResponse {
    return this.list(results, format, {
      title,
      markdown: (m) => this.metadataToMarkdown(m, m.title ?? 'Untitled result', '##'),
      empty: 'No results.',
      ...(note ? { note } : {}),
    });
  }

  // -- libraries and shelves -------------------------------------------------

  /** A library as `{library}`, with its books per format when Grimmory gave them. */
  formatLibrary(library: Library, format: ResponseFormat, booksPerFormat?: Record<string, number>): FormattedResponse {
    const counts = booksPerFormat && Object.entries(booksPerFormat).sort(([a, x], [b, y]) => y - x || a.localeCompare(b));
    const severalFormats = 'A book with files in several formats counts in each format.';
    return this.format(library, format, {
      key: 'library',
      extras: counts ? { fields: { booksPerFormat: Object.fromEntries(counts) }, notes: [severalFormats], markdown: [] } : {},
      markdown: () =>
        lines(
          this.libraryToMarkdown(library),
          counts &&
            line(
              'Books per format',
              counts.length > 0
                ? `${counts.map(([type, n]) => `${type} ${n}`).join(', ')} (a book with files in several formats counts in each)`
                : 'none',
            ),
        ),
    });
  }

  /** The libraries, with whether their folders can be reached when Grimmory said so. */
  formatLibraryList(libraries: Library[], format: ResponseFormat, health?: Record<string, boolean>): FormattedResponse {
    const reachable = (lib: Library) => (health && lib.id !== undefined ? health[String(lib.id)] : undefined);
    return this.list(libraries, format, {
      title: 'Libraries',
      // By library ID, for the libraries listed.
      ...(health
        ? {
            fields: {
              foldersReachable: Object.fromEntries(
                libraries.flatMap((lib) => {
                  const foldersReachable = reachable(lib);
                  return foldersReachable === undefined ? [] : [[String(lib.id), foldersReachable]];
                }),
              ),
            },
          }
        : {}),
      markdown: (lib) => {
        const foldersReachable = reachable(lib);
        return (
          `- **${lib.name ?? 'Unnamed'}** (ID ${lib.id})${lib.paths?.length ? ` · ${lib.paths.length} folder(s)` : ''}` +
          (foldersReachable === undefined ? '' : foldersReachable ? ' · folders reachable' : ' · a folder cannot be reached')
        );
      },
      empty: 'No libraries are visible to this account.',
      ...(health
        ? {
            note:
              'Grimmory checks every 30 seconds whether the folders of each library exist and can be read; a ' +
              'library added since has no answer yet.',
          }
        : {}),
    });
  }

  /** Books by ID in the order asked, with the IDs that Grimmory did not give. */
  formatBooksById(found: Book[], missing: number[], format: ResponseFormat): FormattedResponse {
    return this.list(found, format, {
      title: 'Books',
      json: summariseBook,
      markdown: (book) => this.bookLine(book),
      empty: 'None of these books exists or is visible to this account.',
      ...(missing.length > 0
        ? { note: `Not found, or not visible to this account: IDs ${missing.join(', ')}.`, fields: { missing } }
        : {}),
    });
  }

  /** Grimmory's metadata providers and whether each is on: those that are on first, then by name. */
  formatMetadataProviders(providers: MetadataProviderStatus[], format: ResponseFormat): FormattedResponse {
    const sorted = [...providers].sort(
      (a, b) => Number(b.enabled === true) - Number(a.enabled === true) || (a.name ?? '').localeCompare(b.name ?? ''),
    );
    return this.list(sorted, format, {
      title: 'Metadata providers',
      json: (provider) => ({ name: provider.name, enabled: provider.enabled === true }),
      markdown: (provider) => `- ${provider.name ?? 'Unnamed'}: ${provider.enabled ? 'on' : 'off'}`,
      empty: 'Grimmory names no metadata providers.',
    });
  }

  /** Possible duplicates in a library, group by group, with the book Grimmory suggests keeping. */
  formatDuplicates(
    groups: DuplicateGroup[],
    format: ResponseFormat,
    { libraryId, libraryName, matches }: { libraryId: number; libraryName: string; matches: readonly string[] },
  ): FormattedResponse {
    const reason = (group: DuplicateGroup) => DUPLICATE_REASONS[group.matchReason ?? ''] ?? group.matchReason ?? 'a match';
    return this.list(groups, format, {
      title: `Possible duplicates in "${libraryName}"`,
      json: (group) => ({
        match: group.matchReason,
        suggestedTargetBookId: group.suggestedTargetBookId,
        books: (group.books ?? []).map((book) => ({ ...summariseBook(book), file: fileLabel(book.primaryFile) })),
      }),
      markdown: (group) =>
        lines(
          `### ${books(group.books?.length ?? 0)} with ${reason(group)}`,
          ...(group.books ?? []).map((book) => {
            const file = fileLabel(book.primaryFile);
            return `${this.bookLine(book)}${file ? ` · ${file}` : ''}${book.id === group.suggestedTargetBookId ? ' · suggested to keep' : ''}`;
          }),
          '',
        ),
      empty: 'No possible duplicates with these matches.',
      note:
        `Matched by ${andList(matches.map((match) => DUPLICATE_MATCH_WORDS[match] ?? match))}, in this order: a book is in one ` +
        'group at most, that of the first match that finds it. Grimmory suggests keeping the book with the preferred ' +
        "format, then the most files, the best metadata match and a path that fits the library's naming pattern. " +
        'Nothing was changed.',
      fields: { libraryId, matches },
    });
  }

  /** The shelves, and apart from them the magic shelves, whose IDs are of their own. */
  formatShelfList(shelves: Shelf[], magicShelves: MagicShelfEntry[], format: ResponseFormat): FormattedResponse {
    const magicBooks = 'The books of a magic shelf are those that match its rules; grimmory_get_shelf_books lists them by magicShelfId.';
    return this.format({ content: shelves, magicShelves }, format, {
      // The Markdown says it under the heading of the magic shelves.
      extras: magicShelves.length > 0 ? { notes: [magicBooks], markdown: [] } : {},
      markdown: () =>
        lines(
          '# Shelves',
          '',
          ...(shelves.length > 0
            ? shelves.map(
                (shelf) =>
                  `- **${shelf.name ?? 'Unnamed'}** (ID ${shelf.id})` +
                  `${shelf.bookCount != null ? ` · ${books(shelf.bookCount)}` : ''}` +
                  `${shelf.publicShelf ? ' · public' : ''}`,
              )
            : ['No shelves.']),
          '',
          '## Magic shelves',
          '',
          magicShelves.length > 0
            ? `${magicBooks}\n`
            : 'No magic shelves.',
          ...magicShelves.map(
            (shelf) =>
              `- **${shelf.name ?? 'Unnamed'}** (magic shelf ID ${shelf.id})` +
              `${shelf.bookCount != null ? ` · ${books(shelf.bookCount)}` : ''}` +
              `${shelf.isPublic ? ' · public' : ''}` +
              ` · rules: ${typeof shelf.rules === 'string' ? shelf.rules : describeRules(shelf.rules)}`,
          ),
        ),
    });
  }

  /**
   * The books of a series in the order of their numbers, with the total, the missing and the shared numbers. Past the
   * output limit the book list is cut short, never the numbers.
   */
  formatSeries(report: SeriesReport, format: ResponseFormat): FormattedResponse {
    const total = report.books.length;
    const bookCount = total + (report.notRead ?? 0);
    const items = report.books.map((book) => {
      const item = summariseBook(book);
      delete item.series;
      return { number: book.metadata?.seriesNumber, ...item };
    });
    const body = (count: number) => ({
      series: report.series,
      ...(report.libraryId === undefined ? {} : { libraryId: report.libraryId }),
      bookCount,
      ...(report.total === undefined ? {} : { total: report.total, totalFrom: report.totalFrom }),
      missing: report.missing,
      shared: report.shared,
      ...(report.notRead ? { notRead: report.notRead } : {}),
      books: items.slice(0, count),
      ...(count < total
        ? { omitted: total - count, omittedNote: 'Output limit reached: the books after these are left out; the numbers above count them.' }
        : {}),
    });
    const fitted = this.fitList(total, body);
    if (!fitted) return this.tooLarge(body(Math.min(total, 1)));
    if (format === 'json') return this.answer(fitted, fitted.json);
    const header = lines(
      `# ${report.series}`,
      '',
      `${books(bookCount)}${report.libraryId === undefined ? '' : ` in library ${report.libraryId}`} · ` +
        (report.total === undefined ? 'no total given' : `total ${report.total}, as book ${report.totalFrom} gives it`),
      report.missing.length > 0 && `Missing numbers: ${report.missing.join(', ')}`,
      ...report.shared.map((entry) => `Number ${entry.number} is shared by books ${entry.bookIds.join(', ')}`),
      report.notRead ? `Listed are the first ${total}; ${report.notRead} more are not read.` : undefined,
    );
    const blocks = report.books.map((book) => {
      const number = book.metadata?.seriesNumber;
      return `- ${number == null ? 'no number' : number} · ${this.bookLine(book, { series: false }).slice(2)}`;
    });
    const build = (count: number) =>
      [header, blocks.slice(0, count).join('\n'), count < total ? `… ${total - count} more not shown (output limit).` : '']
        .filter(Boolean)
        .join('\n\n');
    return this.answer(fitted, fitItems(total, build, this.limit));
  }


  // -- authors ---------------------------------------------------------------

  formatAuthor(author: AuthorDetails, format: ResponseFormat): FormattedResponse {
    return this.format(author, format, {
      markdown: (a) =>
        lines(
          `# ${a.name ?? `Author ${a.id}`}`,
          '',
          line('ID', a.id),
          line('ASIN', a.asin),
          line(
            'Locked',
            [a.nameLocked && 'name', a.descriptionLocked && 'description', a.asinLocked && 'ASIN', a.photoLocked && 'photo'].filter(
              Boolean,
            ),
          ),
          a.description ? `\n## Description\n\n${stripHtml(a.description)}` : undefined,
        ),
    });
  }

  formatAuthorPage(page: BrowsePage<AuthorSummary>, format: ResponseFormat): FormattedResponse {
    return this.list(page.content ?? [], format, {
      title: 'Authors',
      page: pageInfoFrom(page.page),
      markdown: (a) =>
        `- **${a.name ?? 'Unnamed'}** (ID ${a.id})` +
        `${a.bookCount != null ? ` · ${a.bookCount} book(s)` : ''}` +
        `${a.asin ? ` · ASIN ${a.asin}` : ''}` +
        `${a.hasPhoto ? ' · photo' : ''}`,
      empty: 'No authors found.',
    });
  }

  // -- notes, reviews, notebook ------------------------------------------------

  formatNote(note: BookNote, format: ResponseFormat): FormattedResponse {
    return this.format(note, format, { markdown: (n) => this.noteToMarkdown(n, '#') });
  }

  formatNoteList(notes: BookNote[], format: ResponseFormat, bookId: number): FormattedResponse {
    return this.list(notes, format, {
      title: `Notes on book ${bookId}`,
      markdown: (n) => this.noteToMarkdown(n, '##'),
      empty: 'No notes.',
    });
  }

  formatReviewList(reviews: BookReview[], format: ResponseFormat, bookId: number, note?: string): FormattedResponse {
    return this.list(reviews, format, {
      title: `Reviews of book ${bookId}`,
      markdown: (r) => this.reviewToMarkdown(r),
      empty: 'No reviews are stored for this book.',
      ...(note ? { note } : {}),
    });
  }

  formatNotebook(page: PagedModel<NotebookEntry>, format: ResponseFormat): FormattedResponse {
    return this.list(page.content ?? [], format, {
      title: 'Notebook',
      page: pageInfoFrom(page.page),
      markdown: (entry) =>
        lines(
          `## ${entry.type} · ${entry.bookTitle ?? `Book ${entry.bookId}`}${entry.chapterTitle ? ` · ${entry.chapterTitle}` : ''}`,
          entry.text ? `> ${entry.text.replace(/\n/g, '\n> ')}` : undefined,
          entry.note ? `Note: ${entry.note}` : undefined,
          `_${entry.updatedAt ?? entry.createdAt ?? ''}_ (book ${entry.bookId}, entry ${entry.id})`,
          '',
        ),
      empty: 'No highlights, notes or bookmarks found.',
    });
  }

  // -- statistics ------------------------------------------------------------

  formatReadingStatistics(report: ReadingStatistics, format: ResponseFormat): FormattedResponse {
    return this.format(report, format, {
      markdown: ({ selection, status, rating, stopped, length, decade, outside, profile }) => {
        const parts = ['# Reading statistics', selection];
        if (status) parts.push('## Books by read status', distributionTable(status));
        if (rating) parts.push('## Books by personal rating (1-10)', distributionTable(rating));
        if (stopped) parts.push('## Progress where reading stopped (percent)', distributionTable(stopped));
        if (length) parts.push('## Ratings by page count', ratingTable(length));
        if (decade) parts.push('## Ratings by publication decade', ratingTable(decade));
        if (outside) {
          parts.push(
            '## Personal against outside ratings',
            outside.books === 0
              ? 'No data.'
              : `Of ${books(outside.books)} with both ratings, this account rates ${outside.higher} higher, ${outside.same} the same and ` +
                  `${outside.lower} lower. Average difference: ${outside.averageDifference} on the 1-10 scale.`,
          );
        }
        if (profile) {
          const titles: Record<string, string> = { dna: 'Reading DNA (0-100)', habits: 'Reading Habits (0-100)' };
          if (Object.keys(profile).length === 0) parts.push('## Reading profile', 'No data.');
          for (const [name, scores] of Object.entries(profile)) {
            parts.push(`## ${titles[name] ?? name}`, table(['Trait', 'Score'], Object.entries(scores)));
          }
        }
        return parts.join('\n\n');
      },
    });
  }

  /** The figures of a period, and for a week its sessions. Past the output limit the sessions are cut short, never the figures. */
  formatReadingActivity(report: ReadingActivity, format: ResponseFormat): FormattedResponse {
    const { sessions, notes, ...figures } = report;
    const total = sessions?.length ?? 0;
    const body = (count: number) => ({
      ...figures,
      ...(sessions ? { sessions: sessions.slice(0, count) } : {}),
      ...(count < total
        ? { omitted: total - count, omittedNote: 'Output limit reached: the sessions after these are left out; the reading time counts them.' }
        : {}),
      notes,
    });
    const fitted = this.fitList(total, body);
    if (!fitted) return this.tooLarge(body(Math.min(total, 1)));
    if (format === 'json') return this.answer(fitted, fitted.json);

    const { period, readingTime, books: counts, readingDays, sessionsPerDay, streaks, genres, daysToFinish } = figures;
    const parts = [
      `# Reading activity ${period === 'all' ? 'of all time' : `in ${period.includes('W') ? 'week ' : ''}${period}`}`,
      `${figures.selection} Time zone: ${figures.timeZone}.`,
      '## Reading time',
      `Total: ${duration(readingTime.minutes)}`,
      table(['Weekday', 'Reading time', 'Days since the first session'], readingTime.weekdays.map((each) => [each.weekday, duration(each.minutes), each.days])),
    ];
    if (readingTime.hours.length > 0) {
      parts.push(table(['Hour', 'Reading time'], readingTime.hours.map((each) => [`${each.hour}:00`, duration(each.minutes)])));
    }
    if (counts) {
      const row = (name: string, each: typeof counts) => [name, each.added, each.finished, each.pagesFinished, each.backlogChange];
      parts.push(
        '## Books',
        table(
          ['Period', 'Added', 'Finished', 'Pages finished', 'Backlog change'],
          [...(counts.breakdown ?? []).map((each) => row(each.period, each)), row('**Total**', counts)],
        ),
      );
    }
    if (readingDays !== undefined) parts.push('## Days', `Days with reading: ${readingDays}`);
    if (streaks) parts.push(`Current streak: ${inDays(streaks.current)}`, `Longest streak of all time: ${inDays(streaks.longest)}`);
    if (sessionsPerDay) parts.push(table(['Day', 'Sessions'], Object.entries(sessionsPerDay)));
    if (genres) parts.push('## Reading time per genre', table(['Genre', 'Reading time'], genres.map((each) => [each.genre, duration(each.minutes)])));
    if (daysToFinish) {
      const { median, quickest, longest, bands } = daysToFinish;
      const facts = [
        median !== undefined && `median ${inDays(median)}`,
        quickest && `quickest: ${quickest.title} (${inDays(quickest.days)})`,
        longest && `longest: ${longest.title} (${inDays(longest.days)})`,
      ].filter(Boolean);
      parts.push(
        '## Days to finish a book',
        [books(daysToFinish.books), ...facts].join(' · '),
        table(['Time', 'Books', 'Quickest titles (days)'], bands.map((each) => [each.band, each.books, each.titles.map((book) => `${book.title} (${book.days})`).join(', ')])),
      );
    }
    if (!sessions) return this.answer(fitted, truncateText([...parts, ...notes].join('\n\n'), this.limit));

    const moment = (time: string) => `${time.slice(0, 10)} ${time.slice(11, 16)} (${time.slice(19)})`;
    const blocks = sessions.map((each) => `- ${moment(each.start)} to ${moment(each.end)} · ${each.title} (book ID ${each.bookId})`);
    const build = (count: number) =>
      [
        ...parts,
        '## Sessions',
        count > 0 ? blocks.slice(0, count).join('\n') : 'None.',
        ...(count < total ? [`… ${total - count} more not shown (output limit).`] : []),
        ...notes,
      ].join('\n\n');
    return this.answer(fitted, fitItems(total, build, this.limit));
  }

  formatSeriesList(series: SeriesProgress[], page: PageInfo, selection: string, totals: SeriesCounts | undefined, format: ResponseFormat): FormattedResponse {
    const summary = totals && [
      `${totals.series} series in all: ${totals.completed} completed, ${totals.inProgress} in progress, ${totals.notStarted} not started`,
      ...(totals.averagePercentRead === undefined ? [] : [`on average ${totals.averagePercentRead}% read`]),
    ];
    return this.list(series, format, {
      title: 'Series',
      page,
      header: [selection, ...(summary ? [summary.join(' · ')] : [])].join('\n\n'),
      note:
        "The share read leaves out abandoned books and those marked as won't read. The next book to read is the first in series " +
        'order still waiting to be read, so not one being read now.',
      fields: { selection, ...(totals ? { totals } : {}) },
      advice: 'narrow the list with name, state or libraryId',
      markdown: (each) =>
        [
          `- **${each.series}**`,
          each.state,
          `${each.read} of ${books(each.books)} read${each.percentRead === undefined ? '' : ` (${each.percentRead}%)`}`,
          ...(each.averageRating === undefined ? [] : [`average rating ${each.averageRating}`]),
          ...(each.nextToRead === undefined ? [] : [`next: ${each.nextToRead}`]),
        ].join(' · '),
      empty: 'No series found.',
    });
  }

  formatLibraryStatistics(report: LibraryStatistics, format: ResponseFormat): FormattedResponse {
    return this.format(report, format, {
      markdown: ({ selection, distributions, rankedBy, top }) => {
        const measures = { books: 'number of books', read: 'books read', rating: 'average rating' };
        const kinds = { author: 'authors', genre: 'genres', series: 'series', publisher: 'publishers', tag: 'tags', mood: 'moods' };
        const parts = ['# Library statistics', selection];
        parts.push('## Books by format', distributionTable(distributions.format));
        parts.push('## Books by language', distributionTable(distributions.language));
        parts.push('## Books by metadata score', distributionTable(distributions.metadataScore));
        parts.push('## Books by page count', distributionTable(distributions.pages));
        parts.push('## Books by publication decade', distributionTable(distributions.publicationDecade));
        for (const kind of TOP_KINDS) {
          const names = top?.[kind];
          if (!names) continue;
          parts.push(
            `## Top ${kinds[kind]} by ${measures[rankedBy ?? 'books']}`,
            table(['Name', 'Books', 'Read', 'Average rating'], names.map((each) => [each.name, each.books, each.read, each.averageRating ?? '-'])),
          );
        }
        return parts.join('\n\n');
      },
    });
  }

  // -- files -------------------------------------------------------------------

  formatFilePreview(preview: FilePreview, format: ResponseFormat): FormattedResponse {
    const notes: string[] = [];
    const setting = '"Auto-Move Files on Metadata Update"';
    if (preview.autoMove === true) notes.push(`${setting} is on: Grimmory moves the files as shown after the change.`);
    else if (preview.autoMove === false) {
      notes.push(`${setting} is off: Grimmory moves no files after metadata changes. These are the paths it would use with the setting on.`);
    } else notes.push(`Grimmory's answer does not say whether ${setting} is on.`);
    for (const shared of preview.sharedPaths) {
      notes.push(
        `Books ${andList(shared.bookIds)} would end up at the same path, \`${shared.path}\`, or at paths that differ only ` +
          'in case or accent encoding: Grimmory would replace the file of one with another. Give them metadata ' +
          'that leads to different paths.',
      );
    }
    if (preview.missing.length > 0) notes.push(`Not found or not visible to this account: ${preview.missing.join(', ')}.`);
    return this.list(preview.books, format, {
      title: 'Where the files would go',
      note: notes.join('\n\n'),
      fields: { autoMove: preview.autoMove ?? null, sharedPaths: preview.sharedPaths, missing: preview.missing },
      empty: 'No book to show.',
      markdown: (book) => {
        const lines = [`## ${book.bookId}: ${book.title}`, `Pattern: \`${book.pattern}\` (${PATTERN_SOURCE_WORDS[book.patternSource]})`];
        if (!book.ok) lines.push(`Not predicted: ${book.reason}`);
        else if (!book.moves) lines.push('Its files stay where they are.');
        else lines.push(...book.files.map((file) => (file.from === file.to ? `- \`${file.from}\` stays` : `- \`${file.from}\` → \`${file.to}\``)));
        return lines.join('\n');
      },
    });
  }

  formatFileMoves(report: FileMoveReport, format: ResponseFormat): FormattedResponse {
    const notMoved = report.notMovedCount > 0 && (() => {
      const named = andList(report.notMoved.map((book) => `book ${book.bookId} "${book.title}"`));
      const more = report.notMovedCount - report.notMoved.length;
      return (
        `Grimmory did not move ${named}${more > 0 ? `, and ${moreBooks(more)}` : ''}. Its log says why, for example a ` +
        'file that was missing, or a move that failed and was undone.'
      );
    })();
    const unread = report.unread.length > 0 && `${someBooks(report.unread)} could not be read again; grimmory_get_book shows where the files are now.`;
    const one = report.notSent.length === 1;
    const notSent =
      report.notSent.length > 0 && `${someBooks(report.notSent)} ${one ? 'was' : 'were'} not sent; call this tool again for ${one ? 'it' : 'them'}.`;
    const shared = report.sharedPaths.map(
      (entry) =>
        `Books ${andList(entry.bookIds)} now point at the same file, \`${entry.path}\`: Grimmory replaced the file of ` +
        'one with another. Restore the lost file from a backup, and give the books metadata that leads to different paths.',
    );
    const leftOut =
      report.leftOut?.length &&
      `Left out, because where their files would go cannot be told: ${leftOutText(report.leftOut, report.leftOutCount ?? report.leftOut.length)}. ` +
        'They can still be moved by ID, after a preview.';
    const remaining =
      report.remaining && `The files of ${books(report.remaining)} of the library still need moving: make the same call again for them.`;
    const present = (...entries: Array<string | false | 0 | undefined>) => entries.filter((entry): entry is string => typeof entry === 'string');
    // `stopped` is a sentence of the report already.
    const notes = present(notMoved, unread, notSent, ...shared, leftOut, remaining);
    const markdown = () => {
      const out = [report.movedCount > 0 ? `# Moved the files of ${books(report.movedCount)}` : '# No file moved'];
      for (const book of report.moved) {
        const name = `book ${book.bookId} "${book.title}"${book.from && book.to ? `, from ${book.from} to ${book.to}` : ''}`;
        if (book.files.length === 0) out.push(`- ${name}: it has no files`);
        else out.push(...book.files.map((file) => `- ${name}: \`${file.from}\` → \`${file.to}\``));
      }
      if (report.movedCount > report.moved.length) out.push(`- and the files of ${moreBooks(report.movedCount - report.moved.length)}`);
      return out.join('\n');
    };
    return this.format({ changed: report.movedCount > 0, ...report }, format, {
      markdown,
      extras: { notes, markdown: present(notMoved, unread, report.stopped, notSent, ...shared, leftOut, remaining) },
      isError: report.movedCount === 0 && report.stopped !== undefined,
    });
  }

  formatPathCollisions(report: PathCollisionReport, format: ResponseFormat): FormattedResponse {
    const setting = '"Auto-Move Files on Metadata Update"';
    const move =
      report.autoMove === true
        ? `${setting} is on: Grimmory moves a book's files at each metadata change.`
        : report.autoMove === false
          ? `${setting} is off: Grimmory moves no files now. The second list shows where files would meet with it on.`
          : `Grimmory's answer does not say whether ${setting} is on.`;
    const where = (meeting: PathMeeting) =>
      `\`${meeting.path}\` in library ${meeting.libraryId}${meeting.exact ? '' : ', or at paths that differ from it only in case or accent encoding'}`;
    const values = (meeting: PathMeeting) => {
      const entries = Object.entries(meeting.sharedValues).map(([placeholder, value]) => `{${placeholder}} "${value}"`);
      return entries.length > 0 ? `The naming pattern gives these books the same ${andList(entries)}.` : undefined;
    };
    const sharedAdvice =
      "When Grimmory moved these files, one book's file replaced another's at the same path, so a file may be gone.";
    const collisionAdvice =
      'Grimmory would replace the file already at such a path. Tell the books apart in metadata the ' +
      'pattern uses, such as an edition in the title, or use a pattern that tells them apart, such as one with {year}.';
    const notes = [
      move,
      ...(report.shared.length > 0 ? [`Books that point at one file now (shared): ${sharedAdvice}`] : []),
      ...(report.collisions.length > 0 ? [`Files that would meet at their next metadata change (collisions): ${collisionAdvice}`] : []),
    ];
    const file = (entry: PathMeeting['files'][number]) =>
      `- book ${entry.bookId} "${entry.title}": ${entry.from === entry.to ? `\`${entry.from}\` stays` : `\`${entry.from}\` → \`${entry.to}\``}`;
    const markdown = () => {
      const out = [
        '# Path collisions',
        '',
        `Compared ${report.books} books in ${andList(report.libraries.map((library) => `library ${library.libraryId}${library.name ? ` (${library.name})` : ''}, pattern \`${library.pattern}\` (${PATTERN_SOURCE_WORDS[library.patternSource]})`))}. ${move}`,
      ];
      out.push('', '## Books that point at one file now');
      if (report.shared.length === 0) out.push('None.');
      else {
        out.push(sharedAdvice);
        for (const meeting of report.shared) out.push('', `### ${where(meeting)}`, ...meeting.files.map(file));
      }
      out.push('', '## Files that would meet at their next metadata change');
      if (report.collisions.length === 0) out.push('None.');
      else {
        out.push(collisionAdvice);
        for (const meeting of report.collisions) {
          const note = values(meeting);
          out.push('', `### ${where(meeting)}`, ...(note ? [note] : []), ...meeting.files.map(file));
        }
      }
      if (report.unpredicted.length > 0) {
        out.push('', '## Not predicted', ...report.unpredicted.map((book) => `- book ${book.bookId}: ${book.reason}`));
      }
      return out.join('\n');
    };
    // The Markdown says the notes in its sections.
    return this.format(report, format, { markdown, extras: { notes, markdown: [] } });
  }

  // -- sidecar files -----------------------------------------------------------

  formatSidecarContent(content: Record<string, unknown>, format: ResponseFormat): FormattedResponse {
    return this.format(content, format, { title: 'Sidecar metadata' });
  }

  formatSidecarStatus(status: Record<string, unknown>, format: ResponseFormat): FormattedResponse {
    return this.format(status, format, {
      markdown: (s) => `# Sidecar status\n\n${Object.entries(s).map(([key, value]) => `- **${key}:** ${String(value)}`).join('\n')}`,
    });
  }

  // -- markdown renderers ------------------------------------------------------

  /** A book in one line; `series: false` leaves out its series, where the list is of one series. */
  private bookLine(book: Book, { series: withSeries = true } = {}): string {
    const m = book.metadata;
    const parts = [`- **${bookTitle(book)}**`];
    if (m?.authors?.length) parts.push(`by ${m.authors.join(', ')}`);
    const facts = [`ID ${book.id}`];
    const series = withSeries ? seriesLabel(m) : undefined;
    if (series) facts.push(series);
    if (m?.publishedDate) facts.push(m.publishedDate.slice(0, 4));
    if (book.readStatus && book.readStatus !== 'UNSET') facts.push(book.readStatus);
    if (book.personalRating != null) facts.push(`${book.personalRating}/10`);
    const progress = bookProgress(book);
    if (progress != null && progress > 0) facts.push(`${progress}%`);
    const members = book.seriesBookIds ?? [];
    if (members.length > 1) facts.push(`stands for ${books(members.length)}: IDs ${members.join(', ')}`);
    return `${parts.join(' ')} (${facts.join(' · ')})`;
  }

  private bookToMarkdown(book: Book): string {
    const m = book.metadata;
    const progress = bookProgress(book);
    return lines(
      `# ${bookTitle(book)}`,
      m?.subtitle ? `_${m.subtitle}_` : undefined,
      '',
      line('ID', book.id),
      line('Authors', m?.authors),
      line('Library', book.libraryName ? `${book.libraryName} (ID ${book.libraryId})` : book.libraryId),
      line('Status', book.readStatus),
      book.personalRating != null ? line('Personal rating', stars(book.personalRating)) : undefined,
      line('Progress', progress != null ? `${progress}%` : undefined),
      line('Finished', book.dateFinished),
      line('Series', seriesLabel(m)),
      line('Published', m?.publishedDate),
      line('Publisher', m?.publisher),
      line('Language', m?.language),
      line('Pages', m?.pageCount),
      line('ISBN', m?.isbn13 ?? m?.isbn10),
      line('Genres', m?.categories),
      line('Moods', m?.moods),
      line('Tags', m?.tags),
      line('Narrator', m?.narrator),
      line('File', fileLabel(book.primaryFile)),
      line('Other formats', book.alternativeFormats?.map((f) => f.bookType ?? f.extension ?? '?')),
      line('Shelves', book.shelves?.map((s) => s.name ?? `#${s.id}`)),
      line('Added', book.addedOn),
      m?.description ? `\n## Description\n\n${stripHtml(m.description)}` : undefined,
    );
  }

  private metadataToMarkdown(m: BookMetadata, title: string, level = '#'): string {
    return lines(
      `${level} ${title}`,
      '',
      line('Title', m.title),
      line('Subtitle', m.subtitle),
      line('Authors', m.authors),
      line('Provider', m.provider),
      line('Series', seriesLabel(m)),
      line('Published', m.publishedDate),
      line('Publisher', m.publisher),
      line('Language', m.language),
      line('Pages', m.pageCount),
      line('ISBN-13', m.isbn13),
      line('ISBN-10', m.isbn10),
      line('ASIN', m.asin),
      line('Provider IDs', namedValues(m, PROVIDER_ID_FIELDS)),
      line('Ratings', namedValues(m, PROVIDER_RATING_FIELDS)),
      line('Genres', m.categories),
      line('Tags', m.tags),
      line('Cover', m.thumbnailUrl),
      m.comicMetadata ? line('Comic', [m.comicMetadata.volumeName, m.comicMetadata.issueNumber && `#${m.comicMetadata.issueNumber}`].filter(Boolean).join(' ')) : undefined,
      m.description ? `\n${stripHtml(m.description)}\n` : undefined,
    );
  }

  private libraryToMarkdown(lib: Library): string {
    return lines(
      `# ${lib.name ?? `Library ${lib.id}`}`,
      '',
      line('ID', lib.id),
      line('Folders', lib.paths?.map((p) => (p.id === undefined ? p.path : `${p.path ?? 'unknown path'} (folder ID ${p.id})`))),
      line('Watched for changes', lib.watch == null ? undefined : lib.watch ? 'yes' : 'no'),
      line('Allowed formats', lib.allowedFormats),
      line('Format priority', lib.formatPriority),
      line('Organisation', lib.organizationMode),
      line('Metadata source', lib.metadataSource),
      line('File naming pattern', lib.fileNamingPattern),
    );
  }

  private noteToMarkdown(note: BookNote, level: string): string {
    return lines(
      `${level} ${note.title?.trim() ? note.title : 'Untitled note'}`,
      `_Note ${note.id} on book ${note.bookId}${note.updatedAt ?? note.createdAt ? ` · ${note.updatedAt ?? note.createdAt}` : ''}_`,
      '',
      note.content,
      '',
    );
  }

  private reviewToMarkdown(review: BookReview): string {
    const head = [review.title?.trim() || 'Untitled review'];
    return lines(
      `## ${head.join('')}`,
      `_${[review.reviewerName, review.metadataProvider, review.date, review.rating != null ? `rating ${review.rating}` : undefined, `review ${review.id}`]
        .filter(Boolean)
        .join(' · ')}_`,
      review.spoiler ? '**Contains spoilers.**' : undefined,
      '',
      review.body ? stripHtml(review.body) : undefined,
      '',
    );
  }
}
