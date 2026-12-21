// ============================================================================
// Metadata fetch job tools: requests sent to a fake Grimmory (fetch is stubbed)
// ============================================================================

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { apiError, createHarness, empty, json, type Harness } from "./helpers/fake-grimmory.js";
import { createBook, createBrowsePage, createComic, createLibrary } from "./helpers/factories.js";
import { recordedAnswer } from "./helpers/recorded.js";
import type { Book, MetadataFetchJob, MetadataProposal } from "../src/types.js";

let h: Harness;

const JOB = "3f2a8c1e-7b4d-4e9a-9c1f-2d6b5e8a0f13";
const OTHER_JOB = "9b1d4e7a-2c3f-4a5b-8d6e-1f0a2b3c4d5e";
const JOB_PATH = `/api/metadata/tasks/${JOB}`;
/** The ID of the recorded admin, whom the fake signs in. */
const ME = 1;

/** Fetch settings that ask GoodReads, then Google, for the title and the publisher. */
const DEFAULT_OPTIONS = {
  libraryId: null,
  refreshCovers: false,
  mergeCategories: true,
  reviewBeforeApply: false,
  replaceMode: "REPLACE_MISSING",
  fieldOptions: { title: { p1: "GoodReads", p2: "Google" }, publisher: { p1: "GoodReads", p2: "Google" } },
};

function fetchSettings(library: object[] = []) {
  h.fake.on("GET", "/api/v1/settings", { defaultMetadataRefreshOptions: DEFAULT_OPTIONS, libraryMetadataRefreshOptions: library });
}

/** Grimmory's metadata providers, with these enabled. */
function providers(...enabled: string[]) {
  h.fake.on(
    "GET",
    "/api/v1/metadata/providers",
    ["GoodReads", "Google", "OpenLibrary"].map((name) => ({ name, enabled: enabled.includes(name) })),
  );
}

/** The settings a review reads before writing: no comic writes and no auto-move. */
function fileSettings(overrides: { cbx?: boolean; autoMove?: boolean } = {}) {
  h.fake.on("GET", "/api/v1/settings", {
    metadataPersistenceSettings: {
      moveFilesToLibraryPattern: overrides.autoMove ?? false,
      saveToOriginalFile: { cbx: { enabled: overrides.cbx ?? false }, epub: { enabled: false } },
    },
  });
}

function job(overrides: Partial<MetadataFetchJob> = {}): MetadataFetchJob {
  return {
    id: JOB,
    status: "COMPLETED",
    completed: 1,
    totalBooks: 1,
    startedAt: "2026-01-01T00:00:00Z",
    completedAt: "2026-01-01T00:01:00Z",
    initiatedBy: ME,
    proposals: [],
    ...overrides,
  };
}

function proposal(proposalId: number, bookId: number, metadataJson: Record<string, unknown>): MetadataProposal {
  return { proposalId, taskId: JOB, bookId, status: "FETCHED", fetchedAt: "2026-01-01T00:00:30Z", metadataJson };
}

/** Pride and Prejudice with these metadata fields changed. */
function book(metadata: Record<string, unknown> = {}, overrides: Partial<Book> = {}): Book {
  const recorded = createBook(overrides);
  return { ...recorded, metadata: { ...recorded.metadata, ...metadata } };
}

/**
 * What a provider found for Pride and Prejudice: the same title, another publisher, a subtitle the book lacks and
 * a cover. Grimmory fills the fields the provider left empty with the book's values, as the title here.
 */
const FETCHED = {
  bookId: 1,
  title: "Pride and Prejudice",
  subtitle: "A Novel",
  publisher: "Penguin Classics",
  authors: ["Jane Austen"],
  seriesNumber: 11,
  isbn13: null,
  thumbnailUrl: "https://covers.example/pp.jpg",
};

function serveJob(answer: MetadataFetchJob, path = JOB_PATH) {
  h.fake.on("GET", path, { task: answer });
}

const requests = () => h.fake.apiRequests.map((r) => `${r.method} ${r.path}`);

beforeEach(async () => {
  h = await createHarness();
});

afterEach(async () => {
  await h.close();
});

