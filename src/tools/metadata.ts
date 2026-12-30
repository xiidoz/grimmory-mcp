// ============================================================================
// Grimmory MCP Server — Metadata Tools
// ============================================================================

import type { GrimmoryClient } from '../services/grimmory-client.js';
import { apiPath } from '../services/grimmory-client.js';
import { bookTitle, joinExtras, type Extras, type ResponseFormatter } from '../services/response-formatter.js';
import { CONFIRM_ABOVE, MAX_IDS_READ } from '../constants.js';
import { LOCK_FIELD_ALIASES, LOCK_FIELDS, SPLIT_METADATA_TYPES } from '../enums.js';
import {
  BatchIsbnLookupInputSchema,
  BULK_EDIT_FIELDS,
  BulkEditMetadataInputSchema,
  ConsolidateMetadataInputSchema,
  DeleteMetadataValuesInputSchema,
  GetComicInfoInputSchema,
  GetFileMetadataInputSchema,
  GetMetadataLockFieldsInputSchema,
  ListMetadataProvidersInputSchema,
  LookupIsbnInputSchema,
  ProspectiveMetadataInputSchema,
  RecalcMatchScoresInputSchema,
  ToggleAllLocksInputSchema,
  ToggleFieldLocksInputSchema,
  UpdateBookMetadataInputSchema,
} from '../schemas/index.js';
import {
  BatchIsbnLookupOutputSchema,
  BulkEditMetadataOutputSchema,
  ConsolidateMetadataOutputSchema,
  DeleteMetadataValuesOutputSchema,
  GetComicInfoOutputSchema,
  GetFileMetadataOutputSchema,
  GetLockFieldsOutputSchema,
  ListMetadataProvidersOutputSchema,
  LookupIsbnOutputSchema,
  ProspectiveMetadataOutputSchema,
  RecalculateMatchScoresOutputSchema,
  ToggleAllLocksOutputSchema,
  ToggleFieldLocksOutputSchema,
  UpdateBookMetadataOutputSchema,
} from '../schemas/output.js';
import { andList, mapWithLimit } from '../utils.js';
import type {
  AppSettingsSubset,
  Book,
  BookMetadata,
  BulkMetadataUpdateRequest,
  DeleteMetadataRequest,
  MergeMetadataRequest,
  MergeMetadataType,
  MetadataProviderStatus,
} from '../types.js';
import {
  asArray,
  AUTO_MOVE_NOTE,
  checkFileSettings,
  CONFIRM_NOTE,
  confirmAboveNote,
  confirmation,
  confirmWhenNote,
  count,
  countBooks,
  cutShortNote,
  failure,
  fileMoves,
  isLarge,
  listBooks,
  movesExtras,
  once,
  PREVIEW_MOVES_NOTE,
  Progress,
  READ_ONLY,
  READ_ONLY_EXTERNAL,
  readBooks,
  RETRY_NOTE,
  type ToolServer,
  unlistedMovesExtras,
  writeHints,
} from './common.js';
import {
  checkManagedChange,
  checkMetadataChanges,
  type ManagedChange,
  type MoveSettings,
  PATH_CHECK_NOTE,
  type PathCheck,
  PATH_RISK,
  pathRefusal,
  pathRiskNote,
} from './path-check.js';
import { coverWriteNote } from './covers.js';

export const FILE_NOTE =
  "Depending on Grimmory's settings, the change is also written into the book file and its sidecar file. " +
  `${AUTO_MOVE_NOTE} The answer lists every file that moved. Refused for .cbr and .cb7 comics while "Write ` +
  'Metadata to CBX" is on: Grimmory would convert the file and could replace another file.';
const MANAGE_FILE_NOTE =
  "Depending on Grimmory's settings, the change is also written into the book files, but not into sidecar files: " +
  'export those again with grimmory_bulk_export_sidecar, or a later sidecar import brings the old values back. ' +
  `${AUTO_MOVE_NOTE} While "Write Metadata to CBX" is on, refused when a book with these values is a .cbr or .cb7 ` +
  'comic: Grimmory would rebuild its file as a .cbz file, and the change would stop partway. Comics in ' +
  'libraries this account cannot see are not checked.';
const MANAGED_CHECK_NOTE = `It checks the books this account can see, and its preview says when ${PATH_RISK}.`;
/** The facet of Grimmory's book list for each kind of value. */
const FACET_KEY: Record<MergeMetadataType, string> = {
  authors: 'author',
  categories: 'genre',
  moods: 'mood',
  tags: 'tag',
  series: 'series',
  publishers: 'publisher',
  languages: 'language',
};

/** What a book has only one of, for the kinds of value that cannot be split. */
const SINGLE_VALUE_NAME: Partial<Record<MergeMetadataType, string>> = {
  series: 'series',
  publishers: 'publisher',
  languages: 'language',
};

/** At most this many books of a merge are read before and after it, to list the files it moved. */
const MAX_LISTED_BOOKS = MAX_IDS_READ;

/** '"a"', '"a" and "b"', '"a", "b" and "c"'. */
function andQuoted(values: readonly string[]): string {
  const quoted = values.map((value) => `"${value}"`);
  return quoted.length < 2 ? quoted.join('') : `${quoted.slice(0, -1).join(', ')} and ${quoted[quoted.length - 1]}`;
}

const LOCK_NOTE =
  'Grimmory lets edits change locked fields (its locks only stop its own automatic updates), but this tool refuses ' +
  'locked fields; unlock them first with grimmory_toggle_field_locks if the change is wanted.';

/** Grimmory's "replace missing" fills a field that has no value: none, text without letters, or an empty list. */
export function isEmptyValue(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === 'string') return value.trim() === '';
  return Array.isArray(value) && value.length === 0;
}

/** Input names whose lock has another name. */
const LOCK_NAME: Record<string, string> = { genres: 'categories' };

