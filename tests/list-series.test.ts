// ============================================================================
// grimmory_list_series (fetch is stubbed)
// ============================================================================

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { apiError, createHarness, json, type Harness } from "./helpers/fake-grimmory.js";

const TOOL = "grimmory_list_series";
const SERIES = "/api/v1/stats/reading/series";
const SUMMARY = `${SERIES}/summary`;

interface SeriesList {
  content: { series: string }[];
  page: { number: number; size: number; totalElements: number; totalPages: number };
  hasNext: boolean;
  totals?: object;
  omitted?: number;
  omittedNote?: string;
}

const holmes = {
  series: "Sherlock Holmes",
  state: "in-progress",
  books: 4,
  read: 2,
  reading: 0,
  intended: 3,
  completion: 0.66666,
  rating: 8.5,
  nextUnread: "The Valley of Fear",
};
const summary = { top: [], total: 9, averageCompletion: 0.412345, measured: 8, completed: 2, inProgress: 3, notStarted: 1 };

let h: Harness;

/** Grimmory's list of `total` series named "Series 0", "Series 1" and so on, ten per page. */
function manySeries(total: number, name = (index: number) => `Series ${index}`) {
  h.fake.on("GET", SERIES, ({ query }) => {
    const first = Number(query.get("page")) * 10;
    const indexes = Array.from({ length: Math.max(0, Math.min(10, total - first)) }, (_, index) => first + index);
    return json({ rows: indexes.map((index) => ({ ...holmes, series: name(index) })), matching: total });
  });
}

/** The pages asked of Grimmory, in order. */
const pages = () => h.fake.apiRequests.filter(({ path }) => path === SERIES).map(({ query }) => Number(query.get("page"))).sort((a, b) => a - b);

beforeEach(async () => {
  h = await createHarness();
  h.fake.on("GET", SUMMARY, summary);
});

afterEach(async () => {
  await h.close();
});

