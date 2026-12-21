// ============================================================================
// Sidecar tools: requests sent to a fake Grimmory (fetch is stubbed)
// ============================================================================

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { apiError, createHarness, empty, json, type Harness } from "./helpers/fake-grimmory.js";
import { createBook, createBrowsePage, createComic, createLibrary } from "./helpers/factories.js";
import type { SidecarMetadata } from "../src/types.js";

let h: Harness;

beforeEach(async () => {
  h = await createHarness();
  h.fake.on("GET", "/api/v1/settings", {
    metadataPersistenceSettings: { moveFilesToLibraryPattern: false, sidecarSettings: { enabled: true } },
  });
});

afterEach(async () => {
  await h.close();
});

describe("sidecar reads", () => {
  it("grimmory_get_sidecar reads the sidecar JSON", async () => {
    h.fake.on("GET", "/api/v1/books/1/sidecar", { version: "1.0", generatedBy: "grimmory", metadata: { title: "Emma" } });

    const result = await h.call("grimmory_get_sidecar", { bookId: 1 });

    expect(h.fake.single().path).toBe("/api/v1/books/1/sidecar");
    expect(result.json<SidecarMetadata>().metadata?.title).toBe("Emma");
  });

  it("grimmory_get_sidecar explains Grimmory's empty 404", async () => {
    h.fake.on("GET", "/api/v1/books/1/sidecar", () => empty(404));

    const result = await h.call("grimmory_get_sidecar", { bookId: 1 });

    expect(result.isError).toBe(true);
    expect(result.text).toContain("has no sidecar file");
  });

  it("grimmory_get_sidecar says so when Grimmory sends no sidecar, in the format asked for", async () => {
    h.fake.on("GET", "/api/v1/books/1/sidecar", () => empty(200));

    const json = await h.call("grimmory_get_sidecar", { bookId: 1 });
    const markdown = await h.call("grimmory_get_sidecar", { bookId: 1, response_format: "markdown" });

    expect(json.json()).toEqual({ message: "Book 1 has no sidecar file.", bookId: 1, sidecar: null });
    expect(markdown.text).toBe("Book 1 has no sidecar file.");
  });

  it("grimmory_get_sidecar_status reads the status object", async () => {
    h.fake.on("GET", "/api/v1/books/1/sidecar/status", { status: "OUTDATED" });

    const result = await h.call("grimmory_get_sidecar_status", { bookId: 1 });

    expect(result.json()).toEqual({ status: "OUTDATED" });
  });
});

