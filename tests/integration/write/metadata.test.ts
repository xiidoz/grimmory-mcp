// ============================================================================
// Book metadata changed in a real Grimmory, after the read tests
// ============================================================================

import { afterAll, describe, expect, it } from "vitest";
import { accounts, bookId, type AccountName } from "../helpers.js";

interface MetadataJson {
  subtitle?: string;
  tags: string[];
  titleLocked: boolean;
  subtitleLocked: boolean;
  publisherLocked: boolean;
}

// Every test works on Workbench books. Writing to files is off, so only Grimmory's database changes.
const NOVEL = "Workbench/Northanger Abbey.epub";
const AUDIOBOOK = "Workbench/The Tell-Tale Heart.mp3";
const COMIC = "Workbench/Little Nemo in Slumberland 001.cb7";

const as = accounts();
afterAll(() => as.close());

async function metadataOf(file: string): Promise<MetadataJson> {
  const result = await as.call("admin", "grimmory_get_book", { bookId: bookId(file) });
  expect(result.isError, result.text).toBe(false);
  return result.json<{ metadata: MetadataJson }>().metadata;
}

/** Refused by Grimmory with 403 for this account. */
async function expectRefused(account: AccountName, tool: string, args: Record<string, unknown>) {
  const result = await as.call(account, tool, args);
  expect(result.isError, `${tool} as ${account}`).toBe(true);
  expect(result.text).toMatch(/with 403/);
}

describe("grimmory_update_book_metadata", () => {
  it("changes only the fields it is given", async () => {
    const result = await as.call("editor", "grimmory_update_book_metadata", {
      bookId: bookId(NOVEL),
      metadata: { subtitle: "A Novel", tags: ["gothic"] },
    });

    expect(result.isError, result.text).toBe(false);
    expect(await metadataOf(NOVEL)).toMatchObject({ subtitle: "A Novel", tags: ["gothic"] });
  });

  it("is refused without the Edit Single Metadata permission", async () => {
    await expectRefused("reader", "grimmory_update_book_metadata", {
      bookId: bookId("Reading/Pride and Prejudice.epub"),
      metadata: { subtitle: "A Novel" },
    });
  });
});

describe("grimmory_toggle_field_locks", () => {
  it("locks a field, which update_book_metadata then leaves alone, and unlocks it", async () => {
    const lock = await as.call("editor", "grimmory_toggle_field_locks", {
      bookIds: [bookId(NOVEL)],
      fields: ["subtitleLocked"],
      locked: true,
    });
    expect(lock.isError, lock.text).toBe(false);
    expect((await metadataOf(NOVEL)).subtitleLocked).toBe(true);

    const update = await as.call("editor", "grimmory_update_book_metadata", {
      bookId: bookId(NOVEL),
      metadata: { subtitle: "Another" },
    });
    expect(update.isError).toBe(true);
    expect(update.text).toMatch(/are locked: subtitle\. Nothing was changed/);

    const unlock = await as.call("editor", "grimmory_toggle_field_locks", {
      bookIds: [bookId(NOVEL)],
      fields: ["subtitleLocked"],
      locked: false,
    });
    expect(unlock.isError, unlock.text).toBe(false);
    expect((await metadataOf(NOVEL)).subtitleLocked).toBe(false);
  });

  it("is refused without the Edit Single Metadata permission", async () => {
    await expectRefused("reader", "grimmory_toggle_field_locks", {
      bookIds: [bookId("Reading/Pride and Prejudice.epub")],
      fields: ["titleLocked"],
      locked: true,
    });
  });
});

describe("grimmory_toggle_all_locks", () => {
  it("locks and unlocks every field", async () => {
    const lock = await as.call("librarian", "grimmory_toggle_all_locks", {
      bookIds: [bookId(AUDIOBOOK)],
      locked: true,
    });
    expect(lock.isError, lock.text).toBe(false);
    expect(await metadataOf(AUDIOBOOK)).toMatchObject({
      titleLocked: true,
      subtitleLocked: true,
      publisherLocked: true,
    });

    const unlock = await as.call("librarian", "grimmory_toggle_all_locks", {
      bookIds: [bookId(AUDIOBOOK)],
      locked: false,
    });
    expect(unlock.isError, unlock.text).toBe(false);
    expect(await metadataOf(AUDIOBOOK)).toMatchObject({
      titleLocked: false,
      subtitleLocked: false,
      publisherLocked: false,
    });
  });

  it("is refused without the Bulk Lock/Unlock Metadata permission", async () => {
    await expectRefused("editor", "grimmory_toggle_all_locks", { bookIds: [bookId(AUDIOBOOK)], locked: true });
  });
});

describe("grimmory_bulk_edit_metadata", () => {
  it("adds a tag to several books", async () => {
    const result = await as.call("librarian", "grimmory_bulk_edit_metadata", {
      bookIds: [bookId(AUDIOBOOK), bookId(COMIC)],
      tags: ["short"],
      mergeTags: true,
    });

    expect(result.isError, result.text).toBe(false);
    expect((await metadataOf(AUDIOBOOK)).tags).toContain("short");
    expect((await metadataOf(COMIC)).tags).toContain("short");
  });

  it("is refused without the Access Bulk Metadata Editor permission", async () => {
    await expectRefused("editor", "grimmory_bulk_edit_metadata", { bookIds: [bookId(AUDIOBOOK)], tags: ["short"] });
  });
});

describe("grimmory_consolidate_metadata", () => {
  it("merges one value into another in every book", async () => {
    await as.call("librarian", "grimmory_bulk_edit_metadata", {
      bookIds: [bookId(AUDIOBOOK)],
      tags: ["tale"],
      mergeTags: true,
    });

    const result = await as.call("librarian", "grimmory_consolidate_metadata", {
      metadataType: "tags",
      targetValue: "story",
      valuesToMerge: ["tale"],
    });

    expect(result.isError, result.text).toBe(false);
    const { tags } = await metadataOf(AUDIOBOOK);
    expect(tags).toContain("story");
    expect(tags).not.toContain("tale");
  });

  it("is refused without the Access Bulk Metadata Editor permission", async () => {
    await expectRefused("editor", "grimmory_consolidate_metadata", {
      metadataType: "tags",
      targetValue: "story",
      valuesToMerge: ["tale"],
    });
  });
});

describe("grimmory_delete_metadata_values", () => {
  it("removes a value from every book", async () => {
    await as.call("librarian", "grimmory_bulk_edit_metadata", {
      bookIds: [bookId(COMIC)],
      tags: ["obsolete"],
      mergeTags: true,
    });

    const result = await as.call("librarian", "grimmory_delete_metadata_values", {
      metadataType: "tags",
      valuesToDelete: ["obsolete"],
    });

    expect(result.isError, result.text).toBe(false);
    expect((await metadataOf(COMIC)).tags).not.toContain("obsolete");
  });

  it("is refused without the Access Bulk Metadata Editor permission", async () => {
    await expectRefused("editor", "grimmory_delete_metadata_values", {
      metadataType: "tags",
      valuesToDelete: ["obsolete"],
    });
  });
});

describe("grimmory_recalculate_match_scores", () => {
  it("runs for an administrator", async () => {
    const result = await as.call("admin", "grimmory_recalculate_match_scores");

    expect(result.isError, result.text).toBe(false);
  });

  it("is refused to everyone else", async () => {
    const result = await as.call("librarian", "grimmory_recalculate_match_scores");

    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/Only admins can recalculate match scores/);
  });
});
