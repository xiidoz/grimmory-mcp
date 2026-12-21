// ============================================================================
// Cover tools: requests sent to a fake Grimmory (fetch is stubbed)
// ============================================================================

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { apiError, createHarness, empty, type Harness } from "./helpers/fake-grimmory.js";
import { createBook, createBrowsePage, createComic, createLibrary, createListBook } from "./helpers/factories.js";
import { confirmToken } from "./helpers/confirm-token.js";
import type { BookFileType } from "../src/enums.js";
import type { Book, BookFile, FormatWriteSettings } from "../src/types.js";

let h: Harness;

/** Grimmory's settings for writing into book files. */
function writeSettings(formats: { epub?: FormatWriteSettings; pdf?: FormatWriteSettings; audiobook?: FormatWriteSettings }) {
  h.fake.on("GET", "/api/v1/settings", { metadataPersistenceSettings: { saveToOriginalFile: { cbx: { enabled: false }, ...formats } } });
}

/** Pride and Prejudice with these book files in place of its EPUB file. */
function bookWithFiles(files: BookFile[], metadata: Record<string, unknown> = {}): Book {
  const book = createBook();
  return { ...book, primaryFile: files[0], alternativeFormats: files.slice(1), metadata: { ...book.metadata, ...metadata } };
}

const epub: BookFile = { id: 1, bookId: 1, book: true, bookType: "EPUB", fileName: "Pride and Prejudice.epub", fileSizeKb: 794 };
const pdf: BookFile = { id: 2, bookId: 1, book: true, bookType: "PDF", fileName: "Pride and Prejudice.pdf", fileSizeKb: 2048 };
const audio: BookFile = { id: 3, bookId: 1, book: true, bookType: "AUDIOBOOK", fileName: "Pride and Prejudice", folderBased: true };

beforeEach(async () => {
  h = await createHarness();
});

afterEach(async () => {
  await h.close();
});

