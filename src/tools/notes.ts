// ============================================================================
// Grimmory MCP Server — Note Tools
// ============================================================================
//
// These are Grimmory's older book notes (title and text, stored per book).
// Notes made in Grimmory's reader are anchored to a text position and appear
// in grimmory_get_notebook instead.

import type { GrimmoryClient } from '../services/grimmory-client.js';
import { apiPath } from '../services/grimmory-client.js';
import type { ResponseFormatter } from '../services/response-formatter.js';
import { CreateBookNoteInputSchema, DeleteNoteInputSchema, ListNotesInputSchema } from '../schemas/index.js';
import { CreateNoteOutputSchema, DeleteNoteOutputSchema, ListNotesOutputSchema } from '../schemas/output.js';
import type { Book, BookNote } from '../types.js';
import { asArray, failure, READ_ONLY, readBookFirst, RETRY_NOTE, type ToolServer, writeHints } from './common.js';

/**
 * Register all note-related tools on the MCP server.
 */
export function registerNotesTools(server: ToolServer, client: GrimmoryClient, formatter: ResponseFormatter): void {
  // -- grimmory_list_notes ---------------------------------------------------

  server.registerTool(
    'grimmory_list_notes',
    {
      description:
        "List this account's book notes (title and text) on one book. Notes and highlights made in Grimmory's " +
        'reader are not included: use grimmory_get_notebook for those.',
      inputSchema: ListNotesInputSchema,
      outputSchema: ListNotesOutputSchema,
      annotations: READ_ONLY,
    },
    async (args, ctx) => {
      const result = await client.get<BookNote[]>(apiPath`book-notes/book/${args.bookId}`, undefined, {
        signal: ctx.mcpReq.signal,
      });
      if (!result.success) return failure(formatter, result, { notFound: `No book with ID ${args.bookId}` });
      const notes = asArray(result.data);
      if (notes.length === 0) {
        // Grimmory answers an empty list for a book that does not exist, too.
        const book = await client.get<Book>(apiPath`books/${args.bookId}`, undefined, { signal: ctx.mcpReq.signal });
        if (!book.success && (book.status === 404 || book.status === 403)) {
          return failure(formatter, book, {
            notFound: `No book with ID ${args.bookId}`,
            forbidden: `Book ${args.bookId} is not visible to this account`,
          });
        }
      }
      return formatter.formatNoteList(notes, args.response_format, args.bookId);
    },
  );

  // -- grimmory_create_note --------------------------------------------------

  server.registerTool(
    'grimmory_create_note',
    {
      description:
        'Add a book note with optional title. It is a note on the whole book, not on a text position, and ' +
        `does not appear in grimmory_get_notebook. ${RETRY_NOTE}`,
      inputSchema: CreateBookNoteInputSchema,
      outputSchema: CreateNoteOutputSchema,
      annotations: writeHints({ destructive: false, idempotent: false }),
    },
    async (args, ctx) => {
      const read = await readBookFirst(client, formatter, args.bookId, ctx.mcpReq.signal);
      if (!read.ok) return read.response;
      const body: { bookId: number; content: string; title?: string } = { bookId: args.bookId, content: args.content };
      if (args.title !== undefined) body.title = args.title;
      const result = await client.post<BookNote>('book-notes', body, { signal: ctx.mcpReq.signal });
      if (!result.success) return failure(formatter, result, { notFound: `No book with ID ${args.bookId}` });
      return formatter.formatNote(result.data, args.response_format);
    },
  );

  // -- grimmory_delete_note --------------------------------------------------

  server.registerTool(
    'grimmory_delete_note',
    {
      description: `Delete one of this account's book notes. This cannot be undone. ${RETRY_NOTE}`,
      inputSchema: DeleteNoteInputSchema,
      outputSchema: DeleteNoteOutputSchema,
      annotations: writeHints({ destructive: true, idempotent: true }),
    },
    async (args, ctx) => {
      const result = await client.delete<void>(apiPath`book-notes/${args.noteId}`, undefined, { signal: ctx.mcpReq.signal });
      if (!result.success) {
        return failure(formatter, result, { notFound: `No note with ID ${args.noteId} belongs to this account` });
      }
      return formatter.message(`Deleted note ${args.noteId}.`, args.response_format, { noteId: args.noteId });
    },
  );
}
