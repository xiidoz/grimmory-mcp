// ============================================================================
// Grimmory MCP Server — File Tools
// ============================================================================

import { MAX_LIBRARY_MOVES, MOVE_BATCH_SIZE, MOVE_LIST_LIMIT } from '../constants.js';
import type { ApiResponse, GrimmoryClient } from '../services/grimmory-client.js';
import {
  bookTitle,
  leftOutText,
  PATTERN_SOURCE_WORDS,
  type FileMoveReport,
  type FilePreview,
  type FormattedResponse,
  type LeftOutBook,
  type ResponseFormatter,
} from '../services/response-formatter.js';
import { FindPathCollisionsInputSchema, MoveFilesInputSchema, PreviewFileMovesInputSchema } from '../schemas/index.js';
import {
  FindPathCollisionsOutputSchema,
  MoveFilesOutputSchema,
  PreviewFileMovesOutputSchema,
} from '../schemas/output.js';
import { changedMetadata, effectivePattern, pathsInCommon, planBookMoves, type BookMoves, type PatternSource } from '../naming-pattern.js';
import type { AppSettingsSubset, Book, Library } from '../types.js';
import { andList } from '../utils.js';
import {
  asArray,
  bookFiles,
  CONFIRM_NOTE,
  confirmation,
  count,
  failure,
  filePaths,
  Progress,
  READ_ONLY,
  readBooks,
  RETRY_NOTE,
  sharedPaths,
  writeHints,
  type ToolServer,
} from './common.js';
import { checkPaths, findPathCollisions, folderRoot, metadataAfter, pathRefusal, pathRiskNote, storedAuthorNames } from './path-check.js';

/** A library as Grimmory lists it, with its ID. */
type KnownLibrary = Library & { id: number };

/** A library folder: its ID and its path on Grimmory's side. */
interface Folder {
  id: number;
  path: string;
}

/** The folder of this library with this ID; undefined when the library has none such. */
function folderOf(library: KnownLibrary | undefined, id: number | undefined): Folder | undefined {
  const found = library?.paths?.find((folder) => folder.id !== undefined && folder.id === id);
  return found?.id !== undefined && found.path !== undefined ? { id: found.id, path: found.path } : undefined;
}

/** "Reading", or "Reading" folder `/books/Reading` for a library with several folders. */
function place(library: KnownLibrary, folder: Folder | undefined): string {
  const name = `"${library.name ?? `Library ${library.id}`}"`;
  return folder && (library.paths?.length ?? 0) > 1 ? `${name} folder \`${folder.path}\`` : name;
}

/** A book of grimmory_move_files: where its files go, and what Grimmory would do with them. */
interface PlannedMove {
  book: Book & { id: number };
  title: string;
  from: KnownLibrary;
  fromFolder: Folder | undefined;
  library: KnownLibrary;
  folder: Folder;
  /** The files go into another library folder, so every file moves. */
  elsewhere: boolean;
  pattern: string;
  patternSource: PatternSource;
  /** Undefined for a book without files, which only changes library. */
  plan: BookMoves | undefined;
}

/** Whether Grimmory would change anything for this book; a book whose new paths cannot be told counts. */
function changes(move: PlannedMove): boolean {
  if (move.plan === undefined) return move.elsewhere || move.library.id !== move.from.id;
  return !move.plan.ok || move.plan.moves;
}

/** The lines of a preview for one book. */
function previewLines(move: PlannedMove): string[] {
  const name = `book ${move.book.id} "${move.title}"`;
  if (move.plan === undefined) return [`${name}: it has no files; only its library changes`];
  if (!move.plan.ok) return [`${name}: where its files would go cannot be told: ${move.plan.reason}`];
  return move.plan.files
    .filter((file) => move.elsewhere || file.from !== file.to)
    .map((file) =>
      move.elsewhere
        ? `${name}: \`${file.from}\` in ${place(move.from, move.fromFolder)} → \`${file.to}\` in ${place(move.library, move.folder)}`
        : `${name}: \`${file.from}\` → \`${file.to}\``,
    );
}

