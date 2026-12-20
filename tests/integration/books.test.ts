// ============================================================================
// Book tools against a real Grimmory, as integration/run.mjs starts and seeds it
// ============================================================================

import { afterAll, describe, expect, it } from "vitest";
import { READING } from "../../integration/seed.js";
import { BOOK_FACET_KEYS, SINCE_GRIMMORY_3_7 } from "../../src/enums.js";
import { accounts, bookId, grimmoryAtLeast, readManifest, readSeed, storedMetadata, type AccountName } from "./helpers.js";

interface BookListJson {
  content: {
    id: number;
    title: string;
    library: { name: string };
    readStatus?: string;
    personalRating?: number;
    progressPercent?: number;
  }[];
  page: { totalElements: number };
}

interface FacetsJson {
  facets: { key: string; title: string; hasValues: boolean }[];
}

interface FacetValuesJson {
  content: { value: string; books: number; selected?: true }[];
  facet: string;
  range?: { min: number; max: number };
  page?: { number: number; size: number; hasNext: boolean };
}

/** A genre of the Sherlock Holmes books: a value with a comma. */
const HOLMES_GENRE = "Holmes, Sherlock (Fictitious character)--Fiction";

const reading = () => readManifest().books.filter((book) => book.file.startsWith("Reading/"));
const holmes = () => reading().filter((book) => book.metadata.seriesName === "Sherlock Holmes");
const titles = (books: { metadata: { title?: unknown } }[]) => books.map((book) => String(book.metadata.title)).sort();

const as = accounts();
afterAll(() => as.close());

async function listBooks(account: AccountName, args: Record<string, unknown> = {}) {
  const result = await as.call(account, "grimmory_list_books", { size: 100, ...args });
  expect(result.isError, result.text).toBe(false);
  return result.json<BookListJson>();
}

async function listFacets<T>(account: AccountName, args: Record<string, unknown> = {}) {
  const result = await as.call(account, "grimmory_list_facets", args);
  expect(result.isError, result.text).toBe(false);
  return result.json<T>();
}

describe("grimmory_get_book", () => {
  it("returns the metadata Grimmory stored for every book of the test set", async () => {
    for (const book of readManifest().books) {
      const result = await as.call("admin", "grimmory_get_book", { bookId: bookId(book.file) });

      expect(result.isError, result.text).toBe(false);
      const { metadata } = result.json<{ metadata: Record<string, unknown> }>();
      expect(storedMetadata(metadata), book.file).toEqual(book.metadata);
    }
  });

  it("refuses a book outside the account's libraries", async () => {
    const result = await as.call("outsider", "grimmory_get_book", { bookId: bookId("Reading/Pride and Prejudice.epub") });

    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/not authorized to access this book/);
  });
});

describe("grimmory_list_books", () => {
  it("lists every book to the administrator and only the books of their libraries to others", async () => {
    const books = readManifest().books;
    const inLibrary = (name: string) => books.filter((book) => book.file.startsWith(`${name}/`)).length;

    expect((await listBooks("admin")).page.totalElements).toBe(books.length);
    const reader = await listBooks("reader");
    expect(reader.page.totalElements).toBe(inLibrary("Reading"));
    expect(new Set(reader.content.map((book) => book.library.name))).toEqual(new Set(["Reading"]));
    expect((await listBooks("outsider")).page.totalElements).toBe(inLibrary("Workbench"));
  });

  it("finds books by their series", async () => {
    const holmes = readManifest()
      .books.filter((book) => book.file.startsWith("Reading/") && book.metadata.seriesName === "Sherlock Holmes")
      .map((book) => book.metadata.title);

    const found = await listBooks("reader", { search: "Sherlock" });

    expect(found.content.map((book) => book.title).sort()).toEqual(holmes.sort());
  });

  it("shows each account its own read status, rating and progress", async () => {
    const reader = READING.reader!;
    const listed = new Map((await listBooks("reader")).content.map((book) => [book.id, book]));
    const ofEditor = new Map((await listBooks("editor")).content.map((book) => [book.id, book]));

    for (const [file, status] of reader.status ?? []) {
      expect(listed.get(bookId(`Reading/${file}`))?.readStatus, file).toBe(status);
      expect(ofEditor.get(bookId(`Reading/${file}`))?.readStatus ?? "UNSET", file).toBe("UNSET");
    }
    for (const [file, rating] of reader.rating ?? []) {
      expect(listed.get(bookId(`Reading/${file}`))?.personalRating, file).toBe(rating);
    }
    for (const [file, percent] of reader.progress ?? []) {
      expect(listed.get(bookId(`Reading/${file}`))?.progressPercent, file).toBe(percent);
    }
  });
});

