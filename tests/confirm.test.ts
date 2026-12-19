// ============================================================================
// Large writes answer first with a preview and a token; the same call with the token makes the change
// ============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { canonicalJson, checkToken, issueToken } from "../src/confirmation.js";
import { CONFIRM_ABOVE, CONFIRM_TTL_MS } from "../src/constants.js";
import { confirmToken } from "./helpers/confirm-token.js";
import { createHarness, empty, json, type Harness } from "./helpers/fake-grimmory.js";
import { createAuthorDetails, createBook, createLibrary } from "./helpers/factories.js";

const LARGE = Array.from({ length: CONFIRM_ABOVE + 1 }, (_, index) => index + 1);
const SMALL = LARGE.slice(0, CONFIRM_ABOVE);

/** Each tool that may answer with a preview, with arguments for which it does. */
const PREVIEWED: [string, Record<string, unknown>][] = [
  ["grimmory_bulk_edit_metadata", { bookIds: LARGE, tags: ["Classic"], mergeTags: true }],
  ["grimmory_toggle_all_locks", { bookIds: LARGE, locked: true }],
  ["grimmory_toggle_field_locks", { bookIds: LARGE, fields: ["titleLocked"], locked: true }],
  ["grimmory_delete_authors", { authorIds: LARGE }],
  ["grimmory_unmatch_authors", { authorIds: LARGE }],
  ["grimmory_auto_match_authors", { authorIds: LARGE }],
  ["grimmory_consolidate_metadata", { metadataType: "tags", targetValue: "Classic", valuesToMerge: ["classics"] }],
  ["grimmory_delete_metadata_values", { metadataType: "moods", valuesToDelete: ["gloomy"] }],
  ["grimmory_bulk_export_sidecar", { libraryId: 1 }],
  ["grimmory_bulk_import_sidecar", { libraryId: 1 }],
  ["grimmory_recalculate_match_scores", {}],
];

interface PreviewJson {
  changed: false;
  preview: string;
  items?: string[];
  note?: string;
  confirm: string;
  expires: string;
  next: string;
}

let h: Harness;

beforeEach(async () => {
  h = await createHarness();
  const id = (path: string) => Number(path.split("/").pop());
  h.fake.on("GET", /^\/api\/v1\/books\/\d+$/, (request) => json(createBook({ id: id(request.path) })));
  h.fake.on("GET", /^\/api\/v1\/authors\/\d+$/, (request) =>
    json(createAuthorDetails({ id: id(request.path), name: `Author ${id(request.path)}` })),
  );
  h.fake.on("GET", "/api/v1/settings", { metadataPersistenceSettings: { sidecarSettings: { enabled: true } } });
  h.fake.on("GET", "/api/v1/libraries/1", createLibrary());
  h.fake.on("GET", "/api/v1/libraries/1/format-counts", { EPUB: 13 });
  h.fake.on("GET", "/api/v1/books/page", { content: [], page: { number: 0, size: 1, totalElements: 13, totalPages: 13 } });
});

afterEach(async () => {
  vi.useRealTimers();
  await h.close();
});

/** Every request but reads: the writes. */
const writes = () => h.fake.apiRequests.filter((request) => request.method !== "GET");

describe("the token", () => {
  it("confirms the call it was issued for, whatever the order of the arguments' keys", () => {
    const { token } = issueToken("grimmory_delete_authors", { authorIds: [1, 2], response_format: "json" });

    expect(checkToken("grimmory_delete_authors", { response_format: "json", authorIds: [1, 2], confirm: token }, token)).toBe("valid");
  });

  it("confirms no other tool and no other arguments", () => {
    const { token } = issueToken("grimmory_delete_authors", { authorIds: [1, 2] });

    expect(checkToken("grimmory_unmatch_authors", { authorIds: [1, 2] }, token)).toBe("other-call");
    expect(checkToken("grimmory_delete_authors", { authorIds: [2, 1] }, token)).toBe("other-call");
    expect(checkToken("grimmory_delete_authors", { authorIds: [1, 2, 3] }, token)).toBe("other-call");
  });

  it("is refused when this server did not sign it", () => {
    const { token } = issueToken("grimmory_delete_authors", { authorIds: [1] });
    const [payload, signature] = token.split(".");
    const forged = Buffer.from(JSON.stringify({ tool: "grimmory_delete_authors", args: "x", expires: 9e15 })).toString("base64url");

    expect(checkToken("grimmory_delete_authors", { authorIds: [1] }, `${forged}.${signature}`)).toBe("invalid");
    expect(checkToken("grimmory_delete_authors", { authorIds: [1] }, `${payload}.${signature!.slice(1)}`)).toBe("invalid");
    expect(checkToken("grimmory_delete_authors", { authorIds: [1] }, "not a token")).toBe("invalid");
  });

  it("expires after its time", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { token, expires } = issueToken("grimmory_delete_authors", { authorIds: [1] });

    expect(expires).toBe(Date.now() + CONFIRM_TTL_MS);
    vi.setSystemTime(expires - 1);
    expect(checkToken("grimmory_delete_authors", { authorIds: [1] }, token)).toBe("valid");
    vi.setSystemTime(expires);
    expect(checkToken("grimmory_delete_authors", { authorIds: [1] }, token)).toBe("expired");
  });

  it("is computed over JSON with sorted keys", () => {
    expect(canonicalJson({ b: [2, { d: 1, c: null }], a: "x", e: undefined })).toBe('{"a":"x","b":[2,{"c":null,"d":1}]}');
  });
});

