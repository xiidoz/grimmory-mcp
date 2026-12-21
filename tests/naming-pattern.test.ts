// ============================================================================
// Naming patterns: resolved as Grimmory v3.6.0 resolves them
// ============================================================================
//
// tests/fixtures/naming-patterns.json holds paths that Grimmory made: the integration tests check each row against
// a real Grimmory (tests/integration/write/naming-patterns.test.ts).

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  changedMetadata,
  effectivePattern,
  libraryPath,
  pathsInCommon,
  patternValues,
  planBookMoves,
  resolvePattern,
  type PatternMetadata,
} from "../src/naming-pattern.js";
import type { Book, BookFile } from "../src/types.js";
import { createBook } from "./helpers/factories.js";

interface Case {
  name: string;
  pattern: string;
  metadata: PatternMetadata;
  /** The file's name before the change. */
  file: string;
  /** Where Grimmory put it, inside the library folder. */
  path: string;
}

const CASES = JSON.parse(readFileSync(new URL("./fixtures/naming-patterns.json", import.meta.url), "utf8")) as Case[];

function file(path: string, overrides: Partial<BookFile> = {}): BookFile {
  const slash = path.lastIndexOf("/");
  return { fileName: path.slice(slash + 1), fileSubPath: slash === -1 ? "" : path.slice(0, slash), folderBased: false, ...overrides };
}

describe("resolvePattern", () => {
  it.each(CASES.map((c) => [c.name, c] as const))("gives the path Grimmory made: %s", (_, c) => {
    expect(resolvePattern(c.pattern, c.metadata, c.file)).toEqual({ ok: true, path: c.path });
  });

  it.each([
    ["{foo} {title}", "{foo}"],
    ["{title:foo}", 'the modifier ":foo"'],
    ["{authors:first:upper}", 'the modifier ":first:upper"'],
  ])("reports %s as not predicted", (pattern, part) => {
    const result = resolvePattern(pattern, { title: "T", authors: ["Ann Bee"] }, "Base.pdf");
    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toContain(part);
  });
});

describe("patternValues", () => {
  it("names each known placeholder once, in order, with its value before modifiers", () => {
    const metadata: PatternMetadata = { title: "Emma: A Novel", authors: ["Jane Austen"], publishedDate: "1815-12-23" };

    expect(patternValues("{authors:sort}/<{series}/>{title} ({year}) {title}", metadata, "emma.epub")).toEqual([
      { placeholder: "authors", value: "Jane Austen" },
      { placeholder: "series", value: "" },
      { placeholder: "title", value: "Emma A Novel" },
      { placeholder: "year", value: "1815" },
    ]);
  });

  it("counts the file name of a pattern that ends in a slash, and leaves out unknown placeholders", () => {
    expect(patternValues("{shelf}/{authors}/", { authors: ["Jane Austen"] }, "emma.epub")).toEqual([
      { placeholder: "authors", value: "Jane Austen" },
      { placeholder: "currentFilename", value: "emma.epub" },
    ]);
  });
});

describe("effectivePattern", () => {
  it("takes the library's own pattern, then the default, then keeps the file name", () => {
    expect(effectivePattern("{title}", "{authors}/{title}")).toEqual({ pattern: "{title}", source: "library" });
    expect(effectivePattern("  ", "{authors}/{title}")).toEqual({ pattern: "{authors}/{title}", source: "default" });
    expect(effectivePattern(null, "")).toEqual({ pattern: "{currentFilename}", source: "none" });
  });
});

describe("changedMetadata", () => {
  it("sets the given fields over the book's and leaves the cleared ones out", () => {
    const metadata = changedMetadata({ title: "Old", seriesName: "Saga", seriesNumber: 2, publisher: "P" }, { title: "New" }, [
      "seriesName",
    ]);
    expect(metadata).toEqual({ title: "New", seriesNumber: 2, publisher: "P" });
  });
});

