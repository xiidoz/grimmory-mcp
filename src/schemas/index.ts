/**
 * Grimmory MCP Server - Zod Input Validation Schemas
 *
 * Messages are written for the model: they name the field, the allowed
 * values and the fix, because validation errors come back as tool errors.
 *
 * Every input schema is a plain strict object; checks across fields live in
 * the tool handlers.
 */

import { z } from 'zod';
import {
  DEFAULT_PAGE_SIZE,
  MAX_FACETS,
  MAX_IDS_BACKGROUND,
  MAX_IDS_EXTERNAL_WRITE,
  MAX_IDS_READ,
  MAX_IDS_WRITE,
  MAX_ITEMS_LOOP,
  MAX_LIBRARY_MOVES,
  MAX_PAGE_SIZE,
} from '../constants.js';
import {
  AUTHOR_SORT_KEYS,
  BOOK_FACET_KEYS,
  BOOK_SORT_KEYS,
  CLEAR_FLAGS,
  DEFAULT_DUPLICATE_MATCHES,
  DEFAULT_TOP_KINDS,
  DUPLICATE_MATCHES,
  LOCK_FIELD_ALIASES,
  LOCK_FIELDS,
  MERGE_METADATA_TYPES,
  METADATA_PROVIDERS,
  NOTEBOOK_ENTRY_TYPES,
  READ_STATUSES,
  READING_DISTRIBUTION_DIMENSIONS,
  READING_STATISTICS,
  SEARCHABLE_FACET_KEYS,
  SINCE_GRIMMORY_3_7,
  SPLIT_METADATA_TYPES,
  SERIES_SORTS,
  SERIES_STATES,
  TOP_KINDS,
  TOP_MEASURES,
} from '../enums.js';
import { PATTERN_FIELDS } from '../naming-pattern.js';
import { parsePeriod, timeZoneName } from '../period.js';
import { andList } from '../utils.js';

// ---------------------------------------------------------------------------
// Building blocks
// ---------------------------------------------------------------------------

/**
 * The message for a value of the wrong type, and for a missing one. zod calls
 * the function with the issue; a missing field has no input.
 */
function typeError(invalid: string, required: string = invalid) {
  return { error: (issue: { input?: unknown }) => (issue.input === undefined ? required : invalid) };
}

/** The message for a missing value; a value of the wrong type keeps zod's own message. */
function requiredError(required: string) {
  return { error: (issue: { input?: unknown }) => (issue.input === undefined ? required : undefined) };
}

/** At most 15 digits, so every accepted ID is a safe integer. */
const ID_STRING = /^[1-9][0-9]{0,14}$/;

/**
 * A Grimmory ID: a positive whole number. A string of digits such as "42" is
 * accepted too. Anything else is refused before a request is made, so an ID
 * can never add path segments to a URL.
 */
export function idSchema(field: string) {
  const message = `${field} must be a positive whole number such as 42`;
  return z.preprocess(
    (value) => (typeof value === 'string' && ID_STRING.test(value) ? Number(value) : value),
    z
      .number(typeError(message, `${field} is required: ${message}`))
      .int({ error: message })
      .positive({ error: message })
      .max(Number.MAX_SAFE_INTEGER, { error: message }),
  );
}

/** A list of IDs, at least one and at most `max`. Duplicates are removed. */
export function idArraySchema(field: string, max: number) {
  return z
    .array(idSchema(`Each entry of ${field}`), typeError(`${field} must be a list of IDs such as [12, 15]`, `${field} is required: give a list of IDs such as [12, 15]`))
    .min(1, { error: `${field} needs at least one ID` })
    .max(max, { error: `${field} takes at most ${max} IDs per call; split the list into several calls` })
    .transform((ids) => [...new Set(ids)]);
}

export const ResponseFormatSchema = z
  .enum(['json', 'markdown'], { error: 'response_format must be "json" or "markdown"' })
  .default('json')
  .describe('Format of the text: "json" (default) or "markdown" (a readable summary); the structured content is the same either way');

/** The token of a preview, which confirms the same call; see src/confirmation.ts. */
const confirmField = z
  .string()
  .min(1, { error: 'confirm must be the token from the preview' })
  .max(1000, { error: 'confirm must be the token from the preview' })
  .optional()
  .describe('The token from the preview that the first call answered with; give it, with the same arguments, to make the change');

const pageField = z
  .number(typeError('page must be a whole number: 0 is the first page'))
  .int({ error: 'page must be a whole number: 0 is the first page' })
  .min(0, { error: 'page must be 0 or more: 0 is the first page' })
  .default(0)
  .describe('Page number, starting at 0');

const sizeField = z
  .number(typeError(`size must be a whole number from 1 to ${MAX_PAGE_SIZE}`))
  .int({ error: `size must be a whole number from 1 to ${MAX_PAGE_SIZE}` })
  .min(1, { error: `size must be at least 1` })
  .max(MAX_PAGE_SIZE, { error: `size must be at most ${MAX_PAGE_SIZE}` })
  .default(DEFAULT_PAGE_SIZE)
  .describe(`Items per page, 1 to ${MAX_PAGE_SIZE} (default ${DEFAULT_PAGE_SIZE})`);

const directionField = z
  .enum(['asc', 'desc'], { error: 'dir must be "asc" or "desc"' })
  .default('asc')
  .describe('Sort direction: "asc" (default) or "desc"');

function enumMessage(field: string, values: readonly string[]): { error: string } {
  return { error: `${field} must be one of: ${values.join(', ')}` };
}

