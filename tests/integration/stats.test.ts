// ============================================================================
// Statistics, similar books and notebook against a real Grimmory, as integration/run.mjs starts and seeds it
// ============================================================================

import { afterAll, describe, expect, it } from "vitest";
import { READING, SIMILAR_TO } from "../../integration/seed.js";
import { accounts, bookId, readManifest } from "./helpers.js";

interface Distribution {
  rows: { value: string | number | null; books: number }[];
}

interface BookListJson {
  content: { id: number; library: { name: string } }[];
}

interface NotebookJson {
  content: { type: string; bookId: number; text: string; note: string | null }[];
}

const as = accounts();
afterAll(() => as.close());

describe("grimmory_get_stats", () => {
  it("counts the account's books by read status and rating", async () => {
    const librarian = READING.librarian!;
    const books = readManifest().books.length;

    const result = await as.call("librarian", "grimmory_get_stats");

    expect(result.isError, result.text).toBe(false);
    const { status, rating } = result.json<{ status: Distribution; rating: Distribution }>();
    const statuses = librarian.status!.map(([, value]) => ({ value, books: 1 }));
    expect(status.rows).toEqual(
      expect.arrayContaining([...statuses, { value: "UNSET", books: books - statuses.length }]),
    );
    expect(status.rows).toHaveLength(statuses.length + 1);
    expect(rating.rows).toEqual(expect.arrayContaining(librarian.rating!.map(([, value]) => ({ value, books: 1 }))));
  });

  it("is refused without the View User Reading Statistics permission", async () => {
    const result = await as.call("reader", "grimmory_get_stats");

    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/"View User Reading Statistics" permission is missing/);
  });
});

describe("grimmory_get_similar_books and grimmory_get_recommendations", () => {
  const book = bookId(`Reading/${SIMILAR_TO}`);

  it("list similar books from the account's libraries", async () => {
    const result = await as.call("reader", "grimmory_get_similar_books", { bookId: book });

    expect(result.isError, result.text).toBe(false);
    const similar = result.json<BookListJson>().content;
    expect(similar.length).toBeGreaterThan(0);
    expect(similar.map((entry) => entry.id)).not.toContain(book);
    expect(new Set(similar.map((entry) => entry.library.name))).toEqual(new Set(["Reading"]));
  });

  it("give the same books under the old name, up to the limit", async () => {
    const similar = (await as.call("reader", "grimmory_get_similar_books", { bookId: book })).json<BookListJson>();

    const result = await as.call("reader", "grimmory_get_recommendations", { bookId: book, limit: 2 });

    expect(result.isError, result.text).toBe(false);
    expect(result.json<BookListJson>().content.map((entry) => entry.id)).toEqual(
      similar.content.slice(0, 2).map((entry) => entry.id),
    );
  });

  it("refuse a book outside the account's libraries", async () => {
    const result = await as.call("outsider", "grimmory_get_similar_books", { bookId: book });

    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/not authorized to access this book/);
  });
});

describe("grimmory_get_notebook", () => {
  const reader = READING.reader!;

  it("lists the account's highlights and bookmarks", async () => {
    const result = await as.call("reader", "grimmory_get_notebook");

    expect(result.isError, result.text).toBe(false);
    const order = (a: { type: string; book: number }, b: { type: string; book: number }) =>
      a.type.localeCompare(b.type) || a.book - b.book;
    const entries = result
      .json<NotebookJson>()
      .content.map(({ type, bookId: book, text, note }) => ({ type, book, text, note }));
    const expected = [
      ...reader.highlights!.map((highlight) => ({
        type: "HIGHLIGHT",
        book: bookId(`Reading/${highlight.file}`),
        text: highlight.text,
        note: highlight.note,
      })),
      ...reader.bookmarks!.map((bookmark) => ({
        type: "BOOKMARK",
        book: bookId(`Reading/${bookmark.file}`),
        text: bookmark.title,
        note: null,
      })),
    ];
    expect(entries.sort(order)).toEqual(expected.sort(order));
  });

  it("lists only the types asked for", async () => {
    const result = await as.call("reader", "grimmory_get_notebook", { types: ["BOOKMARK"] });

    expect(result.isError, result.text).toBe(false);
    expect(result.json<NotebookJson>().content.map((entry) => entry.type)).toEqual(
      reader.bookmarks!.map(() => "BOOKMARK"),
    );
  });

  it("does not list another account's entries", async () => {
    const result = await as.call("editor", "grimmory_get_notebook");

    expect(result.isError, result.text).toBe(false);
    expect(result.json<NotebookJson>().content).toEqual([]);
  });
});
