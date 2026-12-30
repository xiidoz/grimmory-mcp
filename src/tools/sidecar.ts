// ============================================================================
// Grimmory MCP Server — Sidecar Tools
// ============================================================================
//
// A sidecar is a JSON file Grimmory keeps next to a book file with the book's
// metadata, so it survives a rescan or a move to another Grimmory.

import type { GrimmoryClient } from '../services/grimmory-client.js';
import { apiPath } from '../services/grimmory-client.js';
import type { Extras, ResponseFormatter } from '../services/response-formatter.js';
import {
  BulkExportSidecarInputSchema,
  BulkImportSidecarInputSchema,
  ExportSidecarInputSchema,
  GetSidecarContentInputSchema,
  GetSidecarStatusInputSchema,
  ImportSidecarInputSchema,
} from '../schemas/index.js';
import {
  BulkExportSidecarOutputSchema,
  BulkImportSidecarOutputSchema,
  ExportSidecarOutputSchema,
  GetSidecarOutputSchema,
  GetSidecarStatusOutputSchema,
  ImportSidecarOutputSchema,
} from '../schemas/output.js';
import type { AppSettingsSubset, Book, BrowsePage, Library, SidecarMetadata } from '../types.js';
import { mapWithLimit } from '../utils.js';
import {
  asArray,
  AUTO_MOVE_NOTE,
  checkFileSettings,
  CONFIRM_NOTE,
  confirmation,
  confirmWhenNote,
  count,
  countBooks,
  failure,
  fileMoves,
  listBooks,
  movesExtras,
  PREVIEW_MOVES_NOTE,
  Progress,
  READ_ONLY,
  readBookFirst,
  readBooks,
  RETRY_NOTE,
  type ToolServer,
  unlistedMovesExtras,
  writeHints,
} from './common.js';
import {
  checkMetadataChanges,
  type MetadataChange,
  type MoveSettings,
  PAGE_SIZE,
  PATH_CHECK_NOTE,
  type PathCheck,
  PATH_RISK,
  pathRefusal,
  pathRiskNote,
  sidecarChange,
} from './path-check.js';

const SIDECAR_SETTING = '"Enable Sidecar JSON", under "Sidecar JSON Files" in the Metadata Persistence settings';

/**
 * Register all sidecar-related tools on the MCP server.
 */
