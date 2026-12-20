// ============================================================================
// Shelf tools against a real Grimmory, as integration/run.mjs starts and seeds it
// ============================================================================

import { afterAll, describe, expect, it } from "vitest";
import { MAGIC_SHELVES, PUBLIC_SHELF, READING } from "../../integration/seed.js";
import { accounts, readManifest, readSeed } from "./helpers.js";

interface ShelfListJson {
  content: { id: number; name: string; publicShelf: boolean; bookCount: number }[];
  magicShelves: { id: number; name: string; isPublic: boolean; bookCount?: number; rules: unknown }[];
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

async function shelfListOf(account: "reader" | "outsider") {
  const result = await as.call(account, "grimmory_list_shelves");
  expect(result.isError, result.text).toBe(false);
  return result.json<ShelfListJson>();
}

async function shelvesOf(account: "reader" | "outsider") {
  return (await shelfListOf(account)).content;
}

const magic = (name: (typeof MAGIC_SHELVES)[number]["name"]) => MAGIC_SHELVES.find((shelf) => shelf.name === name)!;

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

  it("lists the account's own magic shelves and the public ones, with their rules and book counts", async () => {
    const list = await shelfListOf("reader");
    const result = await as.call("reader", "grimmory_list_shelves", { response_format: "markdown" });

    const byName = new Map(list.magicShelves.map((shelf) => [shelf.name, shelf]));
    expect([...byName.keys()].sort()).toEqual(["Detective stories", "Short reads"]);
    for (const name of ["Short reads", "Detective stories"] as const) {
      expect(byName.get(name), name).toEqual({
        id: readSeed().magicShelves[name],
        name,
        isPublic: magic(name).isPublic,
        bookCount: magic(name).books.length,
        rules: magic(name).rules,
      });
    }
    expect(result.text).toContain("rules: pageCount less than 10");
    expect(result.text).toContain(
      'rules: categories includes any of "Detective and mystery stories" and (language is "en-GB" or language is "en-US")',
    );
  });

  it("counts only the books of the account's own libraries on a public magic shelf", async () => {
    const list = await shelfListOf("outsider");

    expect(list.magicShelves.map((shelf) => [shelf.name, shelf.bookCount])).toEqual([["Detective stories", 0]]);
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

  it("lists the books on a magic shelf, the account's own or a public one", async () => {
    for (const name of ["Short reads", "Detective stories"] as const) {
      const result = await as.call("reader", "grimmory_get_shelf_books", { magicShelfId: readSeed().magicShelves[name] });

      expect(result.isError, result.text).toBe(false);
      expect(result.json<BookListJson>().content.map((book) => book.title).sort(), name).toEqual(titles([...magic(name).books]));
    }
  });

  it("refuses another account's magic shelf that is not public", async () => {
    const result = await as.call("reader", "grimmory_get_shelf_books", { magicShelfId: readSeed().magicShelves["War poetry"] });

    expect(result.isError).toBe(true);
    expect(result.text).toContain(`No magic shelf with ID ${readSeed().magicShelves["War poetry"]}`);
  });

  it("shows an account only the books of its own libraries", async () => {
    const result = await as.call("outsider", "grimmory_get_shelf_books", {
      shelfId: readSeed().shelves[PUBLIC_SHELF.name],
    });

    expect(result.isError, result.text).toBe(false);
    expect(result.json<BookListJson>().content).toEqual([]);
  });
});
