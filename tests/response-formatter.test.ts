// ============================================================================
// ResponseFormatter and the size helpers
// ============================================================================

import { describe, expect, it } from "vitest";
import { ResponseFormatter, bookTitle, stars, summariseBook } from "../src/services/response-formatter.js";
import { fitItems, fitValue, mapWithLimit, stripHtml, truncateText } from "../src/utils.js";
import { createBook, createListBook, createNote } from "./helpers/factories.js";
import type { BookSummary, ListJson } from "./helpers/fake-grimmory.js";

const text = (result: { content: Array<{ text: string }> }) => result.content[0]!.text;

describe("stars", () => {
  it("draws Grimmory's 1-10 personal rating", () => {
    expect(stars(1)).toBe("★☆☆☆☆☆☆☆☆☆ 1/10");
    expect(stars(10)).toBe("★★★★★★★★★★ 10/10");
    expect(stars(14).match(/★/g)).toHaveLength(10);
    expect(stars(null)).toBe("not rated");
  });
});

describe("book helpers", () => {
  it("takes the title from the metadata, then the file name, then the ID", () => {
    expect(bookTitle(createBook())).toBe("Pride and Prejudice");
    expect(bookTitle(createBook({ metadata: {} }))).toBe("Pride and Prejudice.epub");
    expect(bookTitle(createBook({ id: 4, metadata: {}, primaryFile: undefined }))).toBe("Book 4");
  });

  it("summarises a list book and drops empty fields", () => {
    const summary = summariseBook(createListBook({ personalRating: 7 }));

    expect(summary).toMatchObject({ id: 4, title: "Northanger Abbey", authors: ["Jane Austen"], personalRating: 7 });
    expect(summary).not.toHaveProperty("tags");
    expect(summary).not.toHaveProperty("description");
  });
});

describe("ResponseFormatter", () => {
  const formatter = new ResponseFormatter();

  it("writes compact JSON", () => {
    expect(text(formatter.format({ a: 1, b: [2] }, "json"))).toBe('{"a":1,"b":[2]}');
  });

  it("marks errors", () => {
    const result = formatter.formatError("Nope");
    expect(result.isError).toBe(true);
    expect(text(result)).toBe("Error: Nope");
  });

  it("says when a list is empty", () => {
    expect(text(formatter.formatNoteList([], "markdown", 1))).toContain("# Notes on book 1\n\nNo notes.");
    expect(JSON.parse(text(formatter.formatNoteList([], "json", 1)))).toEqual({ content: [] });
  });

  it("calls notes without a title untitled", () => {
    const markdown = text(formatter.formatNoteList([createNote({ title: null })], "markdown", 1));
    expect(markdown).toContain("## Untitled note");
    expect(markdown).not.toContain("null");
  });

  it("cuts a long series' book list short at the limit, and keeps its numbers", () => {
    const small = new ResponseFormatter(1500);
    const series = Array.from({ length: 30 }, (_, i) => {
      const book = createListBook({ id: i + 1 });
      return { ...book, metadata: { ...book.metadata, seriesName: "Long", seriesNumber: i + 2 } };
    });
    const report = { series: "Long", books: series, missing: [1], shared: [] };

    const json = JSON.parse(text(small.formatSeries(report, "json"))) as { bookCount: number; missing: number[]; books: unknown[]; omitted: number };
    expect(json).toMatchObject({ bookCount: 30, missing: [1] });
    expect(json.books.length).toBeGreaterThan(0);
    expect(json.books.length + json.omitted).toBe(30);

    const markdown = text(small.formatSeries(report, "markdown"));
    expect(markdown.length).toBeLessThanOrEqual(1500);
    expect(markdown).toContain("Missing numbers: 1");
    expect(markdown).toMatch(/… \d+ more not shown \(output limit\)\.$/);
  });

  it("strips HTML from descriptions in markdown", () => {
    const markdown = text(formatter.formatBook(createBook(), "markdown"));
    expect(markdown).toContain("Pride and Prejudice may today be one of Jane Austen’s most enduring novels");
    expect(markdown).not.toContain("<");
  });

  it("drops items that do not fit and says how many", () => {
    const small = new ResponseFormatter(600);
    const books = Array.from({ length: 30 }, (_, i) => createListBook({ id: i + 1 }));

    const json = JSON.parse(text(small.formatBookList(books, "json"))) as ListJson<BookSummary>;
    expect(json.content.length).toBeGreaterThan(0);
    expect(json.content.length + json.omitted!).toBe(30);

    const markdown = text(small.formatBookList(books, "markdown"));
    expect(markdown.length).toBeLessThanOrEqual(600);
    expect(markdown).toMatch(/… \d+ more not shown/);
  });

  it("reports paging facts in markdown", () => {
    const page = { content: [createListBook()], page: { number: 0, size: 1, totalElements: 2, totalPages: 2 } };
    expect(text(formatter.formatBookPage(page, "markdown"))).toContain("Page 1 of 2 · 2 in total · next page: 1");
  });
});

