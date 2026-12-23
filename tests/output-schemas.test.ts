// ============================================================================
// Output schemas: strict about the server's own fields, lenient about Grimmory's objects
// ============================================================================

import { describe, expect, it } from "vitest";
import {
  DeleteAuthorsOutputSchema,
  DeleteNoteOutputSchema,
  GetBookOutputSchema,
  GetStatsOutputSchema,
  ListBooksOutputSchema,
  ListFacetsOutputSchema,
} from "../src/schemas/output.js";

describe("output schemas", () => {
  it("allow the fields that Grimmory adds to its objects, and null where Grimmory may send it", () => {
    const book = { id: 7, metadata: { title: null, authors: ["Jane Austen"], someNewField: 1 }, primaryFile: null, newField: true };

    expect(GetBookOutputSchema.safeParse(book).success).toBe(true);
    const page = { number: 0, size: 20, totalElements: 1, totalPages: 1 };
    const books = { content: [{ id: 7, title: "Emma", fileType: "EPUB", newField: 1 }], page, hasNext: false };
    expect(ListBooksOutputSchema.safeParse(books).success).toBe(true);
    expect(GetStatsOutputSchema.safeParse({
      selection: "For all books this account can see.",
      status: { rows: [{ value: null, books: 3, share: 0.5 }], average: null },
      rating: { rows: [] },
      stopped: { rows: [{ value: 40, books: 1 }] },
    }).success).toBe(true);
  });

  it("allow no field that the server does not write, and no missing one", () => {
    const page = { number: 0, size: 20, totalElements: 0, totalPages: 0 };
    expect(ListBooksOutputSchema.safeParse({ content: [], page, hasNext: false, extra: 1 }).success).toBe(false);
    expect(ListBooksOutputSchema.safeParse({ page, hasNext: false }).success).toBe(false);
    expect(ListBooksOutputSchema.safeParse({ content: [] }).success).toBe(false);
    expect(DeleteNoteOutputSchema.safeParse({ message: "Deleted note 7.", noteId: 7, extra: 1 }).success).toBe(false);
    expect(GetStatsOutputSchema.safeParse({ status: { rows: [] } }).success).toBe(false);
  });

  it("take either answer of a tool that has two", () => {
    expect(ListFacetsOutputSchema.safeParse({ facets: [{ key: "language", title: "Language", hasValues: true }] }).success).toBe(true);
    expect(ListFacetsOutputSchema.safeParse({ content: [{ value: "en", books: 3 }], facet: "language" }).success).toBe(true);
    expect(ListFacetsOutputSchema.safeParse({ content: [], facets: [] }).success).toBe(false);

    const preview = {
      changed: false,
      preview: "This would delete 2 authors.",
      items: ["Jane Austen (7)", "Emily Bronte (8)"],
      confirm: "token",
      expires: "2026-12-21T12:00:00.000Z",
      next: "To make the change, call grimmory_delete_authors again.",
    };
    expect(DeleteAuthorsOutputSchema.safeParse(preview).success).toBe(true);
    expect(DeleteAuthorsOutputSchema.safeParse({ message: "Deleted 2 author(s).", authorIds: [7, 8] }).success).toBe(true);
    expect(DeleteAuthorsOutputSchema.safeParse({ ...preview, changed: true }).success).toBe(false);
  });
});
