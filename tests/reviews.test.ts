// ============================================================================
// Review tools: requests sent to a fake Grimmory (fetch is stubbed)
// ============================================================================

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHarness, empty, type Harness } from "./helpers/fake-grimmory.js";
import { createReview } from "./helpers/factories.js";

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
    expect(result.text).toContain("## Timeless");
  });

  it("treats Grimmory's 204 as no reviews", async () => {
    h.fake.on("GET", "/api/v1/reviews/book/1", () => empty(204));

    const result = await h.call("grimmory_list_reviews", { bookId: 1 });

    expect(result.isError).toBe(false);
    expect(result.json().content).toEqual([]);
  });
});

describe("review writes", () => {
  it("grimmory_refresh_reviews posts to the refresh route", async () => {
    h.fake.on("POST", "/api/v1/reviews/book/1/refresh", [createReview()]);

    const result = await h.call("grimmory_refresh_reviews", { bookId: 1 });

    expect(result.isError).toBe(false);
    expect(h.fake.single().method).toBe("POST");
  });

  it("grimmory_delete_review deletes one review", async () => {
    h.fake.on("DELETE", "/api/v1/reviews/9", () => empty(204));

    await h.call("grimmory_delete_review", { reviewId: 9 });

    expect(h.fake.single().path).toBe("/api/v1/reviews/9");
  });

  it("grimmory_delete_all_book_reviews deletes a book's reviews", async () => {
    h.fake.on("DELETE", "/api/v1/reviews/book/1", () => empty(204));

    await h.call("grimmory_delete_all_book_reviews", { bookId: 1 });

    expect(h.fake.single().path).toBe("/api/v1/reviews/book/1");
  });
});