/** The address of an image that Grimmory downloads. */
/** The address of an image that Grimmory downloads. */
const imageUrl = (field = 'url') =>
  z
    .string(requiredError(`${field} is required`))
    .max(2000, { error: `${field} must be at most 2000 characters` })
    .url({ error: `${field} must be a full http or https address` })
    .refine((value) => /^https?:\/\//i.test(value), { error: `${field} must start with http:// or https://` });

const searchField = (what: string) =>
  z
    .string(typeError('search must be text'))
    .trim()
    .min(1, { error: 'search must not be empty; leave it out to list everything' })
    .max(200, { error: 'search must be at most 200 characters' })
    .optional()
    .describe(`Text to search ${what} for`);

const nonEmptyText = (field: string, max: number) =>
  z
    .string(typeError(`${field} must be text`, `${field} is required`))
    .trim()
    .min(1, { error: `${field} must not be empty` })
    .max(max, { error: `${field} must be at most ${max} characters` });

const regionField = z
  .string()
  .regex(/^[a-z]{2}$/, { error: 'region must be a two-letter lower-case code such as "us", "uk" or "de"' })
  .default('us')
  .describe('Audible region of the author data, such as "us" (default), "uk", "de", "fr"');

export const ReadStatusEnum = z.enum(READ_STATUSES, enumMessage('status', READ_STATUSES));

export const MetadataProviderEnum = z.enum(METADATA_PROVIDERS, enumMessage('provider', METADATA_PROVIDERS));

const isbnField = z
  .string(requiredError('isbn is required'))
  .transform((value) => value.replace(/[\s-]/g, '').toUpperCase())
  .refine((value) => /^(?:\d{9}[\dX]|\d{13})$/.test(value), {
    error: 'isbn must be an ISBN-10 or ISBN-13, such as 9780141439518 (hyphens and spaces are ignored)',
  });

// ---------------------------------------------------------------------------
// Books
// ---------------------------------------------------------------------------

const FACET_EXAMPLES = 'such as "author:Jane Austen", "+genre:Fantasy" or "-read_status:READ"';

/** Names the book list's keys that Grimmory has only since v3.7.0, for a description. */
const sinceNote = (keys: readonly string[]) =>
  `${andList(keys.map((key) => `"${key}"`))} ${keys.length === 1 ? 'needs' : 'need'} Grimmory v3.7.0 or later`;

/** One facet of Grimmory's book list: key:value, with + in front to require the value or - to exclude it. */
const facetEntry = z
  .string(typeError(`Each facet must be text ${FACET_EXAMPLES}`))
  .trim()
  .max(300, { error: 'Each facet must be at most 300 characters' })
  .refine((value) => /^[+-]?[a-z_]+:\S/.test(value), {
    error: `Each facet must be "key:value", ${FACET_EXAMPLES}`,
    abort: true,
  })
  .refine((value) => (BOOK_FACET_KEYS as readonly string[]).includes(value.slice(0, value.indexOf(':')).replace(/^[+-]/, '')), {
    error: `A facet's key must be one of: ${BOOK_FACET_KEYS.join(', ')}`,
  });

const facetsField = z
  .array(facetEntry, typeError(`facets must be a list ${FACET_EXAMPLES.replace('such as ', 'such as [')}]`))
  .max(MAX_FACETS, { error: `facets takes at most ${MAX_FACETS} facets` })
  .optional()
  .describe(
    'Facets the books must match, each "key:value". Of several values of one key a book needs one, of different keys ' +
      'all; "+key:value" requires the value as well, "-key:value" leaves out the books that have it. Number facets ' +
      '(page_count, published_year, file_size in KB, match_score and the ratings) take a number or a range such as ' +
      '"100..300", "100..*" or "100..<300"; ' +
      `${sinceNote(SINCE_GRIMMORY_3_7.facets)}. grimmory_list_facets names the facets and their values.`,
  );

const bookSortField = z
  .enum(BOOK_SORT_KEYS, enumMessage('sort', BOOK_SORT_KEYS))
  .default('title')
  .describe(`Sort key (default "title"); ${sinceNote(SINCE_GRIMMORY_3_7.sorts)}`);

/** The selection of books that both the book list and its facets take. */
const bookSelection = {
  libraryId: idSchema('libraryId').optional().describe('Only books of this library'),
  search: searchField('titles, authors, series and other book fields'),
  facets: facetsField,
};

export const ListBooksInputSchema = z
  .object({
    response_format: ResponseFormatSchema,
    page: pageField,
    size: sizeField,
    sort: bookSortField,
    dir: directionField,
    ...bookSelection,
    collapseSeries: z
      .boolean(typeError('collapseSeries must be true or false'))
      .default(false)
      .describe("true lists each series as one item: its book with the lowest number, with the IDs of the series' books that match"),
  })
  .strict();

export const ListFacetsInputSchema = z
  .object({
    response_format: ResponseFormatSchema,
    facet: z
      .enum(BOOK_FACET_KEYS, enumMessage('facet', BOOK_FACET_KEYS))
      .optional()
      .describe(
        'The facet whose values to list, such as "author", "series" or "read_status"; leave it out to list the facets. ' +
          `${sinceNote(SINCE_GRIMMORY_3_7.facets)}.`,
      ),
    valueSearch: z
      .string(typeError('valueSearch must be text'))
      .trim()
      .min(1, { error: 'valueSearch must not be empty; leave it out to list all values' })
      .max(200, { error: 'valueSearch must be at most 200 characters' })
      .optional()
      .describe(`Text the values must contain, in any case; only for the facets ${SEARCHABLE_FACET_KEYS.join(', ')}`),
    page: pageField.describe(`Page of the values, starting at 0; the facets ${SEARCHABLE_FACET_KEYS.join(', ')} come in pages, the others whole`),
    size: sizeField.default(MAX_PAGE_SIZE).describe(`Values per page, 1 to ${MAX_PAGE_SIZE} (default ${MAX_PAGE_SIZE})`),
    ...bookSelection,
  })
  .strict()
  .refine((args) => args.valueSearch === undefined || (args.facet !== undefined && (SEARCHABLE_FACET_KEYS as readonly string[]).includes(args.facet)), {
    error: `valueSearch works only with the facets ${SEARCHABLE_FACET_KEYS.join(', ')}`,
    path: ['valueSearch'],
  });

export const GetBooksInputSchema = z
  .object({
    bookIds: idArraySchema('bookIds', MAX_IDS_READ).describe(`IDs of the books, at most ${MAX_IDS_READ}`),
    response_format: ResponseFormatSchema,
  })
  .strict();

export const FindDuplicatesInputSchema = z
  .object({
    libraryId: idSchema('libraryId').describe('ID of the library to search'),
    matches: z
      .array(z.enum(DUPLICATE_MATCHES, enumMessage('Each entry of matches', DUPLICATE_MATCHES)))
      .min(1, { error: `matches needs at least one of: ${DUPLICATE_MATCHES.join(', ')}` })
      .transform((matches) => [...new Set(matches)])
      .default([...DEFAULT_DUPLICATE_MATCHES])
      .describe(
        'How to match books, in the order Grimmory tries them: "isbn", "external_id" (a provider\'s ID such as ' +
          'Goodreads or Open Library), "title_author" (the same title and at least one author in common), ' +
          '"directory" (the same subfolder; books right in a library folder are left out) and "filename" (the same ' +
          'file name without its extension, case and ' +
          `punctuation). Default ${DEFAULT_DUPLICATE_MATCHES.map((match) => `"${match}"`).join(', ')}, as Grimmory's web app.`,
      ),
    response_format: ResponseFormatSchema,
  })
  .strict();

export const GetSeriesInputSchema = z
  .object({
    series: nonEmptyText('series', 500).describe('Name of the series, in any case; grimmory_list_facets with facet "series" names them'),
    libraryId: idSchema('libraryId').optional().describe('Only books of this library'),
    response_format: ResponseFormatSchema,
  })
  .strict();

export const GetBookInputSchema = z
  .object({
    bookId: idSchema('bookId').describe('ID of the book'),
    response_format: ResponseFormatSchema,
  })
  .strict();

// ---------------------------------------------------------------------------
// Libraries and shelves
// ---------------------------------------------------------------------------

export const ListLibrariesInputSchema = z.object({ response_format: ResponseFormatSchema }).strict();

// ---------------------------------------------------------------------------
// Sign-in
// ---------------------------------------------------------------------------

export const GetSignInStatusInputSchema = z.object({ response_format: ResponseFormatSchema }).strict();

export const GetLibraryInputSchema = z
  .object({
    libraryId: idSchema('libraryId').describe('ID of the library'),
    response_format: ResponseFormatSchema,
  })
  .strict();

export const ListShelvesInputSchema = z.object({ response_format: ResponseFormatSchema }).strict();

export const ListMetadataProvidersInputSchema = z.object({ response_format: ResponseFormatSchema }).strict();

export const GetShelfBooksInputSchema = z
  .object({
    shelfId: idSchema('shelfId').optional().describe('ID of the shelf; give this or magicShelfId'),
    magicShelfId: idSchema('magicShelfId').optional().describe('ID of the magic shelf, as grimmory_list_shelves names it; give this or shelfId'),
    response_format: ResponseFormatSchema,
    page: pageField,
    size: sizeField,
    sort: bookSortField,
    dir: directionField,
  })
  .strict()
  .refine((args) => (args.shelfId === undefined) !== (args.magicShelfId === undefined), {
    error: 'Give shelfId or magicShelfId: exactly one of them',
    path: ['shelfId'],
  });

// ---------------------------------------------------------------------------
// Authors
// ---------------------------------------------------------------------------

export const ListAuthorsInputSchema = z
  .object({
    response_format: ResponseFormatSchema,
    page: pageField,
    size: sizeField,
    sort: z
      .enum(AUTHOR_SORT_KEYS, enumMessage('sort', AUTHOR_SORT_KEYS))
      .default('name')
      .describe('Sort key (default "name")'),
    dir: directionField,
    search: searchField('author names'),
  })
  .strict();

export const GetAuthorInputSchema = z
  .object({
    authorId: idSchema('authorId').describe('ID of the author'),
    response_format: ResponseFormatSchema,
  })
  .strict();

export const FindAuthorByNameInputSchema = z
  .object({
    response_format: ResponseFormatSchema,
    name: nonEmptyText('name', 255).describe('Exact author name (case is ignored)'),
  })
  .strict();

export const GetBookAuthorsInputSchema = z
  .object({
    bookId: idSchema('bookId').describe('ID of the book'),
    response_format: ResponseFormatSchema,
  })
  .strict();

export const UpdateAuthorInputSchema = z
  .object({
    authorId: idSchema('authorId').describe('ID of the author'),
    response_format: ResponseFormatSchema,
    name: nonEmptyText('name', 255).optional().describe('New name. Renaming changes the author of every linked book.'),
    description: z
      .string(typeError('description must be text'))
      .max(10000, { error: 'description must be at most 10000 characters' })
      .optional()
      .describe('New description; an empty string clears it'),
    asin: z
      .string(typeError('asin must be text'))
      .regex(/^[A-Za-z0-9]{0,20}$/, { error: 'asin must be up to 20 letters and digits; an empty string clears it' })
      .optional()
      .describe('Audible author ASIN; an empty string clears it'),
  })
  .strict();

export const SearchAuthorMetadataInputSchema = z
  .object({
    authorId: idSchema('authorId').describe('ID of the author'),
    response_format: ResponseFormatSchema,
    query: nonEmptyText('query', 200).optional().describe('Name to search for; defaults to the author\'s name'),
    asin: z
      .string()
      .regex(/^[A-Za-z0-9]{1,20}$/, { error: 'asin must be 1 to 20 letters and digits' })
      .optional()
      .describe('Look up this author ASIN directly; wins over query'),
    region: regionField,
  })
  .strict();

export const MatchAuthorInputSchema = z
  .object({
    authorId: idSchema('authorId').describe('ID of the author'),
    response_format: ResponseFormatSchema,
    asin: z
      .string(requiredError('asin is required: take it from grimmory_search_author_metadata'))
      .regex(/^[A-Za-z0-9]{1,20}$/, { error: 'asin must be 1 to 20 letters and digits, as returned by grimmory_search_author_metadata' })
      .describe('Author ASIN from grimmory_search_author_metadata'),
    region: regionField,
  })
  .strict();

export const QuickMatchAuthorInputSchema = z
  .object({
    authorId: idSchema('authorId').describe('ID of the author'),
    response_format: ResponseFormatSchema,
    region: regionField,
  })
  .strict();

export const UnmatchAuthorsInputSchema = z
  .object({
    response_format: ResponseFormatSchema,
    authorIds: idArraySchema('authorIds', MAX_IDS_WRITE).describe(`IDs of the authors, at most ${MAX_IDS_WRITE}`),
    confirm: confirmField,
  })
  .strict();

export const SearchAuthorPhotosInputSchema = z
  .object({
    authorId: idSchema('authorId').describe('ID of the author'),
    response_format: ResponseFormatSchema,
    query: nonEmptyText('query', 200).optional().describe('Name to search images for; defaults to the author\'s name'),
  })
  .strict();

export const SetAuthorPhotoUrlInputSchema = z
  .object({
    authorId: idSchema('authorId').describe('ID of the author'),
    response_format: ResponseFormatSchema,
    url: imageUrl().describe('Address of the image, for example from grimmory_search_author_photos'),
  })
  .strict();

export const DeleteAuthorsInputSchema = z
  .object({
    response_format: ResponseFormatSchema,
    authorIds: idArraySchema('authorIds', MAX_IDS_WRITE).describe(`IDs of the authors, at most ${MAX_IDS_WRITE}`),
    confirm: confirmField,
  })
  .strict();

export const AutoMatchAuthorsInputSchema = z
  .object({
    response_format: ResponseFormatSchema,
    authorIds: idArraySchema('authorIds', MAX_IDS_EXTERNAL_WRITE).describe(
      `IDs of the authors to match, at most ${MAX_IDS_EXTERNAL_WRITE}`,
    ),
    confirm: confirmField,
  })
  .strict();

// ---------------------------------------------------------------------------
// Reading state
// ---------------------------------------------------------------------------

export const UpdateReadStatusInputSchema = z
  .object({
    bookId: idSchema('bookId').describe('ID of the book'),
    response_format: ResponseFormatSchema,
    status: ReadStatusEnum.describe(`New status: ${READ_STATUSES.join(', ')}. UNSET clears it.`),
  })
  .strict();

export const UpdateRatingInputSchema = z
  .object({
    bookId: idSchema('bookId').describe('ID of the book'),
    response_format: ResponseFormatSchema,
    rating: z
      .number(typeError('rating must be a whole number from 1 to 10', 'rating is required: a whole number from 1 to 10'))
      .int({ error: 'rating must be a whole number from 1 to 10' })
      .min(1, { error: 'rating must be at least 1' })
      .max(10, { error: 'rating must be at most 10 (Grimmory rates from 1 to 10)' })
      .describe('Personal rating from 1 to 10'),
  })
  .strict();

export const UpdateProgressInputSchema = z
  .object({
    bookId: idSchema('bookId').describe('ID of the book'),
    response_format: ResponseFormatSchema,
    progress: z
      .number(typeError('progress must be a number from 0 to 100', 'progress is required: a percentage from 0 to 100'))
      .min(0, { error: 'progress must be at least 0' })
      .max(100, { error: 'progress must be at most 100' })
      .describe('Reading progress in percent, 0 to 100'),
  })
  .strict();

// ---------------------------------------------------------------------------
// Notes, reviews, notebook
// ---------------------------------------------------------------------------

export const ListNotesInputSchema = z
  .object({
    bookId: idSchema('bookId').describe('ID of the book'),
    response_format: ResponseFormatSchema,
  })
  .strict();

export const CreateBookNoteInputSchema = z
  .object({
    bookId: idSchema('bookId').describe('ID of the book'),
    response_format: ResponseFormatSchema,
    content: nonEmptyText('content', 20000).describe('Text of the note'),
    title: nonEmptyText('title', 255).optional().describe('Optional title of the note'),
  })
  .strict();

export const DeleteNoteInputSchema = z
  .object({
    noteId: idSchema('noteId').describe('ID of the note'),
    response_format: ResponseFormatSchema,
  })
  .strict();

export const ListReviewsInputSchema = z
  .object({
    bookId: idSchema('bookId').describe('ID of the book'),
    response_format: ResponseFormatSchema,
  })
  .strict();

export const RefreshBookReviewsInputSchema = ListReviewsInputSchema;

export const DeleteReviewInputSchema = z
  .object({
    reviewId: idSchema('reviewId').describe('ID of the review'),
    response_format: ResponseFormatSchema,
  })
  .strict();

export const DeleteAllBookReviewsInputSchema = ListReviewsInputSchema;

export const GetNotebookInputSchema = z
  .object({
    response_format: ResponseFormatSchema,
    page: pageField,
    size: sizeField,
    bookId: idSchema('bookId').optional().describe('Only entries of this book'),
    types: z
      .array(z.enum(NOTEBOOK_ENTRY_TYPES, enumMessage('types', NOTEBOOK_ENTRY_TYPES)))
      .min(1, { error: 'types needs at least one of HIGHLIGHT, NOTE, BOOKMARK; leave it out for all three' })
      .optional()
      .describe('Entry types to include: HIGHLIGHT, NOTE, BOOKMARK (default: all three)'),
    search: searchField('the highlighted text and notes'),
    dir: z
      .enum(['asc', 'desc'], { error: 'dir must be "asc" or "desc"' })
      .default('desc')
      .describe('Order by date: "desc" (newest first, default) or "asc"'),
  })
  .strict();

// ---------------------------------------------------------------------------
// Statistics and recommendations
// ---------------------------------------------------------------------------

/** The books a statistic counts. grimmory_list_books explains the facets, so that each tool need not. */
const statisticsSelection = {
  ...bookSelection,
  facets: facetsField.describe('Facets the books must match, as grimmory_list_books takes them'),
};

export const GetStatsInputSchema = z
  .object({
    response_format: ResponseFormatSchema,
    statistics: z
      .array(z.enum(READING_STATISTICS, enumMessage('Each entry of statistics', READING_STATISTICS)), typeError('statistics must be a list such as ["status", "length"]'))
      .min(1, { error: `statistics needs at least one of: ${READING_STATISTICS.join(', ')}` })
      .transform((statistics) => [...new Set(statistics)])
      .default([...READING_DISTRIBUTION_DIMENSIONS])
      .describe(
        'What to return: "status", "rating" (1-10) and "stopped" (the percent at which books not being read were left) count ' +
          'books per value; "length" and "decade" give the average rating per page count band or publication decade, ' +
          'from 1900 on; "outside" compares the ratings with the average of those stored from Goodreads, Amazon and other providers; "profile" gives ' +
          `Grimmory's Reading DNA and Reading Habits scores (0-100). Default ${READING_DISTRIBUTION_DIMENSIONS.map((name) => `"${name}"`).join(', ')}.`,
      ),
    ...statisticsSelection,
  })
  .strict();

/** A text that `read` turns into a value; one that it cannot read is refused with the message. */
function parsedText<T>(message: string, read: (text: string) => T | undefined) {
  return z.string(typeError(message)).transform((text, context) => {
    const value = read(text);
    if (value !== undefined) return value;
    context.addIssue({ code: 'custom', message });
    return z.NEVER;
  });
}

const PERIODS = '"all", a year such as "2026", a month such as "2026-12" or an ISO week such as "2026-W52"';

export const GetReadingActivityInputSchema = z
  .object({
    response_format: ResponseFormatSchema,
    period: z
      .preprocess((value) => (typeof value === 'number' ? String(value) : value), parsedText(`period must be ${PERIODS}`, parsePeriod))
      .optional()
      .describe(`${PERIODS.replace('"all"', '"all" (all time)')}. Default: the current year.`),
    timeZone: parsedText('timeZone must be a time zone of the IANA database, such as "Europe/Berlin"', timeZoneName)
      .optional()
      .describe('The time zone in which days and hours count, such as "Europe/Berlin". Default: the zone of this server, which the answer names.'),
    ...statisticsSelection,
  })
  .strict();

export const ListSeriesInputSchema = z
  .object({
    response_format: ResponseFormatSchema,
    page: pageField.describe('Page number, starting at 0; a page has 50 series'),
    name: nonEmptyText('name', 200).optional().describe('Only series with this text in their name, in any case'),
    state: z.enum(SERIES_STATES, enumMessage('state', SERIES_STATES)).optional().describe('Only series in this state'),
    sort: z
      .enum(SERIES_SORTS, enumMessage('sort', SERIES_SORTS))
      .default('progress')
      .describe('Order: "progress" (largest share read first, default), "rating" (highest first), "books" (most first) or "name"'),
    ...statisticsSelection,
  })
  .strict();

export const GetLibraryStatsInputSchema = z
  .object({
    response_format: ResponseFormatSchema,
    top: z
      .array(z.enum(TOP_KINDS, enumMessage('Each entry of top', TOP_KINDS)), typeError('top must be a list such as ["author", "genre"]'))
      .transform((kinds) => [...new Set(kinds)])
      .default([...DEFAULT_TOP_KINDS])
      .describe(`Lists of the top 10 names to add; [] adds none. Default ${DEFAULT_TOP_KINDS.map((kind) => `"${kind}"`).join(', ')}.`),
    by: z
      .enum(TOP_MEASURES, enumMessage('by', TOP_MEASURES))
      .default('books')
      .describe(
        'What ranks the names: "books" (default), "read" (books this account has read) or "rating" (its average rating, ' +
          'only for names with at least two rated books)',
      ),
    ...statisticsSelection,
  })
  .strict();

export const GetSimilarBooksInputSchema = z
  .object({
    bookId: idSchema('bookId').describe('ID of the book to find similar books for'),
    response_format: ResponseFormatSchema,
    limit: z
      .number(typeError('limit must be a whole number from 1 to 25'))
      .int({ error: 'limit must be a whole number from 1 to 25' })
      .min(1, { error: 'limit must be at least 1' })
      .max(25, { error: 'limit must be at most 25' })
      .default(10)
      .describe('How many books to return, 1 to 25 (default 10)'),
  })
  .strict();

// ---------------------------------------------------------------------------
// Metadata
// ---------------------------------------------------------------------------

export const LookupIsbnInputSchema = z
  .object({
    response_format: ResponseFormatSchema,
    isbn: isbnField.describe('ISBN-10 or ISBN-13'),
  })
  .strict();

export const BatchIsbnLookupInputSchema = z
  .object({
    response_format: ResponseFormatSchema,
    isbns: z
      .array(isbnField, requiredError('isbns is required: a list of ISBNs'))
      .min(1, { error: 'isbns needs at least one ISBN' })
      .max(MAX_ITEMS_LOOP, {
        error: `isbns takes at most ${MAX_ITEMS_LOOP} ISBNs per call; split the list into several calls`,
      })
      .describe(`ISBN-10 or ISBN-13 values, at most ${MAX_ITEMS_LOOP}`),
  })
  .strict();

const textValue = (field: string, max = 1000) =>
  z.string(typeError(`${field} must be text`)).trim().min(1, { error: `${field} must not be empty; use clear to empty a field` }).max(max, {
    error: `${field} must be at most ${max} characters`,
  });

const textList = (field: string) =>
  z
    .array(textValue(`Each entry of ${field}`, 255), typeError(`${field} must be a list of text values`))
    .min(1, { error: `${field} needs at least one value; to empty it, name it in clear` })
    .max(100, { error: `${field} takes at most 100 values` });

const isoDate = (field: string) =>
  z
    .string(typeError(`${field} must be a date such as 1897-05-26`))
    .regex(/^\d{4}-\d{2}-\d{2}$/, { error: `${field} must be a date in the form YYYY-MM-DD, such as 1897-05-26` })
    .refine((value) => !Number.isNaN(Date.parse(`${value}T00:00:00Z`)), { error: `${field} must be a real calendar date` });

const nonNegativeInt = (field: string, max: number) =>
  z
    .number(typeError(`${field} must be a whole number`))
    .int({ error: `${field} must be a whole number` })
    .min(0, { error: `${field} must be 0 or more` })
    .max(max, { error: `${field} must be at most ${max}` });

/** A book's ID at a metadata provider; Grimmory keeps up to 100 characters. */
const providerId = (field: string) => textValue(field, 100);

/** A provider's rating: up to 5 at most providers, up to 10 at Douban, Lubimyczytac and RanobeDB. */
const providerRating = (field: string) =>
  z
    .number(typeError(`${field} must be a number such as 4.2`))
    .min(0, { error: `${field} must be 0 or more` })
    .max(10, { error: `${field} must be at most 10` });

const reviewCount = (field: string) => nonNegativeInt(field, 2_000_000_000);

/** The book fields update_book_metadata may set. Locks are left out on purpose; the cover is its coverUrl. */
export const EditableMetadataSchema = z
  .object({
    title: textValue('title', 1000),
    subtitle: textValue('subtitle', 1000),
    publisher: textValue('publisher', 1000),
    publishedDate: isoDate('publishedDate'),
    description: textValue('description', 20000),
    seriesName: textValue('seriesName', 1000),
    seriesNumber: z
      .number(typeError('seriesNumber must be a number such as 3 or 2.5'))
      .min(0, { error: 'seriesNumber must be 0 or more' })
      .max(100000, { error: 'seriesNumber is too large' }),
    seriesTotal: nonNegativeInt('seriesTotal', 100000),
    isbn13: z.string().regex(/^\d{13}$/, { error: 'isbn13 must be 13 digits without hyphens' }),
    isbn10: z.string().regex(/^\d{9}[\dX]$/, { error: 'isbn10 must be 9 digits and a final digit or X, without hyphens' }),
    pageCount: nonNegativeInt('pageCount', 1000000),
    language: textValue('language', 50),
    narrator: textValue('narrator', 1000),
    abridged: z.boolean(typeError('abridged must be true or false')),
    asin: z.string().regex(/^[A-Za-z0-9]{1,20}$/, { error: 'asin must be 1 to 20 letters and digits' }),
    openlibraryId: providerId('openlibraryId'),
    goodreadsId: providerId('goodreadsId'),
    comicvineId: providerId('comicvineId'),
    hardcoverId: providerId('hardcoverId'),
    hardcoverBookId: providerId('hardcoverBookId'),
    googleId: providerId('googleId'),
    lubimyczytacId: providerId('lubimyczytacId'),
    ranobedbId: providerId('ranobedbId'),
    audibleId: providerId('audibleId'),
    applebooksId: providerId('applebooksId'),
    doubanId: providerId('doubanId'),
    amazonRating: providerRating('amazonRating'),
    goodreadsRating: providerRating('goodreadsRating'),
    hardcoverRating: providerRating('hardcoverRating'),
    lubimyczytacRating: providerRating('lubimyczytacRating'),
    ranobedbRating: providerRating('ranobedbRating'),
    audibleRating: providerRating('audibleRating'),
    applebooksRating: providerRating('applebooksRating'),
    doubanRating: providerRating('doubanRating'),
    amazonReviewCount: reviewCount('amazonReviewCount'),
    goodreadsReviewCount: reviewCount('goodreadsReviewCount'),
    hardcoverReviewCount: reviewCount('hardcoverReviewCount'),
    audibleReviewCount: reviewCount('audibleReviewCount'),
    applebooksReviewCount: reviewCount('applebooksReviewCount'),
    doubanReviewCount: reviewCount('doubanReviewCount'),
    authors: textList('authors'),
    categories: textList('categories'),
    moods: textList('moods'),
    tags: textList('tags'),
    ageRating: nonNegativeInt('ageRating', 100),
    contentRating: textValue('contentRating', 50),
  })
  .partial()
  .strict();

export const UpdateBookMetadataInputSchema = z
  .object({
    bookId: idSchema('bookId').describe('ID of the book'),
    response_format: ResponseFormatSchema,
    metadata: EditableMetadataSchema.default({}).describe(
      'Fields to set; fields left out stay as they are. Genres are called "categories". The fields of a result of ' +
        'grimmory_prospective_metadata fit here, its provider IDs and ratings included; pass its thumbnailUrl as ' +
        'coverUrl. Locked fields are refused; unlock them first.',
    ),
    clear: z
      .array(z.enum(CLEAR_FLAGS, enumMessage('Each entry of clear', CLEAR_FLAGS)))
      .max(CLEAR_FLAGS.length)
      .default([])
      .describe('Fields to empty, such as ["subtitle", "tags"]'),
    mergeCategories: z
      .boolean()
      .default(false)
      .describe('true adds the given authors and categories to the existing ones instead of replacing them (moods and tags are always replaced)'),
    coverUrl: imageUrl('coverUrl')
      .optional()
      .describe(
        "Address of an image that Grimmory downloads as the book's new cover, such as the thumbnailUrl of a result " +
          'of grimmory_prospective_metadata. A book whose main file is an audiobook gets it as its audiobook cover. ' +
          'Refused when that cover is locked',
      ),
    onlyEmpty: z
      .boolean(typeError('onlyEmpty must be true or false'))
      .default(false)
      .describe(
        'true sets only the fields of metadata that are empty now, as Grimmory\'s "replace missing" does; the others ' +
          'stay as they are. Authors, categories, moods and tags count as empty when the book has none',
      ),
    confirm: confirmField,
  })
  .strict()
  .refine((args) => !args.onlyEmpty || args.clear.length === 0, {
    error: 'onlyEmpty fills empty fields and clear empties them: give one or the other',
    path: ['clear'],
  })
  .refine((args) => !args.onlyEmpty || !args.mergeCategories, {
    error: 'mergeCategories does nothing with onlyEmpty: Grimmory then sets authors and categories only when the book has none',
    path: ['mergeCategories'],
  });

export const GetFileMetadataInputSchema = GetBookInputSchema;

export const GetComicInfoInputSchema = GetBookInputSchema;

// ---------------------------------------------------------------------------
// Covers
// ---------------------------------------------------------------------------

export const COVER_SOURCES = ['url', 'file', 'generated'] as const;

export const SetCoverInputSchema = z
  .object({
    bookId: idSchema('bookId').describe('ID of the book'),
    response_format: ResponseFormatSchema,
    source: z
      .enum(COVER_SOURCES, enumMessage('source', COVER_SOURCES))
      .describe(
        'Where the cover comes from: "url", an image Grimmory downloads from url; "file", the cover inside the ' +
          'book\'s file; "generated", an image Grimmory makes from the title and authors',
      ),
    url: imageUrl()
      .optional()
      .describe('Address of the image, only with source "url": for example the thumbnailUrl of a result of grimmory_prospective_metadata'),
    audiobook: z
      .boolean(typeError('audiobook must be true or false'))
      .optional()
      .describe(
        'true sets the audiobook cover, which a book with audio files has besides its book cover. Default: the ' +
          'audiobook cover for a book with only audio files, the book cover otherwise',
      ),
  })
  .strict()
  .refine((args) => (args.source === 'url') === (args.url !== undefined), {
    error: 'Give url with source "url", and only then',
    path: ['url'],
  });

export const REGENERATE_COVER_SOURCES = ['file', 'generated'] as const;

export const RegenerateCoversInputSchema = z
  .object({
    bookIds: idArraySchema('bookIds', MAX_IDS_BACKGROUND)
      .optional()
      .describe(`IDs of the books, at most ${MAX_IDS_BACKGROUND}; give this or libraryId`),
    libraryId: idSchema('libraryId').optional().describe('ID of a library, for all its books; give this or bookIds'),
    source: z
      .enum(REGENERATE_COVER_SOURCES, enumMessage('source', REGENERATE_COVER_SOURCES))
      .describe('Where the covers come from: "file", the cover inside each book\'s file; "generated", images Grimmory makes from the titles and authors'),
    response_format: ResponseFormatSchema,
    confirm: confirmField,
  })
  .strict()
  .refine((args) => (args.bookIds === undefined) !== (args.libraryId === undefined), {
    error: 'Give bookIds or libraryId: exactly one of them',
    path: ['bookIds'],
  });

// ---------------------------------------------------------------------------
// Metadata fetch jobs
// ---------------------------------------------------------------------------

const jobIdField = z
  .string(requiredError('jobId is required: the ID grimmory_start_metadata_fetch gave'))
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, {
    error: 'jobId must be the ID of a fetch job, such as 3f2a8c1e-7b4d-4e9a-9c1f-2d6b5e8a0f13',
  })
  .describe('ID of the fetch job, as grimmory_start_metadata_fetch gave it');

