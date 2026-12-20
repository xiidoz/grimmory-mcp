// ============================================================================
// Path collisions: the writes refuse a change that would move a file onto another book's
// ============================================================================
//
// With auto-move on and plain naming patterns, each write is asked for a change whose new path is the file of another
// book, or the new path of another book of the same change. The writes must refuse, or answer with a preview, and
// Grimmory must change nothing. grimmory_find_path_collisions must find the same books. Afterwards the test gives the library its pattern back and turns auto-move off again.
// No change here is confirmed: the library copy can sit on a volume that treats names differing in case as one.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { libraryPath } from "../../../src/naming-pattern.js";
import type { PathCollisionReport } from "../../../src/services/response-formatter.js";
import type { Book, Library } from "../../../src/types.js";
import { accounts, asAdmin, bookId, changeSetting, readSeed } from "../helpers.js";

const VALLEY = "Reading/The Valley of Fear.epub";
const SIGN = "Reading/The Sign of the Four.epub";
const HOUND = "Reading/The Hound of the Baskervilles.epub";
const BOOKS = [VALLEY, SIGN, HOUND];

const as = accounts();
const library = readSeed().libraries.Reading.id;
let originalPattern: string | null = null;
let before: Awaited<ReturnType<typeof state>>;
let restoreSetting: (() => Promise<void>) | undefined;

const setPattern = (pattern: string | null) =>
  asAdmin("PATCH", `libraries/${library}/file-naming-pattern`, { fileNamingPattern: pattern });
const read = (file: string) => asAdmin<Book>("GET", `books/${bookId(file)}`);
/** Where the three books' files are, with the fields the patterns use. */
async function state() {
  return (await Promise.all(BOOKS.map(read))).map((book) => ({
    path: libraryPath(book.primaryFile ?? {}),
    title: book.metadata?.title,
    authors: book.metadata?.authors,
    seriesName: book.metadata?.seriesName ?? null,
  }));
}
const settingsWith = (change: Record<string, unknown>) =>
  changeSetting<Record<string, unknown>>("METADATA_PERSISTENCE_SETTINGS", "metadataPersistenceSettings", (settings) => ({
    ...settings,
    ...change,
  }));

beforeAll(async () => {
  const libraries = await asAdmin<Library[]>("GET", "libraries");
  originalPattern = libraries.find((candidate) => candidate.id === library)?.fileNamingPattern ?? null;
  before = await state();
  restoreSetting = await settingsWith({ moveFilesToLibraryPattern: true });
});

afterAll(async () => {
  try {
    await setPattern(originalPattern);
    await restoreSetting?.();
    expect(await state()).toEqual(before);
  } finally {
    await as.close();
  }
});

describe("writes that would move a file onto another book's", () => {
  it("grimmory_update_book_metadata refuses a title whose path is another book's file", async () => {
    await setPattern("{title}");

    const result = await as.call("editor", "grimmory_update_book_metadata", {
      bookId: bookId(VALLEY),
      metadata: { title: "The Sign of the Four" },
    });

    expect(result.isError).toBe(true);
    expect(result.text).toContain(
      `- book ${bookId(VALLEY)}: \`The Valley of Fear.epub\` → \`The Sign of the Four.epub\`, onto the file of book ${bookId(SIGN)}`,
    );
    expect(await state()).toEqual(before);
  });

  it("grimmory_update_book_metadata asks first for a title that differs from another book's file only in case", async () => {
    await setPattern("{title}");

    const result = await as.call("editor", "grimmory_update_book_metadata", {
      bookId: bookId(VALLEY),
      metadata: { title: "the sign of the four" },
    });

    expect(result.isError, result.text).toBe(false);
    expect(result.json()).toMatchObject({
      changed: false,
      confirm: expect.any(String) as string,
      note: expect.stringContaining("differs only in case or accent encoding from `The Sign of the Four.epub`") as string,
    });
    expect(await state()).toEqual(before);
  });

  it("grimmory_bulk_edit_metadata refuses to give two books of the call one path", async () => {
    await setPattern("{series}");

    const result = await as.call("librarian", "grimmory_bulk_edit_metadata", {
      bookIds: [bookId(VALLEY), bookId(HOUND)],
      seriesName: "Sherlock Holmes",
    });

    expect(result.isError).toBe(true);
    expect(result.text).toContain("`Sherlock Holmes.epub`, onto the new path of book");
    expect(await state()).toEqual(before);
  });

  it("grimmory_consolidate_metadata refuses a merge that gives books one path, before its preview", async () => {
    await setPattern("{authors}");

    const result = await as.call("librarian", "grimmory_consolidate_metadata", {
      metadataType: "authors",
      targetValue: "A. Conan Doyle",
      valuesToMerge: ["Arthur Conan Doyle"],
    });

    expect(result.isError).toBe(true);
    expect(result.text).toContain("`A. Conan Doyle.epub`, onto the new path of book");
    expect(await state()).toEqual(before);
  });
});

