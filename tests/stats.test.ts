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

const READING = "/api/v1/stats/reading";
const LIBRARY = "/api/v1/stats/library";
const ALL_BOOKS = "For all books this account can see.";

describe("grimmory_get_stats", () => {
  it("reads the three reading distributions by default, and says that they cover all books", async () => {
    const status = { rows: [{ value: "READ", books: 3 }] };
    const rating = { rows: [{ value: 8, books: 2 }], average: 8 };
    const stopped = { rows: [] };
    h.fake.on("GET", `${READING}/distribution/status`, status);
    h.fake.on("GET", `${READING}/distribution/rating`, rating);
    h.fake.on("GET", `${READING}/distribution/stopped`, stopped);

    const body = (await h.call("grimmory_get_stats", {})).json();
    const markdown = (await h.call("grimmory_get_stats", { response_format: "markdown" })).text;

    expect(body).toEqual({ selection: ALL_BOOKS, status, rating, stopped });
    expect(h.fake.apiRequests).toHaveLength(6);
    expect(markdown).toContain(ALL_BOOKS);
    expect(markdown).toContain("| READ | 3 |");
    expect(markdown).toContain("Average: 8");
  });

  it("counts only the books of a selection, and names it", async () => {
    h.fake.on("GET", `${READING}/distribution/status`, { rows: [] });
    const facet = "genre:Holmes, Sherlock (Fictitious character)--Fiction";

    const whole = await h.call("grimmory_get_stats", { statistics: ["status"], libraryId: 2, search: "holmes", facets: [facet] });
    const lone = await h.call("grimmory_get_stats", { statistics: ["status"], facets: [facet] });

    const [first, second] = h.fake.apiRequests;
    expect(first!.query.getAll("facet")).toEqual(["library:2", facet]);
    expect(first!.query.get("query")).toBe("holmes");
    expect(whole.json<{ selection: string }>().selection).toBe(`For library 2, the search "holmes" and the facet "${facet}".`);
    // Grimmory splits a lone facet at its commas.
    expect(second!.query.getAll("facet")).toEqual([facet, facet]);
    expect(lone.json<{ selection: string }>().selection).toBe(`For the facet "${facet}".`);
  });

  it("gives the average rating per page band and per decade, in their order", async () => {
    h.fake.on("GET", `${READING}/length`, {
      rows: [
        { band: "over-1000", rating: 6, books: 1 },
        { band: "101-to-200", rating: 9, books: 1 },
        { band: "101-to-200", rating: 7, books: 2 },
      ],
    });
    h.fake.on("GET", `${READING}/decade`, {
      rows: [
        { decade: 2010, rating: 8, books: 3 },
        { decade: 1950, rating: 10, books: 1 },
        { decade: 2010, rating: 5, books: 1 },
      ],
    });

    const args = { statistics: ["length", "decade"] };
    const body = (await h.call("grimmory_get_stats", args)).json();
    const markdown = (await h.call("grimmory_get_stats", { ...args, response_format: "markdown" })).text;

    expect(body).toEqual({
      selection: ALL_BOOKS,
      length: [
        { value: "101-to-200", books: 3, averageRating: 7.67 },
        { value: "over-1000", books: 1, averageRating: 6 },
      ],
      decade: [
        { value: 1950, books: 1, averageRating: 10 },
        { value: 2010, books: 4, averageRating: 7.25 },
      ],
    });
    expect(markdown).toContain("| 101-to-200 | 3 | 7.67 |");
    expect(markdown).toContain("| 2010 | 4 | 7.25 |");
  });

  it("compares the account's ratings with the outside ratings on the 1-10 scale", async () => {
    // gapSum is the sum of the differences in stars, of which 5 are the most.
    h.fake.on("GET", `${READING}/comparison`, {
      rows: [
        { outside: 8, rating: 10, books: 2, gapSum: 1.8 },
        { outside: 8, rating: 8, books: 3, gapSum: 0.1 },
        { outside: 9, rating: 4, books: 1, gapSum: -2.4 },
      ],
    });

    const args = { statistics: ["outside"] };
    const body = (await h.call("grimmory_get_stats", args)).json();
    const markdown = (await h.call("grimmory_get_stats", { ...args, response_format: "markdown" })).text;

    expect(body).toEqual({ selection: ALL_BOOKS, outside: { books: 6, higher: 2, same: 3, lower: 1, averageDifference: -0.17 } });
    expect(markdown).toContain("Of 6 books with both ratings, this account rates 2 higher, 3 the same and 1 lower");
  });

  it("gives no average difference when no book has both ratings", async () => {
    h.fake.on("GET", `${READING}/comparison`, { rows: [] });

    const result = await h.call("grimmory_get_stats", { statistics: ["outside"] });

    expect(result.json()).toEqual({ selection: ALL_BOOKS, outside: { books: 0, higher: 0, same: 0, lower: 0 } });
  });

  it("gives the scores of the reading profile by name", async () => {
    h.fake.on("GET", `${READING}/profile`, {
      rows: [
        { profile: "dna", trait: "adventurous", score: 80 },
        { profile: "dna", trait: "patient", score: 23 },
        { profile: "habits", trait: "momentum", score: 41 },
      ],
    });

    const args = { statistics: ["profile"] };
    const body = (await h.call("grimmory_get_stats", args)).json();
    const markdown = (await h.call("grimmory_get_stats", { ...args, response_format: "markdown" })).text;

    expect(body).toEqual({ selection: ALL_BOOKS, profile: { dna: { adventurous: 80, patient: 23 }, habits: { momentum: 41 } } });
    expect(markdown).toContain("| adventurous | 80 |");
  });

  it("refuses an unknown statistic and an empty list before any request", async () => {
    for (const statistics of [["streaks"], []]) {
      const result = await h.call("grimmory_get_stats", { statistics });
      expect(result.isError).toBe(true);
      expect(result.text).toContain("status, rating, stopped, length, decade, outside, profile");
    }
    expect(h.fake.requests).toHaveLength(0);
  });

  it("explains a missing statistics permission", async () => {
    h.fake.on("GET", /^\/api\/v1\/stats\//, () => apiError(403, "Access denied."));

    const result = await h.call("grimmory_get_stats", {});

    expect(result.isError).toBe(true);
    expect(result.text).toContain("View User Reading Statistics");
  });
});

describe("grimmory_get_library_stats", () => {
  const top = (name: string) => ({
    rows: [
      {
        name,
        books: 5,
        statuses: [
          { status: "UNSET", books: 3 },
          { status: "READ", books: 2 },
        ],
        rating: 7.456,
      },
      { name: `${name} II`, books: 1, statuses: [{ status: "READING", books: 1 }], rating: null },
    ],
  });
  const ranked = (name: string) => [
    { name, books: 5, read: 2, averageRating: 7.46 },
    { name: `${name} II`, books: 1, read: 0 },
  ];

  beforeEach(() => {
    h.fake.on("GET", `${LIBRARY}/distribution/format`, { rows: [{ value: "EPUB", books: 5 }, { value: "PDF", books: 1 }] });
    h.fake.on("GET", `${LIBRARY}/distribution/language`, { rows: [{ value: "en", books: 4 }, { value: null, books: 1 }], other: 2 });
    h.fake.on("GET", `${LIBRARY}/distribution/metadata_score`, {
      rows: [{ value: "poor", books: 4 }, { value: null, books: 1 }, { value: "excellent", books: 2 }],
      average: 54.59976132710775,
    });
    h.fake.on("GET", `${LIBRARY}/distribution/page_band`, {
      rows: [{ value: null, books: 4 }, { value: "over-1000", books: 2 }, { value: "up-to-100", books: 1 }],
    });
    h.fake.on("GET", `${LIBRARY}/distribution/publication_year`, {
      rows: [{ value: 1843, books: 2 }, { value: 2010, books: 1 }, { value: 2019, books: 3 }, { value: null, books: 1 }],
    });
    for (const kind of ["author", "genre", "series", "publisher", "tag", "mood"]) h.fake.on("GET", `${LIBRARY}/top/${kind}`, top(kind));
  });

  it("gives what the library holds, with the top authors, genres and series by books", async () => {
    const body = (await h.call("grimmory_get_library_stats", {})).json();

    expect(body).toEqual({
      selection: ALL_BOOKS,
      distributions: {
        format: { rows: [{ value: "EPUB", books: 5 }, { value: "PDF", books: 1 }] },
        language: { rows: [{ value: "en", books: 4 }, { value: null, books: 1 }], other: 2 },
        metadataScore: {
          rows: [{ value: "excellent", books: 2 }, { value: "poor", books: 4 }, { value: null, books: 1 }],
          average: 54.6,
        },
        pages: { rows: [{ value: "up-to-100", books: 1 }, { value: "over-1000", books: 2 }, { value: null, books: 4 }] },
        publicationDecade: { rows: [{ value: 1840, books: 2 }, { value: 2010, books: 4 }, { value: null, books: 1 }] },
      },
      rankedBy: "books",
      top: { author: ranked("author"), genre: ranked("genre"), series: ranked("series") },
    });
    expect(h.fake.apiRequests).toHaveLength(8);
  });

  it("ranks the lists asked for, once each, for the books of the selection", async () => {
    const args = { top: ["mood", "publisher", "mood"], by: "rating", libraryId: 2 };
    const body = (await h.call("grimmory_get_library_stats", args)).json<{ selection: string; rankedBy: string; top: object }>();

    expect(body.selection).toBe("For library 2.");
    expect(body.rankedBy).toBe("rating");
    expect(Object.keys(body.top)).toEqual(["mood", "publisher"]);
    const rankings = h.fake.apiRequests.filter((request) => request.path.includes("/top/"));
    expect(rankings.map((request) => [request.path, request.query.get("by")])).toEqual([
      [`${LIBRARY}/top/mood`, "rating"],
      [`${LIBRARY}/top/publisher`, "rating"],
    ]);
    for (const request of h.fake.apiRequests) expect(request.query.getAll("facet"), request.path).toEqual(["library:2", "library:2"]);
  });

  it("leaves the rankings out when none is asked for", async () => {
    const body = (await h.call("grimmory_get_library_stats", { top: [] })).json<object>();

    expect(Object.keys(body)).toEqual(["selection", "distributions"]);
    expect(h.fake.apiRequests).toHaveLength(5);
  });

  it("shows the same in Markdown", async () => {
    h.fake.on("GET", `${LIBRARY}/top/genre`, { rows: [] });
    h.fake.on("GET", `${LIBRARY}/top/author`, { rows: [...top("author").rows, { name: "Either | Or", books: 1, statuses: [], rating: null }] });

    const { text } = await h.call("grimmory_get_library_stats", { top: ["author", "genre"], by: "read", response_format: "markdown" });

    expect(text).toContain(ALL_BOOKS);
    expect(text).toContain("| en | 4 |\n| none | 1 |\n| other | 2 |");
    expect(text).toContain("Average: 54.6");
    expect(text).toContain("## Top authors by books read");
    expect(text).toContain("| author | 5 | 2 | 7.46 |\n| author II | 1 | 0 | - |\n| Either \\| Or | 1 | 0 | - |");
    expect(text).toContain("## Top genres by books read\n\nNo data.");
  });

  it("explains a missing statistics permission", async () => {
    h.fake.on("GET", `${LIBRARY}/distribution/language`, () => apiError(403, "Access denied."));

    const result = await h.call("grimmory_get_library_stats", {});

    expect(result.isError).toBe(true);
    expect(result.text).toContain("View Library Statistics");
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