export const StartMetadataFetchInputSchema = z
  .object({
    bookIds: idArraySchema('bookIds', MAX_IDS_BACKGROUND)
      .optional()
      .describe(`IDs of books of one library, at most ${MAX_IDS_BACKGROUND}; give this or libraryId`),
    libraryId: idSchema('libraryId').optional().describe('ID of a library, for all its books; give this or bookIds'),
    response_format: ResponseFormatSchema,
  })
  .strict()
  .refine((args) => (args.bookIds === undefined) !== (args.libraryId === undefined), {
    error: 'Give bookIds or libraryId: exactly one of them',
    path: ['bookIds'],
  });

export const GetMetadataFetchInputSchema = z
  .object({
    jobId: jobIdField.optional().describe("ID of the fetch job; without it, lists this account's finished jobs with proposals left"),
    page: pageField,
    response_format: ResponseFormatSchema,
  })
  .strict();

/** What a proposal can change: the fields grimmory_update_book_metadata sets, and the cover. */
export const PROPOSAL_FIELDS = [...(Object.keys(EditableMetadataSchema.shape) as (keyof typeof EditableMetadataSchema.shape)[]), 'cover'] as const;

/** At most this many proposals are applied in one call: each is a metadata update of its own. */
export const MAX_PROPOSALS_ACCEPTED = 50;

