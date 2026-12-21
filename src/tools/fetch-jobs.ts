// ============================================================================
// Grimmory MCP Server — Metadata Fetch Job Tools
// ============================================================================

import { CONFIRM_ABOVE } from '../constants.js';
import { allows, PERMISSION_LABELS, type Permission } from '../permissions.js';
import {
  CancelMetadataFetchInputSchema,
  GetMetadataFetchInputSchema,
  PROPOSAL_FIELDS,
  ReviewMetadataFetchInputSchema,
  StartMetadataFetchInputSchema,
} from '../schemas/index.js';
import {
  CancelMetadataFetchOutputSchema,
  GetMetadataFetchOutputSchema,
  ReviewMetadataFetchOutputSchema,
  StartMetadataFetchOutputSchema,
} from '../schemas/output.js';
import { apiPath, type GrimmoryClient } from '../services/grimmory-client.js';
import { bookTitle, type Extras, type FormattedResponse, type ResponseFormatter } from '../services/response-formatter.js';
import type {
  AppSettingsSubset,
  Book,
  BookMetadata,
  Library,
  MetadataFetchJob,
  MetadataFetchJobStatus,
  MetadataFetchSummary,
  MetadataProposal,
  MetadataProviderStatus,
  MetadataRefreshOptions,
} from '../types.js';
import { andList, mapWithLimit } from '../utils.js';
import {
  asArray,
  checkFileSettings,
  confirmation,
  confirmWhenNote,
  count,
  countBooks,
  failure,
  fileMoves,
  movesExtras,
  PREVIEW_MOVES_NOTE,
  Progress,
  READ_ONLY,
  readBooks,
  RETRY_NOTE,
  type ToolServer,
  writeHints,
} from './common.js';
import { coverWriteNote } from './covers.js';
import { FILE_NOTE, isEmptyValue, lockedFields } from './metadata.js';
import { checkMetadataChanges, PATH_CHECK_NOTE, PATH_RISK, pathRefusal, pathRiskNote } from './path-check.js';

/** Proposals shown on one page of a job. */
const PROPOSALS_PER_PAGE = 20;

/** Text values longer than this are cut where a job is shown; a review applies them whole. */
const SHOWN_TEXT = 500;

/** How long the start waits for Grimmory to begin the job, and how often it looks, in ms. */
const START_WAIT_MS = 5000;
const START_POLL_MS = 250;

type ProposalField = (typeof PROPOSAL_FIELDS)[number];

/** A field that a proposal would change: the book's value now, when it has one, and the fetched one. */
interface FieldChange {
  field: ProposalField;
  now?: unknown;
  fetched: unknown;
  locked?: true;
}

const STATUS_WORD: Record<MetadataFetchJobStatus, string> = {
  IN_PROGRESS: 'running',
  COMPLETED: 'finished',
  ERROR: 'failed',
  CANCELLED: 'stopped',
};

const statusWord = (status: MetadataFetchJobStatus | undefined) => (status ? STATUS_WORD[status] : 'of unknown state');

/** Grimmory puts the cover of a book whose main file is an audiobook into its audiobook cover. */
function coverSlot(book: Book): { name: string; lock: string; date: string } {
  return book.primaryFile?.bookType === 'AUDIOBOOK'
    ? { name: 'audiobook cover', lock: 'audiobookCoverLocked', date: 'audiobookCoverUpdatedOn' }
    : { name: 'cover', lock: 'coverLocked', date: 'coverUpdatedOn' };
}

/** The cover a proposal brings: an image address a provider gave. */
function fetchedCover(fetched: BookMetadata | null | undefined): string | undefined {
  const url = fetched?.thumbnailUrl;
  return typeof url === 'string' && /^https?:\/\/\S+$/i.test(url.trim()) ? url.trim() : undefined;
}

/** Whether two values of a field are the same: text without the spaces around it, lists in any order. */
function sameValue(a: unknown, b: unknown): boolean {
  if (isEmptyValue(a) && isEmptyValue(b)) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    const list = (value: unknown) =>
      (Array.isArray(value) ? value : isEmptyValue(value) ? [] : [value]).map((item) => String(item).trim()).sort();
    return JSON.stringify(list(a)) === JSON.stringify(list(b));
  }
  if (typeof a === 'string' && typeof b === 'string') return a.trim() === b.trim();
  return a === b;
}

/**
 * The fields a proposal would change in the book: those with a fetched value that differs from the book's value now,
 * and a fetched cover. Grimmory fills a proposal's fields that the providers left empty with the book's values of the
 * time, so those do not show.
 */
function proposedChanges(fetched: BookMetadata | null | undefined, book: Book): FieldChange[] {
  const metadata = book.metadata;
  const changes: FieldChange[] = [];
  for (const field of PROPOSAL_FIELDS) {
    if (field === 'cover') {
      const url = fetchedCover(fetched);
      if (url) changes.push({ field, fetched: url, ...(metadata?.[coverSlot(book).lock] === true ? { locked: true as const } : {}) });
      continue;
    }
    const value = fetched?.[field];
    const now = metadata?.[field];
    if (isEmptyValue(value) || sameValue(value, now)) continue;
    changes.push({
      field,
      ...(isEmptyValue(now) ? {} : { now }),
      fetched: value,
      ...(lockedFields(metadata, [field]).length > 0 ? { locked: true as const } : {}),
    });
  }
  return changes;
}