describe("sidecar writes", () => {
  it("grimmory_export_sidecar reads the book and the setting, exports and confirms the file through the status", async () => {
    h.fake.on("GET", "/api/v1/books/1", createBook());
    h.fake.on("POST", "/api/v1/books/1/sidecar/export", { message: "Sidecar metadata exported successfully" });
    h.fake.on("GET", "/api/v1/books/1/sidecar/status", { status: "IN_SYNC" });

    const result = await h.call("grimmory_export_sidecar", { bookId: 1 });

    expect(h.fake.apiRequests.map((r) => `${r.method} ${r.path}`)).toEqual([
      "GET /api/v1/books/1",
      "GET /api/v1/settings",
      "POST /api/v1/books/1/sidecar/export",
      "GET /api/v1/books/1/sidecar/status",
    ]);
    expect(result.json<{ message: string }>().message).toBe("Wrote the sidecar file of book 1.");
  });

  it("grimmory_export_sidecar reports an export Grimmory accepted but did not write", async () => {
    h.fake.on("GET", "/api/v1/books/1", createBook());
    h.fake.on("POST", "/api/v1/books/1/sidecar/export", { message: "Sidecar metadata exported successfully" });
    h.fake.on("GET", "/api/v1/books/1/sidecar/status", { status: "MISSING" });

    const result = await h.call("grimmory_export_sidecar", { bookId: 1 });

    expect(result.isError).toBe(true);
    expect(result.text).toContain("wrote no sidecar file for book 1 (status MISSING)");
  });

  it("grimmory_export_sidecar refuses while sidecar files are turned off", async () => {
    h.fake.on("GET", "/api/v1/books/1", createBook());
    h.fake.on("GET", "/api/v1/settings", {
      metadataPersistenceSettings: { moveFilesToLibraryPattern: false, sidecarSettings: { enabled: false } },
    });

    const result = await h.call("grimmory_export_sidecar", { bookId: 1 });

    expect(result.isError).toBe(true);
    expect(result.text).toContain('"Enable Sidecar JSON"');
    expect(h.fake.find("POST", "/api/v1/books/1/sidecar/export")).toBeUndefined();
  });

  it("grimmory_import_sidecar reads the book and the file settings before importing", async () => {
    h.fake.on("GET", "/api/v1/books/1", createBook());
    h.fake.on("POST", "/api/v1/books/1/sidecar/import", { message: "Sidecar metadata imported successfully" });

    const result = await h.call("grimmory_import_sidecar", { bookId: 1 });

    expect(result.isError).toBe(false);
    expect(h.fake.apiRequests.map((r) => `${r.method} ${r.path}`)).toEqual([
      "GET /api/v1/books/1",
      "GET /api/v1/settings",
      "POST /api/v1/books/1/sidecar/import",
    ]);
  });

  it("grimmory_import_sidecar refuses a .cbr comic while Grimmory writes into comics", async () => {
    const book = createBook();
    h.fake.on("GET", "/api/v1/books/1", { ...book, primaryFile: { ...book.primaryFile, fileName: "Little Nemo.cbr", extension: "cbr" } });
    h.fake.on("GET", "/api/v1/settings", {
      metadataPersistenceSettings: { moveFilesToLibraryPattern: false, saveToOriginalFile: { cbx: { enabled: true } } },
    });

    const result = await h.call("grimmory_import_sidecar", { bookId: 1 });

    expect(result.isError).toBe(true);
    expect(h.fake.find("POST", "/api/v1/books/1/sidecar/import")).toBeUndefined();
  });

  it("grimmory_import_sidecar refuses content input, which Grimmory never read", async () => {
    const result = await h.call("grimmory_import_sidecar", { bookId: 1, content: "{}" });

    expect(result.isError).toBe(true);
    expect(h.fake.apiRequests).toHaveLength(0);
  });

  it("grimmory_bulk_export_sidecar checks the library first", async () => {
    h.fake.on("GET", "/api/v1/libraries/1", createLibrary());
    h.fake.on("POST", "/api/v1/libraries/1/sidecar/export-all", { message: "Bulk export completed", exported: 12 });

    const result = await h.confirmed("grimmory_bulk_export_sidecar", { libraryId: 1 });

    expect(h.fake.apiRequests.map((r) => `${r.method} ${r.path}`)).toEqual([
      "GET /api/v1/libraries/1",
      "GET /api/v1/settings",
      "POST /api/v1/libraries/1/sidecar/export-all",
    ]);
    expect(result.json<{ message: string }>().message).toContain('Asked Grimmory to write the sidecar files in "Reading"; it went through 12 book(s).');
  });

  it("grimmory_bulk_export_sidecar refuses while sidecar files were never turned on (null setting)", async () => {
    h.fake.on("GET", "/api/v1/libraries/1", createLibrary());
    h.fake.on("GET", "/api/v1/settings", { metadataPersistenceSettings: { sidecarSettings: null } });

    const result = await h.call("grimmory_bulk_export_sidecar", { libraryId: 1 });

    expect(result.isError).toBe(true);
    expect(h.fake.find("POST", "/api/v1/libraries/1/sidecar/export-all")).toBeUndefined();
  });

  it("grimmory_bulk_export_sidecar refuses a library outside the account's assignments", async () => {
    h.fake.on("GET", "/api/v1/libraries/2", apiError(403, "Access denied."));

    const result = await h.call("grimmory_bulk_export_sidecar", { libraryId: 2 });

    expect(result.isError).toBe(true);
    expect(h.fake.find("POST", "/api/v1/libraries/2/sidecar/export-all")).toBeUndefined();
  });

  it("grimmory_import_sidecar goes ahead while auto-move is on, and lists the moved files", async () => {
    h.fake.on("GET", "/api/v1/settings", {
      metadataPersistenceSettings: { moveFilesToLibraryPattern: true, sidecarSettings: { enabled: true } },
    });
    const before = createBook();
    const after = { ...before, primaryFile: { ...before.primaryFile, fileSubPath: "Jane Austen/Pride and Prejudice" } };
    let reads = 0;
    h.fake.on("GET", "/api/v1/books/1", () => json(++reads === 1 ? before : after));
    h.fake.on("GET", "/api/v1/books/1/sidecar", { version: "1.0", metadata: { title: "Pride and Prejudice" } });
    h.fake.on("GET", "/api/v1/libraries", [createLibrary()]);
    h.fake.on("POST", "/api/v1/books/1/sidecar/import", { message: "Imported" });

    const result = await h.call("grimmory_import_sidecar", { bookId: 1 });

    expect(result.isError).toBe(false);
    expect(result.json()).toMatchObject({
      message: "Imported",
      bookId: 1,
      movedFiles: [{ bookId: 1, from: "Pride and Prejudice.epub", to: "Jane Austen/Pride and Prejudice/Pride and Prejudice.epub" }],
    });
  });

  it("grimmory_bulk_import_sidecar checks library and auto-move, then imports", async () => {
    h.fake.on("GET", "/api/v1/libraries/1", createLibrary());
    h.fake.on("POST", "/api/v1/libraries/1/sidecar/import-all", json({ message: "Bulk import completed", imported: 3 }));

    const result = await h.confirmed("grimmory_bulk_import_sidecar", { libraryId: 1 });

    expect(result.json<{ message: string }>().message).toBe('Imported sidecar files in "Reading": 3 book(s).');
    expect(h.fake.find("GET", "/api/v1/settings")).toBeDefined();
    // Grimmory does not write into comics, so they are not listed.
    expect(h.fake.find("GET", "/api/v1/books/page")).toBeUndefined();
  });

  it.each([
    ["a .cb7 comic", ["cbz", "cb7"], true],
    ["only .cbz comics, which Grimmory writes in place", ["cbz", "cbz"], false],
    ["no comics", [], false],
  ])("grimmory_bulk_import_sidecar, while Grimmory writes into comics, for a library with %s", async (_what, extensions, refused) => {
    h.fake.on("GET", "/api/v1/settings", {
      metadataPersistenceSettings: { moveFilesToLibraryPattern: false, saveToOriginalFile: { cbx: { enabled: true } } },
    });
    h.fake.on("GET", "/api/v1/libraries/1", createLibrary());
    h.fake.on("GET", "/api/v1/books/page", createBrowsePage(extensions.map((extension, index) => createComic(index + 1, extension))));
    h.fake.on("POST", "/api/v1/libraries/1/sidecar/import-all", json({ message: "Bulk import completed", imported: 3 }));

    const args = { libraryId: 1 };
    const result = refused ? await h.call("grimmory_bulk_import_sidecar", args) : await h.confirmed("grimmory_bulk_import_sidecar", args);

    expect(result.isError, result.text).toBe(refused);
    expect(h.fake.find("POST", "/api/v1/libraries/1/sidecar/import-all") === undefined).toBe(refused);
    if (refused) {
      expect(result.text).toContain("book 2 is a .cbr or .cb7 comic");
      expect(h.fake.find("GET", "/api/v1/books/page")?.query.getAll("facet")).toEqual(["library:1", "file_type:CBX"]);
    }
  });

  it("grimmory_bulk_import_sidecar refuses while Grimmory writes into comics, when the comics cannot be listed", async () => {
    h.fake.on("GET", "/api/v1/settings", {
      metadataPersistenceSettings: { moveFilesToLibraryPattern: false, saveToOriginalFile: { cbx: { enabled: true } } },
    });
    h.fake.on("GET", "/api/v1/libraries/1", createLibrary());
    h.fake.on("GET", "/api/v1/books/page", apiError(500, "An unexpected error occurred."));

    const result = await h.call("grimmory_bulk_import_sidecar", { libraryId: 1 });

    expect(result.isError).toBe(true);
    expect(result.text).toContain("could not be listed and read");
    expect(h.fake.find("POST", "/api/v1/libraries/1/sidecar/import-all")).toBeUndefined();
  });
});