describe("sidecar imports that would move a file onto another book's", () => {
  it("grimmory_import_sidecar and grimmory_bulk_import_sidecar refuse a sidecar file whose title is another book's file", async () => {
    const valley = bookId(VALLEY);
    // Write a sidecar file that names the other book's title, with auto-move off and the book's own title back after.
    const restoreSidecars = await settingsWith({
      moveFilesToLibraryPattern: false,
      sidecarSettings: { enabled: true, writeOnUpdate: false, writeOnScan: false, includeCoverFile: false },
    });
    try {
      const title = (value: string) =>
        asAdmin("PUT", `books/${valley}/metadata?replaceMode=REPLACE_WHEN_PROVIDED`, { metadata: { title: value }, clearFlags: {} });
      await title("The Sign of the Four");
      await asAdmin("POST", `books/${valley}/sidecar/export`, {});
      await title(before[0]!.title!);

      const restoreMove = await settingsWith({ moveFilesToLibraryPattern: true });
      try {
        await setPattern("{title}");
        const single = await as.call("editor", "grimmory_import_sidecar", { bookId: valley });
        expect(single.isError).toBe(true);
        expect(single.text).toContain(`\`The Valley of Fear.epub\` → \`The Sign of the Four.epub\`, onto the file of book ${bookId(SIGN)}`);

        const library = await as.call("editor", "grimmory_bulk_import_sidecar", { libraryId: readSeed().libraries.Reading.id });
        expect(library.isError).toBe(true);
        expect(library.text).toContain(`\`The Valley of Fear.epub\` → \`The Sign of the Four.epub\`, onto the file of book ${bookId(SIGN)}`);
      } finally {
        await restoreMove();
      }
      // The sidecar file then holds the book's own metadata again.
      await asAdmin("POST", `books/${valley}/sidecar/export`, {});
    } finally {
      await restoreSidecars();
    }
    expect(await state()).toEqual(before);
  });
});

describe("grimmory_find_path_collisions", () => {
  it("lists the books of a library whose files would meet, with the values of the pattern they share", async () => {
    await setPattern("{authors}");

    const result = await as.call("reader", "grimmory_find_path_collisions", { libraryId: library });

    expect(result.isError, result.text).toBe(false);
    const report = result.json<PathCollisionReport>();
    expect(report.autoMove).toBe(true);
    expect(report.shared).toEqual([]);
    expect(report.collisions).toEqual([
      expect.objectContaining({ path: "Arthur Conan Doyle.epub", exact: true, sharedValues: { authors: "Arthur Conan Doyle" } }),
    ]);
    expect(report.collisions[0]!.files.map((file) => file.bookId).sort((a, b) => a - b)).toEqual(
      BOOKS.map(bookId).sort((a, b) => a - b),
    );
    expect(await state()).toEqual(before);
  });
});
