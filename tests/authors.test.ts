// ============================================================================
// Author tools: requests sent to a fake Grimmory (fetch is stubbed)
// ============================================================================

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  apiError,
  createHarness,
  empty,
  eventStream,
  json,
  type Harness,
  type ListJson,
} from "./helpers/fake-grimmory.js";
import { createAuthorDetails, createAuthorSummary, createBrowsePage } from "./helpers/factories.js";
import type { AuthorSearchResult, AuthorSummary, CoverImage } from "../src/types.js";


/** Jane Austen as Grimmory answers for her, under the ID these tests use. */
function austen(overrides: Parameters<typeof createAuthorDetails>[0] = {}) {
  return createAuthorDetails({ id: 7, ...overrides });
}

let h: Harness;

beforeEach(async () => {
  h = await createHarness();
});

afterEach(async () => {
  await h.close();
});

describe("author reads", () => {
  it("grimmory_list_authors uses the browse endpoint with sort and query", async () => {
    h.fake.on("GET", "/api/v1/authors/page", createBrowsePage([createAuthorSummary()]));

    const result = await h.call("grimmory_list_authors", { search: "austen", sort: "bookCount", dir: "desc", size: 5 });

    const request = h.fake.single();
    expect(request.path).toBe("/api/v1/authors/page");
    expect(Object.fromEntries(request.query)).toEqual({ page: "0", size: "5", sort: "-bookCount", query: "austen" });
    expect(result.json<ListJson<AuthorSummary>>().content[0]).toMatchObject({ id: 6, name: "Jane Austen" });
  });

  it("grimmory_get_author reads one author", async () => {
    h.fake.on("GET", "/api/v1/authors/7", austen());

    const result = await h.call("grimmory_get_author", { authorId: 7, response_format: "markdown" });

    expect(h.fake.single().path).toBe("/api/v1/authors/7");
    expect(result.text).toContain("# Jane Austen");
  });

  it("grimmory_find_author_by_name finds an author by the exact name", async () => {
    h.fake.on("GET", "/api/v1/authors/by-name", austen());

    const result = await h.call("grimmory_find_author_by_name", { name: "jane austen" });

    expect(h.fake.single().query.get("name")).toBe("jane austen");
    expect(result.json()).toMatchObject({ id: 7, name: "Jane Austen" });
  });

  it("grimmory_find_author_by_name sends the exact name and maps Grimmory's 400 to not found", async () => {
    h.fake.on("GET", "/api/v1/authors/by-name", apiError(400, "d != java.lang.String"));

    const result = await h.call("grimmory_find_author_by_name", { name: "Jane Austin" });

    expect(h.fake.single().query.get("name")).toBe("Jane Austin");
    expect(result.isError).toBe(true);
    expect(result.text).toContain('No author is named exactly "Jane Austin"');
  });

  it("grimmory_get_book_authors reads the list of names", async () => {
    h.fake.on("GET", "/api/v1/authors/book/1", ["Jane Austen", "A. N. Other"]);

    const result = await h.call("grimmory_get_book_authors", { bookId: 1, response_format: "markdown" });

    expect(h.fake.single().path).toBe("/api/v1/authors/book/1");
    expect(result.text).toContain("- Jane Austen\n- A. N. Other");
  });
});

describe("author metadata search", () => {
  it("grimmory_search_author_metadata sends q and region, defaulting q to the author's name", async () => {
    h.fake.on("GET", "/api/v1/authors/7", austen());
    h.fake.on("GET", "/api/v1/authors/7/search-metadata", [
      { source: "AUDNEXUS", asin: "B000AP9A6K", name: "Jane Austen", description: "Novelist", imageUrl: null },
    ]);

    const result = await h.call("grimmory_search_author_metadata", { authorId: 7 });

    const search = h.fake.find("GET", "/api/v1/authors/7/search-metadata")!;
    expect(Object.fromEntries(search.query)).toEqual({ q: "Jane Austen", region: "us" });
    expect(result.json<ListJson<AuthorSearchResult>>().content[0]?.asin).toBe("B000AP9A6K");
  });

  it("grimmory_search_author_metadata looks up an ASIN without a name", async () => {
    h.fake.on("GET", "/api/v1/authors/7/search-metadata", []);

    await h.call("grimmory_search_author_metadata", { authorId: 7, asin: "B000AP9A6K", region: "uk" });

    expect(Object.fromEntries(h.fake.single().query)).toEqual({ asin: "B000AP9A6K", region: "uk" });
  });

  it("grimmory_search_author_photos reads the event stream with q", async () => {
    h.fake.on("GET", "/api/v1/authors/7/search-photos", eventStream([
      { url: "https://images.example/a.jpg", width: 400, height: 600, index: 0 },
      { url: "https://images.example/b.jpg", width: 300, height: 300, index: 1 },
    ]));

    const result = await h.call("grimmory_search_author_photos", { authorId: 7, query: "Jane Austen" });

    const request = h.fake.single();
    expect(request.method).toBe("GET");
    expect(request.query.get("q")).toBe("Jane Austen");
    expect(request.headers.get("accept")).toBe("text/event-stream");
    expect(result.json<ListJson<CoverImage>>().content.map((image) => image.url)).toEqual([
      "https://images.example/a.jpg",
      "https://images.example/b.jpg",
    ]);
  });
});