/** The given fields that are locked in this metadata. */
export function lockedFields(metadata: BookMetadata | undefined, fields: readonly string[]): string[] {
  if (!metadata) return [];
  return fields.filter((field) => metadata[`${LOCK_NAME[field] ?? field}Locked`] === true);
}

/**
 * Why an ISBN lookup asked nobody: every provider that Grimmory would ask is turned off, which its answer does not
 * tell from a book that no provider knows. Grimmory asks those that its default fetch settings name for the title,
 * else Google (BookMetadataService.lookupByIsbn). Undefined when one of them is on, or that cannot be read.
 */
async function isbnProvidersOff(client: GrimmoryClient, signal: AbortSignal): Promise<string | undefined> {
  const [settings, status] = await Promise.all([
    client.get<AppSettingsSubset>('settings', undefined, { signal }),
    client.get<MetadataProviderStatus[]>('metadata/providers', undefined, { signal }),
  ]);
  if (!settings.success || !status.success) return undefined;
  const { p1, p2, p3, p4 } = settings.data?.defaultMetadataRefreshOptions?.fieldOptions?.title ?? {};
  const named = [...new Set([p1, p2, p3, p4].filter((provider) => provider != null))];
  const asked: string[] = named.length > 0 ? named : ['Google'];
  if (asArray(status.data).some((provider) => provider.enabled && provider.name && asked.includes(provider.name))) return undefined;
  return (
    `the ${asked.length > 1 ? 'providers' : 'only provider'} that Grimmory asks for an ISBN (${andList(asked)}) ` +
    `${asked.length > 1 ? 'are' : 'is'} turned off. An admin can turn one on in Grimmory's metadata provider settings, ` +
    'or name another for the title in the default fetch settings.'
  );
}

/**
 * Register all metadata-related tools on the MCP server.
 */
