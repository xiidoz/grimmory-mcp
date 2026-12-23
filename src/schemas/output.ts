/**
 * Grimmory MCP Server - Zod Output Schemas
 *
 * The structured content of each tool's answer, which the SDK checks every answer against. The server's own objects
 * are strict: they name every field and allow no other. Grimmory's objects, such as books and libraries, name the
 * fields that the tools and skills rely on, each optional and nullable, and allow all others, so that a Grimmory
 * release that adds, drops or empties a field does not turn an answer into an error.
 *
 * tools/list writes each schema out in full, once per tool that uses it, so they stay lean: no descriptions where a
 * field's name says it, and numbers without z.int(), which writes its bounds into every field.
 */

import { z } from 'zod';
import { CONFIRM_ARGUMENT } from '../confirmation.js';
import { LIBRARY_DISTRIBUTIONS, TOP_KINDS, TOP_MEASURES } from '../enums.js';
import { PATTERN_SOURCES } from '../naming-pattern.js';
import { SIGN_IN_METHODS } from '../services/grimmory-client.js';
import { SESSION_SOURCES } from '../services/session-store.js';
import { COVER_SOURCES } from './index.js';

// ---------------------------------------------------------------------------
// Shared shapes
// ---------------------------------------------------------------------------

/** A value from one of Grimmory's objects: Grimmory may leave it out or send null. */
const text = z.string().nullish();
const num = z.number().nullish();
const strings = z.array(z.string()).nullish();

/** Advice for the reader, beside the data. */
const notes = z.array(z.string()).optional();

const pageInfo = z.strictObject({
  number: z.number(),
  size: z.number(),
  totalElements: z.number(),
  totalPages: z.number(),
  totalBooks: z.number().optional(),
});

/** A list: its items, and how many the size limit left out. */
function list(item: z.ZodType, fields: z.ZodRawShape = {}) {
  return z.strictObject({
    content: z.array(item),
    omitted: z.number().optional(),
    omittedNote: z.string().optional(),
    note: z.string().optional(),
    ...fields,
  });
}

/** A list that Grimmory pages, with the page its items are on. */
function pagedList(item: z.ZodType) {
  return list(item, { page: pageInfo, hasNext: z.boolean() });
}

/** A sentence, such as a confirmation, with what the tool knows of what it did. */
function message(details: z.ZodRawShape) {
  return z.strictObject({ message: z.string(), ...details, notes });
}

/** A write that may answer with a preview first: the preview and its confirm token, or one of its answers. */
function withPreview(...answers: z.ZodType[]) {
  return z.union([
    z.strictObject({
      changed: z.literal(false),
      preview: z.string(),
      items: z.array(z.string()).optional(),
      note: z.string().optional(),
      [CONFIRM_ARGUMENT]: z.string(),
      expires: z.string(),
      next: z.string(),
    }),
    ...answers,
  ]);
}

/**
 * A book in a list, as summariseBook makes it from Grimmory's book: lenient, as the book is. It leaves out the fields
 * without a value, so none is null.
 */
const bookSummary = z.looseObject({
  id: z.number(),
  title: z.string(),
  authors: z.array(z.string()).optional(),
  series: z.looseObject({ name: z.string(), number: z.number().optional() }).optional(),
  readStatus: z.string().optional(),
  library: z.looseObject({ id: z.number(), name: z.string().optional() }).optional(),
});

/** What a write tells of the files Grimmory moved, books that now share a file, and books it could not read again. */
const sharedPaths = z.array(z.strictObject({ path: z.string(), bookIds: z.array(z.number()) }));
const moves = {
  movedFiles: z.array(z.strictObject({ bookId: z.number(), from: z.string(), to: z.string() })).optional(),
  sharedPaths: sharedPaths.optional(),
  notReadAgain: z.array(z.number()).optional(),
};

// ---------------------------------------------------------------------------
// Grimmory's objects
// ---------------------------------------------------------------------------

const book = z.looseObject({
  id: z.number(),
  libraryId: num,
  metadata: z.looseObject({ title: text, authors: strings, seriesName: text, seriesNumber: num }).nullish(),
  primaryFile: z.looseObject({ id: num, fileName: text, bookType: text }).nullish(),
  readStatus: text,
});

const library = z.looseObject({
  id: z.number(),
  name: text,
  paths: z.array(z.looseObject({ id: num, path: text })).nullish(),
  fileNamingPattern: text,
});

const shelf = z.looseObject({ id: z.number(), name: text, publicShelf: z.boolean().nullish(), bookCount: num });

