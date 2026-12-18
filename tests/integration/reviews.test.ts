// ============================================================================
// Review tools against a real Grimmory, as integration/run.mjs starts and seeds it
// ============================================================================

import { afterAll, describe, expect, it } from "vitest";
import { REVIEWS } from "../../integration/seed.js";
import { accounts, bookId } from "./helpers.js";

const as = accounts();
afterAll(() => as.close());

describe("grimmory_list_reviews", () => {
  it("lists the reviews Grimmory keeps for a book", async () => {
    const result = await as.call("reader", "grimmory_list_reviews", { bookId: bookId(`Reading/${REVIEWS.file}`) });

    expect(result.isError, result.text).toBe(false);
    const byReviewer = (a: { reviewerName: string }, b: { reviewerName: string }) =>
      a.reviewerName.localeCompare(b.reviewerName);
    expect(result.json<{ content: { reviewerName: string }[] }>().content.sort(byReviewer)).toMatchObject(
      [...REVIEWS.reviews].sort(byReviewer),
    );
  });

  it("lists none for a book without reviews, as downloading them is switched off", async () => {
    const result = await as.call("reader", "grimmory_list_reviews", {
      bookId: bookId("Reading/Pride and Prejudice.epub"),
    });

    expect(result.isError, result.text).toBe(false);
    expect(result.json<{ content: unknown[] }>().content).toEqual([]);
  });
});
