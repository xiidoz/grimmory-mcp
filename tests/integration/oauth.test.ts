// ============================================================================
// OAuth for `grimmory-mcp http` against a real Grimmory, as integration/run.mjs starts and seeds it: accounts sign in
// on the server's page with their passwords or with single sign-on through Dex, each client acts as its own account,
// a refresh renews the grant's Grimmory session, and signing out everywhere ends a grant. The last test waits until
// Grimmory accepts the grants' refresh tokens: 2 minutes after the sign-in. The server goes to Grimmory directly, not
// through record.ts's proxy, on the port whose callback integration/dex.json allows.
// ============================================================================

import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Client } from "@modelcontextprotocol/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readHttpSettings, startHttpServer, type HttpServer } from "../../src/http.js";
import type { GrantFile } from "../../src/services/grant-store.js";
import { GrimmoryClient } from "../../src/services/grimmory-client.js";
import {
  TestProvider,
  admitted,
  authorizeClient,
  connectClient,
  location,
  refresh,
  signInOnPage,
  signInWithSsoOnPage,
} from "../helpers/oauth-client.js";
import { asAdmin, readSeed, signInAtDex } from "./helpers.js";

/** Grimmory accepts a refresh token from 2 minutes after it issued it. */
const REFRESH_DELAY_MS = 2 * 60_000;
/** Dex sends the browser back only to an address it knows: http://127.0.0.1:53641/mcp/oauth2-callback. */
const PORT = 53641;

const dir = mkdtempSync(join(tmpdir(), "grimmory-mcp-it-oauth-"));
const grantsFile = join(dir, "grants.json");
// An account of its own, since it signs out everywhere.
const account = { username: `oauth-${randomBytes(3).toString("hex")}`, password: randomBytes(12).toString("hex") };

let server: HttpServer;
let publicUrl: string;
/** The grant that signing out everywhere ends, and the reader's, which a refresh renews; with when each began. */
let ending: { provider: TestProvider; since: number };
let renewing: { provider: TestProvider; since: number } | undefined;
const clients: Client[] = [];

async function signIn(username: string, password: string, access = "read-write"): Promise<{ client: Client; provider: TestProvider }> {
  const provider = new TestProvider();
  const client = await authorizeClient(server.url, provider, { username, password, access });
  clients.push(client);
  return { client, provider };
}

async function libraryNames(client: Client): Promise<string[]> {
  const result = await client.callTool({ name: "grimmory_list_libraries", arguments: {} });
  expect(result.isError, JSON.stringify(result.content)).not.toBe(true);
  return (result.structuredContent as { content: { name: string }[] }).content.map((library) => library.name).sort();
}

async function toolNames(client: Client): Promise<string[]> {
  return (await client.listTools()).tools.map((tool) => tool.name);
}

function grants(): GrantFile["grants"] {
  return (JSON.parse(readFileSync(grantsFile, "utf8")) as GrantFile).grants;
}

beforeAll(async () => {
  await asAdmin("POST", "auth/register", {
    ...account,
    name: "OAuth",
    email: `${account.username}@example.com`,
    selectedLibraries: [readSeed().libraries.Reading.id],
  });
  publicUrl = `http://127.0.0.1:${PORT}`;
  // The server has no account of its own: it signs accounts in on its page.
  server = await startHttpServer({
    client: new GrimmoryClient({ baseUrl: readSeed().url }),
    readOnly: false,
    disabled: new Set(),
    settings: readHttpSettings({ GRIMMORY_MCP_PUBLIC_URL: publicUrl, GRIMMORY_MCP_HTTP_PORT: String(PORT), GRIMMORY_MCP_GRANTS_FILE: grantsFile }),
  });
  // First, so that Grimmory accepts its refresh token as early as possible.
  ending = { provider: (await signIn(account.username, account.password)).provider, since: Date.now() };
});

