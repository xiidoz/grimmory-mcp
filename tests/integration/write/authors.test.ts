// ============================================================================
// Authors changed in a real Grimmory, after the read tests
// ============================================================================

import { afterAll, describe, expect, it } from "vitest";
import { accounts, bookId } from "../helpers.js";

interface AuthorJson {
  id: number;
  name: string;
  description?: string;
  asin?: string;
}

const as = accounts();
afterAll(() => as.close());

async function author(name: string): Promise<AuthorJson> {
  const result = await as.call("admin", "grimmory_find_author_by_name", { name });
  expect(result.isError, result.text).toBe(false);
  return result.json<AuthorJson>();
}

/** Refused by Grimmory with 403 to the reader, who lacks the Edit Single Metadata permission. */
async function expectRefusedToReader(tool: string, args: Record<string, unknown>) {
  const result = await as.call("reader", tool, args);
  expect(result.isError, tool).toBe(true);
  expect(result.text).toMatch(/with 403/);
}

describe("grimmory_update_author and grimmory_unmatch_authors", () => {
  it("set an author's description and ASIN, and clear them again", async () => {
    const { id } = await author("Edgar Allan Poe");

    const update = await as.call("editor", "grimmory_update_author", {
      authorId: id,
      description: "American writer and poet.",
      asin: "B000APXBZ0",
    });
    expect(update.isError, update.text).toBe(false);
    expect(await author("Edgar Allan Poe")).toMatchObject({
      description: "American writer and poet.",
      asin: "B000APXBZ0",
    });

    const unmatch = await as.call("editor", "grimmory_unmatch_authors", { authorIds: [id] });
    expect(unmatch.isError, unmatch.text).toBe(false);
    const cleared = await author("Edgar Allan Poe");
    expect(cleared.description).toBeUndefined();
    expect(cleared.asin).toBeUndefined();
  });

  it("are refused without the Edit Single Metadata permission", async () => {
    const { id } = await author("Edgar Allan Poe");

    await expectRefusedToReader("grimmory_update_author", { authorId: id, description: "Poet." });
    await expectRefusedToReader("grimmory_unmatch_authors", { authorIds: [id] });
  });
});

// These fetch from Audnexus or from the given address. compose.yaml gives Grimmory a DNS server that answers
// nothing, so each fails inside Grimmory without leaving the machine, and the tools say so.
describe("the author tools that reach the internet", () => {
  it("report that Grimmory found nothing", async () => {
    const { id } = await author("Edgar Allan Poe");

    const match = await as.call("editor", "grimmory_match_author", { authorId: id, asin: "B000APXBZ0" });
    expect(match.isError).toBe(true);
    expect(match.text).toMatch(/match with 400: Failed to fetch author metadata/);

    const quick = await as.call("editor", "grimmory_quick_match_author", { authorId: id });
    expect(quick.isError).toBe(true);
    expect(quick.text).toMatch(/quick-match with 400: No metadata found for author: Edgar Allan Poe/);

    const auto = await as.call("editor", "grimmory_auto_match_authors", { authorIds: [id] });
    expect(auto.isError, auto.text).toBe(false);
    expect(auto.json()).toMatchObject({ matched: [], notMatched: [id] });

    const photo = await as.call("editor", "grimmory_set_author_photo_url", {
      authorId: id,
      url: "https://example.com/poe.jpg",
    });
    expect(photo.isError, photo.text).toBe(false);
    expect(photo.text).toMatch(/still has no photo/);
  });

  it("are refused without the Edit Single Metadata permission", async () => {
    const { id } = await author("Edgar Allan Poe");

    await expectRefusedToReader("grimmory_match_author", { authorId: id, asin: "B000APXBZ0" });
    await expectRefusedToReader("grimmory_quick_match_author", { authorId: id });
    await expectRefusedToReader("grimmory_auto_match_authors", { authorIds: [id] });
    await expectRefusedToReader("grimmory_set_author_photo_url", { authorId: id, url: "https://example.com/poe.jpg" });
  });
});

describe("grimmory_delete_authors", () => {
  const book = "Workbench/The Tell-Tale Heart.mp3";

  it("deletes an author from the library and from its books", async () => {
    const added = await as.call("editor", "grimmory_update_book_metadata", {
      bookId: bookId(book),
      metadata: { authors: ["Edgar Allan Poe", "A. Narrator"] },
    });
    expect(added.isError, added.text).toBe(false);
    const { id } = await author("A. Narrator");

    const result = await as.call("librarian", "grimmory_delete_authors", { authorIds: [id] });

    expect(result.isError, result.text).toBe(false);
    const authors = await as.call("admin", "grimmory_get_book_authors", { bookId: bookId(book) });
    expect(authors.json<{ content: string[] }>().content).toEqual(["Edgar Allan Poe"]);
  });

  it("is refused without the Delete Books permission", async () => {
    const { id } = await author("Edgar Allan Poe");

    const result = await as.call("editor", "grimmory_delete_authors", { authorIds: [id] });

    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/the "Delete Books" permission is missing/);
  });
});