describe("grimmory_start_metadata_fetch", () => {
  it("starts a job for books of one library with its fetch settings, asking for review", async () => {
    h.fake.on("GET", "/api/v1/books/batch", [createBook()]);
    fetchSettings();
    providers("Google");
    h.fake.on("POST", "/api/v1/tasks/start", () => json({ taskId: JOB, taskType: "REFRESH_METADATA_MANUAL", status: "ACCEPTED" }, 202));
    serveJob(job({ status: "IN_PROGRESS", completed: 0 }));

    const result = await h.call("grimmory_start_metadata_fetch", { bookIds: [1], response_format: "markdown" });

    expect(result.isError, result.text).toBe(false);
    expect(requests()).toEqual([
      "GET /api/v1/books/batch",
      "GET /api/v1/settings",
      "GET /api/v1/metadata/providers",
      "POST /api/v1/tasks/start",
      `GET ${JOB_PATH}`,
    ]);
    expect(h.fake.find("POST", "/api/v1/tasks/start")!.body).toEqual({
      taskType: "REFRESH_METADATA_MANUAL",
      triggeredByCron: false,
      options: { refreshType: "BOOKS", bookIds: [1], refreshOptions: { ...DEFAULT_OPTIONS, reviewBeforeApply: true } },
    });
    expect(result.text).toBe(
      `Started fetch job ${JOB} for 1 book of "Reading" (library 1), asking Google as the default fetch settings say. ` +
        "Grimmory keeps what the providers find for review and changes no book. Not enabled, so not asked: GoodReads. It is " +
        "running: 0 of 1 book done. Follow it and review the proposals with grimmory_get_metadata_fetch and this job " +
        "ID; grimmory_cancel_metadata_fetch stops it.",
    );
  });

  it("starts a library's job without options when its own fetch settings ask for review", async () => {
    h.fake.on("GET", "/api/v1/libraries/1", createLibrary());
    h.fake.on("GET", "/api/v1/books/page", createBrowsePage([], { totalElements: 13 }));
    fetchSettings([{ ...DEFAULT_OPTIONS, libraryId: 1, reviewBeforeApply: true }]);
    providers("GoodReads", "Google");
    h.fake.on("POST", "/api/v1/tasks/start", () => json({ taskId: JOB, status: "ACCEPTED" }, 202));
    serveJob(job({ status: "IN_PROGRESS", completed: 0, totalBooks: 13 }));

    const result = await h.call("grimmory_start_metadata_fetch", { libraryId: 1 });

    expect(result.isError, result.text).toBe(false);
    expect(h.fake.find("POST", "/api/v1/tasks/start")!.body).toEqual({
      taskType: "REFRESH_METADATA_MANUAL",
      triggeredByCron: false,
      options: { refreshType: "LIBRARY", libraryId: 1 },
    });
    expect(result.json()).toEqual({
      jobId: JOB,
      libraryId: 1,
      books: 13,
      providers: ["GoodReads", "Google"],
      status: "IN_PROGRESS",
      notes: [
        "It is running: 0 of 13 books done.",
        "Grimmory keeps what the providers find for review and changes no book.",
        "Follow it and review the proposals with grimmory_get_metadata_fetch and this job ID; grimmory_cancel_metadata_fetch stops it.",
      ],
    });
  });

  it("refuses books of several libraries, naming them", async () => {
    h.fake.on("GET", "/api/v1/books/batch", [
      createBook(),
      createBook({ id: 5, libraryId: 2, libraryName: "Workbench" }),
      createBook({ id: 6, libraryId: 2, libraryName: "Workbench" }),
    ]);

    const result = await h.call("grimmory_start_metadata_fetch", { bookIds: [1, 5, 6] });

    expect(result.isError).toBe(true);
    expect(result.text).toBe(
      'Error: The books are in 2 libraries, "Reading" (library 1): book 1; "Workbench" (library 2): books 5, 6. A ' +
        "fetch job takes books of one library, whose fetch settings it uses: start one job per library. Nothing was started.",
    );
    expect(requests()).toEqual(["GET /api/v1/books/batch"]);
  });

  it("refuses IDs the account cannot see", async () => {
    h.fake.on("GET", "/api/v1/books/batch", [createBook()]);

    const result = await h.call("grimmory_start_metadata_fetch", { bookIds: [1, 99] });

    expect(result.text).toBe("Error: Not found, or not visible to this account: IDs 99. Nothing was started.");
    expect(h.fake.find("POST", "/api/v1/tasks/start")).toBeUndefined();
  });

  it("refuses when no provider of the fetch settings is enabled", async () => {
    h.fake.on("GET", "/api/v1/books/batch", [createBook()]);
    fetchSettings();
    providers("OpenLibrary");

    const result = await h.call("grimmory_start_metadata_fetch", { bookIds: [1] });

    expect(result.isError).toBe(true);
    expect(result.text).toContain("None of the providers in the default fetch settings (GoodReads and Google) is enabled");
    expect(h.fake.find("POST", "/api/v1/tasks/start")).toBeUndefined();
  });

  it('refuses to send review for several books without "Bulk Custom Fetch Metadata"', async () => {
    const admin = recordedAnswer<{ permissions: Record<string, boolean> }>("user-admin");
    h.fake.on("GET", "/api/v1/users/me", {
      ...admin,
      permissions: { ...admin.permissions, admin: false, canBulkCustomFetchMetadata: false },
    });
    h.fake.on("GET", "/api/v1/books/batch", [createBook(), createBook({ id: 2 })]);
    fetchSettings();
    providers("Google");

    const result = await h.call("grimmory_start_metadata_fetch", { bookIds: [1, 2] });

    expect(result.isError).toBe(true);
    expect(result.text).toBe(
      "Error: Since the default fetch settings apply results without review, this tool sends them with review turned " +
        'on, which for more than one book or a library needs the "Bulk Custom Fetch Metadata" permission, which this ' +
        "account lacks. Nothing was started.",
    );
  });

  it("says when another fetch is running", async () => {
    h.fake.on("GET", "/api/v1/books/batch", [createBook()]);
    fetchSettings();
    providers("Google");
    h.fake.on("POST", "/api/v1/tasks/start", () => apiError(409, "A task of type REFRESH_METADATA_MANUAL is already running."));

    const result = await h.call("grimmory_start_metadata_fetch", { bookIds: [1] });

    expect(result.isError).toBe(true);
    expect(result.text).toContain("Grimmory runs one metadata fetch at a time, and one is running now.");
  });
});

