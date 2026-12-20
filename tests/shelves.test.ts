// ============================================================================
// Shelf tools: requests sent to a fake Grimmory (fetch is stubbed)
// ============================================================================

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { apiError, createHarness, type BookSummary, type Harness, type ListJson } from "./helpers/fake-grimmory.js";
import { createBrowsePage, createFacetValues, createListBook, createMagicShelves, createShelf } from "./helpers/factories.js";
import { describeRules, type MagicShelfEntry } from "../src/services/response-formatter.js";

interface ShelfListJson {
  content: { id: number; name: string }[];
  magicShelves: MagicShelfEntry[];
}

const shortReads = () => createMagicShelves().find((shelf) => shelf.name === "Short reads")!;
const detective = () => createMagicShelves().find((shelf) => shelf.name === "Detective stories")!;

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
    h.fake.on("GET", "/api/magic-shelves", []);

    const result = await h.call("grimmory_list_shelves", { response_format: "markdown" });

    expect(h.fake.apiRequests.map((request) => request.path)).toEqual(["/api/v1/shelves", "/api/magic-shelves"]);
    expect(result.text).toContain("- **Favorites** (ID 1) · 1 book");
    expect(result.text).toContain("- **Shared** (ID 4) · 1 book · public");
    expect(result.text).toContain("No magic shelves.");
    expect(result.text).not.toContain("```");
  });

  it("lists the magic shelves apart, with their rules and the book counts of the shelf facet", async () => {
    h.fake.on("GET", "/api/v1/shelves", [createShelf()]);
    h.fake.on("GET", "/api/magic-shelves", createMagicShelves());
    // Grimmory leaves out the shelves with no book.
    h.fake.on("GET", "/api/v1/books/facets/shelf", createFacetValues("shelf", [{ value: `magic:${shortReads().id}`, books: 2 }, { value: "1", books: 1 }]));

    const body = (await h.call("grimmory_list_shelves", {})).json<ShelfListJson>();
    const markdown = await h.call("grimmory_list_shelves", { response_format: "markdown" });

    expect(body.content.map((shelf) => shelf.name)).toEqual(["Favorites"]);
    expect(body.magicShelves).toEqual([
      { id: shortReads().id, name: "Short reads", isPublic: false, bookCount: 2, rules: JSON.parse(shortReads().filterJson!) as unknown },
      { id: detective().id, name: "Detective stories", isPublic: true, bookCount: 0, rules: JSON.parse(detective().filterJson!) as unknown },
    ]);
    expect(markdown.text).toContain(`- **Short reads** (magic shelf ID ${shortReads().id}) · 2 books · rules: pageCount less than 10`);
    expect(markdown.text).toContain("· public · rules: categories includes any of");
  });

  it("keeps rules it cannot read as text, and leaves out the counts when the shelf facet fails", async () => {
    h.fake.on("GET", "/api/v1/shelves", []);
    h.fake.on("GET", "/api/magic-shelves", [{ id: 9, name: "Odd", filterJson: "not json", isPublic: false }]);
    h.fake.on("GET", "/api/v1/books/facets/shelf", apiError(500, "Internal error"));

    const body = (await h.call("grimmory_list_shelves", {})).json<ShelfListJson>();

    expect(body.magicShelves).toEqual([{ id: 9, name: "Odd", isPublic: false, rules: "not json" }]);
  });
});

describe("describeRules", () => {
  it("puts a magic shelf's rules in words, with nested groups in parentheses", () => {
    expect(
      describeRules({
        type: "group",
        join: "or",
        rules: [
          { field: "pageCount", operator: "in_between", valueStart: 100, valueEnd: 300 },
          { field: "seriesName", operator: "is_empty" },
          { field: "addedOn", operator: "within_last", value: 2, valueEnd: "weeks" },
          { field: "dateFinished", operator: "this_period", value: "month" },
          {
            type: "group",
            join: "and",
            rules: [
              { field: "tags", operator: "includes_all", value: ["short", "gothic"] },
              { field: "personalRating", operator: "greater_than_equal_to", value: 8 },
            ],
          },
        ],
      }),
    ).toBe(
      'pageCount between 100 and 300 or seriesName is empty or addedOn within the last 2 weeks or dateFinished this month ' +
        'or (tags includes all of "short", "gothic" and personalRating at least 8)',
    );
    expect(describeRules({ type: "group", join: "and", rules: [] })).toBe("no rules");
  });
});

describe("grimmory_get_shelf_books", () => {
  it("lists a magic shelf's books through the shelf facet", async () => {
    h.fake.on("GET", "/api/magic-shelves", createMagicShelves());
    h.fake.on("GET", "/api/v1/books/page", createBrowsePage([createListBook()]));

    const result = await h.call("grimmory_get_shelf_books", { magicShelfId: shortReads().id, response_format: "markdown" });

    expect(result.isError).toBe(false);
    const [, books] = h.fake.apiRequests;
    expect(books!.query.getAll("facet")).toEqual([`shelf:magic:${shortReads().id}`]);
    expect(result.text).toContain('# Books on the magic shelf "Short reads"');
  });

  it("refuses a magic shelf that is neither the account's own nor public", async () => {
    h.fake.on("GET", "/api/magic-shelves", createMagicShelves());

    const result = await h.call("grimmory_get_shelf_books", { magicShelfId: 99 });

    expect(result.isError).toBe(true);
    expect(result.text).toContain("No magic shelf with ID 99 among this account's own and the public ones");
    expect(h.fake.apiRequests).toHaveLength(1);
  });

  it("takes exactly one of shelfId and magicShelfId", async () => {
    for (const args of [{}, { shelfId: 1, magicShelfId: 2 }]) {
      const result = await h.call("grimmory_get_shelf_books", args);

      expect(result.isError, JSON.stringify(args)).toBe(true);
      expect(result.text).toContain("Give shelfId or magicShelfId: exactly one of them");
    }
    expect(h.fake.apiRequests).toHaveLength(0);
  });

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
    expect(result.json<ListJson<BookSummary>>().content[0]?.title).toBe("Northanger Abbey");
  });

  it("explains a shelf that is private to another user or missing", async () => {
    h.fake.on("GET", "/api/v1/shelves/8", apiError(403, "Access denied."));

    const result = await h.call("grimmory_get_shelf_books", { shelfId: 8 });

    expect(result.isError).toBe(true);
    expect(result.text).toContain("Shelf 8 does not exist or belongs to another user");
    expect(h.fake.apiRequests).toHaveLength(1);
  });
});