const note = z.looseObject({ id: z.number(), bookId: num, title: text, content: text, createdAt: text, updatedAt: text });

const bookMetadata = z.looseObject({
  title: text,
  authors: strings,
  publisher: text,
  publishedDate: text,
  isbn13: text,
  seriesName: text,
  seriesNumber: num,
});

/** Metadata, or `{metadata: null, note}` when there is none. */
const metadataOrNone = z.union([z.strictObject({ metadata: z.null(), note: z.string() }), bookMetadata]);

const author = z.looseObject({ id: z.number(), name: text, description: text, asin: text });

const review = z.looseObject({ id: num, metadataProvider: text, reviewerName: text, title: text, rating: num, date: text, body: text });

const distribution = z.looseObject({
  rows: z.array(z.looseObject({ value: z.union([z.string(), z.number()]).nullish(), books: z.number() })),
  average: num,
});

// ---------------------------------------------------------------------------
// Books
// ---------------------------------------------------------------------------

export const ListBooksOutputSchema = pagedList(bookSummary);

export const ListFacetsOutputSchema = z.union([
  z.strictObject({
    facets: z.array(z.strictObject({ key: z.string(), title: text, hasValues: z.boolean() })),
    selection: z.string().optional(),
  }),
  list(z.strictObject({ value: z.string(), books: z.number(), selected: z.literal(true).optional() }), {
    facet: z.string(),
    range: z.strictObject({ min: z.number(), max: num }).optional(),
    page: z.strictObject({ number: z.number(), size: z.number(), hasNext: z.boolean() }).optional(),
    selection: z.string().optional(),
  }),
]);

export const GetBooksOutputSchema = list(bookSummary, { missing: z.array(z.number()).optional() });

export const GetSeriesOutputSchema = z.strictObject({
  series: z.string(),
  libraryId: z.number().optional(),
  bookCount: z.number(),
  total: z.number().optional(),
  totalFrom: z.number().optional(),
  missing: z.array(z.number()),
  shared: z.array(z.strictObject({ number: z.number(), bookIds: z.array(z.number()) })),
  notRead: z.number().optional(),
  books: z.array(bookSummary.omit({ series: true }).extend({ number: z.number().optional() })),
  omitted: z.number().optional(),
  omittedNote: z.string().optional(),
});

export const GetBookOutputSchema = book;

// ---------------------------------------------------------------------------
// Libraries and shelves
// ---------------------------------------------------------------------------

export const ListLibrariesOutputSchema = list(library, { foldersReachable: z.record(z.string(), z.boolean()).optional() });

export const GetLibraryOutputSchema = z.strictObject({
  library,
  booksPerFormat: z.record(z.string(), z.number()).optional(),
  notes,
});

export const FindDuplicatesOutputSchema = list(
  z.strictObject({
    match: text,
    suggestedTargetBookId: num,
    books: z.array(bookSummary.extend({ file: z.string().optional() })),
  }),
  { libraryId: z.number(), matches: z.array(z.string()) },
);

export const ListShelvesOutputSchema = z.strictObject({
  content: z.array(shelf),
  magicShelves: z.array(
    z.strictObject({
      id: num,
      name: text,
      isPublic: z.boolean(),
      bookCount: z.number().optional(),
      rules: z.union([z.looseObject({}), z.string()]),
    }),
  ),
  notes,
});

export const GetShelfBooksOutputSchema = pagedList(bookSummary);

// ---------------------------------------------------------------------------
// Statistics and the notebook
// ---------------------------------------------------------------------------

/** Rated books per page count band or decade. */
const ratedGroups = z.array(z.strictObject({ value: z.union([z.string(), z.number()]), books: z.number(), averageRating: z.number() }));

export const GetStatsOutputSchema = z.strictObject({
  selection: z.string(),
  status: distribution.optional(),
  rating: distribution.optional(),
  stopped: distribution.optional(),
  length: ratedGroups.optional(),
  decade: ratedGroups.optional(),
  outside: z
    .strictObject({ books: z.number(), higher: z.number(), same: z.number(), lower: z.number(), averageDifference: z.number().optional() })
    .optional(),
  profile: z.record(z.string(), z.record(z.string(), z.number())).optional(),
});

const bookCounts = { added: z.number(), finished: z.number(), pagesFinished: z.number(), backlogChange: z.number() };
const finishedBook = z.strictObject({ title: z.string(), days: z.number() });