describe("grimmory_get_metadata_fetch", () => {
  it("lists the fields that differ from the book now, marking locked ones and the cover", async () => {
    serveJob(job({ proposals: [proposal(7, 1, FETCHED)] }));
    h.fake.on("GET", "/api/v1/books/1", book({ publisherLocked: true }));

    const result = await h.call("grimmory_get_metadata_fetch", { jobId: JOB });

    expect(result.isError, result.text).toBe(false);
    expect(h.fake.find("GET", "/api/v1/books/1")!.query.get("withDescription")).toBe("true");
    expect(result.json()).toEqual({
      jobId: JOB,
      status: "COMPLETED",
      completed: 1,
      totalBooks: 1,
      startedAt: "2026-01-01T00:00:00Z",
      completedAt: "2026-01-01T00:01:00Z",
      proposalsLeft: 1,
      page: 0,
      pages: 1,
      proposals: [
        {
          proposalId: 7,
          bookId: 1,
          title: "Pride and Prejudice",
          changes: [
            { field: "subtitle", fetched: "A Novel" },
            { field: "publisher", now: "Standard Ebooks", fetched: "Penguin Classics", locked: true },
            { field: "cover", fetched: "https://covers.example/pp.jpg" },
          ],
        },
      ],
      notes: ["Apply or reject them with grimmory_review_metadata_fetch; locked fields are left out unless unlocked first."],
    });
  });

  it("shows them in Markdown", async () => {
    serveJob(job({ proposals: [proposal(7, 1, FETCHED), proposal(8, 2, { title: "Pride and Prejudice" })] }));
    h.fake.on("GET", "/api/v1/books/1", book({ publisherLocked: true }));
    h.fake.on("GET", "/api/v1/books/2", () => apiError(404, "Book not found"));

    const result = await h.call("grimmory_get_metadata_fetch", { jobId: JOB, response_format: "markdown" });

    expect(result.text).toBe(
      [
        `# Fetch job ${JOB}`,
        "",
        "Finished, 1 book · 2 proposals left to review",
        "",
        '## Proposal 7: book 1 "Pride and Prejudice"',
        '- subtitle: empty → "A Novel"',
        '- publisher (locked): "Standard Ebooks" → "Penguin Classics"',
        "- cover: https://covers.example/pp.jpg",
        "",
        "## Proposal 8: book 2",
        "The book no longer exists, or this account cannot see it: reject this proposal.",
        "",
        "Apply or reject them with grimmory_review_metadata_fetch; locked fields are left out unless unlocked first.",
      ].join("\n"),
    );
  });

  it("shows 20 books a page", async () => {
    const proposals = Array.from({ length: 25 }, (_, index) => proposal(100 + index, index + 1, { title: "Pride and Prejudice" }));
    serveJob(job({ totalBooks: 25, proposals }));
    h.fake.on("GET", /^\/api\/v1\/books\/\d+$/, (request) => json(book({}, { id: Number(request.path.split("/").pop()) })));

    const second = await h.call("grimmory_get_metadata_fetch", { jobId: JOB, page: 1 });
    const beyond = await h.call("grimmory_get_metadata_fetch", { jobId: JOB, page: 2 });

    expect(second.json<{ proposals: { bookId: number }[] }>().proposals.map((p) => p.bookId)).toEqual([21, 22, 23, 24, 25]);
    expect(beyond.text).toBe(`Error: Job ${JOB} has 2 pages of proposals: page goes up to 1.`);
  });

  it.each([
    { what: "another account started", answer: () => json({ task: job({ initiatedBy: 2 }) }) },
    { what: "Grimmory does not have", answer: () => apiError(404, "Not found") },
  ])("refuses a job $what in the same words", async ({ answer }) => {
    h.fake.on("GET", JOB_PATH, answer);

    const result = await h.call("grimmory_get_metadata_fetch", { jobId: JOB });

    expect(result.text).toBe(`Error: No fetch job with ID ${JOB} that this account started.`);
  });

  it("without a job ID lists only this account's jobs with proposals left", async () => {
    const third = "0c4b8a2d-6e1f-4d3a-9b7c-5a2e8f1d3b6c";
    h.fake.on("GET", "/api/metadata/tasks/active", [{ taskId: JOB }, { taskId: OTHER_JOB }, { taskId: third }]);
    serveJob(job({ totalBooks: 2, proposals: [proposal(7, 1, FETCHED), proposal(8, 2, FETCHED)] }));
    serveJob(job({ id: OTHER_JOB, initiatedBy: 2, proposals: [proposal(9, 1, FETCHED)] }), `/api/metadata/tasks/${OTHER_JOB}`);
    serveJob(job({ id: third, proposals: [] }), `/api/metadata/tasks/${third}`);

    const result = await h.call("grimmory_get_metadata_fetch", {});

    expect(result.json()).toEqual({
      jobs: [
        {
          jobId: JOB,
          status: "COMPLETED",
          totalBooks: 2,
          startedAt: "2026-01-01T00:00:00Z",
          completedAt: "2026-01-01T00:01:00Z",
          proposalsLeft: 2,
        },
      ],
      notes: ["A running or stopped job is read by its ID."],
    });
  });
});

