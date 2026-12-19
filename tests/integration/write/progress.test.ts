// ============================================================================
// Progress of a write that reads its books one at a time, from a real Grimmory
// ============================================================================

import { afterAll, describe, expect, it } from "vitest";
import { accounts, bookId, type ProgressUpdate } from "../helpers.js";

// Locks change only Grimmory's database, and the test unlocks the books again.
const BOOKS = ["Workbench/Northanger Abbey.epub", "Workbench/The Tell-Tale Heart.mp3"];

const as = accounts();
afterAll(() => as.close());

async function toggle(locked: boolean): Promise<ProgressUpdate[]> {
  const updates: ProgressUpdate[] = [];
  const result = await as.call(
    "editor",
    "grimmory_toggle_field_locks",
    { bookIds: BOOKS.map(bookId), fields: ["seriesNameLocked"], locked },
    { onprogress: (update) => updates.push(update) },
  );
  expect(result.isError, result.text).toBe(false);
  return updates;
}

describe("grimmory_toggle_field_locks", () => {
  it("reports each book it reads, then the change, as progress", async () => {
    const locked = await toggle(true);
    await toggle(false);

    expect(locked.map((update) => [update.progress, update.total])).toEqual([
      [1, 3],
      [2, 3],
      [3, 3],
    ]);
    expect(locked.slice(0, 2).map((update) => update.message).sort()).toEqual(['Read "Northanger Abbey"', 'Read "The Tell-Tale Heart"']);
    expect(locked[2]!.message).toBe("Grimmory locked the fields");
  });
});
