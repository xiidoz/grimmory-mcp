// ============================================================================
// Moving files: grimmory_move_files against Grimmory, inside a library and into another one
// ============================================================================
//
// The test gives the libraries plain naming patterns, moves one book of the test set to the pattern of its library,
// into the other library and back, asks for a move onto another book's file, which the tool must refuse, and organizes
// the whole library Workbench into folders by author and back. Only the admin has both permissions the tool needs
// among the seed's accounts. Afterwards the books are where the seed put them, and the libraries have their patterns
// back.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { libraryPath } from "../../../src/naming-pattern.js";
import type { FileMoveReport } from "../../../src/services/response-formatter.js";
import type { Book, Library } from "../../../src/types.js";
import { accounts, asAdmin, bookId, readSeed } from "../helpers.js";

// No other test uses this book.
const RAVEN = "Reading/The Raven.epub";
// The same comic lies at the top of both libraries' folders.
const NEMO = "Reading/Little Nemo in Slumberland 001.cbz";
/** The books of Workbench, each at the top of its folder, with the author the pattern puts first. */
const WORKBENCH = {
  "Workbench/Northanger Abbey.epub": "Jane Austen",
  "Workbench/Little Nemo in Slumberland 001.cbz": "Winsor McCay",
  "Workbench/Little Nemo in Slumberland 001.cb7": "Winsor McCay",
  "Workbench/Little Nemo in Slumberland 001.cbr": "Winsor McCay",
  "Workbench/The Tell-Tale Heart.mp3": "Edgar Allan Poe",
};

const as = accounts();
const { Reading, Workbench } = readSeed().libraries;
const originalPatterns = new Map<number, string | null>();

const setPattern = (library: number, pattern: string | null) =>
  asAdmin("PATCH", `libraries/${library}/file-naming-pattern`, { fileNamingPattern: pattern });
/** Where the book's file is: its library, its folder and its path inside the folder. */
async function place(file: string) {
  const book = await asAdmin<Book>("GET", `books/${bookId(file)}`);
  return { library: book.libraryId, folder: book.libraryPath?.id, path: libraryPath(book.primaryFile ?? {}) };
}
const seeded = (file: string) => ({
  library: file.startsWith("Workbench/") ? Workbench.id : Reading.id,
  folder: expect.any(Number) as number,
  path: file.slice(file.indexOf("/") + 1),
});
type Preview = { changed: boolean; items: string[]; note?: string; confirm: string };

beforeAll(async () => {
  const libraries = await asAdmin<Library[]>("GET", "libraries");
  for (const library of libraries) if (library.id !== undefined) originalPatterns.set(library.id, library.fileNamingPattern ?? null);
  expect(await place(RAVEN)).toEqual(seeded(RAVEN));
});

afterAll(async () => {
  try {
    for (const [library, pattern] of originalPatterns) await setPattern(library, pattern);
    expect(await place(RAVEN)).toEqual(seeded(RAVEN));
    expect(await place(NEMO)).toEqual(seeded(NEMO));
    for (const file of Object.keys(WORKBENCH)) expect(await place(file)).toEqual(seeded(file));
  } finally {
    await as.close();
  }
});

