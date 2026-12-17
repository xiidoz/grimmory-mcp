// ============================================================================
// Statistics, recommendation and notebook tools (fetch is stubbed)
// ============================================================================

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { apiError, createHarness, type BookSummary, type Harness, type ListJson } from "./helpers/fake-grimmory.js";
import { createListBook, createNotebookEntry, createPagedModel } from "./helpers/factories.js";
import type { NotebookEntry } from "../src/types.js";

let h: Harness;

beforeEach(async () => {
  h = await createHarness();
});

afterEach(async () => {
  await h.close();
});

describe("grimmory_get_stats", () => {
  it("reads the three reading distributions", async () => {
    h.fake.on("GET", "/api/v1/stats/reading/distribution/status", { rows: [{ value: "READ", books: 3 }] });
    h.fake.on("GET", "/api/v1/stats/reading/distribution/rating", { rows: [{ value: "8", books: 2 }], average: 8 });
    h.fake.on("GET", "/api/v1/stats/reading/distribution/stopped", { rows: [] });

    const result = await h.call("grimmory_get_stats", { response_format: "markdown" });

    expect(h.fake.apiRequests.map((r) => r.path).sort()).toEqual([
      "/api/v1/stats/reading/distribution/rating",
      "/api/v1/stats/reading/distribution/status",
      "/api/v1/stats/reading/distribution/stopped",
    ]);
    expect(result.text).toContain("| READ | 3 |");
    expect(result.text).toContain("Average: 8");
  });

  it("explains a missing statistics permission", async () => {
    h.fake.on("GET", /^\/api\/v1\/stats\//, () => apiError(403, "Access denied."));

    const result = await h.call("grimmory_get_stats", {});

    expect(result.isError).toBe(true);
    expect(result.text).toContain("View User Reading Statistics");
  });
});

describe("similar books", () => {
  it("asks Grimmory for 25 and returns the number asked for", async () => {
    const books = Array.from({ length: 25 }, (_, i) => createListBook({ id: i + 2 }));
    h.fake.on("GET", "/api/v1/books/1/recommendations", books);

    const result = await h.call("grimmory_get_similar_books", { bookId: 1, limit: 3 });

    expect(h.fake.single().query.get("limit")).toBe("25");
    expect(result.json<ListJson<BookSummary>>().content.map((b) => b.id)).toEqual([2, 3, 4]);
  });

  it("keeps the old name working", async () => {
    h.fake.on("GET", "/api/v1/books/1/recommendations", []);

    const result = await h.call("grimmory_get_recommendations", { bookId: 1 });

    expect(result.isError).toBe(false);
  });
});

describe("grimmory_get_notebook", () => {
  it("sends all three entry types unless told otherwise", async () => {
    h.fake.on("GET", "/api/v1/notebook", createPagedModel([createNotebookEntry()]));

    const result = await h.call("grimmory_get_notebook", {});

    const request = h.fake.single();
    expect(request.query.getAll("types")).toEqual(["HIGHLIGHT", "NOTE", "BOOKMARK"]);
    expect(request.query.get("sort")).toBe("desc");
    expect(request.query.get("page")).toBe("0");
    expect(result.json<ListJson<NotebookEntry>>().content[0]?.text).toBe("It is a truth universally acknowledged");
  });

  it("filters by book, type and search text", async () => {
    h.fake.on("GET", "/api/v1/notebook", createPagedModel([]));

    await h.call("grimmory_get_notebook", { bookId: 1, types: ["NOTE"], search: "truth", dir: "asc" });

    const request = h.fake.single();
    expect(request.query.getAll("types")).toEqual(["NOTE"]);
    expect(request.query.get("bookId")).toBe("1");
    expect(request.query.get("search")).toBe("truth");
    expect(request.query.get("sort")).toBe("asc");
  });
});
