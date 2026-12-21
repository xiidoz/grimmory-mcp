// ============================================================================
// Metadata fetch jobs, after the read tests
// ============================================================================
//
// Grimmory's container resolves no outside names (see integration/compose.yaml), so an enabled provider finds
// nothing, and a job proposes each book's own values. The tests change books after the fetch, so that the
// proposals differ from them.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Book } from "../../../src/types.js";
import { accounts, asAdmin, bookId, changeSetting } from "../helpers.js";

const EPUB = "Workbench/Northanger Abbey.epub";
const CBZ = "Workbench/Little Nemo in Slumberland 001.cbz";
const MP3 = "Workbench/The Tell-Tale Heart.mp3";

interface Change {
  field: string;
  now?: unknown;
  fetched: unknown;
  locked?: true;
}

interface Job {
  jobId: string;
  status: string;
  completed: number;
  totalBooks: number;
  proposalsLeft: number;
  proposals: { proposalId: number; bookId: number; changes: Change[] }[];
}

const as = accounts();
const read = (file: string) => asAdmin<Book>("GET", `books/${bookId(file)}`);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type ProviderSettings = Record<string, Record<string, unknown> | null>;
/** Enable these providers, as Grimmory lists them in its settings; returns a function that puts them back. */
const enable = (...providers: string[]) =>
  changeSetting<ProviderSettings>("METADATA_PROVIDER_SETTINGS", "metadataProviderSettings", (settings) => ({
    ...settings,
    ...Object.fromEntries(
      providers.map((provider) => [provider, { ...settings[provider], enabled: true, ...(provider === "google" ? { apiKey: "no-key" } : {}) }]),
    ),
  }));

async function getJob(jobId: string): Promise<Job> {
  const result = await as.call("admin", "grimmory_get_metadata_fetch", { jobId });
  expect(result.isError, result.text).toBe(false);
  return result.json<Job>();
}

/** The job once it is no longer running. */
async function settled(jobId: string): Promise<Job> {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    const job = await getJob(jobId);
    if (job.status !== "IN_PROGRESS") return job;
    await sleep(250);
  }
  throw new Error(`Job ${jobId} is still running.`);
}

const restore: (() => Promise<void>)[] = [];

afterAll(async () => {
  try {
    for (const undo of restore.reverse()) await undo();
  } finally {
    await as.close();
  }
});

describe("with no provider enabled", () => {
  it("starts nothing, since the job would find nothing", async () => {
    const result = await as.call("admin", "grimmory_start_metadata_fetch", { bookIds: [bookId(EPUB)] });

    expect(result.isError).toBe(true);
    expect(result.text).toContain("is enabled, so the job would find nothing.");
    expect(result.text).toContain("Nothing was started.");
  });

  it("offers the editor the tools that read and review jobs, but not those that start and stop them", async () => {
    const tools = await as.listTools("editor");

    expect(tools).toEqual(expect.arrayContaining(["grimmory_get_metadata_fetch", "grimmory_review_metadata_fetch"]));
    expect(tools).not.toContain("grimmory_start_metadata_fetch");
    expect(tools).not.toContain("grimmory_cancel_metadata_fetch");
  });
});

