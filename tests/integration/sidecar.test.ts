// ============================================================================
// Sidecar tools against a real Grimmory, as integration/run.mjs starts and seeds it
// ============================================================================

import { afterAll, describe, expect, it } from "vitest";
import { accounts, bookId } from "./helpers.js";

const as = accounts();
afterAll(() => as.close());

// The seed switches off writing sidecar files, so no book has one.
describe("grimmory_get_sidecar_status and grimmory_get_sidecar", () => {
  const book = bookId("Reading/Pride and Prejudice.epub");

  it("report that a book has no sidecar file", async () => {
    const status = await as.call("reader", "grimmory_get_sidecar_status", { bookId: book });
    expect(status.isError, status.text).toBe(false);
    expect(status.json()).toEqual({ status: "MISSING" });

    const sidecar = await as.call("reader", "grimmory_get_sidecar", { bookId: book });
    expect(sidecar.isError).toBe(true);
    expect(sidecar.text).toMatch(/has no sidecar file/);
  });

  it("refuse a book outside the account's libraries", async () => {
    const result = await as.call("outsider", "grimmory_get_sidecar_status", { bookId: book });

    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/not authorized to access this book/);
  });
});