describe("grimmory_list_books with facets", () => {
  it("selects books by a facet, also by a value with a comma", async () => {
    const found = await listBooks("reader", { facets: [`genre:${HOLMES_GENRE}`] });

    expect(found.content.map((book) => book.title).sort()).toEqual(titles(holmes()));
  });

  it("requires the values marked with + and leaves out those marked with -", async () => {
    const isHound = (book: { file: string }) => book.file.endsWith("The Hound of the Baskervilles.epub");
    const hound = holmes().filter(isHound);

    const both = await listBooks("reader", { facets: ["+genre:Detective and mystery stories", "+genre:Dogs--Fiction"] });
    const unread = await listBooks("reader", { facets: ["author:Arthur Conan Doyle", "-read_status:READING"] });

    expect(both.content.map((book) => book.title)).toEqual(titles(hound));
    expect(unread.content.map((book) => book.title).sort()).toEqual(titles(holmes().filter((book) => !isHound(book))));
  });

  it("passes on Grimmory's refusal of a value it cannot read", async () => {
    const result = await as.call("reader", "grimmory_list_books", { facets: ["page_count:many"] });

    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/Expected a number/);
  });

  it("sorts and selects by the Douban rating since Grimmory v3.7.0, and passes v3.6.0's refusal on", async () => {
    const sorted = await as.call("reader", "grimmory_list_books", { sort: "doubanRating" });
    const rated = await as.call("reader", "grimmory_list_books", { facets: ["douban_rating:1..*"] });

    if (grimmoryAtLeast("3.7.0")) {
      expect(sorted.json<BookListJson>().page.totalElements).toBe(reading().length);
      // No book of the test set has a Douban rating.
      expect(rated.json<BookListJson>().page.totalElements).toBe(0);
    } else {
      expect(sorted.text).toContain("Unknown sort key: doubanRating");
      expect(rated.text).toContain("Unknown facet: douban_rating");
    }
  });

  it("lists each series as one item, its book with the lowest number, with the IDs of its books", async () => {
    const series = new Set(reading().map((book) => book.metadata.seriesName).filter(Boolean));
    const alone = reading().filter((book) => !book.metadata.seriesName).length;
    const first = [...holmes()].sort((a, b) => Number(a.metadata.seriesNumber) - Number(b.metadata.seriesNumber))[0]!;

    const result = await as.call("reader", "grimmory_list_books", { size: 100, collapseSeries: true });

    expect(result.isError, result.text).toBe(false);
    const page = result.json<{ content: { id: number; seriesBookIds?: number[] }[]; page: { totalElements: number; totalBooks: number } }>();
    expect(page.page).toMatchObject({ totalElements: alone + series.size, totalBooks: reading().length });
    const item = page.content.find((book) => book.id === bookId(first.file));
    expect(item?.seriesBookIds?.sort((a, b) => a - b)).toEqual(holmes().map((book) => bookId(book.file)).sort((a, b) => a - b));
  });
});

describe("grimmory_list_facets", () => {
  it("names every facet of Grimmory's book list, with whether the books have values for it", async () => {
    const all = await listFacets<FacetsJson>("reader");
    const sherlock = await listFacets<FacetsJson>("reader", { search: "Sherlock" });

    const keys = BOOK_FACET_KEYS.filter(
      (key) => grimmoryAtLeast("3.7.0") || !(SINCE_GRIMMORY_3_7.facets as readonly string[]).includes(key),
    );
    expect(all.facets.map((facet) => facet.key).sort()).toEqual(keys.sort());
    const hasValues = (facets: FacetsJson, key: string) => facets.facets.find((facet) => facet.key === key)?.hasValues;
    expect(hasValues(all, "author")).toBe(true);
    // The reader rated only a book outside the series.
    expect(hasValues(all, "personal_rating")).toBe(true);
    expect(hasValues(sherlock, "personal_rating")).toBe(false);
  });

  it("lists a facet's values with their numbers of books", async () => {
    const counts = new Map<string, number>();
    for (const book of reading()) {
      const name = book.metadata.seriesName;
      if (typeof name === "string") counts.set(name, (counts.get(name) ?? 0) + 1);
    }

    const series = await listFacets<FacetValuesJson>("reader", { facet: "series" });

    expect(series.page).toEqual({ number: 0, size: 100, hasNext: false });
    const byValue = (a: { value: string }, b: { value: string }) => a.value.localeCompare(b.value);
    expect([...series.content].sort(byValue)).toEqual([...counts].map(([value, books]) => ({ value, books })).sort(byValue));
  });

  it("searches a facet's values and marks the ones selected", async () => {
    const authors = await listFacets<FacetValuesJson>("reader", {
      facet: "author",
      valueSearch: "doyle",
      facets: ["author:Arthur Conan Doyle"],
    });

    expect(authors.content).toEqual([{ value: "Arthur Conan Doyle", books: holmes().length, selected: true }]);
  });

  it("counts the account's own read statuses", async () => {
    const statuses = READING.reader!.status!;

    const counted = await listFacets<FacetValuesJson>("reader", { facet: "read_status" });

    const expected = new Map<string, number>([["UNSET", reading().length - statuses.length]]);
    for (const [, status] of statuses) expected.set(status, (expected.get(status) ?? 0) + 1);
    expect(new Map(counted.content.map((value) => [value.value, value.books]))).toEqual(expected);
    expect(counted.page).toBeUndefined();
  });

  it("gives the lowest and highest value of a number facet", async () => {
    const pages = reading()
      .map((book) => book.metadata.pageCount)
      .filter((count): count is number => typeof count === "number");

    const pageCount = await listFacets<FacetValuesJson>("reader", { facet: "page_count" });

    expect(pageCount.range).toEqual({ min: Math.min(...pages), max: Math.max(...pages) });
  });
});