afterAll(async () => {
  for (const client of clients) await client.close().catch(() => undefined);
  await server?.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("OAuth with password sign-in", () => {
  it("lets each account sign in on the page, and act as itself", async () => {
    const { reader, outsider } = readSeed().accounts;
    const asReader = await signIn(reader.username, reader.password);
    renewing = { provider: asReader.provider, since: Date.now() };
    const asOutsider = (await signIn(outsider.username, outsider.password)).client;

    expect(await libraryNames(asReader.client)).toEqual(["Reading"]);
    expect(await libraryNames(asOutsider)).toEqual(["Workbench"]);
    // The outsider may edit metadata; the reader has no permissions.
    expect(await toolNames(asOutsider)).toContain("grimmory_update_book_metadata");
    expect(await toolNames(asReader.client)).not.toContain("grimmory_update_book_metadata");
    expect(grants().map((grant) => grant.username).sort()).toEqual([account.username, outsider.username, reader.username].sort());
  });

  it("gives a client allowed to read only the reading tools", async () => {
    const { outsider } = readSeed().accounts;
    const reading = (await signIn(outsider.username, outsider.password, "read")).client;
    const tools = await toolNames(reading);
    expect(tools).toContain("grimmory_list_books");
    expect(tools).not.toContain("grimmory_update_book_metadata");
  });

  it("shows the page again when Grimmory refuses the password", async () => {
    const provider = new TestProvider();
    await expect(connectClient(server.url, provider)).rejects.toThrow();
    const page = await signInOnPage(provider.authorizationUrl!, { username: account.username, password: "wrong-password" });
    expect(page.status).toBe(200);
    expect(page.html).toContain("Wrong username or password");
    // The right password still works on the same page's next form.
    expect(location(await signInOnPage(provider.authorizationUrl!, account)).searchParams.get("code")).toBeTruthy();
  });

  it("lets an account sign in with Grimmory's single sign-on through Dex, and act as itself", async () => {
    const client = await authorizeClient(server.url, new TestProvider(), (url) => signInWithSsoOnPage(url, signInAtDex, { access: "read" }));
    clients.push(client);
    const status = (await client.callTool({ name: "grimmory_get_sign_in_status", arguments: {} })).structuredContent;
    expect(status).toMatchObject({ method: "grant", signedInAs: readSeed().sso.username, grant: { access: "read", signedInWith: "oidc" } });
    // The account Grimmory made for the single sign-on user, as the seed set it up, with read access only.
    expect(await libraryNames(client)).toEqual(["Reading"]);
    expect(await toolNames(client)).not.toContain("grimmory_update_book_metadata");
  });

  it(
    "renews a grant's Grimmory session at a refresh, and ends a grant once its account signed out everywhere",
    async () => {
      const since = Math.max(ending.since, renewing!.since);
      await new Promise((resolve) => setTimeout(resolve, Math.max(0, since + REFRESH_DELAY_MS + 5_000 - Date.now())));

      // The reader's grant: the refresh renews its Grimmory session, and the new tokens work.
      const reader = renewing!.provider;
      const before = grants().find((grant) => grant.username === readSeed().accounts.reader.username)!.grimmory.refreshToken;
      const renewed = await refresh(publicUrl, reader.info!.client_id, reader.saved!.refresh_token!);
      expect(renewed.status, JSON.stringify(renewed.body)).toBe(200);
      expect(grants().find((grant) => grant.username === readSeed().accounts.reader.username)!.grimmory.refreshToken).not.toBe(before);
      expect(await admitted(publicUrl, renewed.body.access_token as string)).toBe(true);

      // Sign the account out everywhere, as `logout --everywhere` does.
      const own = new GrimmoryClient({ baseUrl: readSeed().url, username: account.username, password: account.password });
      expect((await own.authenticate()).success).toBe(true);
      expect((await own.post("auth/logout")).success).toBe(true);

      const { provider } = ending;
      const refused = await refresh(publicUrl, provider.info!.client_id, provider.saved!.refresh_token!);
      expect(refused.body.error).toBe("invalid_grant");
      expect(refused.body.error_description).toContain("signed out everywhere");
      expect(await admitted(publicUrl, provider.saved!.access_token)).toBe(false);
      expect(grants().map((grant) => grant.username)).not.toContain(account.username);
    },
    REFRESH_DELAY_MS + 60_000,
  );
});