describe("grimmory_review_metadata_fetch", () => {
  const status = (proposalId: number) => `/api/metadata/tasks/${JOB}/proposals/${proposalId}/status`;
  /** Grimmory's answer to the update: the new cover date shows that it took the cover. */
  const updated = () => json({ ...book().metadata, coverUpdatedOn: "2026-01-02T00:00:00.123Z" });

  it("applies the fields that differ and are not locked, with the cover, and marks the proposal accepted", async () => {
    serveJob(job({ proposals: [proposal(7, 1, FETCHED)] }));
    h.fake.on("GET", "/api/v1/books/1", book({ publisherLocked: true }));
    fileSettings();
    h.fake.on("PUT", "/api/v1/books/1/metadata", updated);
    h.fake.on("POST", status(7), () => empty());

    const result = await h.call("grimmory_review_metadata_fetch", { jobId: JOB, accept: [{ proposalId: 7 }], response_format: "markdown" });

    expect(result.isError, result.text).toBe(false);
    expect(requests()).toEqual([`GET ${JOB_PATH}`, "GET /api/v1/books/1", "GET /api/v1/settings", "PUT /api/v1/books/1/metadata", `POST ${status(7)}`]);
    const put = h.fake.find("PUT", "/api/v1/books/1/metadata")!;
    expect(put.body).toEqual({ metadata: { subtitle: "A Novel", thumbnailUrl: "https://covers.example/pp.jpg" }, clearFlags: {} });
    expect(Object.fromEntries(put.query)).toEqual({ replaceMode: "REPLACE_WHEN_PROVIDED", mergeCategories: "false" });
    expect(h.fake.find("POST", status(7))!.query.get("status")).toBe("ACCEPTED");
    expect(result.text).toBe(
      `Accepted 1 proposal of job ${JOB}:\n` +
        '- proposal 7, book 1 "Pride and Prejudice": applied subtitle and cover; left out, since locked: publisher; ' +
        '"Pride and Prejudice.epub" stays as it was: writing into EPUB files is off in Grimmory\'s Metadata ' +
        "Persistence settings.",
    );
  });

  it("with onlyEmpty applies only the empty fields, and the cover only when named", async () => {
    serveJob(job({ proposals: [proposal(7, 1, FETCHED)] }));
    h.fake.on("GET", "/api/v1/books/1", book());
    fileSettings();
    h.fake.on("PUT", "/api/v1/books/1/metadata", () => json(book().metadata));
    h.fake.on("POST", status(7), () => empty());

    const result = await h.call("grimmory_review_metadata_fetch", { jobId: JOB, accept: [{ proposalId: 7, onlyEmpty: true }] });

    expect(result.isError, result.text).toBe(false);
    const put = h.fake.find("PUT", "/api/v1/books/1/metadata")!;
    expect(put.body).toEqual({ metadata: { subtitle: "A Novel" }, clearFlags: {} });
    expect(put.query.get("replaceMode")).toBe("REPLACE_MISSING");
    expect(result.json()).toEqual({
      jobId: JOB,
      accepted: [{ proposalId: 7, bookId: 1, title: "Pride and Prejudice", applied: ["subtitle"], kept: ["publisher", "cover"] }],
      rejected: [],
    });
  });

  it("applies only the fields named, and says which already had the fetched value", async () => {
    serveJob(job({ proposals: [proposal(7, 1, FETCHED)] }));
    h.fake.on("GET", "/api/v1/books/1", book());
    fileSettings();
    h.fake.on("PUT", "/api/v1/books/1/metadata", () => json(book().metadata));
    h.fake.on("POST", status(7), () => empty());

    const result = await h.call("grimmory_review_metadata_fetch", {
      jobId: JOB,
      accept: [{ proposalId: 7, fields: ["publisher", "title"] }],
    });

    expect(h.fake.find("PUT", "/api/v1/books/1/metadata")!.body).toEqual({ metadata: { publisher: "Penguin Classics" }, clearFlags: {} });
    expect(result.json<{ accepted: unknown[] }>().accepted).toEqual([
      { proposalId: 7, bookId: 1, title: "Pride and Prejudice", applied: ["publisher"], same: ["title"] },
    ]);
  });

  it.each([
    { fields: ["publisher"], says: "book 1 has publisher locked" },
    { fields: ["isbn13"], says: "proposal 7 has no value for isbn13" },
  ])("refuses $fields and changes nothing: $says", async ({ fields, says }) => {
    serveJob(job({ proposals: [proposal(7, 1, FETCHED)] }));
    h.fake.on("GET", "/api/v1/books/1", book({ publisherLocked: true }));

    const result = await h.call("grimmory_review_metadata_fetch", { jobId: JOB, accept: [{ proposalId: 7, fields }] });

    expect(result.isError).toBe(true);
    expect(result.text).toContain(says);
    expect(result.text).toContain("Nothing was changed.");
    expect(requests()).toEqual([`GET ${JOB_PATH}`, "GET /api/v1/books/1"]);
  });

  it("refuses proposals that are not left in the job", async () => {
    serveJob(job({ proposals: [proposal(7, 1, FETCHED)] }));

    const result = await h.call("grimmory_review_metadata_fetch", { jobId: JOB, accept: [{ proposalId: 7 }], reject: [8] });

    expect(result.text).toBe(
      `Error: Not among the proposals of job ${JOB} left to review: 8. grimmory_get_metadata_fetch lists them. Nothing was changed.`,
    );
    expect(requests()).toEqual([`GET ${JOB_PATH}`]);
  });

  it("refuses while the job is running", async () => {
    serveJob(job({ status: "IN_PROGRESS", proposals: [proposal(7, 1, FETCHED)] }));

    const result = await h.call("grimmory_review_metadata_fetch", { jobId: JOB, reject: [7] });

    expect(result.text).toContain(`Job ${JOB} is still running`);
    expect(h.fake.find("POST", status(7))).toBeUndefined();
  });

  it("refuses a .cbr comic while Grimmory writes metadata into comics", async () => {
    serveJob(job({ proposals: [proposal(7, 1, FETCHED)] }));
    h.fake.on("GET", "/api/v1/books/1", createComic(1, "cbr"));
    fileSettings({ cbx: true });

    const result = await h.call("grimmory_review_metadata_fetch", { jobId: JOB, accept: [{ proposalId: 7 }] });

    expect(result.isError).toBe(true);
    expect(result.text).toContain("is a .cbr or .cb7 comic");
    expect(h.fake.find("PUT", "/api/v1/books/1/metadata")).toBeUndefined();
  });

  it("rejects proposals without changing a book", async () => {
    serveJob(job({ proposals: [proposal(7, 1, FETCHED), proposal(8, 2, FETCHED)] }));
    h.fake.on("POST", /\/proposals\/\d+\/status$/, () => empty());

    const result = await h.call("grimmory_review_metadata_fetch", { jobId: JOB, reject: [7, 8], response_format: "markdown" });

    expect(result.isError, result.text).toBe(false);
    expect(requests()).toEqual([`GET ${JOB_PATH}`, `POST ${status(7)}`, `POST ${status(8)}`]);
    expect(h.fake.apiRequests.slice(1).map((r) => r.query.get("status"))).toEqual(["REJECTED", "REJECTED"]);
    expect(result.text).toBe(`Rejected 2 proposals of job ${JOB}: 7, 8.`);
  });

  it("stops at an update that fails and says what was done", async () => {
    serveJob(job({ totalBooks: 2, proposals: [proposal(7, 1, FETCHED), proposal(8, 2, FETCHED)] }));
    h.fake.on("GET", "/api/v1/books/1", book());
    h.fake.on("GET", "/api/v1/books/2", book({}, { id: 2 }));
    fileSettings();
    h.fake.on("PUT", "/api/v1/books/1/metadata", updated);
    h.fake.on("PUT", "/api/v1/books/2/metadata", () => apiError(500, "boom"));
    h.fake.on("POST", /\/proposals\/\d+\/status$/, () => empty());

    const result = await h.call("grimmory_review_metadata_fetch", {
      jobId: JOB,
      accept: [{ proposalId: 7, fields: ["subtitle"] }, { proposalId: 8, fields: ["subtitle"] }],
    });

    expect(result.isError).toBe(true);
    expect(result.json<{ stopped: string }>().stopped).toContain("Updating book 2 failed, so the review stopped there:");
    expect(result.json()).toMatchObject({
      accepted: [{ proposalId: 7, bookId: 1, title: "Pride and Prejudice", applied: ["subtitle"] }],
      notDone: [8],
    });
    expect(h.fake.find("POST", status(8))).toBeUndefined();
  });

  it("lists the files Grimmory moved while auto-move is on", async () => {
    serveJob(job({ proposals: [proposal(7, 1, FETCHED)] }));
    fileSettings({ autoMove: true });
    h.fake.on("GET", "/api/v1/libraries", [createLibrary()]);
    const before = book();
    const moved = { ...before, primaryFile: { ...before.primaryFile, fileSubPath: "Penguin Classics" } };
    let reads = 0;
    h.fake.on("GET", "/api/v1/books/1", () => json((reads += 1) === 1 ? before : moved));
    h.fake.on("PUT", "/api/v1/books/1/metadata", () => json(before.metadata));
    h.fake.on("POST", status(7), () => empty());

    const result = await h.call("grimmory_review_metadata_fetch", { jobId: JOB, accept: [{ proposalId: 7, fields: ["publisher"] }] });

    expect(result.isError, result.text).toBe(false);
    expect(requests().at(-1)).toBe("GET /api/v1/books/1");
    expect(result.json()).toMatchObject({
      movedFiles: [{ bookId: 1, from: "Pride and Prejudice.epub", to: "Penguin Classics/Pride and Prejudice.epub" }],
    });
  });

  it("shows a preview first when it would change more than 10 books", async () => {
    const proposals = Array.from({ length: 11 }, (_, index) => proposal(100 + index, index + 1, FETCHED));
    serveJob(job({ totalBooks: 11, proposals }));
    h.fake.on("GET", /^\/api\/v1\/books\/\d+$/, (request) => json(book({}, { id: Number(request.path.split("/").pop()) })));
    fileSettings();
    h.fake.on("PUT", /^\/api\/v1\/books\/\d+\/metadata$/, () => json(book().metadata));
    h.fake.on("POST", /\/proposals\/\d+\/status$/, () => empty());
    const args = { jobId: JOB, accept: proposals.map((p) => ({ proposalId: p.proposalId!, fields: ["subtitle"] })) };

    const preview = await h.call("grimmory_review_metadata_fetch", args);
    expect(preview.text).toContain(`This would change 11 books from job ${JOB}.`);
    expect(h.fake.apiRequests.some((r) => r.method === "PUT")).toBe(false);

    const result = await h.confirmed("grimmory_review_metadata_fetch", args);
    expect(result.isError, result.text).toBe(false);
    expect(h.fake.apiRequests.filter((r) => r.method === "PUT")).toHaveLength(11);
  });
});

