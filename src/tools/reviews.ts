// ============================================================================
// Grimmory MCP Server — Review Tools
// ============================================================================

import type { GrimmoryClient } from '../services/grimmory-client.js';
import { apiPath } from '../services/grimmory-client.js';
import type { ResponseFormatter } from '../services/response-formatter.js';
import {
  DeleteAllBookReviewsInputSchema,
  DeleteReviewInputSchema,
  ListReviewsInputSchema,
  RefreshBookReviewsInputSchema,
} from '../schemas/index.js';
import { DeleteAllBookReviewsOutputSchema, DeleteReviewOutputSchema, ListReviewsOutputSchema, RefreshReviewsOutputSchema } from '../schemas/output.js';
import type { AppSettingsSubset, BookReview } from '../types.js';
import { asArray, failure, readBookFirst, RETRY_NOTE, type ToolServer, writeHints } from './common.js';

const REVIEW_SETTINGS = '"Download Public Reviews" and "Review Sources", under "Public Reviews" in the metadata settings';

/**
 * Register all review-related tools on the MCP server.
 */
export function registerReviewTools(server: ToolServer, client: GrimmoryClient, formatter: ResponseFormatter): void {
  // -- grimmory_list_reviews -------------------------------------------------

  server.registerTool(
    'grimmory_list_reviews',
    {
      description:
        'List the reviews Grimmory has stored for a book, which readers wrote at sources such as Amazon or Goodreads. For ' +
        "the user's own opinion, read the rating with grimmory_get_book and the notes with grimmory_list_notes. A book " +
        'without stored reviews gives an empty list, or makes Grimmory download and store some first: for admins and ' +
        'accounts with the "Manage Library" permission, while its "Auto Download on Book Open" setting is on and the ' +
        "book's reviews are not locked. Deleted reviews can come back this way. To replace the stored reviews with new " +
        'ones, use grimmory_refresh_reviews.',
      inputSchema: ListReviewsInputSchema,
      outputSchema: ListReviewsOutputSchema,
      // Asking for the reviews can make Grimmory download and store some, and no other route reads them.
      annotations: writeHints({ destructive: false, idempotent: true, external: true }),
    },
    async (args, ctx) => {
      const result = await client.get<BookReview[]>(apiPath`reviews/book/${args.bookId}`, undefined, {
        signal: ctx.mcpReq.signal,
      });
      if (!result.success) return failure(formatter, result, { notFound: `No book with ID ${args.bookId}` });
      return formatter.formatReviewList(asArray(result.data), args.response_format, args.bookId);
    },
  );

  // -- grimmory_refresh_reviews ----------------------------------------------

  server.registerTool(
    'grimmory_refresh_reviews',
    {
      description:
        'Delete the stored reviews of a book and download them again from the review sources enabled in ' +
        "Grimmory's Public Reviews settings. Refused when the book's reviews are locked (Grimmory would keep them) " +
        `or downloads are off (Grimmory would delete them and download none). ${RETRY_NOTE}`,
      inputSchema: RefreshBookReviewsInputSchema,
      outputSchema: RefreshReviewsOutputSchema,
      annotations: writeHints({ destructive: true, idempotent: false, external: true }),
      permission: 'canEditMetadata',
    },
    async (args, ctx) => {
      // Grimmory deletes the stored reviews before it downloads, and answers
      // the same way when it downloads nothing; check both cases first.
      const read = await readBookFirst(client, formatter, args.bookId, ctx.mcpReq.signal);
      if (!read.ok) return read.response;
      if (read.book.metadata?.reviewsLocked === true) {
        return formatter.formatError(
          `The reviews of book ${args.bookId} are locked, so Grimmory keeps them and downloads none. Nothing was changed.`,
        );
      }
      const settings = await client.get<AppSettingsSubset>('settings', undefined, { signal: ctx.mcpReq.signal });
      if (!settings.success) {
        return formatter.formatError(
          'Refreshing deletes the stored reviews first, so this server checks whether Grimmory can download new ' +
            `ones. That check failed: ${settings.error}. Nothing was changed.`,
        );
      }
      const reviews = settings.data?.metadataPublicReviewsSettings;
      const sources = (reviews?.providers ?? []).filter((p) => p.enabled === true).map((p) => p.provider ?? '?');
      if (reviews?.downloadEnabled !== true || sources.length === 0) {
        return formatter.formatError(
          'Review downloads are off in Grimmory, so refreshing would delete the stored reviews and download none. ' +
            `Nothing was changed. Turn on ${REVIEW_SETTINGS}.`,
        );
      }
      const result = await client.post<BookReview[]>(apiPath`reviews/book/${args.bookId}/refresh`, undefined, {
        signal: ctx.mcpReq.signal,
        timeoutMs: client.config.longTimeoutMs,
      });
      if (!result.success) return failure(formatter, result, { notFound: `No book with ID ${args.bookId}` });
      const list = asArray(result.data);
      if (list.length === 0) {
        return formatter.formatReviewList(
          [],
          args.response_format,
          args.bookId,
          `Deleted the stored reviews of book ${args.bookId}; the review sources enabled in Grimmory ` +
            `(${sources.join(', ')}) found none to download.`,
        );
      }
      return formatter.formatReviewList(list, args.response_format, args.bookId);
    },
  );

  // -- grimmory_delete_review ------------------------------------------------

  server.registerTool(
    'grimmory_delete_review',
    {
      description: `Delete one stored review. ${RETRY_NOTE}`,
      inputSchema: DeleteReviewInputSchema,
      outputSchema: DeleteReviewOutputSchema,
      annotations: writeHints({ destructive: true, idempotent: true }),
      permission: 'canEditMetadata',
    },
    async (args, ctx) => {
      const result = await client.delete<void>(apiPath`reviews/${args.reviewId}`, undefined, { signal: ctx.mcpReq.signal });
      if (!result.success) return failure(formatter, result, { notFound: `No review with ID ${args.reviewId}` });
      return formatter.message(`Deleted review ${args.reviewId}.`, args.response_format, { reviewId: args.reviewId });
    },
  );

  // -- grimmory_delete_all_book_reviews ----------------------------------------

  server.registerTool(
    'grimmory_delete_all_book_reviews',
    {
      description:
        'Delete every stored review of a book. They can be downloaded again with grimmory_refresh_reviews. ' +
        RETRY_NOTE,
      inputSchema: DeleteAllBookReviewsInputSchema,
      outputSchema: DeleteAllBookReviewsOutputSchema,
      annotations: writeHints({ destructive: true, idempotent: true }),
      permission: 'canEditMetadata',
    },
    async (args, ctx) => {
      const read = await readBookFirst(client, formatter, args.bookId, ctx.mcpReq.signal);
      if (!read.ok) return read.response;
      const result = await client.delete<void>(apiPath`reviews/book/${args.bookId}`, undefined, {
        signal: ctx.mcpReq.signal,
      });
      if (!result.success) return failure(formatter, result, { notFound: `No book with ID ${args.bookId}` });
      return formatter.message(`Deleted all stored reviews of book ${args.bookId}.`, args.response_format, { bookId: args.bookId });
    },
  );
}
