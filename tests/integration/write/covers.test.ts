// ============================================================================
// Book covers, after the read tests
// ============================================================================

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Book } from "../../../src/types.js";
import { confirmToken } from "../../helpers/confirm-token.js";
import { accounts, asAdmin, bookId, changeSetting, downloadAsAdmin } from "../helpers.js";

const EPUB = "Workbench/Northanger Abbey.epub";
const CBZ = "Workbench/Little Nemo in Slumberland 001.cbz";
const MP3 = "Workbench/The Tell-Tale Heart.mp3";
// Dex runs in Grimmory's network and serves its logo without a sign-in: an image Grimmory can download.
const IMAGE = "http://127.0.0.1:5556/dex/theme/logo.png";

const as = accounts();
const read = (file: string) => asAdmin<Book>("GET", `books/${bookId(file)}`);
const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
/** The SHA-256 of the file in the copy of the test set that Grimmory works on. */
const hash = (file: string) => sha256(readFileSync(join(dirname(process.env.GRIMMORY_IT_SEED!), "books", file)));
// Grimmory dates a cover change in whole seconds, so two changes can share a date: the tests compare the image.
const cover = async (file: string) => sha256(await downloadAsAdmin(`media/book/${bookId(file)}/cover`));
const audiobookCover = async (file: string) => sha256(await downloadAsAdmin(`media/book/${bookId(file)}/audiobook-cover`));

let restoreSetting: (() => Promise<void>) | undefined;

beforeAll(async () => {
  restoreSetting = await changeSetting<{ saveToOriginalFile: Record<string, unknown> }>(
    "METADATA_PERSISTENCE_SETTINGS",
    "metadataPersistenceSettings",
    (settings) => ({
      ...settings,
      saveToOriginalFile: {
        ...settings.saveToOriginalFile,
        epub: { enabled: true, maxFileSizeInMb: 50 },
        audiobook: { enabled: true, maxFileSizeInMb: 50 },
      },
    }),
  );
});

afterAll(async () => {
  try {
    await restoreSetting?.();
    const unlocked = await as.call("editor", "grimmory_toggle_field_locks", { bookIds: [bookId(EPUB)], fields: ["coverLocked"], locked: false });
    expect(unlocked.isError, unlocked.text).toBe(false);
  } finally {
    await as.close();
  }
});

describe("grimmory_set_cover", () => {
  it("takes the cover from the book's file and leaves the file as it was", async () => {
    const before = hash(EPUB);

    const result = await as.call("editor", "grimmory_set_cover", { bookId: bookId(EPUB), source: "file" });

    expect(result.isError, result.text).toBe(false);
    expect(result.json<{ message: string }>().message).toBe(
      `Set the cover of "Northanger Abbey" (book ${bookId(EPUB)}) from the cover inside "Northanger Abbey.epub". No file was changed.`,
    );
    expect(hash(EPUB)).toBe(before);
  });

  it("sets the cover from a URL and writes it into the EPUB file, as it says", async () => {
    const before = { hash: hash(EPUB), cover: await cover(EPUB) };

    const result = await as.call("editor", "grimmory_set_cover", { bookId: bookId(EPUB), source: "url", url: IMAGE });

    expect(result.isError, result.text).toBe(false);
    expect(result.json<{ message: string }>().message).toContain('Grimmory also writes it into "Northanger Abbey.epub", replacing the cover inside the file.');
    expect(await cover(EPUB)).not.toBe(before.cover);
    expect(hash(EPUB)).not.toBe(before.hash);
  });

  it("writes no generated cover into a comic", async () => {
    const before = { hash: hash(CBZ), cover: await cover(CBZ) };

    const result = await as.call("editor", "grimmory_set_cover", { bookId: bookId(CBZ), source: "generated" });

    expect(result.isError, result.text).toBe(false);
    expect(result.json<{ message: string }>().message).toContain('Grimmory writes no cover into comic files, so "Little Nemo in Slumberland 001.cbz" stays as it was.');
    expect(await cover(CBZ)).not.toBe(before.cover);
    expect(hash(CBZ)).toBe(before.hash);
  });

  it("sets the audiobook cover of a book with only an audio file, and writes it into the file", async () => {
    const before = hash(MP3);

    const result = await as.call("editor", "grimmory_set_cover", { bookId: bookId(MP3), source: "generated" });

    expect(result.isError, result.text).toBe(false);
    expect(result.json<{ message: string }>().message).toContain(`Set the audiobook cover of "The Tell-Tale Heart" (book ${bookId(MP3)})`);
    expect(result.json<{ message: string }>().message).toContain('Grimmory also writes it into "The Tell-Tale Heart.mp3"');
    expect(hash(MP3)).not.toBe(before);
  });

  it("relays a failed download and changes nothing", async () => {
    const before = await cover(EPUB);

    const result = await as.call("editor", "grimmory_set_cover", { bookId: bookId(EPUB), source: "url", url: "http://127.0.0.1:1/none.png" });

    expect(result.isError).toBe(true);
    expect(await cover(EPUB)).toBe(before);
  });

  it("refuses a locked cover, which Grimmory would set from a URL", async () => {
    const locked = await as.call("editor", "grimmory_toggle_field_locks", { bookIds: [bookId(EPUB)], fields: ["coverLocked"], locked: true });
    expect(locked.isError, locked.text).toBe(false);
    const before = await cover(EPUB);

    const result = await as.call("editor", "grimmory_set_cover", { bookId: bookId(EPUB), source: "url", url: IMAGE });

    expect(result.isError).toBe(true);
    expect(result.text).toContain("is locked");
    expect(await cover(EPUB)).toBe(before);
  });

  it("is left out without the Edit Single Metadata permission, which Grimmory requires", async () => {
    await as.expectWithheld("reader", "grimmory_set_cover", { bookId: bookId(CBZ), source: "generated" });
  });
});

