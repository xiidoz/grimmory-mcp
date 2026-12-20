// ============================================================================
// Book tools: requests sent to a fake Grimmory (fetch is stubbed)
// ============================================================================

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { apiError, createHarness, type BookSummary, type Harness, type ListJson } from "./helpers/fake-grimmory.js";
import { createBook, createBrowsePage, createFacets, createFacetValues, createListBook } from "./helpers/factories.js";
import type { Book } from "../src/types.js";

let h: Harness;

beforeEach(async () => {
  h = await createHarness();
});

afterEach(async () => {
  await h.close();
});

describe("grimmory_list_books", () => {
  it("uses the browse endpoint and always sends a sort", async () => {
    h.fake.on("GET", "/api/v1/books/page", createBrowsePage([createListBook()]));

    const result = await h.call("grimmory_list_books", {});

    expect(result.isError).toBe(false);
    const request = h.fake.single();
    expect(request.method).toBe("GET");
    expect(request.path).toBe("/api/v1/books/page");
    expect(Object.fromEntries(request.query)).toEqual({ page: "0", size: "20", sort: "title" });
  });

  it("maps library, search, paging and descending sort to Grimmory's parameters", async () => {
    h.fake.on("GET", "/api/v1/books/page", createBrowsePage([createListBook()], { number: 1, size: 10, totalElements: 25 }));

    const result = await h.call("grimmory_list_books", {
      libraryId: 2,
      facets: ["+genre:Satire", "-read_status:READ"],
      search: "austen",
      sort: "addedOn",
      dir: "desc",
      page: 1,
      size: 10,
    });

    expect(result.isError).toBe(false);
    const request = h.fake.single();
    expect(request.query.get("page")).toBe("1");
    expect(request.query.get("size")).toBe("10");
    expect(request.query.get("sort")).toBe("-addedOn");
    expect(request.query.getAll("facet")).toEqual(["library:2", "+genre:Satire", "-read_status:READ"]);
    expect(request.query.get("query")).toBe("austen");
  });

  it("sends a lone facet twice, so that Grimmory does not split its value at the commas", async () => {
    h.fake.on("GET", "/api/v1/books/page", createBrowsePage([createListBook()]));
    const facet = "genre:Holmes, Sherlock (Fictitious character)--Fiction";

    const result = await h.call("grimmory_list_books", { facets: [facet] });

    expect(result.isError).toBe(false);
    expect(h.fake.single().query.getAll("facet")).toEqual([facet, facet]);
  });

  it("refuses a facet that is not key:value, or whose key Grimmory does not know", async () => {
    const shape = await h.call("grimmory_list_books", { facets: ["Austen"] });
    const key = await h.call("grimmory_list_books", { facets: ["writer:Austen"] });

    expect(shape.isError).toBe(true);
    expect(shape.text).toContain('Each facet must be "key:value"');
    expect(key.isError).toBe(true);
    expect(key.text).toContain("A facet's key must be one of: author, genre,");
    expect(h.fake.apiRequests).toHaveLength(0);
  });

  it("passes on Grimmory's refusal of a facet value", async () => {
    h.fake.on("GET", "/api/v1/books/page", apiError(400, "Invalid pageCount values: many. Expected a number, min..max, min..*, *..max, or min..<max to exclude max."));

    const result = await h.call("grimmory_list_books", { facets: ["page_count:many"] });

    expect(result.isError).toBe(true);
    expect(result.text).toContain("Invalid pageCount values: many.");
  });

  it("lists each series as one item, with the IDs of its books", async () => {
    const listed = createBrowsePage([createListBook({ id: 3, seriesBookIds: [3, 4, 5] }), createListBook({ id: 6 })]);
    h.fake.on("GET", "/api/v1/books/page", { ...listed, page: { ...listed.page, totalMembers: 4 } });

    const body = (await h.call("grimmory_list_books", { collapseSeries: true })).json<ListJson<BookSummary>>();
    const markdown = await h.call("grimmory_list_books", { collapseSeries: true, response_format: "markdown" });

    expect(h.fake.apiRequests[0]!.query.get("collapse_series")).toBe("true");
    expect(body.page).toMatchObject({ totalElements: 2, totalBooks: 4 });
    expect(body.content[0]).toMatchObject({ id: 3, seriesBookIds: [3, 4, 5] });
    expect(markdown.text).toContain("Each series is one item: 2 items hold 4 books.");
    expect(markdown.text).toContain("stands for 3 books: IDs 3, 4, 5");
  });

  it("returns compact summaries with paging facts", async () => {
    h.fake.on("GET", "/api/v1/books/page", createBrowsePage([createListBook()], { number: 0, size: 1, totalElements: 3 }));

    const body = (await h.call("grimmory_list_books", { size: 1 })).json<ListJson<BookSummary>>();

    expect(body.content).toEqual([
      expect.objectContaining({ id: 4, title: "Northanger Abbey", authors: ["Jane Austen"] }),
    ]);
    expect(body.page).toEqual({ number: 0, size: 1, totalElements: 3, totalPages: 3 });
    expect(body.hasNext).toBe(true);
  });

  it("renders markdown without throwing on Grimmory's page shape", async () => {
    h.fake.on("GET", "/api/v1/books/page", createBrowsePage([createListBook({ personalRating: 8 })]));

    const result = await h.call("grimmory_list_books", { response_format: "markdown" });

    expect(result.isError).toBe(false);
    expect(result.text).toContain("**Northanger Abbey** by Jane Austen (ID 4");
    expect(result.text).toContain("8/10");
  });

  it("refuses the sort key id, which Grimmory rejects", async () => {
    const result = await h.call("grimmory_list_books", { sort: "id" });

    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/^Input validation error/);
    expect(result.text).toContain("sort must be one of:");
    expect(h.fake.apiRequests).toHaveLength(0);
  });

  it("refuses page sizes over 100", async () => {
    const result = await h.call("grimmory_list_books", { size: 101 });

    expect(result.isError).toBe(true);
    expect(h.fake.apiRequests).toHaveLength(0);
  });
});

