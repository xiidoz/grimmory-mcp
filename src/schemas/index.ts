/**
 * Grimmory MCP Server - Zod Input Validation Schemas
 *
 * Messages are written for the model: they name the field, the allowed
 * values and the fix, because validation errors come back as tool errors.
 *
 * Every input schema is a plain strict object. A refinement on the whole
 * object would turn it into a ZodEffects, which the SDK lists as an empty
 * schema; checks across fields live in the tool handlers instead.
 */

import { z } from 'zod';
import {
  DEFAULT_PAGE_SIZE,
  MAX_IDS_EXTERNAL_WRITE,
  MAX_IDS_WRITE,
  MAX_ITEMS_LOOP,
  MAX_PAGE_SIZE,
} from '../constants.js';
import {
  AUTHOR_SORT_KEYS,
  BOOK_SORT_KEYS,
  CLEAR_FLAGS,
  LOCK_FIELD_ALIASES,
  LOCK_FIELDS,
  MERGE_METADATA_TYPES,
  METADATA_PROVIDERS,
  NOTEBOOK_ENTRY_TYPES,
  READ_STATUSES,
} from '../enums.js';

// ---------------------------------------------------------------------------
// Building blocks
// ---------------------------------------------------------------------------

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
      .number({ invalid_type_error: message, required_error: `${field} is required: ${message}` })
      .int({ message })
      .positive({ message })
      .max(Number.MAX_SAFE_INTEGER, { message }),
  );
}

/** A list of IDs, at least one and at most `max`. Duplicates are removed. */
export function idArraySchema(field: string, max: number) {
  return z
    .array(idSchema(`Each entry of ${field}`), {
      invalid_type_error: `${field} must be a list of IDs such as [12, 15]`,
      required_error: `${field} is required: give a list of IDs such as [12, 15]`,
    })
    .min(1, { message: `${field} needs at least one ID` })
    .max(max, { message: `${field} takes at most ${max} IDs per call; split the list into several calls` })
    .transform((ids) => [...new Set(ids)]);
}

export const ResponseFormatSchema = z
  .enum(['json', 'markdown'], {
    errorMap: () => ({ message: 'response_format must be "json" or "markdown"' }),
  })
  .default('json')
  .describe('Output format: "json" (default, compact) or "markdown" (readable summary)');

const pageField = z
  .number({ invalid_type_error: 'page must be a whole number: 0 is the first page' })
  .int({ message: 'page must be a whole number: 0 is the first page' })
  .min(0, { message: 'page must be 0 or more: 0 is the first page' })
  .default(0)
  .describe('Page number, starting at 0');

const sizeField = z
  .number({ invalid_type_error: `size must be a whole number from 1 to ${MAX_PAGE_SIZE}` })
  .int({ message: `size must be a whole number from 1 to ${MAX_PAGE_SIZE}` })
  .min(1, { message: `size must be at least 1` })
  .max(MAX_PAGE_SIZE, { message: `size must be at most ${MAX_PAGE_SIZE}` })
  .default(DEFAULT_PAGE_SIZE)
  .describe(`Items per page, 1 to ${MAX_PAGE_SIZE} (default ${DEFAULT_PAGE_SIZE})`);

const directionField = z
  .enum(['asc', 'desc'], { errorMap: () => ({ message: 'dir must be "asc" or "desc"' }) })
  .default('asc')
  .describe('Sort direction: "asc" (default) or "desc"');

function enumMessage(field: string, values: readonly string[]): { errorMap: z.ZodErrorMap } {
  return { errorMap: () => ({ message: `${field} must be one of: ${values.join(', ')}` }) };
}

const searchField = (what: string) =>
  z
    .string({ invalid_type_error: 'search must be text' })
    .trim()
    .min(1, { message: 'search must not be empty; leave it out to list everything' })
    .max(200, { message: 'search must be at most 200 characters' })
    .optional()
    .describe(`Text to search ${what} for`);

const nonEmptyText = (field: string, max: number) =>
  z
    .string({ invalid_type_error: `${field} must be text`, required_error: `${field} is required` })
    .trim()
    .min(1, { message: `${field} must not be empty` })
    .max(max, { message: `${field} must be at most ${max} characters` });

const regionField = z
  .string()
  .regex(/^[a-z]{2}$/, { message: 'region must be a two-letter lower-case code such as "us", "uk" or "de"' })
  .default('us')
  .describe('Audible region of the author data, such as "us" (default), "uk", "de", "fr"');