describe("author writes", () => {
  it("grimmory_update_author sends only the given fields", async () => {
    h.fake.on("PUT", "/api/v1/authors/7", austen({ description: "New" }));

    const result = await h.call("grimmory_update_author", { authorId: 7, description: "New" });

    expect(result.isError).toBe(false);
    expect(h.fake.single().body).toEqual({ description: "New" });
  });

  it("grimmory_update_author needs at least one field", async () => {
    const result = await h.call("grimmory_update_author", { authorId: 7 });

    expect(result.isError).toBe(true);
    expect(h.fake.apiRequests).toHaveLength(0);
  });

  it("grimmory_match_author posts source, asin and region", async () => {
    h.fake.on("POST", "/api/v1/authors/7/match", austen({ asin: "B000AP9A6K" }));

    await h.call("grimmory_match_author", { authorId: 7, asin: "B000AP9A6K" });

    expect(h.fake.single().body).toEqual({ source: "AUDNEXUS", asin: "B000AP9A6K", region: "us" });
  });

  it("grimmory_quick_match_author sends region as a query parameter", async () => {
    h.fake.on("POST", "/api/v1/authors/7/quick-match", austen());

    await h.call("grimmory_quick_match_author", { authorId: 7, region: "de" });

    const request = h.fake.single();
    expect(request.query.get("region")).toBe("de");
    expect(request.body).toBeUndefined();
  });

  it("grimmory_unmatch_authors reads the authors, posts a bare array and names them", async () => {
    h.fake.on("GET", "/api/v1/authors/7", austen());
    h.fake.on("GET", "/api/v1/authors/8", createAuthorDetails({ id: 8, name: "Charlotte Brontë" }));
    h.fake.on("POST", "/api/v1/authors/unmatch", () => empty());

    const result = await h.call("grimmory_unmatch_authors", { authorIds: [7, 8, 7] });

    expect(result.isError).toBe(false);
    expect(h.fake.find("POST", "/api/v1/authors/unmatch")!.body).toEqual([7, 8]);
    expect(result.json()).toEqual({ message: "Unmatched 2 author(s): Jane Austen (7), Charlotte Brontë (8).", authorIds: [7, 8] });
  });

  it("grimmory_unmatch_authors refuses authors with locked fields, which Grimmory would clear", async () => {
    h.fake.on("GET", "/api/v1/authors/7", austen({ descriptionLocked: true, photoLocked: true }));

    const result = await h.call("grimmory_unmatch_authors", { authorIds: [7] });

    expect(result.isError).toBe(true);
    expect(result.text).toContain("Jane Austen (7): description, photo");
    expect(h.fake.find("POST", "/api/v1/authors/unmatch")).toBeUndefined();
  });

  it.each(["grimmory_unmatch_authors", "grimmory_delete_authors"])(
    "%s refuses IDs Grimmory would skip without an error",
    async (tool) => {
      h.fake.on("GET", "/api/v1/authors/7", austen());
      h.fake.on("GET", "/api/v1/authors/99", apiError(404, "Author not found with ID: 99"));

      const result = await h.call(tool, { authorIds: [7, 99] });

      expect(result.isError).toBe(true);
      expect(result.text).toContain("do not exist or are not visible to this account: 99");
      expect(h.fake.apiRequests.every((r) => r.method === "GET")).toBe(true);
    },
  );

  /** Serve the author's thumbnail: one answer per request, in order (null = no photo). */
  const thumbnails = (...answers: Array<number[] | null>) => {
    h.fake.on("GET", "/api/v1/media/author/7/thumbnail", () => {
      const bytes = answers.shift();
      return bytes == null
        ? empty(404)
        : new Response(new Uint8Array(bytes), { status: 200, headers: { "Content-Type": "image/jpeg" } });
    });
  };

  it("grimmory_set_author_photo_url sends url as a query parameter and checks the thumbnail", async () => {
    h.fake.on("GET", "/api/v1/authors/7", austen());
    h.fake.on("POST", "/api/v1/authors/7/photo/url", () => empty());
    thumbnails(null, [1, 2, 3]);

    const result = await h.call("grimmory_set_author_photo_url", { authorId: 7, url: "https://images.example/a.jpg" });

    const post = h.fake.find("POST", "/api/v1/authors/7/photo/url")!;
    expect(post.query.get("url")).toBe("https://images.example/a.jpg");
    expect(post.body).toBeUndefined();
    expect(h.fake.apiRequests.map((r) => `${r.method} ${r.path}`)).toEqual([
      "GET /api/v1/authors/7",
      "GET /api/v1/media/author/7/thumbnail",
      "POST /api/v1/authors/7/photo/url",
      "GET /api/v1/media/author/7/thumbnail",
    ]);
    expect(result.text).toContain("The author has a photo now.");
  });

  it.each([
    { before: null, after: null, says: "still has no photo" },
    { before: [1, 2], after: [1, 2], says: "The photo did not change" },
    { before: [1, 2], after: [3, 4], says: "The photo was replaced." },
  ])("grimmory_set_author_photo_url compares the thumbnails: $says", async ({ before, after, says }) => {
    h.fake.on("GET", "/api/v1/authors/7", austen());
    h.fake.on("POST", "/api/v1/authors/7/photo/url", () => empty());
    thumbnails(before, after);

    const result = await h.call("grimmory_set_author_photo_url", { authorId: 7, url: "https://images.example/a.jpg" });

    expect(result.isError).toBe(false);
    expect(result.text).toContain(says);
  });

  it("grimmory_set_author_photo_url refuses a locked photo", async () => {
    h.fake.on("GET", "/api/v1/authors/7", austen({ photoLocked: true }));

    const result = await h.call("grimmory_set_author_photo_url", { authorId: 7, url: "https://images.example/a.jpg" });

    expect(result.isError).toBe(true);
    expect(h.fake.find("POST", "/api/v1/authors/7/photo/url")).toBeUndefined();
  });

  it("grimmory_delete_authors sends a bare array as the DELETE body", async () => {
    h.fake.on("GET", "/api/v1/authors/7", austen());
    h.fake.on("DELETE", "/api/v1/authors", () => empty());

    const result = await h.call("grimmory_delete_authors", { authorIds: [7] });

    expect(result.isError).toBe(false);
    expect(h.fake.find("DELETE", "/api/v1/authors")!.body).toEqual([7]);
    expect(result.json()).toEqual({ message: "Deleted 1 author(s): Jane Austen (7).", authorIds: [7] });
  });

  it("grimmory_update_author explains a refused rename", async () => {
    h.fake.on(
      "PUT",
      "/api/v1/authors/7",
      apiError(400, "A data conflict occurred. The operation could not be completed."),
    );

    const result = await h.call("grimmory_update_author", { authorId: 7, name: "Charlotte Brontë" });

    expect(result.isError).toBe(true);
    expect(result.text).toContain('most likely another author is already named "Charlotte Brontë"');
  });

  it("grimmory_auto_match_authors posts the IDs to the stream and reports the unmatched ones", async () => {
    h.fake.on("POST", "/api/v1/authors/auto-match", eventStream([{ id: 7, name: "Jane Austen", asin: "B000AP9A6K", bookCount: 0, hasPhoto: true }]));

    const result = await h.call("grimmory_auto_match_authors", { authorIds: [7, 8] });

    expect(h.fake.single().body).toEqual([7, 8]);
    const body = result.json<{ matched: AuthorSummary[]; notMatched: number[]; complete: boolean }>();
    expect(body.matched).toEqual([{ id: 7, name: "Jane Austen", asin: "B000AP9A6K" }]);
    expect(body.notMatched).toEqual([8]);
    expect(body.complete).toBe(true);
  });

  it("grimmory_auto_match_authors caps a batch at 25", async () => {
    const result = await h.call("grimmory_auto_match_authors", { authorIds: Array.from({ length: 26 }, (_, i) => i + 1) });

    expect(result.isError).toBe(true);
    expect(result.text).toContain("at most 25");
    expect(h.fake.apiRequests).toHaveLength(0);
  });

  it("surfaces Grimmory's permission errors", async () => {
    h.fake.on("PUT", "/api/v1/authors/7", json({ status: 403, message: "Access denied." }, 403));

    const result = await h.call("grimmory_update_author", { authorId: 7, name: "J. Austen" });

    expect(result.isError).toBe(true);
    expect(result.text).toContain("403");
  });
});
