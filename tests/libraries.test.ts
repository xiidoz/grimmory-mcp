// ============================================================================
// Library tools: requests sent to a fake Grimmory (fetch is stubbed)
// ============================================================================

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { apiError, createHarness, type BookSummary, type Harness, type ListJson } from "./helpers/fake-grimmory.js";
import { createDuplicateGroups, createFormatCounts, createLibrary, createLibraryHealth } from "./helpers/factories.js";
import type { Library } from "../src/types.js";

interface DuplicatesJson extends ListJson<{ match: string; suggestedTargetBookId: number; books: (BookSummary & { file?: string })[] }> {
  libraryId: number;
  matches: string[];
}

let h: Harness;

beforeEach(async () => {
  h = await createHarness();
});

afterEach(async () => {
  await h.close();
});

describe("grimmory_list_libraries", () => {
  it("reads Grimmory's plain array without paging parameters", async () => {
    h.fake.on("GET", "/api/v1/libraries", [createLibrary(), createLibrary({ id: 2, name: "Poetry" })]);

    const result = await h.call("grimmory_list_libraries", {});

    const [request, health] = h.fake.apiRequests;
    expect(request!.path).toBe("/api/v1/libraries");
    expect([...request!.query.keys()]).toEqual([]);
    expect(health!.path).toBe("/api/v1/libraries/health");
    expect(result.json<ListJson<Library>>().content.map((library) => library.name)).toEqual(["Reading", "Poetry"]);
  });

  it("says whether the folders of each library can be reached, as Grimmory last checked", async () => {
    h.fake.on("GET", "/api/v1/libraries", [createLibrary(), createLibrary({ id: 2, name: "Poetry" }), createLibrary({ id: 3, name: "New" })]);
    h.fake.on("GET", "/api/v1/libraries/health", { ...createLibraryHealth(), 2: false });

    const body = (await h.call("grimmory_list_libraries", {})).json<ListJson<Library> & { foldersReachable: Record<string, boolean> }>();
    const markdown = await h.call("grimmory_list_libraries", { response_format: "markdown" });

    // By library ID, and only for the libraries listed.
    expect(body.foldersReachable).toEqual({ "1": true, "2": false });
    expect(body.note).toContain("every 30 seconds");
    expect(markdown.text).toContain("- **Reading** (ID 1) · 1 folder(s) · folders reachable");
    expect(markdown.text).toContain("- **Poetry** (ID 2) · 1 folder(s) · a folder cannot be reached");
    expect(markdown.text).toMatch(/^- \*\*New\*\* \(ID 3\) · 1 folder\(s\)$/m);
  });

  it("lists the libraries without the check when Grimmory does not give it", async () => {
    h.fake.on("GET", "/api/v1/libraries", [createLibrary()]);
    h.fake.on("GET", "/api/v1/libraries/health", apiError(500, "Internal error"));

    const body = (await h.call("grimmory_list_libraries", {})).json<ListJson<Library & { foldersReachable?: boolean }>>();

    expect(body.content[0]).not.toHaveProperty("foldersReachable");
    expect(body.note).toBeUndefined();
  });

  it("renders markdown from the array", async () => {
    h.fake.on("GET", "/api/v1/libraries", [createLibrary()]);

    const result = await h.call("grimmory_list_libraries", { response_format: "markdown" });

    expect(result.isError).toBe(false);
    expect(result.text).toContain("- **Reading** (ID 1) · 1 folder(s)");
  });

  it("refuses paging inputs the endpoint does not have", async () => {
    const result = await h.call("grimmory_list_libraries", { page: 1 });

    expect(result.isError).toBe(true);
    expect(h.fake.apiRequests).toHaveLength(0);
  });
});

