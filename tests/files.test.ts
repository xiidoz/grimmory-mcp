// ============================================================================
// File tools: requests sent to a fake Grimmory (fetch is stubbed)
// ============================================================================

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { apiError, createHarness, type Harness, type ListJson } from "./helpers/fake-grimmory.js";
import { createBook, createLibrary } from "./helpers/factories.js";
import type { FilePreview } from "../src/services/response-formatter.js";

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
