// ============================================================================
// Shelf tools: requests sent to a fake Grimmory (fetch is stubbed)
// ============================================================================

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { apiError, createHarness, type BookSummary, type Harness, type ListJson } from "./helpers/fake-grimmory.js";
import { createBrowsePage, createListBook, createShelf } from "./helpers/factories.js";

let h: Harness;

beforeEach(async () => {
  h = await createHarness();
});

afterEach(async () => {
  await h.close();
});

describe("grimmory_list_shelves", () => {
  it("reads the plain array and renders shelves in markdown", async () => {
    h.fake.on("GET", "/api/v1/shelves", [createShelf(), createShelf({ id: 4, name: "Shared", publicShelf: true })]);

    const result = await h.call("grimmory_list_shelves", { response_format: "markdown" });

    expect(h.fake.single().path).toBe("/api/v1/shelves");
    expect(result.text).toContain("- **To read** (ID 3) · 2 book(s)");
    expect(result.text).toContain("- **Shared** (ID 4) · 2 book(s) · public");
    expect(result.text).not.toContain("```");
  });
});

describe("grimmory_get_shelf_books", () => {
  it("checks the shelf, then lists its books through the browse endpoint with the shelf facet", async () => {
    h.fake.on("GET", "/api/v1/shelves/3", createShelf());
    h.fake.on("GET", "/api/v1/books/page", createBrowsePage([createListBook()]));

    const result = await h.call("grimmory_get_shelf_books", { shelfId: 3, sort: "seriesNumber", size: 50 });

    expect(result.isError).toBe(false);
    const [shelf, books] = h.fake.apiRequests;
    expect(shelf!.path).toBe("/api/v1/shelves/3");
    expect(books!.path).toBe("/api/v1/books/page");
    expect(books!.query.getAll("facet")).toEqual(["shelf:3"]);
    expect(books!.query.get("sort")).toBe("seriesNumber");
    expect(books!.query.get("size")).toBe("50");
    expect(result.json<ListJson<BookSummary>>().content[0]?.title).toBe("Pride and Prejudice");
  });

  it("explains a shelf that is private to another user or missing", async () => {
    h.fake.on("GET", "/api/v1/shelves/8", apiError(403, "Access denied."));

    const result = await h.call("grimmory_get_shelf_books", { shelfId: 8 });

    expect(result.isError).toBe(true);
    expect(result.text).toContain("Shelf 8 does not exist or belongs to another user");
    expect(h.fake.apiRequests).toHaveLength(1);
  });
});