/** The answer to a refused first request of grimmory_move_files, when Grimmory says it moved nothing. */
function moveRefusal(formatter: ResponseFormatter, result: Extract<ApiResponse<unknown>, { success: false }>) {
  if (result.kind !== 'http') return undefined;
  if (result.status === 409) {
    return formatter.formatError(
      `Grimmory refused to move files (${result.error}). It moves files only when its storage is set as local ` +
        '(DISK_TYPE=LOCAL, the default); with DISK_TYPE=NETWORK it refuses every move. Nothing was moved.',
    );
  }
  if (result.status === 400 || result.status === 403) return formatter.formatError(`Grimmory refused the move (${result.error}). Nothing was moved.`);
  return undefined;
}

/** Grimmory's full book list: as its web app reads it, and unlike the paged one, it holds every file of each book. */
function readFullList(client: GrimmoryClient, signal: AbortSignal) {
  return client.get<Book[]>('books', { stripForListView: false }, { signal, timeoutMs: client.config.longTimeoutMs });
}

/** What the planning of grimmory_move_files works with. */
interface MoveContext {
  client: GrimmoryClient;
  formatter: ResponseFormatter;
  signal: AbortSignal;
  progress: Progress;
  libraries: KnownLibrary[];
  uploadPattern: string | null | undefined;
}

/** The books a call of grimmory_move_files would move, and those it leaves. */
interface MoveScope {
  /** The books Grimmory would change something for. */
  planned: PlannedMove[];
  /** Chosen books already where the pattern puts them. */
  inPlace: PlannedMove[];
  /** Books of a whole library whose new paths cannot be told. */
  leftOut: LeftOutBook[];
  /** Books of a whole library that need moving beyond this call. */
  remaining: number;
  /** The library, for a whole library. */
  library?: KnownLibrary;
  /** The library chosen books move into. */
  target?: KnownLibrary;
  /** Grimmory's full book list, read for a whole library. */
  listed?: Book[];
}

const refuseMove = (formatter: ResponseFormatter, reason: string) => ({ refusal: formatter.formatError(`${reason} Nothing was moved.`) });

/** Where the files of a book would go in this library folder. */
function planMove(
  book: Book & { id: number },
  from: KnownLibrary,
  fromFolder: Folder | undefined,
  library: KnownLibrary,
  folder: Folder,
  uploadPattern: string | null | undefined,
): PlannedMove {
  const elsewhere = folder.id !== fromFolder?.id;
  const { pattern, source } = effectivePattern(library.fileNamingPattern, uploadPattern);
  return {
    book,
    title: bookTitle(book),
    from,
    fromFolder,
    library,
    folder,
    elsewhere,
    pattern,
    patternSource: source,
    plan: bookFiles(book).length > 0 ? planBookMoves(book, changedMetadata(book.metadata), pattern, { elsewhere }) : undefined,
  };
}

/** The folder of its library that a book is in; Grimmory names it, and a library with one folder has no other. */
function folderOfBook(library: KnownLibrary, book: Book): Folder | undefined {
  return folderOf(library, book.libraryPath?.id ?? (library.paths?.length === 1 ? library.paths[0]!.id : undefined));
}

