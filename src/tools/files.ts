// ============================================================================
// Grimmory MCP Server — File Tools
// ============================================================================

import type { GrimmoryClient } from '../services/grimmory-client.js';
import { bookTitle, type FilePreview, type ResponseFormatter } from '../services/response-formatter.js';
import { FindPathCollisionsInputSchema, PreviewFileMovesInputSchema } from '../schemas/index.js';
import { effectivePattern, pathsInCommon, planBookMoves } from '../naming-pattern.js';
import type { AppSettingsSubset, Book, Library } from '../types.js';
import { asArray, failure, Progress, READ_ONLY, readBooks, type ToolServer } from './common.js';
import { findPathCollisions, metadataAfter, storedAuthorNames } from './path-check.js';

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

  // -- grimmory_find_path_collisions -----------------------------------------

  server.registerTool(
    'grimmory_find_path_collisions',
    {
      title: 'Find path collisions',
      description:
        'Go through the books of a library, or of every library this account can see, and list the paths that ' +
        'files of several books point at now, and the paths they would meet at after their next metadata change ' +
        'with "Auto-Move Files on Metadata Update" on, where Grimmory v3.6.0 would replace one book\'s file with ' +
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
