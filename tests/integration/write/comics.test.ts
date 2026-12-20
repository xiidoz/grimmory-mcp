// ============================================================================
// Merges, deletions and sidecar imports while Grimmory writes metadata into comics, after the read tests
// ============================================================================

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Book } from "../../../src/types.js";
import { confirmToken } from "../../helpers/confirm-token.js";
import { accounts, asAdmin, bookId, changeSetting, readSeed } from "../helpers.js";

// The Workbench holds one comic as a .cbz, a .cbr and a .cb7 file. With "Write Metadata to CBX" on, Grimmory v3.6.0
// rewrites a .cbz in place, and rebuilds a .cbr or .cb7 as a .cbz file.
const CBZ = "Workbench/Little Nemo in Slumberland 001.cbz";
const CBR = "Workbench/Little Nemo in Slumberland 001.cbr";
const CB7 = "Workbench/Little Nemo in Slumberland 001.cb7";
const UNSEEN = "Comics in libraries this account cannot see were not checked";

const as = accounts();
const read = (file: string) => asAdmin<Book>("GET", `books/${bookId(file)}`);
let restoreSetting: (() => Promise<void>) | undefined;

beforeAll(async () => {
  // The tags are set while Grimmory writes into no files, so that the .cb7 stays as it is.
  for (const [files, tag] of [
    [[CBZ], "strip"],
    [[CBZ, CB7], "newspaper"],
  ] as const) {
    const tagged = await as.call("librarian", "grimmory_bulk_edit_metadata", { bookIds: files.map(bookId), tags: [tag], mergeTags: true });
    expect(tagged.isError, tagged.text).toBe(false);
  }
  restoreSetting = await changeSetting<{ saveToOriginalFile: Record<string, unknown> }>(
    "METADATA_PERSISTENCE_SETTINGS",
    "metadataPersistenceSettings",
    (settings) => ({
      ...settings,
      saveToOriginalFile: { ...settings.saveToOriginalFile, cbx: { enabled: true, maxFileSizeInMb: 250 } },
    }),
  );
});

afterAll(async () => {
  try {
    await restoreSetting?.();
    // With the setting off again, the test's tags leave every book.
    const deleted = await as.confirmed("librarian", "grimmory_delete_metadata_values", {
      metadataType: "tags",
      valuesToDelete: ["newspaper", "comic strip"],
    });
    expect(deleted.isError, deleted.text).toBe(false);
  } finally {
    await as.close();
  }
});

describe('merges and deletions while "Write Metadata to CBX" is on', () => {
  it("grimmory_consolidate_metadata merges a value that only a .cbz comic has, rewriting the file in place", async () => {
    const before = await read(CBZ);
    const args = { metadataType: "tags", targetValue: "comic strip", valuesToMerge: ["strip"] };

    const preview = await as.call("librarian", "grimmory_consolidate_metadata", args);
    expect(preview.isError, preview.text).toBe(false);
    // The librarian is not an admin: it may not see every library.
    expect(preview.text).toContain(UNSEEN);
    const result = await as.call("librarian", "grimmory_consolidate_metadata", { ...args, confirm: confirmToken(preview) });

    expect(result.isError, result.text).toBe(false);
    const after = await read(CBZ);
    expect(after.metadata?.tags).toContain("comic strip");
    expect(after.metadata?.tags).not.toContain("strip");
    expect(after.primaryFile?.filePath).toBe(before.primaryFile?.filePath);
    // The tag is in the ComicInfo of the file at that path.
    const comicInfo = await as.call("admin", "grimmory_get_comic_info", { bookId: bookId(CBZ) });
    expect(comicInfo.isError, comicInfo.text).toBe(false);
    expect(comicInfo.json<{ tags?: string[] }>().tags).toContain("comic strip");
  });

  it.each([
    ["grimmory_consolidate_metadata", { metadataType: "tags", targetValue: "comic strip", valuesToMerge: ["newspaper"] }],
    ["grimmory_delete_metadata_values", { metadataType: "tags", valuesToDelete: ["newspaper"] }],
  ])("%s refuses a value that a .cb7 comic has, and changes nothing", async (tool, args) => {
    const result = await as.call("librarian", tool, args);

    expect(result.isError).toBe(true);
    expect(result.text).toContain(`book ${bookId(CB7)} is a .cbr or .cb7 comic`);
    const comic = await read(CB7);
    expect(comic.metadata?.tags).toContain("newspaper");
    expect(comic.primaryFile?.fileName).toBe("Little Nemo in Slumberland 001.cb7");
  });

  it("an admin's preview has no note about libraries it cannot see", async () => {
    const preview = await as.call("admin", "grimmory_delete_metadata_values", { metadataType: "tags", valuesToDelete: ["comic strip"] });

    expect(preview.isError, preview.text).toBe(false);
    expect(preview.text).not.toContain(UNSEEN);
  });
});

describe('sidecar imports while "Write Metadata to CBX" is on', () => {
  it("grimmory_bulk_import_sidecar refuses a library with .cbr and .cb7 comics", async () => {
    const result = await as.call("editor", "grimmory_bulk_import_sidecar", { libraryId: readSeed().libraries.Workbench.id });

    expect(result.isError).toBe(true);
    const named = /(book \d+, book \d+) are \.cbr or \.cb7 comics/.exec(result.text)?.[1]?.split(", ").sort();
    expect(named).toEqual([`book ${bookId(CBR)}`, `book ${bookId(CB7)}`].sort());
  });

  it("grimmory_bulk_import_sidecar goes ahead for a library whose only comic is a .cbz", async () => {
    // Reading has no sidecar files, so Grimmory changes nothing.
    const result = await as.confirmed("editor", "grimmory_bulk_import_sidecar", { libraryId: readSeed().libraries.Reading.id });

    expect(result.isError, result.text).toBe(false);
  });
});