/** The chosen books of grimmory_move_files, each in its own folder, or in the target library or folder. */
async function planBooks(
  context: MoveContext,
  bookIds: readonly number[],
  targetLibraryId: number | undefined,
  targetFolderId: number | undefined,
): Promise<MoveScope | { refusal: FormattedResponse }> {
  const { client, formatter, signal, progress, libraries } = context;
  let target: { library: KnownLibrary; folder?: Folder } | undefined;
  if (targetFolderId !== undefined) {
    const library = libraries.find((candidate) => folderOf(candidate, targetFolderId) !== undefined);
    if (!library) {
      return refuseMove(
        formatter,
        `Folder ${targetFolderId} is not a folder of a library this account can see; grimmory_get_library lists the folders of a library.`,
      );
    }
    if (targetLibraryId !== undefined && targetLibraryId !== library.id) {
      return refuseMove(formatter, `Folder ${targetFolderId} belongs to library ${library.id} (${place(library, undefined)}), not to library ${targetLibraryId}.`);
    }
    target = { library, folder: folderOf(library, targetFolderId) };
  } else if (targetLibraryId !== undefined) {
    const library = libraries.find((candidate) => candidate.id === targetLibraryId);
    if (!library) return refuseMove(formatter, `Library ${targetLibraryId} was not found, or this account cannot see it.`);
    target = { library };
  }

  const { books, missing, failed } = await readBooks(client, bookIds, signal, progress);
  if (failed) return { refusal: failure(formatter, failed) };
  if (missing.length > 0) {
    return refuseMove(
      formatter,
      missing.length === 1
        ? `Book ${missing[0]} was not found, or is not in a library assigned to this account.`
        : `Books ${andList(missing)} were not found, or are not in a library assigned to this account.`,
    );
  }

  const all: PlannedMove[] = [];
  for (const book of books as (Book & { id: number })[]) {
    const from = libraries.find((library) => library.id === book.libraryId);
    if (!from) return refuseMove(formatter, `The library of book ${book.id} could not be read.`);
    const fromFolder = folderOfBook(from, book);
    const library = target?.library ?? from;
    // Without a folder, Grimmory takes the library's first one, also for a book in another of its folders: a book
    // that stays in its library is given its own.
    const folder = target?.folder ?? (library.id === from.id ? fromFolder : folderOf(library, library.paths?.[0]?.id));
    if (!folder) {
      return refuseMove(
        formatter,
        library.id === from.id
          ? `Grimmory does not say which folder of library ${library.id} book ${book.id} is in; give targetFolderId.`
          : `Library ${library.id} (${place(library, undefined)}) has no folder.`,
      );
    }
    all.push(planMove(book, from, fromFolder, library, folder, context.uploadPattern));
  }
  return {
    planned: all.filter(changes),
    inPlace: all.filter((move) => !changes(move)),
    leftOut: [],
    remaining: 0,
    ...(target ? { target: target.library } : {}),
  };
}

/** The books of a library whose files are not where its naming pattern puts them, each in its own folder. */
async function planLibrary(context: MoveContext, libraryId: number): Promise<MoveScope | { refusal: FormattedResponse }> {
  const { client, formatter, signal, progress, libraries } = context;
  const library = libraries.find((candidate) => candidate.id === libraryId);
  if (!library) return refuseMove(formatter, `Library ${libraryId} was not found, or this account cannot see it.`);
  const list = await readFullList(client, signal);
  if (!list.success) return { refusal: failure(formatter, list) };
  progress.step('Read the book list');

  const listed = asArray(list.data);
  const due: PlannedMove[] = [];
  const leftOut: LeftOutBook[] = [];
  const books = listed
    .filter((book): book is Book & { id: number } => book.id !== undefined && book.libraryId === library.id)
    .sort((a, b) => a.id - b.id);
  for (const book of books) {
    // A book without files has nothing to move within its library.
    if (bookFiles(book).length === 0) continue;
    const folder = folderOfBook(library, book);
    if (!folder) {
      leftOut.push({ bookId: book.id, title: bookTitle(book), reason: 'Grimmory does not say which folder of the library it is in' });
      continue;
    }
    const move = planMove(book, library, folder, library, folder, context.uploadPattern);
    if (move.plan && !move.plan.ok) leftOut.push({ bookId: book.id, title: move.title, reason: move.plan.reason });
    else if (changes(move)) due.push(move);
  }
  return {
    planned: due.slice(0, MAX_LIBRARY_MOVES),
    inPlace: [],
    leftOut,
    remaining: Math.max(0, due.length - MAX_LIBRARY_MOVES),
    library,
    listed,
  };
}