const acceptedProposal = z
  .object({
    proposalId: idSchema('proposalId').describe('ID of the proposal, as grimmory_get_metadata_fetch lists it'),
    fields: z
      .array(z.enum(PROPOSAL_FIELDS, enumMessage('Each entry of fields', PROPOSAL_FIELDS)))
      .min(1, { error: 'fields needs at least one field; leave it out for every field the proposal changes' })
      .max(PROPOSAL_FIELDS.length)
      .optional()
      .describe('Fields to apply, such as ["title", "authors", "cover"]. Default: every field the proposal changes that is not locked'),
    onlyEmpty: z
      .boolean(typeError('onlyEmpty must be true or false'))
      .default(false)
      .describe('true applies only fields that are empty in the book now; the cover then only when named in fields'),
  })
  .strict();

export const ReviewMetadataFetchInputSchema = z
  .object({
    jobId: jobIdField,
    accept: z
      .array(acceptedProposal, typeError('accept must be a list of proposals'))
      .min(1, { error: 'accept needs at least one proposal' })
      .max(MAX_PROPOSALS_ACCEPTED, {
        error: `accept takes at most ${MAX_PROPOSALS_ACCEPTED} proposals per call; split them into several calls`,
      })
      .optional()
      .describe(`Proposals to apply, at most ${MAX_PROPOSALS_ACCEPTED}`),
    reject: idArraySchema('reject', MAX_IDS_BACKGROUND)
      .optional()
      .describe('IDs of proposals to reject; nothing of them is applied'),
    response_format: ResponseFormatSchema,
    confirm: confirmField,
  })
  .strict()
  .refine((args) => args.accept !== undefined || args.reject !== undefined, {
    error: 'Give accept, reject or both',
    path: ['accept'],
  })
  .refine(
    (args) => !args.accept?.some((entry) => args.reject?.includes(entry.proposalId)),
    { error: 'A proposal cannot be both accepted and rejected', path: ['reject'] },
  )
  .refine(
    (args) => new Set(args.accept?.map((entry) => entry.proposalId)).size === (args.accept?.length ?? 0),
    { error: 'Each proposal may appear in accept only once', path: ['accept'] },
  );