describe("grimmory_get_series", () => {
  interface SeriesJson {
    series: string;
    bookCount: number;
    total?: number;
    missing: number[];
    shared: { number: number; bookIds: number[] }[];
    books: { id: number; number?: number; title: string }[];
  }

  async function getSeries(account: AccountName, args: Record<string, unknown>) {
    const result = await as.call(account, "grimmory_get_series", args);
    expect(result.isError, result.text).toBe(false);
    return result.json<SeriesJson>();
  }

  it("lists a series in the order of its numbers, with the numbers missing up to the highest", async () => {
    const ordered = [...holmes()].sort((a, b) => Number(a.metadata.seriesNumber) - Number(b.metadata.seriesNumber));
    const numbers = new Set(ordered.map((book) => Number(book.metadata.seriesNumber)));
    const highest = Math.max(...numbers);

    const series = await getSeries("reader", { series: "sherlock holmes" });

    expect(series).toMatchObject({ series: "Sherlock Holmes", bookCount: ordered.length, shared: [] });
    expect(series.total).toBeUndefined();
    expect(series.books.map((book) => [book.id, book.number])).toEqual(
      ordered.map((book) => [bookId(book.file), book.metadata.seriesNumber]),
    );
    expect(series.missing).toEqual(Array.from({ length: highest }, (_, i) => i + 1).filter((n) => !numbers.has(n)));
  });

  it("names the numbers that several books share, in one library", async () => {
    const nemo = readManifest().books.filter(
      (book) => book.file.startsWith("Workbench/") && book.metadata.seriesName === "Little Nemo in Slumberland",
    );

    const series = await getSeries("librarian", {
      series: "Little Nemo in Slumberland",
      libraryId: readSeed().libraries.Workbench.id,
    });

    expect(series.missing).toEqual([]);
    expect(series.shared).toEqual([{ number: 1, bookIds: nemo.map((book) => bookId(book.file)).sort((a, b) => a - b) }]);
  });

  it("lists the books without a number last", async () => {
    const name = "Encyclopædia Britannica’s Great Books of the Western World";
    const books = reading().filter((book) => book.metadata.seriesName === name);

    const series = await getSeries("reader", { series: name });
    const result = await as.call("reader", "grimmory_get_series", { series: name, response_format: "markdown" });

    expect(series.books.map((book) => book.number)).toEqual(books.map(() => undefined));
    expect(series.missing).toEqual([]);
    expect(result.text).toContain("- no number · **");
  });

  it("says when no book of the account has the series", async () => {
    const result = await as.call("outsider", "grimmory_get_series", { series: "Sherlock Holmes" });

    expect(result.isError).toBe(true);
    expect(result.text).toContain('No series "Sherlock Holmes" among the books this account can see.');
  });
});

describe("grimmory_get_books", () => {
  it("gives the books in the order asked, and names the IDs it did not find or may not show", async () => {
    const hound = bookId("Reading/The Hound of the Baskervilles.epub");
    const pride = bookId("Reading/Pride and Prejudice.epub");
    const workbench = bookId("Workbench/Northanger Abbey.epub");

    const result = await as.call("reader", "grimmory_get_books", { bookIds: [hound, 999999, pride, workbench] });
    const markdown = await as.call("reader", "grimmory_get_books", { bookIds: [hound, 999999], response_format: "markdown" });

    expect(result.isError, result.text).toBe(false);
    const body = result.json<{ content: { id: number; title: string }[]; missing: number[] }>();
    expect(body.content.map((book) => [book.id, book.title])).toEqual([
      [hound, "The Hound of the Baskervilles"],
      [pride, "Pride and Prejudice"],
    ]);
    expect(body.missing).toEqual([999999, workbench]);
    expect(markdown.text).toContain("Not found, or not visible to this account: IDs 999999.");
  });
});