describe("grimmory_list_series", () => {
  it("gives one row per series, and the totals of the selection", async () => {
    const abandoned = { series: "Dull | Tales", state: "abandoned", books: 1, read: 0, reading: 0, intended: 0, completion: null, rating: null, nextUnread: null };
    h.fake.on("GET", SERIES, { rows: [holmes, abandoned], matching: 2 });

    const body = (await h.call(TOOL, {})).json();
    const markdown = (await h.call(TOOL, { response_format: "markdown" })).text;

    expect(body).toEqual({
      selection: "For all books this account can see.",
      content: [
        { series: "Sherlock Holmes", state: "in-progress", books: 4, read: 2, percentRead: 66.67, averageRating: 8.5, nextToRead: "The Valley of Fear" },
        { series: "Dull | Tales", state: "abandoned", books: 1, read: 0 },
      ],
      page: { number: 0, size: 50, totalElements: 2, totalPages: 1 },
      hasNext: false,
      totals: { series: 9, completed: 2, inProgress: 3, notStarted: 1, averagePercentRead: 41.23 },
      note: expect.stringContaining("leaves out abandoned books") as unknown,
    });
    expect(markdown).toContain("For all books this account can see.");
    expect(markdown).toContain("9 series in all: 2 completed, 3 in progress, 1 not started · on average 41.23% read");
    expect(markdown).toContain("- **Sherlock Holmes** · in-progress · 2 of 4 books read (66.67%) · average rating 8.5 · next: The Valley of Fear");
    expect(markdown).toContain("- **Dull | Tales** · abandoned · 0 of 1 book read");
  });

  it("collects five of Grimmory's pages into one, and asks only for those there are", async () => {
    manySeries(123);
    const expected: Record<number, { asked: number[]; first: string; length: number; hasNext: boolean }> = {
      0: { asked: [0, 1, 2, 3, 4], first: "Series 0", length: 50, hasNext: true },
      1: { asked: [5, 6, 7, 8, 9], first: "Series 50", length: 50, hasNext: true },
      2: { asked: [10, 11, 12], first: "Series 100", length: 23, hasNext: false },
      3: { asked: [15], first: "", length: 0, hasNext: false },
    };

    for (const [page, { asked, first, length, hasNext }] of Object.entries(expected)) {
      h.fake.requests.length = 0;
      const list = (await h.call(TOOL, { page: Number(page) })).json<SeriesList>();

      expect(pages(), page).toEqual(asked);
      expect(list.content, page).toHaveLength(length);
      expect(list.content.map(({ series }) => series), page).toEqual(list.content.map((_, index) => `Series ${Number(page) * 50 + index}`));
      expect(list.content[0]?.series ?? "", page).toBe(first);
      expect(list.page, page).toEqual({ number: Number(page), size: 50, totalElements: 123, totalPages: 3 });
      expect(list.hasNext, page).toBe(hasNext);
    }
  });

  it("gives the totals with the first page only", async () => {
    manySeries(60);

    const second = (await h.call(TOOL, { page: 1 })).json<SeriesList>();

    expect(second).not.toHaveProperty("totals");
    expect(h.fake.apiRequests.map(({ path }) => path)).not.toContain(SUMMARY);
  });

  it("finds series by name and state, in the order asked for, among the books of a selection", async () => {
    manySeries(1);
    const facet = "genre:Holmes, Sherlock (Fictitious character)--Fiction";

    const result = await h.call(TOOL, { name: " holmes ", state: "in-progress", sort: "rating", search: "doyle", facets: [facet] });

    const [list, totals] = [SERIES, SUMMARY].map((path) => h.fake.apiRequests.find((request) => request.path === path)!.query);
    expect(Object.fromEntries(list!)).toEqual({ search: "holmes", state: "in-progress", sort: "rating", page: "0", query: "doyle", facet });
    // Grimmory v3.6.0 splits a lone facet at its commas.
    expect(list!.getAll("facet")).toEqual([facet, facet]);
    expect(Object.fromEntries(totals!)).toEqual({ query: "doyle", facet });
    expect(result.json()).toMatchObject({ selection: `For the search "doyle" and the facet "${facet}".` });
  });

  it("sorts by progress by default", async () => {
    manySeries(1);

    await h.call(TOOL, {});

    expect(h.fake.apiRequests.find(({ path }) => path === SERIES)!.query.get("sort")).toBe("progress");
  });

  it("refuses an unknown state or order and an empty name before any request", async () => {
    for (const [args, message] of [
      [{ state: "reading" }, "state must be one of: in-progress, paused, not-started, completed, abandoned"],
      [{ sort: "read" }, "sort must be one of: progress, rating, books, name"],
      [{ name: " " }, "name must not be empty"],
    ] as const) {
      const result = await h.call(TOOL, args);

      expect(result.isError).toBe(true);
      expect(result.text).toContain(message);
    }
    expect(h.fake.apiRequests).toEqual([]);
  });

  it("says so when no series matches, and gives no average without any series", async () => {
    h.fake.on("GET", SERIES, { rows: [], matching: 0 });
    h.fake.on("GET", SUMMARY, { top: [], total: 0, averageCompletion: null, measured: 0, completed: 0, inProgress: 0, notStarted: 0 });

    const body = (await h.call(TOOL, { name: "nothing" })).json();
    const markdown = (await h.call(TOOL, { name: "nothing", response_format: "markdown" })).text;

    expect(body).toMatchObject({ content: [], hasNext: false, totals: { series: 0, completed: 0, inProgress: 0, notStarted: 0 } });
    expect(body).not.toHaveProperty("totals.averagePercentRead");
    expect(markdown).toContain("No series found.");
  });

  it("names how to see the series that the output limit leaves out", async () => {
    manySeries(50, (index) => `${index} ${"A very long name of a series ".repeat(30)}`);

    const list = (await h.call(TOOL, {})).json<SeriesList>();
    const markdown = (await h.call(TOOL, { response_format: "markdown" })).text;

    expect(list.content.length + list.omitted!).toBe(50);
    expect(list.omittedNote).toBe("Output limit reached: narrow the list with name, state or libraryId to see these items.");
    expect(markdown).toMatch(/more not shown \(output limit\)\. Narrow the list with name, state or libraryId to see them\.$/);
  });

  it("fails as a whole when Grimmory refuses one of the pages", async () => {
    h.fake.on("GET", SERIES, ({ query }) => (query.get("page") === "3" ? apiError(500, "Broken") : json({ rows: [holmes], matching: 50 })));

    const result = await h.call(TOOL, {});

    expect(result.isError).toBe(true);
    expect(result.text).toContain("Broken");
  });

  it("names the missing permission", async () => {
    h.fake.on("GET", SERIES, apiError(403, "Access denied"));

    const result = await h.call(TOOL, {});

    expect(result.isError).toBe(true);
    expect(result.text).toContain('This account may not see reading statistics (the "View User Reading Statistics" permission is missing)');
  });
});
