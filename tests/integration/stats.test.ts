// ============================================================================
// Statistics, similar books and notebook against a real Grimmory, as integration/run.mjs starts and seeds it
// ============================================================================

import { afterAll, describe, expect, it } from "vitest";
import { RATED_OUTSIDE, READING, SIMILAR_TO } from "../../integration/seed.js";
import { accounts, bookId, readManifest, readSeed } from "./helpers.js";

interface Distribution {
  rows: { value: string | number | null; books: number }[];
}

interface BookListJson {
  content: { id: number; library: { name: string } }[];
}

interface NotebookJson {
  content: { type: string; bookId: number; text: string; note: string | null }[];
}

/** Grimmory's book type of each file format in the Reading library. */
const FORMATS: Record<string, string> = { epub: "EPUB", pdf: "PDF", cbz: "CBX", m4b: "AUDIOBOOK" };

/** The decade of a date such as 2018-04-12. */
const decadeOf = (date: string | undefined) => Math.floor(Number(date?.slice(0, 4)) / 10) * 10;

/** The librarian's rating of a book in the Reading library. */
const ratingOf = (file: string) => READING.librarian!.rating!.find(([rated]) => rated === file)![1];

const as = accounts();
afterAll(() => as.close());

describe("grimmory_get_stats", () => {
  it("counts the account's books by read status and rating", async () => {
    const librarian = READING.librarian!;
    const books = readManifest().books.length;

    const result = await as.call("librarian", "grimmory_get_stats");

    expect(result.isError, result.text).toBe(false);
    const { status, rating } = result.json<{ status: Distribution; rating: Distribution }>();
    const statuses = librarian.status!.map(([, value]) => ({ value, books: 1 }));
    expect(status.rows).toEqual(
      expect.arrayContaining([...statuses, { value: "UNSET", books: books - statuses.length }]),
    );
    expect(status.rows).toHaveLength(statuses.length + 1);
    expect(rating.rows).toEqual(expect.arrayContaining(librarian.rating!.map(([, value]) => ({ value, books: 1 }))));
  });

  it("condenses the account's ratings by length and decade and against outside ratings, and gives its profile", async () => {
    const { publishedDate } = readManifest().books.find((book) => book.file === `Reading/${RATED_OUTSIDE.file}`)!.metadata;

    const result = await as.call("librarian", "grimmory_get_stats", {
      statistics: ["length", "decade", "outside", "profile"],
      libraryId: readSeed().libraries.Reading.id,
    });

    expect(result.isError, result.text).toBe(false);
    const { profile, ...rest } = result.json<{ profile: Record<string, Record<string, number>> }>();
    expect(rest).toEqual({
      selection: `For library ${readSeed().libraries.Reading.id}.`,
      length: [{ value: "up-to-100", books: 1, averageRating: ratingOf("The Art of War.pdf") }],
      decade: [{ value: decadeOf(publishedDate), books: 1, averageRating: ratingOf(RATED_OUTSIDE.file) }],
      outside: {
        books: 1,
        higher: 0,
        same: 0,
        lower: 1,
        averageDifference: ratingOf(RATED_OUTSIDE.file) - 2 * RATED_OUTSIDE.goodreadsRating,
      },
    });
    expect(Object.keys(profile)).toEqual(["dna", "habits"]);
    expect(profile.dna).toHaveProperty("adventurous");
    expect(profile.habits).toHaveProperty("momentum");
  });

  it("is left out without the View User Reading Statistics permission, which Grimmory requires", async () => {
    await as.expectWithheld("reader", "grimmory_get_stats", {}, /"View User Reading Statistics" permission is missing/);
  });
});