export const GetReadingActivityOutputSchema = z.strictObject({
  period: z.string(),
  timeZone: z.string(),
  selection: z.string(),
  readingTime: z.strictObject({
    minutes: z.number(),
    weekdays: z.array(z.strictObject({ weekday: z.string(), minutes: z.number(), days: z.number() })),
    hours: z.array(z.strictObject({ hour: z.number(), minutes: z.number() })),
  }),
  books: z.strictObject({ ...bookCounts, breakdown: z.array(z.strictObject({ period: z.string(), ...bookCounts })).optional() }).optional(),
  readingDays: z.number().optional(),
  sessionsPerDay: z.record(z.string(), z.number()).optional(),
  streaks: z.strictObject({ current: z.number(), longest: z.number() }).optional(),
  genres: z.array(z.strictObject({ genre: z.string(), minutes: z.number() })).optional(),
  daysToFinish: z
    .strictObject({
      books: z.number(),
      median: z.number().optional(),
      quickest: finishedBook.optional(),
      longest: finishedBook.optional(),
      bands: z.array(z.strictObject({ band: z.string(), books: z.number(), titles: z.array(finishedBook) })),
    })
    .optional(),
  sessions: z.array(z.strictObject({ bookId: z.number(), title: z.string(), start: z.string(), end: z.string() })).optional(),
  omitted: z.number().optional(),
  omittedNote: z.string().optional(),
  notes,
});

export const ListSeriesOutputSchema = list(
  z.strictObject({
    series: z.string(),
    state: z.string(),
    books: z.number(),
    read: z.number(),
    percentRead: z.number().optional(),
    averageRating: z.number().optional(),
    nextToRead: z.string().optional(),
  }),
  {
    page: pageInfo,
    hasNext: z.boolean(),
    selection: z.string(),
    totals: z
      .strictObject({
        series: z.number(),
        completed: z.number(),
        inProgress: z.number(),
        notStarted: z.number(),
        averagePercentRead: z.number().optional(),
      })
      .optional(),
  },
);

export const GetLibraryStatsOutputSchema = z.strictObject({
  selection: z.string(),
  distributions: z.record(z.enum(LIBRARY_DISTRIBUTIONS), distribution),
  rankedBy: z.enum(TOP_MEASURES).optional(),
  top: z
    .partialRecord(
      z.enum(TOP_KINDS),
      z.array(z.strictObject({ name: z.string(), books: z.number(), read: z.number(), averageRating: z.number().optional() })),
    )
    .optional(),
});

export const GetSimilarBooksOutputSchema = list(bookSummary);

export const GetNotebookOutputSchema = pagedList(
  z.looseObject({
    id: z.number(),
    type: text,
    bookId: num,
    bookTitle: text,
    text,
    note: text,
    chapterTitle: text,
    createdAt: text,
    updatedAt: text,
  }),
);

// ---------------------------------------------------------------------------
// Notes and reading
// ---------------------------------------------------------------------------

export const ListNotesOutputSchema = list(note);

export const CreateNoteOutputSchema = note;

export const DeleteNoteOutputSchema = message({ noteId: z.number() });

export const UpdateReadStatusOutputSchema = z.looseObject({ bookId: z.number(), readStatus: text, dateFinished: text });

export const UpdateRatingOutputSchema = z.looseObject({ bookId: z.number(), personalRating: num });

export const UpdateProgressOutputSchema = message({ bookId: z.number(), progress: z.number() });

// ---------------------------------------------------------------------------
// Authors
// ---------------------------------------------------------------------------

/** What became of an author's photo, as its thumbnail before and after shows it. */
export const AUTHOR_PHOTO_OUTCOMES = ['unknown', 'none', 'added', 'unchanged', 'replaced'] as const;

export const ListAuthorsOutputSchema = pagedList(
  z.looseObject({ id: z.number(), name: text, asin: text, bookCount: num, hasPhoto: z.boolean().nullish() }),
);

export const GetAuthorOutputSchema = author;

export const FindAuthorByNameOutputSchema = author;

export const GetBookAuthorsOutputSchema = list(z.string());

export const UpdateAuthorOutputSchema = author;

export const SearchAuthorMetadataOutputSchema = list(z.looseObject({ asin: text, name: text, description: text, imageUrl: text }));

export const MatchAuthorOutputSchema = author;

export const QuickMatchAuthorOutputSchema = author;

export const UnmatchAuthorsOutputSchema = withPreview(message({ authorIds: z.array(z.number()) }));

export const SearchAuthorPhotosOutputSchema = list(z.looseObject({ url: text, width: num, height: num }));

export const SetAuthorPhotoUrlOutputSchema = message({ authorId: z.number(), photo: z.enum(AUTHOR_PHOTO_OUTCOMES) });

