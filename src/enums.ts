// ============================================================================
// Grimmory MCP Server — Value lists taken from Grimmory v3.6.0 and v3.7.0
// ============================================================================
//
// Each list names the Grimmory source it was read from, so it can be checked
// again when Grimmory changes.

/** model/enums/ReadStatus.java. UNSET clears the status. */
export const READ_STATUSES = [
  'UNREAD',
  'READING',
  'RE_READING',
  'READ',
  'PARTIALLY_READ',
  'PAUSED',
  'WONT_READ',
  'ABANDONED',
  'UNSET',
] as const;

/** model/enums/BookFileType.java */
export const BOOK_FILE_TYPES = ['PDF', 'EPUB', 'CBX', 'FB2', 'MOBI', 'AZW3', 'AUDIOBOOK'] as const;

/** model/enums/MetadataProvider.java (mixed case, exactly as Grimmory spells them) */
export const METADATA_PROVIDERS = [
  'OpenLibrary',
  'Amazon',
  'GoodReads',
  'Google',
  'Hardcover',
  'Comicvine',
  'Douban',
  'Lubimyczytac',
  'Ranobedb',
  'Audible',
  'AppleBooks',
] as const;

/** model/enums/MergeMetadataType.java */
export const MERGE_METADATA_TYPES = [
  'authors',
  'categories',
  'moods',
  'tags',
  'series',
  'publishers',
  'languages',
] as const;

/** The kinds of values a book can have several of, so that one value can be split into several. */
export const SPLIT_METADATA_TYPES = ['authors', 'categories', 'moods', 'tags'] as const satisfies readonly (typeof MERGE_METADATA_TYPES)[number][];

/** model/entity/NotebookEntryView.java */
export const NOTEBOOK_ENTRY_TYPES = ['HIGHLIGHT', 'NOTE', 'BOOKMARK'] as const;

/** service/browse/BookSortRegistry.java, without `id` (rejected by SortParser). */
export const BOOK_SORT_KEYS = [
  'addedOn',
  'title',
  'subtitle',
  'seriesName',
  'seriesNumber',
  'publisher',
  'publishedDate',
  'amazonRating',
  'amazonReviewCount',
  'goodreadsRating',
  'goodreadsReviewCount',
  'hardcoverRating',
  'hardcoverReviewCount',
  'ranobedbRating',
  'lubimyczytacRating',
  'audibleRating',
  'audibleReviewCount',
  'applebooksRating',
  'applebooksReviewCount',
  'doubanRating',
  'doubanReviewCount',
  'narrator',
  'pageCount',
  'language',
  'personalRating',
  'lastReadTime',
  'readStatus',
  'dateFinished',
  'authorName',
  'authorSortName',
  'readingProgress',
] as const;
// `random` is left out on purpose: Grimmory picks a new seed per request, so
// page-based paging would repeat and skip books.

/**
 * The facets and sort keys of the book list that Grimmory has only since v3.7.0. v3.6.0 refuses them as unknown, and
 * the tools pass its answer on.
 */
export const SINCE_GRIMMORY_3_7 = {
  facets: ['douban_rating'],
  sorts: ['doubanRating', 'doubanReviewCount'],
} as const;

/** service/browse/BookFacetRegistry.java: the facets of the book list. */
export const BOOK_FACET_KEYS = [
  'author',
  'genre',
  'tag',
  'mood',
  'series',
  'publisher',
  'language',
  'narrator',
  'file_type',
  'content_rating',
  'amazon_rating',
  'goodreads_rating',
  'hardcover_rating',
  'ranobedb_rating',
  'lubimyczytac_rating',
  'audible_rating',
  'applebooks_rating',
  'douban_rating',
  'age_rating',
  'page_count',
  'match_score',
  'published_year',
  'library',
  'shelf',
  'shelf_status',
  'read_status',
  'personal_rating',
  'file_size',
  'comic_character',
  'comic_team',
  'comic_location',
  'comic_creator',
] as const;

