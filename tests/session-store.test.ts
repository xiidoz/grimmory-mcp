// ============================================================================
// The session file: where it lives, what it holds, and its lock (no Grimmory is contacted)
// ============================================================================

import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LOCK_STALE_MS,
  SessionFileError,
  SessionStore,
  defaultSessionFile,
  findSession,
  type StoredSession,
} from "../src/services/session-store.js";

// Makes the lock file fail to be made, as Windows refuses a file that another process is deleting.
const refusals = vi.hoisted(() => ({ left: 0 }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    open: (...args: Parameters<typeof actual.open>) => {
      if (args[1] === "wx" && refusals.left > 0) {
        refusals.left -= 1;
        return Promise.reject(Object.assign(new Error("EPERM: operation not permitted, open"), { code: "EPERM" }));
      }
      return actual.open(...args);
    },
  };
});

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "grimmory-mcp-sessions-"));
});

afterEach(() => {
  refusals.left = 0;
  rmSync(dir, { recursive: true, force: true });
});

function session(overrides: Partial<StoredSession> = {}): StoredSession {
  return {
    url: "https://books.example.org",
    username: "reader",
    source: "password",
    accessToken: "access",
    refreshToken: "refresh",
    headers: {},
    updated: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("where the file lives", () => {
  it("follows each system's configuration folder", () => {
    expect(defaultSessionFile({ APPDATA: "C:\\Users\\me\\AppData\\Roaming" }, "win32", "C:\\Users\\me")).toBe(
      "C:\\Users\\me\\AppData\\Roaming\\grimmory-mcp\\session.json",
    );
    expect(defaultSessionFile({}, "darwin", "/Users/me")).toBe("/Users/me/Library/Application Support/grimmory-mcp/session.json");
    expect(defaultSessionFile({ XDG_CONFIG_HOME: "/xdg" }, "linux", "/home/me")).toBe("/xdg/grimmory-mcp/session.json");
    expect(defaultSessionFile({}, "linux", "/home/me")).toBe("/home/me/.config/grimmory-mcp/session.json");
  });

  it("ignores a relative XDG_CONFIG_HOME, and takes GRIMMORY_MCP_SESSION_FILE over everything", () => {
    expect(defaultSessionFile({ XDG_CONFIG_HOME: "relative" }, "linux", "/home/me")).toBe("/home/me/.config/grimmory-mcp/session.json");
    expect(defaultSessionFile({ GRIMMORY_MCP_SESSION_FILE: " /config/session.json " }, "linux", "/home/me")).toBe("/config/session.json");
  });

  it("refuses a relative path", () => {
    expect(() => new SessionStore("session.json")).toThrow(SessionFileError);
  });
});

describe("reading and writing", () => {
  it("reads no sessions from a file that does not exist", async () => {
    expect(await new SessionStore(join(dir, "missing", "session.json")).read()).toEqual([]);
  });

  it("writes the sessions, readable by the user alone, and deletes the file once none is left", async () => {
    const file = join(dir, "nested", "session.json");
    const store = new SessionStore(file);

    await store.update(() => ({ sessions: [session()], result: undefined }));

    expect(await store.read()).toEqual([session()]);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ version: 1, sessions: [session()] });
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(existsSync(`${file}.lock`)).toBe(false);

    await store.update(() => ({ sessions: [], result: undefined }));

    expect(existsSync(file)).toBe(false);
  });

  it("leaves the file alone when the change returns no sessions", async () => {
    const store = new SessionStore(join(dir, "session.json"));
    await store.update(() => ({ sessions: [session()], result: undefined }));

    const result = await store.update(() => ({ result: 42 }));

    expect(result).toBe(42);
    expect(await store.read()).toEqual([session()]);
  });

  it("refuses a file it did not write", async () => {
    const file = join(dir, "session.json");
    writeFileSync(file, JSON.stringify({ version: 1, sessions: [{ url: "x" }] }));

    await expect(new SessionStore(file).read()).rejects.toThrow(/is not one this server wrote/);
  });
});

describe("the lock", () => {
  it("lets one change at a time read and write the file", async () => {
    const store = new SessionStore(join(dir, "session.json"));

    await Promise.all(
      ["a", "b", "c", "d"].map((username) =>
        store.update(async (sessions) => {
          await new Promise((resolve) => setTimeout(resolve, 20));
          return { sessions: [...sessions, session({ username })], result: undefined };
        }),
      ),
    );

    expect((await store.read()).map((stored) => stored.username).sort()).toEqual(["a", "b", "c", "d"]);
  });

  it("takes over a lock that a process abandoned", async () => {
    const file = join(dir, "session.json");
    writeFileSync(`${file}.lock`, "12345\n");
    const old = (Date.now() - LOCK_STALE_MS - 1000) / 1000;
    utimesSync(`${file}.lock`, old, old);

    await new SessionStore(file).update(() => ({ sessions: [session()], result: undefined }));

    expect(existsSync(`${file}.lock`)).toBe(false);
  });

  it("waits while the lock file cannot be made for a moment, as while another process deletes it", async () => {
    refusals.left = 3;

    await new SessionStore(join(dir, "session.json")).update(() => ({ sessions: [session()], result: undefined }));

    expect(refusals.left).toBe(0);
  });

  it("reports a lock file that cannot be made at all", async () => {
    refusals.left = Number.POSITIVE_INFINITY;

    await expect(new SessionStore(join(dir, "session.json")).update(() => ({ result: undefined }))).rejects.toThrow(
      /The lock file .* cannot be made: EPERM/,
    );
  });

  it("lets the lock go when the change fails", async () => {
    const file = join(dir, "session.json");
    const store = new SessionStore(file);

    await expect(store.update(() => Promise.reject(new Error("boom")))).rejects.toThrow("boom");

    expect(existsSync(`${file}.lock`)).toBe(false);
  });
});

describe("finding a session", () => {
  const sessions = [session(), session({ username: "editor" }), session({ url: "https://other.example.org" })];

  it("finds the account's session, or the only one for the address", () => {
    expect(findSession(sessions, "https://books.example.org", "editor", "f")?.username).toBe("editor");
    expect(findSession(sessions, "https://other.example.org", undefined, "f")?.url).toBe("https://other.example.org");
    expect(findSession(sessions, "https://none.example.org", undefined, "f")).toBeUndefined();
  });

  it("asks for a username when the address has several", () => {
    expect(() => findSession(sessions, "https://books.example.org", undefined, "f")).toThrow(
      "f holds sessions for several accounts at https://books.example.org: reader, editor. Set GRIMMORY_USERNAME",
    );
  });
});