export function registerMetadataTools(server: ToolServer, client: GrimmoryClient, formatter: ResponseFormatter): void {
  /**
   * All books this account can see that have one of the values, read in full. Undefined when they cannot be listed
   * or read.
   */
  const booksWithValues = async (type: MergeMetadataType, values: readonly string[], signal: AbortSignal, progress: Progress) => {
    const ids = new Set<number>();
    for (const value of values) {
      const listed = await listBooks(client, [`${FACET_KEY[type]}:${value}`], signal, () =>
        progress.step(`Listed the books with "${value}"`),
      );
      if (!listed) return undefined;
      for (const book of listed) if (book.id !== undefined) ids.add(book.id);
    }
    const { books, failed } = await readBooks(client, [...ids], signal, progress);
    return failed ? undefined : books;
  };
  /**
   * The books a merge or deletion changes that this account can see, read the first time the comic check or the path
   * check needs them.
   */
  const changedBooks = (type: MergeMetadataType, change: ManagedChange, signal: AbortSignal, progress: Progress) =>
    once(() => booksWithValues(type, 'delete' in change ? change.delete : change.merge, signal, progress));
  /** The check of a merge or deletion, for the books with the values; refused or with a note for the preview. */
  const checkManaged = async (
    type: MergeMetadataType,
    change: ManagedChange,
    files: MoveSettings,
    changed: () => Promise<Book[] | undefined>,
    signal: AbortSignal,
    progress: Progress,
  ) => {
    if (files.autoMove === false) return { books: undefined, paths: { kind: 'clear' } as PathCheck };
    const books = await changed();
    const paths: PathCheck = books
      ? await checkManagedChange(client, signal, files, type, change, books, progress)
      : { kind: 'unchecked', reason: 'the books with these values could not be listed and read' };
    return { books, paths };
  };
  const SEEN_NOTE =
    'The check of the new paths covers the books this account can see; Grimmory also changes the books with these ' +
    'values in libraries this account cannot see.';
  /** The books as a preview lists them. */
  const bookItems = (books: readonly Book[]) => books.map((book) => `${book.id}: ${bookTitle(book)}`);
  /** For a preview: each value with the number of books this account can see that have it. */
  const valueItems = async (type: MergeMetadataType, values: readonly string[], signal: AbortSignal) => {
    const counts = await mapWithLimit(values, 5, (value) => countBooks(client, signal, `${FACET_KEY[type]}:${value}`));
    return values.map((value, index) => {
      const n = counts[index];
      return `"${value}": ${n === undefined ? 'the number of books could not be read' : count(n, 'book')}`;
    });
  };
  const VALUE_ITEMS_NOTE = 'The numbers count the books this account can see.';
  const UNSEEN_COMICS_NOTE =
    'Comics in libraries this account cannot see were not checked: Grimmory would rebuild a .cbr or .cb7 ' +
    'comic among them as a .cbz file of the same name, replacing any file already there, and the change would ' +
    'stop partway.';
  /**
   * The note of a merge's or deletion's preview. An admin sees every library, so the comic check covered every book
   * the change writes into.
   */
  const previewNote = (files: MoveSettings & { writesComics: boolean }, paths: PathCheck) =>
    [
      VALUE_ITEMS_NOTE,
      files.autoMove ? `${PREVIEW_MOVES_NOTE} ${SEEN_NOTE}` : undefined,
      files.writesComics && client.account?.permissions.includes('admin') !== true ? UNSEEN_COMICS_NOTE : undefined,
      pathRiskNote(paths),
    ]
      .filter(Boolean)
      .join('\n\n');
  const missingBooks = (missing: readonly number[]) =>
    formatter.formatError(
      `These book IDs do not exist or are not visible to this account: ${missing.join(', ')}. Nothing was changed.`,
    );

  // -- grimmory_list_metadata_providers --------------------------------------

  server.registerTool(
    'grimmory_list_metadata_providers',
    {
      description:
        "List Grimmory's metadata providers, such as Amazon, Google or Open Library, and whether each is on. " +
        'A provider that is off finds nothing; grimmory_prospective_metadata takes providers by name.',
      inputSchema: ListMetadataProvidersInputSchema,
      outputSchema: ListMetadataProvidersOutputSchema,
      annotations: READ_ONLY,
    },
    async (args, ctx) => {
      const result = await client.get<MetadataProviderStatus[]>('metadata/providers', undefined, { signal: ctx.mcpReq.signal });
      if (!result.success) return failure(formatter, result);
      return formatter.formatMetadataProviders(asArray(result.data), args.response_format);
    },
  );

  // -- grimmory_lookup_isbn --------------------------------------------------

  server.registerTool(
    'grimmory_lookup_isbn',
    {
      description:
        'Look up one ISBN at the metadata providers, for a book that need not be in the library. Grimmory asks the ' +
        'providers of its default fetch settings one after another and gives the first result; nothing is stored. Use ' +
        'grimmory_batch_isbn_lookup for several ISBNs, and grimmory_prospective_metadata to see what each provider knows ' +
        'about a book in the library. When none finds the ISBN, the answer is an error, which says so if all of them are ' +
        'turned off.',
      inputSchema: LookupIsbnInputSchema,
      outputSchema: LookupIsbnOutputSchema,
      annotations: READ_ONLY_EXTERNAL,
      permission: 'canManageLibrary',
    },
    async (args, ctx) => {
      const result = await client.post<BookMetadata>(
        'books/metadata/isbn-lookup',
        { isbn: args.isbn },
        { signal: ctx.mcpReq.signal, timeoutMs: client.config.longTimeoutMs },
      );
      if (!result.success) {
        if (result.status !== 404) return failure(formatter, result);
        const off = await isbnProvidersOff(client, ctx.mcpReq.signal);
        return formatter.formatError(
          off
            ? `No provider was asked for ISBN ${args.isbn}, so this says nothing about the book: ${off}`
            : `No provider found metadata for ISBN ${args.isbn}.`,
        );
      }
      return formatter.formatMetadata(result.data, args.response_format, `ISBN ${args.isbn}`, 'No metadata found.');
    },
  );

  // -- grimmory_batch_isbn_lookup ----------------------------------------------

  server.registerTool(
    'grimmory_batch_isbn_lookup',
    {
      description:
        'Look up several ISBNs, one after another (Grimmory takes one per request), at most 10 per call.',
      inputSchema: BatchIsbnLookupInputSchema,
      outputSchema: BatchIsbnLookupOutputSchema,
      annotations: READ_ONLY_EXTERNAL,
      permission: 'canManageLibrary',
    },
    async (args, ctx) => {
      const results: Array<{ isbn: string; found: boolean; metadata?: BookMetadata; error?: string }> = [];
      const progress = new Progress(ctx, args.isbns.length);
      for (const isbn of args.isbns) {
        if (ctx.mcpReq.signal.aborted) break;
        const result = await client.post<BookMetadata>(
          'books/metadata/isbn-lookup',
          { isbn },
          { signal: ctx.mcpReq.signal, timeoutMs: client.config.longTimeoutMs },
        );
        if (result.success && result.data) results.push({ isbn, found: true, metadata: result.data });
        else if (!result.success && result.status === 404) results.push({ isbn, found: false });
        else if (!result.success) {
          results.push({ isbn, found: false, error: result.error });
          if (result.kind === 'auth' || result.status === 403) break;
        } else results.push({ isbn, found: false });
        progress.step(`Looked up ${isbn}`);
      }
      const skipped = args.isbns.slice(results.length);
      const notes = skipped.length > 0 ? [`Not looked up: ${skipped.join(', ')}.`] : [];
      if (results.some((r) => !r.found && !r.error)) {
        const off = await isbnProvidersOff(client, ctx.mcpReq.signal);
        if (off) notes.push(`No provider was asked, so this says nothing about the books: ${off}`);
      }
      return formatter.list(results, args.response_format, {
        title: 'ISBN lookups',
        markdown: (r) =>
          r.metadata
            ? `- **${r.isbn}**: ${r.metadata.title ?? 'untitled'}${r.metadata.authors?.length ? ` by ${r.metadata.authors.join(', ')}` : ''}`
            : `- **${r.isbn}**: ${r.error ? `failed (${r.error})` : 'not found'}`,
        ...(notes.length > 0 ? { note: notes.join(' ') } : {}),
      });
    },
  );

  // -- grimmory_update_book_metadata -----------------------------------------

  server.registerTool(
    'grimmory_update_book_metadata',
    {
      description:
        'Change metadata fields of one book, or apply a result of grimmory_prospective_metadata. Only the fields ' +
        'given change; list fields to empty in clear, or set only the empty ones with onlyEmpty. coverUrl replaces ' +
        'the cover with an image Grimmory downloads, and refuses a locked cover. ' +
        `${LOCK_NOTE} ${FILE_NOTE} A new cover is also written into the book's EPUB, PDF or audio file, when ` +
        `Grimmory writes into that format. ${PATH_CHECK_NOTE} ${confirmWhenNote(`When ${PATH_RISK}`)} ${RETRY_NOTE}`,
      inputSchema: UpdateBookMetadataInputSchema,
      outputSchema: UpdateBookMetadataOutputSchema,
      annotations: writeHints({ destructive: true, idempotent: true }),
      permission: 'canEditMetadata',
    },
    async (args, ctx) => {
      if (Object.keys(args.metadata).length === 0 && args.clear.length === 0 && args.coverUrl === undefined) {
        return formatter.formatError('Give at least one field in metadata, one entry in clear, or coverUrl.');
      }

      const current = await client.get<Book>(apiPath`books/${args.bookId}`, args.onlyEmpty ? { withDescription: true } : undefined, {
        signal: ctx.mcpReq.signal,
      });
      if (!current.success) return failure(formatter, current, { notFound: `No book with ID ${args.bookId}` });
      const metadata = current.data?.metadata;
      // With onlyEmpty, Grimmory leaves the fields that have a value as they are.
      const kept = args.onlyEmpty ? Object.keys(args.metadata).filter((field) => !isEmptyValue(metadata?.[field])) : [];
      const change = Object.fromEntries(
        Object.entries(args.metadata).filter(([field]) => !kept.includes(field)),
      ) as typeof args.metadata;
      const fields = [...new Set([...Object.keys(change), ...args.clear])];
      if (fields.length === 0 && args.coverUrl === undefined) {
        return formatter.formatError(
          `Each field given already has a value in book ${args.bookId}: ${kept.join(', ')}. With onlyEmpty, those stay ` +
            'as they are, so nothing was changed.',
        );
      }
      const locked = lockedFields(metadata, fields);
      if (locked.length > 0) {
        return formatter.formatError(
          `These fields of book ${args.bookId} are locked: ${locked.join(', ')}. Nothing was changed. Unlock them with ` +
            'grimmory_toggle_field_locks first, or leave them out.',
        );
      }
      // Grimmory puts the cover of a book whose main file is an audiobook into its audiobook cover.
      const audiobookCover = current.data?.primaryFile?.bookType === 'AUDIOBOOK';
      const slot = audiobookCover ? 'audiobook cover' : 'cover';
      const coverLock = audiobookCover ? 'audiobookCoverLocked' : 'coverLocked';
      if (args.coverUrl !== undefined && metadata?.[coverLock] === true) {
        return formatter.formatError(
          `The ${slot} of book ${args.bookId} is locked (${coverLock}), and Grimmory would replace it anyway. Nothing ` +
            'was changed. Unlock it with grimmory_toggle_field_locks first, or leave coverUrl out.',
        );
      }

      const before = { ...current.data, id: args.bookId };
      const files = await checkFileSettings(client, ctx.mcpReq.signal, [before]);
      if (!files.ok) return formatter.formatError(files.refusal);
      // The check counts the pages of the library it lists and the books it reads.
      const paths = await checkMetadataChanges(
        client,
        ctx.mcpReq.signal,
        files,
        [{ book: before, change, clear: args.clear, mergeAuthors: args.mergeCategories }],
        new Progress(ctx, 0),
      );
      const refusal = pathRefusal(formatter, paths);
      if (refusal) return refusal;
      const risk = pathRiskNote(paths);
      if (risk) {
        const confirm = confirmation(formatter, 'grimmory_update_book_metadata', args);
        if (confirm.refusal) return confirm.refusal;
        if (!confirm.confirmed) {
          const changed = args.coverUrl === undefined ? fields : [...fields, slot];
          return confirm.preview({ change: `This would change ${andList(changed)} of book ${args.bookId}.`, note: risk });
        }
      }

      const body = {
        metadata: args.coverUrl === undefined ? change : { ...change, thumbnailUrl: args.coverUrl },
        // Always an object: Grimmory fails on an explicit null.
        clearFlags: Object.fromEntries(args.clear.map((flag) => [flag, true])),
      };
      const result = await client.put<BookMetadata>(apiPath`books/${args.bookId}/metadata`, body, {
        // The default REPLACE_ALL would empty every field that is left out.
        params: { replaceMode: args.onlyEmpty ? 'REPLACE_MISSING' : 'REPLACE_WHEN_PROVIDED', mergeCategories: args.mergeCategories },
        signal: ctx.mcpReq.signal,
        timeoutMs: client.config.longTimeoutMs,
      });
      if (!result.success) return failure(formatter, result, { notFound: `No book with ID ${args.bookId}` });

      let moves: Extras = {};
      if (files.autoMove !== false) {
        const after = await readBooks(client, [args.bookId], ctx.mcpReq.signal);
        const unread = after.books.length === 0 ? [args.bookId] : [];
        moves = movesExtras(files.autoMove, fileMoves([before], after.books), after.books, unread);
      }
      // Grimmory goes on without the cover when it cannot download the image: only a new date shows that it took it.
      const dateField = audiobookCover ? 'audiobookCoverUpdatedOn' : 'coverUpdatedOn';
      const coverDate = result.data?.[dateField];
      const coverSet = coverDate !== undefined && coverDate !== null && coverDate !== metadata?.[dateField];
      const coverFailed = `Grimmory could not download an image from coverUrl, so the ${slot} of book ${args.bookId} stayed as it was.`;
      if (args.coverUrl !== undefined && !coverSet && fields.length === 0) {
        return formatter.formatError([coverFailed, ...(moves.markdown ?? [])].join('\n\n'));
      }
      const notes = [
        kept.length > 0 ? `Left as they were, since they have values: ${kept.join(', ')}.` : undefined,
        args.coverUrl === undefined
          ? undefined
          : coverSet
            ? `Set the ${slot} from coverUrl. ${coverWriteNote(current.data?.primaryFile, files.fileWrites)}`
            : coverFailed,
      ].filter((note): note is string => note !== undefined);
      return formatter.formatMetadata(
        result.data,
        args.response_format,
        `Metadata of book ${args.bookId}`,
        'Saved.',
        joinExtras({ ...(kept.length > 0 ? { fields: { kept } } : {}), notes }, moves),
      );
    },
  );

  // -- grimmory_get_file_metadata --------------------------------------------

  server.registerTool(
    'grimmory_get_file_metadata',
    {
      description:
        "Read the metadata embedded in a book's primary file, such as the EPUB's own title and authors. Use it to compare " +
        "the file with Grimmory's record, which grimmory_get_book reads, or to find values that record lacks. For the " +
        'ComicInfo of a comic, use grimmory_get_comic_info. When Grimmory cannot read any metadata, the answer says so; a ' +
        'book without a file gives an error.',
      inputSchema: GetFileMetadataInputSchema,
      outputSchema: GetFileMetadataOutputSchema,
      annotations: READ_ONLY,
    },
    async (args, ctx) => {
      const result = await client.get<BookMetadata>(apiPath`books/${args.bookId}/file-metadata`, undefined, {
        signal: ctx.mcpReq.signal,
      });
      if (!result.success) return failure(formatter, result, { notFound: `No book with ID ${args.bookId}` });
      return formatter.formatMetadata(
        result.data,
        args.response_format,
        `Metadata in the file of book ${args.bookId}`,
        'Grimmory could not read metadata from this file.',
      );
    },
  );

  // -- grimmory_get_comic_info -----------------------------------------------

  server.registerTool(
    'grimmory_get_comic_info',
    {
      description:
        "Read the ComicInfo metadata inside a comic book archive (CBZ, CBR, CB7), as the book's primary file has it. " +
        "Grimmory's own record, which grimmory_get_book reads, can differ. For an EPUB, PDF or audiobook, use " +
        'grimmory_get_file_metadata. A book that is no comic, or an archive without a ComicInfo.xml, gives no error but ' +
        'an answer that says so.',
      inputSchema: GetComicInfoInputSchema,
      outputSchema: GetComicInfoOutputSchema,
      annotations: READ_ONLY,
    },
    async (args, ctx) => {
      const result = await client.get<BookMetadata>(apiPath`books/${args.bookId}/cbx/metadata/comicinfo`, undefined, {
        signal: ctx.mcpReq.signal,
      });
      if (!result.success) return failure(formatter, result, { notFound: `No book with ID ${args.bookId}` });
      const data = result.data;
      if (data && !data.comicMetadata) {
        return formatter.formatMetadata(
          data,
          args.response_format,
          `Comic book ${args.bookId}`,
          'This archive has no ComicInfo.xml; only a title made from the file name is available.',
        );
      }
      return formatter.formatMetadata(
        data,
        args.response_format,
        `ComicInfo of book ${args.bookId}`,
        'This book is not a comic book archive, so it has no ComicInfo.',
      );
    },
  );

  // -- grimmory_bulk_edit_metadata -------------------------------------------

  server.registerTool(
    'grimmory_bulk_edit_metadata',
    {
      description:
        'Set or clear the same metadata fields on several books (at most 50): authors, publisher, language, ' +
        'series name and total, published date, genres, moods, tags, age and content rating. ' +
        `${LOCK_NOTE} ${FILE_NOTE} ${PATH_CHECK_NOTE} ` +
        `${confirmWhenNote(`With more than ${CONFIRM_ABOVE} books, or when ${PATH_RISK}`)} ${RETRY_NOTE}`,
      inputSchema: BulkEditMetadataInputSchema,
      outputSchema: BulkEditMetadataOutputSchema,
      annotations: writeHints({ destructive: true, idempotent: true }),
      permission: 'canBulkEditMetadata',
    },
    async (args, ctx) => {
      const setFields = BULK_EDIT_FIELDS.filter((field) => args[field] !== undefined);
      if (setFields.length === 0 && args.clear.length === 0) {
        return formatter.formatError('Give at least one field to set or one entry in clear.');
      }
      const confirm = confirmation(formatter, 'grimmory_bulk_edit_metadata', args);
      if (confirm.refusal) return confirm.refusal;

      // Read each book first: refuse IDs that are missing or not visible, and locked fields.
      const touched = [...new Set([...setFields, ...args.clear])];
      const progress = new Progress(ctx, args.bookIds.length + (isLarge(args.bookIds) && !confirm.confirmed ? 0 : 1));
      const { books, missing, failed } = await readBooks(client, args.bookIds, ctx.mcpReq.signal, progress);
      if (failed) return failure(formatter, failed);
      if (missing.length > 0) return missingBooks(missing);
      const conflicts = books.flatMap((book) => {
        const locked = lockedFields(book.metadata, touched);
        return locked.length > 0 ? [`book ${book.id}: ${locked.join(', ')}`] : [];
      });
      if (conflicts.length > 0) {
        return formatter.formatError(
          `Locked fields (${conflicts.join('; ')}). Nothing was changed. Unlock them with grimmory_toggle_field_locks ` +
            'first, or leave those books or fields out.',
        );
      }

      const files = await checkFileSettings(client, ctx.mcpReq.signal, books);
      if (!files.ok) return formatter.formatError(files.refusal);
      const change = Object.fromEntries(setFields.map((field) => [field, args[field]]));
      const paths = await checkMetadataChanges(
        client,
        ctx.mcpReq.signal,
        files,
        books.map((book) => ({ book, change, clear: args.clear, mergeAuthors: args.mergeGenres })),
        progress,
      );
      const refusal = pathRefusal(formatter, paths);
      if (refusal) return refusal;
      const risk = pathRiskNote(paths);
      if ((isLarge(books) || risk) && !confirm.confirmed) {
        const changes = [
          setFields.length > 0 ? `set ${setFields.join(', ')}` : undefined,
          args.clear.length > 0 ? `clear ${args.clear.join(', ')}` : undefined,
        ].filter(Boolean);
        const note = [files.autoMove ? PREVIEW_MOVES_NOTE : undefined, risk].filter(Boolean).join('\n\n');
        return confirm.preview({
          change: `This would ${changes.join(' and ')} on ${count(books.length, 'book')}.`,
          items: bookItems(books),
          ...(note ? { note } : {}),
        });
      }

      const body: BulkMetadataUpdateRequest = { bookIds: args.bookIds };
      const target = body as unknown as Record<string, unknown>;
      for (const field of setFields) target[field] = args[field];
      for (const field of args.clear) {
        target[`clear${field.charAt(0).toUpperCase()}${field.slice(1)}`] = true;
      }
      body.mergeCategories = args.mergeGenres;
      body.mergeMoods = args.mergeMoods;
      body.mergeTags = args.mergeTags;

      // With auto-move on, the books are read again afterwards, to list the files that moved.
      if (files.autoMove !== false) progress.total = 2 * books.length + 1;
      const result = await client.put<void>('books/bulk-edit-metadata', body, {
        signal: ctx.mcpReq.signal,
        timeoutMs: client.config.longTimeoutMs,
      });
      if (!result.success) return failure(formatter, result);
      progress.step('Grimmory accepted the change');
      const accepted = (extras?: Extras) =>
        formatter.message(
          `Grimmory accepted the change for ${args.bookIds.length} book(s). It skips books it cannot update and only ` +
            'logs why, so read the books again to confirm.',
          args.response_format,
          { bookIds: args.bookIds },
          extras,
        );
      if (files.autoMove === false) return accepted();
      const after = await readBooks(client, args.bookIds, ctx.mcpReq.signal, progress);
      const unread = args.bookIds.filter((id) => !after.books.some((book) => book.id === id));
      return accepted(movesExtras(files.autoMove, fileMoves(books, after.books), after.books, unread));
    },
  );

  // -- grimmory_toggle_all_locks ---------------------------------------------

  server.registerTool(
    'grimmory_toggle_all_locks',
    {
      description:
        'Lock or unlock every metadata field of the given books (at most 50). Grimmory keeps locked fields when it ' +
        "fetches metadata from providers or imports a sidecar, and this server's edit tools refuse them. " +
        `Books this account cannot see are refused. ${confirmAboveNote('books')} ${RETRY_NOTE}`,
      inputSchema: ToggleAllLocksInputSchema,
      outputSchema: ToggleAllLocksOutputSchema,
      annotations: writeHints({ destructive: false, idempotent: true }),
      permission: 'canBulkLockUnlockMetadata',
    },
    async (args, ctx) => {
      const confirm = confirmation(formatter, 'grimmory_toggle_all_locks', args);
      if (confirm.refusal) return confirm.refusal;
      const progress = new Progress(ctx, args.bookIds.length + (isLarge(args.bookIds) && !confirm.confirmed ? 0 : 1));
      // Grimmory skips unknown IDs without an error, so read each book first.
      const { books, missing, failed } = await readBooks(client, args.bookIds, ctx.mcpReq.signal, progress);
      if (failed) return failure(formatter, failed);
      if (missing.length > 0) return missingBooks(missing);
      if (isLarge(books) && !confirm.confirmed) {
        return confirm.preview({
          change: `This would ${args.locked ? 'lock' : 'unlock'} every metadata field of ${count(books.length, 'book')}.`,
          items: bookItems(books),
        });
      }
      const result = await client.put<BookMetadata[]>(
        'books/metadata/toggle-all-lock',
        { bookIds: args.bookIds, lock: args.locked ? 'LOCK' : 'UNLOCK' },
        { signal: ctx.mcpReq.signal },
      );
      if (!result.success) return failure(formatter, result);
      progress.step(`Grimmory ${args.locked ? 'locked' : 'unlocked'} the fields`);
      return formatter.message(
        `${args.locked ? 'Locked' : 'Unlocked'} all metadata fields of ${asArray(result.data).length} book(s): ` +
          `${args.bookIds.join(', ')}.`,
        args.response_format,
        { bookIds: args.bookIds, locked: args.locked },
      );
    },
  );

  // -- grimmory_toggle_field_locks -------------------------------------------

  server.registerTool(
    'grimmory_toggle_field_locks',
    {
      description:
        'Lock or unlock chosen metadata fields of the given books (at most 50). grimmory_get_lock_fields lists ' +
        `the field names. Books this account cannot see are refused. ${confirmAboveNote('books')} ${RETRY_NOTE}`,
      inputSchema: ToggleFieldLocksInputSchema,
      outputSchema: ToggleFieldLocksOutputSchema,
      annotations: writeHints({ destructive: false, idempotent: true }),
      permission: 'canEditMetadata',
    },
    async (args, ctx) => {
      const confirm = confirmation(formatter, 'grimmory_toggle_field_locks', args);
      if (confirm.refusal) return confirm.refusal;
      const progress = new Progress(ctx, args.bookIds.length + (isLarge(args.bookIds) && !confirm.confirmed ? 0 : 1));
      // Grimmory skips unknown IDs without an error, so read each book first.
      const { books, missing, failed } = await readBooks(client, args.bookIds, ctx.mcpReq.signal, progress);
      if (failed) return failure(formatter, failed);
      if (missing.length > 0) return missingBooks(missing);
      if (isLarge(books) && !confirm.confirmed) {
        return confirm.preview({
          change: `This would ${args.locked ? 'lock' : 'unlock'} ${args.fields.join(', ')} on ${count(books.length, 'book')}.`,
          items: bookItems(books),
        });
      }
      const action = args.locked ? 'LOCK' : 'UNLOCK';
      const fieldActions = Object.fromEntries(args.fields.map((field) => [field, action]));
      const result = await client.put<void>(
        'books/metadata/toggle-field-locks',
        { bookIds: args.bookIds, fieldActions },
        { signal: ctx.mcpReq.signal },
      );
      if (!result.success) return failure(formatter, result);
      progress.step(`Grimmory ${args.locked ? 'locked' : 'unlocked'} the fields`);
      return formatter.message(
        `${args.locked ? 'Locked' : 'Unlocked'} ${args.fields.join(', ')} on ${args.bookIds.length} book(s): ` +
          `${args.bookIds.join(', ')}.`,
        args.response_format,
        { bookIds: args.bookIds, fields: args.fields, locked: args.locked },
      );
    },
  );

  // -- grimmory_recalculate_match_scores ---------------------------------------

  server.registerTool(
    'grimmory_recalculate_match_scores',
    {
      description:
        'Recalculate the metadata match score of every book in Grimmory (how complete each book\'s metadata is). ' +
        `It walks the whole library and can take a while. ${CONFIRM_NOTE}`,
      inputSchema: RecalcMatchScoresInputSchema,
      outputSchema: RecalculateMatchScoresOutputSchema,
      annotations: writeHints({ destructive: false, idempotent: true }),
      permission: 'admin',
    },
    async (args, ctx) => {
      const confirm = confirmation(formatter, 'grimmory_recalculate_match_scores', args);
      if (confirm.refusal) return confirm.refusal;
      if (!confirm.confirmed) {
        const books = await countBooks(client, ctx.mcpReq.signal);
        return confirm.preview({
          change:
            'This would recalculate the match score of every book in Grimmory' +
            `${books === undefined ? '' : ` (${count(books, 'book')})`}; it can take a while.`,
        });
      }
      const result = await client.post<void>('books/metadata/recalculate-match-scores', undefined, {
        signal: ctx.mcpReq.signal,
        timeoutMs: client.config.longTimeoutMs,
      });
      if (!result.success) return failure(formatter, result, { forbidden: 'Only admins can recalculate match scores' });
      return formatter.message('Match scores recalculated.', args.response_format);
    },
  );

  // -- grimmory_get_lock_fields ----------------------------------------------

  server.registerTool(
    'grimmory_get_lock_fields',
    {
      description:
        'List the metadata lock names that grimmory_toggle_field_locks accepts. A book\'s current locks are ' +
        'the *Locked flags in grimmory_get_book.',
      inputSchema: GetMetadataLockFieldsInputSchema,
      outputSchema: GetLockFieldsOutputSchema,
      annotations: READ_ONLY,
    },
    (args) => {
      const fields = [...LOCK_FIELDS];
      return formatter.list(fields, args.response_format, {
        title: 'Metadata lock fields',
        markdown: (field) => `- ${field}`,
        note: `"${LOCK_FIELD_ALIASES[0]}" is accepted as another name for coverLocked.`,
      });
    },
  );

  // -- grimmory_consolidate_metadata -----------------------------------------

  server.registerTool(
    'grimmory_consolidate_metadata',
    {
      description:
        'Merge metadata values into one across all libraries, for example several spellings of an author, genre, ' +
        'tag, mood, series, publisher or language; or split one author, genre, tag or mood into several, for ' +
        'example an author entry that names two people. Every book with a merged value gets the target values, and ' +
        'the merged values disappear. Values are matched without regard to case or accents, so a value that ' +
        'differs from the target only in case is renamed to it. A merged author is replaced at the end of each ' +
        "book's author list, so a split author's first name may no longer be the book's first author; a book that " +
        'lists both a target and a merged author lists the target twice afterwards. Grimmory applies this to ' +
        `locked fields too. ${MANAGE_FILE_NOTE} With auto-move on, the answer lists the files of the books this ` +
        `account can see that moved. ${PATH_CHECK_NOTE} ${MANAGED_CHECK_NOTE} ${CONFIRM_NOTE} ${RETRY_NOTE}`,
      inputSchema: ConsolidateMetadataInputSchema,
      outputSchema: ConsolidateMetadataOutputSchema,
      annotations: writeHints({ destructive: true, idempotent: true }),
      permission: 'canBulkEditMetadata',
    },
    async (args, ctx) => {
      if ((args.targetValue === undefined) === (args.targetValues === undefined)) {
        return formatter.formatError(
          args.targetValue === undefined
            ? 'Give targetValue, or targetValues to split values into several.'
            : 'Give targetValue or targetValues, not both.',
        );
      }
      const targets = [...new Set(args.targetValues ?? [args.targetValue!])];
      if (targets.length > 1 && !(SPLIT_METADATA_TYPES as readonly string[]).includes(args.metadataType)) {
        return formatter.formatError(
          `A book has only one ${SINGLE_VALUE_NAME[args.metadataType] ?? args.metadataType}, so values of this kind ` +
            'merge into exactly one target: give targetValue. Nothing was changed.',
        );
      }

      const confirm = confirmation(formatter, 'grimmory_consolidate_metadata', args);
      if (confirm.refusal) return confirm.refusal;

      // Read the books first that the change writes into: with "Write Metadata to CBX" on, to check for comics; with
      // auto-move on, to check where their files go and to list them afterwards. How many there are is known only
      // once they are listed, so the progress has no total.
      const progress = new Progress(ctx);
      const change = { merge: args.valuesToMerge, into: targets };
      const changed = changedBooks(args.metadataType, change, ctx.mcpReq.signal, progress);
      const files = await checkFileSettings(client, ctx.mcpReq.signal, changed);
      if (!files.ok) return formatter.formatError(files.refusal);
      const { books, paths } = await checkManaged(args.metadataType, change, files, changed, ctx.mcpReq.signal, progress);
      const refusal = pathRefusal(formatter, paths);
      if (refusal) return refusal;
      if (!confirm.confirmed) {
        return confirm.preview({
          change:
            `This would ${targets.length > 1 ? 'split' : 'merge'} ${andQuoted(args.valuesToMerge)} into ` +
            `${andQuoted(targets)} (${args.metadataType}) on every book in every library, locked fields included.`,
          items: await valueItems(args.metadataType, args.valuesToMerge, ctx.mcpReq.signal),
          note: previewNote(files, paths),
        });
      }
      const listed = books && { books: books.slice(0, MAX_LISTED_BOOKS), total: books.length };

      const body: MergeMetadataRequest = { metadataType: args.metadataType, targetValues: targets, valuesToMerge: args.valuesToMerge };
      const result = await client.post<void>('books/metadata/manage/consolidate', body, {
        signal: ctx.mcpReq.signal,
        timeoutMs: client.config.longTimeoutMs,
      });
      if (!result.success) return failure(formatter, result);
      progress.step('Grimmory made the change');
      const merged = (extras?: Extras) =>
        formatter.message(
          `${targets.length > 1 ? 'Split' : 'Merged'} ${andQuoted(args.valuesToMerge)} into ${andQuoted(targets)} ` +
            `(${args.metadataType}).`,
          args.response_format,
          { metadataType: args.metadataType, valuesToMerge: args.valuesToMerge, targetValues: targets },
          extras,
        );
      if (files.autoMove === false) return merged();
      if (!listed || listed.books.length === 0) return merged(unlistedMovesExtras(files.autoMove));

      const ids = listed.books.map((book) => book.id!);
      const after = await readBooks(client, ids, ctx.mcpReq.signal, progress);
      const unread = ids.filter((id) => !after.books.some((book) => book.id === id));
      const rest = listed.total - listed.books.length;
      const unlisted = [
        ...(rest > 0 ? [`${rest} more book(s) had these values; their files are not listed.`] : []),
        'Only books this account can see are listed.',
      ];
      return merged(
        joinExtras(movesExtras(files.autoMove, fileMoves(listed.books, after.books), after.books, unread), { notes: unlisted }),
      );
    },
  );

  // -- grimmory_delete_metadata_values ---------------------------------------

  server.registerTool(
    'grimmory_delete_metadata_values',
    {
      description:
        'Delete metadata values from every book in every library, for example a tag or a genre nobody should have. ' +
        'This cannot be undone, and Grimmory applies it to locked fields too. Deleting a series also empties the ' +
        'series number and total of those books. To clear fields of chosen books, use grimmory_bulk_edit_metadata ' +
        `instead. ${MANAGE_FILE_NOTE} ${PATH_CHECK_NOTE} ${MANAGED_CHECK_NOTE} ${CONFIRM_NOTE} ${RETRY_NOTE}`,
      inputSchema: DeleteMetadataValuesInputSchema,
      outputSchema: DeleteMetadataValuesOutputSchema,
      annotations: writeHints({ destructive: true, idempotent: true }),
      permission: 'canBulkEditMetadata',
    },
    async (args, ctx) => {
      const confirm = confirmation(formatter, 'grimmory_delete_metadata_values', args);
      if (confirm.refusal) return confirm.refusal;
      const progress = new Progress(ctx);
      const change = { delete: args.valuesToDelete };
      const changed = changedBooks(args.metadataType, change, ctx.mcpReq.signal, progress);
      const files = await checkFileSettings(client, ctx.mcpReq.signal, changed);
      if (!files.ok) return formatter.formatError(files.refusal);
      const { paths } = await checkManaged(args.metadataType, change, files, changed, ctx.mcpReq.signal, progress);
      const refusal = pathRefusal(formatter, paths);
      if (refusal) return refusal;
      if (!confirm.confirmed) {
        return confirm.preview({
          change:
            `This would delete ${andQuoted(args.valuesToDelete)} (${args.metadataType}) from every book in every ` +
            'library, locked fields included; this cannot be undone.',
          items: await valueItems(args.metadataType, args.valuesToDelete, ctx.mcpReq.signal),
          note: previewNote(files, paths),
        });
      }
      const body: DeleteMetadataRequest = { metadataType: args.metadataType, valuesToDelete: args.valuesToDelete };
      const result = await client.post<void>('books/metadata/manage/delete', body, {
        signal: ctx.mcpReq.signal,
        timeoutMs: client.config.longTimeoutMs,
      });
      if (!result.success) return failure(formatter, result);
      return formatter.message(
        `Deleted ${args.valuesToDelete.map((v) => `"${v}"`).join(', ')} (${args.metadataType}) from every book.`,
        args.response_format,
        { metadataType: args.metadataType, valuesToDelete: args.valuesToDelete },
        unlistedMovesExtras(files.autoMove),
      );
    },
  );

  // -- grimmory_prospective_metadata -----------------------------------------

  server.registerTool(
    'grimmory_prospective_metadata',
    {
      description:
        'Ask metadata providers (Google, Open Library, Amazon, Goodreads and others) what they know about a book, ' +
        "without changing it. With no isbn, title or author given, it searches by the book's own title, first " +
        "author and ISBN, as Grimmory's web app does; given any of them, it searches by those alone. " +
        'A provider that is disabled or fails returns nothing. To apply a result, pass its fields to ' +
        'grimmory_update_book_metadata, its thumbnailUrl ("Cover" in Markdown) as coverUrl; onlyEmpty: true fills ' +
        'only the fields the book lacks.',
      inputSchema: ProspectiveMetadataInputSchema,
      outputSchema: ProspectiveMetadataOutputSchema,
      annotations: READ_ONLY_EXTERNAL,
      permission: 'canEditMetadata',
    },
    async (args, ctx) => {
      let providers: string[] | undefined = args.providers;
      if (!providers) {
        const list = await client.get<MetadataProviderStatus[]>('metadata/providers', undefined, { signal: ctx.mcpReq.signal });
        if (!list.success) return failure(formatter, list);
        providers = asArray(list.data)
          .filter((provider) => provider.enabled && provider.name)
          .map((provider) => provider.name as string);
        if (providers.length === 0) {
          return formatter.formatError('No metadata provider is enabled in Grimmory.');
        }
      }
      const body: Record<string, unknown> = { providers };
      if (args.isbn || args.title || args.author) {
        if (args.isbn) body.isbn = args.isbn;
        if (args.title) body.title = args.title;
        if (args.author) body.author = args.author;
      } else {
        // Grimmory does not fill these in itself: without them, providers search by the file name.
        const book = await client.get<Book>(apiPath`books/${args.bookId}`, undefined, { signal: ctx.mcpReq.signal });
        if (!book.success) return failure(formatter, book, { notFound: `No book with ID ${args.bookId}` });
        const metadata = book.data?.metadata;
        const isbn = metadata?.isbn13 || metadata?.isbn10;
        if (metadata?.title) body.title = metadata.title;
        if (metadata?.authors?.[0]) body.author = metadata.authors[0];
        if (isbn) body.isbn = isbn;
      }
      const progress = new Progress(ctx, providers.length);
      const result = await client.ssePost<BookMetadata>(apiPath`books/${args.bookId}/metadata/prospective`, body, {
        signal: ctx.mcpReq.signal,
        onEvent: (metadata) => progress.step(`${metadata.provider ?? 'A provider'} answered`),
      });
      if (!result.success) return failure(formatter, result, { notFound: `No book with ID ${args.bookId}` });
      const { events, malformed } = result.data;
      const notes = [
        `Providers asked: ${providers.join(', ')}.`,
        cutShortNote(result.data, 'results'),
        malformed > 0 ? `${malformed} unreadable result(s) were skipped.` : undefined,
      ].filter(Boolean);
      return formatter.formatMetadataList(events, args.response_format, `Provider results for book ${args.bookId}`, notes.join(' '));
    },
  );
}