export const ReadStatusEnum = z.enum(READ_STATUSES, enumMessage('status', READ_STATUSES));

export const MetadataProviderEnum = z.enum(METADATA_PROVIDERS, enumMessage('provider', METADATA_PROVIDERS));

const isbnField = z
  .string({ required_error: 'isbn is required' })
  .transform((value) => value.replace(/[\s-]/g, '').toUpperCase())
  .refine((value) => /^(?:\d{9}[\dX]|\d{13})$/.test(value), {
    message: 'isbn must be an ISBN-10 or ISBN-13, such as 9780141439518 (hyphens and spaces are ignored)',
  });

// ---------------------------------------------------------------------------
// Books
// ---------------------------------------------------------------------------

export const ListBooksInputSchema = z
  .object({
    response_format: ResponseFormatSchema,
    page: pageField,
    size: sizeField,
    sort: z
      .enum(BOOK_SORT_KEYS, enumMessage('sort', BOOK_SORT_KEYS))
      .default('title')
      .describe('Sort key (default "title")'),
    dir: directionField,
    libraryId: idSchema('libraryId').optional().describe('Only books of this library'),
    search: searchField('titles, authors, series and other book fields'),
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

export const GetLibraryInputSchema = z
  .object({
    libraryId: idSchema('libraryId').describe('ID of the library'),
    response_format: ResponseFormatSchema,
  })
  .strict();

export const ListShelvesInputSchema = z.object({ response_format: ResponseFormatSchema }).strict();

export const GetShelfBooksInputSchema = z
  .object({
    shelfId: idSchema('shelfId').describe('ID of the shelf'),
    response_format: ResponseFormatSchema,
    page: pageField,
    size: sizeField,
    sort: z
      .enum(BOOK_SORT_KEYS, enumMessage('sort', BOOK_SORT_KEYS))
      .default('title')
      .describe('Sort key (default "title")'),
    dir: directionField,
  })
  .strict();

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
      .string({ invalid_type_error: 'description must be text' })
      .max(10000, { message: 'description must be at most 10000 characters' })
      .optional()
      .describe('New description; an empty string clears it'),
    asin: z
      .string({ invalid_type_error: 'asin must be text' })
      .regex(/^[A-Za-z0-9]{0,20}$/, { message: 'asin must be up to 20 letters and digits; an empty string clears it' })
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
      .regex(/^[A-Za-z0-9]{1,20}$/, { message: 'asin must be 1 to 20 letters and digits' })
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
      .string({ required_error: 'asin is required: take it from grimmory_search_author_metadata' })
      .regex(/^[A-Za-z0-9]{1,20}$/, { message: 'asin must be 1 to 20 letters and digits, as returned by grimmory_search_author_metadata' })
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
    url: z
      .string({ required_error: 'url is required' })
      .max(2000, { message: 'url must be at most 2000 characters' })
      .url({ message: 'url must be a full http or https address' })
      .refine((value) => /^https?:\/\//i.test(value), { message: 'url must start with http:// or https://' })
      .describe('Address of the image, for example from grimmory_search_author_photos'),
  })
  .strict();

export const DeleteAuthorsInputSchema = z
  .object({
    response_format: ResponseFormatSchema,
    authorIds: idArraySchema('authorIds', MAX_IDS_WRITE).describe(`IDs of the authors, at most ${MAX_IDS_WRITE}`),
  })
  .strict();

export const AutoMatchAuthorsInputSchema = z
  .object({
    response_format: ResponseFormatSchema,
    authorIds: idArraySchema('authorIds', MAX_IDS_EXTERNAL_WRITE).describe(
      `IDs of the authors to match, at most ${MAX_IDS_EXTERNAL_WRITE}`,
    ),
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
      .number({
        invalid_type_error: 'rating must be a whole number from 1 to 10',
        required_error: 'rating is required: a whole number from 1 to 10',
      })
      .int({ message: 'rating must be a whole number from 1 to 10' })
      .min(1, { message: 'rating must be at least 1' })
      .max(10, { message: 'rating must be at most 10 (Grimmory rates from 1 to 10)' })
      .describe('Personal rating from 1 to 10'),
  })
  .strict();

export const UpdateProgressInputSchema = z
  .object({
    bookId: idSchema('bookId').describe('ID of the book'),
    response_format: ResponseFormatSchema,
    progress: z
      .number({
        invalid_type_error: 'progress must be a number from 0 to 100',
        required_error: 'progress is required: a percentage from 0 to 100',
      })
      .min(0, { message: 'progress must be at least 0' })
      .max(100, { message: 'progress must be at most 100' })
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
      .min(1, { message: 'types needs at least one of HIGHLIGHT, NOTE, BOOKMARK; leave it out for all three' })
      .optional()
      .describe('Entry types to include: HIGHLIGHT, NOTE, BOOKMARK (default: all three)'),
    search: searchField('the highlighted text and notes'),
    dir: z
      .enum(['asc', 'desc'], { errorMap: () => ({ message: 'dir must be "asc" or "desc"' }) })
      .default('desc')
      .describe('Order by date: "desc" (newest first, default) or "asc"'),
  })
  .strict();

// ---------------------------------------------------------------------------
// Statistics and recommendations
// ---------------------------------------------------------------------------

export const GetStatsInputSchema = z.object({ response_format: ResponseFormatSchema }).strict();

export const GetSimilarBooksInputSchema = z
  .object({
    bookId: idSchema('bookId').describe('ID of the book to find similar books for'),
    response_format: ResponseFormatSchema,
    limit: z
      .number({ invalid_type_error: 'limit must be a whole number from 1 to 25' })
      .int({ message: 'limit must be a whole number from 1 to 25' })
      .min(1, { message: 'limit must be at least 1' })
      .max(25, { message: 'limit must be at most 25' })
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
      .array(isbnField, { required_error: 'isbns is required: a list of ISBNs' })
      .min(1, { message: 'isbns needs at least one ISBN' })
      .max(MAX_ITEMS_LOOP, {
        message: `isbns takes at most ${MAX_ITEMS_LOOP} ISBNs per call; split the list into several calls`,
      })
      .describe(`ISBN-10 or ISBN-13 values, at most ${MAX_ITEMS_LOOP}`),
  })
  .strict();

const textValue = (field: string, max = 1000) =>
  z.string({ invalid_type_error: `${field} must be text` }).trim().min(1, { message: `${field} must not be empty; use clear to empty a field` }).max(max, {
    message: `${field} must be at most ${max} characters`,
  });

const textList = (field: string) =>
  z
    .array(textValue(`Each entry of ${field}`, 255), { invalid_type_error: `${field} must be a list of text values` })
    .min(1, { message: `${field} needs at least one value; to empty it, name it in clear` })
    .max(100, { message: `${field} takes at most 100 values` });

const isoDate = (field: string) =>
  z
    .string({ invalid_type_error: `${field} must be a date such as 1897-05-26` })
    .regex(/^\d{4}-\d{2}-\d{2}$/, { message: `${field} must be a date in the form YYYY-MM-DD, such as 1897-05-26` })
    .refine((value) => !Number.isNaN(Date.parse(`${value}T00:00:00Z`)), { message: `${field} must be a real calendar date` });

const nonNegativeInt = (field: string, max: number) =>
  z
    .number({ invalid_type_error: `${field} must be a whole number` })
    .int({ message: `${field} must be a whole number` })
    .min(0, { message: `${field} must be 0 or more` })
    .max(max, { message: `${field} must be at most ${max}` });

/** The book fields update_book_metadata may set. Locks and covers are left out on purpose. */
export const EditableMetadataSchema = z
  .object({
    title: textValue('title', 1000),
    subtitle: textValue('subtitle', 1000),
    publisher: textValue('publisher', 1000),
    publishedDate: isoDate('publishedDate'),
    description: textValue('description', 20000),
    seriesName: textValue('seriesName', 1000),
    seriesNumber: z
      .number({ invalid_type_error: 'seriesNumber must be a number such as 3 or 2.5' })
      .min(0, { message: 'seriesNumber must be 0 or more' })
      .max(100000, { message: 'seriesNumber is too large' }),
    seriesTotal: nonNegativeInt('seriesTotal', 100000),
    isbn13: z.string().regex(/^\d{13}$/, { message: 'isbn13 must be 13 digits without hyphens' }),
    isbn10: z.string().regex(/^\d{9}[\dX]$/, { message: 'isbn10 must be 9 digits and a final digit or X, without hyphens' }),
    pageCount: nonNegativeInt('pageCount', 1000000),
    language: textValue('language', 50),
    narrator: textValue('narrator', 1000),
    abridged: z.boolean({ invalid_type_error: 'abridged must be true or false' }),
    asin: z.string().regex(/^[A-Za-z0-9]{1,20}$/, { message: 'asin must be 1 to 20 letters and digits' }),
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
      'Fields to set; fields left out stay as they are. Genres are called "categories". Locked fields are refused; unlock them first.',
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
  })
  .strict();

export const GetFileMetadataInputSchema = GetBookInputSchema;

export const GetComicInfoInputSchema = GetBookInputSchema;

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
  })
  .strict();