export const CancelMetadataFetchInputSchema = z.object({ jobId: jobIdField }).strict();

/** Fields bulk_edit_metadata can set or clear. */
export const BULK_EDIT_FIELDS = [
  'authors',
  'publisher',
  'language',
  'seriesName',
  'seriesTotal',
  'publishedDate',
  'genres',
  'moods',
  'tags',
  'ageRating',
  'contentRating',
] as const;

export const BulkEditMetadataInputSchema = z
  .object({
    response_format: ResponseFormatSchema,
    bookIds: idArraySchema('bookIds', MAX_IDS_WRITE).describe(`IDs of the books, at most ${MAX_IDS_WRITE}`),
    authors: textList('authors').optional(),
    publisher: textValue('publisher').optional(),
    language: textValue('language', 50).optional(),
    seriesName: textValue('seriesName').optional(),
    seriesTotal: nonNegativeInt('seriesTotal', 100000).optional(),
    publishedDate: isoDate('publishedDate').optional(),
    genres: textList('genres').optional().describe('Genres (stored as categories)'),
    moods: textList('moods').optional(),
    tags: textList('tags').optional(),
    ageRating: nonNegativeInt('ageRating', 100).optional(),
    contentRating: textValue('contentRating', 50).optional(),
    clear: z
      .array(z.enum(BULK_EDIT_FIELDS, enumMessage('Each entry of clear', BULK_EDIT_FIELDS)))
      .default([])
      .describe('Fields to empty on every book'),
    mergeGenres: z.boolean().default(false).describe('true adds the given genres and authors to the existing ones instead of replacing them'),
    mergeMoods: z.boolean().default(false).describe('true adds the given moods instead of replacing them'),
    mergeTags: z.boolean().default(false).describe('true adds the given tags instead of replacing them'),
    confirm: confirmField,
  })
  .strict();

