// ============================================================================
// Sign-in against a real Grimmory, as integration/run.mjs starts and seeds it: the status tool, a refused password,
// and the sign-in by a proxy with Grimmory's remote authentication
// ============================================================================

import { afterAll, describe, expect, it } from "vitest";
import type { SignInStatus } from "../../src/services/grimmory-client.js";
import { accounts, connectAs, readSeed, type AccountName, type Connection } from "./helpers.js";

const DAY_MS = 24 * 60 * 60 * 1000;

const as = accounts();
const opened: Connection[] = [];
afterAll(async () => {
  await as.close();
  for (const connection of opened) await connection.close();
});

/** Starts a server with these settings in place of the account's; the proxy tests talk to Grimmory directly. */
async function connect(env: Record<string, string>): Promise<Connection> {
  const connection = await connectAs("reader", env);
  opened.push(connection);
  return connection;
}

describe("grimmory_get_sign_in_status", () => {
  it.each<AccountName>(["admin", "reader", "editor", "librarian", "outsider"])(
    "reports %s signed in with a password, for 30 days unless the session is used",
    async (account) => {
      const result = await as.call(account, "grimmory_get_sign_in_status");

      expect(result.isError, result.text).toBe(false);
      const status = result.json<SignInStatus>();
      const { username } = readSeed().accounts[account];
      expect(status).toMatchObject({
        method: "password",
        username,
        signedInAs: username,
        last: { what: "sign-in", ok: true },
        proxyHeaders: [],
      });
      expect(Date.parse(status.accessTokenExpires!) - Date.now()).toBeGreaterThan(DAY_MS / 12 - 5 * 60_000);
      expect(Math.abs(Date.parse(status.sessionExpires!) - Date.now() - 30 * DAY_MS)).toBeLessThan(5 * 60_000);
    },
  );
});

describe("a refused password", () => {
  it("leaves the server running: its tools give the reason, and it does not try again at once", async () => {
    const server = await connect({ GRIMMORY_USERNAME: "no-such-account", GRIMMORY_PASSWORD: "wrong" });

    const tool = await server.call("grimmory_list_libraries");
    const status = (await server.call("grimmory_get_sign_in_status")).json<SignInStatus>();

    expect(tool.isError).toBe(true);
    expect(tool.text).toMatch(/Sign-in failed \(401\)/);
    expect(status).toMatchObject({ method: "password", last: { what: "sign-in", ok: false } });
    expect(status).not.toHaveProperty("signedInAs");
    expect(Date.parse(status.retryAfter!) - Date.now()).toBeGreaterThan(14 * 60_000);
  });
});

describe("sign-in by a proxy", () => {
  const direct = () => ({ GRIMMORY_URL: readSeed().url, GRIMMORY_USERNAME: "", GRIMMORY_PASSWORD: "" });

  it("signs in as the account the proxy names, without a password", async () => {
    const { username } = readSeed().accounts.reader;
    const server = await connect({ ...direct(), GRIMMORY_HEADERS: `Remote-User: ${username}` });

    const status = (await server.call("grimmory_get_sign_in_status")).json<SignInStatus>();
    const libraries = await server.call("grimmory_list_libraries");

    expect(status).toMatchObject({ method: "proxy", signedInAs: username, proxyHeaders: ["Remote-User"] });
    expect(status).not.toHaveProperty("username");
    expect(libraries.isError, libraries.text).toBe(false);
    expect(libraries.text).toBe((await as.call("reader", "grimmory_list_libraries")).text);
  });

  it("explains a proxy that names no account", async () => {
    const server = await connect(direct());

    const result = await server.call("grimmory_list_libraries");

    expect(result.isError).toBe(true);
    expect(result.text).toContain("Sign-in by the proxy failed (400): Remote-User header is missing.");
  });
});
