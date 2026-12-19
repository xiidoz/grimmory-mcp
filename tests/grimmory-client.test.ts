// ============================================================================
// GrimmoryClient: configuration, sign-in, requests and event streams
// (fetch is stubbed; no Grimmory is contacted)
// ============================================================================

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ConfigurationError,
  GrimmoryClient,
  apiPath,
  normaliseBaseUrl,
  parseHeaders,
  readClientConfig,
} from "../src/services/grimmory-client.js";
import { BASE_URL, FakeGrimmory, apiError, empty, eventStream, fakeJwt, json, webAppPage } from "./helpers/fake-grimmory.js";

let fake: FakeGrimmory;

function makeClient(overrides: Partial<ConstructorParameters<typeof GrimmoryClient>[0]> = {}) {
  return new GrimmoryClient({ baseUrl: BASE_URL, username: "reader", password: "secret", timeoutMs: 2000, longTimeoutMs: 2000, ...overrides });
}

beforeEach(() => {
  fake = new FakeGrimmory();
  vi.stubGlobal("fetch", fake.fetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("configuration", () => {
  const env = { GRIMMORY_URL: "https://books.example.org", GRIMMORY_USERNAME: "reader", GRIMMORY_PASSWORD: "secret" };

  const dir = mkdtempSync(join(tmpdir(), "grimmory-mcp-config-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const file = (name: string, text: string) => {
    const path = join(dir, name);
    writeFileSync(path, text);
    return path;
  };

  it("reads URL, username, password, session file and timeouts", () => {
    expect(readClientConfig({ ...env, GRIMMORY_TIMEOUT_MS: "5000", GRIMMORY_MCP_SESSION_FILE: "/sessions/session.json" })).toEqual({
      baseUrl: "https://books.example.org",
      username: "reader",
      password: "secret",
      passwordSource: "environment",
      headers: {},
      sessionFile: "/sessions/session.json",
      timeoutMs: 5000,
      longTimeoutMs: 50000,
    });
  });

  it("refuses a relative session file", () => {
    expect(() => readClientConfig({ ...env, GRIMMORY_MCP_SESSION_FILE: "session.json" })).toThrow(
      "GRIMMORY_MCP_SESSION_FILE must be an absolute path.",
    );
  });

  it("reads the password from a file, without the line break at its end", () => {
    const { GRIMMORY_PASSWORD: _password, ...rest } = env;
    const config = readClientConfig({ ...rest, GRIMMORY_PASSWORD_FILE: file("password", "pass word \r\n") });

    expect(config).toMatchObject({ password: "pass word ", passwordSource: "file" });
  });

  it("refuses a password and a password file together, an empty file and one it cannot read", () => {
    const path = file("both", "secret");
    expect(() => readClientConfig({ ...env, GRIMMORY_PASSWORD_FILE: path })).toThrow(/GRIMMORY_PASSWORD or GRIMMORY_PASSWORD_FILE/);
    const { GRIMMORY_PASSWORD: _password, ...rest } = env;
    expect(() => readClientConfig({ ...rest, GRIMMORY_PASSWORD_FILE: file("empty", "\n") })).toThrow(/is empty/);
    expect(() => readClientConfig({ ...rest, GRIMMORY_PASSWORD_FILE: join(dir, "missing") })).toThrow(
      /GRIMMORY_PASSWORD_FILE names a file that cannot be read: .*missing \(ENOENT\)/,
    );
  });

  it("leaves out the password, for a sign-in by the proxy, when neither is set", () => {
    const config = readClientConfig({ GRIMMORY_URL: "https://books.example.org" });

    expect(config).not.toHaveProperty("password");
    expect(config).not.toHaveProperty("username");
  });

  it("reads proxy headers from the environment or a file", () => {
    expect(readClientConfig({ ...env, GRIMMORY_HEADERS: "CF-Access-Client-Id: id\nCF-Access-Client-Secret: s:e:c" }).headers).toEqual({
      "CF-Access-Client-Id": "id",
      "CF-Access-Client-Secret": "s:e:c",
    });
    const path = file("headers", "\uFEFFProxy-Authorization: Basic abc=\r\n\r\n");
    expect(readClientConfig({ ...env, GRIMMORY_HEADERS_FILE: path }).headers).toEqual({ "Proxy-Authorization": "Basic abc=" });
  });

  it("accepts GRIMMORY_EMAIL as a deprecated name for the username", () => {
    const { GRIMMORY_USERNAME: _username, ...rest } = env;
    expect(readClientConfig({ ...rest, GRIMMORY_EMAIL: "reader" }).username).toBe("reader");
  });

  it("names every missing variable", () => {
    expect(() => readClientConfig({})).toThrow(ConfigurationError);
    expect(() => readClientConfig({})).toThrow(/^Missing required environment variables: GRIMMORY_URL\./);
    expect(() => readClientConfig({ GRIMMORY_PASSWORD: "secret" })).toThrow(
      /^Missing required environment variables: GRIMMORY_URL, GRIMMORY_USERNAME\./,
    );
  });

  it("refuses timeouts that are not positive whole numbers", () => {
    expect(() => readClientConfig({ ...env, GRIMMORY_LONG_TIMEOUT_MS: "soon" })).toThrow(/GRIMMORY_LONG_TIMEOUT_MS/);
  });

  it("normalises the base URL", () => {
    expect(normaliseBaseUrl("https://books.example.org/")).toBe("https://books.example.org");
    expect(normaliseBaseUrl("https://books.example.org/api/v1/")).toBe("https://books.example.org");
    expect(normaliseBaseUrl(" https://example.org/grimmory/ ")).toBe("https://example.org/grimmory");
    expect(() => normaliseBaseUrl("books.example.org")).toThrow(ConfigurationError);
    expect(() => normaliseBaseUrl("ftp://books.example.org")).toThrow(/http/);
    expect(() => normaliseBaseUrl("https://books.example.org/?x=1")).toThrow(/query/);
  });
});

describe("proxy headers", () => {
  it("takes one header per line and skips empty lines", () => {
    expect(parseHeaders("\n  X-One:  a b  \r\nX-Two:c\n")).toEqual({ "X-One": "a b", "X-Two": "c" });
  });

  it("refuses Authorization and the headers the server sets itself", () => {
    expect(() => parseHeaders("authorization: Basic abc")).toThrow(/must not set Authorization: it carries Grimmory's own token/);
    for (const name of ["Host", "Origin", "Content-Type", "Content-Length"]) {
      expect(() => parseHeaders(`${name}: x`)).toThrow(`GRIMMORY_HEADERS must not set ${name}`);
    }
  });

  it("names the line of a malformed header, never its value", () => {
    const attempts = ["X-Secret no colon", ": hunter2", "X-Secret:", "X Secret: hunter2", "X-Secret: hun\u0000ter2", "X-Secret: a\nx-secret: b"];
    for (const text of attempts) {
      let message = "";
      try {
        parseHeaders(text);
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message, text).not.toBe("");
      expect(message, text).not.toContain("hunter2");
      expect(message, text).not.toContain("hun");
    }
    expect(() => parseHeaders("X-One: a\n\nbroken")).toThrow(/^GRIMMORY_HEADERS, line 3:/);
    expect(() => parseHeaders("X-One: a\nx-one: b")).toThrow("GRIMMORY_HEADERS sets x-one twice.");
  });
});

describe("paths", () => {
  it("encodes each value as one segment", () => {
    expect(apiPath`authors/${"A/B"}/x`).toBe("authors/A%2FB/x");
    expect(apiPath`books/${42}/metadata`).toBe("books/42/metadata");
  });

  it("refuses values that resolve as dot segments", () => {
    for (const value of ["..", ".", "%2e%2e", "%2E.", ""]) {
      expect(() => apiPath`books/${value}`).toThrow();
    }
  });

  it("repeats array parameters and skips empty ones", () => {
    const client = makeClient();
    expect(client.buildUrl("notebook", { types: ["NOTE", "BOOKMARK"], bookId: undefined, search: null, page: 0 })).toBe(
      `${BASE_URL}/api/v1/notebook?types=NOTE&types=BOOKMARK&page=0`,
    );
  });

  it("refuses paths with dot segments, queries or fragments", () => {
    const client = makeClient();
    for (const path of ["../x", "books/1/../2", "books/%2e%2e/x", "books/1?x=1", "books/1#x"]) {
      expect(() => client.buildUrl(path)).toThrow(/Refusing/);
    }
  });
});

describe("sign-in", () => {
  it("signs in with the username", async () => {
    const result = await makeClient().authenticate();

    expect(result.success).toBe(true);
    expect(fake.requests[0]!.body).toEqual({ username: "reader", password: "secret" });
  });

  it("explains a refused e-mail address", async () => {
    fake.on("POST", "/api/v1/auth/login", apiError(401, "Invalid credentials"));

    const result = await makeClient({ username: "reader@example.org" }).authenticate();

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toContain("set GRIMMORY_USERNAME to the username");
  });

  it("notices a URL that serves a web page instead of the API", async () => {
    fake.on("POST", "/api/v1/auth/login", () => webAppPage());

    const result = await makeClient().authenticate();

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toContain("Check GRIMMORY_URL");
  });

  it("signs in on the first request and refreshes an expiring token, reading the account's permissions each time", async () => {
    fake.on("POST", "/api/v1/auth/login", () => json({ accessToken: fakeJwt(10), refreshToken: fakeJwt(86400) }));
    fake.on("POST", "/api/v1/auth/refresh", () => json({ accessToken: fakeJwt(), refreshToken: fakeJwt(86400) }));
    fake.on("GET", "/api/v1/libraries", []);
    const client = makeClient();

    await client.get("libraries");
    await client.get("libraries");

    expect(fake.requests.map((r) => r.path)).toEqual([
      "/api/v1/auth/login",
      "/api/v1/users/me",
      "/api/v1/libraries",
      "/api/v1/auth/refresh",
      "/api/v1/users/me",
      "/api/v1/libraries",
    ]);
  });

  it("signs in again when the refresh is refused, and retries a 401 once", async () => {
    let calls = 0;
    fake.on("GET", "/api/v1/libraries", () => (++calls === 1 ? apiError(401, "Token expired") : json([])));
    fake.on("POST", "/api/v1/auth/refresh", apiError(401, "Invalid refresh token"));
    const client = makeClient();

    const result = await client.get("libraries");

    expect(result.success).toBe(true);
    expect(fake.loginCount).toBe(2);
    expect(fake.requests.map((r) => r.path)).toEqual([
      "/api/v1/auth/login",
      "/api/v1/users/me",
      "/api/v1/libraries",
      "/api/v1/auth/refresh",
      "/api/v1/auth/login",
      "/api/v1/users/me",
      "/api/v1/libraries",
    ]);
    expect(fake.requests[6]!.headers.get("authorization")).toMatch(/^Bearer /);
  });

  it("sends the proxy headers with the sign-in, the refresh and every request", async () => {
    fake.on("POST", "/api/v1/auth/login", () => json({ accessToken: fakeJwt(10), refreshToken: fakeJwt(86400) }));
    fake.on("POST", "/api/v1/auth/refresh", () => json({ accessToken: fakeJwt(), refreshToken: fakeJwt(86400) }));
    fake.on("GET", "/api/v1/libraries", []);
    const client = makeClient({ headers: { "CF-Access-Client-Id": "id", "CF-Access-Client-Secret": "secret" } });

    await client.get("libraries");
    await client.get("libraries");

    expect(fake.requests.map((r) => r.path)).toEqual([
      "/api/v1/auth/login",
      "/api/v1/users/me",
      "/api/v1/libraries",
      "/api/v1/auth/refresh",
      "/api/v1/users/me",
      "/api/v1/libraries",
    ]);
    for (const request of fake.requests) {
      expect(request.headers.get("cf-access-client-id"), request.path).toBe("id");
      expect(request.headers.get("cf-access-client-secret"), request.path).toBe("secret");
    }
    expect(fake.requests[2]!.headers.get("authorization")).toMatch(/^Bearer /);
  });

  it("reports a failed sign-in without throwing", async () => {
    fake.on("POST", "/api/v1/auth/login", apiError(401, "Invalid credentials"));

    const result = await makeClient().get("libraries");

    expect(result.success).toBe(false);
    if (!result.success) expect(result.kind).toBe("auth");
    expect(fake.requests.filter((r) => r.path === "/api/v1/auth/login")).toHaveLength(1);
    expect(fake.requests.filter((r) => r.path === "/api/v1/libraries")).toHaveLength(0);
  });
});

describe("sign-in by the proxy", () => {
  const proxyClient = () => makeClient({ username: undefined, password: undefined, headers: { "Proxy-Authorization": "Basic abc=" } });

  it("signs in as the user the proxy names when Grimmory's remote authentication is on", async () => {
    fake.on("GET", "/api/v1/public-settings", { remoteAuthEnabled: true, oidcEnabled: false });
    fake.on("GET", "/api/v1/auth/remote", () => json({ accessToken: fakeJwt(3600, "proxy-user"), refreshToken: fakeJwt(86400, "proxy-user") }));
    fake.on("GET", "/api/v1/libraries", []);
    const client = proxyClient();

    const result = await client.get("libraries");

    expect(result.success).toBe(true);
    expect(fake.requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      "GET /api/v1/public-settings",
      "GET /api/v1/auth/remote",
      "GET /api/v1/users/me",
      "GET /api/v1/libraries",
    ]);
    expect(fake.requests.every((r) => r.headers.get("proxy-authorization") === "Basic abc=")).toBe(true);
    expect(fake.loginCount).toBe(0);
    expect((await client.signInStatus()).signedInAs).toBe("proxy-user");
  });

  it("signs in by the proxy again when the refresh is refused", async () => {
    let remote = 0;
    fake.on("GET", "/api/v1/public-settings", { remoteAuthEnabled: true });
    fake.on("GET", "/api/v1/auth/remote", () => json({ accessToken: fakeJwt(++remote === 1 ? 10 : 3600), refreshToken: fakeJwt(86400) }));
    fake.on("POST", "/api/v1/auth/refresh", apiError(401, "Invalid credentials"));
    fake.on("GET", "/api/v1/libraries", []);
    const client = proxyClient();

    await client.get("libraries");
    const result = await client.get("libraries");

    expect(result.success).toBe(true);
    expect(remote).toBe(2);
  });

  it("explains that Grimmory lets no proxy sign users in, and asks for a password", async () => {
    fake.on("GET", "/api/v1/public-settings", { remoteAuthEnabled: false });

    const result = await proxyClient().get("libraries");

    expect(result).toMatchObject({ success: false, kind: "auth" });
    if (!result.success) {
      expect(result.error).toContain("No password is set (GRIMMORY_PASSWORD or GRIMMORY_PASSWORD_FILE)");
      expect(result.error).toContain("remote authentication is off");
    }
    expect(fake.find("GET", "/api/v1/auth/remote")).toBeUndefined();
  });

  it("explains a proxy that named no user", async () => {
    fake.on("GET", "/api/v1/public-settings", { remoteAuthEnabled: true });
    fake.on("GET", "/api/v1/auth/remote", apiError(400, "Remote-User header is missing"));

    const result = await proxyClient().authenticate();

    expect(result).toMatchObject({ success: false, status: 400 });
    if (!result.success) {
      expect(result.error).toBe(
        "Sign-in by the proxy failed (400): Remote-User header is missing. The proxy in front of Grimmory named no " +
          "user: check that it signs this server in, with the headers in GRIMMORY_HEADERS if it needs credentials.",
      );
    }
  });

  it("explains public settings it cannot read", async () => {
    const result = await proxyClient().authenticate();

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toContain("could not be read (200, a web page)");
  });
});

describe("unusable settings", () => {
  it("sends nothing, and every call fails with the problem", async () => {
    const client = GrimmoryClient.unusable("Missing required environment variables: GRIMMORY_URL.");

    const signIn = await client.authenticate();
    const read = await client.get("libraries");
    const write = await client.post("books/status", {});

    for (const result of [signIn, read, write]) {
      expect(result).toMatchObject({ success: false, kind: "setup" });
      if (!result.success) {
        expect(result.error).toBe(
          "This server cannot reach Grimmory, because its settings are wrong: Missing required environment " +
            "variables: GRIMMORY_URL. Fix them in the MCP client's configuration and restart the server.",
        );
      }
    }
    expect(fake.requests).toHaveLength(0);
    expect(await client.signInStatus()).toEqual({ problem: "Missing required environment variables: GRIMMORY_URL.", proxyHeaders: [] });
  });
});

describe("sign-in status", () => {
  it("reports the method, the account and how long the session lasts, and names the proxy headers only", async () => {
    const client = makeClient({ headers: { "CF-Access-Client-Secret": "hunter2" } });
    await client.authenticate();

    const status = await client.signInStatus();

    expect(status).toMatchObject({
      url: BASE_URL,
      method: "password",
      username: "reader",
      signedInAs: "reader",
      last: { what: "sign-in", ok: true },
      proxyHeaders: ["CF-Access-Client-Secret"],
    });
    expect(Date.parse(status.sessionExpires!)).toBeGreaterThan(Date.parse(status.accessTokenExpires!));
    expect(JSON.stringify(status)).not.toMatch(/hunter2|secret|signature/);
  });

  it("signs in first if no session is open, so that the answer is current", async () => {
    const client = makeClient({ passwordSource: "file" });

    const status = await client.signInStatus();

    expect(status).toMatchObject({ method: "password-file", signedInAs: "reader" });
    expect(fake.loginCount).toBe(1);
  });

  it("reports a refused password and when it is tried again, without trying again", async () => {
    fake.on("POST", "/api/v1/auth/login", apiError(401, "Invalid credentials"));
    const client = makeClient();
    await client.authenticate();

    const status = await client.signInStatus();

    expect(status).toMatchObject({
      last: { what: "sign-in", ok: false, error: expect.stringContaining("Sign-in failed (401): Invalid credentials.") as string },
    });
    expect(status).not.toHaveProperty("signedInAs");
    expect(Date.parse(status.retryAfter!) - Date.now()).toBeGreaterThan(14 * 60_000);
    expect(fake.requests.filter((r) => r.path === "/api/v1/auth/login")).toHaveLength(1);
  });
});

describe("responses", () => {
  it("treats an empty 200 and a 204 as success without data", async () => {
    fake.on("PUT", "/api/v1/books/metadata/toggle-field-locks", () => empty());
    fake.on("DELETE", "/api/v1/book-notes/5", () => empty(204));
    const client = makeClient();

    expect(await client.put("books/metadata/toggle-field-locks", {})).toMatchObject({ success: true, data: undefined });
    expect(await client.delete("book-notes/5")).toMatchObject({ success: true, status: 204 });
  });

  it("recognises Grimmory's web page on an unknown route", async () => {
    const result = await makeClient().get("books/1/nothing-here");

    expect(result).toMatchObject({ success: false, kind: "html" });
    if (!result.success) expect(result.error).toContain("does not exist on this Grimmory version");
  });

  it("shows Grimmory's error message", async () => {
    fake.on("GET", "/api/v1/books/9", apiError(404, "Book not found with ID: 9"));

    const result = await makeClient().get("books/9");

    expect(result).toMatchObject({ success: false, status: 404 });
    if (!result.success) expect(result.error).toBe("Grimmory answered GET books/9 with 404: Book not found with ID: 9");
  });

  it("adds the status hint to Grimmory's message without doubling its full stop", async () => {
    fake.on("PUT", "/api/v1/authors/7", apiError(403, "Access denied."));

    const result = await makeClient().put("authors/7", {});

    if (!result.success) {
      expect(result.error).toBe(
        "Grimmory answered PUT authors/7 with 403: Access denied. The Grimmory account lacks the permission for this " +
          "action, or the item is outside its libraries.",
      );
    } else {
      expect.unreachable("the request should fail");
    }
  });

  it("downloads a file as bytes, answers null for a missing one, and refuses the web page", async () => {
    fake.on("GET", "/api/v1/media/author/7/thumbnail", () =>
      new Response(new Uint8Array([255, 216, 255]), { status: 200, headers: { "Content-Type": "image/jpeg" } }),
    );
    fake.on("GET", "/api/v1/media/author/8/thumbnail", () => empty(404));
    const client = makeClient();

    const found = await client.getFile("media/author/7/thumbnail");
    expect(found).toMatchObject({ success: true, status: 200 });
    if (found.success) expect(Array.from(found.data ?? [])).toEqual([255, 216, 255]);
    expect(await client.getFile("media/author/8/thumbnail")).toMatchObject({ success: true, data: null, status: 404 });
    expect(await client.getFile("media/nothing-here")).toMatchObject({ success: false, kind: "html" });
    expect(fake.find("GET", "/api/v1/media/author/7/thumbnail")?.headers.get("authorization")).toMatch(/^Bearer /);
  });

  it("reports Grimmory's 200 'Request was cancelled.' as a failure", async () => {
    fake.on("POST", "/api/v1/books/status", { status: 200, message: "Request was cancelled.", timestamp: "2026-01-01T00:00:00" });

    const result = await makeClient().post("books/status", {});

    expect(result.success).toBe(false);
  });

  it("warns that a timed-out write may have been applied", async () => {
    fake.on("POST", "/api/v1/books/status", (request) =>
      new Promise<Response>((_, reject) => request.signal?.addEventListener("abort", () => reject(request.signal!.reason))),
    );

    const result = await makeClient().post("books/status", {}, { timeoutMs: 50 });

    expect(result).toMatchObject({ success: false, kind: "timeout" });
    if (!result.success) expect(result.error).toContain("may already have applied the change");
  });
});

describe("event streams", () => {
  it("reads events, joins multi-line data, skips comments and keeps a last event without a blank line", async () => {
    fake.on("GET", "/api/v1/authors/7/search-photos", () =>
      eventStream([], { raw: ': keep-alive\n\ndata:{"index":0}\n\ndata:{"index":\ndata:1}\n\ndata:{"index":2}' }),
    );

    const result = await makeClient().sseGet<{ index: number }>("authors/7/search-photos", { q: "x" });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.events.map((e) => e.index)).toEqual([0, 1, 2]);
      expect(result.data.complete).toBe(true);
      expect(result.data.malformed).toBe(0);
    }
  });

  it("counts events that are not JSON", async () => {
    fake.on("GET", "/api/v1/authors/7/search-photos", () => eventStream([], { raw: "data:{oops\n\ndata:{}\n\n" }));

    const result = await makeClient().sseGet("authors/7/search-photos");

    if (result.success) expect(result.data).toMatchObject({ malformed: 1, complete: true });
    expect(result.success).toBe(true);
  });

  it("keeps the events received before the time limit", async () => {
    fake.on("POST", "/api/v1/authors/auto-match", () => {
      const encoder = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode('data:{"id":7}\n\n'));
          // The stream stays open, as a slow provider would keep it.
        },
      });
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    });

    const result = await makeClient().ssePost<{ id: number }>("authors/auto-match", [7, 8], { timeoutMs: 100 });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.events).toEqual([{ id: 7 }]);
      expect(result.data.complete).toBe(false);
      expect(result.data.endedBy).toBe("timeout");
    }
  });

  it("refuses an answer that is not an event stream", async () => {
    fake.on("POST", "/api/v1/authors/auto-match", json([]));

    const result = await makeClient().ssePost("authors/auto-match", [7]);

    expect(result).toMatchObject({ success: false, kind: "parse" });
  });

  it("recognises the web page on a stream route Grimmory does not have", async () => {
    const result = await makeClient().sseGet("authors/7/nothing-here");

    expect(result).toMatchObject({ success: false, kind: "html" });
  });
});

