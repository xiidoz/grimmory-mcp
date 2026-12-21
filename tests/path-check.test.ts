// ============================================================================
// Checking where Grimmory will move files before a write: requests sent to a fake Grimmory (fetch is stubbed)
// ============================================================================

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { apiError, createHarness, json, type Harness, type ProgressUpdate } from "./helpers/fake-grimmory.js";
import { createAuthorDetails, createBook, createBrowsePage, createLibrary } from "./helpers/factories.js";
import { ResponseFormatter } from "../src/services/response-formatter.js";
import {
  checkPaths,
  findPathCollisions,
  foldName,
  metadataAfter,
  metadataAfterManaged,
  pathRefusal,
  pathRiskNote,
  sidecarChange,
  storedAuthorNames,
  type PathCheck,
} from "../src/tools/path-check.js";
import type { Book, BookFile } from "../src/types.js";

let h: Harness;

beforeEach(async () => {
  h = await createHarness();
});

afterEach(async () => {
  await h.close();
});

/** A book of the library Reading whose primary file is at this path inside the library folder. */
function bookAt(id: number, path: string, title = "Pride and Prejudice", extra: Partial<Book> = {}): Book {
  const book = createBook({ id });
  return {
    ...book,
    metadata: { ...book.metadata, bookId: id, title },
    primaryFile: fileAt(id, path),
    ...extra,
  };
}

function fileAt(bookId: number, path: string, id = bookId): BookFile {
  const slash = path.lastIndexOf("/");
  const fileName = path.slice(slash + 1);
  return {
    ...createBook().primaryFile,
    id,
    bookId,
    fileName,
    fileSubPath: slash < 0 ? "" : path.slice(0, slash),
    filePath: `/books/Reading/${path}`,
    extension: fileName.split(".").pop(),
  };
}

/** A fake Grimmory with auto-move on, the library Reading with this pattern, and these books in it. */
function serve(books: Book[], options: { pattern?: string; autoMove?: boolean } = {}) {
  h.fake.on("GET", "/api/v1/settings", {
    metadataPersistenceSettings: { moveFilesToLibraryPattern: options.autoMove ?? true },
  });
  h.fake.on("GET", "/api/v1/libraries", [createLibrary({ fileNamingPattern: options.pattern ?? "{title}" })]);
  h.fake.on("GET", "/api/v1/books/page", createBrowsePage(books, { size: 100 }));
  h.fake.on("GET", /^\/api\/v1\/books\/\d+$/, (request) => {
    const book = books.find((candidate) => candidate.id === Number(request.path.split("/").pop()));
    return book ? json(book) : apiError(404, "Book not found");
  });
  h.fake.on("GET", "/api/v1/authors/by-name", apiError(400, "d != java.lang.String"));
}