describe("ResponseFormatter's structured content", () => {
  const formatter = new ResponseFormatter();

  it("is the object that the JSON text shows, also when the text is Markdown", () => {
    const books = [createListBook({ id: 1 }), createListBook({ id: 2 })];
    const json = formatter.formatBookList(books, "json");
    const markdown = formatter.formatBookList(books, "markdown");

    expect(json.structuredContent).toEqual(JSON.parse(text(json)));
    expect(markdown.structuredContent).toEqual(json.structuredContent);
    expect(text(markdown)).toMatch(/^# Books/);
  });

  it("leaves out what JSON cannot hold", () => {
    const result = formatter.format({ title: "Emma", subtitle: undefined }, "json");

    expect(result.structuredContent).toEqual({ title: "Emma" });
    expect(result.structuredContent).not.toHaveProperty("subtitle");
  });

  it("turns a sentence into an object with its details", () => {
    const json = formatter.message("Deleted note 7.", "json", { noteId: 7 });
    const markdown = formatter.message("Deleted note 7.", "markdown", { noteId: 7 });

    expect(json.structuredContent).toEqual({ message: "Deleted note 7.", noteId: 7 });
    expect(text(json)).toBe('{"message":"Deleted note 7.","noteId":7}');
    expect(text(markdown)).toBe("Deleted note 7.");
    expect(markdown.structuredContent).toEqual(json.structuredContent);
  });

  it("puts Grimmory's object under its key beside the tool's own fields and notes, and Markdown after it", () => {
    const extras = { fields: { movedFiles: [{ bookId: 7, from: "Emma.epub", to: "Jane Austen/Emma.epub" }] }, notes: ["Moved."], markdown: ["Moved:\n- book 7"] };
    const json = formatter.formatMetadata({ title: "Emma", notes: "ComicInfo notes" }, "json", "Metadata", "Saved.", extras);
    const markdown = formatter.formatMetadata({ title: "Emma" }, "markdown", "Metadata", "Saved.", extras);

    expect(json.structuredContent).toEqual({ metadata: { title: "Emma", notes: "ComicInfo notes" }, ...extras.fields, notes: ["Moved."] });
    expect(text(markdown)).toMatch(/^# Metadata\n[\s\S]*\n\nMoved:\n- book 7$/);
  });

  it("gives an error with no structured content, and keeps a report with an error", () => {
    expect(formatter.formatError("Nope").structuredContent).toBeUndefined();

    const report = formatter.format({ stopped: "Timed out." }, "json", { isError: true });
    expect(report.isError).toBe(true);
    expect(report.structuredContent).toEqual({ stopped: "Timed out." });
  });

  it("makes a result that does not fit even with shortened strings an error", () => {
    const small = new ResponseFormatter(300);
    const result = small.format({ ids: Array.from({ length: 200 }, (_, i) => i) }, "json");

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toBeUndefined();
    expect(text(result)).toMatch(/^Error: The result is too large to show \(\d+ characters of JSON, more than 300\)/);
  });
});

describe("size helpers", () => {
  it("cuts text at a line break and says so", () => {
    const long = Array.from({ length: 100 }, (_, i) => `line ${i}`).join("\n");
    const cut = truncateText(long, 200);
    expect(cut.length).toBeLessThanOrEqual(200);
    expect(cut).toMatch(/line \d+\n\n… \(output shortened/);
  });

  it("shortens long strings instead of cutting JSON", () => {
    const value = { description: "x".repeat(10_000), title: "Emma" };
    const fitted = fitValue(value, 2_000);
    expect(fitted!.json.length).toBeLessThanOrEqual(2_000);
    expect(JSON.parse(fitted!.json)).toEqual(fitted!.value);
    expect(fitted!.value.title).toBe("Emma");
  });

  it("gives up when not even shortened strings fit", () => {
    const value = { titles: Array.from({ length: 200 }, (_, i) => `Book ${i}`) };
    expect(fitValue(value, 500)).toBeUndefined();
  });

  it("finds the largest number of items that fits", () => {
    const build = (count: number) => "x".repeat(count * 10);
    expect(fitItems(100, build, 255)).toHaveLength(250);
  });

  it("strips tags and decodes entities", () => {
    expect(stripHtml("<p>Tom &amp; Jerry</p>")).toBe("Tom & Jerry");
  });

  it("keeps order while limiting how many calls run at once", async () => {
    let running = 0;
    let peak = 0;
    const result = await mapWithLimit([1, 2, 3, 4, 5, 6], 2, async (n) => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1;
      return n * 2;
    });
    expect(result).toEqual([2, 4, 6, 8, 10, 12]);
    expect(peak).toBe(2);
  });
});

describe("ResponseFormatter with one item that is too long", () => {
  const small = new ResponseFormatter(600);
  const items = [{ id: 1, text: "word ".repeat(400) }];

  it("shows the item shortened instead of leaving it out", () => {
    const markdown = text(small.list(items, "markdown", { title: "Items", markdown: (item) => `- ${item.id}: ${item.text}` }));
    expect(markdown.length).toBeLessThanOrEqual(600);
    expect(markdown).toContain("- 1: word");
    expect(markdown).not.toMatch(/more not shown/);

    const output = text(small.list(items, "json", { title: "Items", markdown: () => "" }));
    const json = JSON.parse(output) as ListJson<(typeof items)[number]>;
    expect(json.content).toHaveLength(1);
  });
});
