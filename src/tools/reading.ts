// ============================================================================
// Grimmory MCP Server — Reading State Tools
// ============================================================================

import type { GrimmoryClient } from '../services/grimmory-client.js';
import type { ResponseFormatter } from '../services/response-formatter.js';
import { bookTitle } from '../services/response-formatter.js';
import {
  UpdateProgressInputSchema,
  UpdateRatingInputSchema,
  UpdateReadStatusInputSchema,
} from '../schemas/index.js';
import { UpdateProgressOutputSchema, UpdateRatingOutputSchema, UpdateReadStatusOutputSchema } from '../schemas/output.js';
import type {
  BookStatusUpdateResponse,
  PersonalRatingUpdateResponse,
  ReadProgressRequest,
} from '../types.js';
import { asArray, failure, readBookFirst, RETRY_NOTE, type ToolServer, writeHints } from './common.js';

/**
 * Register all reading-related tools on the MCP server.
 */
export function registerReadingTools(server: ToolServer, client: GrimmoryClient, formatter: ResponseFormatter): void {
  // -- grimmory_update_read_status -------------------------------------------

  server.registerTool(
    'grimmory_update_read_status',
    {
      description:
        "Set this account's read status of a book. READ sets the finish date to now, also when the book is " +
        `already READ; every other status clears the finish date. UNSET clears the status. ${RETRY_NOTE}`,
      inputSchema: UpdateReadStatusInputSchema,
      outputSchema: UpdateReadStatusOutputSchema,
      annotations: writeHints({ destructive: true, idempotent: false }),
    },
    async (args, ctx) => {
      const read = await readBookFirst(client, formatter, args.bookId, ctx.mcpReq.signal);
      if (!read.ok) return read.response;
      const result = await client.post<BookStatusUpdateResponse[]>(
        'books/status',
        { bookIds: [args.bookId], status: args.status },
        { signal: ctx.mcpReq.signal },
      );
      if (!result.success) return failure(formatter, result);
      const update: Pick<BookStatusUpdateResponse, 'bookId' | 'readStatus'> & Partial<BookStatusUpdateResponse> =
        asArray(result.data).find((entry) => entry.bookId === args.bookId) ??
        asArray(result.data)[0] ?? { bookId: args.bookId, readStatus: args.status };
      return formatter.format(update, args.response_format, {
        markdown: (u) =>
          `Read status of book ${u.bookId} is now ${u.readStatus ?? 'cleared'}` +
          `${u.dateFinished ? `, finished ${u.dateFinished}` : ''}.`,
      });
    },
  );

  // -- grimmory_update_rating ------------------------------------------------

  server.registerTool(
    'grimmory_update_rating',
    {
      description:
        "Set this account's personal rating of a book, a whole number from 1 to 10, replacing the rating that is there. " +
        'Use it when the user rates a book; for an opinion in words use grimmory_create_note, and for reading status or ' +
        'progress grimmory_update_read_status or grimmory_update_progress. It cannot remove a rating. A book that does ' +
        `not exist, or that this account cannot see, is refused. ${RETRY_NOTE}`,
      inputSchema: UpdateRatingInputSchema,
      outputSchema: UpdateRatingOutputSchema,
      annotations: writeHints({ destructive: true, idempotent: true }),
    },
    async (args, ctx) => {
      const read = await readBookFirst(client, formatter, args.bookId, ctx.mcpReq.signal);
      if (!read.ok) return read.response;
      const result = await client.put<PersonalRatingUpdateResponse[]>(
        'books/personal-rating',
        { ids: [args.bookId], rating: args.rating },
        { signal: ctx.mcpReq.signal },
      );
      if (!result.success) return failure(formatter, result);
      const update = asArray(result.data).find((entry) => entry.bookId === args.bookId) ?? asArray(result.data)[0];
      return formatter.format(update ?? { bookId: args.bookId, personalRating: args.rating }, args.response_format, {
        markdown: (u) => `Personal rating of book ${u.bookId} is now ${u.personalRating}/10.`,
      });
    },
  );

  // -- grimmory_update_progress ------------------------------------------------

  server.registerTool(
    'grimmory_update_progress',
    {
      description:
        "Set this account's reading progress of a book in percent, on the book's primary file. Grimmory derives " +
        'the status from it: 99.5% or more sets READ; more than 0.1% sets READING and replaces any other status, ' +
        'READ included; less keeps the status or sets UNREAD. The stored position (page, chapter or time) is ' +
        "cleared: Grimmory's ebook reader reopens at the percentage, but its PDF and comic readers open at page 1 " +
        'and audiobooks at the start. If the account syncs with Hardcover or KOReader, Grimmory passes the ' +
        `progress on. ${RETRY_NOTE}`,
      inputSchema: UpdateProgressInputSchema,
      outputSchema: UpdateProgressOutputSchema,
      annotations: writeHints({ destructive: true, idempotent: true, external: true }),
    },
    async (args, ctx) => {
      // The progress is stored per file; take the file from the same book.
      const read = await readBookFirst(client, formatter, args.bookId, ctx.mcpReq.signal);
      if (!read.ok) return read.response;
      const fileId = read.book.primaryFile?.id;
      if (fileId == null) {
        return formatter.formatError(`Book ${args.bookId} has no file, so it has no reading progress to set.`);
      }
      const body: ReadProgressRequest = {
        bookId: args.bookId,
        fileProgress: { bookFileId: fileId, progressPercent: args.progress },
      };
      const result = await client.post<void>('books/progress', body, { signal: ctx.mcpReq.signal });
      if (!result.success) return failure(formatter, result);
      return formatter.message(
        `Progress of "${bookTitle(read.book)}" (book ${args.bookId}) set to ${args.progress}%.`,
        args.response_format,
        { bookId: args.bookId, progress: args.progress },
      );
    },
  );
}