/** The folders inside the library folder that files would move into, with how many files each. */
function foldersNote(planned: readonly PlannedMove[]): string | undefined {
  const folders = new Map<string, number>();
  for (const move of planned) {
    if (!move.plan?.ok) continue;
    for (const file of move.plan.files) {
      if (file.from === file.to) continue;
      const folder = file.to.slice(0, Math.max(0, file.to.lastIndexOf('/')));
      folders.set(folder, (folders.get(folder) ?? 0) + 1);
    }
  }
  if (folders.size === 0) return undefined;
  const shown = [...folders]
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(0, MOVE_LIST_LIMIT)
    .map(([folder, files]) => `${folder ? `\`${folder}\`` : 'the top of the library folder'} (${count(files, 'file')})`);
  const more = folders.size - shown.length;
  return `Into these folders: ${shown.join(', ')}${more > 0 ? `, and ${count(more, 'more folder')}` : ''}.`;
}

/** The sent books as Grimmory has them now: from the full book list for a whole library, else one by one. */
async function readAgain(context: MoveContext, sent: readonly number[], fromList: boolean): Promise<Map<number, Book>> {
  const { client, signal, progress } = context;
  if (sent.length === 0) return new Map();
  if (!fromList) {
    const reread = await readBooks(client, sent, signal, progress);
    return new Map(reread.books.map((book) => [book.id!, book]));
  }
  const list = await readFullList(client, signal);
  progress.step('Read the book list again');
  if (!list.success) return new Map();
  const wanted = new Set(sent);
  return new Map(asArray(list.data).flatMap((book) => (book.id !== undefined && wanted.has(book.id) ? [[book.id, book] as const] : [])));
}

/**
 * Register the tools about book files on the MCP server.
 */
export function registerFileTools(server: ToolServer, client: GrimmoryClient, formatter: ResponseFormatter): void {
  // -- grimmory_preview_file_moves -------------------------------------------

  server.registerTool(
    'grimmory_preview_file_moves',
    {
      title: 'Preview file moves',
      description:
        'Show where Grimmory would move and rename the files of books (at most 50) after a metadata change, ' +
        'without changing anything. With "Auto-Move Files on Metadata Update" on, Grimmory moves a book\'s files ' +
        "to its library's naming pattern after every metadata change, replacing any file already at the new path. " +
        'Give the values a change would set in metadata and the fields it would empty in clear, as ' +
        'grimmory_update_book_metadata takes them; with neither, it shows where the files go at the next metadata ' +
        'change. Authors take the spelling of an author already in Grimmory that matches without regard to case or ' +
        'accents, as Grimmory gives it to the book. It names books of this call whose files would end up at one ' +
        'path; files of other books are not ' +
        'checked. Patterns with parts this server cannot resolve as Grimmory would, and books kept as a folder, ' +
        'are reported as not predicted.',
      inputSchema: PreviewFileMovesInputSchema,
      outputSchema: PreviewFileMovesOutputSchema,
      annotations: READ_ONLY,
    },
    async (args, ctx) => {
      const signal = ctx.mcpReq.signal;
      const both = args.clear.filter((field) => field in args.metadata);
      if (both.length > 0) {
        return formatter.formatError(`Give each field in metadata or in clear, not both: ${both.join(', ')}.`);
      }

      const progress = new Progress(ctx, args.bookIds.length + 2);
      // The settings response holds secrets for admins: only the naming pattern and the auto-move flag are read.
      const settings = await client.get<AppSettingsSubset>('settings', undefined, { signal });
      if (!settings.success) return failure(formatter, settings);
      const libraries = await client.get<Library[]>('libraries', undefined, { signal });
      if (!libraries.success) return failure(formatter, libraries);
      progress.step('Read the naming patterns');
      const { books, missing, failed } = await readBooks(client, args.bookIds, signal, progress);
      if (failed) return failure(formatter, failed);
      // Should an author not be looked up, the given spelling is shown: it can differ only in case or accents.
      const stored = (await storedAuthorNames(client, args.metadata.authors ?? [], signal)) ?? new Map<string, string>();

      const move = settings.data?.metadataPersistenceSettings?.moveFilesToLibraryPattern;
      const patterns = new Map(asArray(libraries.data).map((library) => [library.id, library.fileNamingPattern]));
      const preview: FilePreview = {
        autoMove: typeof move === 'boolean' ? move : undefined,
        books: books.map((book) => {
          const { pattern, source } = effectivePattern(patterns.get(book.libraryId), settings.data?.uploadPattern);
          const plan = planBookMoves(book, metadataAfter({ book, change: args.metadata, clear: args.clear }, stored), pattern);
          return { bookId: book.id!, title: bookTitle(book), libraryId: book.libraryId, pattern, patternSource: source, ...plan };
        }),
        missing,
        sharedPaths: [],
      };
      preview.sharedPaths = pathsInCommon(
        preview.books.flatMap((book) =>
          book.ok && book.libraryId !== undefined
            ? book.files.map((file) => ({ bookId: book.bookId, libraryId: book.libraryId!, path: file.to }))
            : [],
        ),
      );
      progress.step('Resolved the paths');
      return formatter.formatFilePreview(preview, args.response_format);
    },
  );

  // -- grimmory_move_files ---------------------------------------------------

  server.registerTool(
    'grimmory_move_files',
    {
      title: 'Move files',
      description:
        "Move the files of up to 50 books, or of every book of a library whose files are not where its naming " +
        `pattern puts them (at most ${MAX_LIBRARY_MOVES} a call; the same call again takes the rest), to their ` +
        "library's naming pattern now, as Grimmory's Organize Files does. Chosen books can instead move into another " +
        "library or library folder, under that library's pattern. Grimmory moves the files whether \"Auto-Move Files " +
        "on Metadata Update\" is on or off, takes each book's other files and sidecar files along, and deletes " +
        'folders left empty; a book without files only changes library. A book moved into another library follows ' +
        "that library's settings from then on. Grimmory replaces a file already at a new path, so this tool first " +
        'works out where every file would go, and refuses a move onto the file of another book in the target folder, ' +
        'or onto the new path of another book of the call. For a whole library it reads Grimmory\'s full book list in ' +
        'one request, and leaves out books whose new paths cannot be told, such as books kept as a folder, naming ' +
        `them. ${CONFIRM_NOTE} Afterwards it reads the books again and lists the files that moved, and the books ` +
        'Grimmory did not move. grimmory_preview_file_moves shows where files go after a metadata change. ' +
        RETRY_NOTE,
      inputSchema: MoveFilesInputSchema,
      outputSchema: MoveFilesOutputSchema,
      annotations: writeHints({ destructive: true, idempotent: true }),
      // Grimmory checks Manage Library; its web app offers Organize Files to accounts with Move/Organize Files.
      permission: ['canManageLibrary', 'canMoveOrganizeFiles'],
    },
    async (args, ctx) => {
      const signal = ctx.mcpReq.signal;
      const confirm = confirmation(formatter, 'grimmory_move_files', args);
      if (confirm.refusal) return confirm.refusal;

      const progress = new Progress(ctx, args.bookIds ? args.bookIds.length + 2 : 3);
      // The settings response holds secrets for admins: only the default naming pattern is read.
      const settings = await client.get<AppSettingsSubset>('settings', undefined, { signal });
      if (!settings.success) return failure(formatter, settings);
      const listed = await client.get<Library[]>('libraries', undefined, { signal });
      if (!listed.success) return failure(formatter, listed);
      progress.step('Read the libraries and their naming patterns');
      const context: MoveContext = {
        client,
        formatter,
        signal,
        progress,
        libraries: asArray(listed.data).filter((library): library is KnownLibrary => library.id !== undefined),
        uploadPattern: settings.data?.uploadPattern,
      };

      const scope =
        args.libraryId !== undefined
          ? await planLibrary(context, args.libraryId)
          : await planBooks(context, args.bookIds ?? [], args.targetLibraryId, args.targetFolderId);
      if ('refusal' in scope) return scope.refusal;
      const { planned, library } = scope;
      const leftOut =
        scope.leftOut.length > 0
          ? 'Left out, because where their files would go cannot be told: ' +
            `${leftOutText(scope.leftOut.slice(0, MOVE_LIST_LIMIT), scope.leftOut.length)}. They can still be moved by ID, after a preview.`
          : undefined;
      if (planned.length === 0) {
        const where = library
          ? `every file of library ${place(library, undefined)} is already where its naming pattern puts it`
          : `every file of ${scope.inPlace.length === 1 ? 'this book' : `these ${scope.inPlace.length} books`} is already where the naming pattern puts it`;
        return formatter.message(
          `Nothing to move: ${where}.`,
          args.response_format,
          {
            changed: false,
            ...(scope.leftOut.length > 0
              ? { leftOut: scope.leftOut.slice(0, MOVE_LIST_LIMIT), leftOutCount: scope.leftOut.length }
              : {}),
          },
          leftOut ? { notes: [leftOut] } : undefined,
        );
      }

      const check = await checkPaths(
        client,
        signal,
        planned
          .filter((move) => move.plan !== undefined)
          .map((move) => ({
            book: move.book,
            metadata: changedMetadata(move.book.metadata),
            ...(move.elsewhere ? { target: { libraryId: move.library.id, root: folderRoot(move.folder.path) } } : {}),
          })),
        context.uploadPattern,
        progress,
        scope.listed,
      );
      const refusal = pathRefusal(formatter, check, 'move');
      if (refusal) return refusal;

      if (!confirm.confirmed) {
        const lines = planned.flatMap(previewLines);
        const patterns = [...new Map(planned.map((move) => [move.library.id, move])).values()].map(
          (move) => `Naming pattern of ${place(move.library, undefined)}: \`${move.pattern}\` (${PATTERN_SOURCE_WORDS[move.patternSource]}).`,
        );
        const notes = [
          lines.length > MOVE_LIST_LIMIT ? `The list shows the first ${MOVE_LIST_LIMIT} of ${lines.length} moves.` : undefined,
          library ? foldersNote(planned) : undefined,
          patterns.join('\n'),
          scope.inPlace.length > 0
            ? `Already where the pattern puts them, and left alone: ${andList(scope.inPlace.map((move) => `book ${move.book.id} "${move.title}"`))}.`
            : undefined,
          leftOut,
          scope.remaining > 0
            ? `The files of ${count(scope.remaining, 'more book')} need moving: once these are moved, make the same call again for them.`
            : undefined,
          pathRiskNote(check, 'move'),
          planned.some((move) => move.library.id !== move.from.id)
            ? "A book moved into another library follows that library's settings from then on, and accounts that do " +
              'not see that library no longer see the book.'
            : undefined,
        ];
        const change = library
          ? `This would move ${count(lines.length, 'file')} of ${count(planned.length, 'book')} in library ${place(library, undefined)} to its naming pattern.`
          : `This would move the files of ${count(planned.length, 'book')} to the naming pattern of ${scope.target ? `library ${place(scope.target, undefined)}` : 'their library'}.`;
        return confirm.preview({ change, items: lines.slice(0, MOVE_LIST_LIMIT), note: notes.filter(Boolean).join('\n\n') });
      }

      // Grimmory moves the books of a request one after another and answers only when it has done them all.
      const moves = planned.map((move) => ({ bookId: move.book.id, targetLibraryId: move.library.id, targetLibraryPathId: move.folder.id }));
      if (progress.total !== undefined) progress.total += Math.ceil(moves.length / MOVE_BATCH_SIZE) + (scope.listed ? 1 : moves.length);
      const sent: number[] = [];
      let stopped: string | undefined;
      let notSent: number[] = [];
      // The books of a request that failed: Grimmory may still be moving them, so they are not reported as not moved.
      let unsure = new Set<number>();
      for (let start = 0; start < moves.length; start += MOVE_BATCH_SIZE) {
        const batch = moves.slice(start, start + MOVE_BATCH_SIZE);
        const ids = batch.map((move) => move.bookId);
        const result = await client.post<void>('files/move', { moves: batch }, { signal, timeoutMs: client.config.longTimeoutMs });
        if (!result.success) {
          const refused = start === 0 ? moveRefusal(formatter, result) : undefined;
          if (refused) return refused;
          sent.push(...ids);
          unsure = new Set(ids);
          notSent = moves.slice(start + MOVE_BATCH_SIZE).map((move) => move.bookId);
          const which = ids.length === 1 ? `book ${ids[0]}` : `books ${andList(ids)}`;
          stopped =
            result.kind === 'timeout' || result.kind === 'aborted'
              ? `The request for ${which} ${result.kind === 'timeout' ? 'timed out' : 'was cancelled'}: Grimmory may still be ` +
                'moving their files, so what is listed here may change. grimmory_get_book shows where the files of a book are now.'
              : `The request for ${which} failed (${result.error}); Grimmory may have moved some of their files.`;
          break;
        }
        sent.push(...ids);
        progress.step(`Moved the files of ${sent.length} of ${moves.length} books`);
      }

      const after = await readAgain(context, sent, scope.listed !== undefined);
      const moved: FileMoveReport['moved'] = [];
      const notMoved: FileMoveReport['notMoved'] = [];
      for (const move of planned) {
        const now = after.get(move.book.id);
        if (!now) continue;
        const files = filePaths(move.book, now);
        const nowLibrary = context.libraries.find((candidate) => candidate.id === now.libraryId) ?? move.library;
        const nowFolder = folderOf(nowLibrary, now.libraryPath?.id);
        const changedPlace = now.libraryId !== move.from.id || (nowFolder !== undefined && nowFolder.id !== move.fromFolder?.id);
        if (!changedPlace && files.every((file) => file.from === file.to)) {
          if (!unsure.has(move.book.id)) notMoved.push({ bookId: move.book.id, title: move.title });
          continue;
        }
        moved.push({
          bookId: move.book.id,
          title: move.title,
          ...(changedPlace ? { from: place(move.from, move.fromFolder), to: place(nowLibrary, nowFolder) } : {}),
          files: changedPlace ? files : files.filter((file) => file.from !== file.to),
        });
      }
      const report: FileMoveReport = {
        moved: moved.slice(0, MOVE_LIST_LIMIT),
        movedCount: moved.length,
        notMoved: notMoved.slice(0, MOVE_LIST_LIMIT),
        notMovedCount: notMoved.length,
        unread: sent.filter((id) => !after.has(id)),
        notSent,
        sharedPaths: sharedPaths([...after.values()]),
        ...(stopped ? { stopped } : {}),
        ...(library
          ? { leftOut: scope.leftOut.slice(0, MOVE_LIST_LIMIT), leftOutCount: scope.leftOut.length, remaining: scope.remaining }
          : {}),
      };
      return formatter.formatFileMoves(report, args.response_format);
    },
  );

  // -- grimmory_find_path_collisions -----------------------------------------

  server.registerTool(
    'grimmory_find_path_collisions',
    {
      title: 'Find path collisions',
      description:
        'Go through the books of a library, or of every library this account can see, and list the paths that ' +
        'files of several books point at now, and the paths they would meet at after their next metadata change ' +
        'with "Auto-Move Files on Metadata Update" on, where Grimmory would replace one book\'s file with ' +
        "another's. For each it names the naming pattern's values the books have in common, so that they can be " +
        'told apart, for example by year or edition. Paths that differ only in case or accent encoding are marked: ' +
        'many file systems and shares treat them as one. Books kept as a folder, and patterns with parts this ' +
        "server cannot resolve, are listed as not predicted. It reads Grimmory's full book list, with every file, " +
        'in one request.',
      inputSchema: FindPathCollisionsInputSchema,
      outputSchema: FindPathCollisionsOutputSchema,
      annotations: READ_ONLY,
    },
    async (args, ctx) => {
      const signal = ctx.mcpReq.signal;
      const progress = new Progress(ctx, 3);
      const settings = await client.get<AppSettingsSubset>('settings', undefined, { signal });
      if (!settings.success) return failure(formatter, settings);
      const libraries = await client.get<Library[]>('libraries', undefined, { signal });
      if (!libraries.success) return failure(formatter, libraries);
      const chosen = asArray(libraries.data).filter(
        (library): library is Library & { id: number } => library.id !== undefined && (args.libraryId ?? library.id) === library.id,
      );
      if (args.libraryId !== undefined && chosen.length === 0) {
        return formatter.formatError(`Library ${args.libraryId} was not found, or this account cannot see it.`);
      }
      progress.step('Read the naming patterns');
      const list = await readFullList(client, signal);
      if (!list.success) return failure(formatter, list);
      progress.step('Read the book list');

      const patterns = new Map(
        chosen.map((library) => [library.id, effectivePattern(library.fileNamingPattern, settings.data?.uploadPattern)]),
      );
      const books = asArray(list.data).filter((book) => book.libraryId !== undefined && patterns.has(book.libraryId));
      const found = findPathCollisions(books, (book) => patterns.get(book.libraryId!)!.pattern);
      progress.step('Compared the paths');
      const move = settings.data?.metadataPersistenceSettings?.moveFilesToLibraryPattern;
      return formatter.formatPathCollisions(
        {
          autoMove: typeof move === 'boolean' ? move : undefined,
          libraries: chosen.map((library) => ({
            libraryId: library.id,
            name: library.name,
            pattern: patterns.get(library.id)!.pattern,
            patternSource: patterns.get(library.id)!.source,
          })),
          books: books.length,
          ...found,
        },
        args.response_format,
      );
    },
  );
}
