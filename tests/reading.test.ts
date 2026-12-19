// ============================================================================
// Reading tools: requests sent to a fake Grimmory (fetch is stubbed)
// ============================================================================

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHarness, empty, type Harness } from "./helpers/fake-grimmory.js";
import { createBook } from "./helpers/factories.js";
import type { BookStatusUpdateResponse } from "../src/types.js";

let h: Harness;

beforeEach(async () => {
  h = await createHarness();
});

afterEach(async () => {
  await h.close();
});

describe("grimmory_update_read_status", () => {
  it("reads the book, then posts bookIds and status to the bulk status route", async () => {
    h.fake.on("GET", "/api/v1/books/1", createBook());
    h.fake.on("POST", "/api/v1/books/status", [
      { bookId: 1, readStatus: "READ", readStatusModifiedTime: "2026-01-05T10:00:00Z", dateFinished: "2026-01-05T10:00:00Z" },
    ]);

    const result = await h.call("grimmory_update_read_status", { bookId: 1, status: "READ" });

    expect(result.isError).toBe(false);
    expect(h.fake.apiRequests.map((r) => `${r.method} ${r.path}`)).toEqual(["GET /api/v1/books/1", "POST /api/v1/books/status"]);
    expect(h.fake.find("POST", "/api/v1/books/status")!.body).toEqual({ bookIds: [1], status: "READ" });
    expect(result.json<BookStatusUpdateResponse>().readStatus).toBe("READ");
  });

  it("accepts UNSET and refuses statuses Grimmory does not know", async () => {
    const bad = await h.call("grimmory_update_read_status", { bookId: 1, status: "FINISHED" });
    expect(bad.isError).toBe(true);
    expect(bad.text).toContain("UNSET");
    expect(h.fake.apiRequests).toHaveLength(0);

    h.fake.on("GET", "/api/v1/books/1", createBook());
    h.fake.on("POST", "/api/v1/books/status", [{ bookId: 1, readStatus: "UNSET", readStatusModifiedTime: null, dateFinished: null }]);
    const unset = await h.call("grimmory_update_read_status", { bookId: 1, status: "UNSET" });
    expect(unset.isError).toBe(false);
  });
});

describe("grimmory_update_rating", () => {
  it("reads the book, then puts ids and rating to the personal-rating route", async () => {
    h.fake.on("GET", "/api/v1/books/1", createBook());
    h.fake.on("PUT", "/api/v1/books/personal-rating", [{ bookId: 1, personalRating: 8 }]);

    const result = await h.call("grimmory_update_rating", { bookId: 1, rating: 8 });

    expect(result.isError).toBe(false);
    expect(h.fake.apiRequests.map((r) => `${r.method} ${r.path}`)).toEqual(["GET /api/v1/books/1", "PUT /api/v1/books/personal-rating"]);
    expect(h.fake.find("PUT", "/api/v1/books/personal-rating")!.body).toEqual({ ids: [1], rating: 8 });
  });

  it("allows 1 to 10 and refuses everything else", async () => {
    for (const rating of [0, 11, 7.5]) {
      const result = await h.call("grimmory_update_rating", { bookId: 1, rating });
      expect(result.isError).toBe(true);
    }
    expect(h.fake.apiRequests).toHaveLength(0);
  });
});

describe("grimmory_update_progress", () => {
  it("reads the primary file, then posts file progress", async () => {
    const book = createBook();
    h.fake.on("GET", "/api/v1/books/1", { ...book, primaryFile: { ...book.primaryFile!, id: 11 } });
    h.fake.on("POST", "/api/v1/books/progress", () => empty(204));

    const result = await h.call("grimmory_update_progress", { bookId: 1, progress: 42.5 });

    expect(result.isError).toBe(false);
    const post = h.fake.find("POST", "/api/v1/books/progress")!;
    expect(post.body).toEqual({ bookId: 1, fileProgress: { bookFileId: 11, progressPercent: 42.5 } });
  });

  it("refuses a book without a file", async () => {
    h.fake.on("GET", "/api/v1/books/1", createBook({ primaryFile: undefined }));

    const result = await h.call("grimmory_update_progress", { bookId: 1, progress: 10 });

    expect(result.isError).toBe(true);
    expect(h.fake.find("POST", "/api/v1/books/progress")).toBeUndefined();
  });
});
