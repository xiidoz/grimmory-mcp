// ============================================================================
// login --sso against a real Grimmory with Dex as its single sign-on provider, as integration/run.mjs starts and
// seeds them. The test plays the browser: it signs in on Dex's pages and sends the browser's last request, the one
// to the command's listener, itself, or pastes that address into the command.
// ============================================================================

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import type { SignInStatus } from "../../src/services/grimmory-client.js";
import type { StoredSession } from "../../src/services/session-store.js";
import { connectAs, readSeed, type Connection } from "./helpers.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const dir = mkdtempSync(join(tmpdir(), "grimmory-mcp-it-sso-"));
const opened: Connection[] = [];

afterAll(async () => {
  for (const connection of opened) await connection.close();
  rmSync(dir, { recursive: true, force: true });
});

interface Login {
  /** Dex's address, once the command printed it. */
  address: Promise<URL>;
  type(line: string): void;
  done: Promise<{ code: number | null; stdout: string; stderr: string }>;
}

/** Runs login --sso, which prints Dex's address instead of opening a browser. */
function login(sessionFile: string): Login {
  const child = spawn(process.execPath, [join(ROOT, "dist", "index.js"), "login", "--sso", "--no-browser"], {
    cwd: ROOT,
    env: { PATH: process.env.PATH ?? "", GRIMMORY_URL: readSeed().url, GRIMMORY_MCP_SESSION_FILE: sessionFile },
    stdio: "pipe",
  });
  let stdout = "";
  let stderr = "";
  let found: (url: URL) => void = () => undefined;
  const address = new Promise<URL>((resolve) => (found = resolve));
  const pattern = new RegExp(`^(${readSeed().sso.issuer.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/auth\\?\\S+)$`, "m");
  child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
    const match = pattern.exec(stderr);
    if (match) found(new URL(match[1]!));
  });
  const done = new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => resolve({ code, stdout, stderr }));
  });
  return { address, type: (line) => child.stdin.write(`${line}\n`), done };
}

/**
 * What the browser does on Dex's pages: follows its redirects and fills in its sign-in form, until Dex sends it to
 * the redirect address. Returns that address, with the code.
 */
async function signInAtDex(address: URL): Promise<string> {
  const redirect = address.searchParams.get("redirect_uri")!;
  const { email, password } = readSeed().sso;
  let url = address.href;
  for (let step = 0; step < 10; step++) {
    let response = await fetch(url, { redirect: "manual" });
    if (!response.headers.get("location")) {
      const html = await response.text();
      const action = /<form[^>]*action="([^"]+)"/.exec(html)?.[1];
      if (!action) throw new Error(`Dex shows no sign-in form at ${url}: ${html.slice(0, 300)}`);
      url = new URL(action.replace(/&amp;/g, "&"), url).href;
      response = await fetch(url, {
        method: "POST",
        redirect: "manual",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ login: email, password }),
      });
    }
    const location = response.headers.get("location");
    if (!location) throw new Error(`Dex refused the sign-in at ${url}: HTTP ${response.status}`);
    url = new URL(location, url).href;
    if (url.startsWith(`${redirect}?`)) return url;
  }
  throw new Error("Dex did not send the browser back.");
}

function sessions(file: string): StoredSession[] {
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { sessions: StoredSession[] }).sessions : [];
}

describe("login --sso", () => {
  const file = join(dir, "listener.json");

  it("signs in through Dex when the browser comes back to the command's listener", async () => {
    const run = login(file);
    const address = await run.address;

    const back = await signInAtDex(address);
    const page = await fetch(back);
    const result = await run.done;

    expect(result.code, result.stderr).toBe(0);
    expect(address.searchParams.get("redirect_uri")).toBe("http://127.0.0.1:53640/oauth2-callback");
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("Signed in to Grimmory. You can close this window.");
    expect(sessions(file)).toEqual([
      expect.objectContaining({ url: readSeed().url, username: readSeed().sso.username, source: "oidc" }),
    ]);
  });

  it("gives a server without a password the account Grimmory made for the single sign-on user", async () => {
    const server = await connectAs("reader", {
      GRIMMORY_URL: readSeed().url,
      GRIMMORY_USERNAME: "",
      GRIMMORY_PASSWORD: "",
      GRIMMORY_MCP_SESSION_FILE: file,
    });
    opened.push(server);

    const status = (await server.call("grimmory_get_sign_in_status")).json<SignInStatus>();
    const libraries = await server.call("grimmory_list_libraries");

    expect(status).toMatchObject({ method: "session", session: { source: "oidc" }, signedInAs: readSeed().sso.username });
    expect(libraries.isError, libraries.text).toBe(false);
    expect(libraries.json<{ content: { name: string }[] }>().content.map((library) => library.name)).toEqual(["Reading"]);
  });

  it("takes the address the browser ended on, pasted, when the browser cannot reach the listener", async () => {
    const pasted = join(dir, "pasted.json");
    const run = login(pasted);
    const address = await run.address;

    run.type(await signInAtDex(address));
    const result = await run.done;

    expect(result.code, result.stderr).toBe(0);
    expect(sessions(pasted)).toEqual([expect.objectContaining({ username: readSeed().sso.username, source: "oidc" })]);
  });
});
