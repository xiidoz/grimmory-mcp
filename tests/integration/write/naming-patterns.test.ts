// ============================================================================
// Naming patterns: the paths the preview shows, and those Grimmory makes, against the recorded table
// ============================================================================
//
// With auto-move on, each row of tests/fixtures/naming-patterns.json moves one book of the test set: the test sets
// the library's pattern, asks grimmory_preview_file_moves where the file will go, makes the change and reads where
// Grimmory put it. Afterwards it gives the book its name, metadata and pattern back and turns auto-move off again.

import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { libraryPath, PATTERN_FIELDS, type PatternMetadata } from "../../../src/naming-pattern.js";
import type { FilePreview } from "../../../src/services/response-formatter.js";
import type { Book, Library } from "../../../src/types.js";
import { accounts, asAdmin, bookId, changeSetting, readSeed } from "../helpers.js";

interface Case {
  name: string;
  pattern: string;
  metadata: PatternMetadata;
  file: string;
  path: string;
}

const CASES = JSON.parse(readFileSync(new URL("../../fixtures/naming-patterns.json", import.meta.url), "utf8")) as Case[];

// No other test after the read tests uses this book, and Grimmory writes nothing into its file: the seed turned
// writing metadata into files off.
const FILE = "Reading/The Art of War.pdf";

const as = accounts();
const id = bookId(FILE);
const library = readSeed().libraries.Reading.id;
let original: { metadata: PatternMetadata; pattern: string | null };
let restoreSetting: (() => Promise<void>) | undefined;

const setPattern = (pattern: string | null) =>
  asAdmin("PATCH", `libraries/${library}/file-naming-pattern`, { fileNamingPattern: pattern });
/** Give the book these path fields and empty the others, as the admin. */
const write = (metadata: PatternMetadata) =>
  asAdmin("PUT", `books/${id}/metadata?replaceMode=REPLACE_WHEN_PROVIDED`, {
    metadata,
    clearFlags: Object.fromEntries(cleared(metadata).map((field) => [field, true])),
  });
const cleared = (metadata: PatternMetadata) => PATTERN_FIELDS.filter((field) => metadata[field] === undefined);
const read = () => asAdmin<Book>("GET", `books/${id}`);
const pathOf = (book: Book) => libraryPath(book.primaryFile ?? {});

beforeAll(async () => {
  const [book, libraries] = await Promise.all([read(), asAdmin<Library[]>("GET", "libraries")]);
  const metadata = Object.fromEntries(
    PATTERN_FIELDS.flatMap((field) => {
      const value = book.metadata?.[field];
      return value === undefined || value === null || (Array.isArray(value) && value.length === 0) ? [] : [[field, value]];
    }),
  ) as PatternMetadata;
  original = { metadata, pattern: libraries.find((candidate) => candidate.id === library)?.fileNamingPattern ?? null };
  restoreSetting = await changeSetting<Record<string, unknown>>(
    "METADATA_PERSISTENCE_SETTINGS",
    "metadataPersistenceSettings",
    (settings) => ({ ...settings, moveFilesToLibraryPattern: true }),
  );
});

afterAll(async () => {
  try {
    if (restoreSetting) {
      await setPattern("{title}");
      await write(original.metadata);
      expect(pathOf(await read())).toBe(FILE.slice(FILE.indexOf("/") + 1));
    }
  } finally {
    await setPattern(original.pattern);
    await restoreSetting?.();
    await as.close();
  }
});

describe("grimmory_preview_file_moves against Grimmory", () => {
  it.each(CASES.map((c) => [c.name, c] as const))("%s", async (name, c) => {
    // Start from the row's file, at the top of the library folder: a pattern of plain text names it, and Grimmory
    // adds the current file's extension unless it has none.
    const current = (await read()).primaryFile?.fileName ?? "";
    const extension = current.includes(".") ? current.slice(current.lastIndexOf(".") + 1) : "";
    if (extension !== "pdf" && extension !== "") throw new Error(`The file ${current} cannot be renamed back to a .pdf file.`);
    await setPattern(extension === "pdf" ? c.file.slice(0, -".pdf".length) : c.file);
    await write({ title: `Start of ${name}` });
    expect(pathOf(await read()), "the start file").toBe(c.file);

    await setPattern(c.pattern);
    const preview = await as.call("editor", "grimmory_preview_file_moves", {
      bookIds: [id],
      metadata: c.metadata,
      clear: cleared(c.metadata),
    });
    expect(preview.isError, preview.text).toBe(false);
    const [book] = preview.json<{ content: FilePreview["books"] }>().content;
    await write(c.metadata);

    expect({ preview: book?.ok ? book.files[0]?.to : book?.reason, grimmory: pathOf(await read()) }).toEqual({
      preview: c.path,
      grimmory: c.path,
    });
  });
});