/** A value as a job shows it: long text cut. */
function shown(value: unknown): unknown {
  return typeof value === 'string' && value.length > SHOWN_TEXT ? `${value.slice(0, SHOWN_TEXT)}… (cut)` : value;
}

/** A value in one line of Markdown. */
function inline(value: unknown): string {
  const text = Array.isArray(value) ? value.map(String).join(', ') : String(shown(value));
  return `"${text.replace(/\s+/g, ' ')}"`;
}

/** The providers a fetch asks, in the order its fields name them. */
function namedProviders(options: MetadataRefreshOptions): string[] {
  const providers = new Set<string>();
  for (const field of Object.values(options.fieldOptions ?? {})) {
    for (const slot of ['p1', 'p2', 'p3', 'p4'] as const) {
      const provider = field?.[slot];
      if (provider) providers.add(provider);
    }
  }
  return [...providers];
}

/** A job's proposals as one of its pages shows them. */
interface ProposalView {
  proposalId: number;
  bookId: number;
  title?: string;
  /** The book no longer exists, or this account cannot see it. */
  missing?: true;
  changes: FieldChange[];
}

interface JobView {
  jobId: string;
  status?: MetadataFetchJobStatus;
  completed?: number;
  totalBooks?: number;
  startedAt?: string | null;
  completedAt?: string | null;
  proposalsLeft: number;
  page: number;
  pages: number;
  proposals: ProposalView[];
}

function describeJob(view: JobView): string {
  const progress =
    view.status === 'IN_PROGRESS'
      ? `running, ${view.completed ?? 0} of ${count(view.totalBooks ?? 0, 'book')} done`
      : `${statusWord(view.status)}, ${count(view.totalBooks ?? 0, 'book')}`;
  const lines = [
    `# Fetch job ${view.jobId}`,
    '',
    `${progress[0]?.toUpperCase() ?? ''}${progress.slice(1)} · ${count(view.proposalsLeft, 'proposal')} left to review` +
      (view.pages > 1 ? ` · page ${view.page + 1} of ${view.pages}` : ''),
  ];
  for (const proposal of view.proposals) {
    lines.push('', `## Proposal ${proposal.proposalId}: book ${proposal.bookId}${proposal.title ? ` "${proposal.title}"` : ''}`);
    if (proposal.missing) {
      lines.push('The book no longer exists, or this account cannot see it: reject this proposal.');
      continue;
    }
    if (proposal.changes.length === 0) {
      lines.push('No field differs from the book now.');
      continue;
    }
    for (const change of proposal.changes) {
      const locked = change.locked ? ' (locked)' : '';
      if (change.field === 'cover') lines.push(`- cover${locked}: ${String(change.fetched)}`);
      else if (change.now === undefined) lines.push(`- ${change.field}${locked}: empty → ${inline(change.fetched)}`);
      else lines.push(`- ${change.field}${locked}: ${inline(change.now)} → ${inline(change.fetched)}`);
    }
  }
  if (view.proposals.length > 0) lines.push('', APPLY_PROPOSALS);
  return lines.join('\n');
}

const APPLY_PROPOSALS = 'Apply or reject them with grimmory_review_metadata_fetch; locked fields are left out unless unlocked first.';

/** What describeJob advises, for the structured content. */
function jobNotes(view: JobView): string[] {
  if (view.proposals.length === 0) return [];
  const missing = view.proposals.some((proposal) => proposal.missing)
    ? ['A proposal marked missing is of a book that no longer exists, or that this account cannot see: reject it.']
    : [];
  return [...missing, APPLY_PROPOSALS];
}

interface JobSummary {
  jobId: string;
  status?: MetadataFetchJobStatus;
  totalBooks?: number;
  startedAt?: string | null;
  completedAt?: string | null;
  proposalsLeft: number;
}

const BY_ID = 'A running or stopped job is read by its ID.';

function describeJobList(jobs: JobSummary[]): string {
  if (jobs.length === 0) return `No finished fetch job of this account has proposals left to review. ${BY_ID}`;
  return [
    '# Fetch jobs with proposals left',
    '',
    ...jobs.map(
      (job) =>
        `- ${job.jobId}: ${count(job.proposalsLeft, 'proposal')} left of ${count(job.totalBooks ?? 0, 'book')}, ` +
        `${statusWord(job.status)}${job.completedAt ? ` ${job.completedAt}` : ''}`,
    ),
  ].join('\n');
}

