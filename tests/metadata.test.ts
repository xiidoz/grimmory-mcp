// ============================================================================
// Metadata tools: requests sent to a fake Grimmory (fetch is stubbed)
// ============================================================================

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  apiError,
  createHarness,
  empty,
  eventStream,
  json,
  type Harness,
  type ListJson,
} from "./helpers/fake-grimmory.js";
import { confirmToken } from "./helpers/confirm-token.js";
import { createBook, createBrowsePage, createComic as comic, createLibrary, createMetadataProviders } from "./helpers/factories.js";
import { recordedAnswer } from "./helpers/recorded.js";
import { CLEAR_FLAGS, LOCK_FIELDS } from "../src/enums.js";
import { BULK_EDIT_FIELDS, EditableMetadataSchema } from "../src/schemas/index.js";
import { convertsToCbz } from "../src/tools/common.js";
import { lockedFields } from "../src/tools/metadata.js";
import type { Book, BookMetadata } from "../src/types.js";

let h: Harness;

/** Grimmory's settings with auto-move and "Write Metadata to CBX" on or off. */
function settings(autoMove: boolean, writeCbx = false) {
  return {
    metadataPersistenceSettings: { moveFilesToLibraryPattern: autoMove, saveToOriginalFile: { cbx: { enabled: writeCbx } } },
  };
}

/** A book whose file lies in this folder under this name. */
function movedBook(id: number, folder: string, fileName: string): Book {
  const book = createBook({ id });
  return { ...book, primaryFile: { ...book.primaryFile, bookId: id, fileSubPath: folder, fileName } };
}

/** A route that answers with the first response, then with the second for every later request. */
function readsInTurn(first: Book, then: Book | Response) {
  let calls = 0;
  return () => {
    calls += 1;
    if (calls === 1) return json(first);
    return then instanceof Response ? then.clone() : json(then);
  };
}

function lockedBook(id: number, locks: Record<string, boolean>): Book {
  const book = createBook({ id });
  return { ...book, metadata: { ...book.metadata, ...locks } };
}

beforeEach(async () => {
  h = await createHarness();
  h.fake.on("GET", "/api/v1/settings", settings(false));
});

afterEach(async () => {
  await h.close();
});

describe("grimmory_list_metadata_providers", () => {
  it("lists the providers and whether each is on", async () => {
    const providers = createMetadataProviders();
    h.fake.on("GET", "/api/v1/metadata/providers", providers);

    const body = (await h.call("grimmory_list_metadata_providers", {})).json<{ content: { name: string; enabled: boolean }[] }>();
    const markdown = await h.call("grimmory_list_metadata_providers", { response_format: "markdown" });

    const on = providers.filter((provider) => provider.enabled).map((provider) => provider.name!).sort();
    const off = providers.filter((provider) => !provider.enabled).map((provider) => provider.name!).sort();
    expect(on.length).toBeGreaterThan(0);
    expect(body.content).toEqual([...on.map((name) => ({ name, enabled: true })), ...off.map((name) => ({ name, enabled: false }))]);
    expect(markdown.text).toContain(`# Metadata providers\n\n- ${on[0]}: on\n`);
  });
});

describe("ISBN lookups", () => {
  it("grimmory_lookup_isbn posts the cleaned ISBN", async () => {
    h.fake.on("POST", "/api/v1/books/metadata/isbn-lookup", { title: "Pride and Prejudice", authors: ["Jane Austen"], isbn13: "9780141439518" });

    const result = await h.call("grimmory_lookup_isbn", { isbn: "978-0-14-143951-8" });

    expect(h.fake.single().body).toEqual({ isbn: "9780141439518" });
    expect(result.json<BookMetadata>().title).toBe("Pride and Prejudice");
  });

  it("grimmory_lookup_isbn reports Grimmory's empty 404 as no match", async () => {
    h.fake.on("POST", "/api/v1/books/metadata/isbn-lookup", () => empty(404));

    const result = await h.call("grimmory_lookup_isbn", { isbn: "9780141439518" });

    expect(result.isError).toBe(true);
    expect(result.text).toContain("No provider found metadata for ISBN 9780141439518");
  });

  it("grimmory_batch_isbn_lookup asks once per ISBN", async () => {
    h.fake.on("POST", "/api/v1/books/metadata/isbn-lookup", (request) =>
      (request.body as { isbn: string }).isbn === "9780141439518"
        ? new Response(JSON.stringify({ title: "Pride and Prejudice" }), { headers: { "content-type": "application/json" } })
        : empty(404),
    );

    const result = await h.call("grimmory_batch_isbn_lookup", { isbns: ["9780141439518", "0141439513"] });

    const lookups = h.fake.apiRequests.filter((r) => r.path.endsWith("/isbn-lookup"));
    expect(lookups.map((r) => r.body)).toEqual([{ isbn: "9780141439518" }, { isbn: "0141439513" }]);
    expect(result.json<ListJson<{ found: boolean }>>().content.map((r) => r.found)).toEqual([true, false]);
  });

  describe("when nothing is found", () => {
    /** Grimmory finds nothing; it would ask the providers named for the title, and those in `on` are on. */
    function nothingFound(title: Record<string, string | null> | undefined, on: string[]) {
      h.fake.on("POST", "/api/v1/books/metadata/isbn-lookup", () => empty(404));
      h.fake.on("GET", "/api/v1/settings", { defaultMetadataRefreshOptions: { fieldOptions: { title, publisher: { p1: "Amazon" } } } });
      h.fake.on("GET", "/api/v1/metadata/providers", createMetadataProviders().map(({ name }) => ({ name, enabled: on.includes(name!) })));
    }
    const lookup = () => h.call("grimmory_lookup_isbn", { isbn: "9780141439518" });
    const NOT_FOUND = "Error: No provider found metadata for ISBN 9780141439518.";

    it("says that no provider was asked while those Grimmory asks are off, though another is on", async () => {
      nothingFound({ p1: "GoodReads", p2: "Google", p3: null, p4: "Google" }, ["Amazon"]);

      const result = await lookup();

      expect(result.isError).toBe(true);
      expect(result.text).toBe(
        "Error: No provider was asked for ISBN 9780141439518, so this says nothing about the book: the providers that " +
          "Grimmory asks for an ISBN (GoodReads and Google) are turned off. An admin can turn one on in Grimmory's metadata " +
          "provider settings, or name another for the title in the default fetch settings.",
      );
    });

    it("knows that Grimmory asks Google when its settings name no provider for the title", async () => {
      nothingFound(undefined, []);

      expect((await lookup()).text).toContain("the only provider that Grimmory asks for an ISBN (Google) is turned off.");
    });

    it("says that no provider found it when one of them was asked", async () => {
      nothingFound({ p1: "GoodReads", p2: "Google" }, ["Google"]);

      expect((await lookup()).text).toBe(NOT_FOUND);
    });

    it.each(["/api/v1/settings", "/api/v1/metadata/providers"])("says no more than that when %s cannot be read", async (path) => {
      nothingFound({ p1: "GoodReads" }, []);
      h.fake.on("GET", path, () => apiError(500, "boom"));

      expect((await lookup()).text).toBe(NOT_FOUND);
    });

    it("notes it once for a batch", async () => {
      nothingFound({ p1: "GoodReads" }, []);

      const result = await h.call("grimmory_batch_isbn_lookup", { isbns: ["9780141439518", "0141439513"] });

      expect(result.isError).toBe(false);
      expect(result.json<{ note: string }>().note).toMatch(/^No provider was asked, so this says nothing about the books: /);
      expect(h.fake.apiRequests.filter((r) => r.path === "/api/v1/metadata/providers")).toHaveLength(1);
    });
  });

  it("reads neither the settings nor the providers when the book is found", async () => {
    h.fake.on("POST", "/api/v1/books/metadata/isbn-lookup", { title: "Pride and Prejudice" });

    const batch = await h.call("grimmory_batch_isbn_lookup", { isbns: ["9780141439518"] });
    await h.call("grimmory_lookup_isbn", { isbn: "9780141439518" });

    expect(batch.json<{ note?: string }>().note).toBeUndefined();
    expect(h.fake.apiRequests.map((r) => r.method)).toEqual(["POST", "POST"]);
  });
});

