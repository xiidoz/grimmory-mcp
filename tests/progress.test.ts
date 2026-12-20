// ============================================================================
// Progress of the tools that go through items one at a time or wait on Grimmory's event streams
// ============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Progress, type ProgressContext } from "../src/tools/common.js";
import { apiError, createHarness, empty, eventStream, json, type Harness, type ProgressUpdate } from "./helpers/fake-grimmory.js";
import { createAuthorDetails, createBook, createLibrary } from "./helpers/factories.js";

let h: Harness;

beforeEach(async () => {
  h = await createHarness();
  const id = (path: string) => Number(path.split("/").pop());
  h.fake.on("GET", /^\/api\/v1\/books\/\d+$/, (request) => json(createBook({ id: id(request.path) })));
  h.fake.on("GET", /^\/api\/v1\/authors\/\d+$/, (request) =>
    json(createAuthorDetails({ id: id(request.path), name: `Author ${id(request.path)}` })),
  );
});

afterEach(async () => {
  await h.close();
});

/** Calls the tool asking for progress: its answer and the progress it sent. */
async function withProgress(tool: string, args: Record<string, unknown>) {
  const updates: ProgressUpdate[] = [];
  const result = await h.call(tool, args, { onprogress: (update) => updates.push(update) });
  expect(result.isError, result.text).toBe(false);
  return updates;
}

describe("tools that go through items one at a time", () => {
  it("grimmory_batch_isbn_lookup reports each ISBN", async () => {
    h.fake.on("POST", "/api/v1/books/metadata/isbn-lookup", apiError(404, "Not found"));

    const updates = await withProgress("grimmory_batch_isbn_lookup", { isbns: ["9780141439518", "9780486284736"] });

    expect(updates).toEqual([
      { progress: 1, total: 2, message: "Looked up 9780141439518" },
      { progress: 2, total: 2, message: "Looked up 9780486284736" },
    ]);
  });

  it("grimmory_toggle_field_locks reports each book it reads, then the change", async () => {
    h.fake.on("PUT", "/api/v1/books/metadata/toggle-field-locks", () => empty(204));

    const updates = await withProgress("grimmory_toggle_field_locks", { bookIds: [1, 2], fields: ["titleLocked"], locked: true });

    expect(updates).toEqual([
      { progress: 1, total: 3, message: 'Read "Pride and Prejudice"' },
      { progress: 2, total: 3, message: 'Read "Pride and Prejudice"' },
      { progress: 3, total: 3, message: "Grimmory locked the fields" },
    ]);
  });

  it("grimmory_delete_authors reports each author it reads, then the change", async () => {
    h.fake.on("DELETE", "/api/v1/authors", () => empty(204));

    const updates = await withProgress("grimmory_delete_authors", { authorIds: [1, 2] });

    expect(updates.map((update) => update.message).sort()).toEqual(["Grimmory deleted the authors", "Read Author 1", "Read Author 2"]);
    expect(updates.map((update) => [update.progress, update.total])).toEqual([[1, 3], [2, 3], [3, 3]]);
  });

  it("grimmory_bulk_edit_metadata counts the second reading while auto-move is on", async () => {
    h.fake.on("GET", "/api/v1/settings", { metadataPersistenceSettings: { moveFilesToLibraryPattern: true } });
    h.fake.on("GET", "/api/v1/libraries", [createLibrary()]);
    h.fake.on("PUT", "/api/v1/books/bulk-edit-metadata", () => empty(204));

    const updates = await withProgress("grimmory_bulk_edit_metadata", { bookIds: [1, 2], tags: ["Classic"], mergeTags: true });

    expect(updates.map((update) => [update.progress, update.total])).toEqual([[1, 3], [2, 3], [3, 5], [4, 5], [5, 5]]);
    expect(updates[2]!.message).toBe("Grimmory accepted the change");
  });
});

describe("tools that wait on Grimmory's event streams", () => {
  it("grimmory_auto_match_authors reports each author Grimmory matched", async () => {
    h.fake.on("POST", "/api/v1/authors/auto-match", eventStream([{ id: 1, name: "Jane Austen" }, { id: 3, name: "Edgar Allan Poe" }]));

    const updates = await withProgress("grimmory_auto_match_authors", { authorIds: [1, 2, 3] });

    expect(updates).toEqual([
      { progress: 1, total: 3, message: "Matched Jane Austen" },
      { progress: 2, total: 3, message: "Matched Edgar Allan Poe" },
    ]);
  });

  it("grimmory_prospective_metadata reports each provider's answer", async () => {
    h.fake.on(
      "POST",
      "/api/v1/books/7/metadata/prospective",
      eventStream([
        { provider: "Google", title: "Emma" },
        { provider: "OpenLibrary", title: "Emma" },
      ]),
    );

    const updates = await withProgress("grimmory_prospective_metadata", { bookId: 7, title: "Emma", providers: ["Google", "OpenLibrary"] });

    expect(updates).toEqual([
      { progress: 1, total: 2, message: "Google answered" },
      { progress: 2, total: 2, message: "OpenLibrary answered" },
    ]);
  });

  it("grimmory_search_author_photos reports each image, with no total", async () => {
    h.fake.on("GET", "/api/v1/authors/1/search-photos", eventStream([{ url: "https://img.test/1.jpg" }, { url: "https://img.test/2.jpg" }]));

    const updates = await withProgress("grimmory_search_author_photos", { authorId: 1, query: "Jane Austen" });

    expect(updates).toEqual([
      { progress: 1, message: "Found https://img.test/1.jpg" },
      { progress: 2, message: "Found https://img.test/2.jpg" },
    ]);
  });
});

describe("Progress", () => {
  const context = (progressToken?: string, notify = vi.fn(() => Promise.resolve())) => ({
    ctx: { mcpReq: { _meta: progressToken === undefined ? {} : { progressToken }, notify } } satisfies ProgressContext,
    notify,
  });

  it("sends nothing when the client asked for no progress", () => {
    const { ctx, notify } = context();

    new Progress(ctx, 2).step("Read a book");

    expect(notify).not.toHaveBeenCalled();
  });

  it("leaves out a total that the steps have passed", () => {
    const { ctx, notify } = context("t");
    const progress = new Progress(ctx, 1);

    progress.step("One");
    progress.step();

    expect(notify.mock.calls).toEqual([
      [{ method: "notifications/progress", params: { progressToken: "t", progress: 1, total: 1, message: "One" } }],
      [{ method: "notifications/progress", params: { progressToken: "t", progress: 2 } }],
    ]);
  });

  it("goes on when a notification cannot be sent", async () => {
    const { ctx } = context("t", vi.fn(() => Promise.reject(new Error("Not connected"))));

    expect(() => new Progress(ctx).step()).not.toThrow();
    await new Promise((resolve) => setImmediate(resolve));
  });
});
