// ============================================================================
// The tools offered by the account's permissions, which Grimmory reports after each sign-in
// ============================================================================

import { afterEach, describe, expect, it, vi } from "vitest";
import { ACCOUNT_REREAD_MS } from "../src/constants.js";
import { readAccount } from "../src/permissions.js";
import { apiError, createHarness, webAppPage, type Harness } from "./helpers/fake-grimmory.js";
import { recordedAnswer } from "./helpers/recorded.js";

interface UserAnswer {
  permissions: Record<string, unknown>;
}

/** What Grimmory answers for the editor, who has only the "Edit Single Metadata" permission. */
const editor = () => recordedAnswer<UserAnswer>("user-editor");

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function toolNames(): Promise<string[]> {
  return (await harness!.mcp.listTools()).tools.map((tool) => tool.name);
}

/** Counts the client's notices that the tool list changed. */
function countListChanges(): { count: number } {
  const changes = { count: 0 };
  harness!.mcp.setNotificationHandler("notifications/tools/list_changed", () => {
    changes.count += 1;
  });
  return changes;
}

describe("readAccount", () => {
  it("reads the permissions an account has and the libraries it sees", () => {
    const account = readAccount(editor());

    expect(account?.permissions).toContain("canEditMetadata");
    expect(account?.permissions).not.toContain("canBulkEditMetadata");
    expect(account?.permissions).not.toContain("admin");
    expect(account?.libraries.map((library) => library.name).sort()).toEqual(["Reading", "Workbench"]);
    expect(readAccount(recordedAnswer("user-admin"))?.permissions).toContain("admin");
  });

  it("reads nothing from an answer without permissions", () => {
    expect(readAccount(undefined)).toBeUndefined();
    expect(readAccount("<!doctype html>")).toBeUndefined();
    expect(readAccount({ id: 1, username: "reader" })).toBeUndefined();
  });
});