describe("grimmory_update_book_metadata", () => {
  it("reads the book and the auto-move setting, then sends a partial update", async () => {
    h.fake.on("GET", "/api/v1/books/1", createBook());
    h.fake.on("PUT", "/api/v1/books/1/metadata", { title: "Pride & Prejudice" });

    const result = await h.call("grimmory_update_book_metadata", {
      bookId: 1,
      metadata: { title: "Pride & Prejudice", tags: ["classic"] },
      clear: ["subtitle"],
    });

    expect(result.isError).toBe(false);
    expect(h.fake.apiRequests.map((r) => `${r.method} ${r.path}`)).toEqual([
      "GET /api/v1/books/1",
      "GET /api/v1/settings",
      "PUT /api/v1/books/1/metadata",
    ]);
    const put = h.fake.find("PUT", "/api/v1/books/1/metadata")!;
    expect(Object.fromEntries(put.query)).toEqual({ replaceMode: "REPLACE_WHEN_PROVIDED", mergeCategories: "false" });
    expect(put.body).toEqual({ metadata: { title: "Pride & Prejudice", tags: ["classic"] }, clearFlags: { subtitle: true } });
  });

  it("always sends clearFlags as an object", async () => {
    h.fake.on("GET", "/api/v1/books/1", createBook());
    h.fake.on("PUT", "/api/v1/books/1/metadata", {});

    await h.call("grimmory_update_book_metadata", { bookId: 1, metadata: { language: "en" }, mergeCategories: true });

    const put = h.fake.find("PUT", "/api/v1/books/1/metadata")!;
    expect(put.body).toEqual({ metadata: { language: "en" }, clearFlags: {} });
    expect(put.query.get("mergeCategories")).toBe("true");
  });

  it("refuses locked fields, which Grimmory would overwrite", async () => {
    h.fake.on("GET", "/api/v1/books/1", lockedBook(1, { titleLocked: true, subtitleLocked: true }));

    const result = await h.call("grimmory_update_book_metadata", { bookId: 1, metadata: { title: "X" }, clear: ["subtitle"] });

    expect(result.isError).toBe(true);
    expect(result.text).toContain("locked: title, subtitle");
    expect(h.fake.find("PUT", "/api/v1/books/1/metadata")).toBeUndefined();
  });

  it("goes ahead while Grimmory moves files, and lists the moves", async () => {
    h.fake.on("GET", "/api/v1/settings", settings(true));
    h.fake.on("GET", "/api/v1/libraries", [createLibrary()]);
    const moved = movedBook(1, "Austen, Jane/Pride and Prejudice", "Pride and Prejudice (1813).epub");
    h.fake.on("GET", "/api/v1/books/1", readsInTurn(createBook(), moved));
    h.fake.on("PUT", "/api/v1/books/1/metadata", { title: "Pride and Prejudice" });

    const result = await h.call("grimmory_update_book_metadata", { bookId: 1, metadata: { publishedDate: "1813-01-28" } });

    expect(result.isError).toBe(false);
    expect(h.fake.apiRequests.map((r) => `${r.method} ${r.path}`)).toEqual([
      "GET /api/v1/books/1",
      "GET /api/v1/settings",
      "GET /api/v1/libraries",
      "PUT /api/v1/books/1/metadata",
      "GET /api/v1/books/1",
    ]);
    expect(result.json()).toEqual({
      metadata: { title: "Pride and Prejudice" },
      movedFiles: [{ bookId: 1, from: "Pride and Prejudice.epub", to: "Austen, Jane/Pride and Prejudice/Pride and Prejudice (1813).epub" }],
      notes: ['Grimmory moved the files in movedFiles to the library\'s naming pattern ("Auto-Move Files on Metadata Update" is on).'],
    });
  });

  it("lists the moves after the metadata in Markdown, with the same structured content", async () => {
    h.fake.on("GET", "/api/v1/settings", settings(true));
    h.fake.on("GET", "/api/v1/libraries", [createLibrary()]);
    const moved = movedBook(1, "Austen, Jane/Pride and Prejudice", "Pride and Prejudice (1813).epub");
    h.fake.on("GET", "/api/v1/books/1", readsInTurn(createBook(), moved));
    h.fake.on("PUT", "/api/v1/books/1/metadata", { title: "Pride and Prejudice" });

    const result = await h.call("grimmory_update_book_metadata", {
      bookId: 1,
      metadata: { publishedDate: "1813-01-28" },
      response_format: "markdown",
    });

    expect(result.text).toMatch(/^# Metadata of book 1\n/);
    expect(result.text).toContain(
      'Grimmory moved this file to the library\'s naming pattern ("Auto-Move Files on Metadata Update" is on):\n' +
        "- book 1: `Pride and Prejudice.epub` → `Austen, Jane/Pride and Prejudice/Pride and Prejudice (1813).epub`",
    );
    expect(result.structured()).toMatchObject({ metadata: { title: "Pride and Prejudice" }, movedFiles: [{ bookId: 1 }] });
  });

  it("says so when auto-move is on but no file moved", async () => {
    h.fake.on("GET", "/api/v1/settings", settings(true));
    h.fake.on("GET", "/api/v1/libraries", [createLibrary()]);
    h.fake.on("GET", "/api/v1/books/1", createBook());
    h.fake.on("PUT", "/api/v1/books/1/metadata", { title: "Pride and Prejudice" });

    const result = await h.call("grimmory_update_book_metadata", { bookId: 1, metadata: { language: "en" } });

    expect(result.text).toContain("Grimmory moved no file");
  });

  it("says when the book cannot be read again after a change that may have moved its files", async () => {
    h.fake.on("GET", "/api/v1/settings", settings(true));
    h.fake.on("GET", "/api/v1/libraries", [createLibrary()]);
    h.fake.on("GET", "/api/v1/books/1", readsInTurn(createBook(), apiError(500, "An unexpected error occurred.")));
    h.fake.on("PUT", "/api/v1/books/1/metadata", { title: "Pride and Prejudice" });

    const result = await h.call("grimmory_update_book_metadata", { bookId: 1, metadata: { language: "en" } });

    expect(result.isError).toBe(false);
    expect(result.text).toContain("Grimmory may have moved the files of book 1");
  });

  it("refuses when the setting cannot be read", async () => {
    h.fake.on("GET", "/api/v1/settings", apiError(500, "An unexpected error occurred."));
    h.fake.on("GET", "/api/v1/books/1", createBook());

    const result = await h.call("grimmory_update_book_metadata", { bookId: 1, metadata: { title: "X" } });

    expect(result.isError).toBe(true);
    expect(h.fake.find("PUT", "/api/v1/books/1/metadata")).toBeUndefined();
  });

  it("needs at least one field and sends nothing otherwise", async () => {
    const result = await h.call("grimmory_update_book_metadata", { bookId: 1 });

    expect(result.isError).toBe(true);
    expect(h.fake.apiRequests).toHaveLength(0);
  });

  it("refuses lock keys and cover URLs in metadata", async () => {
    for (const metadata of [{ titleLocked: false }, { thumbnailUrl: "https://images.example/c.jpg" }]) {
      const result = await h.call("grimmory_update_book_metadata", { bookId: 1, metadata });
      expect(result.isError).toBe(true);
    }
    expect(h.fake.apiRequests).toHaveLength(0);
  });
});

describe("grimmory_update_book_metadata applying a provider's result", () => {
  const COVER = "https://covers.example/pride.jpg";
  /** Grimmory's settings with EPUB and audio writing on, up to 50 MB. */
  const writing = {
    metadataPersistenceSettings: {
      moveFilesToLibraryPattern: false,
      saveToOriginalFile: { epub: { enabled: true, maxFileSizeInMb: 50 }, audiobook: { enabled: true, maxFileSizeInMb: 50 } },
    },
  };
  /** What Grimmory answers after it took a new cover: the cover's date is the time of the change. */
  const withNewCover = (field = "coverUpdatedOn") => ({ ...createBook().metadata, [field]: "2026-12-20T10:00:00.123456Z" });
  const audiobook = (): Book => {
    const book = createBook();
    return { ...book, primaryFile: { ...book.primaryFile, bookType: "AUDIOBOOK", fileName: "Pride and Prejudice.m4b", extension: "m4b" } };
  };

  it("sends the provider IDs and ratings, with the cover URL as thumbnailUrl, and names the file it writes", async () => {
    h.fake.on("GET", "/api/v1/settings", writing);
    h.fake.on("GET", "/api/v1/books/1", createBook());
    h.fake.on("PUT", "/api/v1/books/1/metadata", withNewCover());
    const metadata = { goodreadsId: "1885", goodreadsRating: 4.29, goodreadsReviewCount: 4400000, hardcoverBookId: "pride" };

    const result = await h.call("grimmory_update_book_metadata", { bookId: 1, metadata, coverUrl: COVER });

    expect(result.isError, result.text).toBe(false);
    const put = h.fake.find("PUT", "/api/v1/books/1/metadata")!;
    expect(put.body).toEqual({ metadata: { ...metadata, thumbnailUrl: COVER }, clearFlags: {} });
    expect(put.query.get("replaceMode")).toBe("REPLACE_WHEN_PROVIDED");
    expect(result.json<{ notes: string[] }>().notes).toContain(
      'Set the cover from coverUrl. By its Metadata Persistence settings, Grimmory also writes it into "Pride and ' +
        'Prejudice.epub", replacing the cover inside the file.',
    );
  });

  it("sets the cover alone, and says when Grimmory leaves the file as it was", async () => {
    h.fake.on("GET", "/api/v1/books/1", createBook());
    h.fake.on("PUT", "/api/v1/books/1/metadata", withNewCover());

    const result = await h.call("grimmory_update_book_metadata", { bookId: 1, coverUrl: COVER });

    expect(result.isError, result.text).toBe(false);
    expect(h.fake.find("PUT", "/api/v1/books/1/metadata")!.body).toEqual({ metadata: { thumbnailUrl: COVER }, clearFlags: {} });
    expect(result.json<{ notes: string[] }>().notes).toContain(
      "Set the cover from coverUrl. \"Pride and Prejudice.epub\" stays as it was: writing into EPUB files is off in " +
        "Grimmory's Metadata Persistence settings.",
    );
  });

  it("gives a book whose main file is an audiobook its audiobook cover", async () => {
    h.fake.on("GET", "/api/v1/settings", writing);
    h.fake.on("GET", "/api/v1/books/1", audiobook());
    h.fake.on("PUT", "/api/v1/books/1/metadata", withNewCover("audiobookCoverUpdatedOn"));

    const result = await h.call("grimmory_update_book_metadata", { bookId: 1, coverUrl: COVER });

    expect(result.isError, result.text).toBe(false);
    expect(result.json<{ notes: string[] }>().notes.join("\n")).toContain(
      'Set the audiobook cover from coverUrl. By its Metadata Persistence settings, Grimmory also writes it into "Pride and Prejudice.m4b"',
    );
  });

  it("is an error when Grimmory could not download the cover and nothing else was asked", async () => {
    h.fake.on("GET", "/api/v1/books/1", createBook());
    // Grimmory goes on without the cover: its date stays as it was.
    h.fake.on("PUT", "/api/v1/books/1/metadata", createBook().metadata!);

    const result = await h.call("grimmory_update_book_metadata", { bookId: 1, coverUrl: COVER });

    expect(result.isError).toBe(true);
    expect(result.text).toBe("Error: Grimmory could not download an image from coverUrl, so the cover of book 1 stayed as it was.");
  });

  it("saves the fields and says that the cover stayed as it was when only the download failed", async () => {
    h.fake.on("GET", "/api/v1/books/1", createBook());
    h.fake.on("PUT", "/api/v1/books/1/metadata", createBook().metadata!);

    const result = await h.call("grimmory_update_book_metadata", { bookId: 1, metadata: { googleId: "abc" }, coverUrl: COVER });

    expect(result.isError).toBe(false);
    expect(result.text).toContain("Grimmory could not download an image from coverUrl, so the cover of book 1 stayed as it was.");
  });

  it.each([
    ["coverLocked", createBook(), "The cover of book 1 is locked (coverLocked)"],
    ["audiobookCoverLocked", audiobook(), "The audiobook cover of book 1 is locked (audiobookCoverLocked)"],
  ])("refuses a cover URL while %s, which Grimmory would replace anyway", async (lock, book, says) => {
    h.fake.on("GET", "/api/v1/books/1", { ...book, metadata: { ...book.metadata, [lock]: true } });

    const result = await h.call("grimmory_update_book_metadata", { bookId: 1, metadata: { googleId: "abc" }, coverUrl: COVER });

    expect(result.isError).toBe(true);
    expect(result.text).toContain(`${says}, and Grimmory would replace it anyway. Nothing was changed.`);
    expect(h.fake.find("PUT", "/api/v1/books/1/metadata")).toBeUndefined();
  });

  it("with onlyEmpty, sends only the empty fields as Grimmory's REPLACE_MISSING, and names the others", async () => {
    // The book has a publisher and genres, but no subtitle, tags or Goodreads ID; its publisher is locked.
    const book = createBook();
    h.fake.on("GET", "/api/v1/books/1", { ...book, metadata: { ...book.metadata, publisherLocked: true } });
    h.fake.on("PUT", "/api/v1/books/1/metadata", createBook().metadata!);

    const result = await h.call("grimmory_update_book_metadata", {
      bookId: 1,
      metadata: { subtitle: "A Novel", publisher: "Other", tags: ["classic"], categories: ["Fiction"], goodreadsId: "1885" },
      onlyEmpty: true,
    });

    expect(result.isError, result.text).toBe(false);
    expect(h.fake.find("GET", "/api/v1/books/1")!.query.get("withDescription")).toBe("true");
    const put = h.fake.find("PUT", "/api/v1/books/1/metadata")!;
    expect(put.query.get("replaceMode")).toBe("REPLACE_MISSING");
    expect(put.body).toEqual({ metadata: { subtitle: "A Novel", tags: ["classic"], goodreadsId: "1885" }, clearFlags: {} });
    expect(result.text).toContain("Left as they were, since they have values: publisher, categories.");
  });

  it("with onlyEmpty, changes nothing when every field given has a value", async () => {
    h.fake.on("GET", "/api/v1/books/1", createBook());

    const result = await h.call("grimmory_update_book_metadata", { bookId: 1, metadata: { publisher: "Other" }, onlyEmpty: true });

    expect(result.isError).toBe(true);
    expect(result.text).toContain("Each field given already has a value in book 1: publisher.");
    expect(h.fake.find("PUT", "/api/v1/books/1/metadata")).toBeUndefined();
  });

  it.each([
    [{ metadata: { subtitle: "A" }, onlyEmpty: true, clear: ["tags"] }, "give one or the other"],
    [{ metadata: { subtitle: "A" }, onlyEmpty: true, mergeCategories: true }, "mergeCategories does nothing with onlyEmpty"],
    [{ coverUrl: "ftp://covers.example/c.jpg" }, "coverUrl must"],
    [{ metadata: { goodreadsRating: 11 } }, "goodreadsRating must be at most 10"],
    [{ metadata: { googleId: "x".repeat(101) } }, "googleId must be at most 100 characters"],
  ])("refuses %j before any request", async (args, says) => {
    const result = await h.call("grimmory_update_book_metadata", { bookId: 1, ...args });

    expect(result.isError).toBe(true);
    expect(result.text).toContain(says);
    expect(h.fake.apiRequests).toHaveLength(0);
  });
});

describe("grimmory_prospective_metadata in Markdown", () => {
  it("lists a result's provider IDs and ratings by the field names the update takes", async () => {
    h.fake.on("POST", "/api/v1/books/1/metadata/prospective", eventStream([
      { provider: "GOODREADS", title: "Pride and Prejudice", goodreadsId: "1885", goodreadsRating: 4.29, goodreadsReviewCount: 4400000, thumbnailUrl: "https://covers.example/p.jpg" },
    ]));

    const result = await h.call("grimmory_prospective_metadata", { bookId: 1, providers: ["GoodReads"], title: "Pride", response_format: "markdown" });

    expect(result.isError, result.text).toBe(false);
    expect(result.text).toContain("- **Provider IDs:** goodreadsId 1885");
    expect(result.text).toContain("- **Ratings:** goodreadsRating 4.29, goodreadsReviewCount 4400000");
    expect(result.text).toContain("- **Cover:** https://covers.example/p.jpg");
  });
});

describe("grimmory_bulk_edit_metadata", () => {
  it("lists the moves while auto-move is on, and books that now share one file", async () => {
    h.fake.on("GET", "/api/v1/settings", settings(true));
    h.fake.on("GET", "/api/v1/libraries", [createLibrary()]);
    // The default pattern moves book 2 out of its folder: the check lists the library, which holds no other book.
    h.fake.on("GET", "/api/v1/books/page", createBrowsePage([]));
    const target = ["Jane Austen/Emma", "Emma - Jane Austen.epub"] as const;
    h.fake.on("GET", "/api/v1/books/1", readsInTurn(createBook({ id: 1 }), movedBook(1, ...target)));
    h.fake.on("GET", "/api/v1/books/2", readsInTurn(movedBook(2, "Jane Austen", "Emma.epub"), movedBook(2, ...target)));
    h.fake.on("PUT", "/api/v1/books/bulk-edit-metadata", () => empty(204));

    const result = await h.call("grimmory_bulk_edit_metadata", { bookIds: [1, 2], publisher: "John Murray" });

    expect(result.isError).toBe(false);
    const answer = result.json<{ bookIds: number[]; movedFiles: unknown[]; sharedPaths: unknown[]; notes: string[] }>();
    expect(answer.bookIds).toEqual([1, 2]);
    expect(answer.movedFiles).toHaveLength(2);
    expect(answer.movedFiles).toContainEqual({ bookId: 2, from: "Jane Austen/Emma.epub", to: "Jane Austen/Emma/Emma - Jane Austen.epub" });
    expect(answer.sharedPaths).toEqual([{ path: "Jane Austen/Emma/Emma - Jane Austen.epub", bookIds: [1, 2] }]);
    expect(answer.notes.join("\n")).toContain("Books 1 and 2 now point at the same file, `Jane Austen/Emma/Emma - Jane Austen.epub`");
  });

  it("reads every book, then sends the flat body with clear and merge flags", async () => {
    h.fake.on("GET", /^\/api\/v1\/books\/\d+$/, (request) => {
      const id = Number(request.path.split("/").pop());
      return new Response(JSON.stringify(createBook({ id })), { headers: { "content-type": "application/json" } });
    });
    h.fake.on("PUT", "/api/v1/books/bulk-edit-metadata", () => empty(204));

    const result = await h.call("grimmory_bulk_edit_metadata", {
      bookIds: [1, 2],
      tags: ["classic"],
      genres: ["Fiction"],
      clear: ["publisher"],
      mergeTags: true,
    });

    expect(result.isError).toBe(false);
    const put = h.fake.find("PUT", "/api/v1/books/bulk-edit-metadata")!;
    expect(put.body).toEqual({
      bookIds: [1, 2],
      tags: ["classic"],
      genres: ["Fiction"],
      clearPublisher: true,
      mergeCategories: false,
      mergeMoods: false,
      mergeTags: true,
    });
    expect(h.fake.apiRequests.filter((r) => r.method === "GET").map((r) => r.path).sort()).toEqual([
      "/api/v1/books/1",
      "/api/v1/books/2",
      "/api/v1/settings",
    ]);
  });

  it("refuses books this account cannot see", async () => {
    h.fake.on("GET", "/api/v1/books/1", createBook());
    h.fake.on("GET", "/api/v1/books/2", apiError(403, "Access denied."));

    const result = await h.call("grimmory_bulk_edit_metadata", { bookIds: [1, 2], language: "en" });

    expect(result.isError).toBe(true);
    expect(result.text).toContain("not visible to this account: 2");
    expect(h.fake.find("PUT", "/api/v1/books/bulk-edit-metadata")).toBeUndefined();
  });

  it("refuses locked fields, mapping genres to the categories lock", async () => {
    h.fake.on("GET", "/api/v1/books/1", createBook());
    h.fake.on("GET", "/api/v1/books/2", lockedBook(2, { categoriesLocked: true }));

    const result = await h.call("grimmory_bulk_edit_metadata", { bookIds: [1, 2], genres: ["Fiction"] });

    expect(result.isError).toBe(true);
    expect(result.text).toContain("book 2: genres");
    expect(h.fake.find("PUT", "/api/v1/books/bulk-edit-metadata")).toBeUndefined();
  });

  it("needs a field to set or clear", async () => {
    const result = await h.call("grimmory_bulk_edit_metadata", { bookIds: [1] });

    expect(result.isError).toBe(true);
    expect(h.fake.apiRequests).toHaveLength(0);
  });
});

describe("locks", () => {
  it("every editable field and clear flag has a lock of the same name", () => {
    const locks = new Set<string>(LOCK_FIELDS);
    const names = [...Object.keys(EditableMetadataSchema.shape), ...CLEAR_FLAGS];
    expect(names.filter((name) => !locks.has(`${name}Locked`))).toEqual([]);
    for (const field of BULK_EDIT_FIELDS) {
      expect(lockedFields({ categoriesLocked: true, [`${field}Locked`]: true }, [field])).toEqual([field]);
    }
  });

  it("grimmory_toggle_all_locks reads the books, then sends bookIds and the LOCK value", async () => {
    h.fake.on("GET", /^\/api\/v1\/books\/(1|2)$/, (request) => json(createBook({ id: Number(request.path.split("/").pop()) })));
    h.fake.on("PUT", "/api/v1/books/metadata/toggle-all-lock", [{ bookId: 1 }, { bookId: 2 }]);

    const result = await h.call("grimmory_toggle_all_locks", { bookIds: [1, 2], locked: true });

    expect(h.fake.find("PUT", "/api/v1/books/metadata/toggle-all-lock")!.body).toEqual({ bookIds: [1, 2], lock: "LOCK" });
    expect(result.json<{ message: string }>().message).toBe("Locked all metadata fields of 2 book(s): 1, 2.");
  });

  it("grimmory_toggle_field_locks sends a field map and accepts Grimmory's empty 200", async () => {
    h.fake.on("GET", "/api/v1/books/1", createBook());
    h.fake.on("PUT", "/api/v1/books/metadata/toggle-field-locks", () => empty());

    const result = await h.call("grimmory_toggle_field_locks", { bookIds: [1], fields: ["titleLocked", "thumbnailLocked"], locked: false });

    expect(result.isError).toBe(false);
    expect(h.fake.find("PUT", "/api/v1/books/metadata/toggle-field-locks")!.body).toEqual({
      bookIds: [1],
      fieldActions: { titleLocked: "UNLOCK", thumbnailLocked: "UNLOCK" },
    });
  });

  it.each([
    ["grimmory_toggle_all_locks", {}],
    ["grimmory_toggle_field_locks", { fields: ["titleLocked"] }],
  ])(
    "%s refuses books that are missing or not visible",
    async (tool, extraArgs) => {
      h.fake.on("GET", "/api/v1/books/1", createBook());
      h.fake.on("GET", "/api/v1/books/99", apiError(404, "Book not found with ID: 99"));

      const result = await h.call(tool, { bookIds: [1, 99], locked: true, ...extraArgs });

      expect(result.isError).toBe(true);
      expect(result.text).toContain("not visible to this account: 99");
      expect(h.fake.apiRequests.every((r) => r.method === "GET")).toBe(true);
    },
  );

  it("grimmory_toggle_field_locks refuses names Grimmory fails on", async () => {
    for (const field of ["externalUrlLocked", "allMetadataLocked", "abridged"]) {
      const result = await h.call("grimmory_toggle_field_locks", { bookIds: [1], fields: [field], locked: true });
      expect(result.isError).toBe(true);
    }
    expect(h.fake.apiRequests).toHaveLength(0);
  });

  it("grimmory_get_lock_fields lists the 49 lock names without a request", async () => {
    const result = await h.call("grimmory_get_lock_fields", {});

    expect(result.json<ListJson<string>>().content).toHaveLength(49);
    expect(h.fake.apiRequests).toHaveLength(0);
  });
});

describe("library-wide metadata tools", () => {
  it("grimmory_recalculate_match_scores, once confirmed, posts and accepts 204", async () => {
    h.fake.on("POST", "/api/v1/books/metadata/recalculate-match-scores", () => empty(204));

    const result = await h.confirmed("grimmory_recalculate_match_scores", {});

    expect(result.isError).toBe(false);
    expect(h.fake.single().path).toBe("/api/v1/books/metadata/recalculate-match-scores");
  });

  it("grimmory_consolidate_metadata checks auto-move, then sends targetValues", async () => {
    h.fake.on("POST", "/api/v1/books/metadata/manage/consolidate", () => empty(204));

    const result = await h.confirmed("grimmory_consolidate_metadata", {
      metadataType: "tags",
      targetValue: "Classic",
      valuesToMerge: ["classic", "classics"],
    });

    expect(result.isError).toBe(false);
    expect(h.fake.find("GET", "/api/v1/settings")).toBeDefined();
    expect(h.fake.find("POST", "/api/v1/books/metadata/manage/consolidate")!.body).toEqual({
      metadataType: "tags",
      targetValues: ["Classic"],
      valuesToMerge: ["classic", "classics"],
    });
  });

  it("grimmory_consolidate_metadata splits an author into several", async () => {
    h.fake.on("POST", "/api/v1/books/metadata/manage/consolidate", () => empty(204));

    const result = await h.confirmed("grimmory_consolidate_metadata", {
      metadataType: "authors",
      targetValues: ["Robert Louis Stevenson", "Lloyd Osbourne", "Lloyd Osbourne"],
      valuesToMerge: ["Robert Louis Stevenson & Lloyd Osbourne"],
    });

    expect(result.isError).toBe(false);
    expect(h.fake.find("POST", "/api/v1/books/metadata/manage/consolidate")!.body).toEqual({
      metadataType: "authors",
      targetValues: ["Robert Louis Stevenson", "Lloyd Osbourne"],
      valuesToMerge: ["Robert Louis Stevenson & Lloyd Osbourne"],
    });
    expect(result.json<{ message: string }>().message).toBe(
      'Split "Robert Louis Stevenson & Lloyd Osbourne" into "Robert Louis Stevenson" and "Lloyd Osbourne" (authors).',
    );
  });

  it("grimmory_consolidate_metadata refuses to split a series, and needs exactly one of the target fields", async () => {
    const split = await h.call("grimmory_consolidate_metadata", {
      metadataType: "series",
      targetValues: ["Barsetshire", "Palliser"],
      valuesToMerge: ["Barsetshire and Palliser"],
    });
    const neither = await h.call("grimmory_consolidate_metadata", { metadataType: "tags", valuesToMerge: ["classics"] });
    const both = await h.call("grimmory_consolidate_metadata", {
      metadataType: "tags",
      targetValue: "Classic",
      targetValues: ["Classic"],
      valuesToMerge: ["classics"],
    });

    expect(split.isError).toBe(true);
    expect(split.text).toContain("A book has only one series");
    expect(neither.text).toContain("Give targetValue, or targetValues");
    expect(both.text).toContain("not both");
    expect(h.fake.apiRequests).toHaveLength(0);
  });

  it.each([
    ["", false],
    [", and reads the books once while Grimmory also writes into comics", true],
  ])("grimmory_consolidate_metadata lists the files it moved while auto-move is on%s", async (_what, writeCbx) => {
    h.fake.on("GET", "/api/v1/settings", settings(true, writeCbx));
    h.fake.on("GET", "/api/v1/libraries", [createLibrary()]);
    h.fake.on("GET", "/api/v1/books/page", {
      content: [createBook({ id: 3 })],
      page: { number: 0, size: 100, totalElements: 1, totalPages: 1 },
    });
    const consolidated = () => h.fake.find("POST", "/api/v1/books/metadata/manage/consolidate") !== undefined;
    h.fake.on("GET", "/api/v1/books/3", () =>
      json(
        consolidated()
          ? movedBook(3, "Robert Louis Stevenson/The Wrong Box", "The Wrong Box - Robert Louis Stevenson, Lloyd Osbourne.epub")
          : movedBook(3, "Robert Louis Stevenson & Lloyd Osbourne/The Wrong Box", "The Wrong Box.epub"),
      ),
    );
    h.fake.on("POST", "/api/v1/books/metadata/manage/consolidate", () => empty(204));

    const result = await h.confirmed("grimmory_consolidate_metadata", {
      metadataType: "authors",
      targetValues: ["Robert Louis Stevenson", "Lloyd Osbourne"],
      valuesToMerge: ["Stevenson, Robert Louis & Lloyd Osbourne"],
    });

    expect(result.isError).toBe(false);
    // Sent twice, so that Spring does not split the name at its comma.
    expect(h.fake.find("GET", "/api/v1/books/page")!.query.getAll("facet")).toEqual([
      "author:Stevenson, Robert Louis & Lloyd Osbourne",
      "author:Stevenson, Robert Louis & Lloyd Osbourne",
    ]);
    expect(h.fake.apiRequests.map((r) => `${r.method} ${r.path}`)).toEqual([
      "GET /api/v1/settings",
      "GET /api/v1/books/page",
      "GET /api/v1/books/3",
      "GET /api/v1/libraries",
      "GET /api/v1/books/page",
      "POST /api/v1/books/metadata/manage/consolidate",
      "GET /api/v1/books/3",
    ]);
    const answer = result.json<{ movedFiles: unknown[]; notes: string[] }>();
    expect(answer.movedFiles).toEqual([
      {
        bookId: 3,
        from: "Robert Louis Stevenson & Lloyd Osbourne/The Wrong Box/The Wrong Box.epub",
        to: "Robert Louis Stevenson/The Wrong Box/The Wrong Box - Robert Louis Stevenson, Lloyd Osbourne.epub",
      },
    ]);
    expect(answer.notes).toContain("Only books this account can see are listed.");
  });

  it("grimmory_delete_metadata_values sends valuesToDelete and never selectAll", async () => {
    h.fake.on("POST", "/api/v1/books/metadata/manage/delete", () => empty(204));

    await h.confirmed("grimmory_delete_metadata_values", { metadataType: "moods", valuesToDelete: ["gloomy"] });

    expect(h.fake.find("POST", "/api/v1/books/metadata/manage/delete")!.body).toEqual({
      metadataType: "moods",
      valuesToDelete: ["gloomy"],
    });
  });

  it("grimmory_delete_metadata_values goes ahead while auto-move is on, and says that files moved", async () => {
    h.fake.on("GET", "/api/v1/settings", settings(true));
    h.fake.on("POST", "/api/v1/books/metadata/manage/delete", () => empty(204));

    const result = await h.confirmed("grimmory_delete_metadata_values", { metadataType: "moods", valuesToDelete: ["gloomy"] });

    expect(result.isError).toBe(false);
    expect(h.fake.find("POST", "/api/v1/books/metadata/manage/delete")).toBeDefined();
    expect(result.json<{ notes: string[] }>().notes.join("\n")).toContain(
      '"Auto-Move Files on Metadata Update" is on: Grimmory also moved and renamed the files',
    );
  });

  it("grimmory_consolidate_metadata adds no note about files while auto-move is off", async () => {
    h.fake.on("POST", "/api/v1/books/metadata/manage/consolidate", () => empty(204));

    const result = await h.confirmed("grimmory_consolidate_metadata", { metadataType: "tags", targetValue: "Classic", valuesToMerge: ["classics"] });

    expect(result.json<{ message: string }>().message).toBe('Merged "classics" into "Classic" (tags).');
  });
});

describe("metadata reads", () => {
  it("grimmory_get_file_metadata reads the file route", async () => {
    h.fake.on("GET", "/api/v1/books/1/file-metadata", { title: "Pride and Prejudice" });

    const result = await h.call("grimmory_get_file_metadata", { bookId: 1 });

    expect(h.fake.single().path).toBe("/api/v1/books/1/file-metadata");
    expect(result.json<BookMetadata>().title).toBe("Pride and Prejudice");
  });

  it("grimmory_get_comic_info reads the ComicInfo route", async () => {
    h.fake.on("GET", "/api/v1/books/3/cbx/metadata/comicinfo", { title: "Little Nemo", comicMetadata: { issueNumber: "1" } });

    const result = await h.call("grimmory_get_comic_info", { bookId: 3 });

    expect(h.fake.single().path).toBe("/api/v1/books/3/cbx/metadata/comicinfo");
    expect(result.json<BookMetadata>().comicMetadata?.issueNumber).toBe("1");
  });

  it("grimmory_prospective_metadata asks the enabled providers by default", async () => {
    h.fake.on("GET", "/api/v1/metadata/providers", [
      { name: "Google", enabled: true },
      { name: "Amazon", enabled: false },
      { name: "OpenLibrary", enabled: true },
    ]);
    h.fake.on("POST", "/api/v1/books/1/metadata/prospective", eventStream([
      { provider: "Google", title: "Pride and Prejudice" },
      { provider: "OpenLibrary", title: "Pride & Prejudice" },
    ]));

    h.fake.on("GET", "/api/v1/books/1", createBook({ metadata: { ...createBook().metadata, isbn10: "0141439513" } }));

    const result = await h.call("grimmory_prospective_metadata", { bookId: 1 });

    // Grimmory does not fill in the book's own terms, so the server sends them as the web app does.
    const post = h.fake.find("POST", "/api/v1/books/1/metadata/prospective")!;
    expect(post.body).toEqual({
      providers: ["Google", "OpenLibrary"],
      title: "Pride and Prejudice",
      author: "Jane Austen",
      isbn: "0141439513",
    });
    expect(post.headers.get("accept")).toBe("text/event-stream");
    expect(result.json<ListJson<BookMetadata>>().content).toHaveLength(2);
  });

  it("grimmory_prospective_metadata passes chosen providers and search terms", async () => {
    h.fake.on("POST", "/api/v1/books/1/metadata/prospective", eventStream([]));

    await h.call("grimmory_prospective_metadata", { bookId: 1, providers: ["Hardcover"], title: "Emma", author: "Jane Austen" });

    expect(h.fake.single().body).toEqual({ providers: ["Hardcover"], title: "Emma", author: "Jane Austen" });
  });
});

describe('"Write Metadata to CBX"', () => {
  it.each([
    ["cbr", true],
    ["CB7", true],
    ["cbz", false],
    ["epub", false],
  ])("a .%s file is converted: %s", (extension, converted) => {
    expect(convertsToCbz(comic(1, extension))).toBe(converted);
  });

  it("grimmory_update_book_metadata refuses a .cb7 comic while Grimmory writes into comics", async () => {
    h.fake.on("GET", "/api/v1/settings", settings(false, true));
    h.fake.on("GET", "/api/v1/books/8", comic(8, "cb7"));

    const result = await h.call("grimmory_update_book_metadata", { bookId: 8, metadata: { subtitle: "edited" } });

    expect(result.isError).toBe(true);
    expect(result.text).toContain("book 8 is a .cbr or .cb7 comic");
    expect(h.fake.find("PUT", "/api/v1/books/8/metadata")).toBeUndefined();
  });

  it("grimmory_update_book_metadata goes ahead for a .cbz comic, which Grimmory writes in place", async () => {
    h.fake.on("GET", "/api/v1/settings", settings(false, true));
    h.fake.on("GET", "/api/v1/books/8", comic(8, "cbz"));
    h.fake.on("PUT", "/api/v1/books/8/metadata", { title: "Little Nemo", subtitle: "edited" });

    const result = await h.call("grimmory_update_book_metadata", { bookId: 8, metadata: { subtitle: "edited" } });

    expect(result.isError).toBe(false);
  });

  it("grimmory_bulk_edit_metadata names the comics Grimmory would convert", async () => {
    h.fake.on("GET", "/api/v1/settings", settings(false, true));
    h.fake.on("GET", /^\/api\/v1\/books\/\d+$/, (request) => {
      const id = Number(request.path.split("/").pop());
      return json(id === 1 ? createBook() : comic(id, id === 2 ? "cbr" : "cb7"));
    });

    const result = await h.call("grimmory_bulk_edit_metadata", { bookIds: [1, 2, 3], tags: ["Comic Strip"] });

    expect(result.isError).toBe(true);
    expect(result.text).toContain("book 2, book 3 are .cbr or .cb7 comics");
    expect(h.fake.find("PUT", "/api/v1/books/bulk-edit-metadata")).toBeUndefined();
  });

  const MANAGED = [
    ["grimmory_consolidate_metadata", { metadataType: "tags", targetValue: "Comics", valuesToMerge: ["Comic Strip"] }, "consolidate"],
    ["grimmory_delete_metadata_values", { metadataType: "tags", valuesToDelete: ["Comic Strip"] }, "delete"],
  ] as const;
  /** Grimmory writing into comics, and these books with the value "Comic Strip". */
  function withValue(books: Book[]) {
    h.fake.on("GET", "/api/v1/settings", settings(false, true));
    h.fake.on("GET", "/api/v1/books/page", createBrowsePage(books));
    h.fake.on("GET", /^\/api\/v1\/books\/\d+$/, (request) =>
      json(books.find((book) => book.id === Number(request.path.split("/").pop()))),
    );
    h.fake.on("POST", /^\/api\/v1\/books\/metadata\/manage\//, () => empty(204));
  }
  const UNSEEN = "Comics in libraries this account cannot see were not checked";

  it.each(MANAGED)("%s goes ahead while Grimmory writes into comics, when no book with the values is a .cbr or .cb7", async (tool, args, route) => {
    withValue([createBook({ id: 1 }), comic(2, "cbz")]);

    const preview = await h.call(tool, args);
    expect(preview.isError, preview.text).toBe(false);
    // An admin sees every library, so every book was checked.
    expect(preview.text).not.toContain(UNSEEN);
    const result = await h.call(tool, { ...args, confirm: confirmToken(preview) });

    expect(result.isError, result.text).toBe(false);
    expect(h.fake.find("POST", `/api/v1/books/metadata/manage/${route}`)).toBeDefined();
    const listed = h.fake.apiRequests.filter((request) => request.path === "/api/v1/books/page" && request.query.get("sort") === "addedOn");
    expect(listed[0]!.query.getAll("facet")).toEqual(["tag:Comic Strip", "tag:Comic Strip"]);
  });

  it.each(MANAGED)("%s refuses a .cbr or .cb7 comic among the books with the values", async (tool, args, route) => {
    withValue([createBook({ id: 1 }), comic(2, "cbz"), comic(3, "cb7")]);

    const result = await h.call(tool, args);

    expect(result.isError).toBe(true);
    expect(result.text).toContain('"Write Metadata to CBX" in the Metadata Persistence settings is on, and book 3 is a .cbr or .cb7 comic');
    expect(h.fake.find("POST", `/api/v1/books/metadata/manage/${route}`)).toBeUndefined();
  });

  it.each(MANAGED)("%s notes for an account that is not an admin that comics in libraries it cannot see were not checked", async (tool, args) => {
    const editor = recordedAnswer<{ permissions: Record<string, boolean> }>("user-editor");
    h.fake.on("GET", "/api/v1/users/me", { ...editor, permissions: { ...editor.permissions, canBulkEditMetadata: true } });
    withValue([comic(2, "cbz")]);

    const preview = await h.call(tool, args);

    expect(preview.isError, preview.text).toBe(false);
    expect(preview.text).toContain(UNSEEN);
  });

  it.each(MANAGED)("%s refuses while Grimmory writes into comics, when the books with the values cannot be read", async (tool, args, route) => {
    withValue([createBook({ id: 1 })]);
    h.fake.on("GET", "/api/v1/books/1", apiError(500, "An unexpected error occurred."));

    const result = await h.call(tool, args);

    expect(result.isError).toBe(true);
    expect(result.text).toContain("could not be listed and read");
    expect(h.fake.find("POST", `/api/v1/books/metadata/manage/${route}`)).toBeUndefined();
  });

  it.each(MANAGED)("%s does not read the books while Grimmory writes neither into comics nor moves files", async (tool, args) => {
    withValue([comic(3, "cb7")]);
    h.fake.on("GET", "/api/v1/settings", settings(false, false));

    const preview = await h.call(tool, args);

    expect(preview.isError, preview.text).toBe(false);
    expect(h.fake.find("GET", "/api/v1/books/3")).toBeUndefined();
  });
});

describe("metadata input", () => {
  it("refuses an empty list, which Grimmory would ignore, and points to clear", async () => {
    for (const [tool, args] of [
      ["grimmory_update_book_metadata", { bookId: 1, metadata: { tags: [] } }],
      ["grimmory_bulk_edit_metadata", { bookIds: [1], tags: [] }],
    ] as const) {
      const result = await h.call(tool, args);
      expect(result.isError).toBe(true);
      expect(result.text).toContain("to empty it, name it in clear");
    }
    expect(h.fake.apiRequests).toHaveLength(0);
  });

  it("does not offer the cover clear flags, which Grimmory ignores", async () => {
    expect(CLEAR_FLAGS).not.toContain("cover");
    const result = await h.call("grimmory_update_book_metadata", { bookId: 1, clear: ["cover"] });
    expect(result.isError).toBe(true);
    expect(h.fake.apiRequests).toHaveLength(0);
  });
});
