// ============================================================================
// Book tools against a real Grimmory, as integration/run.mjs starts and seeds it
// ============================================================================

import { afterAll, describe, expect, it } from "vitest";
import { READING } from "../../integration/seed.js";
import { accounts, bookId, readManifest, storedMetadata, type AccountName } from "./helpers.js";

interface BookListJson {
  content: {
    id: number;
    title: string;
    library: { name: string };
    readStatus?: string;
    personalRating?: number;
    progressPercent?: number;
  }[];
  page: { totalElements: number };
}

const as = accounts();
afterAll(() => as.close());

async function listBooks(account: AccountName, args: Record<string, unknown> = {}) {
  const result = await as.call(account, "grimmory_list_books", { size: 100, ...args });
  expect(result.isError, result.text).toBe(false);
  return result.json<BookListJson>();
}

describe("grimmory_get_book", () => {
  it("returns the metadata Grimmory stored for every book of the test set", async () => {
    for (const book of readManifest().books) {
      const result = await as.call("admin", "grimmory_get_book", { bookId: bookId(book.file) });

      expect(result.isError, result.text).toBe(false);
      const { metadata } = result.json<{ metadata: Record<string, unknown> }>();
      expect(storedMetadata(metadata), book.file).toEqual(book.metadata);
    }
  });

  it("refuses a book outside the account's libraries", async () => {
    const result = await as.call("outsider", "grimmory_get_book", { bookId: bookId("Reading/Pride and Prejudice.epub") });

    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/not authorized to access this book/);
  });
});

describe("grimmory_list_books", () => {
  it("lists every book to the administrator and only the books of their libraries to others", async () => {
    const books = readManifest().books;
    const inLibrary = (name: string) => books.filter((book) => book.file.startsWith(`${name}/`)).length;

    expect((await listBooks("admin")).page.totalElements).toBe(books.length);
    const reader = await listBooks("reader");
    expect(reader.page.totalElements).toBe(inLibrary("Reading"));
    expect(new Set(reader.content.map((book) => book.library.name))).toEqual(new Set(["Reading"]));
    expect((await listBooks("outsider")).page.totalElements).toBe(inLibrary("Workbench"));
  });

  it("finds books by their series", async () => {
    const holmes = readManifest()
      .books.filter((book) => book.file.startsWith("Reading/") && book.metadata.seriesName === "Sherlock Holmes")
      .map((book) => book.metadata.title);

    const found = await listBooks("reader", { search: "Sherlock" });

    expect(found.content.map((book) => book.title).sort()).toEqual(holmes.sort());
  });

  it("shows each account its own read status, rating and progress", async () => {
    const reader = READING.reader!;
    const listed = new Map((await listBooks("reader")).content.map((book) => [book.id, book]));
    const ofEditor = new Map((await listBooks("editor")).content.map((book) => [book.id, book]));

    for (const [file, status] of reader.status ?? []) {
      expect(listed.get(bookId(`Reading/${file}`))?.readStatus, file).toBe(status);
      expect(ofEditor.get(bookId(`Reading/${file}`))?.readStatus ?? "UNSET", file).toBe("UNSET");
    }
    for (const [file, rating] of reader.rating ?? []) {
      expect(listed.get(bookId(`Reading/${file}`))?.personalRating, file).toBe(rating);
    }
    for (const [file, percent] of reader.progress ?? []) {
      expect(listed.get(bookId(`Reading/${file}`))?.progressPercent, file).toBe(percent);
    }
  });
});
