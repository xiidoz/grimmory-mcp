// ============================================================================
// Library tools against a real Grimmory, as integration/run.mjs starts and seeds it
// ============================================================================

import { afterEach, describe, expect, it } from "vitest";
import type { PathCollisionReport } from "../../src/services/response-formatter.js";
import { connectAs, readManifest, readSeed, type Connection } from "./helpers.js";

interface LibraryJson {
  content: { id: number; name: string }[];
  foldersReachable?: Record<string, boolean>;
}

interface DuplicatesJson {
  content: { match: string; suggestedTargetBookId: number; books: { id: number; file: string }[] }[];
  matches: string[];
}

/** Grimmory's file type of a file in the test set, by its extension. */
const FILE_TYPES: Record<string, string> = { epub: "EPUB", pdf: "PDF", cbz: "CBX", cbr: "CBX", cb7: "CBX", m4b: "AUDIOBOOK", mp3: "AUDIOBOOK" };

/** The IDs of the library's books whose file names start with `prefix`, sorted. */
function idsOf(library: "Reading" | "Workbench", prefix: string): number[] {
  const { books } = readSeed();
  return Object.entries(books)
    .filter(([file]) => file.startsWith(`${library}/${prefix}`))
    .map(([, id]) => id)
    .sort((a, b) => a - b);
}

let connection: Connection | undefined;

afterEach(async () => {
  await connection?.close();
  connection = undefined;
});

describe("grimmory_list_libraries", () => {
  it("lists both libraries to the administrator", async () => {
    connection = await connectAs("admin");

    const result = await connection.call("grimmory_list_libraries");

    expect(result.isError, result.text).toBe(false);
    const { libraries } = readSeed();
    expect(result.json<LibraryJson>().content.map(({ id, name }) => ({ id, name })).sort((a, b) => a.id - b.id)).toEqual([
      { id: libraries.Reading.id, name: "Reading" },
      { id: libraries.Workbench.id, name: "Workbench" },
    ]);
  });

  it("says that the folders of each library can be reached", async () => {
    connection = await connectAs("admin");

    const result = await connection.call("grimmory_list_libraries");
    const markdown = await connection.call("grimmory_list_libraries", { response_format: "markdown" });

    const { content, foldersReachable } = result.json<LibraryJson>();
    expect(foldersReachable).toEqual(Object.fromEntries(content.map((library) => [String(library.id), true])));
    expect(markdown.text).toContain("(ID " + readSeed().libraries.Reading.id + ") · 1 folder(s) · folders reachable");
  });

  it("lists only the libraries an account is given", async () => {
    connection = await connectAs("reader");

    const result = await connection.call("grimmory_list_libraries");

    expect(result.isError, result.text).toBe(false);
    expect(result.json<LibraryJson>().content.map((library) => library.name)).toEqual(["Reading"]);
  });

  it("holds every book of the test set", async () => {
    connection = await connectAs("admin");
    const manifest = readManifest();

    for (const name of ["Reading", "Workbench"] as const) {
      const result = await connection.call("grimmory_list_books", { libraryId: readSeed().libraries[name].id });
      expect(result.isError, result.text).toBe(false);
      const expected = manifest.books.filter((book) => book.file.startsWith(`${name}/`)).length;
      expect(result.json<{ page: { totalElements: number } }>().page.totalElements, name).toBe(expected);
    }
  });
});

