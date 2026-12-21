// ============================================================================
// Server: tool list, turning tools off, annotations, input checks and cancellation
// (fetch is stubbed; no Grimmory is contacted)
// ============================================================================

import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "./helpers/fake-grimmory.js";
import { SERVER_NAME, SERVER_VERSION } from "../src/server.js";
import { ConfigurationError } from "../src/services/grimmory-client.js";
import { parseReadOnly, parseToolNames } from "../src/tools/common.js";

let h: Harness | undefined;

afterEach(async () => {
  await h?.close();
  h = undefined;
});

const READ_ONLY = [
  "grimmory_list_books", "grimmory_get_book", "grimmory_list_libraries", "grimmory_get_library",
  "grimmory_list_shelves", "grimmory_get_shelf_books", "grimmory_list_authors", "grimmory_get_author",
  "grimmory_find_author_by_name", "grimmory_get_book_authors", "grimmory_search_author_metadata",
  "grimmory_search_author_photos", "grimmory_list_notes", "grimmory_list_reviews", "grimmory_lookup_isbn",
  "grimmory_batch_isbn_lookup", "grimmory_get_file_metadata", "grimmory_get_comic_info", "grimmory_get_lock_fields",
  "grimmory_prospective_metadata", "grimmory_get_stats", "grimmory_get_similar_books", "grimmory_get_recommendations",
  "grimmory_get_notebook", "grimmory_get_sidecar", "grimmory_get_sidecar_status", "grimmory_get_sign_in_status",
  "grimmory_preview_file_moves", "grimmory_find_path_collisions", "grimmory_list_facets", "grimmory_get_series",
  "grimmory_get_books", "grimmory_list_metadata_providers", "grimmory_find_duplicates", "grimmory_get_metadata_fetch",
];

async function listTools(harness: Harness) {
  return (await harness.mcp.listTools()).tools;
}

describe("server info", () => {
  it("reports the name and version in package.json", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
      name: string;
      version: string;
    };
    expect({ name: SERVER_NAME, version: SERVER_VERSION }).toEqual({ name: pkg.name, version: pkg.version });
  });
});

describe("turning tools off", () => {
  it("lists every tool by default", async () => {
    h = await createHarness();

    const names = (await listTools(h)).map((tool) => tool.name);

    expect(names).toHaveLength(67);
    expect(names).toContain("grimmory_delete_authors");
    expect(names).toContain("grimmory_update_book_metadata");
  });

  it("leaves only the read tools in read-only mode", async () => {
    h = await createHarness({ readOnly: true });

    const names = (await listTools(h)).map((tool) => tool.name);

    expect(names.sort()).toEqual([...READ_ONLY].sort());
  });

  it("turns off the tools it names", async () => {
    h = await createHarness({ disable: ["grimmory_delete_authors", "grimmory_list_books"] });

    const names = (await listTools(h)).map((tool) => tool.name);

    expect(names).toHaveLength(65);
    expect(names).not.toContain("grimmory_delete_authors");
    expect(names).not.toContain("grimmory_list_books");
    expect(names).toContain("grimmory_update_rating");
  });

  it("refuses to call a tool that is off", async () => {
    h = await createHarness({ readOnly: true });

    // The SDK answers a call of a disabled tool with a protocol error, as for an unknown tool.
    await expect(h.call("grimmory_delete_authors", { authorIds: [1] })).rejects.toThrow(/disabled/);
    expect(h.fake.requests).toHaveLength(0);
  });

  it("parses tool names leniently", () => {
    expect([...parseToolNames(" update_rating, GRIMMORY_DELETE_AUTHORS;list_books  nonsense ")].sort()).toEqual([
      "grimmory_delete_authors",
      "grimmory_list_books",
      "grimmory_nonsense",
      "grimmory_update_rating",
    ]);
    expect(parseToolNames(undefined).size).toBe(0);
  });

  it("reads the read-only switch strictly", () => {
    for (const value of [undefined, "", " false ", "0", "No", "off"]) expect(parseReadOnly(value), String(value)).toBe(false);
    for (const value of ["true", "1", "YES", " on "]) expect(parseReadOnly(value), value).toBe(true);
    expect(() => parseReadOnly("ture")).toThrow(ConfigurationError);
  });
});

describe("annotations", () => {
  it("marks exactly the read tools read-only and gives every write tool explicit hints", async () => {
    h = await createHarness();
    const tools = await listTools(h);

    expect(tools).toHaveLength(67);
    expect(tools.filter((t) => t.annotations?.readOnlyHint === true).map((t) => t.name).sort()).toEqual([...READ_ONLY].sort());
    for (const tool of tools.filter((t) => !READ_ONLY.includes(t.name))) {
      expect(tool.annotations?.readOnlyHint, tool.name).toBe(false);
      expect(typeof tool.annotations?.destructiveHint, tool.name).toBe("boolean");
      expect(typeof tool.annotations?.idempotentHint, tool.name).toBe("boolean");
    }
  });

  it("marks every deleting tool destructive", async () => {
    h = await createHarness();
    const tools = await listTools(h);

    for (const tool of tools.filter((t) => t.name.includes("delete"))) {
      expect(tool.annotations?.destructiveHint, tool.name).toBe(true);
    }
  });

  it("keeps the annotations stable", async () => {
    h = await createHarness();
    const tools = await listTools(h);

    const table = Object.fromEntries(
      tools.map((t) => [t.name, [t.annotations?.readOnlyHint, t.annotations?.destructiveHint, t.annotations?.idempotentHint, t.annotations?.openWorldHint]]),
    );
    expect(table).toMatchSnapshot();
  });

  it("lists a real input schema for every tool", async () => {
    h = await createHarness();
    const tools = await listTools(h);

    for (const tool of tools) {
      expect(tool.inputSchema.type, tool.name).toBe("object");
      expect(tool.inputSchema.additionalProperties, tool.name).toBe(false);
    }
    const update = tools.find((t) => t.name === "grimmory_update_book_metadata")!;
    expect(Object.keys(update.inputSchema.properties ?? {})).toEqual(
      expect.arrayContaining(["bookId", "metadata", "clear", "mergeCategories"]),
    );
  });
});