describe("grimmory_regenerate_covers", () => {
  it("previews a library, then starts on its books", async () => {
    const before = await cover(CBZ);
    const args = { libraryId: (await read(CBZ)).libraryId, source: "file" };

    const preview = await as.call("admin", "grimmory_regenerate_covers", args);
    expect(preview.isError, preview.text).toBe(false);
    expect(preview.json()).toMatchObject({
      changed: false,
      preview: 'This would regenerate the covers of 5 books in "Workbench" from their files. Grimmory skips locked covers.',
    });
    const result = await as.call("admin", "grimmory_regenerate_covers", { ...args, confirm: confirmToken(preview) });

    expect(result.isError, result.text).toBe(false);
    expect(result.json<{ message: string }>().message).toContain('Grimmory started to regenerate the covers of 5 books in "Workbench" from their files.');
    // Grimmory works through them in the background.
    await expect.poll(() => cover(CBZ), { timeout: 30_000, interval: 1_000 }).not.toBe(before);
  });

  it("names the IDs it did not find, and what Grimmory writes generated covers into", async () => {
    const result = await as.call("admin", "grimmory_regenerate_covers", { bookIds: [bookId(CBZ), 999_999], source: "generated" });

    expect(result.isError, result.text).toBe(false);
    expect(result.json<{ message: string }>().message).toContain("Grimmory started to replace the covers of 1 book with generated ones.");
    expect(result.json<{ message: string }>().message).toContain("Grimmory also writes them into EPUB files up to 50 MB and audio files up to 50 MB");
    expect(result.json<{ message: string }>().message).toContain("Not found, or not visible to this account: IDs 999999.");
  });

  it("is left out without the Bulk Regenerate Cover permission, which Grimmory requires", async () => {
    await as.expectWithheld("librarian", "grimmory_regenerate_covers", { bookIds: [bookId(CBZ)], source: "file" });
  });
});

describe("grimmory_update_book_metadata with coverUrl", () => {
  it("gives a book whose main file is audio its audiobook cover with the other fields, and writes it into the file", async () => {
    const before = { hash: hash(MP3), cover: await audiobookCover(MP3) };

    const result = await as.call("editor", "grimmory_update_book_metadata", {
      bookId: bookId(MP3),
      metadata: { audibleId: "tell-tale-heart" },
      coverUrl: IMAGE,
    });

    expect(result.isError, result.text).toBe(false);
    expect(result.json<{ notes: string[] }>().notes.join("\n")).toContain(
      'Set the audiobook cover from coverUrl. By its Metadata Persistence settings, Grimmory also writes it into "The Tell-Tale Heart.mp3"',
    );
    expect(await audiobookCover(MP3)).not.toBe(before.cover);
    expect(hash(MP3)).not.toBe(before.hash);
    expect((await read(MP3)).metadata?.audibleId).toBe("tell-tale-heart");
  });

  it("is an error when Grimmory cannot download the image, which it otherwise passes over in silence", async () => {
    const before = await audiobookCover(MP3);

    const result = await as.call("editor", "grimmory_update_book_metadata", { bookId: bookId(MP3), coverUrl: "http://127.0.0.1:1/none.png" });

    expect(result.isError).toBe(true);
    expect(result.text).toBe(
      `Error: Grimmory could not download an image from coverUrl, so the audiobook cover of book ${bookId(MP3)} stayed as it was.`,
    );
    expect(await audiobookCover(MP3)).toBe(before);
  });

  it("refuses a locked cover, which Grimmory would replace anyway", async () => {
    const lock = (locked: boolean) =>
      as.call("editor", "grimmory_toggle_field_locks", { bookIds: [bookId(MP3)], fields: ["audiobookCoverLocked"], locked });
    expect((await lock(true)).isError).toBe(false);
    try {
      const before = await audiobookCover(MP3);

      const result = await as.call("editor", "grimmory_update_book_metadata", { bookId: bookId(MP3), coverUrl: IMAGE });

      expect(result.isError).toBe(true);
      expect(result.text).toContain(`The audiobook cover of book ${bookId(MP3)} is locked (audiobookCoverLocked)`);
      expect(await audiobookCover(MP3)).toBe(before);
    } finally {
      expect((await lock(false)).isError).toBe(false);
    }
  });
});
