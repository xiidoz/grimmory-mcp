// ============================================================================
// Book tools: requests sent to a fake Grimmory (fetch is stubbed)
// ============================================================================

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { apiError, createHarness, type BookSummary, type Harness, type ListJson } from "./helpers/fake-grimmory.js";
import { createBook, createBrowsePage, createListBook } from "./helpers/factories.js";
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
    expect(request.query.getAll("facet")).toEqual(["library:2"]);
    expect(request.query.get("query")).toBe("austen");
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
