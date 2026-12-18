// ============================================================================
// Reviews changed in a real Grimmory, after the read tests
// ============================================================================

import { afterAll, describe, expect, it } from "vitest";
import { REVIEWS } from "../../../integration/seed.js";
import { accounts, bookId, changeSetting } from "../helpers.js";

interface ReviewJson {
  id: number;
  reviewerName: string;
}

const as = accounts();
afterAll(() => as.close());

const book = () => bookId(`Reading/${REVIEWS.file}`);

async function reviews(): Promise<ReviewJson[]> {
  const result = await as.call("editor", "grimmory_list_reviews", { bookId: book() });
  expect(result.isError, result.text).toBe(false);
  return result.json<{ content: ReviewJson[] }>().content;
}

describe("grimmory_refresh_reviews", () => {
  it("refuses while review downloads are off, as it would only delete the stored reviews", async () => {
    const result = await as.call("editor", "grimmory_refresh_reviews", { bookId: book() });

    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/Review downloads are off in Grimmory/);
    expect(await reviews()).toHaveLength(REVIEWS.reviews.length);
  });

  it("is refused without the Edit Single Metadata permission", async () => {
    // With downloads on, the tool leaves the call to Grimmory, which refuses before it downloads anything.
    const restore = await changeSetting<{ downloadEnabled: boolean }>(
      "METADATA_PUBLIC_REVIEWS_SETTINGS",
      "metadataPublicReviewsSettings",
      (settings) => ({ ...settings, downloadEnabled: true }),
    );
    try {
      const result = await as.call("reader", "grimmory_refresh_reviews", { bookId: book() });

      expect(result.isError).toBe(true);
      expect(result.text).toMatch(/refresh with 403/);
    } finally {
      await restore();
    }
    expect(await reviews()).toHaveLength(REVIEWS.reviews.length);
  });
});

describe("grimmory_delete_review", () => {
  it("is refused without the Edit Single Metadata permission", async () => {
    const [review] = await reviews();

    const result = await as.call("reader", "grimmory_delete_review", { reviewId: review!.id });

    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/reviews\/\d+ with 403/);
  });

  it("deletes one review", async () => {
    const [review, ...others] = await reviews();

    const result = await as.call("editor", "grimmory_delete_review", { reviewId: review!.id });

    expect(result.isError, result.text).toBe(false);
    expect((await reviews()).map((entry) => entry.id)).toEqual(others.map((entry) => entry.id));
  });
});

describe("grimmory_delete_all_book_reviews", () => {
  it("is refused without the Edit Single Metadata permission", async () => {
    const result = await as.call("reader", "grimmory_delete_all_book_reviews", { bookId: book() });

    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/reviews\/book\/\d+ with 403/);
  });

  it("deletes every review of a book", async () => {
    expect((await reviews()).length).toBeGreaterThan(0);

    const result = await as.call("editor", "grimmory_delete_all_book_reviews", { bookId: book() });

    expect(result.isError, result.text).toBe(false);
    expect(await reviews()).toEqual([]);
  });
});