export const ToggleAllLocksInputSchema = z
  .object({
    response_format: ResponseFormatSchema,
    bookIds: idArraySchema('bookIds', MAX_IDS_WRITE).describe(`IDs of the books, at most ${MAX_IDS_WRITE}`),
    locked: z
      .boolean({ required_error: 'locked is required: true locks every field, false unlocks every field' })
      .describe('true locks every metadata field of the books, false unlocks them'),
  })
  .strict();

const LOCK_FIELD_NAMES = [...LOCK_FIELDS, ...LOCK_FIELD_ALIASES] as const;

export const ToggleFieldLocksInputSchema = z
  .object({
    response_format: ResponseFormatSchema,
    bookIds: idArraySchema('bookIds', MAX_IDS_WRITE).describe(`IDs of the books, at most ${MAX_IDS_WRITE}`),
    fields: z
      .array(z.enum(LOCK_FIELD_NAMES, enumMessage('Each entry of fields', LOCK_FIELD_NAMES)))
      .min(1, { message: 'fields needs at least one lock name; grimmory_get_lock_fields lists them' })
      .max(LOCK_FIELD_NAMES.length)
      .describe('Lock names such as ["titleLocked", "coverLocked"]; grimmory_get_lock_fields lists them'),
    locked: z
      .boolean({ required_error: 'locked is required: true locks the fields, false unlocks them' })
      .describe('true locks the fields, false unlocks them'),
  })
  .strict();

