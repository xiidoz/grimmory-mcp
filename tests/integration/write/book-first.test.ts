// ============================================================================
// Writes that name one book, refused for a wrong ID or a book outside the account's libraries before anything
// changes
// ============================================================================

import { afterAll, describe, expect, it } from "vitest";
import { accounts, bookId, type AccountName } from "../helpers.js";

/** No book has this ID in the seed. */
const UNKNOWN = 999_999;

const as = accounts();
afterAll(() => as.close());

type Write = [tool: string, args: (bookId: number) => Record<string, unknown>];

/** The writes any account may use. */
const OWN_STATE: Write[] = [
  ["grimmory_update_read_status", (id) => ({ bookId: id, status: "READ" })],
  ["grimmory_update_rating", (id) => ({ bookId: id, rating: 8 })],
  ["grimmory_update_progress", (id) => ({ bookId: id, progress: 50 })],
  ["grimmory_create_note", (id) => ({ bookId: id, content: "A note." })],
];

/** The writes that need the "Edit Single Metadata" permission. */
const METADATA: Write[] = [
  ["grimmory_refresh_reviews", (id) => ({ bookId: id })],
  ["grimmory_delete_all_book_reviews", (id) => ({ bookId: id })],
  ["grimmory_export_sidecar", (id) => ({ bookId: id })],
  ["grimmory_import_sidecar", (id) => ({ bookId: id })],
];

async function expectRefused(account: AccountName, [tool, args]: Write, id: number, reason: RegExp) {
  const result = await as.call(account, tool, args(id));
  expect(result.isError, `${tool}: ${result.text}`).toBe(true);
  expect(result.text, tool).toMatch(reason);
}

describe("writes that name one book", () => {
  it("refuse a book ID that does not exist", async () => {
    for (const write of [...OWN_STATE, ...METADATA]) {
      await expectRefused("editor", write, UNKNOWN, new RegExp(`^Error: No book with ID ${UNKNOWN}; nothing was changed\\.`));
    }
  });

  // The reader sees only the Reading library, the outsider only the Workbench library.
  it("refuse a book outside the account's libraries", async () => {
    const refused = /^Error: Book \d+ is not in a library assigned to this account; nothing was changed\./;
    for (const write of OWN_STATE) await expectRefused("reader", write, bookId("Workbench/Northanger Abbey.epub"), refused);
    for (const write of METADATA) await expectRefused("outsider", write, bookId("Reading/Pride and Prejudice.epub"), refused);
  });
});