describe("grimmory_move_files", () => {
  it("moves a book's file to the pattern of its library, after a preview that moves nothing", async () => {
    await setPattern(Reading.id, "{authors}/{title}");

    const preview = await as.call("admin", "grimmory_move_files", { bookIds: [bookId(RAVEN)] });
    expect(preview.isError, preview.text).toBe(false);
    expect(preview.json<Preview>().items).toEqual([
      `book ${bookId(RAVEN)} "The Raven": \`The Raven.epub\` → \`Edgar Allan Poe/The Raven.epub\``,
    ]);
    expect(await place(RAVEN)).toEqual(seeded(RAVEN));

    const moved = await as.confirmed("admin", "grimmory_move_files", { bookIds: [bookId(RAVEN)] });
    expect(moved.isError, moved.text).toBe(false);
    expect(moved.json<FileMoveReport>()).toMatchObject({
      moved: [{ bookId: bookId(RAVEN), files: [{ from: "The Raven.epub", to: "Edgar Allan Poe/The Raven.epub" }] }],
      notMoved: [],
    });
    expect(await place(RAVEN)).toEqual({ ...seeded(RAVEN), path: "Edgar Allan Poe/The Raven.epub" });

    await setPattern(Reading.id, "{currentFilename}");
    const back = await as.confirmed("admin", "grimmory_move_files", { bookIds: [bookId(RAVEN)] });
    expect(back.isError, back.text).toBe(false);
    expect(await place(RAVEN)).toEqual(seeded(RAVEN));
  });

  it("moves a book into the other library and back, each time under that library's pattern", async () => {
    await setPattern(Reading.id, "{currentFilename}");
    await setPattern(Workbench.id, "{currentFilename}");
    const before = await place(RAVEN);

    const preview = (await as.call("admin", "grimmory_move_files", { bookIds: [bookId(RAVEN)], targetLibraryId: Workbench.id })).json<Preview>();
    expect(preview.items).toEqual([`book ${bookId(RAVEN)} "The Raven": \`The Raven.epub\` in "Reading" → \`The Raven.epub\` in "Workbench"`]);
    expect(preview.note).toContain("A book moved into another library follows that library's settings from then on");

    const there = await as.confirmed("admin", "grimmory_move_files", { bookIds: [bookId(RAVEN)], targetLibraryId: Workbench.id });
    expect(there.isError, there.text).toBe(false);
    expect(there.json<FileMoveReport>().moved).toEqual([
      expect.objectContaining({ bookId: bookId(RAVEN), from: '"Reading"', to: '"Workbench"' }),
    ]);
    expect(await place(RAVEN)).toEqual({ library: Workbench.id, folder: expect.any(Number) as number, path: "The Raven.epub" });

    const back = await as.confirmed("admin", "grimmory_move_files", { bookIds: [bookId(RAVEN)], targetLibraryId: Reading.id });
    expect(back.isError, back.text).toBe(false);
    expect(await place(RAVEN)).toEqual(before);
  });

  it("refuses to move a book onto the file of another book in the target library, and moves nothing", async () => {
    await setPattern(Workbench.id, "{currentFilename}");

    const result = await as.call("admin", "grimmory_move_files", { bookIds: [bookId(NEMO)], targetLibraryId: Workbench.id });

    expect(result.isError).toBe(true);
    expect(result.text).toContain(
      `- book ${bookId(NEMO)}: \`Little Nemo in Slumberland 001.cbz\` → \`Little Nemo in Slumberland 001.cbz\`, onto the file of book ${bookId("Workbench/Little Nemo in Slumberland 001.cbz")}`,
    );
    expect(await place(NEMO)).toEqual(seeded(NEMO));
  });
});

describe("grimmory_move_files for a whole library", () => {
  it("organizes a library after its naming pattern changed, and back, after a preview that moves nothing", async () => {
    const files = Object.keys(WORKBENCH) as (keyof typeof WORKBENCH)[];
    await setPattern(Workbench.id, "{authors}/{currentFilename}");

    const preview = await as.call("admin", "grimmory_move_files", { libraryId: Workbench.id });
    expect(preview.isError, preview.text).toBe(false);
    const { preview: change, items, note } = preview.json<Preview & { preview: string }>();
    expect(change).toBe(`This would move ${files.length} files of ${files.length} books in library "Workbench" to its naming pattern.`);
    expect(items).toContain(
      `book ${bookId("Workbench/Northanger Abbey.epub")} "Northanger Abbey": \`Northanger Abbey.epub\` → \`Jane Austen/Northanger Abbey.epub\``,
    );
    expect(note).toContain("Into these folders: `Edgar Allan Poe` (1 file), `Jane Austen` (1 file), `Winsor McCay` (3 files).");
    for (const file of files) expect(await place(file)).toEqual(seeded(file));

    const moved = await as.confirmed("admin", "grimmory_move_files", { libraryId: Workbench.id });
    expect(moved.isError, moved.text).toBe(false);
    expect(moved.json<FileMoveReport>()).toMatchObject({ movedCount: files.length, notMovedCount: 0, leftOutCount: 0, remaining: 0 });
    for (const file of files) {
      const { path } = seeded(file);
      expect(await place(file)).toEqual({ ...seeded(file), path: `${WORKBENCH[file]}/${path}` });
    }

    await setPattern(Workbench.id, "{currentFilename}");
    const back = await as.confirmed("admin", "grimmory_move_files", { libraryId: Workbench.id });
    expect(back.isError, back.text).toBe(false);
    for (const file of files) expect(await place(file)).toEqual(seeded(file));

    const again = await as.call("admin", "grimmory_move_files", { libraryId: Workbench.id });
    expect(again.json()).toEqual({
      message: 'Nothing to move: every file of library "Workbench" is already where its naming pattern puts it.',
      changed: false,
    });
  });
});
