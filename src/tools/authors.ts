// ============================================================================
// Grimmory MCP Server — Author Tools
// ============================================================================

import type { ApiResponse, GrimmoryClient } from '../services/grimmory-client.js';
import { apiPath } from '../services/grimmory-client.js';
import type { ResponseFormatter } from '../services/response-formatter.js';
import {
  AutoMatchAuthorsInputSchema,
  DeleteAuthorsInputSchema,
  FindAuthorByNameInputSchema,
  GetAuthorInputSchema,
  GetBookAuthorsInputSchema,
  ListAuthorsInputSchema,
  MatchAuthorInputSchema,
  QuickMatchAuthorInputSchema,
  SearchAuthorMetadataInputSchema,
  SearchAuthorPhotosInputSchema,
  SetAuthorPhotoUrlInputSchema,
  UnmatchAuthorsInputSchema,
  UpdateAuthorInputSchema,
} from '../schemas/index.js';
import { AUTHOR_PHOTO_OUTCOMES, AutoMatchAuthorsOutputSchema, DeleteAuthorsOutputSchema, FindAuthorByNameOutputSchema, GetAuthorOutputSchema, GetBookAuthorsOutputSchema, ListAuthorsOutputSchema, MatchAuthorOutputSchema, QuickMatchAuthorOutputSchema, SearchAuthorMetadataOutputSchema, SearchAuthorPhotosOutputSchema, SetAuthorPhotoUrlOutputSchema, UnmatchAuthorsOutputSchema, UpdateAuthorOutputSchema } from '../schemas/output.js';
import type { AuthorDetails, AuthorSearchResult, AuthorSummary, BrowsePage, CoverImage } from '../types.js';
import { MAX_TIMEOUT_MS } from '../constants.js';
import { mapWithLimit } from '../utils.js';
import { sortParam } from './books.js';
import {
  asArray,
  confirmAboveNote,
  confirmation,
  count,
  cutShortNote,
  failure,
  isLarge,
  Progress,
  READ_ONLY,
  READ_ONLY_EXTERNAL,
  RETRY_NOTE,
  type ToolServer,
  writeHints,
} from './common.js';

type Thumbnail = ApiResponse<Uint8Array | null>;

/** What became of an author's photo, as its thumbnail before and after shows it. */
type PhotoOutcome = (typeof AUTHOR_PHOTO_OUTCOMES)[number];

const PHOTO_OUTCOMES: Record<PhotoOutcome, string> = {
  unknown: 'Grimmory does not report whether the download worked; check the photo in Grimmory.',
  none: 'The author still has no photo: Grimmory could not download or read the image.',
  added: 'The author has a photo now.',
  unchanged: 'The photo did not change: Grimmory could not download or read the image, or it is the same image.',
  replaced: 'The photo was replaced.',
};

function photoOutcome(before: Thumbnail, after: Thumbnail): PhotoOutcome {
  if (!before.success || !after.success) return 'unknown';
  if (after.data == null) return 'none';
  if (before.data == null) return 'added';
  return Buffer.from(before.data).equals(after.data) ? 'unchanged' : 'replaced';
}

/**
 * Register all author-related tools on the MCP server.
 */