describe("grimmory_get_library_stats", () => {
  const { id: libraryId } = readSeed().libraries.Reading;
  const books = readManifest().books.filter((book) => book.file.startsWith("Reading/"));

  /** The number of books per value, as rows in no fixed order. */
  const counts = (values: (string | number | null)[]) =>
    expect.arrayContaining([...new Set(values)].map((value) => ({ value, books: values.filter((each) => each === value).length }))) as unknown;

  it("counts the books of a library as the test set has them", async () => {
    const result = await as.call("librarian", "grimmory_get_library_stats", { libraryId, top: ["author"] });

    expect(result.isError, result.text).toBe(false);
    const { distributions, top } = result.json<{ distributions: Record<string, Distribution>; top: { author: { name: string; books: number }[] } }>();
    expect(distributions.format!.rows).toEqual(counts(books.map((book) => FORMATS[book.format]!)));
    expect(distributions.language!.rows).toEqual(counts(books.map((book) => book.metadata.language ?? null)));
    expect(distributions.publicationDecade!.rows).toEqual(counts(books.map((book) => (book.metadata.publishedDate ? decadeOf(book.metadata.publishedDate) : null))));
    const counted = books.filter((book) => book.metadata.pageCount !== undefined).length;
    expect(distributions.pages!.rows).toEqual([
      { value: "up-to-100", books: counted },
      { value: null, books: books.length - counted },
    ]);
    expect(distributions.metadataScore!.rows.reduce((sum, row) => sum + row.books, 0)).toBe(books.length);
    expect(top.author[0]).toMatchObject({ name: "Arthur Conan Doyle", books: 3 });
  });

  it("ranks by the books the account has read, and by rating only names with two rated books", async () => {
    const read = await as.call("librarian", "grimmory_get_library_stats", { libraryId, top: ["author"], by: "read" });
    const rating = await as.call("librarian", "grimmory_get_library_stats", { libraryId, top: ["author"], by: "rating" });

    expect(read.json<object>()).toMatchObject({
      rankedBy: "read",
      top: { author: [{ name: "Arthur Conan Doyle", books: 3, read: 1, averageRating: ratingOf("The Sign of the Four.epub") }] },
    });
    expect(rating.json<object>()).toMatchObject({ rankedBy: "rating", top: { author: [] } });
  });

  it("takes a lone facet with commas in its value", async () => {
    const result = await as.call("librarian", "grimmory_get_library_stats", { facets: ["genre:Douglass, Frederick, 1818-1895"], top: [] });

    expect(result.isError, result.text).toBe(false);
    expect(result.json<{ distributions: Record<string, Distribution> }>().distributions.format!.rows).toEqual([{ value: "EPUB", books: 1 }]);
  });

  it("is left out without the View Library Statistics permission, which Grimmory requires", async () => {
    await as.expectWithheld("reader", "grimmory_get_library_stats", {}, /"View Library Statistics" permission is missing/);
  });
});

describe("grimmory_get_similar_books and grimmory_get_recommendations", () => {
  const book = bookId(`Reading/${SIMILAR_TO}`);

  it("list similar books from the account's libraries", async () => {
    const result = await as.call("reader", "grimmory_get_similar_books", { bookId: book });

    expect(result.isError, result.text).toBe(false);
    const similar = result.json<BookListJson>().content;
    expect(similar.length).toBeGreaterThan(0);
    expect(similar.map((entry) => entry.id)).not.toContain(book);
    expect(new Set(similar.map((entry) => entry.library.name))).toEqual(new Set(["Reading"]));
  });

  it("give the same books under the old name, up to the limit", async () => {
    const similar = (await as.call("reader", "grimmory_get_similar_books", { bookId: book })).json<BookListJson>();

    const result = await as.call("reader", "grimmory_get_recommendations", { bookId: book, limit: 2 });

    expect(result.isError, result.text).toBe(false);
    expect(result.json<BookListJson>().content.map((entry) => entry.id)).toEqual(
      similar.content.slice(0, 2).map((entry) => entry.id),
    );
  });

  it("refuse a book outside the account's libraries", async () => {
    const result = await as.call("outsider", "grimmory_get_similar_books", { bookId: book });

    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/not authorized to access this book/);
  });
});

describe("grimmory_get_notebook", () => {
  const reader = READING.reader!;

  it("lists the account's highlights and bookmarks", async () => {
    const result = await as.call("reader", "grimmory_get_notebook");

    expect(result.isError, result.text).toBe(false);
    const order = (a: { type: string; book: number }, b: { type: string; book: number }) =>
      a.type.localeCompare(b.type) || a.book - b.book;
    const entries = result
      .json<NotebookJson>()
      .content.map(({ type, bookId: book, text, note }) => ({ type, book, text, note }));
    const expected = [
      ...reader.highlights!.map((highlight) => ({
        type: "HIGHLIGHT",
        book: bookId(`Reading/${highlight.file}`),
        text: highlight.text,
        note: highlight.note,
      })),
      ...reader.bookmarks!.map((bookmark) => ({
        type: "BOOKMARK",
        book: bookId(`Reading/${bookmark.file}`),
        text: bookmark.title,
        note: null,
      })),
    ];
    expect(entries.sort(order)).toEqual(expected.sort(order));
  });

  it("lists only the types asked for", async () => {
    const result = await as.call("reader", "grimmory_get_notebook", { types: ["BOOKMARK"] });

    expect(result.isError, result.text).toBe(false);
    expect(result.json<NotebookJson>().content.map((entry) => entry.type)).toEqual(
      reader.bookmarks!.map(() => "BOOKMARK"),
    );
  });

  it("does not list another account's entries", async () => {
    const result = await as.call("editor", "grimmory_get_notebook");

    expect(result.isError, result.text).toBe(false);
    expect(result.json<NotebookJson>().content).toEqual([]);
  });
});