export function registerSidecarTools(server: ToolServer, client: GrimmoryClient, formatter: ResponseFormatter): void {
  const bookHints = (bookId: number) => ({ notFound: `No book with ID ${bookId}, or it has no sidecar file` });

  /** Read the library first, so a library-wide run names it and refuses one the account cannot see. */
  const checkLibrary = async (libraryId: number, signal: AbortSignal) => {
    const library = await client.get<Library>(apiPath`libraries/${libraryId}`, undefined, { signal });
    if (library.success) return { ok: true as const, name: library.data?.name ?? `Library ${libraryId}` };
    return {
      ok: false as const,
      response: failure(formatter, library, {
        notFound: `No library with ID ${libraryId}`,
        forbidden: `Library ${libraryId} is not assigned to this account`,
      }),
    };
  };

  /** "Reading" (13 books), for a preview. */
  const libraryWithCount = async (libraryId: number, name: string, signal: AbortSignal) => {
    const books = await countBooks(client, signal, `library:${libraryId}`);
    return `"${name}"${books === undefined ? '' : ` (${count(books, 'book')})`}`;
  };

  /**
   * Grimmory writes sidecar files only while they are turned on, and answers an
   * export with success either way. Refuse instead of reporting work not done.
   * Like Grimmory, read a missing setting (null on a fresh install) as off.
   */
  const sidecarsOff = async (signal: AbortSignal): Promise<string | null> => {
    const settings = await client.get<AppSettingsSubset>('settings', undefined, { signal });
    if (!settings.success) return null;
    if (settings.data?.metadataPersistenceSettings?.sidecarSettings?.enabled === true) return null;
    return `Sidecar files are turned off in Grimmory, so it would write nothing. Nothing was changed. Turn on ${SIDECAR_SETTING}.`;
  };

  /**
   * The metadata changes of importing these books' sidecar files, for the check of the new paths; books without a
   * sidecar file change nothing. The reason when a file could not be read.
   */
  const sidecarChanges = async (books: readonly Book[], signal: AbortSignal, progress?: Progress) => {
    const reads = await mapWithLimit(books, 5, async (book) => {
      const read = await client.get<SidecarMetadata>(apiPath`books/${book.id!}/sidecar`, undefined, { signal });
      progress?.step(`Read the sidecar file of book ${book.id}`);
      return read;
    });
    const changes: MetadataChange[] = [];
    for (const [index, read] of reads.entries()) {
      const book = books[index]!;
      if (!read.success) {
        if (read.kind === 'http' && read.status === 404) continue;
        return `the sidecar file of book ${book.id} could not be read (${read.error})`;
      }
      const change = sidecarChange(read.data);
      if (change) changes.push({ book, change, keepLocked: true });
    }
    return changes;
  };

  /**
   * The check of importing the sidecar files of every book in a library: lists the books, reads their sidecar files,
   * and reads in full the books that have one. How many books there are is known only once they are listed, so the
   * progress has no total.
   */
  const checkLibraryImport = async (libraryId: number, files: MoveSettings, signal: AbortSignal, progress: Progress): Promise<PathCheck> => {
    const ids: number[] = [];
    for (let page = 0; ; page++) {
      // Sending `sort` makes Grimmory page in a defined order.
      const list = await client.get<BrowsePage<Book>>(
        'books/page',
        { page, size: PAGE_SIZE, sort: 'addedOn', facet: [`library:${libraryId}`] },
        { signal },
      );
      if (!list.success) return { kind: 'unchecked', reason: `the books of library ${libraryId} could not be listed (${list.error})` };
      progress.step(`Listed page ${page + 1} of the library`);
      for (const book of asArray(list.data?.content)) if (book.id !== undefined) ids.push(book.id);
      if (page + 1 >= (list.data?.page?.totalPages ?? 1)) break;
    }
    const changes = await sidecarChanges(ids.map((id) => ({ id })), signal, progress);
    if (typeof changes === 'string') return { kind: 'unchecked', reason: changes };
    const read = await readBooks(client, changes.map((change) => change.book.id!), signal, progress);
    if (read.failed || read.missing.length > 0) {
      return { kind: 'unchecked', reason: 'the books with sidecar files could not all be read' };
    }
    const full = new Map(read.books.map((book) => [book.id, book]));
    const withFiles = changes.map((change) => ({ ...change, book: full.get(change.book.id)! }));
    return checkMetadataChanges(client, signal, files, withFiles, progress);
  };

  /** The check of importing these books' sidecar files; clear while auto-move is off. */
  const checkImport = async (books: readonly Book[], files: MoveSettings, signal: AbortSignal, progress?: Progress): Promise<PathCheck> => {
    const changes = files.autoMove ? await sidecarChanges(books, signal, progress) : [];
    if (typeof changes === 'string') return { kind: 'unchecked', reason: changes };
    return checkMetadataChanges(client, signal, files, changes, progress);
  };

  // -- grimmory_get_sidecar --------------------------------------------------

  server.registerTool(
    'grimmory_get_sidecar',
    {
      description:
        "Read a book's sidecar file, the .metadata.json file that Grimmory keeps next to the book file: title, authors, " +
        'series, identifiers and other metadata, and when it was written. Use it to see what grimmory_import_sidecar would ' +
        "read into Grimmory. grimmory_get_sidecar_status tells whether the file differs from Grimmory's record, which " +
        'grimmory_get_book reads. A book without a readable sidecar file gives an error.',
      inputSchema: GetSidecarContentInputSchema,
      outputSchema: GetSidecarOutputSchema,
      annotations: READ_ONLY,
    },
    async (args, ctx) => {
      const result = await client.get<SidecarMetadata>(apiPath`books/${args.bookId}/sidecar`, undefined, {
        signal: ctx.mcpReq.signal,
      });
      if (!result.success) return failure(formatter, result, bookHints(args.bookId));
      if (result.data == null) return formatter.message(`Book ${args.bookId} has no sidecar file.`, args.response_format, { bookId: args.bookId, sidecar: null });
      return formatter.formatSidecarContent(result.data as Record<string, unknown>, args.response_format);
    },
  );

  // -- grimmory_get_sidecar_status -------------------------------------------

  server.registerTool(
    'grimmory_get_sidecar_status',
    {
      description:
        "Check whether a book's sidecar file matches its metadata in Grimmory, for example before exporting or importing " +
        "it. IN_SYNC: they match. OUTDATED: they differ and Grimmory's metadata is newer; grimmory_export_sidecar updates " +
        'the file. CONFLICT: they differ and the file is newer, or a date is missing; compare grimmory_get_sidecar with ' +
        'grimmory_get_book before choosing one. MISSING: no readable sidecar file. NOT_APPLICABLE: the book has no file. ' +
        'Only title, subtitle, publisher, description, ISBNs, language, page count and series are compared, so a book can ' +
        'be IN_SYNC with other authors or genres in the file.',
      inputSchema: GetSidecarStatusInputSchema,
      outputSchema: GetSidecarStatusOutputSchema,
      annotations: READ_ONLY,
    },
    async (args, ctx) => {
      const result = await client.get<Record<string, unknown>>(apiPath`books/${args.bookId}/sidecar/status`, undefined, {
        signal: ctx.mcpReq.signal,
      });
      if (!result.success) return failure(formatter, result, { notFound: `No book with ID ${args.bookId}` });
      return formatter.formatSidecarStatus(result.data ?? {}, args.response_format);
    },
  );

  // -- grimmory_export_sidecar -----------------------------------------------

  server.registerTool(
    'grimmory_export_sidecar',
    {
      description:
        "Write a book's metadata from Grimmory into its sidecar file next to the book file, replacing the file " +
        'that is there; Grimmory also writes the cover next to it when its settings say so. Refused while sidecar ' +
        `files are turned off in Grimmory. ${RETRY_NOTE}`,
      inputSchema: ExportSidecarInputSchema,
      outputSchema: ExportSidecarOutputSchema,
      annotations: writeHints({ destructive: true, idempotent: true }),
      permission: 'canEditMetadata',
    },
    async (args, ctx) => {
      const read = await readBookFirst(client, formatter, args.bookId, ctx.mcpReq.signal);
      if (!read.ok) return read.response;
      const off = await sidecarsOff(ctx.mcpReq.signal);
      if (off) return formatter.formatError(off);
      const result = await client.post<{ message?: string }>(apiPath`books/${args.bookId}/sidecar/export`, {}, {
        signal: ctx.mcpReq.signal,
      });
      if (!result.success) return failure(formatter, result, { notFound: `No book with ID ${args.bookId}` });

      // Grimmory answers success even when it could not write the file; it only logs why.
      const status = await client.get<{ status?: string }>(apiPath`books/${args.bookId}/sidecar/status`, undefined, {
        signal: ctx.mcpReq.signal,
      });
      const state = status.success ? status.data?.status : undefined;
      if (state === 'IN_SYNC') {
        return formatter.message(`Wrote the sidecar file of book ${args.bookId}.`, args.response_format, { bookId: args.bookId, status: state });
      }
      if (state === 'MISSING' || state === 'NOT_APPLICABLE') {
        return formatter.formatError(
          `Grimmory accepted the export but wrote no sidecar file for book ${args.bookId} (status ${state}): the ` +
            'book file may be missing or its folder not writable. Grimmory only logs why.',
        );
      }
      return formatter.message(
        `Asked Grimmory to write the sidecar file of book ${args.bookId}` +
          (state ? `; its sidecar status is now ${state}.` : '. Check it with grimmory_get_sidecar_status.'),
        args.response_format,
        { bookId: args.bookId, ...(state ? { status: state } : {}) },
      );
    },
  );

  // -- grimmory_import_sidecar -----------------------------------------------

  server.registerTool(
    'grimmory_import_sidecar',
    {
      description:
        "Read a book's sidecar file from disk into Grimmory, replacing the book's metadata with it (locked fields " +
        `stay). Depending on its settings, Grimmory then writes the metadata into the book file. ${AUTO_MOVE_NOTE} ` +
        'The answer lists every file that moved. Refused for a .cbr or .cb7 comic while "Write Metadata to CBX" is ' +
        `on: Grimmory would convert the file and could replace another file. ${PATH_CHECK_NOTE} ` +
        `${confirmWhenNote(`When ${PATH_RISK}`)} ${RETRY_NOTE}`,
      inputSchema: ImportSidecarInputSchema,
      outputSchema: ImportSidecarOutputSchema,
      annotations: writeHints({ destructive: true, idempotent: true }),
      permission: 'canEditMetadata',
    },
    async (args, ctx) => {
      const read = await readBookFirst(client, formatter, args.bookId, ctx.mcpReq.signal);
      if (!read.ok) return read.response;
      const before = read.book;
      const files = await checkFileSettings(client, ctx.mcpReq.signal, [before]);
      if (!files.ok) return formatter.formatError(files.refusal);
      // The sidecar file, then the pages of the library and the books the check reads.
      const paths = await checkImport([before], files, ctx.mcpReq.signal, new Progress(ctx, 1));
      const refusal = pathRefusal(formatter, paths);
      if (refusal) return refusal;
      const risk = pathRiskNote(paths);
      if (risk) {
        const confirm = confirmation(formatter, 'grimmory_import_sidecar', args);
        if (confirm.refusal) return confirm.refusal;
        if (!confirm.confirmed) {
          return confirm.preview({
            change: `This would read the sidecar file of book ${args.bookId} into Grimmory, replacing its metadata.`,
            note: risk,
          });
        }
      }
      const result = await client.post<{ message?: string }>(apiPath`books/${args.bookId}/sidecar/import`, {}, {
        signal: ctx.mcpReq.signal,
      });
      if (!result.success) return failure(formatter, result, bookHints(args.bookId));
      const imported = (extras?: Extras) =>
        formatter.message(result.data?.message ?? `Imported the sidecar file of book ${args.bookId}.`, args.response_format, { bookId: args.bookId }, extras);
      if (files.autoMove === false) return imported();
      const after = await client.get<Book>(apiPath`books/${args.bookId}`, undefined, { signal: ctx.mcpReq.signal });
      const books = after.success ? [{ ...after.data, id: args.bookId }] : [];
      return imported(movesExtras(files.autoMove, fileMoves([before], books), books, after.success ? [] : [args.bookId]));
    },
  );

  // -- grimmory_bulk_export_sidecar ------------------------------------------

  server.registerTool(
    'grimmory_bulk_export_sidecar',
    {
      description:
        'Write the sidecar file of every book in a library, replacing the files that are there. Refused while ' +
        `sidecar files are turned off in Grimmory. ${CONFIRM_NOTE} ${RETRY_NOTE}`,
      inputSchema: BulkExportSidecarInputSchema,
      outputSchema: BulkExportSidecarOutputSchema,
      annotations: writeHints({ destructive: true, idempotent: true }),
      permission: 'canEditMetadata',
    },
    async (args, ctx) => {
      const confirm = confirmation(formatter, 'grimmory_bulk_export_sidecar', args);
      if (confirm.refusal) return confirm.refusal;
      const library = await checkLibrary(args.libraryId, ctx.mcpReq.signal);
      if (!library.ok) return library.response;
      const off = await sidecarsOff(ctx.mcpReq.signal);
      if (off) return formatter.formatError(off);
      if (!confirm.confirmed) {
        const which = await libraryWithCount(args.libraryId, library.name, ctx.mcpReq.signal);
        return confirm.preview({
          change: `This would write the sidecar file of every book in ${which}, replacing the files that are there.`,
        });
      }
      const result = await client.post<{ message?: string; exported?: number }>(
        apiPath`libraries/${args.libraryId}/sidecar/export-all`,
        {},
        { signal: ctx.mcpReq.signal, timeoutMs: client.config.longTimeoutMs },
      );
      if (!result.success) return failure(formatter, result);
      const count = result.data?.exported;
      return formatter.message(
        `Asked Grimmory to write the sidecar files in "${library.name}"` +
          (count != null ? `; it went through ${count} book(s)` : '') +
          '. Grimmory skips a book whose file is missing or cannot be written and only logs why; check single ' +
          'books with grimmory_get_sidecar_status.',
        args.response_format,
        { libraryId: args.libraryId, ...(count != null ? { exported: count } : {}) },
      );
    },
  );

  // -- grimmory_bulk_import_sidecar ------------------------------------------

  server.registerTool(
    'grimmory_bulk_import_sidecar',
    {
      description:
        'Read the sidecar file of every book in a library into Grimmory, replacing their metadata. Runs as one long ' +
        'job in Grimmory, which goes on even if this call is cancelled. Depending on its settings, Grimmory then ' +
        `writes the metadata into the book files. ${AUTO_MOVE_NOTE} Refused for a library with .cbr or .cb7 comics ` +
        `while "Write Metadata to CBX" is on: Grimmory would rebuild them as .cbz files and could replace other ` +
        `files. ${PATH_CHECK_NOTE} ` +
        `To check, it reads every sidecar file of the library first. ${CONFIRM_NOTE} The preview says when ${PATH_RISK}. ` +
        RETRY_NOTE,
      inputSchema: BulkImportSidecarInputSchema,
      outputSchema: BulkImportSidecarOutputSchema,
      annotations: writeHints({ destructive: true, idempotent: true }),
      permission: 'canEditMetadata',
    },
    async (args, ctx) => {
      const confirm = confirmation(formatter, 'grimmory_bulk_import_sidecar', args);
      if (confirm.refusal) return confirm.refusal;
      const library = await checkLibrary(args.libraryId, ctx.mcpReq.signal);
      if (!library.ok) return library.response;
      // Grimmory writes into the book file of each book with a sidecar file; with "Write Metadata to CBX" on, the
      // library's comics are checked, and the account sees all of the library's books.
      const comics = () => listBooks(client, [`library:${args.libraryId}`, 'file_type:CBX'], ctx.mcpReq.signal);
      const files = await checkFileSettings(client, ctx.mcpReq.signal, comics);
      if (!files.ok) return formatter.formatError(files.refusal);
      const paths = files.autoMove
        ? await checkLibraryImport(args.libraryId, files, ctx.mcpReq.signal, new Progress(ctx))
        : await checkImport([], files, ctx.mcpReq.signal);
      const refusal = pathRefusal(formatter, paths);
      if (refusal) return refusal;
      if (!confirm.confirmed) {
        const which = await libraryWithCount(args.libraryId, library.name, ctx.mcpReq.signal);
        const note = [files.autoMove ? PREVIEW_MOVES_NOTE : undefined, pathRiskNote(paths)].filter(Boolean).join('\n\n');
        return confirm.preview({
          change: `This would read the sidecar file of every book in ${which} into Grimmory, replacing their metadata.`,
          ...(note ? { note } : {}),
        });
      }
      const result = await client.post<{ message?: string; imported?: number }>(
        apiPath`libraries/${args.libraryId}/sidecar/import-all`,
        {},
        { signal: ctx.mcpReq.signal, timeoutMs: client.config.longTimeoutMs },
      );
      if (!result.success) return failure(formatter, result);
      const count = result.data?.imported;
      return formatter.message(
        `Imported sidecar files in "${library.name}"${count != null ? `: ${count} book(s)` : ''}.`,
        args.response_format,
        { libraryId: args.libraryId, ...(count != null ? { imported: count } : {}) },
        unlistedMovesExtras(files.autoMove),
      );
    },
  );
}
