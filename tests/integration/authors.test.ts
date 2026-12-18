// ============================================================================
// Author tools against a real Grimmory, as integration/run.mjs starts and seeds it
// ============================================================================

import { afterAll, describe, expect, it } from "vitest";
import { accounts, bookId, readManifest, type AccountName } from "./helpers.js";

interface AuthorListJson {
  content: { id: number; name: string; bookCount: number }[];
  page: { totalElements: number };
}

interface AuthorJson {
  id: number;
  name: string;
}

const as = accounts();
afterAll(() => as.close());

/** The authors of the books in these libraries, sorted. */
function authorsIn(...libraries: string[]): string[] {
  const books = readManifest().books.filter((book) => libraries.some((name) => book.file.startsWith(`${name}/`)));
  return [...new Set(books.flatMap((book) => book.metadata.authors))].sort();
}

async function authorNames(account: AccountName): Promise<string[]> {
  const result = await as.call(account, "grimmory_list_authors", { size: 100 });
  expect(result.isError, result.text).toBe(false);
  return result.json<AuthorListJson>().content.map((author) => author.name).sort();
}

async function authorNamed(name: string): Promise<AuthorJson> {
  const result = await as.call("admin", "grimmory_find_author_by_name", { name });
  expect(result.isError, result.text).toBe(false);
  return result.json<AuthorJson>();
}

describe("grimmory_list_authors", () => {
  it("lists the authors of the books an account can see", async () => {
    expect(await authorNames("admin")).toEqual(authorsIn("Reading", "Workbench"));
    expect(await authorNames("reader")).toEqual(authorsIn("Reading"));
    expect(await authorNames("outsider")).toEqual(authorsIn("Workbench"));
  });

  it("finds authors by part of their name and counts their books", async () => {
    const books = readManifest().books.filter((book) => book.metadata.authors.includes("Arthur Conan Doyle"));

    const result = await as.call("reader", "grimmory_list_authors", { search: "Doyle" });

    expect(result.isError, result.text).toBe(false);
    expect(result.json<AuthorListJson>().content).toMatchObject([
      { name: "Arthur Conan Doyle", bookCount: books.length },
    ]);
  });
});

describe("grimmory_find_author_by_name and grimmory_get_author", () => {
  it("find an author by the exact name, in any script, and read them by ID", async () => {
    const gambler = readManifest().books.find((book) => book.file === "Reading/The Gambler.epub")!;
    const [name] = gambler.metadata.authors;

    const author = await authorNamed(name!);
    expect(author.name).toBe(name);

    const result = await as.call("reader", "grimmory_get_author", { authorId: author.id });
    expect(result.isError, result.text).toBe(false);
    expect(result.json<AuthorJson>()).toMatchObject({ id: author.id, name });
  });

  it("do not find an author whose books are all outside the account's libraries", async () => {
    const result = await as.call("outsider", "grimmory_find_author_by_name", { name: "Arthur Conan Doyle" });

    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/No author is named exactly "Arthur Conan Doyle"/);
  });
});

describe("grimmory_get_book_authors", () => {
  it("lists a book's authors in their order", async () => {
    const file = "Reading/The Communist Manifesto.epub";
    const manifesto = readManifest().books.find((book) => book.file === file)!;

    const result = await as.call("reader", "grimmory_get_book_authors", { bookId: bookId(file) });

    expect(result.isError, result.text).toBe(false);
    expect(result.json<{ content: string[] }>().content).toEqual(manifesto.metadata.authors);
  });
});

// Grimmory searches Audnexus and DuckDuckGo for these whatever its settings say. compose.yaml gives it a DNS
// server that answers nothing, so the searches fail inside Grimmory without leaving the machine.
describe("grimmory_search_author_metadata", () => {
  it("finds nothing when Grimmory cannot reach Audnexus", async () => {
    const author = await authorNamed("Jane Austen");

    const result = await as.call("admin", "grimmory_search_author_metadata", { authorId: author.id });

    expect(result.isError, result.text).toBe(false);
    expect(result.json<{ content: unknown[] }>().content).toEqual([]);
  });
});

describe("grimmory_search_author_photos", () => {
  it("reports Grimmory's error when it cannot reach DuckDuckGo", async () => {
    const author = await authorNamed("Jane Austen");

    const result = await as.call("admin", "grimmory_search_author_photos", { authorId: author.id });

    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/search-photos with 500/);
  });
});

describe("grimmory_search_author_metadata and grimmory_search_author_photos", () => {
  it("are refused without the Edit Single Metadata permission", async () => {
    const author = await authorNamed("Jane Austen");

    for (const tool of ["grimmory_search_author_metadata", "grimmory_search_author_photos"]) {
      const result = await as.call("reader", tool, { authorId: author.id });
      expect(result.isError, tool).toBe(true);
      expect(result.text, tool).toMatch(/with 403/);
    }
  });
});