describe("refused sign-ins and shared sessions", () => {
  it("does not try a refused password again for 15 minutes", async () => {
    fake.on("POST", "/api/v1/auth/login", apiError(401, "Invalid credentials"));
    const client = makeClient();
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    try {
      const first = await client.get("libraries");
      const second = await client.get("libraries");

      expect(fake.requests.filter((r) => r.path === "/api/v1/auth/login")).toHaveLength(1);
      if (!first.success) expect(first.error).toContain("waits 15 minutes");
      expect(second).toMatchObject({ success: false, kind: "auth", status: 401 });
      if (!second.success) expect(second.error).toContain("15 minute(s) at the earliest");

      now.mockReturnValue(1_000_000 + 15 * 60_000);
      await client.get("libraries");
      expect(fake.requests.filter((r) => r.path === "/api/v1/auth/login")).toHaveLength(2);
    } finally {
      now.mockRestore();
    }
  });

  it("explains a 403 at sign-in with OIDC-only sign-in, not with permissions", async () => {
    fake.on("POST", "/api/v1/auth/login", apiError(403, "Local login is disabled. Use OIDC to sign in."));

    const result = await makeClient().authenticate();

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain("only OIDC sign-in");
      expect(result.error).not.toContain("lacks the permission");
    }
  });

  it("a cancelled request does not cancel the sign-in another request waits for", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    fake.on("POST", "/api/v1/auth/login", (request) =>
      new Promise<Response>((resolve, reject) => {
        request.signal?.addEventListener("abort", () => reject(request.signal!.reason));
        void gate.then(() => resolve(json({ accessToken: fakeJwt(), refreshToken: fakeJwt(86400) })));
      }),
    );
    fake.on("GET", "/api/v1/libraries", []);
    const client = makeClient();
    const controller = new AbortController();

    const cancelled = client.get("libraries", undefined, { signal: controller.signal });
    const other = client.get("libraries");
    await new Promise((resolve) => setTimeout(resolve, 10));
    controller.abort();
    release();

    expect(await cancelled).toMatchObject({ success: false, kind: "aborted" });
    expect(await other).toMatchObject({ success: true });
  });
});
