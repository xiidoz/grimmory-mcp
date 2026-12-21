// ============================================================================
// Output schemas: strict about the server's own fields, lenient about Grimmory's objects
// ============================================================================

import { describe, expect, it } from "vitest";
import {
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
    expect(ListBooksOutputSchema.safeParse({ content: [{ id: 7, title: "Emma", fileType: "EPUB", newField: 1 }] }).success).toBe(true);
    expect(GetStatsOutputSchema.safeParse({
      status: { rows: [{ value: null, books: 3, share: 0.5 }], average: null },
      rating: { rows: [] },
      stopped: { rows: [{ value: 40, books: 1 }] },
    }).success).toBe(true);
  });

  it("allow no field that the server does not write, and no missing one", () => {
    expect(ListBooksOutputSchema.safeParse({ content: [], extra: 1 }).success).toBe(false);
    expect(ListBooksOutputSchema.safeParse({ page: { number: 0, size: 20, totalElements: 0, totalPages: 0 } }).success).toBe(false);
    expect(DeleteNoteOutputSchema.safeParse({ message: "Deleted note 7.", noteId: 7, extra: 1 }).success).toBe(false);
    expect(GetStatsOutputSchema.safeParse({ status: { rows: [] }, rating: { rows: [] } }).success).toBe(false);
  });

  it("take either answer of a tool that has two", () => {
    expect(ListFacetsOutputSchema.safeParse({ facets: [{ key: "language", title: "Language", hasValues: true }] }).success).toBe(true);
    expect(ListFacetsOutputSchema.safeParse({ content: [{ value: "en", books: 3 }], facet: "language" }).success).toBe(true);
    expect(ListFacetsOutputSchema.safeParse({ content: [], facets: [] }).success).toBe(false);
  });
});