describe("output schemas", () => {
  const WITH_OUTPUT_SCHEMA = [
    "grimmory_list_books", "grimmory_list_facets", "grimmory_get_books", "grimmory_get_series", "grimmory_get_book",
    "grimmory_list_libraries", "grimmory_get_library", "grimmory_find_duplicates", "grimmory_list_shelves",
    "grimmory_get_shelf_books", "grimmory_get_stats", "grimmory_get_similar_books", "grimmory_get_recommendations",
    "grimmory_get_notebook", "grimmory_list_notes", "grimmory_create_note", "grimmory_delete_note",
    "grimmory_update_read_status", "grimmory_update_rating", "grimmory_update_progress", "grimmory_list_authors",
    "grimmory_get_author", "grimmory_find_author_by_name", "grimmory_get_book_authors", "grimmory_update_author",
    "grimmory_search_author_metadata", "grimmory_match_author", "grimmory_quick_match_author", "grimmory_unmatch_authors",
    "grimmory_search_author_photos", "grimmory_set_author_photo_url", "grimmory_delete_authors",
    "grimmory_auto_match_authors", "grimmory_list_reviews", "grimmory_refresh_reviews", "grimmory_delete_review",
    "grimmory_delete_all_book_reviews", "grimmory_set_cover", "grimmory_regenerate_covers", "grimmory_get_sign_in_status",
    "grimmory_list_metadata_providers", "grimmory_lookup_isbn", "grimmory_batch_isbn_lookup",
    "grimmory_update_book_metadata", "grimmory_get_file_metadata", "grimmory_get_comic_info",
    "grimmory_bulk_edit_metadata", "grimmory_toggle_all_locks", "grimmory_toggle_field_locks",
    "grimmory_recalculate_match_scores", "grimmory_get_lock_fields", "grimmory_consolidate_metadata",
    "grimmory_delete_metadata_values", "grimmory_prospective_metadata", "grimmory_get_sidecar",
    "grimmory_get_sidecar_status", "grimmory_export_sidecar", "grimmory_import_sidecar", "grimmory_bulk_export_sidecar",
    "grimmory_bulk_import_sidecar",
  ];

  it("lists an object output schema for the tools that have one", async () => {
    h = await createHarness();
    const tools = await listTools(h);

    expect(tools.filter((t) => t.outputSchema).map((t) => t.name).sort()).toEqual([...WITH_OUTPUT_SCHEMA].sort());
    for (const tool of tools.filter((t) => t.outputSchema)) {
      const schema = tool.outputSchema as { type?: string; anyOf?: Array<{ type?: string }> };
      const types = schema.anyOf ? schema.anyOf.map((member) => member.type) : [schema.type];
      expect(new Set(types), tool.name).toEqual(new Set(["object"]));
    }
  });

  it("keeps the output schemas within their budget of 50,000 characters in tools/list", async () => {
    h = await createHarness();
    const tools = await listTools(h);

    const size = tools.reduce((sum, tool) => sum + (tool.outputSchema ? JSON.stringify(tool.outputSchema).length : 0), 0);
    expect(size).toBeLessThanOrEqual(50_000);
  });
});

describe("input checks", () => {
  it("refuses IDs that could change the request path, before any request", async () => {
    h = await createHarness();

    for (const bookId of ["../x", "5/content?x=", "1/../2", "%2e%2e", "0", -1, 1.5, "1e3", 2 ** 53]) {
      const result = await h.call("grimmory_get_book", { bookId });
      expect(result.isError, String(bookId)).toBe(true);
      expect(result.text).toMatch(/^Input validation error/);
      expect(result.text, String(bookId)).toContain("bookId must be a positive whole number such as 42");
    }
    expect(h.fake.requests).toHaveLength(0);
  });

  it("refuses unknown arguments", async () => {
    h = await createHarness();

    const result = await h.call("grimmory_list_books", { libraryID: 1 });

    expect(result.isError).toBe(true);
    expect(h.fake.requests).toHaveLength(0);
  });
});

describe("cancellation", () => {
  it("aborts the request to Grimmory when the client cancels the call", async () => {
    h = await createHarness();
    let started!: () => void;
    const requestStarted = new Promise<void>((resolve) => (started = resolve));
    h.fake.on("GET", "/api/v1/books/1", (request) => {
      started();
      return new Promise<Response>((_, reject) => request.signal?.addEventListener("abort", () => reject(request.signal!.reason)));
    });
    const controller = new AbortController();

    const call = h.call("grimmory_get_book", { bookId: 1 }, { signal: controller.signal });
    await requestStarted;
    controller.abort();

    await expect(call).rejects.toThrow();
    const request = h.fake.find("GET", "/api/v1/books/1")!;
    await expect.poll(() => request.signal?.aborted).toBe(true);
  });
});