describe("the tool list", () => {
  it("leaves out the tools whose permission the account lacks, once it is signed in, and tells the client once", async () => {
    harness = await createHarness();
    harness.fake.on("GET", "/api/v1/users/me", editor());
    const changes = countListChanges();
    expect(await toolNames()).toContain("grimmory_bulk_edit_metadata");

    await harness.client.authenticate();

    const names = await toolNames();
    expect(names).toEqual(expect.arrayContaining(["grimmory_list_books", "grimmory_update_book_metadata"]));
    for (const name of ["grimmory_bulk_edit_metadata", "grimmory_toggle_all_locks", "grimmory_get_stats"]) {
      expect(names).not.toContain(name);
    }
    expect(names).not.toContain("grimmory_recalculate_match_scores");
    await vi.waitFor(() => expect(changes.count).toBe(1));
  });

  it("offers every tool to an admin", async () => {
    harness = await createHarness();
    const before = await toolNames();

    await harness.client.authenticate();

    expect(await toolNames()).toEqual(before);
  });

  it("keeps every tool when Grimmory does not report the permissions, and logs why", async () => {
    harness = await createHarness();
    harness.fake.on("GET", "/api/v1/users/me", () => webAppPage());
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const before = await toolNames();

    await harness.client.authenticate();

    expect(await toolNames()).toEqual(before);
    expect(stderr.mock.calls.map(([text]) => String(text)).join("")).toMatch(
      /did not report the account's permissions .*every tool stays on/,
    );
  });

  it("follows a permission taken away, read again after Grimmory refuses a request, at most once a minute", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    harness = await createHarness();
    const { fake } = harness;
    fake.on("GET", "/api/v1/users/me", editor());
    await harness.client.authenticate();
    const changes = countListChanges();
    expect(await toolNames()).toContain("grimmory_update_book_metadata");

    const taken = editor();
    taken.permissions.canEditMetadata = false;
    fake.on("GET", "/api/v1/users/me", taken);
    fake.on("GET", "/api/v1/books/1", apiError(403, "Access denied"));
    const reads = () => fake.requests.filter((request) => request.path === "/api/v1/users/me").length;

    await harness.call("grimmory_get_book", { bookId: 1 });
    expect(reads()).toBe(1);

    vi.setSystemTime(Date.now() + ACCOUNT_REREAD_MS);
    await harness.call("grimmory_get_book", { bookId: 1 });
    expect(reads()).toBe(2);
    expect(await toolNames()).not.toContain("grimmory_update_book_metadata");
    await vi.waitFor(() => expect(changes.count).toBe(1));
  });

  it("keeps the tools that the settings turn off off, whatever the account may do", async () => {
    harness = await createHarness({ readOnly: true, disable: ["grimmory_get_stats"] });

    await harness.client.authenticate();

    const names = await toolNames();
    expect(names).toContain("grimmory_list_books");
    expect(names).not.toContain("grimmory_update_book_metadata");
    expect(names).not.toContain("grimmory_get_stats");
  });

  it("names the permission a tool needs at the end of its description", async () => {
    harness = await createHarness();

    const tools = new Map((await harness.mcp.listTools()).tools.map((tool) => [tool.name, tool.description ?? ""]));

    expect(tools.get("grimmory_update_book_metadata")).toMatch(/ Needs the "Edit Single Metadata" permission or admin\.$/);
    expect(tools.get("grimmory_bulk_edit_metadata")).toMatch(/ Needs the "Access Bulk Metadata Editor" permission or admin\.$/);
    expect(tools.get("grimmory_recalculate_match_scores")).toMatch(/ Admins only\.$/);
    expect(tools.get("grimmory_move_files")).toMatch(/ Needs the "Manage Library" and "Move\/Organize Files" permissions, or admin\.$/);
    expect(tools.get("grimmory_list_books")).not.toMatch(/permission/);
  });

  it("offers a tool that needs two permissions only to an account with both", async () => {
    harness = await createHarness();
    const withPermissions = (permissions: Record<string, boolean>) => {
      const answer = editor();
      answer.permissions = { ...answer.permissions, ...permissions };
      return answer;
    };

    harness.fake.on("GET", "/api/v1/users/me", withPermissions({ canManageLibrary: true }));
    await harness.client.authenticate();
    const one = await toolNames();
    harness.fake.on("GET", "/api/v1/users/me", withPermissions({ canManageLibrary: true, canMoveOrganizeFiles: true }));
    await harness.client.authenticate();
    const both = await toolNames();

    expect(one).toContain("grimmory_find_duplicates");
    expect(one).not.toContain("grimmory_move_files");
    expect(both).toContain("grimmory_move_files");
  });
});

describe("grimmory_get_sign_in_status", () => {
  it("shows the permissions and libraries of the account", async () => {
    harness = await createHarness();
    harness.fake.on("GET", "/api/v1/users/me", editor());
    await harness.client.authenticate();

    const markdown = await harness.call("grimmory_get_sign_in_status", { response_format: "markdown" });
    const status = (await harness.call("grimmory_get_sign_in_status")).json<{
      account: { permissions: string[]; libraries: string[] };
    }>();

    expect(markdown.text).toMatch(/- \*\*Permissions:\*\* .*Edit Single Metadata.*; tools that need others are left out\./);
    expect(markdown.text).toMatch(/- \*\*Libraries:\*\* (Reading, Workbench|Workbench, Reading)\n/);
    expect(status.account.permissions).toContain("Edit Single Metadata");
    expect(status.account.permissions).not.toContain("Full Administrator Access");
  });

  it("says that an admin may do everything in every library", async () => {
    harness = await createHarness();
    await harness.client.authenticate();

    const markdown = await harness.call("grimmory_get_sign_in_status", { response_format: "markdown" });
    const status = (await harness.call("grimmory_get_sign_in_status")).json<{ account: { permissions: string[] } }>();

    expect(markdown.text).toContain("- **Permissions:** all, as an admin\n- **Libraries:** all, as an admin\n");
    expect(status.account.permissions).toContain("Full Administrator Access");
  });
});