export const RecalcMatchScoresInputSchema = z.object({ response_format: ResponseFormatSchema }).strict();

export const GetMetadataLockFieldsInputSchema = z.object({ response_format: ResponseFormatSchema }).strict();

const metadataValues = (field: string) =>
  z
    .array(textValue(`Each entry of ${field}`, 255), { required_error: `${field} is required` })
    .min(1, { message: `${field} needs at least one value` })
    .max(MAX_IDS_WRITE, { message: `${field} takes at most ${MAX_IDS_WRITE} values per call` });

export const ConsolidateMetadataInputSchema = z
  .object({
    response_format: ResponseFormatSchema,
    metadataType: z
      .enum(MERGE_METADATA_TYPES, enumMessage('metadataType', MERGE_METADATA_TYPES))
      .describe(`Kind of value: ${MERGE_METADATA_TYPES.join(', ')}`),
    targetValue: textValue('targetValue', 255).describe('The value to keep; the merged values are renamed to it'),
    valuesToMerge: metadataValues('valuesToMerge').describe('Values to merge into targetValue; they disappear afterwards'),
  })
  .strict();

export const DeleteMetadataValuesInputSchema = z
  .object({
    response_format: ResponseFormatSchema,
    metadataType: z
      .enum(MERGE_METADATA_TYPES, enumMessage('metadataType', MERGE_METADATA_TYPES))
      .describe(`Kind of value: ${MERGE_METADATA_TYPES.join(', ')}`),
    valuesToDelete: metadataValues('valuesToDelete').describe('Values to remove from every book in every library'),
  })
  .strict();

export const ProspectiveMetadataInputSchema = z
  .object({
    bookId: idSchema('bookId').describe('ID of the book'),
    response_format: ResponseFormatSchema,
    providers: z
      .array(MetadataProviderEnum)
      .min(1, { message: `providers needs at least one of: ${METADATA_PROVIDERS.join(', ')}` })
      .max(METADATA_PROVIDERS.length)
      .optional()
      .describe('Providers to ask, such as ["Google", "OpenLibrary"]; default: every provider enabled in Grimmory'),
    isbn: z.string().max(20).optional().describe('ISBN to search for instead of the book\'s own'),
    title: textValue('title', 500).optional().describe('Title to search for instead of the book\'s own'),
    author: textValue('author', 500).optional().describe('Author to search for instead of the book\'s own'),
  })
  .strict();

// ---------------------------------------------------------------------------
// Sidecar files
// ---------------------------------------------------------------------------

export const GetSidecarContentInputSchema = GetBookInputSchema;
export const GetSidecarStatusInputSchema = GetBookInputSchema;
export const ExportSidecarInputSchema = GetBookInputSchema;
export const ImportSidecarInputSchema = GetBookInputSchema;
export const BulkExportSidecarInputSchema = GetLibraryInputSchema;
export const BulkImportSidecarInputSchema = GetLibraryInputSchema;
