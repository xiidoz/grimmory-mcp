// ============================================================================
// Signing in with a session the login command stored (fetch is stubbed; no Grimmory is contacted)
// ============================================================================

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GrimmoryClient } from "../src/services/grimmory-client.js";
import { SessionStore, type StoredSession } from "../src/services/session-store.js";
import { BASE_URL, FakeGrimmory, apiError, fakeJwt, json } from "./helpers/fake-grimmory.js";

let fake: FakeGrimmory;
let dir: string;
let store: SessionStore;

beforeEach(() => {
  fake = new FakeGrimmory();
  vi.stubGlobal("fetch", fake.fetch);
  dir = mkdtempSync(join(tmpdir(), "grimmory-mcp-stored-"));
  store = new SessionStore(join(dir, "session.json"));
});

afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});

/** A refresh token as Grimmory issues it: usable from `notBefore` seconds on. */
function refreshJwt(id: string, notBefore = -1): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  return `${encode({ alg: "HS256" })}.${encode({ sub: "reader", jti: id, nbf: now + notBefore, exp: now + 30 * 86400 })}.signature`;
}

async function storeSession(overrides: Partial<StoredSession> = {}): Promise<StoredSession> {
  const stored: StoredSession = {
    url: BASE_URL,
    username: "reader",
    source: "password",
    accessToken: fakeJwt(),
    refreshToken: refreshJwt("first"),
    headers: {},
    updated: new Date().toISOString(),
    ...overrides,
  };
  await store.update((sessions) => ({ sessions: [...sessions, stored], result: undefined }));
  return stored;
}

function makeClient(overrides: ConstructorParameters<typeof GrimmoryClient>[0] = {}) {
  return new GrimmoryClient({ baseUrl: BASE_URL, sessionFile: store.file, timeoutMs: 2000, longTimeoutMs: 2000, ...overrides });
}

/** Grimmory's refresh: each refresh token works once. */
function rotateRefreshTokens(): { used: string[] } {
  const used: string[] = [];
  let next = 0;
  fake.on("POST", "/api/v1/auth/refresh", (request) => {
    const token = (request.body as { refreshToken: string }).refreshToken;
    if (used.includes(token)) return apiError(401, "Invalid or expired refresh token");
    used.push(token);
    return json({ accessToken: fakeJwt(), refreshToken: refreshJwt(`renewed-${++next}`), expires: 7200 });
  });
  return { used };
}

describe("signing in with a stored session", () => {
  it("uses the stored tokens and headers, without signing in", async () => {
    const stored = await storeSession({ headers: { "CF-Access-Client-Id": "id" } });
    fake.on("GET", "/api/v1/libraries", []);

    const result = await makeClient({ headers: { "X-Extra": "1" } }).get("libraries");

    expect(result.success).toBe(true);
    const request = fake.single();
    expect(request.headers.get("authorization")).toBe(`Bearer ${stored.accessToken}`);
    expect(request.headers.get("cf-access-client-id")).toBe("id");
    expect(request.headers.get("x-extra")).toBe("1");
    expect(fake.requests.map((r) => r.path)).toEqual(["/api/v1/users/me", "/api/v1/libraries"]);
  });

  it("lets GRIMMORY_HEADERS override a stored header of the same name", async () => {
    await storeSession({ headers: { "X-Token": "stored" } });
    fake.on("GET", "/api/v1/libraries", []);

    await makeClient({ headers: { "x-token": "settings" } }).get("libraries");

    expect(fake.single().headers.get("x-token")).toBe("settings");
  });

  it("signs in with a password instead, when one is set", async () => {
    await storeSession();
    fake.on("GET", "/api/v1/libraries", []);

    await makeClient({ username: "reader", password: "secret" }).get("libraries");

    expect(fake.loginCount).toBe(1);
  });

  it("takes the account's session when a username is set, and asks for one when the address has several", async () => {
    await storeSession();
    const editor = await storeSession({ username: "editor", accessToken: fakeJwt(3600, "editor") });
    fake.on("GET", "/api/v1/libraries", []);

    await makeClient({ username: "editor" }).get("libraries");
    const unclear = await makeClient().get("libraries");

    expect(fake.find("GET", "/api/v1/libraries")?.headers.get("authorization")).toBe(`Bearer ${editor.accessToken}`);
    expect(unclear.success).toBe(false);
    if (!unclear.success) expect(unclear.error).toContain("holds sessions for several accounts");
  });

  it("finds a session stored after the server started", async () => {
    fake.on("GET", "/api/v1/public-settings", { remoteAuthEnabled: false });
    fake.on("GET", "/api/v1/libraries", []);
    const client = makeClient();

    const before = await client.get("libraries");
    await storeSession();
    const after = await client.get("libraries");

    expect(before.success).toBe(false);
    if (!before.success) {
      expect(before.error).toContain(`no session for ${BASE_URL} is stored in ${store.file}`);
      expect(before.error).toContain("Sign in once in a terminal with this server's login command");
    }
    expect(after.success).toBe(true);
  });

  it("reports the stored session", async () => {
    await storeSession({ source: "refresh-token", headers: { "CF-Access-Client-Secret": "hunter2" } });

    const status = await makeClient().signInStatus();

    expect(status).toMatchObject({
      method: "session",
      session: { file: store.file, source: "refresh-token" },
      signedInAs: "reader",
      proxyHeaders: ["CF-Access-Client-Secret"],
    });
    expect(JSON.stringify(status)).not.toContain("hunter2");
  });
});

