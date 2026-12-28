// ============================================================================
// login --sso: single sign-on through Grimmory's identity provider (fetch is stubbed; no Grimmory or provider is
// contacted). The test plays the browser: it reads the provider's address the command prints, and sends what the
// provider would send back to the command's listener, a real one on 127.0.0.1.
// ============================================================================

import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request } from "node:http";
import { Server, createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runCommand } from "../src/cli.js";
import type { StoredSession } from "../src/services/session-store.js";
import { BASE_URL, FakeGrimmory, apiError, fakeJwt, json, type RecordedRequest } from "./helpers/fake-grimmory.js";

let fake: FakeGrimmory;
let dir: string;
let file: string;

const PROVIDER = { providerName: "Dex", clientId: "grimmory", issuerUri: `${BASE_URL}/dex`, scopes: "openid profile offline_access" };

beforeEach(() => {
  fake = new FakeGrimmory();
  vi.stubGlobal("fetch", fake.fetch);
  dir = mkdtempSync(join(tmpdir(), "grimmory-mcp-sso-"));
  file = join(dir, "session.json");
  fake.on("GET", "/api/v1/public-settings", { oidcEnabled: true, remoteAuthEnabled: false, oidcProviderDetails: PROVIDER });
  fake.on("GET", "/dex/.well-known/openid-configuration", { issuer: PROVIDER.issuerUri, authorization_endpoint: `${BASE_URL}/dex/auth` });
  fake.on("GET", "/api/v1/auth/oidc/state", { state: "state-1" });
  fake.on("POST", "/api/v1/auth/oidc/callback", () =>
    json({ accessToken: fakeJwt(7200, "sso-reader"), refreshToken: fakeJwt(86400, "sso-reader"), expires: 7200 }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});

interface Login {
  /** The provider's address, once the command printed it. */
  address: Promise<URL>;
  /** Types a line into the command, as a user pasting an address. */
  type(line: string): void;
  done: Promise<{ code: number; output: string; errors: string }>;
}

/** Runs login --sso on a free port, without opening a browser. */
function login(args: string[] = []): Login {
  const input = new PassThrough();
  const output = new PassThrough();
  const errors = new PassThrough();
  let out = "";
  let err = "";
  let found: (url: URL) => void = () => undefined;
  const address = new Promise<URL>((resolve) => (found = resolve));
  output.on("data", (chunk: Buffer) => (out += chunk.toString("utf8")));
  errors.on("data", (chunk: Buffer) => {
    err += chunk.toString("utf8");
    const match = /^(https:\/\/\S+\/dex\/auth\?\S+)$/m.exec(err);
    if (match) found(new URL(match[1]!));
  });
  const done = runCommand("login", ["--sso", "--no-browser", "--port", "0", ...args], {
    input,
    output,
    errors,
    env: { GRIMMORY_URL: BASE_URL, GRIMMORY_MCP_SESSION_FILE: file },
  }).then(async (code) => {
    await new Promise((resolve) => setImmediate(resolve));
    return { code, output: out, errors: err };
  });
  return { address, type: (line) => input.write(`${line}\n`), done };
}

/** What the browser does once the provider sends it back: a request to the listener. */
function visit(url: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    request(url, (response) => {
      let body = "";
      response.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
      response.on("end", () => resolve({ status: response.statusCode ?? 0, body }));
    })
      .on("error", reject)
      .end();
  });
}

function callback(address: URL, params: Record<string, string>): string {
  const back = new URL(address.searchParams.get("redirect_uri")!);
  for (const [name, value] of Object.entries(params)) back.searchParams.set(name, value);
  return back.href;
}

function stored(): StoredSession[] {
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { sessions: StoredSession[] }).sessions : [];
}

function exchanged(): RecordedRequest {
  return fake.requests.find((r) => r.path === "/api/v1/auth/oidc/callback")!;
}

