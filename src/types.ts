// ============================================================================
// Grimmory MCP Server — Response and request shapes of Grimmory v3.6.0 and v3.7.0
// Source: https://github.com/grimmory-tools/grimmory
// ============================================================================
//
// Read from Grimmory's backend DTOs (backend/src/main/java/org/booklore/...),
// not from its web app. Most DTOs leave out null fields, so nearly every
// property is optional. Dates are ISO-8601 strings.

import type {
  BookFileType,
  ClearFlag,
  MergeMetadataType,
  MetadataProvider,
  NotebookEntryType,
  ReadStatus,
} from './enums.js';

export type {
  AuthorSortKey,
  BookFileType,
  BookSortKey,
  ClearFlag,
  LockField,
  MergeMetadataType,
  MetadataProvider,
  NotebookEntryType,
  ReadStatus,
  ReadingDistributionDimension,
} from './enums.js';

// ---------------------------------------------------------------------------
// Envelopes
// ---------------------------------------------------------------------------

/** browse/BrowsePage.java: GET /books/page and GET /authors/page. */
export interface BrowsePage<T> {
  content: T[];
  page: {
    number: number;
    size: number;
    /** With collapse_series=true: the number of series groups. */
    totalElements: number;
    totalPages: number;
    cursor?: string;
    /** Only with collapse_series=true: the number of books. */
    totalMembers?: number;
  };
  links?: BrowseLink[];
}

/** browse/Link.java. `rel` is a bare string for one relation. */
export interface BrowseLink {
  rel: string | string[];
  href: string;
  type?: string;
}

/** model/dto/browse/FacetGroupsResponse.java: the facets of the book list, or the values of one. */
export interface FacetGroupsResponse {
  links?: BrowseLink[];
  facets: FacetGroup[];
}

export interface FacetGroup {
  /** `rel` is "facet", or "sort" for the group that lists the sort keys. */
  metadata: { rel: string; key: string; title: string; hasItems?: boolean };
  links: FacetLink[];
}

/**
 * One value with its number of books. A number facet starts with a templated link, without a value, that gives the
 * lowest and highest value. A value that the request selected has "self" among its relations.
 */
export interface FacetLink {
  rel: string | string[];
  href: string;
  type?: string;
  templated?: boolean;
  title?: string;
  value?: string;
  properties?: { numberOfItems?: number; min?: number; max?: number };
}

/** Spring Data PagedModel (config/WebMvcConfig.java): GET /notebook. */
export interface PagedModel<T> {
  content: T[];
  page: { size: number; number: number; totalElements: number; totalPages: number };
}

/** exception/ErrorResponse.java */
export interface ErrorBody {
  status: number;
  message: string;
  timestamp?: string;
  details?: string[];
}

/** model/dto/AccessTokenDto.java: POST /auth/login and /auth/refresh. */
export interface AuthResponse {
  accessToken: string;
  refreshToken: string;
  /** Lifetime in seconds (7200). */
  expires?: number;
  /** Only on login. */
  isDefaultPassword?: boolean;
}

// ---------------------------------------------------------------------------
// Libraries and shelves
// ---------------------------------------------------------------------------

export interface SortSpec {
  field: string | null;
  direction: 'ASCENDING' | 'DESCENDING' | null;
}

/** model/dto/Library.java */
export interface Library {
  id?: number;
  name?: string;
  sort?: SortSpec;
  icon?: string;
  iconType?: 'LUCIDE' | 'CUSTOM_SVG';
  fileNamingPattern?: string;
  watch?: boolean;
  paths?: Array<{ id?: number; path?: string }>;
  formatPriority?: BookFileType[];
  allowedFormats?: BookFileType[];
  organizationMode?: string;
  metadataSource?: string;
}

/** model/dto/Shelf.java */
export interface Shelf {
  id?: number;
  name?: string;
  icon?: string;
  iconType?: 'LUCIDE' | 'CUSTOM_SVG';
  sort?: SortSpec;
  /** The owner's user ID. */
  userId?: number;
  publicShelf?: boolean;
  bookCount?: number;
}

/** model/dto/response/DuplicateGroup.java: books that one match finds alike, with the one Grimmory suggests keeping. */
export interface DuplicateGroup {
  suggestedTargetBookId?: number;
  /** ISBN, EXTERNAL_ID, TITLE_AUTHOR, DIRECTORY or FILENAME. */
  matchReason?: string;
  books?: Book[];
}

