// ============================================================================
// Shelf tools against a real Grimmory, as integration/run.mjs starts and seeds it
// ============================================================================

import { afterAll, describe, expect, it } from "vitest";
import { PUBLIC_SHELF, READING } from "../../integration/seed.js";
import { accounts, readManifest, readSeed } from "./helpers.js";

interface ShelfListJson {
  content: { id: number; name: string; publicShelf: boolean; bookCount: number }[];
}

interface BookListJson {
  content: { title: string }[];
}

const as = accounts();
afterAll(() => as.close());

/** The titles of these files of the Reading library, sorted. */
function titles(files: string[]): string[] {
  const books = readManifest().books;
  return files.map((file) => books.find((book) => book.file === `Reading/${file}`)!.metadata.title).sort();
}

async function shelvesOf(account: "reader" | "outsider") {
  const result = await as.call(account, "grimmory_list_shelves");
  expect(result.isError, result.text).toBe(false);
  return result.json<ShelfListJson>().content;
}

describe("grimmory_list_shelves", () => {
  it("lists the account's own shelves and the public ones", async () => {
    const shelves = await shelvesOf("reader");

    expect(shelves.find((shelf) => shelf.name === "Favorites")).toMatchObject({
      publicShelf: false,
      bookCount: READING.reader!.shelf!.length,
    });
    expect(shelves.find((shelf) => shelf.id === readSeed().shelves[PUBLIC_SHELF.name])).toMatchObject({
      name: PUBLIC_SHELF.name,
      publicShelf: true,
      bookCount: PUBLIC_SHELF.books.length,
    });
  });

  it("keeps an account's own shelves from other accounts", async () => {
    const favorites = (await shelvesOf("reader")).find((shelf) => shelf.name === "Favorites")!;

    expect((await shelvesOf("outsider")).map((shelf) => shelf.id)).not.toContain(favorites.id);
  });
});

describe("grimmory_get_shelf_books", () => {
  it("lists the books on a public shelf", async () => {
    const result = await as.call("reader", "grimmory_get_shelf_books", {
      shelfId: readSeed().shelves[PUBLIC_SHELF.name],
    });

    expect(result.isError, result.text).toBe(false);
    expect(result.json<BookListJson>().content.map((book) => book.title).sort()).toEqual(titles(PUBLIC_SHELF.books));
  });

  it("lists the books on the account's own shelf", async () => {
    const favorites = (await shelvesOf("reader")).find((shelf) => shelf.name === "Favorites")!;

    const result = await as.call("reader", "grimmory_get_shelf_books", { shelfId: favorites.id });

    expect(result.isError, result.text).toBe(false);
    expect(result.json<BookListJson>().content.map((book) => book.title).sort()).toEqual(
      titles(READING.reader!.shelf!),
    );
  });

  it("shows an account only the books of its own libraries", async () => {
    const result = await as.call("outsider", "grimmory_get_shelf_books", {
      shelfId: readSeed().shelves[PUBLIC_SHELF.name],
    });

    expect(result.isError, result.text).toBe(false);
    expect(result.json<BookListJson>().content).toEqual([]);
  });
});
