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

/** The number of books per value, as rows in no fixed order. */
const counts = (values: (string | number | null)[]) =>
  expect.arrayContaining([...new Set(values)].map((value) => ({ value, books: values.filter((each) => each === value).length }))) as unknown;

const as = accounts();
afterAll(() => as.close());

describe("grimmory_get_stats", () => {
  it("counts the account's books by read status and rating", async () => {
    const librarian = READING.librarian!;
    const books = readManifest().books.length;

    const result = await as.call("librarian", "grimmory_get_stats");

    expect(result.isError, result.text).toBe(false);
    const { status, rating } = result.json<{ status: Distribution; rating: Distribution }>();
    const statuses = librarian.status!.map(([, value]) => value);
    const unset = Array<string>(books - statuses.length).fill("UNSET");
    expect(status.rows).toEqual(counts([...statuses, ...unset]));
    expect(status.rows).toHaveLength(new Set(statuses).size + 1);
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

describe("grimmory_get_reading_activity", () => {
  const { id: libraryId } = readSeed().libraries.Reading;
  const { pageCount } = readManifest().books.find((book) => book.file === "Reading/The Art of War.pdf")!.metadata;
  const activity = async (period: string, timeZone: string) => {
    const result = await as.call("librarian", "grimmory_get_reading_activity", { period, timeZone, libraryId });
    expect(result.isError, result.text).toBe(false);
    return result.json<Record<string, unknown> & { readingTime: { minutes: number; weekdays: { minutes: number; days: number }[]; hours: unknown } }>();
  };

  it("counts a year's days and hours in the time zone, across midnight, the clock change and New Year", async () => {
    const berlin = await activity("2025", "Europe/Berlin");
    const utc = await activity("2025", "UTC");

    expect(berlin).toMatchObject({
      period: "2025",
      timeZone: "Europe/Berlin",
      selection: `For library ${libraryId}.`,
      books: { added: 0, finished: 1, pagesFinished: pageCount, breakdown: [{ period: "2025-06", finished: 1 }] },
      readingDays: 3,
      streaks: { current: 0, longest: 3 },
      daysToFinish: { books: 0, bands: [] },
    });
    expect(berlin.readingTime.minutes).toBe(150);
    // From the first session, on Saturday, to the end of the year.
    expect(berlin.readingTime.weekdays.map(({ minutes, days }) => [minutes, days])).toEqual([[45, 10], [0, 10], [0, 10], [0, 9], [0, 9], [40, 10], [65, 10]]);
    expect(berlin.readingTime.hours).toEqual([{ hour: 0, minutes: 30 }, { hour: 2, minutes: 35 }, { hour: 8, minutes: 45 }, { hour: 23, minutes: 40 }]);

    const finished = { title: "The Sign of the Four", days: 67 };
    expect(utc).toMatchObject({
      books: { finished: 2, breakdown: [{ period: "2025-06" }, { period: "2025-12" }] },
      daysToFinish: { books: 1, median: 67, quickest: finished, longest: finished, bands: [{ band: "2-to-3-months", books: 1, titles: [finished] }] },
    });
    expect(utc.readingTime.weekdays.map(({ minutes }) => minutes)).toEqual([45, 0, 0, 0, 0, 70, 35]);
  });

  it("gives all time per year, with the time per genre", async () => {
    const books = readManifest().books.filter((book) => book.file.startsWith("Reading/")).length;

    const all = await activity("all", "Europe/Berlin");

    // Both books were finished before they were added, so they never were in the backlog.
    expect(all).toMatchObject({ books: { added: books, finished: 2, pagesFinished: pageCount, backlogChange: books - 2 }, readingDays: 3, streaks: { longest: 3 } });
    expect(all.genres).toContainEqual({ genre: "Detective and mystery stories", minutes: 150 });
  });

  it("gives a month's sessions per day", async () => {
    expect(await activity("2025-10", "Europe/Berlin")).toMatchObject({
      books: { added: 0, finished: 0 },
      readingDays: 3,
      sessionsPerDay: { "2025-10-25": 1, "2025-10-26": 3, "2025-10-27": 1 },
    });
  });

  it("gives a week's sessions, with their start and end in the time zone", async () => {
    const week = await activity("2025-W43", "Europe/Berlin");

    const session = { bookId: bookId("Reading/The Sign of the Four.epub"), title: "The Sign of the Four" };
    expect(week.sessions).toEqual([
      { ...session, start: "2025-10-25T23:30:00+02:00", end: "2025-10-26T00:10:00+02:00" },
      { ...session, start: "2025-10-26T00:30:00+02:00", end: "2025-10-26T01:00:00+02:00" },
      { ...session, start: "2025-10-26T02:30:00+02:00", end: "2025-10-26T02:50:00+02:00" },
      { ...session, start: "2025-10-26T02:30:00+01:00", end: "2025-10-26T02:45:00+01:00" },
    ]);
    expect(week.readingTime.minutes).toBe(105);
  });

  it("is left out without the View User Reading Statistics permission, which Grimmory requires", async () => {
    await as.expectWithheld("reader", "grimmory_get_reading_activity", {}, /"View User Reading Statistics" permission is missing/);
  });
});

describe("grimmory_list_series", () => {
  interface SeriesList {
    content: Record<string, unknown>[];
    page: object;
    hasNext: boolean;
    totals?: object;
  }
  const libraryId = () => readSeed().libraries.Reading.id;
  const listSeries = async (args: object) => {
    const result = await as.call("librarian", "grimmory_list_series", { libraryId: libraryId(), ...args });
    expect(result.isError, result.text).toBe(false);
    return result.json<SeriesList>();
  };
  /** The series of the Reading library with their numbers of books. */
  const inLibrary = () => {
    const names = readManifest()
      .books.filter((book) => book.file.startsWith("Reading/"))
      .flatMap((book) => book.metadata.seriesName ?? []);
    return [...new Set(names)].map((series) => ({ series, books: names.filter((name) => name === series).length }));
  };
  /** The librarian has read the first of the three, given up on the last and not begun the one between. */
  const holmes = {
    series: "Sherlock Holmes",
    state: "in-progress",
    books: 3,
    read: 1,
    percentRead: 50,
    averageRating: ratingOf("The Sign of the Four.epub"),
    nextToRead: "The Hound of the Baskervilles",
  };

  it("gives each series with the account's progress and the next book, and the totals", async () => {
    const all = inLibrary();

    const list = await listSeries({});

    expect(list.content[0]).toEqual(holmes);
    expect(list.content.slice(1)).toEqual(
      expect.arrayContaining(
        all
          .filter(({ series }) => series !== holmes.series)
          .map((each) => ({ ...each, state: "not-started", read: 0, percentRead: 0, nextToRead: expect.any(String) as unknown })),
      ),
    );
    expect(list.content).toHaveLength(all.length);
    expect(list.page).toEqual({ number: 0, size: 50, totalElements: all.length, totalPages: 1 });
    expect(list.hasNext).toBe(false);
    expect(list.totals).toEqual({ series: all.length, completed: 0, inProgress: 1, notStarted: all.length - 1, averagePercentRead: 50 / all.length });
  });

  it("finds series by name and state, and sorts them", async () => {
    const names = async (args: object) => (await listSeries(args)).content.map(({ series }) => series);
    const all = inLibrary();

    expect(await names({ name: "HOLMES" })).toEqual([holmes.series]);
    expect(await names({ state: "in-progress" })).toEqual([holmes.series]);
    expect(await names({ name: "holmes", state: "completed" })).toEqual([]);
    expect((await names({ sort: "rating" }))[0]).toBe(holmes.series);
    expect((await listSeries({ sort: "books" })).content.map(({ books }) => books)).toEqual(all.map(({ books }) => books).sort((a, b) => b - a));
    // The names begin with different letters.
    expect(await names({ sort: "name" })).toEqual(all.map(({ series }) => series).sort());
  });

  it("counts only the books of the selection", async () => {
    const list = await listSeries({ facets: ["read_status:READ"] });

    expect(list.content).toEqual([{ series: holmes.series, state: "completed", books: 1, read: 1, percentRead: 100, averageRating: holmes.averageRating }]);
    expect(list.totals).toEqual({ series: 1, completed: 1, inProgress: 0, notStarted: 0, averagePercentRead: 100 });
  });

  it("gives a page past the last one empty, with the number of series", async () => {
    const list = await listSeries({ page: 1 });

    expect(list).toMatchObject({ content: [], hasNext: false, page: { number: 1, size: 50, totalElements: inLibrary().length, totalPages: 1 } });
  });

  it("is left out without the View User Reading Statistics permission, which Grimmory requires", async () => {
    await as.expectWithheld("reader", "grimmory_list_series", {}, /"View User Reading Statistics" permission is missing/);
  });
});

describe("grimmory_get_library_stats", () => {
  const { id: libraryId } = readSeed().libraries.Reading;
  const books = readManifest().books.filter((book) => book.file.startsWith("Reading/"));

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
      top: {
        author: [
          { name: "Arthur Conan Doyle", books: 3, read: 1, averageRating: ratingOf("The Sign of the Four.epub") },
          { name: "Sun Tzu", books: 1, read: 1, averageRating: ratingOf("The Art of War.pdf") },
        ],
      },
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