describe("with Google enabled, which finds nothing here", () => {
  let jobId: string;
  let proposalOf: (file: string) => number;
  let publisher: string;
  let comicTitle: string;

  beforeAll(async () => {
    restore.push(await enable("google"));
    const comic = await read(CBZ);
    publisher = comic.metadata?.publisher ?? "";
    comicTitle = comic.metadata?.title ?? "";
    expect(publisher, "the comic's publisher").not.toBe("");
    restore.push(async () => {
      await asAdmin("PUT", `books/${bookId(CBZ)}/metadata?replaceMode=REPLACE_WHEN_PROVIDED`, {
        metadata: { title: comicTitle, publisher },
        clearFlags: {},
      });
      await as.call("editor", "grimmory_toggle_field_locks", { bookIds: [bookId(EPUB)], fields: ["titleLocked"], locked: false });
    });
  });

  it("refuses the editor, who may not start jobs", async () => {
    await as.expectWithheld("editor", "grimmory_start_metadata_fetch", { bookIds: [bookId(EPUB)] });
  });

  it("starts a job for books of one library, which proposes the books' own values", async () => {
    const result = await as.call("admin", "grimmory_start_metadata_fetch", { bookIds: [bookId(EPUB), bookId(CBZ), bookId(MP3)] });

    expect(result.isError, result.text).toBe(false);
    const started = result.json<{ jobId: string; libraryId: number; books: number; providers: string[] }>();
    expect(started).toMatchObject({ libraryId: (await read(EPUB)).libraryId, books: 3, providers: ["Google"] });
    jobId = started.jobId;

    const job = await settled(jobId);
    expect(job).toMatchObject({ status: "COMPLETED", totalBooks: 3, proposalsLeft: 3 });
    expect(job.proposals.map((proposal) => proposal.changes)).toEqual([[], [], []]);
    const byBook = new Map(job.proposals.map((proposal) => [proposal.bookId, proposal.proposalId]));
    proposalOf = (file) => byBook.get(bookId(file))!;
  });

  it("shows the fields changed since the fetch, marking locked ones", async () => {
    const epub = await as.call("editor", "grimmory_update_book_metadata", { bookId: bookId(EPUB), metadata: { title: "Northanger Abbey (changed)" } });
    expect(epub.isError, epub.text).toBe(false);
    const comic = await as.call("editor", "grimmory_update_book_metadata", {
      bookId: bookId(CBZ),
      metadata: { title: "Little Nemo (changed)" },
      clear: ["publisher"],
    });
    expect(comic.isError, comic.text).toBe(false);
    const locked = await as.call("editor", "grimmory_toggle_field_locks", { bookIds: [bookId(EPUB)], fields: ["titleLocked"], locked: true });
    expect(locked.isError, locked.text).toBe(false);

    const job = await getJob(jobId);

    const changes = new Map(job.proposals.map((proposal) => [proposal.bookId, proposal.changes]));
    expect(changes.get(bookId(EPUB))).toEqual([{ field: "title", now: "Northanger Abbey (changed)", fetched: "Northanger Abbey", locked: true }]);
    expect(changes.get(bookId(CBZ))).toEqual([
      { field: "title", now: "Little Nemo (changed)", fetched: comicTitle },
      { field: "publisher", fetched: publisher },
    ]);
    expect(changes.get(bookId(MP3))).toEqual([]);
  });

  it("takes only jobs the account started", async () => {
    const other = await as.call("editor", "grimmory_get_metadata_fetch", { jobId });
    const list = await as.call("editor", "grimmory_get_metadata_fetch", {});
    const own = await as.call("admin", "grimmory_get_metadata_fetch", {});

    expect(other.text).toBe(`Error: No fetch job with ID ${jobId} that this account started.`);
    expect(list.json()).toEqual({ jobs: [], notes: ["A running or stopped job is read by its ID."] });
    expect(own.json<{ jobs: { jobId: string; proposalsLeft: number }[] }>().jobs).toEqual(
      expect.arrayContaining([expect.objectContaining({ jobId, proposalsLeft: 3 })]),
    );
  });

  it("refuses to apply a locked field and changes nothing", async () => {
    const result = await as.call("admin", "grimmory_review_metadata_fetch", {
      jobId,
      accept: [{ proposalId: proposalOf(EPUB), fields: ["title"] }],
    });

    expect(result.isError).toBe(true);
    expect(result.text).toContain(`book ${bookId(EPUB)} has title locked`);
    expect((await read(EPUB)).metadata?.title).toBe("Northanger Abbey (changed)");
    expect((await getJob(jobId)).proposalsLeft).toBe(3);
  });

  it("applies proposals, only the empty fields where asked, and rejects one", async () => {
    const unlocked = await as.call("editor", "grimmory_toggle_field_locks", { bookIds: [bookId(EPUB)], fields: ["titleLocked"], locked: false });
    expect(unlocked.isError, unlocked.text).toBe(false);

    const result = await as.call("admin", "grimmory_review_metadata_fetch", {
      jobId,
      accept: [{ proposalId: proposalOf(EPUB) }, { proposalId: proposalOf(CBZ), onlyEmpty: true }],
      reject: [proposalOf(MP3)],
    });

    expect(result.isError, result.text).toBe(false);
    expect(result.json()).toEqual({
      jobId,
      accepted: [
        { proposalId: proposalOf(EPUB), bookId: bookId(EPUB), title: "Northanger Abbey (changed)", applied: ["title"] },
        { proposalId: proposalOf(CBZ), bookId: bookId(CBZ), title: "Little Nemo (changed)", applied: ["publisher"], kept: ["title"] },
      ],
      rejected: [proposalOf(MP3)],
    });
    expect((await read(EPUB)).metadata?.title).toBe("Northanger Abbey");
    expect((await read(CBZ)).metadata).toMatchObject({ title: "Little Nemo (changed)", publisher });
    expect((await getJob(jobId)).proposalsLeft).toBe(0);
    const own = await as.call("admin", "grimmory_get_metadata_fetch", {});
    expect(own.json<{ jobs: { jobId: string }[] }>().jobs.map((job) => job.jobId)).not.toContain(jobId);
  });

  it("runs one fetch at a time, and stops a running job", async () => {
    // GoodReads waits up to 1.5 seconds after each book, so a job over a library runs for a while.
    restore.push(await enable("goodReads"));
    const reading = (await asAdmin<Book>("GET", `books/${bookId("Reading/Pride and Prejudice.epub")}`)).libraryId!;
    const started = await as.call("admin", "grimmory_start_metadata_fetch", { libraryId: reading });
    expect(started.isError, started.text).toBe(false);
    const running = started.json<{ jobId: string; books: number; providers: string[] }>();
    expect(running.providers).toEqual(["GoodReads", "Google"]);

    const second = await as.call("admin", "grimmory_start_metadata_fetch", { bookIds: [bookId(EPUB)] });
    expect(second.text).toContain("Grimmory runs one metadata fetch at a time, and one is running now.");

    const cancelled = await as.call("admin", "grimmory_cancel_metadata_fetch", { jobId: running.jobId });
    expect(cancelled.isError, cancelled.text).toBe(false);
    expect(cancelled.json<{ message: string }>().message).toContain(`Asked Grimmory to stop job ${running.jobId}; it stops before its next book.`);

    const job = await settled(running.jobId);
    expect(job.status).toBe("CANCELLED");
    expect(job.completed).toBeLessThan(running.books);
    const again = await as.call("admin", "grimmory_cancel_metadata_fetch", { jobId: running.jobId });
    expect(again.text).toBe(`Error: Job ${running.jobId} is not running: it has stopped. Nothing was stopped.`);
  });
});
