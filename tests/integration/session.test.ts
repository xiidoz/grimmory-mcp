// ============================================================================
// The login, status and logout commands and the stored session against a real Grimmory, as integration/run.mjs
// starts and seeds it. The tests run in order: logout --everywhere, last, ends every session of their account.
// ============================================================================

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SignInStatus } from "../../src/services/grimmory-client.js";
import type { StoredSession } from "../../src/services/session-store.js";
import { asAdmin, connectAs, readSeed, type Connection } from "./helpers.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
/** Grimmory accepts a refresh token from 2 minutes after it issued it. */
const REFRESH_DELAY_MS = 2 * 60_000;

const dir = mkdtempSync(join(tmpdir(), "grimmory-mcp-it-sessions-"));
/** The session that login stores, renews and, last, ends everywhere. */
const main = join(dir, "main.json");
/** A session from login --refresh-token, deleted by logout. */
const copied = join(dir, "copied.json");
/** A second session of the account, which logout --everywhere ends. */
const other = join(dir, "other.json");

// An account of their own, since logout --everywhere signs it out of Grimmory.
const account = { username: `sessions-${randomBytes(3).toString("hex")}`, password: randomBytes(12).toString("hex") };
let refreshToken: string;
let issued: number;
const opened: Connection[] = [];

interface CommandResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Runs one of the server's commands with these lines as its input, as a terminal would, but piped. */
function command(args: string[], sessionFile: string, lines: string[] = []): Promise<CommandResult> {
  const child = spawn(process.execPath, [join(ROOT, "dist", "index.js"), ...args], {
    cwd: ROOT,
    env: { PATH: process.env.PATH ?? "", GRIMMORY_URL: readSeed().url, GRIMMORY_MCP_SESSION_FILE: sessionFile },
    stdio: "pipe",
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
  child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
  child.stdin.end(lines.map((line) => `${line}\n`).join(""));
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => resolve({ code, stdout, stderr }));
  });
}

/** A server without a password, signed in with the session in this file. */
async function serve(sessionFile: string): Promise<Connection> {
  const connection = await connectAs("reader", {
    GRIMMORY_URL: readSeed().url,
    GRIMMORY_USERNAME: "",
    GRIMMORY_PASSWORD: "",
    GRIMMORY_MCP_SESSION_FILE: sessionFile,
  });
  opened.push(connection);
  return connection;
}

function sessions(file: string): StoredSession[] {
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { sessions: StoredSession[] }).sessions : [];
}

/** Makes the stored access token one that has ended, so that the next server renews the session first. */
function endAccessToken(file: string): void {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const ended = `${encode({ alg: "HS256" })}.${encode({ sub: account.username, exp: Math.floor(Date.now() / 1000) - 60 })}.x`;
  const stored = JSON.parse(readFileSync(file, "utf8")) as { version: number; sessions: StoredSession[] };
  stored.sessions = stored.sessions.map((session) => ({ ...session, accessToken: ended }));
  writeFileSync(file, JSON.stringify(stored));
}

async function login(file: string): Promise<CommandResult> {
  const result = await command(["login"], file, [account.username, account.password]);
  expect(result.code, result.stderr).toBe(0);
  return result;
}

beforeAll(async () => {
  await asAdmin("POST", "auth/register", {
    ...account,
    name: "Sessions",
    email: `${account.username}@example.com`,
    selectedLibraries: [readSeed().libraries.Reading.id],
  });
  // A refresh token as the web app holds it, for login --refresh-token.
  const signedIn = await fetch(`${readSeed().url}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(account),
  });
  expect(signedIn.status).toBe(200);
  refreshToken = ((await signedIn.json()) as { refreshToken: string }).refreshToken;
  issued = Date.now();
  await login(main);
  await login(other);
});

afterAll(async () => {
  for (const connection of opened) await connection.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("the stored session", () => {
  it("login stores the session, without the password", () => {
    expect(sessions(main)).toEqual([
      expect.objectContaining({ url: readSeed().url, username: account.username, source: "password", headers: {} }),
    ]);
    expect(readFileSync(main, "utf8")).not.toContain(account.password);
  });

  it("a server without a password signs in with it, and status shows it", async () => {
    const server = await serve(main);

    const libraries = await server.call("grimmory_list_libraries");
    const status = (await server.call("grimmory_get_sign_in_status")).json<SignInStatus>();
    const shown = await command(["status"], main);

    expect(libraries.isError, libraries.text).toBe(false);
    expect(libraries.json<{ content: { name: string }[] }>().content.map((library) => library.name)).toEqual(["Reading"]);
    expect(status).toMatchObject({ method: "session", session: { file: main, source: "password" }, signedInAs: account.username });
    expect(shown.code, shown.stderr).toBe(0);
    expect(shown.stdout).toContain("- **Signs in with:** a session stored by the login command");
  });

  it(
    "renews the session once its access token has ended, and stores the new tokens",
    async () => {
      const before = sessions(main)[0]!;
      await new Promise((resolve) => setTimeout(resolve, Math.max(0, issued + REFRESH_DELAY_MS + 5_000 - Date.now())));
      endAccessToken(main);
      const server = await serve(main);

      const libraries = await server.call("grimmory_list_libraries");

      expect(libraries.isError, libraries.text).toBe(false);
      const after = sessions(main)[0]!;
      expect(after.refreshToken).not.toBe(before.refreshToken);
      expect(after.accessToken).not.toBe(before.accessToken);
    },
    REFRESH_DELAY_MS + 60_000,
  );

  it("login --refresh-token signs in with a refresh token copied from the web app", async () => {
    const result = await command(["login", "--refresh-token"], copied, [refreshToken]);

    expect(result.code, result.stderr).toBe(0);
    expect(sessions(copied)).toEqual([expect.objectContaining({ username: account.username, source: "refresh-token" })]);
    const libraries = await (await serve(copied)).call("grimmory_list_libraries");
    expect(libraries.isError, libraries.text).toBe(false);
  });

  it("logout deletes the stored session, and nothing else", async () => {
    const result = await command(["logout"], copied);

    expect(result.code, result.stderr).toBe(0);
    expect(existsSync(copied)).toBe(false);
    expect(result.stdout).toContain("Its refresh token stays valid at Grimmory until");
  });

  it("logout --everywhere signs the account out of Grimmory, which ends its other sessions", async () => {
    const result = await command(["logout", "--everywhere"], main);

    expect(result.code, result.stderr).toBe(0);
    expect(existsSync(main)).toBe(false);
    expect(result.stdout).toContain("everywhere");
    endAccessToken(other);
    const ended = await (await serve(other)).call("grimmory_list_libraries");
    expect(ended.isError).toBe(true);
    expect(ended.text).toContain(`The session stored for "${account.username}" at ${readSeed().url} has ended`);
  });
});
