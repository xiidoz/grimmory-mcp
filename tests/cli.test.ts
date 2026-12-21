// ============================================================================
// The login, logout and status commands (fetch is stubbed; no Grimmory is contacted)
// ============================================================================

import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runCommand } from "../src/cli.js";
import { SessionStore, type StoredSession } from "../src/services/session-store.js";
import { BASE_URL, FakeGrimmory, apiError, fakeJwt, json } from "./helpers/fake-grimmory.js";

let fake: FakeGrimmory;
let dir: string;
let file: string;

beforeEach(() => {
  fake = new FakeGrimmory();
  vi.stubGlobal("fetch", fake.fetch);
  dir = mkdtempSync(join(tmpdir(), "grimmory-mcp-cli-"));
  file = join(dir, "session.json");
});

afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});

/** Runs a command with these lines as its input, and returns its exit code and what it printed. */
async function run(args: string[], lines: string[] = [], env: Record<string, string> = {}) {
  const input = new PassThrough();
  input.end(lines.map((line) => `${line}\n`).join(""));
  let output = "";
  let errors = "";
  const sink = (append: (text: string) => void) => {
    const stream = new PassThrough();
    stream.on("data", (chunk: Buffer) => append(chunk.toString("utf8")));
    return stream;
  };
  const code = await runCommand(args[0]!, args.slice(1), {
    input,
    output: sink((text) => (output += text)),
    errors: sink((text) => (errors += text)),
    env: { GRIMMORY_URL: BASE_URL, GRIMMORY_MCP_SESSION_FILE: file, ...env },
  });
  await new Promise((resolve) => setImmediate(resolve));
  return { code, output, errors };
}

function stored(): StoredSession[] {
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { sessions: StoredSession[] }).sessions : [];
}

/** A refresh token usable from `notBefore` seconds on. */
function refreshJwt(notBefore: number, expires = 30 * 86400): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  return `${encode({ alg: "HS256" })}.${encode({ sub: "reader", nbf: now + notBefore, exp: now + expires })}.signature`;
}

describe("login", () => {
  it("signs in with the username and password asked for, and stores the session without the password", async () => {
    const result = await run(["login", "--header", "CF-Access-Client-Id: id"], ["", "pass word"], { GRIMMORY_USERNAME: "reader" });

    expect(result.code, result.errors).toBe(0);
    expect(result.errors).toBe("Username [reader]: \nPassword: \n");
    expect(fake.requests[0]!.body).toEqual({ username: "reader", password: "pass word" });
    expect(fake.requests[0]!.headers.get("cf-access-client-id")).toBe("id");
    expect(stored()).toEqual([
      expect.objectContaining({ url: BASE_URL, username: "reader", source: "password", headers: { "CF-Access-Client-Id": "id" } }),
    ]);
    expect(readFileSync(file, "utf8")).not.toContain("pass word");
    expect(result.output).toContain(`Signed in to ${BASE_URL} as reader. The session is stored in ${file}.`);
  });

  it("asks for the address when GRIMMORY_URL is not set, and replaces the account's earlier session", async () => {
    await run(["login", "--header", "X-One: 1"], ["reader", "secret"]);

    const result = await run(["login", "--header", "X-Two: 2"], [BASE_URL, "reader", "secret"], { GRIMMORY_URL: "" });

    expect(result.code, result.errors).toBe(0);
    expect(result.errors).toContain("Grimmory's address: ");
    expect(stored()).toEqual([expect.objectContaining({ username: "reader", headers: { "X-Two": "2" } })]);
  });

  it("reports a refused password and stores nothing", async () => {
    fake.on("POST", "/api/v1/auth/login", apiError(401, "Invalid credentials"));

    const result = await run(["login"], ["reader", "wrong"]);

    expect(result.code).toBe(1);
    expect(result.errors).toContain("Sign-in failed (401): Invalid credentials.");
    expect(existsSync(file)).toBe(false);
  });

  it("refuses a header that would replace Grimmory's token", async () => {
    const result = await run(["login", "--header", "Authorization: Basic abc"]);

    expect(result.code).toBe(1);
    expect(result.errors).toContain("--header must not set Authorization");
    expect(fake.requests).toHaveLength(0);
  });

  it("signs in with a refresh token copied from the web app, once Grimmory accepts it", async () => {
    const copied = refreshJwt(1);
    const usableFrom = Date.now() + 1000;
    fake.on("POST", "/api/v1/auth/refresh", (request) =>
      (request.body as { refreshToken: string }).refreshToken === copied && Date.now() >= usableFrom
        ? json({ accessToken: fakeJwt(), refreshToken: refreshJwt(120) })
        : apiError(401, "Invalid or expired refresh token"),
    );

    const result = await run(["login", "--refresh-token"], [copied]);

    expect(result.code, result.errors).toBe(0);
    expect(result.errors).toMatch(/Grimmory accepts this token from .*: waiting \d seconds/);
    expect(stored()).toEqual([expect.objectContaining({ username: "reader", source: "refresh-token" })]);
    expect(fake.loginCount).toBe(0);
  });

  it("refuses an expired refresh token, and text that is no token", async () => {
    expect((await run(["login", "--refresh-token"], [refreshJwt(-100, -10)])).errors).toContain("This refresh token ended at");
    expect((await run(["login", "--refresh-token"], ["not a token"])).errors).toContain("That is not a token from Grimmory.");
    expect(fake.requests).toHaveLength(0);
  });

  it("stops when the input ends before an answer", async () => {
    const result = await run(["login"], []);

    expect(result.code).toBe(1);
    expect(result.errors).toContain("The input ended before an answer came.");
  });
});