describe("login --sso", () => {
  it("sends the browser to the provider, and hands the code it brings back to Grimmory", async () => {
    const run = login();
    const address = await run.address;

    const page = await visit(callback(address, { code: "code-1", state: "state-1" }));
    const result = await run.done;

    expect(result.code, result.errors).toBe(0);
    const redirect = address.searchParams.get("redirect_uri")!;
    expect(redirect).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/oauth2-callback$/);
    expect(Object.fromEntries(address.searchParams)).toMatchObject({
      response_type: "code",
      client_id: "grimmory",
      scope: "openid profile offline_access",
      state: "state-1",
      code_challenge_method: "S256",
    });
    const body = exchanged().body as Record<string, string>;
    expect(body).toMatchObject({ code: "code-1", redirectUri: redirect, state: "state-1", nonce: address.searchParams.get("nonce") });
    // The challenge the provider got is the verifier Grimmory gets, hashed.
    const { createHash } = await import("node:crypto");
    expect(createHash("sha256").update(body.codeVerifier!).digest("base64url")).toBe(address.searchParams.get("code_challenge"));
    expect(exchanged().headers.get("origin")).toBe(new URL(redirect).origin);
    expect(page).toEqual({ status: 200, body: expect.stringContaining("Signed in to Grimmory. You can close this window.") as string });
    expect(stored()).toEqual([expect.objectContaining({ username: "sso-reader", source: "oidc", url: BASE_URL })]);
    expect(Object.keys(stored()[0]!).sort()).toEqual(["accessToken", "headers", "refreshToken", "source", "updated", "url", "username"]);
    expect(result.output).toContain(`Signed in to ${BASE_URL} as sso-reader.`);
  });

  it("takes the address the browser ended on, pasted, when the browser cannot reach the listener", async () => {
    const run = login();
    const address = await run.address;

    run.type("not an address");
    run.type(callback(address, { code: "code-2", state: "state-1" }));
    const result = await run.done;

    expect(result.code, result.errors).toBe(0);
    expect(result.errors).toContain("That is not the address of this sign-in");
    expect((exchanged().body as { code: string }).code).toBe("code-2");
    expect(stored()).toHaveLength(1);
  });

  it("ignores an answer that belongs to another sign-in", async () => {
    const run = login();
    const address = await run.address;

    const other = await visit(callback(address, { code: "code-x", state: "someone-else" }));
    await visit(callback(address, { code: "code-3", state: "state-1" }));
    const result = await run.done;

    expect(other.status).toBe(400);
    expect(result.code, result.errors).toBe(0);
    expect((exchanged().body as { code: string }).code).toBe("code-3");
  });

  it("reports a sign-in the provider refused", async () => {
    const run = login();
    const address = await run.address;

    const page = await visit(callback(address, { error: "access_denied", error_description: "Nope", state: "state-1" }));
    const result = await run.done;

    expect(result.code).toBe(1);
    expect(result.errors).toContain("The provider refused the sign-in: access_denied (Nope).");
    expect(page.status).toBe(400);
    expect(existsSync(file)).toBe(false);
  });

  it("explains a Grimmory whose ALLOWED_ORIGINS leaves out the listener's address", async () => {
    fake.on("POST", "/api/v1/auth/oidc/callback", new Response("Invalid CORS request", { status: 403 }));
    const run = login();
    const address = await run.address;

    const page = await visit(callback(address, { code: "code-4", state: "state-1" }));
    const result = await run.done;

    expect(result.code).toBe(1);
    expect(result.errors).toMatch(/Grimmory refused the sign-in from http:\/\/127\.0\.0\.1:\d+: its ALLOWED_ORIGINS setting has to list/);
    expect(page.status).toBe(502);
  });

  it("passes on what else Grimmory refuses", async () => {
    fake.on("POST", "/api/v1/auth/oidc/callback", apiError(403, "OIDC user 'sso-reader' is not provisioned and auto-provisioning is disabled"));
    const run = login();
    const address = await run.address;

    await visit(callback(address, { code: "code-5", state: "state-1" }));
    const result = await run.done;

    expect(result.code).toBe(1);
    expect(result.errors).toContain("Grimmory refused the sign-in (403): OIDC user 'sso-reader' is not provisioned");
  });

  it("says when single sign-on is off", async () => {
    fake.on("GET", "/api/v1/public-settings", { oidcEnabled: false, remoteAuthEnabled: false });

    const result = await login().done;

    expect(result.code).toBe(1);
    expect(result.errors).toContain(`Single sign-on (OIDC) is not on in the Grimmory at ${BASE_URL}.`);
  });

  it("suggests --port when another program uses the port", async () => {
    const other = createServer();
    await new Promise<void>((resolve) => other.listen(0, "127.0.0.1", resolve));
    const port = String((other.address() as AddressInfo).port);

    const result = await login(["--port", port]).done;
    await new Promise((resolve) => other.close(resolve));

    expect(result.code).toBe(1);
    expect(result.errors).toContain(`Port ${port} is in use. Free it, or pass --port with another port that Dex allows for Grimmory's client.`);
  });

  it("suggests --port when the system has reserved the port", async () => {
    // Which ports are reserved differs from computer to computer, so the answer of the system is a made-up one.
    const listen = vi.spyOn(Server.prototype, "listen").mockImplementationOnce(function (this: Server) {
      const refused = Object.assign(new Error("listen EACCES: permission denied 127.0.0.1:53640"), { code: "EACCES" });
      process.nextTick(() => this.emit("error", refused));
      return this;
    });

    const result = await login(["--port", "53640"]).done;
    listen.mockRestore();

    expect(result.code).toBe(1);
    expect(result.errors).toContain("The system has reserved port 53640. Pass --port with another port that Dex allows for Grimmory's client.");
  });

  it("opens no sign-in address but a web page", async () => {
    fake.on("GET", "/dex/.well-known/openid-configuration", { authorization_endpoint: "file:///etc/passwd" });

    const result = await login().done;

    expect(result.code).toBe(1);
    expect(result.errors).toContain("Dex's settings give no usable sign-in address (authorization_endpoint).");
  });

  it("refuses options that do not go together", async () => {
    const both = runCommand("login", ["--sso", "--refresh-token"], {
      input: new PassThrough(),
      output: new PassThrough(),
      errors: new PassThrough(),
      env: { GRIMMORY_URL: BASE_URL, GRIMMORY_MCP_SESSION_FILE: file },
    });
    const port = runCommand("login", ["--port", "1234"], {
      input: new PassThrough(),
      output: new PassThrough(),
      errors: new PassThrough(),
      env: { GRIMMORY_URL: BASE_URL, GRIMMORY_MCP_SESSION_FILE: file },
    });

    expect(await both).toBe(1);
    expect(await port).toBe(1);
    expect(fake.requests).toHaveLength(0);
  });
});
