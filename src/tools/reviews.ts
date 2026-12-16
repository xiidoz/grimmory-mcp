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
import type { BookReview } from '../types.js';
import { asArray, failure, READ_ONLY_EXTERNAL, RETRY_NOTE, type ToolServer, writeHints } from './common.js';

const EDIT_PERMISSION = 'Needs the "Edit Single Metadata" permission or admin.';

/**
 * Register all review-related tools on the MCP server.
 */
export function registerReviewTools(server: ToolServer, client: GrimmoryClient, formatter: ResponseFormatter): void {
  // -- grimmory_list_reviews -------------------------------------------------

  server.registerTool(
    'grimmory_list_reviews',
    {
      description:
        'List the reviews Grimmory stored for a book from metadata providers such as Goodreads or Amazon. When ' +
        'none are stored and review downloads are enabled, Grimmory may fetch them first (for admins and ' +
        'library managers).',
      inputSchema: ListReviewsInputSchema,
      annotations: READ_ONLY_EXTERNAL,
    },
    async (args, extra) => {
      const result = await client.get<BookReview[]>(apiPath`reviews/book/${args.bookId}`, undefined, {
        signal: extra.signal,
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
        'Delete the stored reviews of a book and download them again from the metadata providers. ' +
        `${EDIT_PERMISSION} ${RETRY_NOTE}`,
      inputSchema: RefreshBookReviewsInputSchema,
      annotations: writeHints({ destructive: true, idempotent: false, external: true }),
    },
    async (args, extra) => {
      const result = await client.post<BookReview[]>(apiPath`reviews/book/${args.bookId}/refresh`, undefined, {
        signal: extra.signal,
        timeoutMs: client.config.longTimeoutMs,
      });
      if (!result.success) return failure(formatter, result, { notFound: `No book with ID ${args.bookId}` });
      return formatter.formatReviewList(asArray(result.data), args.response_format, args.bookId);
    },
  );

  // -- grimmory_delete_review ------------------------------------------------

  server.registerTool(
    'grimmory_delete_review',
    {
      description: `Delete one stored review. ${EDIT_PERMISSION} ${RETRY_NOTE}`,
      inputSchema: DeleteReviewInputSchema,
      annotations: writeHints({ destructive: true, idempotent: true }),
    },
    async (args, extra) => {
      const result = await client.delete<void>(apiPath`reviews/${args.reviewId}`, undefined, { signal: extra.signal });
      if (!result.success) return failure(formatter, result, { notFound: `No review with ID ${args.reviewId}` });
      return formatter.text(`Deleted review ${args.reviewId}.`);
    },
  );

  // -- grimmory_delete_all_book_reviews ----------------------------------------

  server.registerTool(
    'grimmory_delete_all_book_reviews',
    {
      description: `Delete every stored review of a book. ${EDIT_PERMISSION} ${RETRY_NOTE}`,
      inputSchema: DeleteAllBookReviewsInputSchema,
      annotations: writeHints({ destructive: true, idempotent: true }),
    },
    async (args, extra) => {
      const result = await client.delete<void>(apiPath`reviews/book/${args.bookId}`, undefined, {
        signal: extra.signal,
      });
      if (!result.success) return failure(formatter, result, { notFound: `No book with ID ${args.bookId}` });
      return formatter.text(`Deleted all stored reviews of book ${args.bookId}.`);
    },
  );
}
