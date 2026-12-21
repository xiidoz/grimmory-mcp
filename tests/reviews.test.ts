// ============================================================================
// Review tools: requests sent to a fake Grimmory (fetch is stubbed)
// ============================================================================

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { apiError, createHarness, empty, type Harness, type ListJson } from "./helpers/fake-grimmory.js";
import { createBook, createReview } from "./helpers/factories.js";
import type { BookReview } from "../src/types.js";

let h: Harness;

beforeEach(async () => {
  h = await createHarness();
});

afterEach(async () => {
  await h.close();
});

describe("grimmory_list_reviews", () => {
  it("reads the plain array", async () => {
    h.fake.on("GET", "/api/v1/reviews/book/1", [createReview()]);

    const result = await h.call("grimmory_list_reviews", { bookId: 1, response_format: "markdown" });

    expect(h.fake.single().path).toBe("/api/v1/reviews/book/1");
    expect(result.text).toContain("## A fine mystery");
  });

  it("treats Grimmory's 204 as no reviews", async () => {
    h.fake.on("GET", "/api/v1/reviews/book/1", () => empty(204));

    const result = await h.call("grimmory_list_reviews", { bookId: 1 });

    expect(result.isError).toBe(false);
    expect(result.json<ListJson<BookReview>>().content).toEqual([]);
  });
});

describe("review writes", () => {
  const reviewSettings = (downloadEnabled: boolean, enabled: string[]) =>
    h.fake.on("GET", "/api/v1/settings", {
      metadataPublicReviewsSettings: {
        downloadEnabled,
        autoDownloadEnabled: false,
        providers: ["GoodReads", "Amazon"].map((provider) => ({ provider, enabled: enabled.includes(provider) })),
      },
    });

  it("grimmory_refresh_reviews checks the lock and the settings, then posts to the refresh route", async () => {
    h.fake.on("GET", "/api/v1/books/1", createBook());
    reviewSettings(true, ["Amazon"]);
    h.fake.on("POST", "/api/v1/reviews/book/1/refresh", [createReview()]);

    const result = await h.call("grimmory_refresh_reviews", { bookId: 1 });

    expect(result.isError).toBe(false);
    expect(h.fake.apiRequests.map((r) => `${r.method} ${r.path}`)).toEqual([
      "GET /api/v1/books/1",
      "GET /api/v1/settings",
      "POST /api/v1/reviews/book/1/refresh",
    ]);
  });

  it("grimmory_refresh_reviews says when the sources found nothing", async () => {
    h.fake.on("GET", "/api/v1/books/1", createBook());
    reviewSettings(true, ["Amazon"]);
    h.fake.on("POST", "/api/v1/reviews/book/1/refresh", []);

    const result = await h.call("grimmory_refresh_reviews", { bookId: 1 });

    expect(result.json()).toEqual({
      content: [],
      note: "Deleted the stored reviews of book 1; the review sources enabled in Grimmory (Amazon) found none to download.",
    });
  });

  it("grimmory_refresh_reviews refuses locked reviews", async () => {
    const book = createBook();
    h.fake.on("GET", "/api/v1/books/1", createBook({ metadata: { ...book.metadata, reviewsLocked: true } }));

    const result = await h.call("grimmory_refresh_reviews", { bookId: 1 });

    expect(result.isError).toBe(true);
    expect(result.text).toContain("are locked");
    expect(h.fake.find("POST", "/api/v1/reviews/book/1/refresh")).toBeUndefined();
  });

  it.each([
    { downloads: false, sources: ["Amazon"] },
    { downloads: true, sources: [] },
  ])("grimmory_refresh_reviews refuses while downloads are off ($downloads, $sources)", async ({ downloads, sources }) => {
    h.fake.on("GET", "/api/v1/books/1", createBook());
    reviewSettings(downloads, sources);

    const result = await h.call("grimmory_refresh_reviews", { bookId: 1 });

    expect(result.isError).toBe(true);
    expect(result.text).toContain("would delete the stored reviews and download none");
    expect(h.fake.find("POST", "/api/v1/reviews/book/1/refresh")).toBeUndefined();
  });

  it("grimmory_refresh_reviews refuses when the settings cannot be read", async () => {
    h.fake.on("GET", "/api/v1/books/1", createBook());
    h.fake.on("GET", "/api/v1/settings", apiError(500, "An unexpected error occurred."));

    const result = await h.call("grimmory_refresh_reviews", { bookId: 1 });

    expect(result.isError).toBe(true);
    expect(h.fake.find("POST", "/api/v1/reviews/book/1/refresh")).toBeUndefined();
  });

  it("grimmory_delete_review deletes one review", async () => {
    h.fake.on("DELETE", "/api/v1/reviews/9", () => empty(204));

    await h.call("grimmory_delete_review", { reviewId: 9 });

    expect(h.fake.single().path).toBe("/api/v1/reviews/9");
  });

  it("grimmory_delete_all_book_reviews reads the book, then deletes its reviews", async () => {
    h.fake.on("GET", "/api/v1/books/1", createBook());
    h.fake.on("DELETE", "/api/v1/reviews/book/1", () => empty(204));

    await h.call("grimmory_delete_all_book_reviews", { bookId: 1 });

    expect(h.fake.apiRequests.map((r) => `${r.method} ${r.path}`)).toEqual(["GET /api/v1/books/1", "DELETE /api/v1/reviews/book/1"]);
  });
});