describe("grimmory_set_cover", () => {
  it("sets the cover from a URL and says that Grimmory writes it into the EPUB file", async () => {
    h.fake.on("GET", "/api/v1/books/1", createBook());
    writeSettings({ epub: { enabled: true, maxFileSizeInMb: 50 } });
    h.fake.on("POST", "/api/v1/books/1/metadata/cover/from-url", () => empty());

    const result = await h.call("grimmory_set_cover", { bookId: 1, source: "url", url: "https://covers.example/pp.jpg" });

    expect(result.isError, result.text).toBe(false);
    expect(h.fake.apiRequests.map((r) => `${r.method} ${r.path}`)).toEqual([
      "GET /api/v1/books/1",
      "GET /api/v1/settings",
      "POST /api/v1/books/1/metadata/cover/from-url",
    ]);
    expect(h.fake.find("POST", "/api/v1/books/1/metadata/cover/from-url")!.body).toEqual({ url: "https://covers.example/pp.jpg" });
    expect(result.json<{ message: string }>().message).toBe(
      'Set the cover of "Pride and Prejudice" (book 1) from https://covers.example/pp.jpg. By its Metadata Persistence ' +
        'settings, Grimmory also writes it into "Pride and Prejudice.epub", replacing the cover inside the file.',
    );
    expect(result.json()).toMatchObject({ bookId: 1, cover: "book", source: "url" });
  });

  it.each([
    { formats: {}, says: '"Pride and Prejudice.epub" stays as it was: writing into EPUB files is off' },
    // Grimmory compares whole megabytes: 1024 KB is 1 MB, over a limit of 0.
    { formats: { epub: { enabled: true, maxFileSizeInMb: 0 } }, says: "it is larger than the 0 MB limit for EPUB files", sizeKb: 1024 },
  ])("says when Grimmory leaves the file as it was: $says", async ({ formats, says, sizeKb }) => {
    h.fake.on("GET", "/api/v1/books/1", bookWithFiles([{ ...epub, fileSizeKb: sizeKb ?? epub.fileSizeKb }]));
    writeSettings(formats);
    h.fake.on("POST", "/api/v1/books/1/generate-custom-cover", () => empty());

    const result = await h.call("grimmory_set_cover", { bookId: 1, source: "generated" });

    expect(result.isError, result.text).toBe(false);
    expect(result.text).toContain("with one Grimmory generated from its title and authors.");
    expect(result.json<{ message: string }>().message).toContain(says);
  });

  it("says that it does not know about the file when the settings cannot be read", async () => {
    h.fake.on("GET", "/api/v1/books/1", createBook());
    h.fake.on("GET", "/api/v1/settings", () => apiError(500, "boom"));
    h.fake.on("POST", "/api/v1/books/1/generate-custom-cover", () => empty());

    const result = await h.call("grimmory_set_cover", { bookId: 1, source: "generated" });

    expect(result.isError, result.text).toBe(false);
    expect(result.json<{ message: string }>().message).toContain('Whether Grimmory also writes it into "Pride and Prejudice.epub" is not known');
  });

  it("takes the cover from the book's file without reading the settings", async () => {
    h.fake.on("GET", "/api/v1/books/1", createBook());
    h.fake.on("POST", "/api/v1/books/1/regenerate-cover", () => empty());

    const result = await h.call("grimmory_set_cover", { bookId: 1, source: "file" });

    expect(result.isError, result.text).toBe(false);
    expect(h.fake.find("GET", "/api/v1/settings")).toBeUndefined();
    expect(h.fake.find("POST", "/api/v1/books/1/regenerate-cover")!.body).toBeUndefined();
    expect(result.json<{ message: string }>().message).toBe(
      'Set the cover of "Pride and Prejudice" (book 1) from the cover inside "Pride and Prejudice.epub". No file was changed.',
    );
  });

  it("writes no cover into comics", async () => {
    h.fake.on("GET", "/api/v1/books/9", createComic(9, "cbz"));
    writeSettings({ epub: { enabled: true, maxFileSizeInMb: 50 } });
    h.fake.on("POST", "/api/v1/books/9/generate-custom-cover", () => empty());

    const result = await h.call("grimmory_set_cover", { bookId: 9, source: "generated" });

    expect(result.json<{ message: string }>().message).toContain('Grimmory writes no cover into comic files, so "Little Nemo 9.cbz" stays as it was.');
  });

  it.each([
    { priority: ["PDF", "EPUB"], file: "Pride and Prejudice.pdf" },
    { priority: [], file: "Pride and Prejudice.epub" },
  ])("names the file of the library's format priority $priority", async ({ priority, file }) => {
    h.fake.on("GET", "/api/v1/books/1", bookWithFiles([epub, pdf]));
    h.fake.on("GET", "/api/v1/libraries/1", createLibrary({ formatPriority: priority as BookFileType[] }));
    writeSettings({ epub: { enabled: true, maxFileSizeInMb: 50 }, pdf: { enabled: true, maxFileSizeInMb: 50 } });
    h.fake.on("POST", "/api/v1/books/1/metadata/cover/from-url", () => empty());

    const result = await h.call("grimmory_set_cover", { bookId: 1, source: "url", url: "https://covers.example/pp.jpg" });

    expect(result.json<{ message: string }>().message).toContain(`also writes it into "${file}"`);
  });

  it("says which file is not known when the library cannot be read", async () => {
    h.fake.on("GET", "/api/v1/books/1", bookWithFiles([epub, pdf]));
    h.fake.on("GET", "/api/v1/libraries/1", () => apiError(500, "boom"));
    writeSettings({ epub: { enabled: true, maxFileSizeInMb: 50 } });
    h.fake.on("POST", "/api/v1/books/1/generate-custom-cover", () => empty());

    const result = await h.call("grimmory_set_cover", { bookId: 1, source: "generated" });

    expect(result.isError, result.text).toBe(false);
    expect(result.text).toContain("Which of its files Grimmory uses is not known: library 1 could not be read.");
  });

  it("sets the audiobook cover of a book with only audio files by default", async () => {
    h.fake.on("GET", "/api/v1/books/1", bookWithFiles([audio]));
    writeSettings({ audiobook: { enabled: true, maxFileSizeInMb: 1 } });
    h.fake.on("POST", "/api/v1/books/1/generate-custom-audiobook-cover", () => empty());

    const result = await h.call("grimmory_set_cover", { bookId: 1, source: "generated" });

    expect(result.isError, result.text).toBe(false);
    expect(result.json<{ message: string }>().message).toContain('Set the audiobook cover of "Pride and Prejudice" (book 1)');
    // An audiobook kept as a folder has no size limit.
    expect(result.json<{ message: string }>().message).toContain('also writes it into "Pride and Prejudice"');
  });

  it.each([
    { source: "url", route: "metadata/audiobook-cover/from-url" },
    { source: "file", route: "regenerate-audiobook-cover" },
  ])("sets the audiobook cover from $source when asked", async ({ source, route }) => {
    h.fake.on("GET", "/api/v1/books/1", bookWithFiles([epub, audio]));
    writeSettings({});
    h.fake.on("POST", `/api/v1/books/1/${route}`, () => empty());

    const args = source === "url" ? { source, url: "https://covers.example/pp.jpg" } : { source };
    const result = await h.call("grimmory_set_cover", { bookId: 1, audiobook: true, ...args });

    expect(result.isError, result.text).toBe(false);
    expect(h.fake.find("POST", `/api/v1/books/1/${route}`)).toBeDefined();
    expect(h.fake.find("GET", "/api/v1/libraries/1")).toBeUndefined();
  });

  it.each([
    { files: [epub], args: { audiobook: true }, says: "has no audio file, so it has no audiobook cover" },
    { files: [audio], args: { audiobook: false }, says: "has only audio files: its cover is the audiobook cover" },
    { files: [], args: {}, says: "has no book file to take a cover from", source: "file" },
    { files: [epub], args: {}, says: "The cover of \"Pride and Prejudice\" (book 1) is locked", metadata: { coverLocked: true } },
    { files: [audio], args: {}, says: "The audiobook cover of", metadata: { audiobookCoverLocked: true } },
  ])("refuses before any change: $says", async ({ files, args, says, source, metadata }) => {
    h.fake.on("GET", "/api/v1/books/1", bookWithFiles(files, metadata));

    const result = await h.call("grimmory_set_cover", { bookId: 1, source: source ?? "generated", ...args });

    expect(result.isError).toBe(true);
    expect(result.text).toContain(says);
    expect(result.text).toContain("Nothing was changed.");
    expect(h.fake.apiRequests.filter((r) => r.method === "POST")).toEqual([]);
  });

  it("relays Grimmory's refusal", async () => {
    h.fake.on("GET", "/api/v1/books/1", createBook());
    h.fake.on("POST", "/api/v1/books/1/regenerate-cover", () =>
      apiError(500, "Failed to regenerate cover: no embedded cover image found in the file"),
    );

    const result = await h.call("grimmory_set_cover", { bookId: 1, source: "file" });

    expect(result.isError).toBe(true);
    expect(result.text).toContain("no embedded cover image found in the file");
  });

  it.each([
    { args: { source: "url" }, says: 'Give url with source "url", and only then' },
    { args: { source: "file", url: "https://covers.example/pp.jpg" }, says: 'Give url with source "url", and only then' },
    { args: { source: "url", url: "ftp://covers.example/pp.jpg" }, says: "url must start with http:// or https://" },
  ])("checks its arguments: $says", async ({ args, says }) => {
    const result = await h.call("grimmory_set_cover", { bookId: 1, ...args });

    expect(result.isError).toBe(true);
    expect(result.text).toContain(says);
    expect(h.fake.apiRequests).toEqual([]);
  });
});