/** The facets whose values Grimmory searches and pages: those defined with names(). */
export const SEARCHABLE_FACET_KEYS = [
  'author',
  'genre',
  'tag',
  'mood',
  'series',
  'publisher',
  'language',
  'narrator',
  'comic_character',
  'comic_team',
  'comic_location',
  'comic_creator',
] as const satisfies readonly (typeof BOOK_FACET_KEYS)[number][];

/**
 * How grimmory_find_duplicates matches books: the matchBy… fields of model/dto/request/DuplicateDetectionRequest.java,
 * in the order in which Grimmory tries them.
 */
export const DUPLICATE_MATCHES = ['isbn', 'external_id', 'title_author', 'directory', 'filename'] as const;

/** The matches Grimmory's web app starts with. */
export const DEFAULT_DUPLICATE_MATCHES = ['isbn', 'external_id', 'title_author'] as const satisfies readonly (typeof DUPLICATE_MATCHES)[number][];

/** service/browse/AuthorSortRegistry.java, without `id`. */
export const AUTHOR_SORT_KEYS = [
  'name',
  'sortName',
  'bookCount',
  'seriesCount',
  'addedOn',
  'lastReadTime',
  'personalRating',
  'amazonRating',
  'goodreadsRating',
  'hardcoverRating',
  'ranobedbRating',
] as const;

/**
 * model/entity/BookMetadataEntity.java: the 49 lock properties that
 * PUT /books/metadata/toggle-field-locks can set. Any other key makes
 * Grimmory fail with 500 and save nothing.
 */
export const LOCK_FIELDS = [
  'titleLocked',
  'subtitleLocked',
  'publisherLocked',
  'publishedDateLocked',
  'descriptionLocked',
  'isbn13Locked',
  'isbn10Locked',
  'openlibraryIdLocked',
  'asinLocked',
  'pageCountLocked',
  'languageLocked',
  'amazonRatingLocked',
  'amazonReviewCountLocked',
  'goodreadsRatingLocked',
  'goodreadsReviewCountLocked',
  'hardcoverRatingLocked',
  'hardcoverReviewCountLocked',
  'coverLocked',
  'audiobookCoverLocked',
  'seriesNameLocked',
  'seriesNumberLocked',
  'seriesTotalLocked',
  'authorsLocked',
  'categoriesLocked',
  'moodsLocked',
  'tagsLocked',
  'goodreadsIdLocked',
  'hardcoverIdLocked',
  'hardcoverBookIdLocked',
  'googleIdLocked',
  'comicvineIdLocked',
  'lubimyczytacIdLocked',
  'lubimyczytacRatingLocked',
  'ranobedbIdLocked',
  'ranobedbRatingLocked',
  'audibleIdLocked',
  'audibleRatingLocked',
  'audibleReviewCountLocked',
  'applebooksIdLocked',
  'applebooksRatingLocked',
  'applebooksReviewCountLocked',
  'doubanIdLocked',
  'doubanRatingLocked',
  'doubanReviewCountLocked',
  'reviewsLocked',
  'narratorLocked',
  'abridgedLocked',
  'ageRatingLocked',
  'contentRatingLocked',
] as const;

/** Alias Grimmory maps to coverLocked (service/metadata/BookMetadataService.java). */
export const LOCK_FIELD_ALIASES = ['thumbnailLocked'] as const;

/**
 * model/MetadataClearFlags.java: the fields PUT /books/{id}/metadata can clear. Its cover and audiobookCover flags
 * are left out: Grimmory v3.6.0 never reads them.
 */