describe("logout", () => {
  beforeEach(async () => {
    await run(["login"], ["reader", "secret"]);
    fake.requests.length = 0;
  });

  it("deletes the stored session without asking Grimmory", async () => {
    const result = await run(["logout"]);

    expect(result.code, result.errors).toBe(0);
    expect(existsSync(file)).toBe(false);
    expect(fake.requests).toHaveLength(0);
    expect(result.output).toContain("Its refresh token stays valid at Grimmory until");
  });

  it("signs the account out at Grimmory first with --everywhere", async () => {
    fake.on("POST", "/api/v1/auth/logout", { logoutUrl: null });
    const session = stored()[0]!;

    const result = await run(["logout", "--everywhere"]);

    expect(result.code, result.errors).toBe(0);
    // Signing in with the stored session reads what the account may do, as every sign-in does.
    expect(fake.requests.map((r) => `${r.method} ${r.path}`)).toEqual(["GET /api/v1/users/me", "POST /api/v1/auth/logout"]);
    expect(fake.requests[1]!.headers.get("authorization")).toBe(`Bearer ${session.accessToken}`);
    expect(existsSync(file)).toBe(false);
    expect(result.output).toContain("everywhere: the web app and every other program have to sign in again");
  });

  it("keeps the session when Grimmory does not sign the account out", async () => {
    fake.on("POST", "/api/v1/auth/logout", apiError(500, "Internal error"));

    const result = await run(["logout", "--everywhere"]);

    expect(result.code).toBe(1);
    expect(result.errors).toContain("the stored session is kept");
    expect(stored()).toHaveLength(1);
  });

  it("says when no session is stored for the address", async () => {
    const result = await run(["logout"], [], { GRIMMORY_URL: "https://other.example.org" });

    expect(result.code).toBe(1);
    expect(result.errors).toContain(`No session at https://other.example.org is stored in ${file}.`);
  });
});

describe("status", () => {
  it("shows the stored session and exits 0 while it works", async () => {
    await run(["login"], ["reader", "secret"]);

    const result = await run(["status"]);

    expect(result.code, result.errors).toBe(0);
    expect(result.output).toContain("- **Signs in with:** a session stored by the login command");
    expect(result.output).toContain("- **Signed in as:** reader");
  });

  it("exits 1 when the server cannot sign in, or its settings are wrong", async () => {
    fake.on("GET", "/api/v1/public-settings", { remoteAuthEnabled: false });

    const unsigned = await run(["status"]);
    const wrong = await run(["status"], [], { GRIMMORY_URL: "" });

    expect(unsigned.code).toBe(1);
    expect(unsigned.output).toContain("- **Signed in:** no");
    expect(wrong.code).toBe(1);
    expect(wrong.output).toContain("Missing required environment variables: GRIMMORY_URL.");
  });
});

describe("token", () => {
  it("prints a new random token for the HTTP server each time, and stores nothing", async () => {
    const first = await run(["token"]);
    const second = await run(["token"]);

    expect(first).toMatchObject({ code: 0, errors: "" });
    expect(first.output).toMatch(/^[A-Za-z0-9_-]{43}\n$/);
    expect(second.output).not.toBe(first.output);
    expect(existsSync(file)).toBe(false);
    expect(await run(["token", "--nope"])).toMatchObject({ code: 1 });
  });
});

describe("commands", () => {
  it("shows the usage for help, and refuses an unknown command or option", async () => {
    const help = await run(["help"]);
    expect(help).toMatchObject({ code: 0, output: expect.stringContaining("Usage: grimmory-mcp [command]") as string });
    expect(help.output).toMatch(/^ {2}http\s/m);
    expect(help.output).toMatch(/^ {2}token\s/m);
    expect(await run(["nope"])).toMatchObject({ code: 1, errors: expect.stringContaining('Unknown command "nope".') as string });
    expect(await run(["logout", "--nope"])).toMatchObject({ code: 1, errors: expect.stringContaining("Unknown option '--nope'") as string });
  });

  it("works with a session file that the store wrote", async () => {
    await run(["login"], ["reader", "secret"]);

    expect(await new SessionStore(file).read()).toHaveLength(1);
  });
});