describe("checkPaths", () => {
  const signal = new AbortController().signal;

  it("is clear when no file moves, and then lists nothing", async () => {
    serve([bookAt(1, "Pride and Prejudice.epub")]);
    const check = await checkPaths(h.client, signal, [{ book: bookAt(1, "Pride and Prejudice.epub"), metadata: { title: "Pride and Prejudice" } }], null);
    expect(check).toEqual({ kind: "clear" });
    expect(h.fake.apiRequests.map((r) => r.path)).toEqual(["/api/v1/libraries"]);
  });

  it("finds a new path that is another book's file, and one that differs from it only in case or accents", async () => {
    const books = [bookAt(1, "Pride and Prejudice.epub"), bookAt(2, "Emma.epub", "Emma"), bookAt(3, "Pe\u0300re Goriot.epub", "Père Goriot")];
    serve(books);
    const check = await checkPaths(
      h.client,
      signal,
      [
        { book: books[0]!, metadata: { title: "Emma" } },
        { book: bookAt(4, "Other.epub"), metadata: { title: "P\u00e8re goriot" } },
      ],
      null,
    );
    expect(check).toEqual({
      kind: "collides",
      collisions: [
        { bookId: 1, from: "Pride and Prejudice.epub", to: "Emma.epub", otherBookId: 2, otherPath: "Emma.epub", otherMoves: false, exact: true },
        {
          bookId: 4,
          from: "Other.epub",
          to: "P\u00e8re goriot.epub",
          otherBookId: 3,
          otherPath: "Pe\u0300re Goriot.epub",
          otherMoves: false,
          exact: false,
        },
      ],
    });
  });

  it("finds two books of one write that would get one path, once", async () => {
    const books = [bookAt(1, "Pride and Prejudice.epub"), bookAt(2, "Emma.epub", "Emma")];
    serve(books);
    const check = await checkPaths(
      h.client,
      signal,
      books.map((book) => ({ book, metadata: { title: "Persuasion" } })),
      null,
    );
    expect(check).toEqual({
      kind: "collides",
      collisions: [
        { bookId: 1, from: "Pride and Prejudice.epub", to: "Persuasion.epub", otherBookId: 2, otherPath: "Persuasion.epub", otherMoves: true, exact: true },
      ],
    });
  });

  it("reads the books whose file is in a new folder, for their other formats and files", async () => {
    const neighbour = bookAt(2, "Jane Austen/Emma.epub", "Emma", {
      alternativeFormats: [fileAt(2, "Jane Austen/Persuasion.pdf", 20)],
      supplementaryFiles: [fileAt(2, "Jane Austen/cover.jpg", 21)],
    });
    const elsewhere = bookAt(3, "Charles Dickens/Bleak House.epub", "Bleak House");
    serve([bookAt(1, "Persuasion.pdf"), neighbour, elsewhere], { pattern: "{authors}/{title}" });
    const book = bookAt(1, "Persuasion.pdf", "Persuasion");

    const check = await checkPaths(h.client, signal, [{ book, metadata: { title: "Persuasion", authors: ["Jane Austen"] } }], null);

    expect(check).toMatchObject({ kind: "collides", collisions: [{ bookId: 1, to: "Jane Austen/Persuasion.pdf", otherBookId: 2, exact: true }] });
    // Only the book in the new folder is read, not the one elsewhere.
    expect(h.fake.apiRequests.filter((r) => r.path.startsWith("/api/v1/books/") && r.path !== "/api/v1/books/page").map((r) => r.path)).toEqual([
      "/api/v1/books/2",
    ]);
  });

  it("compares paths only within one library folder", async () => {
    const other = { ...bookAt(2, "Emma.epub", "Emma"), primaryFile: { ...fileAt(2, "Emma.epub"), filePath: "/books/Workbench/Emma.epub" } };
    serve([bookAt(1, "Pride and Prejudice.epub"), other]);
    const check = await checkPaths(h.client, signal, [{ book: bookAt(1, "Pride and Prejudice.epub"), metadata: { title: "Emma" } }], null);
    expect(check).toEqual({ kind: "clear" });
  });

  it("pages through the library, sorted, and counts the pages and reads in the progress", async () => {
    const books = Array.from({ length: 3 }, (_, i) => bookAt(i + 2, `Book ${i}.epub`, `Book ${i}`));
    serve([bookAt(1, "Pride and Prejudice.epub"), ...books]);
    let pages = 0;
    h.fake.on("GET", "/api/v1/books/page", (request) => {
      pages += 1;
      const page = Number(request.query.get("page"));
      return json(createBrowsePage([books[page]!], { number: page, size: 100, totalElements: 300, totalPages: 3 }));
    });
    const check = await checkPaths(h.client, signal, [{ book: bookAt(1, "Pride and Prejudice.epub"), metadata: { title: "Book 2" } }], null);
    expect(pages).toBe(3);
    expect(h.fake.find("GET", "/api/v1/books/page")!.query.get("sort")).toBe("addedOn");
    expect(check).toMatchObject({ kind: "collides", collisions: [{ otherBookId: 4, exact: true }] });
  });

  it("says why it could not check", async () => {
    serve([bookAt(1, "Pride and Prejudice.epub")], { pattern: "{unknown}" });
    expect(await checkPaths(h.client, signal, [{ book: bookAt(1, "Pride and Prejudice.epub"), metadata: {} }], null)).toEqual({
      kind: "unchecked",
      reason: expect.stringContaining("the new paths of book 1 cannot be worked out") as string,
    });
    h.fake.on("GET", "/api/v1/libraries", apiError(500, "An unexpected error occurred."));
    expect(await checkPaths(h.client, signal, [{ book: bookAt(1, "Pride and Prejudice.epub"), metadata: {} }], null)).toEqual({
      kind: "unchecked",
      reason: expect.stringContaining("Grimmory's libraries could not be read") as string,
    });
  });
});

