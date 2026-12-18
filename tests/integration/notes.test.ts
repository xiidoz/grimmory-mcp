// ============================================================================
// Note tools against a real Grimmory, as integration/run.mjs starts and seeds it
// ============================================================================

import { afterAll, describe, expect, it } from "vitest";
import { READING } from "../../integration/seed.js";
import { accounts, bookId } from "./helpers.js";

const as = accounts();
afterAll(() => as.close());

describe("grimmory_list_notes", () => {
  const [note] = READING.reader!.notes!;
  const book = bookId(`Reading/${note!.file}`);

  it("lists the notes the account wrote on a book", async () => {
    const result = await as.call("reader", "grimmory_list_notes", { bookId: book });

    expect(result.isError, result.text).toBe(false);
    expect(result.json<{ content: unknown[] }>().content).toMatchObject([
      { bookId: book, title: note!.title, content: note!.content },
    ]);
  });

  it("does not list another account's notes", async () => {
    const result = await as.call("editor", "grimmory_list_notes", { bookId: book });

    expect(result.isError, result.text).toBe(false);
    expect(result.json<{ content: unknown[] }>().content).toEqual([]);
  });

  it("refuses a book outside the account's libraries", async () => {
    const result = await as.call("outsider", "grimmory_list_notes", { bookId: book });

    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/is not visible to this account/);
  });
});