export const DeleteAuthorsOutputSchema = withPreview(message({ authorIds: z.array(z.number()) }));

export const AutoMatchAuthorsOutputSchema = withPreview(
  z.strictObject({
    matched: z.array(z.strictObject({ id: z.number(), name: text, asin: text })),
    notMatched: z.array(z.number()),
    complete: z.boolean(),
    unreadableEvents: z.number().optional(),
    note: z.string(),
  }),
);

// ---------------------------------------------------------------------------
// Reviews and covers
// ---------------------------------------------------------------------------

export const ListReviewsOutputSchema = list(review);

export const RefreshReviewsOutputSchema = list(review);

export const DeleteReviewOutputSchema = message({ reviewId: z.number() });

export const DeleteAllBookReviewsOutputSchema = message({ bookId: z.number() });

export const SetCoverOutputSchema = message({
  bookId: z.number(),
  cover: z.enum(['book', 'audiobook']),
  source: z.enum(COVER_SOURCES),
});

export const RegenerateCoversOutputSchema = withPreview(
  message({ bookIds: z.array(z.number()), missing: z.array(z.number()).optional() }),
);

// ---------------------------------------------------------------------------
// Sign-in
// ---------------------------------------------------------------------------

export const GetSignInStatusOutputSchema = z.strictObject({
  url: z.string().optional(),
  problem: z.string().optional(),
  method: z.enum(SIGN_IN_METHODS).optional(),
  session: z.strictObject({ file: z.string(), source: z.enum(SESSION_SOURCES) }).optional(),
  username: z.string().optional(),
  signedInAs: z.string().optional(),
  accessTokenExpires: z.string().optional(),
  sessionExpires: z.string().optional(),
  last: z
    .strictObject({ what: z.enum(['sign-in', 'refresh']), at: z.string(), ok: z.boolean(), error: z.string().optional() })
    .optional(),
  retryAfter: z.string().optional(),
  proxyHeaders: z.array(z.string()),
  account: z.strictObject({ permissions: z.array(z.string()), libraries: z.array(z.string()) }).optional(),
  grant: z
    .strictObject({
      client: z.string(),
      access: z.enum(['read', 'read-write']),
      signedInWith: z.enum(['password', 'oidc']),
      since: z.string(),
      expires: z.string(),
    })
    .optional(),
  notes,
});

// ---------------------------------------------------------------------------
// Metadata
// ---------------------------------------------------------------------------

export const ListMetadataProvidersOutputSchema = list(z.strictObject({ name: text, enabled: z.boolean() }));

export const LookupIsbnOutputSchema = metadataOrNone;

export const BatchIsbnLookupOutputSchema = list(
  z.strictObject({ isbn: z.string(), found: z.boolean(), metadata: bookMetadata.optional(), error: z.string().optional() }),
);

export const UpdateBookMetadataOutputSchema = withPreview(
  z.strictObject({ metadata: bookMetadata.nullable(), note: z.string().optional(), kept: z.array(z.string()).optional(), ...moves, notes }),
);

export const GetFileMetadataOutputSchema = metadataOrNone;

export const GetComicInfoOutputSchema = metadataOrNone;

export const BulkEditMetadataOutputSchema = withPreview(message({ bookIds: z.array(z.number()), ...moves }));

export const ToggleAllLocksOutputSchema = withPreview(message({ bookIds: z.array(z.number()), locked: z.boolean() }));

export const ToggleFieldLocksOutputSchema = withPreview(
  message({ bookIds: z.array(z.number()), fields: z.array(z.string()), locked: z.boolean() }),
);

export const RecalculateMatchScoresOutputSchema = withPreview(message({}));

export const GetLockFieldsOutputSchema = list(z.string());

export const ConsolidateMetadataOutputSchema = withPreview(
  message({ metadataType: z.string(), valuesToMerge: z.array(z.string()), targetValues: z.array(z.string()), ...moves }),
);

export const DeleteMetadataValuesOutputSchema = withPreview(
  message({ metadataType: z.string(), valuesToDelete: z.array(z.string()) }),
);

export const ProspectiveMetadataOutputSchema = list(bookMetadata);

// ---------------------------------------------------------------------------
// Sidecar files
// ---------------------------------------------------------------------------

export const GetSidecarOutputSchema = z.union([
  message({ bookId: z.number(), sidecar: z.null() }),
  z.looseObject({ version: text, metadata: z.looseObject({ title: text, authors: strings }).nullish() }),
]);

export const GetSidecarStatusOutputSchema = z.looseObject({ status: text });