export function registerAuthorTools(server: ToolServer, client: GrimmoryClient, formatter: ResponseFormatter): void {
  const notFound = (authorId: number) => ({ notFound: `No author with ID ${authorId} is visible to this account` });

  /** Read one author; used where a tool needs the name or the locks. */
  const readAuthor = (authorId: number, signal: AbortSignal) =>
    client.get<AuthorDetails>(apiPath`authors/${authorId}`, undefined, { signal });

  /**
   * Read every author of a batch first. Grimmory skips unknown IDs without an
   * error, so a batch tool would otherwise report work it did not do.
   */
  const readAuthors = async (authorIds: readonly number[], signal: AbortSignal, progress?: Progress) => {
    const reads = await mapWithLimit(authorIds, 5, async (id) => {
      const read = await readAuthor(id, signal);
      progress?.step(`Read ${read.success && read.data?.name ? read.data.name : `author ${id}`}`);
      return read;
    });
    const found: AuthorDetails[] = [];
    const missing: number[] = [];
    let failed: Extract<ApiResponse<AuthorDetails>, { success: false }> | undefined;
    reads.forEach((read, index) => {
      const id = authorIds[index]!;
      if (read.success) found.push({ ...read.data, id: read.data?.id ?? id });
      else if (read.kind === 'http' && (read.status === 404 || read.status === 403)) missing.push(id);
      else failed ??= read;
    });
    return { found, missing, failed };
  };
  const missingAuthors = (missing: number[]) =>
    formatter.formatError(
      `These author IDs do not exist or are not visible to this account: ${missing.join(', ')}. Nothing was changed.`,
    );
  const authorNames = (authors: AuthorDetails[]) =>
    authors.map((author) => `${author.name ?? 'Unnamed'} (${author.id})`).join(', ');
  /** The authors as a preview lists them. */
  const authorItems = (authors: AuthorDetails[]) => authors.map((author) => `${author.id}: ${author.name ?? 'Unnamed'}`);

  // -- grimmory_list_authors ------------------------------------------------

  server.registerTool(
    'grimmory_list_authors',
    {
      description:
        'List or search authors, one page at a time, with their IDs and book counts. Use it to browse, or to search by ' +
        'part of a name; grimmory_find_author_by_name finds one author by the exact name, and grimmory_get_author reads ' +
        "an author's description and ASIN. Lists only authors with at least one book this account can see, admins " +
        'included; books in the trash do not count.',
      inputSchema: ListAuthorsInputSchema,
      outputSchema: ListAuthorsOutputSchema,
      annotations: READ_ONLY,
    },
    async (args, ctx) => {
      const result = await client.get<BrowsePage<AuthorSummary>>(
        'authors/page',
        { page: args.page, size: args.size, sort: sortParam(args.sort, args.dir), query: args.search },
        { signal: ctx.mcpReq.signal },
      );
      if (!result.success) return failure(formatter, result);
      return formatter.formatAuthorPage(result.data, args.response_format);
    },
  );

  // -- grimmory_get_author --------------------------------------------------

  server.registerTool(
    'grimmory_get_author',
    {
      description: 'Get one author by ID: name, description, ASIN and which fields are locked.',
      inputSchema: GetAuthorInputSchema,
      outputSchema: GetAuthorOutputSchema,
      annotations: READ_ONLY,
    },
    async (args, ctx) => {
      const result = await readAuthor(args.authorId, ctx.mcpReq.signal);
      if (!result.success) return failure(formatter, result, notFound(args.authorId));
      return formatter.formatAuthor(result.data, args.response_format);
    },
  );

  // -- grimmory_find_author_by_name -----------------------------------------

  server.registerTool(
    'grimmory_find_author_by_name',
    {
      description:
        'Find an author by exact name (case is ignored). For partial names use grimmory_list_authors with search.',
      inputSchema: FindAuthorByNameInputSchema,
      outputSchema: FindAuthorByNameOutputSchema,
      annotations: READ_ONLY,
    },
    async (args, ctx) => {
      const result = await client.get<AuthorDetails>('authors/by-name', { name: args.name }, { signal: ctx.mcpReq.signal });
      if (!result.success) {
        // Grimmory v3.6.0 answers an unknown name with 400 (a formatting error in its not-found message).
        if (result.status === 400 || result.status === 404) {
          return formatter.formatError(
            `No author is named exactly "${args.name}". Try grimmory_list_authors with search for partial names.`,
          );
        }
        return failure(formatter, result);
      }
      return formatter.formatAuthor(result.data, args.response_format);
    },
  );

  // -- grimmory_get_book_authors --------------------------------------------

  server.registerTool(
    'grimmory_get_book_authors',
    {
      description:
        "List the names of a book's authors, and nothing else about them. For an author's ID, which the other author " +
        'tools take, look the name up with grimmory_find_author_by_name; grimmory_get_book gives the authors with the ' +
        "rest of the book's record. A book without authors gives an empty list.",
      inputSchema: GetBookAuthorsInputSchema,
      outputSchema: GetBookAuthorsOutputSchema,
      annotations: READ_ONLY,
    },
    async (args, ctx) => {
      const result = await client.get<string[]>(apiPath`authors/book/${args.bookId}`, undefined, { signal: ctx.mcpReq.signal });
      if (!result.success) return failure(formatter, result, { notFound: `No book with ID ${args.bookId}` });
      const names = asArray(result.data);
      return formatter.list(names, args.response_format, {
        title: `Authors of book ${args.bookId}`,
        markdown: (name) => `- ${name}`,
        empty: 'This book has no authors.',
      });
    },
  );

  // -- grimmory_update_author -----------------------------------------------

  server.registerTool(
    'grimmory_update_author',
    {
      description:
        "Change an author's name, description or ASIN. Fields left out stay as they are; an empty description " +
        'or ASIN clears it. Renaming changes the author of every linked book. A name another author already has ' +
        'is refused: Grimmory cannot merge authors by renaming. Grimmory changes only its own records: book files ' +
        "keep the old name until a book's metadata is written again, and with \"Auto-Move Files on Metadata " +
        `Update" on, its files then move to the new name's folder. ${RETRY_NOTE}`,
      inputSchema: UpdateAuthorInputSchema,
      outputSchema: UpdateAuthorOutputSchema,
      annotations: writeHints({ destructive: true, idempotent: true }),
      permission: 'canEditMetadata',
    },
    async (args, ctx) => {
      const body: Record<string, string> = {};
      if (args.name !== undefined) body.name = args.name;
      if (args.description !== undefined) body.description = args.description;
      if (args.asin !== undefined) body.asin = args.asin;
      if (Object.keys(body).length === 0) {
        return formatter.formatError('Give at least one of name, description or asin to change.');
      }
      const result = await client.put<AuthorDetails>(apiPath`authors/${args.authorId}`, body, { signal: ctx.mcpReq.signal });
      if (!result.success) {
        return failure(formatter, result, {
          ...notFound(args.authorId),
          ...(body.name !== undefined
            ? { badRequest: `Grimmory refused the change; most likely another author is already named "${body.name}"` }
            : {}),
        });
      }
      return formatter.formatAuthor(result.data, args.response_format);
    },
  );

  // -- grimmory_search_author_metadata --------------------------------------

  server.registerTool(
    'grimmory_search_author_metadata',
    {
      description:
        'Search Audible (through Audnexus) for author data to match an author with. Searches by the given name, ' +
        "by the author's own name when none is given, or looks up an ASIN directly. Returns candidates with " +
        'their ASIN for grimmory_match_author.',
      inputSchema: SearchAuthorMetadataInputSchema,
      outputSchema: SearchAuthorMetadataOutputSchema,
      annotations: READ_ONLY_EXTERNAL,
      permission: 'canEditMetadata',
    },
    async (args, ctx) => {
      let query = args.query;
      if (!query && !args.asin) {
        const author = await readAuthor(args.authorId, ctx.mcpReq.signal);
        if (!author.success) return failure(formatter, author, notFound(args.authorId));
        query = author.data?.name;
        if (!query) return formatter.formatError(`Author ${args.authorId} has no name to search for; give query.`);
      }
      const result = await client.get<AuthorSearchResult[]>(
        apiPath`authors/${args.authorId}/search-metadata`,
        { q: args.asin ? undefined : query, asin: args.asin, region: args.region },
        // Grimmory asks Audnexus once for the search and once per result, one after another.
        { signal: ctx.mcpReq.signal, timeoutMs: client.config.longTimeoutMs },
      );
      if (!result.success) return failure(formatter, result, notFound(args.authorId));
      return formatter.list(asArray(result.data), args.response_format, {
        title: `Author data candidates${query ? ` for "${query}"` : ''}`,
        markdown: (r) =>
          `- **${r.name ?? 'Unnamed'}** · ASIN ${r.asin ?? 'none'}` +
          (r.description ? `\n  ${r.description.replace(/\s+/g, ' ').slice(0, 300)}` : ''),
        empty: 'No candidates found.',
      });
    },
  );

  // -- grimmory_match_author ------------------------------------------------

  server.registerTool(
    'grimmory_match_author',
    {
      description:
        'Match an author with an Audible author ASIN found by grimmory_search_author_metadata. Grimmory downloads ' +
        "the data and replaces the author's description, ASIN and photo, unless those fields are locked. " +
        RETRY_NOTE,
      inputSchema: MatchAuthorInputSchema,
      outputSchema: MatchAuthorOutputSchema,
      annotations: writeHints({ destructive: true, idempotent: true, external: true }),
      permission: 'canEditMetadata',
    },
    async (args, ctx) => {
      const result = await client.post<AuthorDetails>(
        apiPath`authors/${args.authorId}/match`,
        { source: 'AUDNEXUS', asin: args.asin, region: args.region },
        { signal: ctx.mcpReq.signal },
      );
      if (!result.success) return failure(formatter, result, notFound(args.authorId));
      return formatter.formatAuthor(result.data, args.response_format);
    },
  );

  // -- grimmory_quick_match_author ------------------------------------------

  server.registerTool(
    'grimmory_quick_match_author',
    {
      description:
        "Search Audible for the author's name and match the author with the first result in one step. " +
        "Replaces the author's description, ASIN and photo unless locked; the first result can be the wrong person. " +
        RETRY_NOTE,
      inputSchema: QuickMatchAuthorInputSchema,
      outputSchema: QuickMatchAuthorOutputSchema,
      annotations: writeHints({ destructive: true, idempotent: false, external: true }),
      permission: 'canEditMetadata',
    },
    async (args, ctx) => {
      const result = await client.post<AuthorDetails>(apiPath`authors/${args.authorId}/quick-match`, undefined, {
        params: { region: args.region },
        signal: ctx.mcpReq.signal,
      });
      if (!result.success) return failure(formatter, result, notFound(args.authorId));
      return formatter.formatAuthor(result.data, args.response_format);
    },
  );

  // -- grimmory_unmatch_authors ---------------------------------------------

  server.registerTool(
    'grimmory_unmatch_authors',
    {
      description:
        "Clear the description and ASIN of authors and delete their photos, whatever their source, for example " +
        'to undo a wrong match. This cannot be undone. Grimmory ignores locks here, so authors with a locked ' +
        `description, ASIN or photo are refused. ${confirmAboveNote('authors')} ${RETRY_NOTE}`,
      inputSchema: UnmatchAuthorsInputSchema,
      outputSchema: UnmatchAuthorsOutputSchema,
      annotations: writeHints({ destructive: true, idempotent: true }),
      permission: 'canEditMetadata',
    },
    async (args, ctx) => {
      const confirm = confirmation(formatter, 'grimmory_unmatch_authors', args);
      if (confirm.refusal) return confirm.refusal;
      const progress = new Progress(ctx, args.authorIds.length + (isLarge(args.authorIds) && !confirm.confirmed ? 0 : 1));
      const { found, missing, failed } = await readAuthors(args.authorIds, ctx.mcpReq.signal, progress);
      if (failed) return failure(formatter, failed);
      if (missing.length) return missingAuthors(missing);
      const locked = found.flatMap((author) => {
        const fields = [
          author.descriptionLocked && 'description',
          author.asinLocked && 'ASIN',
          author.photoLocked && 'photo',
        ].filter(Boolean);
        return fields.length ? [`${author.name ?? 'Unnamed'} (${author.id}): ${fields.join(', ')}`] : [];
      });
      if (locked.length) {
        return formatter.formatError(
          `These authors have locked fields that unmatching would clear: ${locked.join('; ')}. Nothing was changed. ` +
            'Unlock them in Grimmory first, or leave these authors out.',
        );
      }
      if (isLarge(found) && !confirm.confirmed) {
        return confirm.preview({
          change: `This would clear the description and ASIN and delete the photo of ${count(found.length, 'author')}; this cannot be undone.`,
          items: authorItems(found),
        });
      }
      const result = await client.post<void>('authors/unmatch', args.authorIds, { signal: ctx.mcpReq.signal });
      if (!result.success) return failure(formatter, result);
      progress.step('Grimmory unmatched the authors');
      return formatter.message(`Unmatched ${found.length} author(s): ${authorNames(found)}.`, args.response_format, {
        authorIds: found.map((author) => author.id),
      });
    },
  );

  // -- grimmory_search_author_photos ----------------------------------------

  server.registerTool(
    'grimmory_search_author_photos',
    {
      description:
        "Search the web (DuckDuckGo image search, through Grimmory) for photos of an author. Searches the author's " +
        'name unless a query is given. Returns image URLs for grimmory_set_author_photo_url.',
      inputSchema: SearchAuthorPhotosInputSchema,
      outputSchema: SearchAuthorPhotosOutputSchema,
      annotations: READ_ONLY_EXTERNAL,
      permission: 'canEditMetadata',
    },
    async (args, ctx) => {
      let query = args.query;
      if (!query) {
        const author = await readAuthor(args.authorId, ctx.mcpReq.signal);
        if (!author.success) return failure(formatter, author, notFound(args.authorId));
        query = author.data?.name;
        if (!query) return formatter.formatError(`Author ${args.authorId} has no name to search for; give query.`);
      }
      const progress = new Progress(ctx);
      const result = await client.sseGet<CoverImage>(
        apiPath`authors/${args.authorId}/search-photos`,
        { q: query },
        { signal: ctx.mcpReq.signal, onEvent: (image) => progress.step(image.url ? `Found ${image.url}` : undefined) },
      );
      if (!result.success) return failure(formatter, result, notFound(args.authorId));
      const { events, malformed } = result.data;
      const images = events.filter((image) => image.url);
      const notes = [
        cutShortNote(result.data, 'images'),
        malformed > 0 ? `${malformed} unreadable result(s) were skipped.` : undefined,
      ].filter(Boolean);
      return formatter.list(images, args.response_format, {
        title: `Photos for "${query}"`,
        markdown: (image) => `- ${image.url}${image.width && image.height ? ` (${image.width}×${image.height})` : ''}`,
        empty: 'No images found.',
        ...(notes.length ? { note: notes.join(' ') } : {}),
      });
    },
  );

  // -- grimmory_set_author_photo_url ----------------------------------------

  server.registerTool(
    'grimmory_set_author_photo_url',
    {
      description:
        "Replace an author's photo with an image Grimmory downloads from a URL, such as one from " +
        'grimmory_search_author_photos. Refused when the photo is locked. ' +
        RETRY_NOTE,
      inputSchema: SetAuthorPhotoUrlInputSchema,
      outputSchema: SetAuthorPhotoUrlOutputSchema,
      annotations: writeHints({ destructive: true, idempotent: true, external: true }),
      permission: 'canEditMetadata',
    },
    async (args, ctx) => {
      // Grimmory v3.6.0 does not honour the photo lock here, so check it first.
      const author = await readAuthor(args.authorId, ctx.mcpReq.signal);
      if (!author.success) return failure(formatter, author, notFound(args.authorId));
      if (author.data?.photoLocked) {
        return formatter.formatError(
          `The photo of author ${args.authorId} is locked. Unlock it in Grimmory first if it should change. Nothing was changed.`,
        );
      }
      // Grimmory downloads the image while it answers but only logs a failed
      // download, so compare the author's thumbnail before and after. The file
      // route is read directly; the hasPhoto flag of the author list is cached.
      const thumbnail = apiPath`media/author/${args.authorId}/thumbnail`;
      const before = await client.getFile(thumbnail, { signal: ctx.mcpReq.signal });
      const result = await client.post<void>(apiPath`authors/${args.authorId}/photo/url`, undefined, {
        params: { url: args.url },
        signal: ctx.mcpReq.signal,
      });
      if (!result.success) return failure(formatter, result, notFound(args.authorId));
      const after = await client.getFile(thumbnail, { signal: ctx.mcpReq.signal });
      const photo = photoOutcome(before, after);
      return formatter.message(
        `Asked Grimmory to set the photo of author ${args.authorId} from ${args.url}. ${PHOTO_OUTCOMES[photo]}`,
        args.response_format,
        { authorId: args.authorId, photo },
      );
    },
  );

  // -- grimmory_delete_authors ----------------------------------------------

  server.registerTool(
    'grimmory_delete_authors',
    {
      description:
        'Delete authors and remove them from every book they are linked to. This cannot be undone. ' +
        `${confirmAboveNote('authors')} ${RETRY_NOTE}`,
      inputSchema: DeleteAuthorsInputSchema,
      outputSchema: DeleteAuthorsOutputSchema,
      annotations: writeHints({ destructive: true, idempotent: true }),
      permission: 'canDeleteBook',
    },
    async (args, ctx) => {
      const confirm = confirmation(formatter, 'grimmory_delete_authors', args);
      if (confirm.refusal) return confirm.refusal;
      const progress = new Progress(ctx, args.authorIds.length + (isLarge(args.authorIds) && !confirm.confirmed ? 0 : 1));
      const { found, missing, failed } = await readAuthors(args.authorIds, ctx.mcpReq.signal, progress);
      if (failed) return failure(formatter, failed);
      if (missing.length) return missingAuthors(missing);
      if (isLarge(found) && !confirm.confirmed) {
        return confirm.preview({
          change: `This would delete ${count(found.length, 'author')} and remove them from every book they are linked to; this cannot be undone.`,
          items: authorItems(found),
        });
      }
      const result = await client.delete<void>('authors', args.authorIds, { signal: ctx.mcpReq.signal });
      if (!result.success) {
        return failure(formatter, result, {
          forbidden: 'This account may not delete authors (the "Delete Books" permission is missing)',
        });
      }
      progress.step('Grimmory deleted the authors');
      return formatter.message(`Deleted ${found.length} author(s): ${authorNames(found)}.`, args.response_format, {
        authorIds: found.map((author) => author.id),
      });
    },
  );

  // -- grimmory_auto_match_authors ------------------------------------------

  server.registerTool(
    'grimmory_auto_match_authors',
    {
      description:
        'Match several authors with Audible data in one go: Grimmory searches each name (region "us") and takes ' +
        "the first result, replacing description, ASIN and photo unless locked. Reports which authors were " +
        `matched and which were not. ${confirmAboveNote('authors')} ${RETRY_NOTE}`,
      inputSchema: AutoMatchAuthorsInputSchema,
      outputSchema: AutoMatchAuthorsOutputSchema,
      annotations: writeHints({ destructive: true, idempotent: false, external: true }),
      permission: 'canEditMetadata',
    },
    async (args, ctx) => {
      const confirm = confirmation(formatter, 'grimmory_auto_match_authors', args);
      if (confirm.refusal) return confirm.refusal;
      if (isLarge(args.authorIds) && !confirm.confirmed) {
        const reads = new Progress(ctx, args.authorIds.length);
        const { found, missing, failed } = await readAuthors(args.authorIds, ctx.mcpReq.signal, reads);
        if (failed) return failure(formatter, failed);
        return confirm.preview({
          change:
            `This would match ${count(found.length, 'author')} with their first Audible result, replacing ` +
            'description, ASIN and photo unless they are locked.',
          items: authorItems(found),
          ...(missing.length ? { note: `These author IDs do not exist or are not visible to this account: ${missing.join(', ')}.` } : {}),
        });
      }
      // Grimmory matches one author after another with a short pause, so allow time per author.
      const timeoutMs = Math.min(MAX_TIMEOUT_MS, client.config.longTimeoutMs + args.authorIds.length * 3000);
      // Grimmory sends an event for each author it matched, and none for the others.
      const progress = new Progress(ctx, args.authorIds.length);
      const result = await client.ssePost<AuthorSummary>('authors/auto-match', args.authorIds, {
        signal: ctx.mcpReq.signal,
        timeoutMs,
        onEvent: (author) => progress.step(`Matched ${author.name ?? `author ${author.id}`}`),
      });
      if (!result.success) return failure(formatter, result);
      const { events, complete, endedBy, malformed } = result.data;
      const matched = events.filter((event) => event.id != null);
      const matchedIds = new Set(matched.map((event) => event.id));
      const unmatched = args.authorIds.filter((id) => !matchedIds.has(id));
      const summary = {
        matched: matched.map((event) => ({ id: event.id, name: event.name, asin: event.asin })),
        notMatched: unmatched,
        complete,
        ...(malformed > 0 ? { unreadableEvents: malformed } : {}),
        note: complete
          ? 'Authors in notMatched are unknown, had no result, or failed; Grimmory only logs the reason.'
          : `The stream ended early (${endedBy === 'error' ? 'the connection broke off' : 'time limit or cancellation'}). Grimmory may still be matching the authors in notMatched; check them before retrying.`,
      };
      return formatter.format(summary, args.response_format, {
        markdown: (s) =>
          [
            '# Auto-match result',
            `Matched (${s.matched.length}): ${s.matched.map((m) => `${m.name ?? '?'} (ID ${m.id}${m.asin ? `, ASIN ${m.asin}` : ''})`).join('; ') || 'none'}`,
            `Not matched (${s.notMatched.length}): ${s.notMatched.join(', ') || 'none'}`,
            s.note,
          ].join('\n\n'),
      });
    },
  );
}
