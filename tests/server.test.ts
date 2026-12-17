// ============================================================================
// Server: tool list, opt-in gate, annotations, input checks and cancellation
// (fetch is stubbed; no Grimmory is contacted)
// ============================================================================

import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "./helpers/fake-grimmory.js";
import { SERVER_NAME, SERVER_VERSION } from "../src/server.js";
import { OPT_IN_TOOLS, parseEnabledTools } from "../src/tools/common.js";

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
  "grimmory_get_notebook", "grimmory_get_sidecar", "grimmory_get_sidecar_status",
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

describe("opt-in gate", () => {
  it("lists no opt-in write tool unless it is enabled", async () => {
    h = await createHarness();

    const names = (await listTools(h)).map((tool) => tool.name);

    expect(names).toHaveLength(52 - OPT_IN_TOOLS.length);
    for (const name of OPT_IN_TOOLS) expect(names).not.toContain(name);
    expect(names).toContain("grimmory_create_note");
  });

  it("refuses to call a tool that is not enabled", async () => {
    h = await createHarness();

    // The SDK answers a call of a disabled tool with a protocol error, as for an unknown tool.
    await expect(h.call("grimmory_delete_authors", { authorIds: [1] })).rejects.toThrow(/disabled/);
    expect(h.fake.requests).toHaveLength(0);
  });

  it("lists a tool once it is named", async () => {
    h = await createHarness({ enable: ["grimmory_update_rating"] });

    const names = (await listTools(h)).map((tool) => tool.name);

    expect(names).toContain("grimmory_update_rating");
    expect(names).not.toContain("grimmory_delete_authors");
  });

  it("parses the variable leniently and reports unknown names", () => {
    const { enabled, ignored } = parseEnabledTools(" update_rating, GRIMMORY_DELETE_AUTHORS;list_books  nonsense ");

    expect([...enabled].sort()).toEqual(["grimmory_delete_authors", "grimmory_update_rating"]);
    expect(ignored).toEqual(["list_books", "nonsense"]);
    expect(parseEnabledTools(undefined).enabled.size).toBe(0);
  });
});

describe("annotations", () => {
  it("marks exactly the read tools read-only and gives every write tool explicit hints", async () => {
    h = await createHarness({ enable: "all" });
    const tools = await listTools(h);

    expect(tools).toHaveLength(52);
    expect(tools.filter((t) => t.annotations?.readOnlyHint === true).map((t) => t.name).sort()).toEqual([...READ_ONLY].sort());
    for (const tool of tools.filter((t) => !READ_ONLY.includes(t.name))) {
      expect(tool.annotations?.readOnlyHint, tool.name).toBe(false);
      expect(typeof tool.annotations?.destructiveHint, tool.name).toBe("boolean");
      expect(typeof tool.annotations?.idempotentHint, tool.name).toBe("boolean");
    }
    for (const name of OPT_IN_TOOLS) {
      expect(tools.find((t) => t.name === name)?.annotations?.readOnlyHint, name).toBe(false);
    }
  });

  it("marks every deleting tool destructive", async () => {
    h = await createHarness({ enable: "all" });
    const tools = await listTools(h);

    for (const tool of tools.filter((t) => t.name.includes("delete"))) {
      expect(tool.annotations?.destructiveHint, tool.name).toBe(true);
    }
  });

  it("keeps the annotations stable", async () => {
    h = await createHarness({ enable: "all" });
    const tools = await listTools(h);

    const table = Object.fromEntries(
      tools.map((t) => [t.name, [t.annotations?.readOnlyHint, t.annotations?.destructiveHint, t.annotations?.idempotentHint, t.annotations?.openWorldHint]]),
    );
    expect(table).toMatchSnapshot();
  });

  it("lists a real input schema for every tool", async () => {
    h = await createHarness({ enable: "all" });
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
