// ============================================================================
// Metadata tools against a real Grimmory, as integration/run.mjs starts and seeds it
// ============================================================================

import { afterAll, describe, expect, it } from "vitest";
import { METADATA_PROVIDERS } from "../../src/enums.js";
import { accounts, bookId, changeSetting, readManifest, storedMetadata, type ManifestBook, type ProgressUpdate } from "./helpers.js";

const as = accounts();
afterAll(() => as.close());

function manifestBook(file: string): ManifestBook {
  const book = readManifest().books.find((entry) => entry.file === file);
  if (!book) throw new Error(`library.json has no book ${file}.`);
  return book;
}

describe("grimmory_get_file_metadata", () => {
  it("reads the metadata inside an EPUB", async () => {
    const file = "Reading/Narrative of the Life of Frederick Douglass.epub";

    const result = await as.call("reader", "grimmory_get_file_metadata", { bookId: bookId(file) });

    expect(result.isError, result.text).toBe(false);
    expect(storedMetadata(result.json())).toEqual(manifestBook(file).metadata);
  });

  it("reads the Info dictionary of a PDF", async () => {
    const file = "Reading/The Art of War.pdf";

    const result = await as.call("reader", "grimmory_get_file_metadata", { bookId: bookId(file) });

    expect(result.isError, result.text).toBe(false);
    expect(storedMetadata(result.json())).toEqual(manifestBook(file).metadata);
  });

  it("reads the chapters of an M4B audiobook", async () => {
    const file = "Reading/A Christmas Carol.m4b";

    const result = await as.call("reader", "grimmory_get_file_metadata", { bookId: bookId(file) });

    expect(result.isError, result.text).toBe(false);
    const { audiobookMetadata } = result.json<{ audiobookMetadata: { chapters: { title: string }[] } }>();
    expect(audiobookMetadata.chapters.map((chapter) => chapter.title)).toEqual(manifestBook(file).source.made!.chapters);
  });

  it("refuses a book outside the account's libraries", async () => {
    const result = await as.call("outsider", "grimmory_get_file_metadata", {
      bookId: bookId("Reading/The Art of War.pdf"),
    });

    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/not authorized to access this book/);
  });
});

describe("grimmory_get_comic_info", () => {
  it("reads ComicInfo.xml from CBZ, CBR and CB7 archives", async () => {
    const comics = readManifest().books.filter((book) => book.source.made?.kind === "comic");
    expect(comics.map((book) => book.format).sort()).toEqual(["cb7", "cbr", "cbz", "cbz"]);

    for (const book of comics) {
      const { comicInfo } = readManifest().comics[book.source.made!.comic!]!;

      const result = await as.call("admin", "grimmory_get_comic_info", { bookId: bookId(book.file) });

      expect(result.isError, result.text).toBe(false);
      expect(result.json(), book.file).toMatchObject({
        title: comicInfo.Title,
        seriesName: comicInfo.Series,
        seriesNumber: comicInfo.Number,
        publisher: comicInfo.Publisher,
        pageCount: comicInfo.PageCount,
        comicMetadata: { pencillers: [comicInfo.Penciller] },
      });
    }
  });

  it("says so for a book that is not a comic", async () => {
    const result = await as.call("reader", "grimmory_get_comic_info", {
      bookId: bookId("Reading/Pride and Prejudice.epub"),
    });

    expect(result.isError, result.text).toBe(false);
    const info = result.json<{ metadata: unknown; note: string }>();
    expect(info.metadata).toBeNull();
    expect(info.note).toMatch(/not a comic book archive/);
  });
});

describe("grimmory_get_lock_fields", () => {
  it("lists the fields that can be locked", async () => {
    const result = await as.call("reader", "grimmory_get_lock_fields");

    expect(result.isError, result.text).toBe(false);
    expect(result.json<{ content: string[] }>().content).toEqual(
      expect.arrayContaining(["titleLocked", "authorsLocked", "seriesNameLocked", "coverLocked"]),
    );
  });
});

