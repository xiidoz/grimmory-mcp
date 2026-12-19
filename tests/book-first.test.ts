// ============================================================================
// Writes that name one book read it first, and change nothing for a wrong ID or a book outside the account's
// libraries
// ============================================================================

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { apiError, createHarness, json, type Harness } from "./helpers/fake-grimmory.js";
import { recordedAnswer } from "./helpers/recorded.js";

const WRITES: [string, Record<string, unknown>][] = [
  ["grimmory_update_read_status", { bookId: 7, status: "READ" }],
  ["grimmory_update_rating", { bookId: 7, rating: 8 }],
  ["grimmory_update_progress", { bookId: 7, progress: 50 }],
  ["grimmory_create_note", { bookId: 7, content: "A note." }],
  ["grimmory_refresh_reviews", { bookId: 7 }],
  ["grimmory_delete_all_book_reviews", { bookId: 7 }],
  ["grimmory_export_sidecar", { bookId: 7 }],
  ["grimmory_import_sidecar", { bookId: 7 }],
];

let h: Harness;

beforeEach(async () => {
  h = await createHarness();
});

afterEach(async () => {
  await h.close();
});

/** Every request but reads: the writes, which must not have been sent. */
const writes = () => h.fake.apiRequests.filter((request) => request.method !== "GET");

describe("writes that name one book", () => {
  it.each(WRITES)("%s refuses a book ID that does not exist, before anything changes", async (tool, args) => {
    h.fake.on("GET", "/api/v1/books/7", apiError(404, "Book not found with ID: 7"));

    const result = await h.call(tool, args);

    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/^Error: No book with ID 7; nothing was changed\. Grimmory answered GET books\/7 with 404/);
    expect(writes()).toEqual([]);
  });

  it.each(WRITES)("%s refuses a book outside the account's libraries, before anything changes", async (tool, args) => {
    h.fake.on("GET", "/api/v1/books/7", json(recordedAnswer("book-refused"), 403));

    const result = await h.call(tool, args);

    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/^Error: Book 7 is not in a library assigned to this account; nothing was changed\./);
    expect(writes()).toEqual([]);
  });

  it("changes nothing when the book cannot be read", async () => {
    h.fake.on("GET", "/api/v1/books/7", apiError(500, "An unexpected error occurred."));

    const result = await h.call("grimmory_create_note", { bookId: 7, content: "A note." });

    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/^Error: Book 7 could not be read first; nothing was changed\./);
    expect(writes()).toEqual([]);
  });
});