describe("grimmory_get_library", () => {
  it("returns a library with its folder", async () => {
    connection = await connectAs("admin");
    const { Reading } = readSeed().libraries;

    const result = await connection.call("grimmory_get_library", { libraryId: Reading.id });

    expect(result.isError, result.text).toBe(false);
    expect(result.json()).toMatchObject({ library: { id: Reading.id, name: "Reading", paths: [{ path: Reading.path }] } });
  });

  it("counts the books of a library per format", async () => {
    connection = await connectAs("admin");

    for (const name of ["Reading", "Workbench"] as const) {
      const expected: Record<string, number> = {};
      for (const { file } of readManifest().books.filter((book) => book.file.startsWith(`${name}/`))) {
        const type = FILE_TYPES[file.slice(file.lastIndexOf(".") + 1)]!;
        expected[type] = (expected[type] ?? 0) + 1;
      }

      const result = await connection.call("grimmory_get_library", { libraryId: readSeed().libraries[name].id });

      expect(result.json<{ booksPerFormat: Record<string, number> }>().booksPerFormat, name).toEqual(expected);
    }
  });

  it("refuses a library the account is not given", async () => {
    connection = await connectAs("reader");

    const result = await connection.call("grimmory_get_library", { libraryId: readSeed().libraries.Workbench.id });

    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/is not assigned to this account/);
  });
});

describe("grimmory_find_duplicates", () => {
  it("groups the books with the same title and an author in common, by Grimmory's default matches", async () => {
    connection = await connectAs("librarian");
    const nemo = idsOf("Workbench", "Little Nemo in Slumberland 001.");

    const result = await connection.call("grimmory_find_duplicates", { libraryId: readSeed().libraries.Workbench.id });
    const markdown = await connection.call("grimmory_find_duplicates", {
      libraryId: readSeed().libraries.Workbench.id,
      response_format: "markdown",
    });

    expect(result.isError, result.text).toBe(false);
    const { content, matches } = result.json<DuplicatesJson>();
    expect(matches).toEqual(["isbn", "external_id", "title_author"]);
    expect(content.map((group) => [group.match, group.books.map((book) => book.id).sort((a, b) => a - b)])).toEqual([
      ["TITLE_AUTHOR", nemo],
    ]);
    expect(nemo).toContain(content[0]!.suggestedTargetBookId);
    expect(markdown.text).toContain("### 3 books with the same title and an author in common");
    expect(markdown.text).toContain("· suggested to keep");
  });

  it("puts each book in one group, that of the first match that finds it", async () => {
    connection = await connectAs("librarian");
    const groups = async (matches: string[]) => {
      const result = await connection!.call("grimmory_find_duplicates", { libraryId: readSeed().libraries.Workbench.id, matches });
      expect(result.isError, result.text).toBe(false);
      const body = result.json<DuplicatesJson>();
      return [body.matches, body.content.map((group) => [group.match, group.books.map((book) => book.id).sort((a, b) => a - b)])];
    };
    const nemo = idsOf("Workbench", "Little Nemo in Slumberland 001.");

    // The Little Nemo files share their file name, and their title and author; Grimmory matches titles first.
    expect(await groups(["filename"])).toEqual([["filename"], [["FILENAME", nemo]]]);
    expect(await groups(["filename", "title_author"])).toEqual([["title_author", "filename"], [["TITLE_AUTHOR", nemo]]]);
    // Every Workbench book is right in the library folder, which the folder match leaves out.
    expect(await groups(["directory"])).toEqual([["directory"], []]);
  });

  it("does not group books that share a title but no author", async () => {
    connection = await connectAs("librarian");

    const result = await connection.call("grimmory_find_duplicates", { libraryId: readSeed().libraries.Reading.id });

    expect(result.isError, result.text).toBe(false);
    expect(result.json<DuplicatesJson>().content).toEqual([]);
  });
});

describe("grimmory_find_path_collisions", () => {
  it("goes through only the libraries the account can see, and finds no paths in common in the test set", async () => {
    connection = await connectAs("outsider");

    const result = await connection.call("grimmory_find_path_collisions");

    expect(result.isError, result.text).toBe(false);
    const report = result.json<PathCollisionReport>();
    expect(report.libraries.map((library) => library.libraryId)).toEqual([readSeed().libraries.Workbench.id]);
    expect(report.books).toBe(readManifest().books.filter((book) => book.file.startsWith("Workbench/")).length);
    expect(report).toMatchObject({ shared: [], collisions: [], unpredicted: [] });
  });
});