describe("large writes", () => {
  it.each(PREVIEWED)("%s answers with a preview and changes nothing", async (tool, args) => {
    const result = await h.call(tool, args);

    expect(result.isError, result.text).toBe(false);
    const preview = result.json<PreviewJson>();
    expect(preview).toMatchObject({ changed: false, preview: expect.stringMatching(/^This would /) as string });
    expect(preview.next).toContain(`call ${tool} again with the same arguments and confirm set to this token`);
    expect(Date.parse(preview.expires)).toBeGreaterThan(Date.now());
    expect(writes()).toEqual([]);
  });

  it.each(PREVIEWED)("%s makes the change when called again with the token", async (tool, args) => {
    const result = await h.confirmed(tool, args);

    expect(confirmToken(result)).toBeUndefined();
    expect(writes()).toHaveLength(1);
  });

  it.each([
    ["grimmory_toggle_all_locks", { bookIds: SMALL, locked: true }],
    ["grimmory_delete_authors", { authorIds: SMALL }],
  ])(`%s changes up to ${CONFIRM_ABOVE} items without a preview`, async (tool, args) => {
    h.fake.on("PUT", "/api/v1/books/metadata/toggle-all-lock", []);
    h.fake.on("DELETE", "/api/v1/authors", () => empty(204));

    const result = await h.call(tool, args);

    expect(result.isError, result.text).toBe(false);
    expect(confirmToken(result)).toBeUndefined();
    expect(writes()).toHaveLength(1);
  });

  it("lists what would change", async () => {
    const authors = await h.call("grimmory_delete_authors", { authorIds: LARGE });
    const values = await h.call("grimmory_delete_metadata_values", { metadataType: "moods", valuesToDelete: ["gloomy"] });
    const library = await h.call("grimmory_bulk_export_sidecar", { libraryId: 1 });

    expect(authors.json<PreviewJson>().preview).toBe(
      `This would delete ${LARGE.length} authors and remove them from every book they are linked to; this cannot be undone.`,
    );
    expect(authors.json<PreviewJson>().items).toEqual(LARGE.map((id) => `${id}: Author ${id}`));
    expect(values.json<PreviewJson>().items).toEqual(['"gloomy": 13 books']);
    expect(h.fake.find("GET", "/api/v1/books/page")!.query.getAll("facet")).toEqual(["mood:gloomy", "mood:gloomy"]);
    expect(library.json<PreviewJson>().preview).toBe(
      'This would write the sidecar file of every book in "Reading" (13 books), replacing the files that are there.',
    );
  });

  it("gives the token in a markdown preview too", async () => {
    const result = await h.call("grimmory_toggle_all_locks", { bookIds: LARGE, locked: false, response_format: "markdown" });

    expect(result.text).toMatch(/^Nothing was changed yet\. This would unlock every metadata field of 11 books\.\n\n- 1: /);
    expect(result.text).toMatch(/call grimmory_toggle_all_locks again with the same arguments and confirm: "[\w-]+\.[\w-]+", before /);
  });
});

describe("a token that does not confirm the call", () => {
  it("is refused when it was issued for other arguments, and nothing changes", async () => {
    const preview = await h.call("grimmory_delete_metadata_values", { metadataType: "moods", valuesToDelete: ["gloomy"] });

    const result = await h.call("grimmory_delete_metadata_values", {
      metadataType: "moods",
      valuesToDelete: ["cheerful"],
      confirm: confirmToken(preview),
    });

    expect(result.isError).toBe(true);
    expect(result.text).toBe(
      "Error: The confirm token was issued for other arguments; nothing was changed. A token confirms only the exact " +
        "call it was issued for. Make the call again without confirm for a new preview.",
    );
    expect(writes()).toEqual([]);
  });

  it("is refused when it was issued for another tool", async () => {
    const preview = await h.call("grimmory_delete_authors", { authorIds: LARGE });

    const result = await h.call("grimmory_unmatch_authors", { authorIds: LARGE, confirm: confirmToken(preview) });

    expect(result.text).toMatch(/^Error: The confirm token was issued for other arguments; nothing was changed\./);
    expect(writes()).toEqual([]);
  });

  it("is refused when it has expired", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const preview = await h.call("grimmory_recalculate_match_scores", {});
    vi.setSystemTime(Date.now() + CONFIRM_TTL_MS);

    const result = await h.call("grimmory_recalculate_match_scores", { confirm: confirmToken(preview) });

    expect(result.text).toBe(
      "Error: The confirm token has expired (a token is valid for 10 minutes); nothing was changed. Make the call " +
        "again without confirm for a new preview.",
    );
    expect(writes()).toEqual([]);
  });

  it("is refused when this server did not issue it, before anything is read", async () => {
    const result = await h.call("grimmory_delete_authors", { authorIds: LARGE, confirm: "abc.def" });

    expect(result.text).toMatch(/^Error: The confirm token was not issued by this server, or the server has restarted since/);
    expect(h.fake.apiRequests).toEqual([]);
  });
});
