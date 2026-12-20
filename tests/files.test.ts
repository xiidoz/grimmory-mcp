// ============================================================================
// File tools: requests sent to a fake Grimmory (fetch is stubbed)
// ============================================================================

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { apiError, createHarness, type Harness, type ListJson } from "./helpers/fake-grimmory.js";
import { createBook, createLibrary } from "./helpers/factories.js";
import type { FilePreview, PathCollisionReport } from "../src/services/response-formatter.js";
import type { Book } from "../src/types.js";
import { recordedAnswer } from "./helpers/recorded.js";

let h: Harness;

beforeEach(async () => {
  h = await createHarness();
});

afterEach(async () => {
  await h.close();
});

/** Grimmory's settings, with the fields the tool reads. */
function settings(autoMove: boolean | undefined, uploadPattern = "{authors}/{title}") {
  return { uploadPattern, metadataPersistenceSettings: autoMove === undefined ? {} : { moveFilesToLibraryPattern: autoMove } };
}

type PreviewJson = ListJson<FilePreview["books"][number]> & Pick<FilePreview, "sharedPaths" | "missing"> & { autoMove: boolean | null };

function serve(options: { autoMove?: boolean; libraryPattern?: string } = {}) {
  h.fake.on("GET", "/api/v1/settings", settings("autoMove" in options ? options.autoMove : true));
  h.fake.on("GET", "/api/v1/libraries", [createLibrary({ fileNamingPattern: options.libraryPattern })]);
  h.fake.on("GET", "/api/v1/books/1", createBook());
  h.fake.on("GET", "/api/v1/books/2", createBook({ id: 2, primaryFile: { fileName: "Emma.epub", fileSubPath: "" } }));
}

describe("grimmory_preview_file_moves", () => {
  it("shows where the files would go after the change, and changes nothing", async () => {
    serve();

    const result = await h.call("grimmory_preview_file_moves", { bookIds: [1], metadata: { authors: ["J. Austen"] } });

    expect(result.isError, result.text).toBe(false);
    const preview = result.json<PreviewJson>();
    expect(preview.autoMove).toBe(true);
    expect(preview.content).toEqual([
      expect.objectContaining({
        bookId: 1,
        title: "Pride and Prejudice",
        pattern: "{authors}/{title}",
        patternSource: "default",
        ok: true,
        moves: true,
        files: [{ from: "Pride and Prejudice.epub", to: "J. Austen/Pride and Prejudice.epub" }],
      }),
    ]);
    expect(h.fake.apiRequests.every((request) => request.method === "GET")).toBe(true);
  });

  it("uses the library's own pattern, and says when auto-move is off", async () => {
    serve({ autoMove: false, libraryPattern: "{title}" });

    const result = await h.call("grimmory_preview_file_moves", { bookIds: [1], response_format: "markdown" });

    expect(result.text).toContain("is off: Grimmory moves no files after metadata changes");
    expect(result.text).toContain("Pattern: `{title}` (the library's own pattern)");
    expect(result.text).toContain("Its files stay where they are.");
  });

  it("names books of the call that would end up at one path", async () => {
    serve();

    const result = await h.call("grimmory_preview_file_moves", {
      bookIds: [1, 2],
      metadata: { title: "Emma", authors: ["Jane Austen"] },
      response_format: "markdown",
    });

    expect(result.text).toContain("Books 1 and 2 would end up at the same path, `Jane Austen/Emma.epub`");
    expect(result.text).toContain("- `Pride and Prejudice.epub` → `Jane Austen/Emma.epub`");
  });

  it("reports a pattern it cannot resolve as not predicted", async () => {
    serve({ libraryPattern: "{shelf}/{title}" });

    const result = await h.call("grimmory_preview_file_moves", { bookIds: [1], response_format: "markdown" });

    expect(result.text).toContain("Not predicted: The naming pattern uses {shelf}");
  });

  it("lists books it cannot see apart", async () => {
    serve();
    h.fake.on("GET", "/api/v1/books/3", apiError(404, "Book not found"));

    const result = await h.call("grimmory_preview_file_moves", { bookIds: [1, 3] });

    expect(result.json<PreviewJson>().missing).toEqual([3]);
  });

  it("refuses a field that is both set and cleared, before any request", async () => {
    const result = await h.call("grimmory_preview_file_moves", { bookIds: [1], metadata: { title: "T" }, clear: ["title"] });

    expect(result.isError).toBe(true);
    expect(result.text).toContain("not both: title");
    expect(h.fake.apiRequests).toHaveLength(0);
  });

  it("stops when the settings cannot be read", async () => {
    h.fake.on("GET", "/api/v1/settings", apiError(500, "Boom"));

    const result = await h.call("grimmory_preview_file_moves", { bookIds: [1] });

    expect(result.isError).toBe(true);
  });
});

