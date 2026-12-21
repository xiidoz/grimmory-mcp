// ============================================================================
// Grimmory MCP Server — Cover Tools
// ============================================================================

import { CONFIRM_ABOVE } from '../constants.js';
import type { BookFileType } from '../enums.js';
import { RegenerateCoversInputSchema, SetCoverInputSchema } from '../schemas/index.js';
import { RegenerateCoversOutputSchema, SetCoverOutputSchema } from '../schemas/output.js';
import { apiPath, type GrimmoryClient } from '../services/grimmory-client.js';
import { bookTitle, type ResponseFormatter } from '../services/response-formatter.js';
import type { AppSettingsSubset, Book, BookFile, FormatWriteSettings, Library } from '../types.js';
import {
  asArray,
  confirmation,
  confirmWhenNote,
  count,
  failure,
  isLarge,
  listBooks,
  readBookFirst,
  type FileWriteSettings,
  RETRY_NOTE,
  writeHints,
  type ToolServer,
} from './common.js';

/**
 * The formats whose files Grimmory v3.6.0 writes a new cover into, with their setting. It writes none into comics,
 * nor into formats it has no writer for, such as FB2 and MOBI.
 */
const COVER_WRITERS: Partial<Record<BookFileType, { setting: keyof FileWriteSettings; name: string }>> = {
  EPUB: { setting: 'epub', name: 'EPUB' },
  PDF: { setting: 'pdf', name: 'PDF' },
  AUDIOBOOK: { setting: 'audiobook', name: 'audio' },
};

/** Shown in a preview of many books; the rest are counted. */
const PREVIEW_BOOKS = 50;

const isAudio = (file: BookFile) => file.bookType === 'AUDIOBOOK';

/** A book's files in a book format: its primary file and other formats, without supplementary files. */
function bookFiles(book: Book): BookFile[] {
  return [book.primaryFile, ...asArray(book.alternativeFormats)].filter(
    (file): file is BookFile => file !== undefined && file.book !== false,
  );
}

/** The file with the lowest ID, as Grimmory picks among files of one format. */
function firstById(files: readonly BookFile[]): BookFile | undefined {
  return [...files].sort((a, b) => (a.id ?? Number.MAX_SAFE_INTEGER) - (b.id ?? Number.MAX_SAFE_INTEGER))[0];
}

/**
 * The file whose cover Grimmory takes or replaces, as BookCoverService picks it: for the audiobook cover the first
 * audio file; for the book cover the first file of the first format in the library's format priority, or else the
 * first of the book's other files.
 */
function coverFile(book: Book, audiobook: boolean, formatPriority: readonly BookFileType[]): BookFile | undefined {
  const files = bookFiles(book);
  if (audiobook) return firstById(files.filter(isAudio));
  const others = files.filter((file) => !isAudio(file));
  for (const format of formatPriority) {
    if (format === 'AUDIOBOOK') continue;
    const match = firstById(others.filter((file) => file.bookType === format));
    if (match) return match;
  }
  return firstById(others);
}

/** "EPUB files up to 50 MB". */
function formatLimit(name: string, format: FormatWriteSettings): string {
  return `${name} files${format.maxFileSizeInMb === undefined ? '' : ` up to ${format.maxFileSizeInMb} MB`}`;
}