/** What a review did with one accepted proposal. */
interface AcceptedView {
  proposalId: number;
  bookId: number;
  title: string;
  /** The fields applied, the cover among them when it was set. */
  applied: ProposalField[];
  /** Left out because they are locked. */
  locked?: ProposalField[];
  /** Left out by onlyEmpty because the book has values for them. */
  kept?: ProposalField[];
  /** Named in fields, but the book already has the fetched value. */
  same?: ProposalField[];
  /** Why the cover was not set, when it was asked for. */
  coverNote?: string;
}

interface ReviewView {
  jobId: string;
  accepted: AcceptedView[];
  rejected: number[];
}

function describeReview(view: ReviewView): string {
  const lines: string[] = [];
  if (view.accepted.length > 0) {
    lines.push(`Accepted ${count(view.accepted.length, 'proposal')} of job ${view.jobId}:`);
    for (const item of view.accepted) {
      const applied = item.applied.length > 0 ? `applied ${andList(item.applied)}` : 'nothing to apply';
      const extra = [
        item.locked?.length ? `left out, since locked: ${andList(item.locked)}` : undefined,
        item.kept?.length ? `left as they were, since they have values: ${andList(item.kept)}` : undefined,
        item.same?.length ? `already had the fetched value: ${andList(item.same)}` : undefined,
        item.coverNote,
      ].filter(Boolean);
      lines.push(`- proposal ${item.proposalId}, book ${item.bookId} "${item.title}": ${applied}${extra.length ? `; ${extra.join('; ')}` : ''}`);
    }
  }
  if (view.rejected.length > 0) lines.push(`Rejected ${count(view.rejected.length, 'proposal')} of job ${view.jobId}: ${view.rejected.join(', ')}.`);
  return lines.join('\n');
}

/**
 * Register the tools that start, read, review and stop metadata fetch jobs on the MCP server.
 */