/** model/dto/MagicShelf.java: a shelf whose books are those that match its rules. */
export interface MagicShelf {
  id?: number;
  name?: string;
  icon?: string;
  iconType?: 'LUCIDE' | 'CUSTOM_SVG';
  /** The rules as JSON text: a MagicShelfGroup. */
  filterJson?: string;
  isPublic?: boolean;
}

/** model/dto/GroupRule.java: rules joined by "and" or "or"; an entry is a rule or another group. */
export interface MagicShelfGroup {
  name?: string;
  type: 'group';
  join?: 'and' | 'or';
  rules?: (MagicShelfRule | MagicShelfGroup)[];
}

/** model/dto/Rule.java. `field` and `operator` are those of RuleField.java and RuleOperator.java. */
export interface MagicShelfRule {
  type?: string;
  field?: string;
  operator?: string;
  value?: unknown;
  valueStart?: unknown;
  valueEnd?: unknown;
}

// ---------------------------------------------------------------------------
// Books
// ---------------------------------------------------------------------------

/** model/dto/BookFile.java. `isBook` is serialised as `book`. */
export interface BookFile {
  id?: number;
  bookId?: number;
  fileName?: string;
  filePath?: string;
  fileSubPath?: string;
  book?: boolean;
  folderBased?: boolean;
  bookType?: BookFileType;
  archiveType?: string;
  fileSizeKb?: number;
  extension?: string;
  description?: string;
  addedOn?: string;
}

export interface PercentProgress {
  percentage?: number | null;
}

export interface PdfProgress extends PercentProgress {
  page?: number | null;
}

export interface EpubProgress extends PercentProgress {
  cfi?: string | null;
  href?: string | null;
}

export interface AudiobookProgress extends PercentProgress {
  positionMs?: number | null;
  trackIndex?: number | null;
}

/** model/dto/BookReview.java */
export interface BookReview {
  id?: number;
  metadataProvider?: MetadataProvider;
  reviewerName?: string;
  title?: string;
  rating?: number;
  date?: string;
  body?: string;
  country?: string;
  spoiler?: boolean;
  followersCount?: number;
  textReviewsCount?: number;
}

/** model/dto/ComicMetadata.java (only the fields this server shows). */
export interface ComicMetadata {
  issueNumber?: string;
  volumeName?: string;
  volumeNumber?: number;
  storyArc?: string;
  storyArcNumber?: number;
  alternateSeries?: string;
  alternateIssue?: string;
  pencillers?: string[];
  inkers?: string[];
  colorists?: string[];
  letterers?: string[];
  coverArtists?: string[];
  editors?: string[];
  imprint?: string;
  format?: string;
  blackAndWhite?: boolean;
  manga?: boolean;
  readingDirection?: string;
  characters?: string[];
  teams?: string[];
  locations?: string[];
  webLink?: string;
  notes?: string;
  [key: string]: unknown;
}

/**
 * model/dto/BookMetadata.java. The book's title lives here: `Book.title` is
 * never filled. Genres are called `categories`. The `*Locked` flags are left
 * out of this type; they come through as extra keys.
 */
export interface BookMetadata {
  bookId?: number;
  title?: string;
  subtitle?: string;
  publisher?: string;
  publishedDate?: string;
  description?: string;
  seriesName?: string;
  seriesNumber?: number;
  seriesTotal?: number;
  isbn13?: string;
  isbn10?: string;
  pageCount?: number;
  language?: string;
  narrator?: string;
  abridged?: boolean;
  comicMetadata?: ComicMetadata;
  openlibraryId?: string;
  asin?: string;
  goodreadsId?: string;
  hardcoverId?: string;
  googleId?: string;
  amazonRating?: number;
  amazonReviewCount?: number;
  goodreadsRating?: number;
  goodreadsReviewCount?: number;
  hardcoverRating?: number;
  hardcoverReviewCount?: number;
  authors?: string[];
  categories?: string[];
  moods?: string[];
  tags?: string[];
  /** Set on provider results, not on stored books. */
  provider?: MetadataProvider;
  /** Set on provider results: a cover URL. */
  thumbnailUrl?: string;
  bookReviews?: BookReview[];
  rating?: number;
  ageRating?: number;
  contentRating?: string;
  allMetadataLocked?: boolean;
  [key: string]: unknown;
}

