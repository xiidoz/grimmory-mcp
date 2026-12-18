// ============================================================================
// Book notes written to a real Grimmory, after the read tests
// ============================================================================

import { afterAll, describe, expect, it } from "vitest";
import { accounts, bookId } from "../helpers.js";

interface NoteJson {
  id: number;
  bookId: number;
  title: string | null;
  content: string;
}

// Notes belong to the account that writes them; these tools need no permission.
const BOOK = "Workbench/Northanger Abbey.epub";

const as = accounts();
afterAll(() => as.close());

async function editorsNotes(): Promise<NoteJson[]> {
  const result = await as.call("editor", "grimmory_list_notes", { bookId: bookId(BOOK) });
  expect(result.isError, result.text).toBe(false);
  return result.json<{ content: NoteJson[] }>().content;
}

describe("grimmory_create_note and grimmory_delete_note", () => {
  it("create a note on a book, which only its author can delete", async () => {
    const created = await as.call("editor", "grimmory_create_note", {
      bookId: bookId(BOOK),
      title: "Catherine",
      content: "Reads too many Gothic novels.",
    });
    expect(created.isError, created.text).toBe(false);
    const note = created.json<NoteJson>();
    expect(note).toMatchObject({ bookId: bookId(BOOK), title: "Catherine", content: "Reads too many Gothic novels." });
    expect(await editorsNotes()).toMatchObject([{ id: note.id }]);

    const byOther = await as.call("reader", "grimmory_delete_note", { noteId: note.id });
    expect(byOther.isError).toBe(true);
    expect(byOther.text).toMatch(new RegExp(`No note with ID ${note.id} belongs to this account`));

    const deleted = await as.call("editor", "grimmory_delete_note", { noteId: note.id });
    expect(deleted.isError, deleted.text).toBe(false);
    expect(await editorsNotes()).toEqual([]);
  });
});