describe("renewing a stored session", () => {
  it("renews an expired access token and stores the new tokens", async () => {
    const { used } = rotateRefreshTokens();
    const stored = await storeSession({ accessToken: fakeJwt(-10) });
    fake.on("GET", "/api/v1/libraries", []);

    const result = await makeClient().get("libraries");

    expect(result.success).toBe(true);
    expect(used).toEqual([stored.refreshToken]);
    const [renewed] = await store.read();
    expect(renewed!.refreshToken).not.toBe(stored.refreshToken);
    expect(fake.find("GET", "/api/v1/libraries")?.headers.get("authorization")).toBe(`Bearer ${renewed!.accessToken}`);
  });

  it("sends a refresh token once when two clients renew at the same time", async () => {
    const { used } = rotateRefreshTokens();
    await storeSession({ accessToken: fakeJwt(-10) });
    fake.on("GET", "/api/v1/libraries", []);

    const results = await Promise.all([makeClient().get("libraries"), makeClient().get("libraries")]);

    expect(results.map((result) => result.success)).toEqual([true, true]);
    expect(used).toHaveLength(1);
  });

  it("uses tokens another process renewed meanwhile", async () => {
    const { used } = rotateRefreshTokens();
    await storeSession();
    fake.on("GET", "/api/v1/libraries", []);
    const client = makeClient();
    await client.get("libraries");
    // Another process renews the session; this client's access token is then refused.
    const renewed = fakeJwt();
    await store.update((sessions) => ({
      sessions: sessions.map((stored) => ({ ...stored, accessToken: renewed, refreshToken: refreshJwt("elsewhere") })),
      result: undefined,
    }));
    let calls = 0;
    fake.on("GET", "/api/v1/libraries", () => (++calls === 1 ? apiError(401, "Token expired") : json([])));

    const result = await client.get("libraries");

    expect(result.success).toBe(true);
    expect(used).toEqual([]);
    expect(fake.apiRequests.at(-1)?.headers.get("authorization")).toBe(`Bearer ${renewed}`);
  });

  it("says that a refused session has ended, and does not send it again", async () => {
    fake.on("POST", "/api/v1/auth/refresh", apiError(401, "Invalid or expired refresh token"));
    await storeSession({ accessToken: fakeJwt(-10) });
    const client = makeClient();

    const first = await client.get("libraries");
    const second = await client.get("libraries");

    for (const result of [first, second]) {
      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toMatch(/The session stored for "reader" at .* has ended/);
    }
    expect(fake.requests.filter((r) => r.path === "/api/v1/auth/refresh")).toHaveLength(1);
    expect(fake.loginCount).toBe(0);
  });

  it("does not send a refresh token before Grimmory accepts it", async () => {
    rotateRefreshTokens();
    await storeSession({ accessToken: fakeJwt(-10), refreshToken: refreshJwt("young", 100) });

    const result = await makeClient().get("libraries");

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toContain("can be renewed only from");
    expect(fake.find("POST", "/api/v1/auth/refresh")).toBeUndefined();
  });

  it("signs in another way once the session is deleted", async () => {
    await storeSession();
    fake.on("GET", "/api/v1/public-settings", { remoteAuthEnabled: true });
    fake.on("GET", "/api/v1/auth/remote", () => json({ accessToken: fakeJwt(3600, "proxy-user"), refreshToken: fakeJwt(86400) }));
    let calls = 0;
    fake.on("GET", "/api/v1/libraries", () => (++calls === 2 ? apiError(401, "Token expired") : json([])));
    const client = makeClient();
    await client.get("libraries");
    await store.update(() => ({ sessions: [], result: undefined }));

    const result = await client.get("libraries");

    expect(result.success).toBe(true);
    expect((await client.signInStatus()).method).toBe("proxy");
  });
});