export const ToggleAllLocksInputSchema = z
  .object({
    response_format: ResponseFormatSchema,
    bookIds: idArraySchema('bookIds', MAX_IDS_WRITE).describe(`IDs of the books, at most ${MAX_IDS_WRITE}`),
    locked: z
      .boolean(requiredError('locked is required: true locks every field, false unlocks every field'))
      .describe('true locks every metadata field of the books, false unlocks them'),
    confirm: confirmField,
  })
  .strict();

const LOCK_FIELD_NAMES = [...LOCK_FIELDS, ...LOCK_FIELD_ALIASES] as const;

export const ToggleFieldLocksInputSchema = z
  .object({
    response_format: ResponseFormatSchema,
    bookIds: idArraySchema('bookIds', MAX_IDS_WRITE).describe(`IDs of the books, at most ${MAX_IDS_WRITE}`),
    fields: z
      .array(z.enum(LOCK_FIELD_NAMES, enumMessage('Each entry of fields', LOCK_FIELD_NAMES)))
      .min(1, { error: 'fields needs at least one lock name; grimmory_get_lock_fields lists them' })
      .max(LOCK_FIELD_NAMES.length)
      .describe('Lock names such as ["titleLocked", "coverLocked"]; grimmory_get_lock_fields lists them'),
    locked: z
      .boolean(requiredError('locked is required: true locks the fields, false unlocks them'))
      .describe('true locks the fields, false unlocks them'),
    confirm: confirmField,
  })
  .strict();

