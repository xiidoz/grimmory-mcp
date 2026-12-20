// ============================================================================
// The tools each account is offered, by the permissions that Grimmory reports for it after the sign-in
// ============================================================================

import { afterAll, describe, expect, it } from "vitest";
import type { SignInStatus } from "../../src/services/grimmory-client.js";
import { createGrimmoryServer, GrimmoryClient } from "../../src/lib.js";
import { PERMISSION_LABELS, type Permission } from "../../src/permissions.js";
import { accounts, readSeed, type AccountName } from "./helpers.js";

const ACCOUNTS: AccountName[] = ["admin", "reader", "editor", "librarian", "outsider"];

const as = accounts();
afterAll(() => as.close());

/** Every tool, and the permission each needs; building the server sends no request. */
const { tools } = createGrimmoryServer(
  new GrimmoryClient({ baseUrl: "http://127.0.0.1", username: "-", password: "-", timeoutMs: 1, longTimeoutMs: 1 }),
);

/** What the seed let the account do, by Grimmory's names for it: permissionEditMetadata becomes canEditMetadata. */
function granted(account: AccountName): Permission[] {
  if (account === "admin") return ["admin"];
  return readSeed().roles[account].permissions.map((name) => name.replace(/^permission/, "can") as Permission);
}

describe("the tool list", () => {
  it.each(ACCOUNTS)("offers %s the tools that need no permission or only ones it has", async (account) => {
    const permissions = granted(account);
    const expected = tools.registered.filter((name) => {
      const needed = tools.permissions.get(name) ?? [];
      return permissions.includes("admin") || needed.every((permission) => permissions.includes(permission));
    });

    expect((await as.listTools(account)).sort()).toEqual(expected.sort());
  });
});

describe("grimmory_get_sign_in_status", () => {
  it.each(ACCOUNTS)("reports the permissions and libraries of %s", async (account) => {
    const result = await as.call(account, "grimmory_get_sign_in_status");

    expect(result.isError, result.text).toBe(false);
    const status = result.json<SignInStatus>();
    expect(status.account?.permissions).toEqual(
      expect.arrayContaining(granted(account).map((permission) => PERMISSION_LABELS[permission])),
    );
    if (account !== "admin") expect(status.account?.libraries.sort()).toEqual(readSeed().roles[account].libraries.sort());
  });
});