export const ExportSidecarOutputSchema = message({ bookId: z.number(), status: z.string().optional() });

export const ImportSidecarOutputSchema = withPreview(message({ bookId: z.number(), ...moves }));

export const BulkExportSidecarOutputSchema = withPreview(message({ libraryId: z.number(), exported: z.number().optional() }));

export const BulkImportSidecarOutputSchema = withPreview(message({ libraryId: z.number(), imported: z.number().optional() }));

// ---------------------------------------------------------------------------
// Metadata fetch jobs
// ---------------------------------------------------------------------------

export const StartMetadataFetchOutputSchema = z.strictObject({
  jobId: z.string(),
  libraryId: z.number(),
  books: z.number().optional(),
  providers: z.array(z.string()),
  notEnabled: z.array(z.string()).optional(),
  status: z.string().optional(),
  notes,
});

export const GetMetadataFetchOutputSchema = z.union([
  z.strictObject({
    jobs: z.array(
      z.strictObject({ jobId: z.string(), status: text, totalBooks: num, startedAt: text, completedAt: text, proposalsLeft: z.number() }),
    ),
    notes,
  }),
  z.strictObject({
    jobId: z.string(),
    status: text,
    completed: num,
    totalBooks: num,
    startedAt: text,
    completedAt: text,
    proposalsLeft: z.number(),
    page: z.number(),
    pages: z.number(),
    proposals: z.array(
      z.strictObject({
        proposalId: z.number(),
        bookId: z.number(),
        title: z.string().optional(),
        missing: z.literal(true).optional(),
        changes: z.array(
          z.strictObject({ field: z.string(), now: z.unknown().optional(), fetched: z.unknown(), locked: z.literal(true).optional() }),
        ),
      }),
    ),
    notes,
  }),
]);

const fieldList = z.array(z.string()).optional();

export const ReviewMetadataFetchOutputSchema = withPreview(
  z.strictObject({
    jobId: z.string(),
    accepted: z.array(
      z.strictObject({
        proposalId: z.number(),
        bookId: z.number(),
        title: z.string(),
        applied: z.array(z.string()),
        locked: fieldList,
        kept: fieldList,
        same: fieldList,
        coverNote: z.string().optional(),
      }),
    ),
    rejected: z.array(z.number()),
    ...moves,
    notes,
  }),
);

export const CancelMetadataFetchOutputSchema = message({ jobId: z.string(), completed: z.number(), totalBooks: z.number() });

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

const patternSource = z.enum(PATTERN_SOURCES);
const fileMove = z.strictObject({ from: z.string(), to: z.string() });
const titled = { bookId: z.number(), title: z.string() };
const leftOut = {
  leftOut: z.array(z.strictObject({ ...titled, reason: z.string() })).optional(),
  leftOutCount: z.number().optional(),
};

export const PreviewFileMovesOutputSchema = list(
  z.strictObject({
    ...titled,
    libraryId: z.number().optional(),
    pattern: z.string(),
    patternSource,
    ok: z.boolean(),
    moves: z.boolean().optional(),
    files: z.array(fileMove).optional(),
    reason: z.string().optional(),
  }),
  { autoMove: z.boolean().nullable(), sharedPaths, missing: z.array(z.number()) },
);

export const MoveFilesOutputSchema = withPreview(
  message({ changed: z.literal(false), ...leftOut }),
  z.strictObject({
    changed: z.boolean(),
    moved: z.array(z.strictObject({ ...titled, from: z.string().optional(), to: z.string().optional(), files: z.array(fileMove) })),
    movedCount: z.number(),
    notMoved: z.array(z.strictObject(titled)),
    notMovedCount: z.number(),
    unread: z.array(z.number()),
    notSent: z.array(z.number()),
    sharedPaths,
    stopped: z.string().optional(),
    ...leftOut,
    remaining: z.number().optional(),
    notes,
  }),
);

const pathMeetings = z.array(
  z.strictObject({
    libraryId: z.number(),
    path: z.string(),
    exact: z.boolean(),
    files: z.array(fileMove.extend(titled)),
    sharedValues: z.record(z.string(), z.string()),
  }),
);

export const FindPathCollisionsOutputSchema = z.strictObject({
  shared: pathMeetings,
  collisions: pathMeetings,
  unpredicted: z.array(z.strictObject({ bookId: z.number(), reason: z.string() })),
  autoMove: z.boolean().optional(),
  libraries: z.array(z.strictObject({ libraryId: z.number(), name: z.string().optional(), pattern: z.string(), patternSource })),
  books: z.number(),
  notes,
});