describe("findPathCollisions", () => {
  const byTitle = () => "{title}";

  it("finds files of several books that would move to one path, with the values they share", () => {
    const books = [bookAt(1, "a/Emma.epub", "Emma"), bookAt(2, "b/Emma.epub", "Emma"), bookAt(3, "Persuasion.epub", "Persuasion")];

    expect(findPathCollisions(books, byTitle)).toEqual({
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
  });

  it("finds a file that would move onto another book's file, in a book format or not", () => {
    const pdf = fileAt(1, "Emma.pdf", 11);
    const books = [
      bookAt(1, "Emma.epub", "Emma", { alternativeFormats: [pdf] }),
      bookAt(2, "old/Emma.pdf", "Emma"),
      bookAt(3, "Persuasion.epub", "Persuasion", { supplementaryFiles: [fileAt(3, "notes.txt", 31)] }),
      bookAt(4, "x/Sanditon.epub", "Sanditon", { supplementaryFiles: [fileAt(4, "x/notes.txt", 41)] }),
    ];

    const { collisions } = findPathCollisions(books, byTitle);

    expect(collisions.map((meeting) => [meeting.path, meeting.files.map((file) => file.bookId), meeting.sharedValues])).toEqual([
      ["Emma.pdf", [1, 2], { title: "Emma" }],
      ["notes.txt", [3, 4], {}],
    ]);
  });

  it("lists books that point at one file now apart from files that would move", () => {
    const books = [bookAt(1, "Emma.epub", "Emma"), bookAt(2, "Emma.epub", "Emma")];

    const found = findPathCollisions(books, byTitle);

    expect(found.collisions).toEqual([]);
    expect(found.shared).toEqual([
      expect.objectContaining({
        path: "Emma.epub",
        exact: true,
        files: [
          { bookId: 1, title: "Emma", from: "Emma.epub", to: "Emma.epub" },
          { bookId: 2, title: "Emma", from: "Emma.epub", to: "Emma.epub" },
        ],
        sharedValues: { title: "Emma" },
      }),
    ]);
  });

  it("marks paths that differ only in case or accent encoding, and keeps library folders apart", () => {
    const elsewhere = { ...fileAt(3, "Emma.epub"), filePath: "/books/Elsewhere/Emma.epub" };
    const books = [
      bookAt(1, "P\u00e8re Goriot.epub", "P\u00e8re Goriot"),
      bookAt(2, "x.epub", "Pe\u0300re goriot"),
      bookAt(3, "Emma.epub", "Emma", { primaryFile: elsewhere }),
      bookAt(4, "y.epub", "Emma"),
    ];

    const { collisions } = findPathCollisions(books, byTitle);

    expect(collisions).toEqual([
      expect.objectContaining({ path: "P\u00e8re Goriot.epub", exact: false, sharedValues: { title: "P\u00e8re Goriot" } }),
    ]);
  });

  it("lists books whose paths it cannot work out, and still counts their files", () => {
    const folder = { ...fileAt(1, "Emma.epub"), folderBased: true };
    const books = [bookAt(1, "Emma.epub", "Emma", { primaryFile: folder }), bookAt(2, "x.epub", "Emma")];

    const found = findPathCollisions(books, byTitle);

    expect(found.unpredicted).toEqual([{ bookId: 1, reason: expect.stringContaining("kept as a folder") as string }]);
    expect(found.collisions.map((meeting) => meeting.files.map((file) => file.bookId))).toEqual([[1, 2]]);
  });
});

describe("the metadata after a write", () => {
  it("takes the spelling Grimmory stores for an author it finds, and the first spelling of a new one", async () => {
    h.fake.on("GET", "/api/v1/authors/by-name", (request) =>
      request.query.get("name") === "jane austen" ? json(createAuthorDetails({ name: "Jane Austen" })) : apiError(400, "d != java.lang.String"),
    );
    const stored = await storedAuthorNames(h.client, ["jane austen", "Ann Radcliffe", "ann radcliffe", " "], new AbortController().signal);
    expect(stored).toEqual(
      new Map([
        ["jane austen", "Jane Austen"],
        ["Ann Radcliffe", "Ann Radcliffe"],
        ["ann radcliffe", "Ann Radcliffe"],
      ]),
    );
    h.fake.on("GET", "/api/v1/authors/by-name", apiError(500, "An unexpected error occurred."));
    expect(await storedAuthorNames(h.client, ["Jane Austen"], new AbortController().signal)).toBeUndefined();
  });

  it("replaces or adds authors, leaves out blank values, and keeps locked fields where Grimmory does", () => {
    const book = bookAt(1, "Pride and Prejudice.epub");
    const stored = new Map([["jane austen", "Jane Austen"]]);
    expect(metadataAfter({ book, change: { authors: ["Ann Radcliffe"], subtitle: " " } }, stored)).toMatchObject({ authors: ["Ann Radcliffe"] });
    expect(metadataAfter({ book, change: { authors: ["jane austen", "Ann Radcliffe"] }, mergeAuthors: true }, stored).authors).toEqual([
      "Jane Austen",
      "Ann Radcliffe",
    ]);
    expect(metadataAfter({ book, change: {}, clear: ["title"] }, stored).title).toBeUndefined();
    const locked = { ...book, metadata: { ...book.metadata, titleLocked: true } };
    expect(metadataAfter({ book: locked, change: { title: "Emma" }, keepLocked: true }, stored).title).toBe("Pride and Prejudice");
    expect(metadataAfter({ book: locked, change: { title: "Emma" } }, stored).title).toBe("Emma");
  });

  it("reads the fields of file names from a sidecar file", () => {
    expect(
      sidecarChange({
        metadata: { title: "Emma", authors: ["Jane Austen", 3], series: { name: "Novels", number: 4 }, publishedDate: "1815-12-23", tags: ["x"] },
      }),
    ).toEqual({
      title: "Emma",
      subtitle: undefined,
      authors: ["Jane Austen"],
      publisher: undefined,
      publishedDate: "1815-12-23",
      language: undefined,
      isbn13: undefined,
      isbn10: undefined,
      seriesName: "Novels",
      seriesNumber: 4,
    });
    expect(sidecarChange({ version: "1.0" })).toBeUndefined();
  });

  it("merges authors as Grimmory does: targets in the given spelling, at the end, once per merged author", () => {
    const metadata = { authors: ["Robert Louis Stevenson", "Stevenson & Osbourne", "Osbourne, Lloyd"] };
    expect(
      metadataAfterManaged("authors", metadata, { merge: ["stevenson & osbourne", "osbourne, lloyd"], into: ["Robert Louis STEVENSON", "Lloyd Osbourne"] })
        .authors,
    ).toEqual(["Robert Louis STEVENSON", "Robert Louis STEVENSON", "Lloyd Osbourne", "Robert Louis STEVENSON", "Lloyd Osbourne"]);
    expect(metadataAfterManaged("authors", metadata, { delete: ["OSBOURNE, LLOYD"] }).authors).toEqual(["Robert Louis Stevenson", "Stevenson & Osbourne"]);
  });

  it("merges and deletes single values without regard to case or accents", () => {
    const metadata = { title: "Emma", seriesName: "Nóvels", seriesNumber: 4, publisher: "John Murray", language: "en" };
    expect(metadataAfterManaged("series", metadata, { delete: ["novels"] })).toEqual({ title: "Emma", publisher: "John Murray", language: "en" });
    expect(metadataAfterManaged("publishers", metadata, { merge: ["JOHN MURRAY"], into: ["Murray"] }).publisher).toBe("Murray");
    expect(metadataAfterManaged("languages", metadata, { merge: ["de"], into: ["German"] }).language).toBe("en");
    expect(metadataAfterManaged("tags", metadata, { delete: ["classic"] })).toEqual(metadata);
    expect(foldName("Père ")).toBe(foldName("pere"));
  });
});

describe("what the writes tell the user", () => {
  const formatter = new ResponseFormatter();
  const collides = (exact: boolean): PathCheck => ({
    kind: "collides",
    collisions: [{ bookId: 1, from: "a.epub", to: "Emma.epub", otherBookId: 2, otherPath: exact ? "Emma.epub" : "emma.epub", otherMoves: false, exact }],
  });

  it("refuses only files that would land on another book's file", () => {
    expect(pathRefusal(formatter, { kind: "clear" })).toBeUndefined();
    expect(pathRefusal(formatter, collides(false))).toBeUndefined();
    const refusal = pathRefusal(formatter, collides(true))!;
    expect(refusal.isError).toBe(true);
    expect(refusal.content[0]!.text).toContain("- book 1: `a.epub` → `Emma.epub`, onto the file of book 2");
  });

  it("explains the risk of case and accent differences and of an unchecked change", () => {
    expect(pathRiskNote({ kind: "clear" })).toBeUndefined();
    expect(pathRiskNote(collides(false))).toContain("differs only in case or accent encoding from `emma.epub`, the file of book 2");
    expect(pathRiskNote({ kind: "unchecked", reason: "the books could not be listed" })).toContain(
      "This server could not check where Grimmory will move the files: the books could not be listed.",
    );
  });
});

describe("the writes that move files", () => {
  const emma = () => bookAt(2, "Emma.epub", "Emma");
  const REFUSED = 'Refused: with "Auto-Move Files on Metadata Update" on, Grimmory would move files onto those of other books';

  it("grimmory_update_book_metadata refuses a title that moves the file onto another book's, and changes nothing", async () => {
    serve([bookAt(1, "Pride and Prejudice.epub"), emma()]);

    const result = await h.call("grimmory_update_book_metadata", { bookId: 1, metadata: { title: "Emma" } });

    expect(result.isError).toBe(true);
    expect(result.text).toContain(REFUSED);
    expect(result.text).toContain("- book 1: `Pride and Prejudice.epub` → `Emma.epub`, onto the file of book 2");
    expect(h.fake.apiRequests.every((request) => request.method === "GET")).toBe(true);
  });

  it("grimmory_update_book_metadata with onlyEmpty checks only the empty fields", async () => {
    serve([bookAt(1, "Pride and Prejudice.epub"), emma()]);
    h.fake.on("PUT", "/api/v1/books/1/metadata", {});

    // The book has a title, so Grimmory keeps it: no file moves onto Emma's.
    const result = await h.call("grimmory_update_book_metadata", { bookId: 1, metadata: { title: "Emma", subtitle: "A Novel" }, onlyEmpty: true });

    expect(result.isError, result.text).toBe(false);
    expect(h.fake.find("PUT", "/api/v1/books/1/metadata")!.body).toEqual({ metadata: { subtitle: "A Novel" }, clearFlags: {} });
  });

  it("grimmory_update_book_metadata asks first when a new path differs from another file only in case", async () => {
    serve([bookAt(1, "Pride and Prejudice.epub"), bookAt(2, "emma.epub", "emma")]);
    h.fake.on("PUT", "/api/v1/books/1/metadata", { title: "Emma" });

    const preview = await h.call("grimmory_update_book_metadata", { bookId: 1, metadata: { title: "Emma" } });
    expect(preview.isError).toBe(false);
    expect(preview.json<{ changed: boolean; preview: string; note: string }>()).toMatchObject({
      changed: false,
      preview: "This would change title of book 1.",
      note: expect.stringContaining("differs only in case or accent encoding from `emma.epub`, the file of book 2") as string,
    });
    expect(h.fake.find("PUT", "/api/v1/books/1/metadata")).toBeUndefined();

    const result = await h.confirmed("grimmory_update_book_metadata", { bookId: 1, metadata: { title: "Emma" } });
    expect(result.isError, result.text).toBe(false);
    expect(h.fake.find("PUT", "/api/v1/books/1/metadata")).toBeDefined();
  });

  it("grimmory_update_book_metadata reports the pages of the library it lists", async () => {
    serve([bookAt(1, "Pride and Prejudice.epub"), emma()]);
    h.fake.on("PUT", "/api/v1/books/1/metadata", { title: "Persuasion" });
    const updates: ProgressUpdate[] = [];

    const result = await h.call(
      "grimmory_update_book_metadata",
      { bookId: 1, metadata: { title: "Persuasion" } },
      { onprogress: (update) => updates.push(update) },
    );

    expect(result.isError, result.text).toBe(false);
    // Emma is in the folder the file moves into, so the check reads it for its other files.
    expect(updates).toEqual([
      { progress: 1, total: 1, message: "Listed page 1 of 1 of library 1" },
      { progress: 2, total: 2, message: 'Read "Emma"' },
    ]);
  });

  it("grimmory_update_book_metadata checks nothing while auto-move is off", async () => {
    serve([bookAt(1, "Pride and Prejudice.epub"), emma()], { autoMove: false });
    h.fake.on("PUT", "/api/v1/books/1/metadata", { title: "Emma" });

    const result = await h.call("grimmory_update_book_metadata", { bookId: 1, metadata: { title: "Emma" } });

    expect(result.isError).toBe(false);
    expect(h.fake.apiRequests.map((r) => `${r.method} ${r.path}`)).toEqual([
      "GET /api/v1/books/1",
      "GET /api/v1/settings",
      "PUT /api/v1/books/1/metadata",
    ]);
  });

  it("grimmory_bulk_edit_metadata refuses to give two books of the call one path", async () => {
    serve([bookAt(1, "Pride and Prejudice.epub"), emma()], { pattern: "{publisher}" });

    const result = await h.call("grimmory_bulk_edit_metadata", { bookIds: [1, 2], publisher: "John Murray" });

    expect(result.isError).toBe(true);
    expect(result.text).toContain("- book 1: `Pride and Prejudice.epub` → `John Murray.epub`, onto the new path of book 2 in this change");
    expect(h.fake.find("PUT", "/api/v1/books/bulk-edit-metadata")).toBeUndefined();
  });

  it("grimmory_bulk_edit_metadata answers a small change with a preview when it cannot check", async () => {
    serve([bookAt(1, "Pride and Prejudice.epub"), emma()], { pattern: "{unknown}" });
    h.fake.on("PUT", "/api/v1/books/bulk-edit-metadata", () => new Response(null, { status: 204 }));

    const preview = await h.call("grimmory_bulk_edit_metadata", { bookIds: [1, 2], publisher: "John Murray" });
    expect(preview.json<{ items: string[]; note: string }>()).toMatchObject({
      items: ["1: Pride and Prejudice", "2: Emma"],
      note: expect.stringContaining("This server could not check where Grimmory will move the files: the new paths of book 1") as string,
    });

    const result = await h.confirmed("grimmory_bulk_edit_metadata", { bookIds: [1, 2], publisher: "John Murray" });
    expect(result.isError, result.text).toBe(false);
    expect(h.fake.find("PUT", "/api/v1/books/bulk-edit-metadata")).toBeDefined();
  });

  it("grimmory_consolidate_metadata refuses a merge that moves a file onto another book's, before its preview", async () => {
    const egerton = bookAt(1, "Egerton.epub", "Pride and Prejudice");
    const other = { ...emma(), metadata: { ...emma().metadata, publisher: "T. Egerton" } };
    serve([egerton, other], { pattern: "{publisher}" });
    h.fake.on("GET", "/api/v1/books/page", (request) =>
      json(createBrowsePage(request.query.get("facet")?.startsWith("library:") ? [egerton, other] : [other], { size: 100 })),
    );

    const result = await h.call("grimmory_consolidate_metadata", {
      metadataType: "publishers",
      targetValue: "Egerton",
      valuesToMerge: ["t. egerton"],
    });

    expect(result.isError).toBe(true);
    expect(result.text).toContain("- book 2: `Emma.epub` → `Egerton.epub`, onto the file of book 1");
    expect(h.fake.find("POST", "/api/v1/books/metadata/manage/consolidate")).toBeUndefined();
  });

  it("grimmory_delete_metadata_values says in its preview what the check covers and why it could not check", async () => {
    serve([bookAt(1, "Pride and Prejudice.epub"), emma()], { pattern: "{unknown}" });

    const preview = await h.call("grimmory_delete_metadata_values", { metadataType: "tags", valuesToDelete: ["classic"] });

    const note = preview.json<{ note: string }>().note;
    expect(note).toContain("The check of the new paths covers the books this account can see");
    expect(note).toContain("This server could not check where Grimmory will move the files");
  });

  it("grimmory_import_sidecar refuses a sidecar file whose title moves the file onto another book's", async () => {
    serve([bookAt(1, "Pride and Prejudice.epub"), emma()]);
    h.fake.on("GET", "/api/v1/books/1/sidecar", { version: "1.0", metadata: { title: "Emma" } });

    const result = await h.call("grimmory_import_sidecar", { bookId: 1 });

    expect(result.isError).toBe(true);
    expect(result.text).toContain("- book 1: `Pride and Prejudice.epub` → `Emma.epub`, onto the file of book 2");
    expect(h.fake.find("POST", "/api/v1/books/1/sidecar/import")).toBeUndefined();
  });

  it("grimmory_import_sidecar leaves a locked title as Grimmory does, and goes ahead", async () => {
    const locked = bookAt(1, "Pride and Prejudice.epub");
    serve([{ ...locked, metadata: { ...locked.metadata, titleLocked: true } }, emma()]);
    h.fake.on("GET", "/api/v1/books/1/sidecar", { version: "1.0", metadata: { title: "Emma" } });
    h.fake.on("POST", "/api/v1/books/1/sidecar/import", { message: "Imported" });

    const result = await h.call("grimmory_import_sidecar", { bookId: 1 });

    expect(result.isError, result.text).toBe(false);
    expect(h.fake.find("POST", "/api/v1/books/1/sidecar/import")).toBeDefined();
  });

  it("grimmory_import_sidecar answers with a preview when it cannot check, and imports once confirmed", async () => {
    serve([bookAt(1, "Pride and Prejudice.epub"), emma()], { pattern: "{unknown}" });
    h.fake.on("GET", "/api/v1/books/1/sidecar", { version: "1.0", metadata: { title: "Emma" } });
    h.fake.on("POST", "/api/v1/books/1/sidecar/import", { message: "Imported" });

    const preview = await h.call("grimmory_import_sidecar", { bookId: 1 });
    expect(preview.json<{ changed: boolean }>().changed).toBe(false);
    expect(preview.json<{ note: string }>().note).toContain("This server could not check where Grimmory will move the files");
    expect(h.fake.find("POST", "/api/v1/books/1/sidecar/import")).toBeUndefined();

    const result = await h.confirmed("grimmory_import_sidecar", { bookId: 1 });
    expect(result.isError, result.text).toBe(false);
    expect(result.json()).toMatchObject({ message: "Imported", bookId: 1 });
  });

  it("grimmory_bulk_import_sidecar reads every sidecar file of the library, and refuses a collision", async () => {
    serve([bookAt(1, "Pride and Prejudice.epub"), emma()]);
    h.fake.on("GET", "/api/v1/libraries/1", createLibrary());
    h.fake.on("GET", "/api/v1/libraries/1/format-counts", { EPUB: 2 });
    h.fake.on("GET", "/api/v1/books/1/sidecar", { version: "1.0", metadata: { title: "Emma" } });
    h.fake.on("GET", "/api/v1/books/2/sidecar", () => new Response(null, { status: 404 }));

    const result = await h.call("grimmory_bulk_import_sidecar", { libraryId: 1 });

    expect(result.isError).toBe(true);
    expect(result.text).toContain("- book 1: `Pride and Prejudice.epub` → `Emma.epub`, onto the file of book 2");
    expect(h.fake.find("GET", "/api/v1/books/2/sidecar")).toBeDefined();
  });
});
