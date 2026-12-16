// ============================================================================
// Metadata tools: requests sent to a fake Grimmory (fetch is stubbed)
// ============================================================================

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { apiError, createHarness, empty, eventStream, type Harness } from "./helpers/fake-grimmory.js";
import { createBook } from "./helpers/factories.js";
import { CLEAR_FLAGS, LOCK_FIELDS } from "../src/enums.js";
import { BULK_EDIT_FIELDS, EditableMetadataSchema } from "../src/schemas/index.js";
import { lockedFields } from "../src/tools/metadata.js";
import type { Book } from "../src/types.js";

let h: Harness;

/** Grimmory's settings with auto-move on or off. */
function settings(autoMove: boolean) {
  return { metadataPersistenceSettings: { moveFilesToLibraryPattern: autoMove, saveToOriginalFile: {} } };
}

function lockedBook(id: number, locks: Record<string, boolean>): Book {
  const book = createBook({ id });
  return { ...book, metadata: { ...book.metadata, ...locks } };
}

beforeEach(async () => {
  h = await createHarness({ enable: "all" });
  h.fake.on("GET", "/api/v1/settings", settings(false));
});

afterEach(async () => {
  await h.close();
});

describe("ISBN lookups", () => {
  it("grimmory_lookup_isbn posts the cleaned ISBN", async () => {
    h.fake.on("POST", "/api/v1/books/metadata/isbn-lookup", { title: "Pride and Prejudice", authors: ["Jane Austen"], isbn13: "9780141439518" });

    const result = await h.call("grimmory_lookup_isbn", { isbn: "978-0-14-143951-8" });

    expect(h.fake.single().body).toEqual({ isbn: "9780141439518" });
    expect(result.json().title).toBe("Pride and Prejudice");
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

    expect(h.fake.apiRequests.map((r) => r.body)).toEqual([{ isbn: "9780141439518" }, { isbn: "0141439513" }]);
    expect(result.json().content.map((r: { found: boolean }) => r.found)).toEqual([true, false]);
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
    h.fake.on("GET", "/api/v1/books/1", lockedBook(1, { titleLocked: true, coverLocked: true }));

    const result = await h.call("grimmory_update_book_metadata", { bookId: 1, metadata: { title: "X" }, clear: ["cover"] });

    expect(result.isError).toBe(true);
    expect(result.text).toContain("locked: title, cover");
    expect(h.fake.find("PUT", "/api/v1/books/1/metadata")).toBeUndefined();
  });

  it("refuses while Grimmory moves files on metadata updates", async () => {
    h.fake.on("GET", "/api/v1/settings", settings(true));
    h.fake.on("GET", "/api/v1/books/1", createBook());

    const result = await h.call("grimmory_update_book_metadata", { bookId: 1, metadata: { title: "X" } });

    expect(result.isError).toBe(true);
    expect(result.text).toContain("Auto-Move Files on Metadata Update");
    expect(h.fake.find("PUT", "/api/v1/books/1/metadata")).toBeUndefined();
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

describe("grimmory_bulk_edit_metadata", () => {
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

  it("grimmory_toggle_all_locks sends bookIds and the LOCK value", async () => {
    h.fake.on("PUT", "/api/v1/books/metadata/toggle-all-lock", [{ bookId: 1 }, { bookId: 2 }]);

    const result = await h.call("grimmory_toggle_all_locks", { bookIds: [1, 2], locked: true });

    expect(h.fake.single().body).toEqual({ bookIds: [1, 2], lock: "LOCK" });
    expect(result.text).toContain("Locked all metadata fields of 2 book(s)");
  });

  it("grimmory_toggle_field_locks sends a field map and accepts Grimmory's empty 200", async () => {
    h.fake.on("PUT", "/api/v1/books/metadata/toggle-field-locks", () => empty());

    const result = await h.call("grimmory_toggle_field_locks", { bookIds: [1], fields: ["titleLocked", "thumbnailLocked"], locked: false });

    expect(result.isError).toBe(false);
    expect(h.fake.single().body).toEqual({ bookIds: [1], fieldActions: { titleLocked: "UNLOCK", thumbnailLocked: "UNLOCK" } });
  });

  it("grimmory_toggle_field_locks refuses names Grimmory fails on", async () => {
    for (const field of ["externalUrlLocked", "allMetadataLocked", "abridged"]) {
      const result = await h.call("grimmory_toggle_field_locks", { bookIds: [1], fields: [field], locked: true });
      expect(result.isError).toBe(true);
    }
    expect(h.fake.apiRequests).toHaveLength(0);
  });

  it("grimmory_get_lock_fields lists the 49 lock names without a request", async () => {
    const result = await h.call("grimmory_get_lock_fields", {});

    expect(result.json().content).toHaveLength(49);
    expect(h.fake.apiRequests).toHaveLength(0);
  });
});

describe("library-wide metadata tools", () => {
  it("grimmory_recalculate_match_scores posts and accepts 204", async () => {
    h.fake.on("POST", "/api/v1/books/metadata/recalculate-match-scores", () => empty(204));

    const result = await h.call("grimmory_recalculate_match_scores", {});

    expect(result.isError).toBe(false);
  });

  it("grimmory_consolidate_metadata checks auto-move, then sends targetValues", async () => {
    h.fake.on("POST", "/api/v1/books/metadata/manage/consolidate", () => empty(204));

    const result = await h.call("grimmory_consolidate_metadata", {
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

  it("grimmory_delete_metadata_values sends valuesToDelete and never selectAll", async () => {
    h.fake.on("POST", "/api/v1/books/metadata/manage/delete", () => empty(204));

    await h.call("grimmory_delete_metadata_values", { metadataType: "moods", valuesToDelete: ["gloomy"] });

    expect(h.fake.find("POST", "/api/v1/books/metadata/manage/delete")!.body).toEqual({
      metadataType: "moods",
      valuesToDelete: ["gloomy"],
    });
  });

  it("grimmory_delete_metadata_values refuses while auto-move is on", async () => {
    h.fake.on("GET", "/api/v1/settings", settings(true));

    const result = await h.call("grimmory_delete_metadata_values", { metadataType: "moods", valuesToDelete: ["gloomy"] });

    expect(result.isError).toBe(true);
    expect(h.fake.find("POST", "/api/v1/books/metadata/manage/delete")).toBeUndefined();
  });
});

describe("metadata reads", () => {
  it("grimmory_get_file_metadata reads the file route", async () => {
    h.fake.on("GET", "/api/v1/books/1/file-metadata", { title: "Pride and Prejudice" });

    const result = await h.call("grimmory_get_file_metadata", { bookId: 1 });

    expect(h.fake.single().path).toBe("/api/v1/books/1/file-metadata");
    expect(result.json().title).toBe("Pride and Prejudice");
  });

  it("grimmory_get_comic_info reads the ComicInfo route", async () => {
    h.fake.on("GET", "/api/v1/books/3/cbx/metadata/comicinfo", { title: "Little Nemo", comicMetadata: { issueNumber: "1" } });

    const result = await h.call("grimmory_get_comic_info", { bookId: 3 });

    expect(h.fake.single().path).toBe("/api/v1/books/3/cbx/metadata/comicinfo");
    expect(result.json().comicMetadata.issueNumber).toBe("1");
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

    const result = await h.call("grimmory_prospective_metadata", { bookId: 1 });

    const post = h.fake.find("POST", "/api/v1/books/1/metadata/prospective")!;
    expect(post.body).toEqual({ providers: ["Google", "OpenLibrary"] });
    expect(post.headers.get("accept")).toBe("text/event-stream");
    expect(result.json().content).toHaveLength(2);
  });

  it("grimmory_prospective_metadata passes chosen providers and search terms", async () => {
    h.fake.on("POST", "/api/v1/books/1/metadata/prospective", eventStream([]));

    await h.call("grimmory_prospective_metadata", { bookId: 1, providers: ["Hardcover"], title: "Emma", author: "Jane Austen" });

    expect(h.fake.single().body).toEqual({ providers: ["Hardcover"], title: "Emma", author: "Jane Austen" });
  });
});