describe("grimmory_list_facets", () => {
  interface FacetsJson {
    facets: { key: string; title: string; hasValues: boolean }[];
    selection?: string;
  }
  interface FacetValuesJson {
    content: { value: string; books: number; selected?: true }[];
    facet: string;
    range?: { min: number; max: number };
    page?: { number: number; size: number; hasNext: boolean };
    selection?: string;
  }

  it("names the facets for the same selection as grimmory_list_books", async () => {
    h.fake.on("GET", "/api/v1/books/facets", createFacets());
    const args = { libraryId: 2, search: "holmes", facets: ["-read_status:READ"] };

    const body = (await h.call("grimmory_list_facets", args)).json<FacetsJson>();
    const markdown = await h.call("grimmory_list_facets", { ...args, response_format: "markdown" });

    const request = h.fake.apiRequests[0]!;
    expect(request.query.getAll("facet")).toEqual(["library:2", "-read_status:READ"]);
    expect(request.query.get("query")).toBe("holmes");
    expect(body.facets.map((facet) => facet.key)).not.toContain("sort");
    expect(body.facets).toContainEqual({ key: "author", title: "Authors", hasValues: true });
    expect(body.facets.some((facet) => !facet.hasValues)).toBe(true);
    expect(body.selection).toBe('For library 2, the search "holmes" and the facet "-read_status:READ".');
    expect(markdown.text).toContain("- author: Authors");
    expect(markdown.text).toMatch(/No value for: [a-z_]+/);
  });

  it("lists one facet's values a page at a time, and marks the ones selected", async () => {
    h.fake.on(
      "GET",
      "/api/v1/books/facets/series",
      createFacetValues("series", [{ value: "Sherlock Holmes", books: 3, selected: true }, { value: "Little Nemo in Slumberland", books: 1 }], { next: true }),
    );
    const args = { facet: "series", valueSearch: "l", page: 1, size: 2, facets: ["series:Sherlock Holmes"] };

    const body = (await h.call("grimmory_list_facets", args)).json<FacetValuesJson>();
    const markdown = await h.call("grimmory_list_facets", { ...args, response_format: "markdown" });

    const request = h.fake.apiRequests[0]!;
    expect(Object.fromEntries(request.query)).toMatchObject({ page: "1", size: "2", search: "l" });
    expect(body.content).toEqual([
      { value: "Sherlock Holmes", books: 3, selected: true },
      { value: "Little Nemo in Slumberland", books: 1 },
    ]);
    expect(body.page).toEqual({ number: 1, size: 2, hasNext: true });
    expect(markdown.text).toContain("- Sherlock Holmes: 3 books (selected)");
    expect(markdown.text).toMatch(/^- Little Nemo in Slumberland: 1 book$/m);
    expect(markdown.text).toContain("Page 2 · next page: 2");
  });

  it("lists the values of the other facets whole, and the range of a number facet", async () => {
    h.fake.on("GET", "/api/v1/books/facets/page_count", createFacetValues("page_count", [], { range: { min: 1, max: 300 } }));

    const body = (await h.call("grimmory_list_facets", { facet: "page_count" })).json<FacetValuesJson>();
    const markdown = await h.call("grimmory_list_facets", { facet: "page_count", response_format: "markdown" });

    const query = h.fake.apiRequests[0]!.query;
    expect([...query.keys()]).toEqual([]);
    expect(body).toMatchObject({ facet: "page_count", content: [], range: { min: 1, max: 300 } });
    expect(body.page).toBeUndefined();
    expect(markdown.text).toContain("Values from 1 to 300");
    expect(markdown.text).toContain('Select a range of values, such as "page_count:1..300".');
  });

  it("refuses valueSearch for a facet whose values Grimmory does not search", async () => {
    const result = await h.call("grimmory_list_facets", { facet: "read_status", valueSearch: "read" });

    expect(result.isError).toBe(true);
    expect(result.text).toContain("valueSearch works only with the facets author, genre,");
    expect(h.fake.apiRequests).toHaveLength(0);
  });
});

