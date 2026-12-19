// ============================================================================
// Note tools: requests sent to a fake Grimmory (fetch is stubbed)
// ============================================================================

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { apiError, createHarness, empty, type Harness } from "./helpers/fake-grimmory.js";
import { createBook, createNote } from "./helpers/factories.js";

let h: Harness;

beforeEach(async () => {
  h = await createHarness();
});

afterEach(async () => {
  await h.close();
});

describe("grimmory_list_notes", () => {
  it("reads the plain array for a book", async () => {
    h.fake.on("GET", "/api/v1/book-notes/book/1", [createNote(), createNote({ id: 6, title: null })]);

    const result = await h.call("grimmory_list_notes", { bookId: 1, response_format: "markdown" });

    expect(h.fake.single().path).toBe("/api/v1/book-notes/book/1");
    expect(result.text).toContain("## Opening\n");
    expect(result.text).toContain("## Untitled note");
    expect(result.text).not.toContain("null");
  });

  it("refuses paging inputs the endpoint does not have", async () => {
    const result = await h.call("grimmory_list_notes", { bookId: 1, page: 0 });

    expect(result.isError).toBe(true);
  });
});

describe("grimmory_create_note", () => {
  it("reads the book, then posts bookId, content and title", async () => {
    h.fake.on("GET", "/api/v1/books/1", createBook());
    h.fake.on("POST", "/api/v1/book-notes", createNote());

    const result = await h.call("grimmory_create_note", { bookId: "1", content: "A truth.", title: "Opening line" });

    expect(result.isError).toBe(false);
    expect(h.fake.apiRequests.map((r) => `${r.method} ${r.path}`)).toEqual(["GET /api/v1/books/1", "POST /api/v1/book-notes"]);
    expect(h.fake.find("POST", "/api/v1/book-notes")!.body).toEqual({ bookId: 1, content: "A truth.", title: "Opening line" });
  });
});

describe("grimmory_delete_note", () => {
  it("deletes by note ID alone", async () => {
    h.fake.on("DELETE", "/api/v1/book-notes/5", () => empty(204));

    const result = await h.call("grimmory_delete_note", { noteId: 5 });

    expect(result.isError).toBe(false);
    expect(h.fake.single().path).toBe("/api/v1/book-notes/5");
  });
});

describe("grimmory_list_notes on a book without notes", () => {
  it("tells an unknown book from a book without notes", async () => {
    h.fake.on("GET", "/api/v1/book-notes/book/99", []);
    h.fake.on("GET", "/api/v1/books/99", apiError(404, "Book not found with ID: 99"));

    const result = await h.call("grimmory_list_notes", { bookId: 99 });

    expect(result.isError).toBe(true);
    expect(result.text).toContain("No book with ID 99");
  });
});