describe("planBookMoves", () => {
  it("moves every book format to the pattern, each with its own extension", () => {
    // Recorded: Little Nemo with its .cbz attached to the .cb7 book.
    const book = createBook({
      primaryFile: file("Little Nemo in Slumberland 001.cb7"),
      alternativeFormats: [file("Little Nemo in Slumberland 001.cbz")],
      supplementaryFiles: [],
    });
    const plan = planBookMoves(book, { title: "Nemo Two Formats", authors: ["Winsor McCay"] }, "{authors}/{title}");
    expect(plan).toEqual({
      ok: true,
      moves: true,
      files: [
        { from: "Little Nemo in Slumberland 001.cb7", to: "Winsor McCay/Nemo Two Formats.cb7" },
        { from: "Little Nemo in Slumberland 001.cbz", to: "Winsor McCay/Nemo Two Formats.cbz" },
      ],
    });
  });

  it("moves other files into the new folder under their own names", () => {
    const book = createBook({ supplementaryFiles: [file("Pride and Prejudice.jpg")] });
    const plan = planBookMoves(book, { title: "Pride and Prejudice", authors: ["Jane Austen"] }, "{authors}/{title}");
    expect(plan.ok && plan.files).toEqual([
      { from: "Pride and Prejudice.epub", to: "Jane Austen/Pride and Prejudice.epub" },
      { from: "Pride and Prejudice.jpg", to: "Jane Austen/Pride and Prejudice.jpg" },
    ]);
  });

  it("moves nothing when the book file is already where the pattern puts it", () => {
    const book = createBook({ supplementaryFiles: [file("Covers/Pride and Prejudice.jpg")] });
    const plan = planBookMoves(book, { title: "Pride and Prejudice" }, "{title}");
    expect(plan).toEqual({
      ok: true,
      moves: false,
      files: [
        { from: "Pride and Prejudice.epub", to: "Pride and Prejudice.epub" },
        { from: "Covers/Pride and Prejudice.jpg", to: "Covers/Pride and Prejudice.jpg" },
      ],
    });
  });

  it("moves every file into another library folder, also those whose path inside it stays", () => {
    const book = createBook({ supplementaryFiles: [file("Covers/Pride and Prejudice.jpg")] });
    const plan = planBookMoves(book, { title: "Pride and Prejudice" }, "{title}", { elsewhere: true });
    expect(plan).toEqual({
      ok: true,
      moves: true,
      files: [
        { from: "Pride and Prejudice.epub", to: "Pride and Prejudice.epub" },
        { from: "Covers/Pride and Prejudice.jpg", to: "Pride and Prejudice.jpg" },
      ],
    });
  });

  it("does not predict books kept as a folder, or files without a name", () => {
    const folder = createBook({ primaryFile: file("Audiobook", { folderBased: true }) });
    expect(planBookMoves(folder, { title: "T" }, "{title}").ok).toBe(false);
    const unnamed: Book = createBook({ primaryFile: { fileSubPath: "" } });
    expect(planBookMoves(unnamed, { title: "T" }, "{title}").ok).toBe(false);
  });
});

describe("libraryPath", () => {
  it("joins the sub-folder and the name with /", () => {
    expect(libraryPath(file("Jane Austen/Emma.epub"))).toBe("Jane Austen/Emma.epub");
    expect(libraryPath({ fileSubPath: "\\Jane Austen\\", fileName: "Emma.epub" })).toBe("Jane Austen/Emma.epub");
    expect(libraryPath({ fileSubPath: "Jane Austen" })).toBeUndefined();
  });
});

describe("pathsInCommon", () => {
  it("finds paths shared within a library, regardless of case and accent encoding", () => {
    const shared = pathsInCommon([
      { bookId: 2, libraryId: 1, path: "Jane Austen/Emma.epub" },
      { bookId: 1, libraryId: 1, path: "jane austen/emma.epub" },
      { bookId: 3, libraryId: 2, path: "Jane Austen/Emma.epub" },
      { bookId: 4, libraryId: 1, path: "Cafe\u0301.epub" },
      { bookId: 5, libraryId: 1, path: "Caf\u00e9.epub" },
    ]);
    expect(shared).toEqual([
      { path: "Jane Austen/Emma.epub", bookIds: [1, 2] },
      { path: "Cafe\u0301.epub", bookIds: [4, 5] },
    ]);
  });
});
