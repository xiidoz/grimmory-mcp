// ============================================================================
// Grimmory MCP Server — File Tools
// ============================================================================

import { MOVE_BATCH_SIZE } from '../constants.js';
import type { ApiResponse, GrimmoryClient } from '../services/grimmory-client.js';
import {
  bookTitle,
  PATTERN_SOURCES,
  type FileMoveReport,
  type FilePreview,
  type ResponseFormatter,
} from '../services/response-formatter.js';
import { FindPathCollisionsInputSchema, MoveFilesInputSchema, PreviewFileMovesInputSchema } from '../schemas/index.js';
import { changedMetadata, effectivePattern, pathsInCommon, planBookMoves, type BookMoves, type PatternSource } from '../naming-pattern.js';
import type { AppSettingsSubset, Book, Library } from '../types.js';
import { andList } from '../utils.js';
import {
  asArray,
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
        "Move the files of up to 50 books to their library's naming pattern now, as Grimmory's Organize Files " +
        "does, or into another library or library folder under that library's pattern. Grimmory moves them " +
        'whether "Auto-Move Files on Metadata Update" is on or off, takes each book\'s other files and sidecar ' +
        'files along, and deletes folders left empty; a book without files only changes library. A book moved ' +
        "into another library follows that library's settings from then on. Grimmory replaces a file already at " +
        'a new path, so this tool first works out where every file would go, and refuses a move onto the file of ' +
        'another book in the target folder, or onto the new path of another book of the call. ' +
        `${CONFIRM_NOTE} Afterwards it reads the books again and lists the files that moved, and the books ` +
        'Grimmory did not move. grimmory_preview_file_moves shows where files go after a metadata change. ' +
        RETRY_NOTE,
      inputSchema: MoveFilesInputSchema,
      annotations: writeHints({ destructive: true, idempotent: true }),
      // Grimmory checks Manage Library; its web app offers Organize Files to accounts with Move/Organize Files.
      permission: ['canManageLibrary', 'canMoveOrganizeFiles'],
    },
    async (args, ctx) => {
      const signal = ctx.mcpReq.signal;
      const confirm = confirmation(formatter, 'grimmory_move_files', args);
      if (confirm.refusal) return confirm.refusal;
      const refuse = (reason: string) => formatter.formatError(`${reason} Nothing was moved.`);

      const progress = new Progress(ctx, args.bookIds.length + 2);
      // The settings response holds secrets for admins: only the default naming pattern is read.
      const settings = await client.get<AppSettingsSubset>('settings', undefined, { signal });
      if (!settings.success) return failure(formatter, settings);
      const listed = await client.get<Library[]>('libraries', undefined, { signal });
      if (!listed.success) return failure(formatter, listed);
      const libraries = asArray(listed.data).filter((library): library is KnownLibrary => library.id !== undefined);
      progress.step('Read the libraries and their naming patterns');

      let target: { library: KnownLibrary; folder?: Folder } | undefined;
      if (args.targetFolderId !== undefined) {
        const library = libraries.find((candidate) => folderOf(candidate, args.targetFolderId) !== undefined);
        if (!library) {
          return refuse(
            `Folder ${args.targetFolderId} is not a folder of a library this account can see; grimmory_get_library lists the folders of a library.`,
          );
        }
        if (args.targetLibraryId !== undefined && args.targetLibraryId !== library.id) {
          return refuse(`Folder ${args.targetFolderId} belongs to library ${library.id} (${place(library, undefined)}), not to library ${args.targetLibraryId}.`);
        }
        target = { library, folder: folderOf(library, args.targetFolderId) };
      } else if (args.targetLibraryId !== undefined) {
        const library = libraries.find((candidate) => candidate.id === args.targetLibraryId);
        if (!library) return refuse(`Library ${args.targetLibraryId} was not found, or this account cannot see it.`);
        target = { library };
      }

      const { books, missing, failed } = await readBooks(client, args.bookIds, signal, progress);
      if (failed) return failure(formatter, failed);
      if (missing.length > 0) {
        return refuse(
          missing.length === 1
            ? `Book ${missing[0]} was not found, or is not in a library assigned to this account.`
            : `Books ${andList(missing)} were not found, or are not in a library assigned to this account.`,
        );
      }

      const uploadPattern = settings.data?.uploadPattern;
      const planned: PlannedMove[] = [];
      for (const book of books as (Book & { id: number })[]) {
        const from = libraries.find((library) => library.id === book.libraryId);
        if (!from) return refuse(`The library of book ${book.id} could not be read.`);
        const fromFolder = folderOf(from, book.libraryPath?.id ?? (from.paths?.length === 1 ? from.paths[0]!.id : undefined));
        const library = target?.library ?? from;
        // Without a folder, Grimmory takes the library's first one, also for a book in another of its folders: a book
        // that stays in its library is given its own.
        const folder = target?.folder ?? (library.id === from.id ? fromFolder : folderOf(library, library.paths?.[0]?.id));
        if (!folder) {
          return refuse(
            library.id === from.id
              ? `Grimmory does not say which folder of library ${library.id} book ${book.id} is in; give targetFolderId.`
              : `Library ${library.id} (${place(library, undefined)}) has no folder.`,
          );
        }
        const elsewhere = folder.id !== fromFolder?.id;
        const { pattern, source } = effectivePattern(library.fileNamingPattern, uploadPattern);
        const hasFiles = [book.primaryFile, ...(book.alternativeFormats ?? []), ...(book.supplementaryFiles ?? [])].some(Boolean);
        planned.push({
          book,
          title: bookTitle(book),
          from,
          fromFolder,
          library,
          folder,
          elsewhere,
          pattern,
          patternSource: source,
          plan: hasFiles ? planBookMoves(book, changedMetadata(book.metadata), pattern, { elsewhere }) : undefined,
        });
      }

      const moving = planned.filter(changes);
      const inPlace = planned.filter((move) => !changes(move));
      if (moving.length === 0) {
        return formatter.text(
          `Nothing to move: every file of ${books.length === 1 ? 'this book' : `these ${books.length} books`} is already where the naming pattern puts it.`,
        );
      }

      const check = await checkPaths(
        client,
        signal,
        moving
          .filter((move) => move.plan !== undefined)
          .map((move) => ({
            book: move.book,
            metadata: changedMetadata(move.book.metadata),
            ...(move.elsewhere ? { target: { libraryId: move.library.id, root: folderRoot(move.folder.path) } } : {}),
          })),
        uploadPattern,
        progress,
      );
      const refusal = pathRefusal(formatter, check, 'move');
      if (refusal) return refusal;

      if (!confirm.confirmed) {
        const patterns = [...new Map(moving.map((move) => [move.library.id, move])).values()].map(
          (move) => `Naming pattern of ${place(move.library, undefined)}: \`${move.pattern}\` (${PATTERN_SOURCES[move.patternSource]}).`,
        );
        const notes = [
          patterns.join('\n'),
          inPlace.length > 0
            ? `Already where the pattern puts them, and left alone: ${andList(inPlace.map((move) => `book ${move.book.id} "${move.title}"`))}.`
            : undefined,
          pathRiskNote(check, 'move'),
          moving.some((move) => move.library.id !== move.from.id)
            ? "A book moved into another library follows that library's settings from then on, and accounts that do " +
              'not see that library no longer see the book.'
            : undefined,
        ];
        return confirm.preview({
          change: `This would move the files of ${count(moving.length, 'book')} to the naming pattern of ${target ? `library ${place(target.library, undefined)}` : 'their library'}.`,
          items: moving.flatMap(previewLines),
          note: notes.filter(Boolean).join('\n\n'),
        });
      }

      // Grimmory moves the books of a request one after another and answers only when it has done them all.
      const moves = moving.map((move) => ({ bookId: move.book.id, targetLibraryId: move.library.id, targetLibraryPathId: move.folder.id }));
      if (progress.total !== undefined) progress.total += Math.ceil(moves.length / MOVE_BATCH_SIZE) + moves.length;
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

      const reread = await readBooks(client, sent, signal, progress);
      const after = new Map(reread.books.map((book) => [book.id, book]));
      const report: FileMoveReport = {
        moved: [],
        notMoved: [],
        unread: sent.filter((id) => !after.has(id)),
        notSent,
        sharedPaths: sharedPaths(reread.books),
        ...(stopped ? { stopped } : {}),
      };
      for (const move of moving) {
        const now = after.get(move.book.id);
        if (!now) continue;
        const files = filePaths(move.book, now);
        const nowLibrary = libraries.find((library) => library.id === now.libraryId) ?? move.library;
        const nowFolder = folderOf(nowLibrary, now.libraryPath?.id);
        const changedPlace = now.libraryId !== move.from.id || (nowFolder !== undefined && nowFolder.id !== move.fromFolder?.id);
        if (!changedPlace && files.every((file) => file.from === file.to)) {
          if (!unsure.has(move.book.id)) report.notMoved.push({ bookId: move.book.id, title: move.title });
          continue;
        }
        report.moved.push({
          bookId: move.book.id,
          title: move.title,
          ...(changedPlace ? { from: place(move.from, move.fromFolder), to: place(nowLibrary, nowFolder) } : {}),
          files: changedPlace ? files : files.filter((file) => file.from !== file.to),
        });
      }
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
      // Grimmory's web app reads the same list: unlike the paged one, it holds every file of each book.
      const list = await client.get<Book[]>(
        'books',
        { stripForListView: false },
        { signal, timeoutMs: client.config.longTimeoutMs },
      );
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