/** A book with its primary file at this path inside the folder of its library, Reading (1) or Workbench (2). */
function bookAt(id: number, path: string, title: string, libraryId = 1): Book {
  const book = createBook({ id, libraryId });
  const slash = path.lastIndexOf("/");
  const folder = libraryId === 1 ? "Reading" : "Workbench";
  return {
    ...book,
    metadata: { ...book.metadata, bookId: id, title },
    primaryFile: {
      ...book.primaryFile,
      id,
      bookId: id,
      fileName: path.slice(slash + 1),
      fileSubPath: slash < 0 ? "" : path.slice(0, slash),
      filePath: `/books/${folder}/${path}`,
    },
  };
}

describe("grimmory_find_path_collisions", () => {
  function serveLibraries(autoMove = true) {
    h.fake.on("GET", "/api/v1/settings", settings(autoMove));
    h.fake.on("GET", "/api/v1/libraries", [
      createLibrary({ fileNamingPattern: "{title}" }),
      createLibrary({ id: 2, name: "Workbench", fileNamingPattern: undefined }),
    ]);
    h.fake.on("GET", "/api/v1/books", [
      bookAt(1, "a/Emma.epub", "Emma"),
      bookAt(2, "b/Emma.epub", "Emma"),
      bookAt(3, "Emma.epub", "Emma", 2),
      bookAt(4, "Jane Austen/Emma.epub", "Emma", 2),
    ]);
  }

  it("lists the files of a library that would meet, from Grimmory's full book list, and changes nothing", async () => {
    serveLibraries();

    const result = await h.call("grimmory_find_path_collisions", { libraryId: 1 });

    expect(result.isError, result.text).toBe(false);
    expect(result.json<PathCollisionReport>()).toEqual({
      autoMove: true,
      libraries: [{ libraryId: 1, name: "Reading", pattern: "{title}", patternSource: "library" }],
      books: 2,
      shared: [],
      collisions: [
        {
          libraryId: 1,
          path: "Emma.epub",
          exact: true,
          files: [
            { bookId: 1, title: "Emma", from: "a/Emma.epub", to: "Emma.epub" },
            { bookId: 2, title: "Emma", from: "b/Emma.epub", to: "Emma.epub" },
          ],
          sharedValues: { title: "Emma" },
        },
      ],
      unpredicted: [],
    });
    const list = h.fake.apiRequests.find((request) => request.path === "/api/v1/books");
    expect(list?.query.get("stripForListView")).toBe("false");
    expect(h.fake.apiRequests.every((request) => request.method === "GET")).toBe(true);
  });

  it("goes through every library this account can see, each with its own pattern", async () => {
    serveLibraries(false);

    const result = await h.call("grimmory_find_path_collisions", { response_format: "markdown" });

    expect(result.text).toContain("Compared 4 books in library 1 (Reading), pattern `{title}`");
    expect(result.text).toContain("library 2 (Workbench), pattern `{authors}/{title}` (the default pattern)");
    expect(result.text).toContain("is off: Grimmory moves no files now.");
    expect(result.text).toContain("## Books that point at one file now\nNone.");
    expect(result.text).toContain('### `Emma.epub` in library 1\nThe naming pattern gives these books the same {title} "Emma".');
    expect(result.text).toContain('- book 1 "Emma": `a/Emma.epub` → `Emma.epub`');
    expect(result.text).toContain(
      '### `Jane Austen/Emma.epub` in library 2\nThe naming pattern gives these books the same {authors} "Jane Austen" and {title} "Emma".\n' +
        '- book 3 "Emma": `Emma.epub` → `Jane Austen/Emma.epub`',
    );
    expect(result.text).toContain('- book 4 "Emma": `Jane Austen/Emma.epub` stays');
  });

  it("reads Grimmory's full book list as Grimmory answered it", async () => {
    const books = recordedAnswer<Book[]>("books-all");
    h.fake.on("GET", "/api/v1/settings", settings(true));
    h.fake.on("GET", "/api/v1/libraries", [createLibrary({ id: books[0]!.libraryId, name: "Workbench", fileNamingPattern: "{authors}" })]);
    h.fake.on("GET", "/api/v1/books", books);

    const report = (await h.call("grimmory_find_path_collisions", {})).json<PathCollisionReport>();

    expect(report).toMatchObject({ books: 5, shared: [], collisions: [], unpredicted: [] });
  });

  it("refuses a library this account cannot see, before reading the book list", async () => {
    serveLibraries();

    const result = await h.call("grimmory_find_path_collisions", { libraryId: 9 });

    expect(result.isError).toBe(true);
    expect(result.text).toContain("Library 9 was not found, or this account cannot see it.");
    expect(h.fake.apiRequests.some((request) => request.path === "/api/v1/books")).toBe(false);
  });

  it("stops when the book list cannot be read", async () => {
    serveLibraries();
    h.fake.on("GET", "/api/v1/books", apiError(500, "Boom"));

    const result = await h.call("grimmory_find_path_collisions", {});

    expect(result.isError).toBe(true);
  });
});