export function registerFetchJobTools(server: ToolServer, client: GrimmoryClient, formatter: ResponseFormatter): void {
  type Outcome<T> = ({ ok: true } & T) | { ok: false; response: FormattedResponse };

  /** The ID of the account the server is signed in as. */
  const accountId = async (signal: AbortSignal): Promise<Outcome<{ id: number }>> => {
    const me = await client.get<{ id?: number }>('users/me', undefined, { signal });
    if (!me.success) return { ok: false, response: failure(formatter, me) };
    const id = me.data?.id;
    if (typeof id !== 'number') {
      return { ok: false, response: formatter.formatError('Grimmory did not say which account this is, so its fetch jobs cannot be found.') };
    }
    return { ok: true, id };
  };

  const readJob = (jobId: string, signal: AbortSignal) =>
    client.get<{ task?: MetadataFetchJob }>(apiPath`/api/metadata/tasks/${jobId}`, undefined, { signal });

  /** The job, when this account started it. */
  const readOwnJob = async (jobId: string, signal: AbortSignal, forbidden?: string): Promise<Outcome<{ job: MetadataFetchJob }>> => {
    const me = await accountId(signal);
    if (!me.ok) return me;
    const notFound = `No fetch job with ID ${jobId} that this account started.`;
    const result = await readJob(jobId, signal);
    if (!result.success) {
      if (result.kind === 'http' && result.status === 404) return { ok: false, response: formatter.formatError(notFound) };
      return { ok: false, response: failure(formatter, result, { forbidden }) };
    }
    const job = result.data?.task;
    if (!job || job.initiatedBy !== me.id) return { ok: false, response: formatter.formatError(notFound) };
    return { ok: true, job };
  };

  /** Whether the account has the permission; true when Grimmory has not said what it may do. */
  const permits = (permission: Permission) => client.account === undefined || allows(client.account, permission);

  // -- grimmory_start_metadata_fetch -----------------------------------------

  server.registerTool(
    'grimmory_start_metadata_fetch',
    {
      title: 'Start a metadata fetch',
      description:
        'Start a metadata fetch job: Grimmory asks the metadata providers about up to 500 books of one library, or ' +
        'about all books of a library, in the background, and keeps what they find as proposals for review. It ' +
        "changes no book: this tool always asks for review, even when the library's fetch settings would apply the " +
        'results at once. The providers and fields are those of the fetch settings of the library, or the default ' +
        'ones. Grimmory runs one fetch at a time and skips books whose fields are all locked. The answer gives the ' +
        'job ID for grimmory_get_metadata_fetch, grimmory_review_metadata_fetch (which need the ' +
        `"${PERMISSION_LABELS.canEditMetadata}" permission) and grimmory_cancel_metadata_fetch. More than one book, ` +
        `or a library, needs the "${PERMISSION_LABELS.canBulkAutoFetchMetadata}" permission too, and, when the fetch ` +
        `settings apply results without review, "${PERMISSION_LABELS.canBulkCustomFetchMetadata}". ${RETRY_NOTE}`,
      inputSchema: StartMetadataFetchInputSchema,
      outputSchema: StartMetadataFetchOutputSchema,
      annotations: writeHints({ destructive: false, idempotent: false, external: true }),
      permission: 'canAccessTaskManager',
    },
    async (args, ctx) => {
      const signal = ctx.mcpReq.signal;
      const refuse = (reason: string) => formatter.formatError(`${reason} Nothing was started.`);

      let libraryId: number;
      let libraryName: string | undefined;
      let bookIds: number[] | undefined;
      let total: number | undefined;
      if (args.bookIds !== undefined) {
        const ids = [...new Set(args.bookIds)];
        // Read first: the job takes only books this account can see, and only books of one library.
        const result = await client.get<Book[]>('books/batch', { ids }, { signal });
        if (!result.success) return failure(formatter, result);
        const books = asArray(result.data);
        const found = new Set(books.map((book) => book.id));
        const missing = ids.filter((id) => !found.has(id));
        if (missing.length > 0) return refuse(`Not found, or not visible to this account: IDs ${missing.join(', ')}.`);
        const libraries = new Map<number | undefined, Book[]>();
        for (const book of books) libraries.set(book.libraryId, [...(libraries.get(book.libraryId) ?? []), book]);
        if (libraries.size > 1) {
          const groups = [...libraries.values()].map((group) => {
            const first = group[0]!;
            const name = first.libraryName ? `"${first.libraryName}" (library ${first.libraryId})` : `library ${first.libraryId ?? '?'}`;
            return `${name}: ${group.length === 1 ? 'book' : 'books'} ${group.map((book) => book.id).join(', ')}`;
          });
          return refuse(
            `The books are in ${libraries.size} libraries, ${groups.join('; ')}. A fetch job takes books of one library, ` +
              'whose fetch settings it uses: start one job per library.',
          );
        }
        const first = books[0]!;
        if (first.libraryId === undefined) return refuse('Grimmory did not say which library the books are in.');
        libraryId = first.libraryId;
        libraryName = first.libraryName;
        bookIds = ids;
        total = ids.length;
      } else {
        libraryId = args.libraryId!;
        const library = await client.get<Library>(apiPath`libraries/${libraryId}`, undefined, { signal });
        if (!library.success) {
          return failure(formatter, library, {
            notFound: `No library with ID ${libraryId}`,
            forbidden: `Library ${libraryId} is not assigned to this account`,
          });
        }
        libraryName = library.data?.name;
        total = await countBooks(client, signal, `library:${libraryId}`);
        if (total === 0) return refuse(`Library ${libraryId} has no books.`);
      }
      const where = libraryName ? `"${libraryName}" (library ${libraryId})` : `library ${libraryId}`;

      const settings = await client.get<AppSettingsSubset>('settings', undefined, { signal });
      if (!settings.success) return refuse(`Grimmory's fetch settings could not be read: ${settings.error}.`);
      const own = asArray(settings.data?.libraryMetadataRefreshOptions).find((options) => options.libraryId === libraryId);
      const options = own ?? settings.data?.defaultMetadataRefreshOptions ?? undefined;
      const whose = own ? `the fetch settings of ${where}` : 'the default fetch settings';
      if (!options) return refuse(`Grimmory's settings hold no fetch settings for ${where}.`);

      const named = namedProviders(options);
      const status = await client.get<MetadataProviderStatus[]>('metadata/providers', undefined, { signal });
      if (!status.success) return failure(formatter, status);
      const enabled = new Set<string>(
        asArray(status.data).flatMap((provider) => (provider.enabled && provider.name ? [provider.name] : [])),
      );
      const providers = named.filter((provider) => enabled.has(provider));
      if (providers.length === 0) {
        return refuse(
          `None of the providers in ${whose}${named.length > 0 ? ` (${andList(named)})` : ''} is enabled, so the job ` +
            "would find nothing. Enable one in Grimmory's metadata provider settings, or name another in the fetch settings.",
        );
      }

      const asksReview = options.reviewBeforeApply === true;
      const several = args.libraryId !== undefined || (bookIds?.length ?? 0) > 1;
      const lacks = (permission: Permission, why: string) =>
        refuse(`${why} needs the "${PERMISSION_LABELS[permission]}" permission, which this account lacks.`);
      if (several && !permits('canBulkAutoFetchMetadata')) {
        return lacks('canBulkAutoFetchMetadata', 'A fetch for more than one book, or for a library,');
      }
      if (several && !asksReview && !permits('canBulkCustomFetchMetadata')) {
        return lacks(
          'canBulkCustomFetchMetadata',
          `Since ${whose} apply results without review, this tool sends them with review turned on, which for more ` +
            'than one book or a library',
        );
      }

      const request = {
        refreshType: args.libraryId !== undefined ? 'LIBRARY' : 'BOOKS',
        ...(args.libraryId !== undefined ? { libraryId } : { bookIds }),
        // Without options Grimmory uses the library's own, which already ask for review.
        ...(asksReview ? {} : { refreshOptions: { ...options, reviewBeforeApply: true } }),
      };
      const started = await client.post<{ taskId?: string }>(
        'tasks/start',
        { taskType: 'REFRESH_METADATA_MANUAL', triggeredByCron: false, options: request },
        { signal },
      );
      if (!started.success) {
        if (started.kind === 'http' && started.status === 409) {
          return refuse(
            'Grimmory runs one metadata fetch at a time, and one is running now. Wait until it has finished; ' +
              'grimmory_get_metadata_fetch shows the progress of a job this account started.',
          );
        }
        return failure(formatter, started);
      }
      const jobId = started.data?.taskId;
      if (!jobId) return formatter.formatError('Grimmory accepted the fetch but gave no job ID.');

      // Grimmory records the job when it begins in the background: wait for that, so the job can be read at once.
      let job: MetadataFetchJob | undefined;
      for (const deadline = Date.now() + START_WAIT_MS; !signal.aborted; ) {
        const read = await readJob(jobId, signal);
        if (read.success) {
          job = read.data?.task;
          break;
        }
        if (!(read.kind === 'http' && read.status === 404) || Date.now() >= deadline) break;
        await new Promise((resolve) => setTimeout(resolve, START_POLL_MS));
      }

      const books = job?.totalBooks ?? total;
      const notAsked = named.filter((provider) => !providers.includes(provider));
      const state = !job
        ? 'Grimmory has not begun it yet.'
        : job.status === 'IN_PROGRESS'
          ? `It is running: ${job.completed ?? 0} of ${count(books ?? 0, 'book')} done.`
          : `It has ${statusWord(job.status)} already.`;
      const data = {
        jobId,
        libraryId,
        ...(books === undefined ? {} : { books }),
        providers,
        ...(notAsked.length > 0 ? { notEnabled: notAsked } : {}),
        ...(job?.status ? { status: job.status } : {}),
      };
      const keeps = 'Grimmory keeps what the providers find for review and changes no book.';
      const follow =
        'Follow it and review the proposals with grimmory_get_metadata_fetch and this job ID; ' +
        'grimmory_cancel_metadata_fetch stops it.';
      return formatter.format(data, args.response_format, {
        extras: { notes: [state, keeps, follow], markdown: [] },
        markdown: () =>
          [
            `Started fetch job ${jobId} for ${books === undefined ? 'the books' : count(books, 'book')} of ${where}, ` +
              `asking ${andList(providers)} as ${whose} say. ${keeps}`,
            notAsked.length > 0 ? `Not enabled, so not asked: ${andList(notAsked)}.` : undefined,
            state,
            follow,
          ]
            .filter(Boolean)
            .join(' '),
      });
    },
  );

  // -- grimmory_get_metadata_fetch -------------------------------------------

  server.registerTool(
    'grimmory_get_metadata_fetch',
    {
      title: 'Show a metadata fetch',
      description:
        'Show a metadata fetch job this account started: its progress and its proposals left to review, ' +
        `${PROPOSALS_PER_PAGE} books a page. For each book it lists the fields whose fetched value differs from the ` +
        "book's value now, marking locked ones, and a fetched cover. Without jobId, lists this account's finished " +
        "jobs with proposals left; read a running or stopped job by its ID. Grimmory's clean-up task removes jobs " +
        'that finished more than three days before.',
      inputSchema: GetMetadataFetchInputSchema,
      outputSchema: GetMetadataFetchOutputSchema,
      annotations: READ_ONLY,
      permission: 'canEditMetadata',
    },
    async (args, ctx) => {
      const signal = ctx.mcpReq.signal;
      if (args.jobId === undefined) {
        const me = await accountId(signal);
        if (!me.ok) return me.response;
        const active = await client.get<MetadataFetchSummary[]>('/api/metadata/tasks/active', undefined, { signal });
        if (!active.success) return failure(formatter, active);
        const ids = asArray(active.data).flatMap((summary) => (summary.taskId ? [summary.taskId] : []));
        const reads = await mapWithLimit(ids, 5, (id) => readJob(id, signal));
        const jobs: JobSummary[] = [];
        for (const read of reads) {
          if (!read.success) {
            // A job removed since it was listed.
            if (read.kind === 'http' && read.status === 404) continue;
            return failure(formatter, read);
          }
          const job = read.data?.task;
          const left = asArray(job?.proposals).length;
          if (!job?.id || job.initiatedBy !== me.id || left === 0) continue;
          jobs.push({
            jobId: job.id,
            status: job.status,
            totalBooks: job.totalBooks,
            startedAt: job.startedAt,
            completedAt: job.completedAt,
            proposalsLeft: left,
          });
        }
        jobs.sort((a, b) => String(b.startedAt ?? '').localeCompare(String(a.startedAt ?? '')));
        return formatter.format({ jobs }, args.response_format, {
          markdown: (data) => describeJobList(data.jobs),
          extras: { notes: [BY_ID], markdown: [] },
        });
      }

      const own = await readOwnJob(args.jobId, signal);
      if (!own.ok) return own.response;
      const job = own.job;
      const proposals = asArray(job.proposals)
        .filter((proposal): proposal is MetadataProposal & { proposalId: number; bookId: number } =>
          typeof proposal.proposalId === 'number' && typeof proposal.bookId === 'number',
        )
        .sort((a, b) => a.bookId - b.bookId || a.proposalId - b.proposalId);
      const pages = Math.max(1, Math.ceil(proposals.length / PROPOSALS_PER_PAGE));
      if (args.page >= pages) {
        return formatter.formatError(`Job ${args.jobId} has ${count(pages, 'page')} of proposals: page goes up to ${pages - 1}.`);
      }
      const page = proposals.slice(args.page * PROPOSALS_PER_PAGE, (args.page + 1) * PROPOSALS_PER_PAGE);
      const read = await readBooks(
        client,
        page.map((proposal) => proposal.bookId),
        signal,
        undefined,
        { withDescription: true },
      );
      if (read.failed) return failure(formatter, read.failed);
      const books = new Map(read.books.map((book) => [book.id, book]));
      const view: JobView = {
        jobId: args.jobId,
        status: job.status,
        completed: job.completed,
        totalBooks: job.totalBooks,
        startedAt: job.startedAt,
        completedAt: job.completedAt,
        proposalsLeft: proposals.length,
        page: args.page,
        pages,
        proposals: page.map((proposal) => {
          const book = books.get(proposal.bookId);
          if (!book) return { proposalId: proposal.proposalId, bookId: proposal.bookId, missing: true as const, changes: [] };
          return {
            proposalId: proposal.proposalId,
            bookId: proposal.bookId,
            title: bookTitle(book),
            changes: proposedChanges(proposal.metadataJson, book).map((change) => ({
              ...change,
              ...(change.now === undefined ? {} : { now: shown(change.now) }),
              fetched: shown(change.fetched),
            })),
          };
        }),
      };
      return formatter.format(view, args.response_format, { markdown: describeJob, extras: { notes: jobNotes(view), markdown: [] } });
    },
  );

  // -- grimmory_review_metadata_fetch ----------------------------------------

  server.registerTool(
    'grimmory_review_metadata_fetch',
    {
      title: 'Review a metadata fetch',
      description:
        'Accept or reject proposals of a finished metadata fetch job this account started, at most 50 accepted a ' +
        'call. An accepted proposal applies the fields given, by default every field that differs and is not ' +
        'locked, or with onlyEmpty only those that are empty in the book now; a fetched cover in fields, or by ' +
        "default, replaces the book's cover. Locked fields that fields names are refused. It first checks every " +
        'book, and a refusal changes nothing; then it updates one book at a time, as grimmory_update_book_metadata ' +
        'does, and marks the proposals accepted. Rejected proposals change nothing. The job stays. ' +
        `${FILE_NOTE} ${PATH_CHECK_NOTE} ` +
        `${confirmWhenNote(`With more than ${CONFIRM_ABOVE} books to change, or when ${PATH_RISK}`)} ${RETRY_NOTE}`,
      inputSchema: ReviewMetadataFetchInputSchema,
      outputSchema: ReviewMetadataFetchOutputSchema,
      annotations: writeHints({ destructive: true, idempotent: true, external: true }),
      permission: 'canEditMetadata',
    },
    async (args, ctx) => {
      const signal = ctx.mcpReq.signal;
      const accept = args.accept ?? [];
      const reject = args.reject ?? [];
      const refuse = (reason: string) => formatter.formatError(`${reason} Nothing was changed.`);
      const confirm = confirmation(formatter, 'grimmory_review_metadata_fetch', args);
      if (confirm.refusal) return confirm.refusal;

      const own = await readOwnJob(args.jobId, signal);
      if (!own.ok) return own.response;
      if (own.job.status === 'IN_PROGRESS') {
        return refuse(
          `Job ${args.jobId} is still running: review its proposals once it has finished, or stop it with ` +
            'grimmory_cancel_metadata_fetch first.',
        );
      }
      const left = new Map(
        asArray(own.job.proposals).flatMap((proposal) => (typeof proposal.proposalId === 'number' ? [[proposal.proposalId, proposal]] : [])),
      );
      const unknown = [...accept.map((entry) => entry.proposalId), ...reject].filter((id) => !left.has(id));
      if (unknown.length > 0) {
        return refuse(
          `Not among the proposals of job ${args.jobId} left to review: ${unknown.join(', ')}. grimmory_get_metadata_fetch ` +
            'lists them.',
        );
      }

      // Read the books of the accepted proposals; the progress counts these reads, the checks and the updates.
      const progress = new Progress(ctx, 2 * accept.length + reject.length);
      const bookIds = accept.map((entry) => left.get(entry.proposalId)!.bookId!);
      const read = await readBooks(client, bookIds, signal, progress, { withDescription: true });
      if (read.failed) return failure(formatter, read.failed);
      if (read.missing.length > 0) {
        return refuse(
          `These books no longer exist, or this account cannot see them: ${read.missing.join(', ')}. Reject their ` +
            'proposals instead.',
        );
      }
      const books = new Map(read.books.map((book) => [book.id, book]));

      interface Plan {
        proposalId: number;
        book: Book;
        change: Record<string, unknown>;
        cover?: string;
        onlyEmpty: boolean;
        view: AcceptedView;
      }
      const plans: Plan[] = [];
      const problems: string[] = [];
      for (const entry of accept) {
        const proposal = left.get(entry.proposalId)!;
        const fetched = proposal.metadataJson;
        const book = books.get(proposal.bookId)!;
        const changes = proposedChanges(fetched, book);
        const byField = new Map(changes.map((change) => [change.field, change]));
        const view: AcceptedView = { proposalId: entry.proposalId, bookId: book.id!, title: bookTitle(book), applied: [] };
        let chosen: FieldChange[];
        if (entry.fields) {
          const noValue = entry.fields.filter((field) => (field === 'cover' ? !fetchedCover(fetched) : isEmptyValue(fetched?.[field])));
          if (noValue.length > 0) {
            problems.push(`proposal ${entry.proposalId} has no value for ${andList(noValue)}`);
            continue;
          }
          const locked = entry.fields.filter((field) => byField.get(field)?.locked);
          if (locked.length > 0) {
            problems.push(`book ${book.id} has ${andList(locked)} locked`);
            continue;
          }
          chosen = entry.fields.flatMap((field) => {
            const change = byField.get(field);
            return change ? [change] : [];
          });
          const same = entry.fields.filter((field) => !byField.has(field));
          if (same.length > 0) view.same = same;
        } else {
          chosen = changes.filter((change) => !change.locked);
          const locked = changes.filter((change) => change.locked).map((change) => change.field);
          if (locked.length > 0) view.locked = locked;
        }
        if (entry.onlyEmpty) {
          // The cover only when fields names it: a book nearly always has one.
          const kept = chosen
            .filter((change) => (change.field === 'cover' ? !entry.fields?.includes('cover') : change.now !== undefined))
            .map((change) => change.field);
          chosen = chosen.filter((change) => !kept.includes(change.field));
          if (kept.length > 0) view.kept = kept;
        }
        const change = Object.fromEntries(
          chosen.filter((item) => item.field !== 'cover').map((item) => [item.field, fetched?.[item.field]]),
        );
        const cover = chosen.some((item) => item.field === 'cover') ? fetchedCover(fetched) : undefined;
        plans.push({ proposalId: entry.proposalId, book, change, ...(cover ? { cover } : {}), onlyEmpty: entry.onlyEmpty, view });
      }
      if (problems.length > 0) {
        return refuse(
          `${problems.join('; ')}. Name other fields, leave fields out for every unlocked field that differs, or ` +
            'unlock fields with grimmory_toggle_field_locks first.',
        );
      }

      const writing = plans.filter((plan) => Object.keys(plan.change).length > 0 || plan.cover !== undefined);
      const files = writing.length > 0 ? await checkFileSettings(client, signal, writing.map((plan) => plan.book)) : undefined;
      if (files && !files.ok) return formatter.formatError(files.refusal);
      if (files) {
        const paths = await checkMetadataChanges(
          client,
          signal,
          files,
          writing.map((plan) => ({ book: plan.book, change: plan.change })),
          progress,
        );
        const refusal = pathRefusal(formatter, paths);
        if (refusal) return refusal;
        const risk = pathRiskNote(paths);
        if ((writing.length > CONFIRM_ABOVE || risk) && !confirm.confirmed) {
          const fieldsOf = (plan: Plan) => [...Object.keys(plan.change), ...(plan.cover ? ['cover'] : [])];
          const note = [files.autoMove ? PREVIEW_MOVES_NOTE : undefined, risk].filter(Boolean).join('\n\n');
          return confirm.preview({
            change:
              `This would change ${count(writing.length, 'book')} from job ${args.jobId}` +
              (reject.length > 0 ? ` and reject ${count(reject.length, 'proposal')}.` : '.'),
            items: writing.map((plan) => `${plan.book.id}: ${bookTitle(plan.book)}: ${andList(fieldsOf(plan))}`),
            ...(note ? { note } : {}),
          });
        }
      }

      const accepted: AcceptedView[] = [];
      const rejected: number[] = [];
      const done = () => ({ jobId: args.jobId, accepted, rejected });
      /** A step failed: say what was done before it and what was not. */
      const stopped = (what: string, error: string, notDone: number[]) => {
        const report = { ...done(), stopped: `${what} failed, so the review stopped there: ${error}.`, notDone };
        return formatter.format(report, args.response_format, {
          isError: true,
          markdown: (view) =>
            [
              view.stopped,
              describeReview(view) || 'Nothing was changed before.',
              notDone.length > 0 ? `Not done: proposals ${notDone.join(', ')}.` : undefined,
            ]
              .filter(Boolean)
              .join('\n'),
        });
      };
      const mark = (proposalId: number, status: 'ACCEPTED' | 'REJECTED') =>
        client.post<void>(apiPath`/api/metadata/tasks/${args.jobId}/proposals/${proposalId}/status`, undefined, {
          params: { status },
          signal,
        });
      const remaining = (index: number) => [...plans.slice(index).map((plan) => plan.proposalId), ...reject];

      for (const [index, plan] of plans.entries()) {
        const bookId = plan.book.id!;
        if (Object.keys(plan.change).length > 0 || plan.cover !== undefined) {
          const result = await client.put<BookMetadata>(
            apiPath`books/${bookId}/metadata`,
            // clearFlags is always an object: Grimmory fails on an explicit null.
            { metadata: plan.cover ? { ...plan.change, thumbnailUrl: plan.cover } : plan.change, clearFlags: {} },
            {
              // The default REPLACE_ALL would empty every field that is left out.
              params: { replaceMode: plan.onlyEmpty ? 'REPLACE_MISSING' : 'REPLACE_WHEN_PROVIDED', mergeCategories: false },
              signal,
              timeoutMs: client.config.longTimeoutMs,
            },
          );
          if (!result.success) return stopped(`Updating book ${bookId}`, result.error, remaining(index));
          plan.view.applied = Object.keys(plan.change) as ProposalField[];
          if (plan.cover) {
            // Grimmory goes on without the cover when it cannot download the image: only a new date shows that it took it.
            const slot = coverSlot(plan.book);
            const date = result.data?.[slot.date];
            if (date !== undefined && date !== null && date !== plan.book.metadata?.[slot.date]) {
              plan.view.applied.push('cover');
              plan.view.coverNote = coverWriteNote(plan.book.primaryFile, files?.ok ? files.fileWrites : undefined);
            } else {
              plan.view.coverNote = `Grimmory could not download the fetched image, so the ${slot.name} stayed as it was`;
            }
          }
        }
        progress.step(`Updated "${bookTitle(plan.book)}"`);
        const marked = await mark(plan.proposalId, 'ACCEPTED');
        if (!marked.success) {
          accepted.push(plan.view);
          return stopped(`Marking proposal ${plan.proposalId} accepted`, marked.error, remaining(index + 1));
        }
        accepted.push(plan.view);
      }
      for (const [index, proposalId] of reject.entries()) {
        const marked = await mark(proposalId, 'REJECTED');
        if (!marked.success) return stopped(`Rejecting proposal ${proposalId}`, marked.error, reject.slice(index));
        rejected.push(proposalId);
        progress.step(`Rejected proposal ${proposalId}`);
      }

      let moves: Extras | undefined;
      if (files?.ok && files.autoMove !== false) {
        const before = writing.map((plan) => plan.book);
        const after = await readBooks(client, before.map((book) => book.id!), signal);
        const unread = before.flatMap((book) => (after.books.some((item) => item.id === book.id) ? [] : [book.id!]));
        moves = movesExtras(files.autoMove, fileMoves(before, after.books), after.books, unread);
      }
      return formatter.format(done(), args.response_format, { markdown: describeReview, ...(moves ? { extras: moves } : {}) });
    },
  );

  // -- grimmory_cancel_metadata_fetch ----------------------------------------

  server.registerTool(
    'grimmory_cancel_metadata_fetch',
    {
      title: 'Stop a metadata fetch',
      description:
        'Stop a running metadata fetch job this account started. Grimmory stops before its next book; the proposals ' +
        'of the books done stay for review with grimmory_get_metadata_fetch. It reads the job first, which needs the ' +
        `"${PERMISSION_LABELS.canEditMetadata}" permission too. ${RETRY_NOTE}`,
      inputSchema: CancelMetadataFetchInputSchema,
      outputSchema: CancelMetadataFetchOutputSchema,
      annotations: writeHints({ destructive: false, idempotent: true }),
      permission: 'canAccessTaskManager',
    },
    async (args, ctx) => {
      const signal = ctx.mcpReq.signal;
      const own = await readOwnJob(
        args.jobId,
        signal,
        `Reading fetch jobs needs the "${PERMISSION_LABELS.canEditMetadata}" permission, and this tool reads the job first`,
      );
      if (!own.ok) return own.response;
      const job = own.job;
      if (job.status !== 'IN_PROGRESS') {
        return formatter.formatError(`Job ${args.jobId} is not running: it has ${statusWord(job.status)}. Nothing was stopped.`);
      }
      const result = await client.delete<void>(apiPath`tasks/${args.jobId}/cancel`, undefined, { signal });
      if (!result.success) {
        if (result.kind === 'http' && result.status === 404) {
          return formatter.formatError(`Job ${args.jobId} is not running any more. Nothing was stopped.`);
        }
        return failure(formatter, result);
      }
      return formatter.message(
        `Asked Grimmory to stop job ${args.jobId}; it stops before its next book. ${job.completed ?? 0} of ` +
          `${count(job.totalBooks ?? 0, 'book')} were done when asked; their proposals stay for review with ` +
          'grimmory_get_metadata_fetch.',
        'json',
        { jobId: args.jobId, completed: job.completed ?? 0, totalBooks: job.totalBooks ?? 0 },
      );
    },
  );
}