// The seed switches off every metadata provider, so these find nothing, but they show the permissions and the
// messages for that case.
describe("grimmory_lookup_isbn and grimmory_batch_isbn_lookup", () => {
  const { isbn13 } = manifestBook("Reading/Narrative of the Life of Frederick Douglass.epub").metadata;

  it("say that no provider was asked while every provider is switched off", async () => {
    const one = await as.call("librarian", "grimmory_lookup_isbn", { isbn: isbn13 });
    expect(one.isError).toBe(true);
    expect(one.text).toMatch(new RegExp(`^Error: No provider was asked for ISBN ${isbn13}, .* that Grimmory asks for an ISBN \\(\\w.*\\) (are|is) turned off\\.`));

    const batch = await as.call("librarian", "grimmory_batch_isbn_lookup", { isbns: [isbn13, "9780141439518"] });
    expect(batch.isError, batch.text).toBe(false);
    const { content, note } = batch.json<{ content: unknown[]; note?: string }>();
    expect(content).toEqual([
      { isbn: isbn13, found: false },
      { isbn: "9780141439518", found: false },
    ]);
    expect(note).toMatch(/^No provider was asked, /);
  });

  it("batch_isbn_lookup reports each ISBN as progress", async () => {
    const updates: ProgressUpdate[] = [];
    const batch = await as.call(
      "librarian",
      "grimmory_batch_isbn_lookup",
      { isbns: [isbn13, "9780141439518"] },
      { onprogress: (update) => updates.push(update) },
    );

    expect(batch.isError, batch.text).toBe(false);
    expect(updates).toEqual([
      { progress: 1, total: 2, message: `Looked up ${isbn13}` },
      { progress: 2, total: 2, message: "Looked up 9780141439518" },
    ]);
  });

  it("are left out without the Manage Library permission, which Grimmory requires", async () => {
    await as.expectWithheld("reader", "grimmory_lookup_isbn", { isbn: isbn13 }, /isbn-lookup with 403/);

    // The batch reports each ISBN, and stops at the first refusal.
    expect(await as.listTools("reader")).not.toContain("grimmory_batch_isbn_lookup");
    const batch = await as.callAnyway("reader", "grimmory_batch_isbn_lookup", { isbns: [isbn13, "9780141439518"] });
    expect(batch.isError, batch.text).toBe(false);
    const { content, note } = batch.json<{
      content: { isbn: string; found: boolean; error?: string }[];
      note: string;
    }>();
    expect(content).toMatchObject([{ isbn: isbn13, found: false }]);
    expect(content[0]!.error).toMatch(/isbn-lookup with 403/);
    expect(note).toBe("Not looked up: 9780141439518.");
  });
});

describe("grimmory_prospective_metadata", () => {
  it("says that no provider is enabled", async () => {
    const result = await as.call("editor", "grimmory_prospective_metadata", {
      bookId: bookId("Reading/Pride and Prejudice.epub"),
    });

    expect(result.isError).toBe(true);
    expect(result.text).toBe("Error: No metadata provider is enabled in Grimmory.");
  });

  it("is left out without the Edit Single Metadata permission, which Grimmory requires", async () => {
    // With a provider on, the tool leaves the call to Grimmory, which refuses before it searches anything.
    const restore = await changeSetting<Record<string, { enabled: boolean }>>(
      "METADATA_PROVIDER_SETTINGS",
      "metadataProviderSettings",
      (settings) => ({ ...settings, openLibrary: { ...settings.openLibrary!, enabled: true } }),
    );
    try {
      await as.expectWithheld(
        "reader",
        "grimmory_prospective_metadata",
        { bookId: bookId("Reading/Pride and Prejudice.epub") },
        /prospective with 403/,
      );
    } finally {
      await restore();
    }
  });
});

describe("grimmory_list_metadata_providers", () => {
  it("names every provider Grimmory has, and whether each is on, to any account", async () => {
    const result = await as.call("reader", "grimmory_list_metadata_providers");

    expect(result.isError, result.text).toBe(false);
    const providers = result.json<{ content: { name: string; enabled: boolean }[] }>().content;
    expect(providers.map((provider) => provider.name).sort()).toEqual([...METADATA_PROVIDERS].sort());
    for (const provider of providers) expect(typeof provider.enabled, provider.name).toBe("boolean");
  });
});