describe("grimmory_get_library", () => {
  it("reads one library by numeric ID", async () => {
    h.fake.on("GET", "/api/v1/libraries/1", createLibrary());

    const result = await h.call("grimmory_get_library", { libraryId: 1, response_format: "markdown" });

    expect(h.fake.apiRequests.map((request) => request.path)).toEqual(["/api/v1/libraries/1", "/api/v1/libraries/1/format-counts"]);
    expect(result.text).toContain("# Reading");
    expect(result.text).toContain("/books/Reading");
  });

  it("counts the books per format, the most first", async () => {
    h.fake.on("GET", "/api/v1/libraries/1", createLibrary());
    h.fake.on("GET", "/api/v1/libraries/1/format-counts", { PDF: 1, EPUB: 11, CBX: 1, AUDIOBOOK: 1 });

    const body = (await h.call("grimmory_get_library", { libraryId: 1 })).json<{ booksPerFormat: Record<string, number> }>();
    const markdown = await h.call("grimmory_get_library", { libraryId: 1, response_format: "markdown" });

    expect(Object.entries(body.booksPerFormat)).toEqual([["EPUB", 11], ["AUDIOBOOK", 1], ["CBX", 1], ["PDF", 1]]);
    expect(markdown.text).toContain("- **Books per format:** EPUB 11, AUDIOBOOK 1, CBX 1, PDF 1 (a book with files in several formats counts in each)");
  });

  it("gives the library without counts when Grimmory does not give them, and none for an empty library", async () => {
    h.fake.on("GET", "/api/v1/libraries/1", createLibrary());
    h.fake.on("GET", "/api/v1/libraries/1/format-counts", apiError(500, "Internal error"));
    h.fake.on("GET", "/api/v1/libraries/2", createLibrary({ id: 2 }));
    h.fake.on("GET", "/api/v1/libraries/2/format-counts", {});

    expect((await h.call("grimmory_get_library", { libraryId: 1 })).json()).not.toHaveProperty("booksPerFormat");
    expect((await h.call("grimmory_get_library", { libraryId: 2, response_format: "markdown" })).text).toContain(
      "- **Books per format:** none",
    );
    expect(Object.keys(createFormatCounts()).length).toBeGreaterThan(0);
  });

  it("explains a library outside the account's assignments", async () => {
    h.fake.on("GET", "/api/v1/libraries/4", apiError(403, "Access denied."));

    const result = await h.call("grimmory_get_library", { libraryId: 4 });

    expect(result.isError).toBe(true);
    expect(result.text).toContain("Library 4 is not assigned to this account");
  });
});

describe("grimmory_find_duplicates", () => {
  it("reads the library, then asks for Grimmory's default matches", async () => {
    h.fake.on("GET", "/api/v1/libraries/2", createLibrary({ id: 2, name: "Workbench" }));
    h.fake.on("POST", "/api/v1/books/duplicates", createDuplicateGroups());

    const body = (await h.call("grimmory_find_duplicates", { libraryId: 2 })).json<DuplicatesJson>();

    const [library, search] = h.fake.apiRequests;
    expect(library!.path).toBe("/api/v1/libraries/2");
    expect(search!.body).toEqual({
      libraryId: 2,
      matchByIsbn: true,
      matchByExternalId: true,
      matchByTitleAuthor: true,
      matchByDirectory: false,
      matchByFilename: false,
    });
    const [group] = createDuplicateGroups();
    expect(body).toMatchObject({ libraryId: 2, matches: ["isbn", "external_id", "title_author"] });
    expect(body.content).toHaveLength(1);
    expect(body.content[0]).toMatchObject({ match: "TITLE_AUTHOR", suggestedTargetBookId: group!.suggestedTargetBookId });
    expect(body.content[0]!.books.map((book) => book.file)).toEqual(
      group!.books!.map((book) => expect.stringContaining(`CBX, ${book.primaryFile!.fileName!}, `) as unknown),
    );
  });

  it("asks for the matches given, names them in Grimmory's order, and marks the book to keep", async () => {
    h.fake.on("GET", "/api/v1/libraries/2", createLibrary({ id: 2, name: "Workbench" }));
    h.fake.on("POST", "/api/v1/books/duplicates", createDuplicateGroups());

    const result = await h.call("grimmory_find_duplicates", {
      libraryId: 2,
      matches: ["filename", "isbn", "filename"],
      response_format: "markdown",
    });

    expect(h.fake.apiRequests[1]!.body).toMatchObject({ matchByIsbn: true, matchByTitleAuthor: false, matchByFilename: true });
    expect(result.text).toContain('# Possible duplicates in "Workbench"');
    expect(result.text).toContain("Matched by ISBN and file name, in this order");
    expect(result.text).toContain("### 3 books with the same title and an author in common");
    expect(result.text.match(/· suggested to keep/g)).toHaveLength(1);
  });

  it("refuses a library the account cannot see, before searching", async () => {
    h.fake.on("GET", "/api/v1/libraries/4", apiError(403, "Access denied."));

    const result = await h.call("grimmory_find_duplicates", { libraryId: 4 });

    expect(result.isError).toBe(true);
    expect(result.text).toContain("Library 4 is not assigned to this account");
    expect(h.fake.apiRequests).toHaveLength(1);
  });

  it("says when no books match, and refuses an unknown or empty list of matches", async () => {
    h.fake.on("GET", "/api/v1/libraries/1", createLibrary());
    h.fake.on("POST", "/api/v1/books/duplicates", []);

    const result = await h.call("grimmory_find_duplicates", { libraryId: 1, response_format: "markdown" });
    const unknown = await h.call("grimmory_find_duplicates", { libraryId: 1, matches: ["cover"] });
    const empty = await h.call("grimmory_find_duplicates", { libraryId: 1, matches: [] });

    expect(result.text).toContain("No possible duplicates with these matches.");
    expect(unknown.isError).toBe(true);
    expect(unknown.text).toContain("isbn, external_id, title_author, directory, filename");
    expect(empty.isError).toBe(true);
  });
});