/**
 * model/dto/Book.java: GET /books/{id}. Items of /books/page, /books/batch and
 * /books/{id}/recommendations have the same shape with fewer metadata fields.
 */
export interface Book {
  id?: number;
  libraryId?: number;
  libraryName?: string;
  /** The library folder the book's files are in. */
  libraryPath?: { id?: number };
  primaryFile?: BookFile;
  /** Never filled by Grimmory; use `metadata.title`. */
  title?: string;
  lastReadTime?: string;
  addedOn?: string;
  metadata?: BookMetadata;
  metadataMatchScore?: number;
  pdfProgress?: PdfProgress;
  epubProgress?: EpubProgress;
  cbxProgress?: PdfProgress;
  audiobookProgress?: AudiobookProgress;
  koreaderProgress?: PercentProgress;
  koboProgress?: PercentProgress;
  /** 1 to 10. */
  personalRating?: number;
  shelves?: Shelf[];
  readStatus?: ReadStatus;
  dateFinished?: string;
  alternativeFormats?: BookFile[];
  supplementaryFiles?: BookFile[];
  isPhysical?: boolean;
  /** Only with collapse_series=true. */
  seriesBookIds?: number[];
}

// ---------------------------------------------------------------------------
// Reading state
// ---------------------------------------------------------------------------

/** model/dto/response/BookStatusUpdateResponse.java: items of POST /books/status. */
export interface BookStatusUpdateResponse {
  bookId: number;
  readStatus: ReadStatus | null;
  readStatusModifiedTime: string | null;
  dateFinished: string | null;
}

/** model/dto/response/PersonalRatingUpdateResponse.java: items of PUT /books/personal-rating. */
export interface PersonalRatingUpdateResponse {
  bookId: number;
  personalRating: number | null;
}

/** model/dto/request/ReadProgressRequest.java (only the parts this server sends). */
export interface ReadProgressRequest {
  bookId: number;
  fileProgress: {
    bookFileId: number;
    progressPercent: number;
  };
}

// ---------------------------------------------------------------------------
// Authors
// ---------------------------------------------------------------------------

/** model/dto/AuthorSummary.java: items of /authors/page and auto-match events. */
export interface AuthorSummary {
  id?: number;
  name?: string;
  asin?: string;
  bookCount?: number;
  hasPhoto?: boolean;
}

/** model/dto/AuthorDetails.java: GET /authors/{id}, by-name, PUT, match. */
export interface AuthorDetails {
  id?: number;
  name?: string;
  description?: string;
  asin?: string;
  nameLocked?: boolean;
  descriptionLocked?: boolean;
  asinLocked?: boolean;
  photoLocked?: boolean;
}

/** model/dto/AuthorSearchResult.java */
export interface AuthorSearchResult {
  source: 'AUDNEXUS' | null;
  asin: string | null;
  name: string | null;
  description: string | null;
  imageUrl: string | null;
}

/** model/dto/CoverImage.java: events of the author photo search. */
export interface CoverImage {
  url: string | null;
  width?: number;
  height?: number;
  index?: number;
}

// ---------------------------------------------------------------------------
// Notes and notebook
// ---------------------------------------------------------------------------

/** model/dto/BookNote.java: the older notes with a title, not the reader's notes. */
export interface BookNote {
  id: number;
  userId?: number;
  bookId: number;
  title: string | null;
  content: string;
  createdAt: string | null;
  updatedAt: string | null;
}