describe("grimmory_regenerate_covers", () => {
  const book = (id: number) => createListBook({ id, metadata: { title: `Book ${id}` } });

  it("reads the books first and sends the ones found", async () => {
    h.fake.on("GET", "/api/v1/books/batch", [book(1), book(2)]);
    h.fake.on("POST", "/api/v1/books/bulk-regenerate-covers", () => empty());

    const result = await h.call("grimmory_regenerate_covers", { bookIds: [1, 2, 99], source: "file" });

    expect(result.isError, result.text).toBe(false);
    expect(h.fake.find("POST", "/api/v1/books/bulk-regenerate-covers")!.body).toEqual({ bookIds: [1, 2] });
    expect(h.fake.find("GET", "/api/v1/settings")).toBeUndefined();
    expect(result.json<{ message: string }>().message).toBe(
      "Grimmory started to regenerate the covers of 2 books from their files. It works through them in the " +
        "background and skips locked covers. Grimmory changes no file. Not found, or not visible to this account: IDs 99.",
    );
    expect(result.json()).toMatchObject({ bookIds: [1, 2], missing: [99] });
  });

  it("answers more than 10 books with a preview, and sends them with the token", async () => {
    const ids = Array.from({ length: 11 }, (_, index) => index + 1);
    h.fake.on("GET", "/api/v1/books/batch", ids.map(book));
    writeSettings({ epub: { enabled: true, maxFileSizeInMb: 50 }, audiobook: { enabled: true, maxFileSizeInMb: 500 } });
    h.fake.on("POST", "/api/v1/books/bulk-generate-custom-covers", () => empty());

    const preview = await h.call("grimmory_regenerate_covers", { bookIds: ids, source: "generated" });

    expect(preview.isError, preview.text).toBe(false);
    expect(h.fake.find("POST", "/api/v1/books/bulk-generate-custom-covers")).toBeUndefined();
    expect(preview.json()).toMatchObject({
      changed: false,
      preview: "This would replace the covers of 11 books with generated ones. Grimmory skips locked covers.",
      note:
        "By its Metadata Persistence settings, Grimmory also writes them into EPUB files up to 50 MB and audio files " +
        "up to 500 MB, replacing the covers inside them; never into comics.",
    });
    expect(preview.json<{ items: string[] }>().items).toEqual(ids.map((id) => `"Book ${id}" (${id})`));

    const done = await h.call("grimmory_regenerate_covers", { bookIds: ids, source: "generated", confirm: confirmToken(preview) });

    expect(done.isError, done.text).toBe(false);
    expect(h.fake.find("POST", "/api/v1/books/bulk-generate-custom-covers")!.body).toEqual({ bookIds: ids });
    expect(done.text).toContain("Grimmory started to replace the covers of 11 books with generated ones.");
  });

  it("previews a library's books by count, and sends them with the token", async () => {
    h.fake.on("GET", "/api/v1/libraries/1", createLibrary());
    h.fake.on("GET", "/api/v1/books/page", createBrowsePage([book(4), book(5)]));
    writeSettings({});
    h.fake.on("POST", "/api/v1/books/bulk-generate-custom-covers", () => empty());

    const preview = await h.call("grimmory_regenerate_covers", { libraryId: 1, source: "generated" });

    expect(preview.json()).toMatchObject({
      changed: false,
      preview: 'This would replace the covers of 2 books in "Reading" with generated ones. Grimmory skips locked covers.',
      note: "By its Metadata Persistence settings, Grimmory writes them into no book file.",
    });
    expect(preview.json()).not.toHaveProperty("items");
    expect(h.fake.find("GET", "/api/v1/books/page")!.query.getAll("facet")).toEqual(["library:1", "library:1"]);

    const done = await h.call("grimmory_regenerate_covers", { libraryId: 1, source: "generated", confirm: confirmToken(preview) });

    expect(done.isError, done.text).toBe(false);
    expect(h.fake.find("POST", "/api/v1/books/bulk-generate-custom-covers")!.body).toEqual({ bookIds: [4, 5] });
  });

  it("lists at most 50 books in a preview", async () => {
    const ids = Array.from({ length: 60 }, (_, index) => index + 1);
    h.fake.on("GET", "/api/v1/books/batch", ids.map(book));

    const preview = await h.call("grimmory_regenerate_covers", { bookIds: ids, source: "file" });

    const items = preview.json<{ items: string[] }>().items;
    expect(items).toHaveLength(51);
    expect(items.at(-1)).toBe("and 10 more");
  });

  it.each([
    { args: { bookIds: [98, 99] }, answer: [], says: "Not found, or not visible to this account: IDs 98, 99. Nothing was started." },
    { args: { libraryId: 1 }, answer: createBrowsePage([]), says: "Library 1 has no books; nothing was started." },
  ])("starts nothing without books: $says", async ({ args, answer, says }) => {
    h.fake.on("GET", "/api/v1/books/batch", answer);
    h.fake.on("GET", "/api/v1/libraries/1", createLibrary());
    h.fake.on("GET", "/api/v1/books/page", answer);

    const result = await h.call("grimmory_regenerate_covers", { ...args, source: "file" });

    expect(result.isError).toBe(true);
    expect(result.text).toContain(says);
    expect(h.fake.apiRequests.filter((r) => r.method === "POST")).toEqual([]);
  });

  it("refuses a library the account cannot see", async () => {
    h.fake.on("GET", "/api/v1/libraries/7", () => apiError(403, "Forbidden"));

    const result = await h.call("grimmory_regenerate_covers", { libraryId: 7, source: "file" });

    expect(result.isError).toBe(true);
    expect(result.text).toContain("Library 7 is not assigned to this account");
  });

  it("takes bookIds or libraryId, not both", async () => {
    const result = await h.call("grimmory_regenerate_covers", { bookIds: [1], libraryId: 1, source: "file" });

    expect(result.isError).toBe(true);
    expect(result.text).toContain("Give bookIds or libraryId: exactly one of them");
  });
});
