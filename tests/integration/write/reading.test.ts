// ============================================================================
// Read status, rating and progress written to a real Grimmory, after the read tests
// ============================================================================

import { afterAll, describe, expect, it } from "vitest";
import { accounts, bookId } from "../helpers.js";

interface BookJson {
  readStatus?: string;
  personalRating?: number;
}

interface BookListJson {
  content: { id: number; progressPercent?: number }[];
}

// The editor's own reading state of a book nobody else reads; these tools need no permission.
const BOOK = "Workbench/Northanger Abbey.epub";

const as = accounts();
afterAll(() => as.close());

async function editorsBook(): Promise<BookJson> {
  const result = await as.call("editor", "grimmory_get_book", { bookId: bookId(BOOK) });
  expect(result.isError, result.text).toBe(false);
  return result.json<BookJson>();
}

describe("grimmory_update_read_status", () => {
  it("sets the account's read status, with the finish date for READ", async () => {
    const result = await as.call("editor", "grimmory_update_read_status", { bookId: bookId(BOOK), status: "READ" });

    expect(result.isError, result.text).toBe(false);
    const update = result.json<{ bookId: number; readStatus: string; dateFinished?: string }>();
    expect(update).toMatchObject({ bookId: bookId(BOOK), readStatus: "READ" });
    expect(update.dateFinished).toBeTruthy();
    expect((await editorsBook()).readStatus).toBe("READ");
  });
});

describe("grimmory_update_rating", () => {
  it("sets the account's rating", async () => {
    const result = await as.call("editor", "grimmory_update_rating", { bookId: bookId(BOOK), rating: 7 });

    expect(result.isError, result.text).toBe(false);
    expect(result.json()).toEqual({ bookId: bookId(BOOK), personalRating: 7 });
    expect((await editorsBook()).personalRating).toBe(7);
  });
});

describe("grimmory_update_progress", () => {
  it("sets the account's progress in the book's file", async () => {
    const result = await as.call("editor", "grimmory_update_progress", { bookId: bookId(BOOK), progress: 30 });

    expect(result.isError, result.text).toBe(false);
    const listed = await as.call("editor", "grimmory_list_books", { search: "Northanger" });
    const book = listed.json<BookListJson>().content.find((entry) => entry.id === bookId(BOOK));
    expect(book?.progressPercent).toBe(30);
  });

  it("refuses a book outside the account's libraries", async () => {
    const result = await as.call("outsider", "grimmory_update_progress", {
      bookId: bookId("Reading/Pride and Prejudice.epub"),
      progress: 10,
    });

    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/not authorized to access this book/);
  });
});