describe("grimmory_get_book", () => {
  it("asks for the description", async () => {
    h.fake.on("GET", "/api/v1/books/1", createBook());

    const result = await h.call("grimmory_get_book", { bookId: 1 });

    expect(result.isError).toBe(false);
    const request = h.fake.single();
    expect(request.path).toBe("/api/v1/books/1");
    expect(request.query.get("withDescription")).toBe("true");
    expect(result.json<Book>().metadata?.title).toBe("Pride and Prejudice");
  });

  it("shows each file with its folder in the library", async () => {
    const book = createBook();
    h.fake.on("GET", "/api/v1/books/1", { ...book, primaryFile: { ...book.primaryFile!, fileSubPath: "Jane Austen" } });

    const result = await h.call("grimmory_get_book", { bookId: 1, response_format: "markdown" });

    expect(result.text).toContain("EPUB, Jane Austen/Pride and Prejudice.epub, 794 KB");
  });

  it("accepts a numeric string ID", async () => {
    h.fake.on("GET", "/api/v1/books/42", createBook({ id: 42 }));

    const result = await h.call("grimmory_get_book", { bookId: "42" });

    expect(result.isError).toBe(false);
    expect(h.fake.single().path).toBe("/api/v1/books/42");
  });

  it("takes the title from the metadata and falls back to the file name", async () => {
    h.fake.on("GET", "/api/v1/books/1", createBook({ metadata: { authors: ["Jane Austen"] } }));

    const result = await h.call("grimmory_get_book", { bookId: 1, response_format: "markdown" });

    expect(result.text.split("\n")[0]).toBe("# Pride and Prejudice.epub");
  });

  it("shows personal ratings on Grimmory's 1-10 scale", async () => {
    h.fake.on("GET", "/api/v1/books/1", createBook({ personalRating: 9 }));

    const result = await h.call("grimmory_get_book", { bookId: 1, response_format: "markdown" });

    expect(result.isError).toBe(false);
    expect(result.text).toContain("★★★★★★★★★☆ 9/10");
    expect(result.text).toContain("may today be one of");
  });

  it("reports a missing book", async () => {
    h.fake.on("GET", "/api/v1/books/9", apiError(404, "Book not found with ID: 9"));

    const result = await h.call("grimmory_get_book", { bookId: 9 });

    expect(result.isError).toBe(true);
    expect(result.text).toContain("No book with ID 9");
  });
});