export const RecalcMatchScoresInputSchema = z.object({ response_format: ResponseFormatSchema, confirm: confirmField }).strict();

export const GetMetadataLockFieldsInputSchema = z.object({ response_format: ResponseFormatSchema }).strict();

/** At most this many values one value can be split into. */
const MAX_TARGET_VALUES = 10;

const metadataValues = (field: string) =>
  z
    .array(textValue(`Each entry of ${field}`, 255), requiredError(`${field} is required`))
    .min(1, { error: `${field} needs at least one value` })
    .max(MAX_IDS_WRITE, { error: `${field} takes at most ${MAX_IDS_WRITE} values per call` });

export const ConsolidateMetadataInputSchema = z
  .object({
    response_format: ResponseFormatSchema,
    metadataType: z
      .enum(MERGE_METADATA_TYPES, enumMessage('metadataType', MERGE_METADATA_TYPES))
      .describe(`Kind of value: ${MERGE_METADATA_TYPES.join(', ')}`),
    targetValue: textValue('targetValue', 255)
      .optional()
      .describe('The value to keep; the merged values are renamed to it. To split values into several, give targetValues instead'),
    targetValues: z
      .array(textValue('Each entry of targetValues', 255), typeError('targetValues must be a list of text values'))
      .min(1, { error: 'targetValues needs at least one value' })
      .max(MAX_TARGET_VALUES, { error: `targetValues takes at most ${MAX_TARGET_VALUES} values` })
      .optional()
      .describe(
        'Several values that replace the merged values, to split one value into several: for example ' +
          '["Robert Louis Stevenson", "Lloyd Osbourne"] for the author "Robert Louis Stevenson & Lloyd Osbourne". ' +
          `Only for ${SPLIT_METADATA_TYPES.join(', ')}. Give either targetValue or targetValues`,
      ),
    valuesToMerge: metadataValues('valuesToMerge').describe('Values to replace with the target values; they disappear afterwards'),
    confirm: confirmField,
  })
  .strict();