export const CLEAR_FLAGS = [
  'title',
  'subtitle',
  'publisher',
  'publishedDate',
  'description',
  'seriesName',
  'seriesNumber',
  'seriesTotal',
  'isbn13',
  'isbn10',
  'openlibraryId',
  'asin',
  'goodreadsId',
  'comicvineId',
  'hardcoverId',
  'hardcoverBookId',
  'googleId',
  'pageCount',
  'language',
  'amazonRating',
  'amazonReviewCount',
  'goodreadsRating',
  'goodreadsReviewCount',
  'hardcoverRating',
  'hardcoverReviewCount',
  'lubimyczytacId',
  'lubimyczytacRating',
  'ranobedbId',
  'ranobedbRating',
  'audibleId',
  'audibleRating',
  'audibleReviewCount',
  'applebooksId',
  'applebooksRating',
  'applebooksReviewCount',
  'doubanId',
  'doubanRating',
  'doubanReviewCount',
  'authors',
  'categories',
  'moods',
  'tags',
  'reviews',
  'narrator',
  'abridged',
  'ageRating',
  'contentRating',
] as const;

/** model/enums/ContentRating.java (BookMetadata.contentRating is a free string in Grimmory). */
export const CONTENT_RATINGS = ['EVERYONE', 'TEEN', 'MATURE', 'ADULT', 'EXPLICIT'] as const;

/** Dimensions of GET /api/v1/stats/reading/distribution/{dimension} (controller/ReadingStatsController.java). */
export const READING_DISTRIBUTION_DIMENSIONS = ['status', 'rating', 'stopped'] as const;

/** The statistics of grimmory_get_stats: Grimmory's distributions, and those the server condenses. */
export const READING_STATISTICS = [...READING_DISTRIBUTION_DIMENSIONS, 'length', 'decade', 'outside', 'profile'] as const;

/** service/stats/BookQueries.java, PAGE_BANDS: the page count bands, from the shortest books to the longest. */
export const PAGE_BANDS = ['up-to-100', '101-to-200', '201-to-300', '301-to-500', '501-to-750', '751-to-1000', 'over-1000'] as const;

/** service/stats/BookQueries.java, METADATA_BANDS: the bands of the metadata score, from the best to the worst. */
export const METADATA_SCORE_BANDS = ['excellent', 'good', 'fair', 'poor', 'very-poor'] as const;

/** What grimmory_get_library_stats counts the books by, under its own names. */
export const LIBRARY_DISTRIBUTIONS = ['format', 'language', 'metadataScore', 'pages', 'publicationDecade'] as const;

/** The kinds of GET /api/v1/stats/library/top/{kind}, and what it ranks them by (controller/LibraryStatsController.java). */
export const TOP_KINDS = ['author', 'genre', 'series', 'publisher', 'tag', 'mood'] as const;
export const DEFAULT_TOP_KINDS = ['author', 'genre', 'series'] as const satisfies readonly (typeof TOP_KINDS)[number][];
export const TOP_MEASURES = ['books', 'read', 'rating'] as const;

/** The states and orders of GET /api/v1/stats/reading/series (service/stats/SeriesQueries.java). */
export const SERIES_STATES = ['in-progress', 'paused', 'not-started', 'completed', 'abandoned'] as const;
export const SERIES_SORTS = ['progress', 'rating', 'books', 'name'] as const;

export type ReadStatus = (typeof READ_STATUSES)[number];
export type BookFileType = (typeof BOOK_FILE_TYPES)[number];
export type MetadataProvider = (typeof METADATA_PROVIDERS)[number];
export type MergeMetadataType = (typeof MERGE_METADATA_TYPES)[number];
export type NotebookEntryType = (typeof NOTEBOOK_ENTRY_TYPES)[number];
export type BookSortKey = (typeof BOOK_SORT_KEYS)[number];
export type AuthorSortKey = (typeof AUTHOR_SORT_KEYS)[number];
export type LockField = (typeof LOCK_FIELDS)[number];
export type ClearFlag = (typeof CLEAR_FLAGS)[number];
export type ReadingDistributionDimension = (typeof READING_DISTRIBUTION_DIMENSIONS)[number];
export type ReadingStatistic = (typeof READING_STATISTICS)[number];
export type LibraryDistribution = (typeof LIBRARY_DISTRIBUTIONS)[number];
export type TopKind = (typeof TOP_KINDS)[number];
export type TopMeasure = (typeof TOP_MEASURES)[number];