describe("grimmory_cancel_metadata_fetch", () => {
  it("stops a running job the account started", async () => {
    serveJob(job({ status: "IN_PROGRESS", completed: 3, totalBooks: 13 }));
    h.fake.on("DELETE", `/api/v1/tasks/${JOB}/cancel`, { taskId: JOB, cancelled: true });

    const result = await h.call("grimmory_cancel_metadata_fetch", { jobId: JOB });

    expect(result.isError, result.text).toBe(false);
    expect(requests()).toEqual([`GET ${JOB_PATH}`, `DELETE /api/v1/tasks/${JOB}/cancel`]);
    expect(result.json()).toEqual({
      message:
        `Asked Grimmory to stop job ${JOB}; it stops before its next book. 3 of 13 books were done when asked; their ` +
        "proposals stay for review with grimmory_get_metadata_fetch.",
      jobId: JOB,
      completed: 3,
      totalBooks: 13,
    });
  });

  it("says when the job stopped in the meantime", async () => {
    serveJob(job({ status: "IN_PROGRESS" }));
    h.fake.on("DELETE", `/api/v1/tasks/${JOB}/cancel`, () => apiError(404, "Task not found or not running"));

    const result = await h.call("grimmory_cancel_metadata_fetch", { jobId: JOB });

    expect(result.text).toBe(`Error: Job ${JOB} is not running any more. Nothing was stopped.`);
  });

  it("refuses a job that is not running", async () => {
    serveJob(job());

    const result = await h.call("grimmory_cancel_metadata_fetch", { jobId: JOB });

    expect(result.text).toBe(`Error: Job ${JOB} is not running: it has finished. Nothing was stopped.`);
    expect(requests()).toEqual([`GET ${JOB_PATH}`]);
  });

  it('says that reading the job needs "Edit Single Metadata"', async () => {
    h.fake.on("GET", JOB_PATH, () => apiError(403, "Forbidden"));

    const result = await h.call("grimmory_cancel_metadata_fetch", { jobId: JOB });

    expect(result.text).toContain('Reading fetch jobs needs the "Edit Single Metadata" permission');
  });

  it("refuses an ID that is not a job's", async () => {
    const result = await h.call("grimmory_cancel_metadata_fetch", { jobId: "42" });

    expect(result.isError).toBe(true);
    expect(result.text).toContain("jobId must be the ID of a fetch job");
    expect(h.fake.apiRequests).toEqual([]);
  });
});
