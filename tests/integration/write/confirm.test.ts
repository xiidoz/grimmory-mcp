// ============================================================================
// A write to more books than CONFIRM_ABOVE, previewed and then confirmed in a real Grimmory
// ============================================================================

import { afterAll, describe, expect, it } from "vitest";
import { CONFIRM_ABOVE } from "../../../src/constants.js";
import { confirmToken } from "../../helpers/confirm-token.js";
import { accounts, bookId, readSeed } from "../helpers.js";

// Locks change only Grimmory's database, and the test unlocks the books again.
const BOOKS = Object.keys(readSeed().books)
  .filter((file) => file.startsWith("Reading/"))
  .sort()
  .slice(0, CONFIRM_ABOVE + 1);

const as = accounts();
afterAll(() => as.close());

async function publisherLocked(file: string): Promise<boolean | undefined> {
  const result = await as.call("librarian", "grimmory_get_book", { bookId: bookId(file) });
  expect(result.isError, result.text).toBe(false);
  return result.json<{ metadata: { publisherLocked?: boolean } }>().metadata.publisherLocked;
}

describe(`a write to more than ${CONFIRM_ABOVE} books`, () => {
  it("answers with a preview that changes nothing, and makes the change with the preview's token", async () => {
    expect(BOOKS).toHaveLength(CONFIRM_ABOVE + 1);
    const args = { bookIds: BOOKS.map(bookId), fields: ["publisherLocked"], locked: true };

    const preview = await as.call("librarian", "grimmory_toggle_field_locks", args);
    expect(preview.isError, preview.text).toBe(false);
    expect(preview.json<{ items: string[] }>().items).toHaveLength(BOOKS.length);
    for (const file of BOOKS) expect(await publisherLocked(file), file).not.toBe(true);

    const locked = await as.call("librarian", "grimmory_toggle_field_locks", { ...args, confirm: confirmToken(preview) });
    expect(locked.isError, locked.text).toBe(false);
    for (const file of BOOKS) expect(await publisherLocked(file), file).toBe(true);

    const unlocked = await as.confirmed("librarian", "grimmory_toggle_field_locks", { ...args, locked: false });
    expect(unlocked.isError, unlocked.text).toBe(false);
    for (const file of BOOKS) expect(await publisherLocked(file), file).toBe(false);
  });
});
