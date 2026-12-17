// ============================================================================
// Library tools: requests sent to a fake Grimmory (fetch is stubbed)
// ============================================================================

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { apiError, createHarness, type Harness, type ListJson } from "./helpers/fake-grimmory.js";
import { createLibrary } from "./helpers/factories.js";
import type { Library } from "../src/types.js";

let h: Harness;

beforeEach(async () => {
  h = await createHarness();
});

afterEach(async () => {
  await h.close();
});

describe("grimmory_list_libraries", () => {
  it("reads Grimmory's plain array without paging parameters", async () => {
    h.fake.on("GET", "/api/v1/libraries", [createLibrary(), createLibrary({ id: 2, name: "Poetry" })]);

    const result = await h.call("grimmory_list_libraries", {});

    const request = h.fake.single();
    expect(request.path).toBe("/api/v1/libraries");
    expect([...request.query.keys()]).toEqual([]);
    expect(result.json<ListJson<Library>>().content.map((library) => library.name)).toEqual(["Classics", "Poetry"]);
  });

  it("renders markdown from the array", async () => {
    h.fake.on("GET", "/api/v1/libraries", [createLibrary()]);

    const result = await h.call("grimmory_list_libraries", { response_format: "markdown" });

    expect(result.isError).toBe(false);
    expect(result.text).toContain("- **Classics** (ID 1) · 1 folder(s)");
  });

  it("refuses paging inputs the endpoint does not have", async () => {
    const result = await h.call("grimmory_list_libraries", { page: 1 });

    expect(result.isError).toBe(true);
    expect(h.fake.apiRequests).toHaveLength(0);
  });
});

describe("grimmory_get_library", () => {
  it("reads one library by numeric ID", async () => {
    h.fake.on("GET", "/api/v1/libraries/1", createLibrary());

    const result = await h.call("grimmory_get_library", { libraryId: 1, response_format: "markdown" });

    expect(h.fake.single().path).toBe("/api/v1/libraries/1");
    expect(result.text).toContain("# Classics");
    expect(result.text).toContain("/books/classics");
  });

  it("explains a library outside the account's assignments", async () => {
    h.fake.on("GET", "/api/v1/libraries/4", apiError(403, "Access denied."));

    const result = await h.call("grimmory_get_library", { libraryId: 4 });

    expect(result.isError).toBe(true);
    expect(result.text).toContain("Library 4 is not assigned to this account");
  });
});