/** model/dto/NotebookEntry.java */
export interface NotebookEntry {
  id: number;
  type: NotebookEntryType;
  bookId: number;
  bookTitle: string | null;
  text: string | null;
  note: string | null;
  color: string | null;
  style: string | null;
  chapterTitle: string | null;
  primaryBookType: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

// ---------------------------------------------------------------------------
// Metadata editing
// ---------------------------------------------------------------------------

export type MetadataClearFlags = Partial<Record<ClearFlag, boolean>>;

/** model/dto/request/BulkMetadataUpdateRequest.java */
export interface BulkMetadataUpdateRequest {
  bookIds: number[];
  authors?: string[];
  clearAuthors?: boolean;
  publisher?: string;
  clearPublisher?: boolean;
  language?: string;
  clearLanguage?: boolean;
  seriesName?: string;
  clearSeriesName?: boolean;
  seriesTotal?: number;
  clearSeriesTotal?: boolean;
  publishedDate?: string;
  clearPublishedDate?: boolean;
  genres?: string[];
  clearGenres?: boolean;
  moods?: string[];
  clearMoods?: boolean;
  tags?: string[];
  clearTags?: boolean;
  mergeCategories?: boolean;
  mergeMoods?: boolean;
  mergeTags?: boolean;
  ageRating?: number;
  clearAgeRating?: boolean;
  contentRating?: string;
  clearContentRating?: boolean;
}

/** model/dto/request/MergeMetadataRequest.java */
export interface MergeMetadataRequest {
  metadataType: MergeMetadataType;
  targetValues: string[];
  valuesToMerge: string[];
}

/** model/dto/request/DeleteMetadataRequest.java */
export interface DeleteMetadataRequest {
  metadataType: MergeMetadataType;
  valuesToDelete: string[];
}

/** model/dto/MetadataProviderDto.java: items of GET /metadata/providers. */
export interface MetadataProviderStatus {
  name?: MetadataProvider;
  enabled: boolean;
}

// ---------------------------------------------------------------------------
// Sidecar files
// ---------------------------------------------------------------------------

/** model/dto/sidecar/SidecarMetadata.java */
export interface SidecarMetadata {
  version?: string;
  generatedAt?: string;
  generatedBy?: string;
  metadata?: Record<string, unknown>;
  cover?: { source?: string; path?: string };
}

export type SidecarSyncStatus = 'IN_SYNC' | 'OUTDATED' | 'MISSING' | 'CONFLICT' | 'NOT_APPLICABLE';

// ---------------------------------------------------------------------------
// Statistics
// ---------------------------------------------------------------------------

/** model/dto/stats/StatsResponses.java: GET /stats/reading/distribution/{dimension} and /stats/library/distribution/{dimension}. */
export interface Distribution {
  rows: Array<{ value: string | number | null; books: number }>;
  other?: number | null;
  average?: number | null;
}

/** StatsResponses.Rows, which holds the cells below. */
export interface StatRows<T> {
  rows: T[];
}

/** GET /stats/reading/length: rated books per page count band and personal rating. */
export interface LengthCell {
  band: string;
  rating: number;
  books: number;
}

/** GET /stats/reading/decade: rated books per publication decade and personal rating. */
export interface DecadeCell {
  decade: number;
  rating: number;
  books: number;
}

/**
 * GET /stats/reading/comparison: books per outside rating, in half stars from 0 to 10, and personal rating from 1 to
 * 10. gapSum adds up how many stars, of 5, the personal ratings are above the outside ones.
 */
export interface ComparisonCell {
  outside: number;
  rating: number;
  books: number;
  gapSum: number;
}

/** GET /stats/reading/profile: a score from 0 to 100 of Reading DNA ("dna") or Reading Habits ("habits"). */
export interface ProfileRow {
  profile: string;
  trait: string;
  score: number;
}

/** GET /stats/library/top/{kind}: a name with its books, also per read status, and its average personal rating. */
export interface TopName {
  name: string;
  books: number;
  statuses?: Array<{ status: string; books: number }> | null;
  rating?: number | null;
}

/** GET /stats/reading/slots: reading time per weekday (1 is Monday) and hour, and how many of each weekday, from Monday, the period has. */
export interface ReadingSlots {
  rows: Array<{ weekday: number; hour: number; seconds: number }>;
  days: number[];
}

/** GET /stats/reading/activity: a month, such as "2026-12", in which books were added or finished. */
export interface ActivityMonth {
  month: string;
  added: number;
  finished: number;
  finishedPages: number;
  backlogChange: number;
}

/** GET /stats/reading/days: the days of a year with sessions, and the streaks of all time. */
export interface ReadingDays {
  rows: Array<{ day: string; sessions: number }>;
  streaks: { current: number; longest: number; readingDays: number };
}

/** GET /stats/reading/genres: reading time of a genre. */
export interface GenreTime {
  genre: string;
  seconds: number;
}

/** GET /stats/reading/week: the sessions of a week, of which Grimmory gives at most 200. */
export interface ReadingWeek {
  rows: Array<{ bookId: number; title: string | null; start: string; end: string }>;
  truncated: boolean;
}

/** GET /stats/reading/days-to-finish: books by the days from their first session to their finish date. */
export interface FinishTimes {
  rows: Array<{ band: string; books: number; titles: FinishedBook[] }>;
  median?: number | null;
  quickest?: FinishedBook | null;
  longest?: FinishedBook | null;
}

export interface FinishedBook {
  title: string | null;
  days: number;
}

/** GET /stats/reading/series: ten series, and how many match in all. */
export interface SeriesStatsPage {
  rows: SeriesStats[];
  matching: number;
}

export interface SeriesStats {
  series: string;
  state: string;
  books: number;
  read: number;
  /** The share read, from 0 to 1, of the books neither abandoned nor marked as won't read; null without any. */
  completion?: number | null;
  rating?: number | null;
  nextUnread?: string | null;
}

/** GET /stats/reading/series/summary: the totals of all series. */
export interface SeriesTotals {
  total: number;
  averageCompletion?: number | null;
  completed: number;
  inProgress: number;
  notStarted: number;
}

// ---------------------------------------------------------------------------
// Settings (only what this server reads)
// ---------------------------------------------------------------------------

/**
 * model/dto/settings/AppSettings.java. GET /settings returns secrets to
 * admins, so its response is never passed on to the model.
 */
/** Whether Grimmory writes metadata and covers into the files of one format, and up to which size. */
export interface FormatWriteSettings {
  enabled?: boolean;
  maxFileSizeInMb?: number;
}

export interface AppSettingsSubset {
  /** The default naming pattern, for libraries without one of their own. */
  uploadPattern?: string | null;
  /** The fetch settings of the libraries without their own. */
  defaultMetadataRefreshOptions?: MetadataRefreshOptions | null;
  /** The fetch settings of the libraries that have their own. */
  libraryMetadataRefreshOptions?: MetadataRefreshOptions[] | null;
  metadataPersistenceSettings?: {
    moveFilesToLibraryPattern?: boolean;
    saveToOriginalFile?: {
      epub?: FormatWriteSettings | null;
      pdf?: FormatWriteSettings | null;
      cbx?: FormatWriteSettings | null;
      audiobook?: FormatWriteSettings | null;
    } | null;
    sidecarSettings?: {
      enabled?: boolean;
      includeCoverFile?: boolean;
    } | null;
  } | null;
  metadataPublicReviewsSettings?: {
    downloadEnabled?: boolean;
    autoDownloadEnabled?: boolean;
    providers?: Array<{ provider?: string; enabled?: boolean; maxReviews?: number }> | null;
  } | null;
}

// ---------------------------------------------------------------------------
// Metadata fetch jobs
// ---------------------------------------------------------------------------

/** Up to four providers for one field, tried in order (model/dto/request/MetadataRefreshOptions.java). */
export type FieldProviders = Partial<Record<'p1' | 'p2' | 'p3' | 'p4', MetadataProvider | null>>;

/** How Grimmory fetches metadata for a library's books: providers per field, which fields, and whether to review. */
export interface MetadataRefreshOptions {
  libraryId?: number | null;
  reviewBeforeApply?: boolean | null;
  fieldOptions?: Record<string, FieldProviders | null> | null;
  [key: string]: unknown;
}

export type MetadataFetchJobStatus = 'IN_PROGRESS' | 'COMPLETED' | 'ERROR' | 'CANCELLED';

/** What a fetch job found for one book, kept for review (model/dto/FetchedProposal.java). */
export interface MetadataProposal {
  proposalId?: number;
  taskId?: string;
  bookId?: number;
  fetchedAt?: string | null;
  status?: 'FETCHED' | 'ACCEPTED' | 'REJECTED';
  metadataJson?: BookMetadata | null;
}

/** A fetch job with its proposals not yet reviewed (model/dto/MetadataFetchTask.java). */
export interface MetadataFetchJob {
  id?: string;
  status?: MetadataFetchJobStatus;
  completed?: number;
  totalBooks?: number;
  startedAt?: string | null;
  completedAt?: string | null;
  /** The ID of the user who started it. */
  initiatedBy?: number | null;
  proposals?: MetadataProposal[] | null;
}

/** A finished fetch job with proposals left, as GET /api/metadata/tasks/active lists it. */
export interface MetadataFetchSummary {
  taskId?: string;
  completed?: number;
  total?: number;
  message?: string;
  status?: string;
}
