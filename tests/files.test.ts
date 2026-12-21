// ============================================================================
// File tools: requests sent to a fake Grimmory (fetch is stubbed)
// ============================================================================

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { apiError, createHarness, empty, json, type Harness, type ListJson } from "./helpers/fake-grimmory.js";
import { createBook, createBrowsePage, createLibrary } from "./helpers/factories.js";
import type { FileMoveReport, FilePreview, PathCollisionReport } from "../src/services/response-formatter.js";
import type { Book, Library } from "../src/types.js";
import { MAX_LIBRARY_MOVES, MOVE_LIST_LIMIT } from "../src/constants.js";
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
      notes: [
        "\"Auto-Move Files on Metadata Update\" is on: Grimmory moves a book's files at each metadata change.",
        "Files that would meet at their next metadata change (collisions): Grimmory would replace the file already at such a " +
          "path. Tell the books apart in metadata the pattern uses, such as an edition in the title, or use a pattern that " +
          "tells them apart, such as one with {year}.",
      ],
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

describe("grimmory_move_files", () => {
  /** A book of library 1 (Reading) or 2 (Workbench), in the folder of the same ID, with its primary file at this path. */
  function shelved(id: number, path: string, title: string, libraryId = 1): Book {
    return { ...bookAt(id, path, title, libraryId), libraryPath: { id: libraryId } };
  }
  const reading = (pattern?: string, paths = [{ id: 1, path: "/books/Reading" }]) => createLibrary({ fileNamingPattern: pattern, paths });
  const workbench = (pattern?: string) =>
    createLibrary({ id: 2, name: "Workbench", fileNamingPattern: pattern, paths: [{ id: 2, path: "/books/Workbench" }] });

  /** Grimmory with these books and libraries; `others` are books the call does not name. */
  function serve(books: Book[], options: { libraries?: Library[]; others?: Book[] } = {}) {
    const all = [...books, ...(options.others ?? [])];
    h.fake.on("GET", "/api/v1/settings", settings(false));
    h.fake.on("GET", "/api/v1/libraries", options.libraries ?? [reading("{authors}/{title}"), workbench("{title}")]);
    for (const book of all) h.fake.on("GET", `/api/v1/books/${book.id}`, book);
    h.fake.on("GET", "/api/v1/books/page", (request) => {
      const library = Number(request.query.getAll("facet")[0]?.replace("library:", ""));
      return json(createBrowsePage(all.filter((book) => book.libraryId === library), { size: 100 }));
    });
  }
  /** Grimmory moves the files as asked: after the request, each of these books reads as given. */
  function moveTo(after: Book[]) {
    h.fake.on("POST", "/api/v1/files/move", () => {
      for (const book of after) h.fake.on("GET", `/api/v1/books/${book.id}`, book);
      return empty();
    });
  }
  const moveRequests = () => h.fake.apiRequests.filter((request) => request.method === "POST" && request.path === "/api/v1/files/move");
  /** The call in markdown, made again with the token its preview gives. */
  async function confirmedInMarkdown(args: Record<string, unknown>) {
    const preview = await h.call("grimmory_move_files", { ...args, response_format: "markdown" });
    const token = /confirm: "([^"]+)"/.exec(preview.text)?.[1];
    if (!token) throw new Error(`No preview: ${preview.text}`);
    return h.call("grimmory_move_files", { ...args, response_format: "markdown", confirm: token });
  }
  type Preview = { changed: boolean; preview: string; items: string[]; note?: string; confirm: string };

  it("answers its first call with where the files would go, and moves nothing", async () => {
    serve([shelved(1, "Pride and Prejudice.epub", "Pride and Prejudice")]);

    const result = await h.call("grimmory_move_files", { bookIds: [1] });

    expect(result.isError, result.text).toBe(false);
    const preview = result.json<Preview>();
    expect(preview.changed).toBe(false);
    expect(preview.preview).toBe("This would move the files of 1 book to the naming pattern of their library.");
    expect(preview.items).toEqual(['book 1 "Pride and Prejudice": `Pride and Prejudice.epub` → `Jane Austen/Pride and Prejudice.epub`']);
    expect(preview.note).toContain('Naming pattern of "Reading": `{authors}/{title}` (the library\'s own pattern).');
    expect(moveRequests()).toHaveLength(0);
  });

  it("moves the files once confirmed, keeping each book in its folder, and lists the files that moved", async () => {
    serve([shelved(1, "Pride and Prejudice.epub", "Pride and Prejudice")]);
    moveTo([shelved(1, "Jane Austen/Pride and Prejudice.epub", "Pride and Prejudice")]);

    const result = await h.confirmed("grimmory_move_files", { bookIds: [1] });

    expect(result.isError, result.text).toBe(false);
    expect(moveRequests().map((request) => request.body)).toEqual([{ moves: [{ bookId: 1, targetLibraryId: 1, targetLibraryPathId: 1 }] }]);
    expect(result.json<FileMoveReport & { changed: boolean }>()).toEqual({
      changed: true,
      moved: [{ bookId: 1, title: "Pride and Prejudice", files: [{ from: "Pride and Prejudice.epub", to: "Jane Austen/Pride and Prejudice.epub" }] }],
      movedCount: 1,
      notMoved: [],
      notMovedCount: 0,
      unread: [],
      notSent: [],
      sharedPaths: [],
    });
  });

  it("sends the folder a book is in, where Grimmory would take the library's first", async () => {
    const book = { ...shelved(1, "Emma.epub", "Emma"), libraryPath: { id: 3 } };
    book.primaryFile = { ...book.primaryFile, filePath: "/books/More/Emma.epub" };
    serve([book], {
      libraries: [reading("{authors}/{title}", [{ id: 1, path: "/books/Reading" }, { id: 3, path: "/books/More" }]), workbench()],
    });
    moveTo([]);

    await h.confirmed("grimmory_move_files", { bookIds: [1] });

    expect(moveRequests().map((request) => request.body)).toEqual([{ moves: [{ bookId: 1, targetLibraryId: 1, targetLibraryPathId: 3 }] }]);
  });

  it("moves books into the first folder of another library, under that library's pattern", async () => {
    serve([shelved(1, "Jane Austen/Pride and Prejudice.epub", "Pride and Prejudice")]);
    moveTo([shelved(1, "Pride and Prejudice.epub", "Pride and Prejudice", 2)]);

    const preview = (await h.call("grimmory_move_files", { bookIds: [1], targetLibraryId: 2 })).json<Preview>();
    const result = await confirmedInMarkdown({ bookIds: [1], targetLibraryId: 2 });

    expect(preview.preview).toBe('This would move the files of 1 book to the naming pattern of library "Workbench".');
    expect(preview.items).toEqual([
      'book 1 "Pride and Prejudice": `Jane Austen/Pride and Prejudice.epub` in "Reading" → `Pride and Prejudice.epub` in "Workbench"',
    ]);
    expect(preview.note).toContain("A book moved into another library follows that library's settings from then on");
    expect(moveRequests().map((request) => request.body)).toEqual([{ moves: [{ bookId: 1, targetLibraryId: 2, targetLibraryPathId: 2 }] }]);
    expect(result.text).toContain(
      '# Moved the files of 1 book\n- book 1 "Pride and Prejudice", from "Reading" to "Workbench": `Jane Austen/Pride and Prejudice.epub` → `Pride and Prejudice.epub`',
    );
  });

  it("refuses a folder of another library, and a library or folder this account cannot see", async () => {
    serve([shelved(1, "Emma.epub", "Emma")]);

    const results = [
      await h.call("grimmory_move_files", { bookIds: [1], targetLibraryId: 1, targetFolderId: 2 }),
      await h.call("grimmory_move_files", { bookIds: [1], targetLibraryId: 9 }),
      await h.call("grimmory_move_files", { bookIds: [1], targetFolderId: 9 }),
    ];

    expect(results.every((result) => result.isError)).toBe(true);
    expect(results[0]!.text).toContain('Folder 2 belongs to library 2 ("Workbench"), not to library 1. Nothing was moved.');
    expect(results[1]!.text).toContain("Library 9 was not found, or this account cannot see it.");
    expect(results[2]!.text).toContain("Folder 9 is not a folder of a library this account can see");
    expect(moveRequests()).toHaveLength(0);
  });

  it("refuses books it cannot see", async () => {
    serve([shelved(1, "Emma.epub", "Emma")]);
    h.fake.on("GET", "/api/v1/books/3", apiError(404, "Book not found"));

    const result = await h.call("grimmory_move_files", { bookIds: [1, 3] });

    expect(result.isError).toBe(true);
    expect(result.text).toContain("Book 3 was not found, or is not in a library assigned to this account. Nothing was moved.");
  });

  it("refuses a move onto the file of another book in the target folder", async () => {
    serve([shelved(1, "Jane Austen/Emma.epub", "Emma")], { others: [shelved(5, "Emma.epub", "Emma", 2)] });

    const result = await h.call("grimmory_move_files", { bookIds: [1], targetLibraryId: 2 });

    expect(result.isError).toBe(true);
    expect(result.text).toContain("Refused: Grimmory would move files onto those of other books");
    expect(result.text).toContain("- book 1: `Jane Austen/Emma.epub` → `Emma.epub`, onto the file of book 5");
    expect(result.text).toContain("or move them into another folder");
    expect(moveRequests()).toHaveLength(0);
  });

  it("asks first, naming the risk, for a path that differs from another book's file only in case, and moves once confirmed", async () => {
    serve([shelved(1, "Jane Austen/Emma.epub", "Emma")], { others: [shelved(5, "emma.epub", "emma", 2)] });
    moveTo([]);

    const preview = (await h.call("grimmory_move_files", { bookIds: [1], targetLibraryId: 2 })).json<Preview>();
    await h.confirmed("grimmory_move_files", { bookIds: [1], targetLibraryId: 2 });

    expect(preview.note).toContain("These new paths differ from other files only in case or accent encoding.");
    expect(moveRequests()).toHaveLength(1);
  });

  it("says when there is nothing to move, without a preview", async () => {
    serve([shelved(1, "Jane Austen/Emma.epub", "Emma")]);

    const result = await h.call("grimmory_move_files", { bookIds: [1] });

    expect(result.isError).toBe(false);
    expect(result.json()).toEqual({
      message: "Nothing to move: every file of this book is already where the naming pattern puts it.",
      changed: false,
    });
  });

  it("asks Grimmory to move ten books at a time", async () => {
    const books = Array.from({ length: 12 }, (_, index) => shelved(index + 1, `Book ${index + 1}.epub`, `Title ${index + 1}`));
    serve(books);
    moveTo([]);

    await h.confirmed("grimmory_move_files", { bookIds: books.map((book) => book.id) });

    expect(moveRequests().map((request) => (request.body as { moves: unknown[] }).moves.length)).toEqual([10, 2]);
  });

  it("lists the books Grimmory did not move", async () => {
    serve([shelved(1, "Emma.epub", "Emma")]);
    moveTo([]);

    const result = await confirmedInMarkdown({ bookIds: [1] });

    expect(result.isError).toBe(false);
    expect(result.text).toContain('# No file moved\n\nGrimmory did not move book 1 "Emma". Its log says why');
  });

  it("explains a refusal of Grimmory whose storage is not set as local", async () => {
    serve([shelved(1, "Emma.epub", "Emma")]);
    h.fake.on("POST", "/api/v1/files/move", apiError(409, "A conflict occurred."));

    const result = await h.confirmed("grimmory_move_files", { bookIds: [1] });

    expect(result.isError).toBe(true);
    expect(result.text).toContain("It moves files only when its storage is set as local (DISK_TYPE=LOCAL, the default)");
  });

  it("stops after a request that times out, and names the books it did not send", async () => {
    await h.close();
    h = await createHarness({ longTimeoutMs: 50 });
    const books = Array.from({ length: 11 }, (_, index) => shelved(index + 1, `Book ${index + 1}.epub`, `Title ${index + 1}`));
    serve(books);
    h.fake.on("POST", "/api/v1/files/move", (request) =>
      new Promise<Response>((_, reject) => request.signal?.addEventListener("abort", () => reject(request.signal!.reason))),
    );

    const result = await confirmedInMarkdown({ bookIds: books.map((book) => book.id) });

    expect(result.isError).toBe(true);
    expect(moveRequests()).toHaveLength(1);
    expect(result.text).toContain("timed out: Grimmory may still be moving their files");
    expect(result.text).not.toContain("Grimmory did not move");
    expect(result.text).toContain("Book 11 was not sent; call this tool again for it.");
  });

  it("moves a book without files into another library", async () => {
    const book: Book = { ...createBook({ id: 7, isPhysical: true, alternativeFormats: [], supplementaryFiles: [] }), primaryFile: undefined };
    serve([book]);
    moveTo([{ ...book, libraryId: 2, libraryPath: { id: 2 } }]);

    const preview = (await h.call("grimmory_move_files", { bookIds: [7], targetLibraryId: 2 })).json<Preview>();
    const result = await h.confirmed("grimmory_move_files", { bookIds: [7], targetLibraryId: 2 });

    expect(preview.items).toEqual(['book 7 "Pride and Prejudice": it has no files; only its library changes']);
    expect(result.json<FileMoveReport>().moved).toEqual([{ bookId: 7, title: "Pride and Prejudice", from: '"Reading"', to: '"Workbench"', files: [] }]);
  });

  describe("for a whole library", () => {
    /** Grimmory's full book list holds these books; after a move request it holds `after` in their place. */
    function serveList(books: Book[], after?: Book[]) {
      let current = books;
      h.fake.on("GET", "/api/v1/settings", settings(false));
      h.fake.on("GET", "/api/v1/libraries", [reading("{authors}/{title}"), workbench("{title}")]);
      h.fake.on("GET", "/api/v1/books", () => json(current));
      h.fake.on("POST", "/api/v1/files/move", () => {
        if (after) current = after;
        return empty();
      });
    }
    const bookReads = () => h.fake.apiRequests.filter((request) => /^\/api\/v1\/books\/(\d+|page)$/.test(request.path));

    it("moves the books whose files are not where the pattern puts them, from Grimmory's full book list", async () => {
      const others = [shelved(2, "Jane Austen/Emma.epub", "Emma"), shelved(3, "Persuasion.epub", "Persuasion", 2)];
      serveList(
        [shelved(1, "Pride and Prejudice.epub", "Pride and Prejudice"), ...others],
        [shelved(1, "Jane Austen/Pride and Prejudice.epub", "Pride and Prejudice"), ...others],
      );

      const preview = (await h.call("grimmory_move_files", { libraryId: 1 })).json<Preview>();
      const result = await h.confirmed("grimmory_move_files", { libraryId: 1 });

      expect(preview.preview).toBe('This would move 1 file of 1 book in library "Reading" to its naming pattern.');
      expect(preview.items).toEqual(['book 1 "Pride and Prejudice": `Pride and Prejudice.epub` → `Jane Austen/Pride and Prejudice.epub`']);
      expect(preview.note).toContain("Into these folders: `Jane Austen` (1 file).");
      expect(moveRequests().map((request) => request.body)).toEqual([{ moves: [{ bookId: 1, targetLibraryId: 1, targetLibraryPathId: 1 }] }]);
      expect(result.json<FileMoveReport>()).toMatchObject({ movedCount: 1, notMovedCount: 0, leftOut: [], leftOutCount: 0, remaining: 0 });
      expect(h.fake.apiRequests.find((request) => request.path === "/api/v1/books")?.query.get("stripForListView")).toBe("false");
      expect(bookReads()).toHaveLength(0);
    });

    it("leaves out the books whose new paths it cannot tell, and names them", async () => {
      const folder = shelved(4, "A Christmas Carol", "A Christmas Carol");
      folder.primaryFile = { ...folder.primaryFile, folderBased: true };
      serveList([shelved(1, "Pride and Prejudice.epub", "Pride and Prejudice"), folder]);

      const preview = (await h.call("grimmory_move_files", { libraryId: 1 })).json<Preview>();

      expect(preview.items).toHaveLength(1);
      expect(preview.note).toContain(
        'Left out, because where their files would go cannot be told: book 4 "A Christmas Carol" (The book is kept as a folder; ' +
          "this server cannot yet tell where Grimmory moves folders). They can still be moved by ID, after a preview.",
      );
    });

    it(`moves at most ${MAX_LIBRARY_MOVES} books a call, lists the first ${MOVE_LIST_LIMIT} moves, and says how many remain`, async () => {
      const books = Array.from({ length: MAX_LIBRARY_MOVES + 2 }, (_, index) => shelved(index + 1, `Book ${index + 1}.epub`, `Title ${index + 1}`));
      const after = books.map((book, index) => (index < MAX_LIBRARY_MOVES ? shelved(book.id!, `Jane Austen/Title ${book.id}.epub`, `Title ${book.id}`) : book));
      serveList(books, after);

      const preview = (await h.call("grimmory_move_files", { libraryId: 1 })).json<Preview>();
      const result = await confirmedInMarkdown({ libraryId: 1 });

      expect(preview.preview).toBe(`This would move ${MAX_LIBRARY_MOVES} files of ${MAX_LIBRARY_MOVES} books in library "Reading" to its naming pattern.`);
      expect(preview.items).toHaveLength(MOVE_LIST_LIMIT);
      expect(preview.note).toContain(`The list shows the first ${MOVE_LIST_LIMIT} of ${MAX_LIBRARY_MOVES} moves.`);
      expect(preview.note).toContain("The files of 2 more books need moving: once these are moved, make the same call again for them.");
      expect(moveRequests()).toHaveLength(MAX_LIBRARY_MOVES / 10);
      expect(result.text).toContain(`# Moved the files of ${MAX_LIBRARY_MOVES} books`);
      expect(result.text).toContain(`- and the files of ${MAX_LIBRARY_MOVES - MOVE_LIST_LIMIT} more books`);
      expect(result.text).toContain("The files of 2 books of the library still need moving: make the same call again for them.");
      expect(result.text.length).toBeLessThan(25_000);
    });

    it("checks the new paths against the other books of the full list, and refuses a move onto one's file", async () => {
      // Book 2 is kept as a folder, so it is left out and its file stays where it is.
      const emma = shelved(2, "Jane Austen/Emma.epub", "Emma");
      emma.primaryFile = { ...emma.primaryFile, folderBased: true };
      serveList([shelved(1, "Emma.epub", "Emma"), emma]);

      const result = await h.call("grimmory_move_files", { libraryId: 1 });

      expect(result.isError).toBe(true);
      expect(result.text).toContain("- book 1: `Emma.epub` → `Jane Austen/Emma.epub`, onto the file of book 2");
      expect(bookReads()).toHaveLength(0);
      expect(moveRequests()).toHaveLength(0);
    });

    it("says when every file of the library is where its pattern puts it", async () => {
      serveList([shelved(2, "Jane Austen/Emma.epub", "Emma")]);

      const result = await h.call("grimmory_move_files", { libraryId: 1 });

      expect(result.json<{ message: string }>().message).toBe('Nothing to move: every file of library "Reading" is already where its naming pattern puts it.');
    });

    it("refuses a library together with books or a target, and a library it cannot see", async () => {
      serveList([]);

      const results = [
        await h.call("grimmory_move_files", { libraryId: 1, bookIds: [1] }),
        await h.call("grimmory_move_files", {}),
        await h.call("grimmory_move_files", { libraryId: 1, targetLibraryId: 2 }),
        await h.call("grimmory_move_files", { libraryId: 9 }),
      ];

      expect(results.every((result) => result.isError)).toBe(true);
      expect(results[0]!.text).toContain("Give bookIds or libraryId: exactly one of them");
      expect(results[1]!.text).toContain("Give bookIds or libraryId: exactly one of them");
      expect(results[2]!.text).toContain("targetLibraryId and targetFolderId go with bookIds only");
      expect(results[3]!.text).toContain("Library 9 was not found, or this account cannot see it.");
    });
  });

  it("asks first for a book kept as a folder, whose new paths it cannot tell", async () => {
    const book = shelved(1, "A Christmas Carol", "A Christmas Carol");
    book.primaryFile = { ...book.primaryFile, folderBased: true };
    serve([book]);

    const preview = (await h.call("grimmory_move_files", { bookIds: [1] })).json<Preview>();

    expect(preview.items).toEqual([
      'book 1 "A Christmas Carol": where its files would go cannot be told: The book is kept as a folder; this server cannot yet tell where Grimmory moves folders.',
    ]);
    expect(preview.note).toContain("This server could not check where Grimmory will move the files");
  });
});