/** "a", "a and b", "a, b and c". */
function joinWords(words: readonly string[]): string {
  return words.length <= 1 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

/** Whether Grimmory writes a new cover into this file, by its settings, in one sentence. */
export function coverWriteNote(file: BookFile | undefined, settings: FileWriteSettings | undefined): string {
  if (!file) return 'The book has no file to write the cover into.';
  const name = `"${file.fileName ?? `file ${file.id ?? '?'}`}"`;
  if (file.bookType === 'CBX') return `Grimmory writes no cover into comic files, so ${name} stays as it was.`;
  const writer = file.bookType === undefined ? undefined : COVER_WRITERS[file.bookType];
  if (!writer) return `Grimmory writes no cover into ${file.bookType ?? 'such'} files, so ${name} stays as it was.`;
  if (!settings) return `Whether Grimmory also writes it into ${name} is not known: its settings could not be read.`;
  const format = settings[writer.setting];
  if (!format?.enabled) {
    return `${name} stays as it was: writing into ${writer.name} files is off in Grimmory's Metadata Persistence settings.`;
  }
  const sizeMb = file.fileSizeKb === undefined ? undefined : Math.floor(file.fileSizeKb / 1024);
  if (!file.folderBased && sizeMb !== undefined && format.maxFileSizeInMb !== undefined && sizeMb > format.maxFileSizeInMb) {
    return (
      `${name} stays as it was: it is larger than the ${format.maxFileSizeInMb} MB limit for ${writer.name} files in ` +
      "Grimmory's Metadata Persistence settings."
    );
  }
  return `By its Metadata Persistence settings, Grimmory also writes it into ${name}, replacing the cover inside the file.`;
}

/** Which book files Grimmory writes generated covers into, by its settings, in one sentence. */
function bulkWriteNote(settings: FileWriteSettings | undefined): string {
  if (!settings) return 'Whether Grimmory also writes them into the book files is not known: its settings could not be read.';
  const formats = Object.values(COVER_WRITERS).flatMap((writer) => {
    const format = settings[writer.setting];
    return format?.enabled ? [formatLimit(writer.name, format)] : [];
  });
  if (formats.length === 0) return 'By its Metadata Persistence settings, Grimmory writes them into no book file.';
  return (
    `By its Metadata Persistence settings, Grimmory also writes them into ${joinWords(formats)}, replacing the ` +
    'covers inside them; never into comics.'
  );
}

/**
 * Register the tools that change book covers on the MCP server.
 */
export function registerCoverTools(server: ToolServer, client: GrimmoryClient, formatter: ResponseFormatter): void {
  /** Grimmory's settings for writing into book files, or undefined when they cannot be read. */
  const readWriteSettings = async (signal: AbortSignal): Promise<FileWriteSettings | undefined> => {
    const settings = await client.get<AppSettingsSubset>('settings', undefined, { signal });
    if (!settings.success) return undefined;
    return settings.data?.metadataPersistenceSettings?.saveToOriginalFile ?? undefined;
  };

  // -- grimmory_set_cover ----------------------------------------------------

  server.registerTool(
    'grimmory_set_cover',
    {
      title: 'Set a book cover',
      description:
        "Replace one book's cover with an image Grimmory downloads from a URL, such as the thumbnailUrl of a " +
        "result of grimmory_prospective_metadata; with the cover inside the book's file; or with an image Grimmory " +
        'generates from the title and authors. A book with audio files has an audiobook cover besides its book ' +
        'cover. Refused when the cover is locked. Depending on its settings, Grimmory also writes a cover from a ' +
        "URL, or a generated one, into the book's EPUB, PDF or audio file, replacing the cover inside it, so the " +
        'old one cannot be taken from the file again; never into comics. The answer says which file. ' +
        RETRY_NOTE,
      inputSchema: SetCoverInputSchema,
      outputSchema: SetCoverOutputSchema,
      annotations: writeHints({ destructive: true, idempotent: true, external: true }),
      permission: 'canEditMetadata',
    },
    async (args, ctx) => {
      const signal = ctx.mcpReq.signal;
      const read = await readBookFirst(client, formatter, args.bookId, signal);
      if (!read.ok) return read.response;
      const book = read.book;
      const files = bookFiles(book);
      const hasAudio = files.some(isAudio);
      const hasOther = files.some((file) => !isAudio(file));
      const audiobook = args.audiobook ?? (hasAudio && !hasOther);
      const cover = audiobook ? 'audiobook cover' : 'cover';
      const name = `"${bookTitle(book)}" (book ${args.bookId})`;
      const refuse = (reason: string) => formatter.formatError(`${reason} Nothing was changed.`);

      if (audiobook && !hasAudio) {
        return refuse(`${name} has no audio file, so it has no audiobook cover. Leave out audiobook to set its cover.`);
      }
      if (!audiobook && hasAudio && !hasOther) {
        return refuse(`${name} has only audio files: its cover is the audiobook cover. Leave out audiobook, or set it to true.`);
      }
      if (!audiobook && !hasOther && args.source === 'file') {
        return refuse(`${name} has no book file to take a cover from.`);
      }
      // Grimmory v3.6.0 sets a cover from a URL even when it is locked, so check the lock first.
      const lock = audiobook ? 'audiobookCoverLocked' : 'coverLocked';
      if (book.metadata?.[lock] === true) {
        return refuse(`The ${cover} of ${name} is locked. Unlock ${lock} with grimmory_toggle_field_locks first if it should change.`);
      }

      // Which file Grimmory takes the book cover from or writes it into depends on the library's format priority
      // when the book has files of several formats.
      const formats = new Set(files.filter((file) => !isAudio(file)).map((file) => file.bookType));
      let priority: BookFileType[] | undefined = [];
      if (!audiobook && formats.size > 1 && book.libraryId !== undefined) {
        const library = await client.get<Library>(apiPath`libraries/${book.libraryId}`, undefined, { signal });
        priority = library.success ? asArray(library.data?.formatPriority) : undefined;
      }
      const file = priority === undefined ? undefined : coverFile(book, audiobook, priority);
      const settings = args.source === 'file' ? undefined : await readWriteSettings(signal);

      let route: string;
      if (audiobook) {
        route =
          args.source === 'url'
            ? apiPath`books/${args.bookId}/metadata/audiobook-cover/from-url`
            : args.source === 'file'
              ? apiPath`books/${args.bookId}/regenerate-audiobook-cover`
              : apiPath`books/${args.bookId}/generate-custom-audiobook-cover`;
      } else {
        route =
          args.source === 'url'
            ? apiPath`books/${args.bookId}/metadata/cover/from-url`
            : args.source === 'file'
              ? apiPath`books/${args.bookId}/regenerate-cover`
              : apiPath`books/${args.bookId}/generate-custom-cover`;
      }
      const result = await client.post<void>(route, args.source === 'url' ? { url: args.url } : undefined, { signal });
      if (!result.success) return failure(formatter, result, { notFound: `No book with ID ${args.bookId}` });

      const unknownFile =
        priority === undefined ? `Which of its files Grimmory uses is not known: library ${book.libraryId} could not be read.` : undefined;
      const done = { bookId: args.bookId, cover: audiobook ? 'audiobook' : 'book', source: args.source };
      if (args.source === 'file') {
        const from = file?.fileName ? `the cover inside "${file.fileName}"` : 'the cover inside its file';
        return formatter.message(`Set the ${cover} of ${name} from ${from}. No file was changed.`, args.response_format, done);
      }
      const how = args.source === 'url' ? `from ${args.url}` : 'with one Grimmory generated from its title and authors';
      return formatter.message(`Set the ${cover} of ${name} ${how}. ${unknownFile ?? coverWriteNote(file, settings)}`, args.response_format, done);
    },
  );

  // -- grimmory_regenerate_covers --------------------------------------------

  server.registerTool(
    'grimmory_regenerate_covers',
    {
      title: 'Regenerate covers',
      description:
        "Replace the covers of up to 500 books, or of a library's books, with the covers inside their files or " +
        'with images Grimmory generates from their titles and authors, both the book and the audiobook cover where ' +
        'a book has them. Grimmory works through them in the background and skips locked covers. Depending on its ' +
        'settings, it also writes generated covers into the EPUB, PDF and audio files, replacing the covers inside ' +
        `them; never into comics. ${confirmWhenNote(`With more than ${CONFIRM_ABOVE} books, or a library`)} ` +
        'grimmory_set_cover sets one cover, also from a URL. ' +
        RETRY_NOTE,
      inputSchema: RegenerateCoversInputSchema,
      outputSchema: RegenerateCoversOutputSchema,
      annotations: writeHints({ destructive: true, idempotent: true }),
      permission: 'canBulkRegenerateCover',
    },
    async (args, ctx) => {
      const signal = ctx.mcpReq.signal;
      const confirm = confirmation(formatter, 'grimmory_regenerate_covers', args);
      if (confirm.refusal) return confirm.refusal;

      let books: Book[];
      let missing: number[] = [];
      let where = '';
      if (args.libraryId !== undefined) {
        const library = await client.get<Library>(apiPath`libraries/${args.libraryId}`, undefined, { signal });
        if (!library.success) {
          return failure(formatter, library, {
            notFound: `No library with ID ${args.libraryId}`,
            forbidden: `Library ${args.libraryId} is not assigned to this account`,
          });
        }
        const listed = await listBooks(client, [`library:${args.libraryId}`], signal);
        if (!listed) return formatter.formatError(`The books of library ${args.libraryId} could not be listed; nothing was started.`);
        books = listed;
        where = ` in "${library.data?.name ?? `Library ${args.libraryId}`}"`;
      } else {
        const ids = args.bookIds ?? [];
        // Grimmory's bulk routes take any ID; reading the books first leaves out those the account cannot see.
        const result = await client.get<Book[]>('books/batch', { ids }, { signal });
        if (!result.success) return failure(formatter, result);
        books = asArray(result.data);
        const found = new Set(books.map((book) => book.id));
        missing = ids.filter((id) => !found.has(id));
      }
      const ids = books.flatMap((book) => (book.id === undefined ? [] : [book.id]));
      const missingNote = missing.length > 0 ? `Not found, or not visible to this account: IDs ${missing.join(', ')}.` : undefined;
      if (ids.length === 0) {
        return formatter.formatError(
          args.libraryId !== undefined
            ? `Library ${args.libraryId} has no books; nothing was started.`
            : `${missingNote ?? 'No books were given.'} Nothing was started.`,
        );
      }

      const settings = args.source === 'generated' ? await readWriteSettings(signal) : undefined;
      const files = args.source === 'file' ? 'Grimmory changes no file.' : bulkWriteNote(settings);
      const what =
        args.source === 'file'
          ? `regenerate the covers of ${count(ids.length, 'book')}${where} from their files`
          : `replace the covers of ${count(ids.length, 'book')}${where} with generated ones`;
      if (!confirm.confirmed && (args.libraryId !== undefined || isLarge(ids))) {
        const shown = args.libraryId !== undefined ? [] : books.slice(0, PREVIEW_BOOKS).map((book) => `"${bookTitle(book)}" (${book.id})`);
        if (args.libraryId === undefined && books.length > PREVIEW_BOOKS) shown.push(`and ${books.length - PREVIEW_BOOKS} more`);
        return confirm.preview({
          change: `This would ${what}. Grimmory skips locked covers.`,
          ...(shown.length > 0 ? { items: shown } : {}),
          note: [files, missingNote].filter(Boolean).join(' '),
        });
      }

      const route = args.source === 'file' ? 'books/bulk-regenerate-covers' : 'books/bulk-generate-custom-covers';
      const result = await client.post<void>(route, { bookIds: ids }, { signal });
      if (!result.success) return failure(formatter, result);
      return formatter.message(
        [`Grimmory started to ${what}. It works through them in the background and skips locked covers.`, files, missingNote]
          .filter(Boolean)
          .join(' '),
        args.response_format,
        { bookIds: ids, ...(missing.length > 0 ? { missing } : {}) },
      );
    },
  );
}
