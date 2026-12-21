// ============================================================================
// Book metadata changed in a real Grimmory, after the read tests
// ============================================================================

import { afterAll, describe, expect, it } from "vitest";
import { confirmToken } from "../../helpers/confirm-token.js";
import { accounts, bookId } from "../helpers.js";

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

describe("grimmory_update_book_metadata", () => {
  it("changes only the fields it is given", async () => {
    const result = await as.call("editor", "grimmory_update_book_metadata", {
      bookId: bookId(NOVEL),
      metadata: { subtitle: "A Novel", tags: ["gothic"] },
    });

    expect(result.isError, result.text).toBe(false);
    expect(await metadataOf(NOVEL)).toMatchObject({ subtitle: "A Novel", tags: ["gothic"] });
  });

  it("with onlyEmpty, sets only the fields that are empty, and names the others", async () => {
    const first = await as.call("editor", "grimmory_update_book_metadata", { bookId: bookId(NOVEL), metadata: { goodreadsId: "novel-1" } });
    expect(first.isError, first.text).toBe(false);
    const read = async () => (await as.call("admin", "grimmory_get_book", { bookId: bookId(NOVEL) })).json<{ metadata: Record<string, unknown> }>().metadata;
    const title = (await read()).title;

    const result = await as.call("editor", "grimmory_update_book_metadata", {
      bookId: bookId(NOVEL),
      metadata: { title: "Another Title", goodreadsId: "novel-2", googleId: "novel-g" },
      onlyEmpty: true,
    });

    expect(result.isError, result.text).toBe(false);
    expect(result.json()).toMatchObject({ kept: ["title", "goodreadsId"] });
    expect(result.json<{ notes: string[] }>().notes).toContain("Left as they were, since they have values: title, goodreadsId.");
    expect(await read()).toMatchObject({
      title,
      goodreadsId: "novel-1",
      googleId: "novel-g",
    });
  });

  it("is left out without the Edit Single Metadata permission, which Grimmory requires", async () => {
    await as.expectWithheld("reader", "grimmory_update_book_metadata", {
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

  it("is left out without the Edit Single Metadata permission, which Grimmory requires", async () => {
    await as.expectWithheld("reader", "grimmory_toggle_field_locks", {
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

  it("is left out without the Bulk Lock/Unlock Metadata permission, which Grimmory requires", async () => {
    await as.expectWithheld("editor", "grimmory_toggle_all_locks", { bookIds: [bookId(AUDIOBOOK)], locked: true });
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

  it("is left out without the Access Bulk Metadata Editor permission, which Grimmory requires", async () => {
    await as.expectWithheld("editor", "grimmory_bulk_edit_metadata", { bookIds: [bookId(AUDIOBOOK)], tags: ["short"] });
  });
});

describe("grimmory_consolidate_metadata", () => {
  it("merges one value into another in every book", async () => {
    await as.call("librarian", "grimmory_bulk_edit_metadata", {
      bookIds: [bookId(AUDIOBOOK)],
      tags: ["tale"],
      mergeTags: true,
    });

    const result = await as.confirmed("librarian", "grimmory_consolidate_metadata", {
      metadataType: "tags",
      targetValue: "story",
      valuesToMerge: ["tale"],
    });

    expect(result.isError, result.text).toBe(false);
    const { tags } = await metadataOf(AUDIOBOOK);
    expect(tags).toContain("story");
    expect(tags).not.toContain("tale");
  });

  it("is left out without the Access Bulk Metadata Editor permission, which Grimmory requires", async () => {
    await as.expectWithheld("editor", "grimmory_consolidate_metadata", {
      metadataType: "tags",
      targetValue: "story",
      valuesToMerge: ["tale"],
    });
  });
});

describe("grimmory_delete_metadata_values", () => {
  it("previews the change, and removes the value from every book with the preview's token", async () => {
    await as.call("librarian", "grimmory_bulk_edit_metadata", {
      bookIds: [bookId(COMIC)],
      tags: ["obsolete"],
      mergeTags: true,
    });
    const args = { metadataType: "tags", valuesToDelete: ["obsolete"] };

    const preview = await as.call("librarian", "grimmory_delete_metadata_values", args);
    expect(preview.isError, preview.text).toBe(false);
    expect(preview.json<{ items: string[] }>().items).toEqual(['"obsolete": 1 book']);
    expect((await metadataOf(COMIC)).tags).toContain("obsolete");

    const confirm = confirmToken(preview);
    const other = await as.call("librarian", "grimmory_delete_metadata_values", { ...args, valuesToDelete: ["outdated"], confirm });
    expect(other.text).toMatch(/^Error: The confirm token was issued for other arguments; nothing was changed\./);

    const result = await as.call("librarian", "grimmory_delete_metadata_values", { ...args, confirm });
    expect(result.isError, result.text).toBe(false);
    expect((await metadataOf(COMIC)).tags).not.toContain("obsolete");
  });

  it("is left out without the Access Bulk Metadata Editor permission, which Grimmory requires", async () => {
    await as.expectWithheld("editor", "grimmory_delete_metadata_values", {
      metadataType: "tags",
      valuesToDelete: ["obsolete"],
    });
  });
});

describe("grimmory_recalculate_match_scores", () => {
  it("runs for an administrator", async () => {
    const result = await as.confirmed("admin", "grimmory_recalculate_match_scores");

    expect(result.isError, result.text).toBe(false);
  });

  it("is left out for everyone else, as Grimmory refuses it to them", async () => {
    await as.expectWithheld("librarian", "grimmory_recalculate_match_scores", {}, /Only admins can recalculate match scores/);
  });
});