export const DeleteMetadataValuesInputSchema = z
  .object({
    response_format: ResponseFormatSchema,
    metadataType: z
      .enum(MERGE_METADATA_TYPES, enumMessage('metadataType', MERGE_METADATA_TYPES))
      .describe(`Kind of value: ${MERGE_METADATA_TYPES.join(', ')}`),
    valuesToDelete: metadataValues('valuesToDelete').describe('Values to remove from every book in every library'),
    confirm: confirmField,
  })
  .strict();

export const ProspectiveMetadataInputSchema = z
  .object({
    bookId: idSchema('bookId').describe('ID of the book'),
    response_format: ResponseFormatSchema,
    providers: z
      .array(MetadataProviderEnum)
      .min(1, { error: `providers needs at least one of: ${METADATA_PROVIDERS.join(', ')}` })
      .max(METADATA_PROVIDERS.length)
      .optional()
      .describe('Providers to ask, such as ["Google", "OpenLibrary"]; default: every provider enabled in Grimmory'),
    isbn: z.string().max(20).optional().describe('ISBN to search for instead of the book\'s own'),
    title: textValue('title', 500).optional().describe('Title to search for instead of the book\'s own'),
    author: textValue('author', 500).optional().describe('Author to search for instead of the book\'s own'),
  })
  .strict();

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

export const PreviewFileMovesInputSchema = z
  .object({
    response_format: ResponseFormatSchema,
    bookIds: idArraySchema('bookIds', MAX_IDS_WRITE).describe(`IDs of the books, at most ${MAX_IDS_WRITE}`),
    metadata: EditableMetadataSchema.pick(Object.fromEntries(PATTERN_FIELDS.map((field) => [field, true])) as Record<(typeof PATTERN_FIELDS)[number], true>)
      .default({})
      .describe(
        'The values a change would give every book, as update_book_metadata takes them; fields left out keep the book\'s values. Leave it out to see where the files go at their next metadata change.',
      ),
    clear: z
      .array(z.enum(PATTERN_FIELDS, enumMessage('Each entry of clear', PATTERN_FIELDS)))
      .max(PATTERN_FIELDS.length)
      .default([])
      .describe('Fields the change would empty, such as ["seriesName"]'),
  })
  .strict();

export const FindPathCollisionsInputSchema = z
  .object({
    response_format: ResponseFormatSchema,
    libraryId: idSchema('libraryId').optional().describe('Only this library; leave it out for every library this account can see'),
  })
  .strict();

export const MoveFilesInputSchema = z
  .object({
    response_format: ResponseFormatSchema,
    bookIds: idArraySchema('bookIds', MAX_IDS_WRITE)
      .optional()
      .describe(`IDs of the books, at most ${MAX_IDS_WRITE}; give this or libraryId`),
    libraryId: idSchema('libraryId')
      .optional()
      .describe(
        `ID of a library, for every book of it whose files are not where its naming pattern puts them, at most ${MAX_LIBRARY_MOVES} a call; give this or bookIds`,
      ),
    targetLibraryId: idSchema('targetLibraryId')
      .optional()
      .describe('With bookIds: ID of the library to move the books into; leave it out to keep each book in its library'),
    targetFolderId: idSchema('targetFolderId')
      .optional()
      .describe(
        "With bookIds: ID of the library folder to move the books into, as grimmory_get_library lists them; leave it out to keep each book in its folder, or, for a book that moves into another library, to take that library's first folder",
      ),
    confirm: confirmField,
  })
  .strict()
  .refine((args) => (args.bookIds === undefined) !== (args.libraryId === undefined), {
    error: 'Give bookIds or libraryId: exactly one of them',
    path: ['bookIds'],
  })
  .refine((args) => args.libraryId === undefined || (args.targetLibraryId === undefined && args.targetFolderId === undefined), {
    error: 'targetLibraryId and targetFolderId go with bookIds only: a whole library is organized within its own folders',
    path: ['targetLibraryId'],
  });

// ---------------------------------------------------------------------------
// Sidecar files
// ---------------------------------------------------------------------------

export const GetSidecarContentInputSchema = GetBookInputSchema;
export const GetSidecarStatusInputSchema = GetBookInputSchema;
export const ExportSidecarInputSchema = GetBookInputSchema;
export const ImportSidecarInputSchema = GetBookInputSchema.extend({ confirm: confirmField });
export const BulkExportSidecarInputSchema = GetLibraryInputSchema.extend({ confirm: confirmField });
export const BulkImportSidecarInputSchema = BulkExportSidecarInputSchema;
