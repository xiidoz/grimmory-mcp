// ============================================================================
// OAuth for `grimmory-mcp http`: the server as its own authorization server, with password sign-in and single sign-on
// on its page (Grimmory and its identity provider are faked; the server, and a client's metadata document, listen on
// free local ports)
// ============================================================================

import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createServer as createNetServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import type { Client } from "@modelcontextprotocol/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runCommand } from "../src/cli.js";
import { CONFIRM_ABOVE } from "../src/constants.js";
import { readHttpSettings, startHttpServer, type HttpServer } from "../src/http.js";
import { ClientMetadataReader, isPrivateAddress, readRegistration, redirectProblem } from "../src/oauth/clients.js";
import { readOAuthSettings } from "../src/oauth/server.js";
import { AttemptLimit, readTrustedProxies, visitorAddress } from "../src/oauth/visitors.js";
import { GrantStore, type GrantFile } from "../src/services/grant-store.js";
import { GrimmoryClient } from "../src/services/grimmory-client.js";
import { setLogging } from "../src/utils.js";
import { confirmToken } from "./helpers/confirm-token.js";
import { createBook } from "./helpers/factories.js";
import { BASE_URL, FakeGrimmory, apiError, empty, json, type RecordedRequest } from "./helpers/fake-grimmory.js";
import {
  CLIENT_METADATA,
  REDIRECT,
  TestProvider,
  admitted as admittedAt,
  authorizeClient,
  browse,
  field,
  location,
  signInOnPage as signInAt,
  signInWithSsoOnPage,
  startSsoOnPage,
  type AtProvider,
  type Page,
} from "./helpers/oauth-client.js";
import { recordedAnswer } from "./helpers/recorded.js";

/** Node's own fetch, for clients and the browser: the tests stub the global one with the fake Grimmory. */
const realFetch = globalThis.fetch;
const PASSWORDS: Record<string, string> = { admin: "admin-password", editor: "editor-password" };

let fake: FakeGrimmory;
let grimmory: GrimmoryClient;
let server: HttpServer | undefined;
let publicUrl: string;
let dir: string;
let grantsFile: string;
let documents: Server | undefined;
let documentFetches = 0;
let clients: Client[] = [];
/** Grimmory refresh tokens the fake refuses, as after the account signed out everywhere. */
let refusedRefresh: (token: string) => boolean;

/** A JWT for `subject`, unique even when two are made in the same second. */
function jwt(subject: string, seconds: number): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "HS256" })}.${encode({ sub: subject, exp: Math.floor(Date.now() / 1000) + seconds, jti: randomUUID() })}.signature`;
}

function subjectOf(token: string | null | undefined): string | undefined {
  const payload = token?.replace(/^Bearer /, "").split(".")[1];
  return payload ? (JSON.parse(Buffer.from(payload, "base64url").toString()) as { sub?: string }).sub : undefined;
}

async function freePort(): Promise<number> {
  const probe = createNetServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

beforeEach(() => {
  setLogging(false);
  dir = mkdtempSync(join(tmpdir(), "grimmory-mcp-oauth-"));
  grantsFile = join(dir, "grants.json");
  refusedRefresh = () => false;
  documentFetches = 0;
  fake = new FakeGrimmory();
  fake.on("POST", "/api/v1/auth/login", (request) => {
    fake.loginCount += 1;
    const { username, password } = request.body as { username: string; password: string };
    if (PASSWORDS[username] !== password) return apiError(401, "Invalid credentials");
    return json({ accessToken: jwt(username, 7200), refreshToken: jwt(username, 30 * 86400) });
  });
  fake.on("POST", "/api/v1/auth/refresh", (request) => {
    const { refreshToken } = request.body as { refreshToken: string };
    if (refusedRefresh(refreshToken)) return apiError(401, "Invalid refresh token");
    const subject = subjectOf(refreshToken)!;
    return json({ accessToken: jwt(subject, 7200), refreshToken: jwt(subject, 30 * 86400) });
  });
  fake.on("GET", "/api/v1/users/me", (request) =>
    json(recordedAnswer<object>(subjectOf(request.headers.get("authorization")) === "editor" ? "user-editor" : "user-admin")),
  );
  vi.stubGlobal("fetch", fake.fetch);
  // The server's own client: without an account of its own, it signs accounts in on the page.
  grimmory = new GrimmoryClient({ baseUrl: BASE_URL, timeoutMs: 2000, longTimeoutMs: 2000 });
});

afterEach(async () => {
  for (const client of clients) await client.close().catch(() => undefined);
  clients = [];
  await server?.close();
  server = undefined;
  if (documents) await new Promise((resolve) => documents!.close(resolve));
  documents = undefined;
  rmSync(dir, { recursive: true, force: true });
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  setLogging(true);
});

/** Starts the server with OAuth at its own address, and these settings on top. */
async function start(env: Record<string, string> = {}, options: { readOnly?: boolean } = {}): Promise<HttpServer> {
  const port = await freePort();
  publicUrl = `http://127.0.0.1:${port}`;
  const settings = readHttpSettings({
    GRIMMORY_MCP_PUBLIC_URL: publicUrl,
    GRIMMORY_MCP_HTTP_PORT: String(port),
    GRIMMORY_MCP_GRANTS_FILE: grantsFile,
    ...env,
  });
  server = await startHttpServer({
    client: grimmory,
    readOnly: options.readOnly ?? false,
    disabled: new Set(),
    settings,
    clientMetadata: new ClientMetadataReader({ allowLoopback: true }),
  });
  return server;
}

/** Serves a client's metadata document, and returns its client ID. */
async function serveDocument(change: (document: Record<string, unknown>) => Record<string, unknown> = (d) => d): Promise<string> {
  const port = await freePort();
  const id = `http://127.0.0.1:${port}/client.json`;
  documents = createServer((request, response) => {
    documentFetches += 1;
    if (request.url !== "/client.json") {
      response.writeHead(404).end();
      return;
    }
    const document = change({ client_id: id, client_name: "Test Client", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none" });
    response.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "max-age=3600" }).end(JSON.stringify(document));
  });
  await new Promise<void>((resolve) => documents!.listen(port, "127.0.0.1", resolve));
  return id;
}

interface SignIn {
  username?: string;
  password?: string;
  access?: string;
}

/** Signs in on the page as `admin` unless told otherwise, with the account's own password. */
function signInOnPage(authorizationUrl: string | URL, signIn: SignIn = {}, options: { origin?: string } = {}): Promise<Page> {
  const username = signIn.username ?? "admin";
  return signInAt(authorizationUrl, { username, password: signIn.password ?? PASSWORDS[username] ?? "", access: signIn.access ?? "read-write" }, options);
}

/** Lets the SDK's client sign in on the page, as `admin` unless told otherwise, and connects it. */
async function authorize(provider: TestProvider, signIn: SignIn = {}): Promise<Client> {
  const username = signIn.username ?? "admin";
  const client = await authorizeClient(server!.url, provider, {
    username,
    password: signIn.password ?? PASSWORDS[username] ?? "",
    access: signIn.access ?? "read-write",
  });
  clients.push(client);
  return client;
}

async function toolNames(client: Client): Promise<string[]> {
  return (await client.listTools()).tools.map((tool) => tool.name);
}

async function callText(client: Client, name: string, args: Record<string, unknown> = {}): Promise<{ isError: boolean; text: string }> {
  const result = await client.callTool({ name, arguments: args });
  return { isError: result.isError === true, text: (result.content as { text: string }[])[0]!.text };
}

/** A PKCE pair. */
function pkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

function authorizeUrl(clientId: string, params: Record<string, string> = {}): URL {
  const url = new URL(`${publicUrl}/mcp/authorize`);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_challenge: pkce().challenge,
    code_challenge_method: "S256",
    state: "state-1",
    resource: `${publicUrl}/mcp`,
    ...params,
  }).toString();
  return url;
}

async function post(path: string, form: Record<string, string>, headers: Record<string, string> = {}): Promise<{ status: number; body: Record<string, unknown> }> {
  const answer = await realFetch(`${publicUrl}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", ...headers },
    body: new URLSearchParams(form).toString(),
  });
  const text = await answer.text();
  return { status: answer.status, body: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
}

interface Tokens {
  access_token: string;
  refresh_token: string;
  expires_in: number;
}

/** Signs in on the page and exchanges the code, without the SDK. */
async function grant(clientId: string, signIn: SignIn = {}, extra: Record<string, string> = {}): Promise<Tokens> {
  const { verifier, challenge } = pkce();
  const back = location(await signInOnPage(authorizeUrl(clientId, { code_challenge: challenge }), signIn));
  const answer = await post("/mcp/token", {
    grant_type: "authorization_code",
    code: back.searchParams.get("code")!,
    redirect_uri: REDIRECT,
    code_verifier: verifier,
    client_id: clientId,
    ...extra,
  });
  expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  return answer.body as unknown as Tokens;
}

/** Whether an access token still gets in. */
function admitted(accessToken: string): Promise<boolean> {
  return admittedAt(publicUrl, accessToken);
}

function readGrants(): GrantFile {
  return JSON.parse(readFileSync(grantsFile, "utf8")) as GrantFile;
}

describe("readOAuthSettings", () => {
  it("is off without GRIMMORY_MCP_PUBLIC_URL, and then the HTTP server still needs its token", () => {
    expect(readOAuthSettings({})).toBeUndefined();
    expect(() => readHttpSettings({})).toThrow(/GRIMMORY_MCP_HTTP_TOKEN.*Or set GRIMMORY_MCP_PUBLIC_URL/s);
  });

  it("serves without a token of its own when OAuth is on", () => {
    const settings = readHttpSettings({ GRIMMORY_MCP_PUBLIC_URL: "https://grimmory.example.com/", GRIMMORY_MCP_GRANTS_FILE: join(tmpdir(), "grants.json") });
    expect(settings.token).toBeUndefined();
    expect(settings.oauth?.publicUrl).toBe("https://grimmory.example.com");
  });

  it("takes an https address without a path, or http on the loopback address", () => {
    const read = (url: string) => readOAuthSettings({ GRIMMORY_MCP_PUBLIC_URL: url, GRIMMORY_MCP_GRANTS_FILE: join(tmpdir(), "grants.json") });
    expect(read("http://127.0.0.1:6061")?.publicUrl).toBe("http://127.0.0.1:6061");
    expect(() => read("http://grimmory.example.com")).toThrow(/must be an https address/);
    expect(() => read("https://grimmory.example.com/mcp")).toThrow(/without a path/);
    expect(() => read("not an address")).toThrow(/without a path/);
  });

  it("reads the allowed users without regard to case, and the trusted proxies", () => {
    const settings = readOAuthSettings({
      GRIMMORY_MCP_PUBLIC_URL: "https://grimmory.example.com",
      GRIMMORY_MCP_ALLOWED_USERS: "Admin, editor",
      GRIMMORY_MCP_TRUSTED_PROXIES: "172.18.0.0/16, ::1",
      GRIMMORY_MCP_GRANTS_FILE: join(tmpdir(), "grants.json"),
    });
    expect(settings?.allowedUsers).toEqual(["admin", "editor"]);
    expect(settings?.trustedProxies?.check("172.18.4.2")).toBe(true);
    expect(() => readTrustedProxies("172.18.0.0/40")).toThrow(/GRIMMORY_MCP_TRUSTED_PROXIES/);
    expect(() => readTrustedProxies("proxy.example.com")).toThrow(/GRIMMORY_MCP_TRUSTED_PROXIES/);
  });

  it("takes passwords on the page unless GRIMMORY_MCP_PASSWORD_SIGN_IN is false", () => {
    const read = (value?: string) =>
      readOAuthSettings({
        GRIMMORY_MCP_PUBLIC_URL: "https://grimmory.example.com",
        GRIMMORY_MCP_GRANTS_FILE: join(tmpdir(), "grants.json"),
        ...(value === undefined ? {} : { GRIMMORY_MCP_PASSWORD_SIGN_IN: value }),
      });
    expect(read()?.passwordSignIn).toBe(true);
    expect(read("true")?.passwordSignIn).toBe(true);
    expect(read(" False ")?.passwordSignIn).toBe(false);
    expect(read("0")?.passwordSignIn).toBe(false);
    expect(() => read("sometimes")).toThrow(/GRIMMORY_MCP_PASSWORD_SIGN_IN must be true or false, not "sometimes"/);
  });
});

describe("the OAuth metadata", () => {
  it("names the resource and the issuer under /mcp, with CORS for browser-based clients", async () => {
    await start();
    const resource = await realFetch(`${publicUrl}/.well-known/oauth-protected-resource/mcp`);
    expect(resource.headers.get("access-control-allow-origin")).toBe("*");
    expect(await resource.json()).toMatchObject({ resource: `${publicUrl}/mcp`, authorization_servers: [`${publicUrl}/mcp`] });

    const metadata = (await (await realFetch(`${publicUrl}/.well-known/oauth-authorization-server/mcp`)).json()) as Record<string, unknown>;
    expect(metadata).toMatchObject({
      issuer: `${publicUrl}/mcp`,
      authorization_endpoint: `${publicUrl}/mcp/authorize`,
      token_endpoint: `${publicUrl}/mcp/token`,
      registration_endpoint: `${publicUrl}/mcp/register`,
      code_challenge_methods_supported: ["S256"],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    });
    expect(metadata.scopes_supported).toBeUndefined();
  });

  it("answers /mcp without a token with 401 that names the resource metadata", async () => {
    await start();
    const answer = await realFetch(`${publicUrl}/mcp`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    expect(answer.status).toBe(401);
    expect(answer.headers.get("www-authenticate")).toContain(`resource_metadata="${publicUrl}/.well-known/oauth-protected-resource/mcp"`);
  });
});

describe("signing in with OAuth", () => {
  it("lets a client with a metadata document sign in on the page and act as that account", async () => {
    const clientId = await serveDocument();
    await start();
    const client = await authorize(new TestProvider(CLIENT_METADATA, clientId));

    const status = JSON.parse((await callText(client, "grimmory_get_sign_in_status")).text) as Record<string, unknown>;
    expect(status).toMatchObject({
      method: "grant",
      signedInAs: "admin",
      grant: { client: `Test Client (from ${new URL(clientId).host})`, access: "read-write", signedInWith: "password" },
    });
    const markdown = await callText(client, "grimmory_get_sign_in_status", { response_format: "markdown" });
    expect(markdown.text).toContain("this client's sign-in on this server's sign-in page");
    expect(markdown.text).toContain("reading and changes, within the account's permissions");
    // The document is read once, and kept as its cache headers allow.
    expect(documentFetches).toBe(1);
  });

  it("lets a client register and sign in, and keeps only hashes of the tokens it gave out", async () => {
    await start();
    const provider = new TestProvider(CLIENT_METADATA);
    const client = await authorize(provider);
    expect(await toolNames(client)).toContain("grimmory_list_books");

    const file = readFileSync(grantsFile, "utf8");
    expect(file).not.toContain(provider.saved!.access_token);
    expect(file).not.toContain(provider.saved!.refresh_token!);
    const stored = readGrants();
    expect(stored.clients.map((registered) => registered.name)).toEqual(["Registered Client"]);
    expect(stored.grants).toMatchObject([{ username: "admin", access: "read-write", client: { source: "registered" } }]);
    if (process.platform !== "win32") expect(statSync(grantsFile).mode & 0o777).toBe(0o600);
  });

  it("gives each account its own tools, and read access only the read tools", async () => {
    const clientId = await serveDocument();
    await start();
    const admin = await toolNames(await authorize(new TestProvider(CLIENT_METADATA, clientId)));
    const editor = await toolNames(await authorize(new TestProvider(CLIENT_METADATA, clientId), { username: "editor" }));
    const reader = await toolNames(await authorize(new TestProvider(CLIENT_METADATA, clientId), { access: "read" }));

    expect(admin).toContain("grimmory_toggle_all_locks");
    // The editor may edit one book's metadata, but not lock many books' at once.
    expect(editor).not.toContain("grimmory_toggle_all_locks");
    expect(editor).toContain("grimmory_update_book_metadata");
    expect(reader).not.toContain("grimmory_toggle_all_locks");
    expect(reader).not.toContain("grimmory_update_book_metadata");
    expect(reader).toContain("grimmory_list_books");
  });

  it("confirms a preview only for the grant it was issued to", async () => {
    const id = (path: string) => Number(path.split("/").pop());
    fake.on("GET", /^\/api\/v1\/books\/\d+$/, (request) => json(createBook({ id: id(request.path) })));
    fake.on("PUT", /.*/, () => empty());
    const clientId = await serveDocument();
    await start();
    const first = await authorize(new TestProvider(CLIENT_METADATA, clientId));
    const second = await authorize(new TestProvider(CLIENT_METADATA, clientId));
    const args = { bookIds: Array.from({ length: CONFIRM_ABOVE + 1 }, (_, index) => index + 1), locked: true };

    const token = confirmToken(await callText(first, "grimmory_toggle_all_locks", args));
    expect(token).toBeDefined();
    const refused = await callText(second, "grimmory_toggle_all_locks", { ...args, confirm: token });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("issued to another client or account");
    const confirmed = await callText(first, "grimmory_toggle_all_locks", { ...args, confirm: token });
    expect(confirmed.isError).toBe(false);
  });

  it("lets a client that registered with a secret sign in only with it", async () => {
    await start();
    const registered = await realFetch(`${publicUrl}/mcp/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...CLIENT_METADATA, token_endpoint_auth_method: "client_secret_basic" }),
    });
    expect(registered.status).toBe(201);
    const { client_id: clientId, client_secret: secret } = (await registered.json()) as { client_id: string; client_secret: string };
    expect(secret).toMatch(/^[\w-]{43}$/);
    expect(readFileSync(grantsFile, "utf8")).not.toContain(secret);

    const { verifier, challenge } = pkce();
    const code = location(await signInOnPage(authorizeUrl(clientId, { code_challenge: challenge }))).searchParams.get("code")!;
    const form = { grant_type: "authorization_code", code, redirect_uri: REDIRECT, code_verifier: verifier };
    const basic = (password: string) => `Basic ${Buffer.from(`${clientId}:${password}`).toString("base64")}`;
    expect((await post("/mcp/token", form, { Authorization: basic("wrong") })).status).toBe(401);
    expect((await post("/mcp/token", { ...form, client_id: clientId })).status).toBe(401);
    const answer = await post("/mcp/token", form, { Authorization: basic(secret) });
    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({ token_type: "Bearer", expires_in: 3600 });
    expect(answer.body.scope).toBeUndefined();
  });

  it("serves both a client of its own token and OAuth clients when it has a token", async () => {
    await start({ GRIMMORY_MCP_HTTP_TOKEN: "own-token-0123456789-abcdefghijklmnopq" });
    const own = await realFetch(`${publicUrl}/mcp`, {
      method: "POST",
      headers: { Authorization: "Bearer own-token-0123456789-abcdefghijklmnopq", "Content-Type": "application/json", Accept: "application/json, text/event-stream", "Mcp-Method": "server/discover" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "server/discover", params: {} }),
    });
    expect(own.status).toBe(200);
    const tokens = await grant(await serveDocument());
    expect(await admitted(tokens.access_token)).toBe(true);
  });
});

describe("the sign-in page", () => {
  it("cannot be framed, cached or sent elsewhere, and binds its form to the browser", async () => {
    const clientId = await serveDocument();
    await start();
    const page = await browse(authorizeUrl(clientId));
    expect(page.status).toBe(200);
    const policy = page.headers.get("content-security-policy")!;
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain(`form-action 'self' http://127.0.0.1:1`);
    expect(page.headers.get("x-frame-options")).toBe("DENY");
    expect(page.headers.get("cache-control")).toBe("no-store");
    expect(page.headers.get("referrer-policy")).toBe("same-origin");
    expect(page.headers.get("set-cookie")).toMatch(/^__Host-grimmory-mcp=[\w-]{43}; Path=\/; Secure; HttpOnly; SameSite=Lax$/);
    expect(page.html).toContain("Test Client");
    expect(page.html).toContain("127.0.0.1:1");
    expect(page.html).not.toContain("<script");
  });

  it("refuses a form without the page's cookie, or from another site", async () => {
    const clientId = await serveDocument();
    await start();
    const page = await browse(authorizeUrl(clientId));
    const body = new URLSearchParams({ request: field(page.html, "request"), csrf: field(page.html, "csrf"), username: "admin", password: PASSWORDS.admin!, access: "read" });
    const withoutCookie = await browse(`${publicUrl}/mcp/authorize`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    });
    expect(withoutCookie.status).toBe(403);
    const elsewhere = await signInOnPage(authorizeUrl(clientId), {}, { origin: "https://evil.example" });
    expect(elsewhere.status).toBe(403);
    expect(fake.loginCount).toBe(0);
  });

  it("refuses a redirect address the client did not register, without sending the browser there", async () => {
    const clientId = await serveDocument();
    await start();
    const page = await browse(authorizeUrl(clientId, { redirect_uri: "https://evil.example/callback" }));
    expect(page.status).toBe(400);
    expect(page.headers.get("location")).toBeNull();
    expect(page.html).toContain("not one that Test Client registered");
  });

  it("sends errors in the request back to the client", async () => {
    const clientId = await serveDocument();
    await start();
    const back = async (params: Record<string, string>) => location(await browse(authorizeUrl(clientId, params))).searchParams;
    expect((await back({ code_challenge_method: "plain" })).get("error")).toBe("invalid_request");
    expect((await back({ code_challenge: "" })).get("error")).toBe("invalid_request");
    expect((await back({ response_type: "token" })).get("error")).toBe("unsupported_response_type");
    const target = await back({ resource: "https://other.example/mcp" });
    expect(target.get("error")).toBe("invalid_target");
    expect(target.get("state")).toBe("state-1");
    expect(target.get("iss")).toBe(`${publicUrl}/mcp`);
  });

  it("sends the browser back with access_denied when the user cancels", async () => {
    const clientId = await serveDocument();
    await start();
    const back = location(await signInOnPage(authorizeUrl(clientId), { access: "deny" }));
    expect(back.searchParams.get("error")).toBe("access_denied");
    expect(back.searchParams.get("state")).toBe("state-1");
    expect(fake.loginCount).toBe(0);
  });

  it("stops asking Grimmory after 3 failed sign-ins from one address within 15 minutes", async () => {
    const clientId = await serveDocument();
    await start();
    for (let attempt = 0; attempt < 3; attempt++) {
      const page = await signInOnPage(authorizeUrl(clientId), { password: "wrong" });
      expect(page.status).toBe(200);
      expect(page.html).toContain("Wrong username or password");
    }
    const blocked = await signInOnPage(authorizeUrl(clientId));
    expect(blocked.status).toBe(429);
    expect(blocked.html).toContain("Too many failed sign-ins");
    expect(fake.loginCount).toBe(3);
  });

  it("says so when Grimmory refuses sign-ins for a while", async () => {
    fake.on("POST", "/api/v1/auth/login", () => apiError(429, "Too many failed login attempts"));
    const clientId = await serveDocument();
    await start();
    const page = await signInOnPage(authorizeUrl(clientId));
    expect(page.status).toBe(429);
    expect(page.html).toContain("Grimmory refuses sign-ins for now");
  });

  it("lets only the accounts in GRIMMORY_MCP_ALLOWED_USERS sign in", async () => {
    const clientId = await serveDocument();
    await start({ GRIMMORY_MCP_ALLOWED_USERS: "Editor" });
    const refused = await signInOnPage(authorizeUrl(clientId), { username: "admin" });
    expect(refused.html).toContain("this account may not use this server");
    expect(fake.loginCount).toBe(0);
    expect(location(await signInOnPage(authorizeUrl(clientId), { username: "editor" })).searchParams.get("code")).toBeTruthy();
  });
});

describe("single sign-on on the page", () => {
  const PROVIDER = { providerName: "Dex", clientId: "grimmory", issuerUri: `${BASE_URL}/dex`, scopes: "openid profile email offline_access" };
  const CALLBACK = () => `${publicUrl}/mcp/oauth2-callback`;
  let states: number;
  let callbacks: RecordedRequest[];
  /** Grimmory's answer when the server hands it the provider's code. */
  let exchanged: () => Response;

  beforeEach(() => {
    states = 0;
    callbacks = [];
    exchanged = () => json({ accessToken: jwt("editor", 7200), refreshToken: jwt("editor", 30 * 86400) });
    fake.on("GET", "/api/v1/public-settings", { oidcEnabled: true, remoteAuthEnabled: false, oidcProviderDetails: PROVIDER });
    fake.on("GET", "/dex/.well-known/openid-configuration", { issuer: PROVIDER.issuerUri, authorization_endpoint: `${BASE_URL}/dex/auth` });
    fake.on("GET", "/api/v1/auth/oidc/state", () => json({ state: `grimmory-state-${++states}` }));
    fake.on("POST", "/api/v1/auth/oidc/callback", (request) => {
      callbacks.push(request);
      return exchanged();
    });
  });

  /** What Dex does for a person who signs in there: sends the browser back with a code, or with an error. */
  function atDex(error?: string): AtProvider {
    return (address) => {
      const back = new URL(address.searchParams.get("redirect_uri")!);
      const state = address.searchParams.get("state")!;
      back.search = new URLSearchParams(error ? { error, error_description: "The user declined.", state } : { code: "dex-code", state }).toString();
      return Promise.resolve(back.href);
    };
  }

  it("is offered next to passwords, with the provider's name, and the page may send the browser there", async () => {
    const clientId = await serveDocument();
    await start();
    const page = await browse(authorizeUrl(clientId));
    expect(page.html).toContain("With Dex");
    expect(page.html).toContain('name="password"');
    expect(page.headers.get("content-security-policy")).toContain(`form-action 'self' http://127.0.0.1:1 ${BASE_URL}`);
  });

  it("sends the browser to the provider only once the user chose what the client may do", async () => {
    const clientId = await serveDocument();
    await start();
    const undecided = await startSsoOnPage(authorizeUrl(clientId), "");
    expect(undecided.answer.status).toBe(200);
    expect(undecided.answer.html).toContain("Choose what the client may do.");
    expect(states).toBe(0);

    const address = location((await startSsoOnPage(authorizeUrl(clientId), "read")).answer);
    expect(`${address.origin}${address.pathname}`).toBe(`${BASE_URL}/dex/auth`);
    expect(Object.fromEntries(address.searchParams)).toMatchObject({
      response_type: "code",
      client_id: "grimmory",
      redirect_uri: CALLBACK(),
      scope: PROVIDER.scopes,
      code_challenge_method: "S256",
      state: "grimmory-state-1",
    });
    expect(address.searchParams.get("code_challenge")).toMatch(/^[\w-]{43}$/);
    expect(address.searchParams.get("nonce")).toMatch(/^[\w-]{43}$/);
  });

  it("signs the client in as the account Grimmory signed in, handing Grimmory the code from the server's address", async () => {
    const clientId = await serveDocument();
    await start();
    let address: URL | undefined;
    const client = await authorizeClient(server!.url, new TestProvider(CLIENT_METADATA, clientId), (url) =>
      signInWithSsoOnPage(url, (at) => {
        address = at;
        return atDex()(at);
      }),
    );
    clients.push(client);

    const status = JSON.parse((await callText(client, "grimmory_get_sign_in_status")).text) as Record<string, unknown>;
    expect(status).toMatchObject({ method: "grant", signedInAs: "editor", grant: { access: "read-write", signedInWith: "oidc" } });
    expect(callbacks).toHaveLength(1);
    expect(callbacks[0]!.headers.get("origin")).toBe(publicUrl);
    const body = callbacks[0]!.body as Record<string, string>;
    expect(body).toEqual({
      code: "dex-code",
      codeVerifier: expect.stringMatching(/^[\w-]{43}$/) as string,
      redirectUri: CALLBACK(),
      nonce: address!.searchParams.get("nonce"),
      state: "grimmory-state-1",
    });
    expect(createHash("sha256").update(body.codeVerifier!).digest("base64url")).toBe(address!.searchParams.get("code_challenge"));
    expect(readGrants().grants).toEqual([expect.objectContaining({ username: "editor", signedInWith: "oidc" })]);
    expect(fake.loginCount).toBe(0);
  });

  it("takes the provider's answer only in the browser that started the sign-in, and only once", async () => {
    const clientId = await serveDocument();
    await start();
    const elsewhere = await signInWithSsoOnPage(authorizeUrl(clientId), atDex(), { cookie: `__Host-grimmory-mcp=${"x".repeat(43)}` });
    expect(elsewhere.status).toBe(403);
    expect(elsewhere.html).toContain("started in another browser");

    const started = await startSsoOnPage(authorizeUrl(clientId));
    const back = await atDex()(location(started.answer));
    const first = await browse(back, { headers: { Cookie: started.cookie } });
    expect(location(first).searchParams.get("code")).toBeTruthy();
    const again = await browse(back, { headers: { Cookie: started.cookie } });
    expect(again.status).toBe(400);
    expect(again.html).toContain("This sign-in has ended");
    expect(callbacks).toHaveLength(1);
  });

  it("shows the page again when the provider or Grimmory refuses the sign-in", async () => {
    const clientId = await serveDocument();
    await start();
    const declined = await signInWithSsoOnPage(authorizeUrl(clientId), atDex("access_denied"));
    expect(declined.status).toBe(200);
    expect(declined.html).toContain("Dex refused the sign-in: access_denied (The user declined.)");
    expect(declined.html).toContain('name="request"');

    exchanged = () => new Response("Invalid CORS request", { status: 403 });
    const origins = await signInWithSsoOnPage(authorizeUrl(clientId), atDex());
    expect(origins.status).toBe(502);
    expect(origins.html).toContain(`its ALLOWED_ORIGINS setting has to list ${publicUrl}`);

    exchanged = () => apiError(403, "User sso-reader is not provisioned");
    const unknown = await signInWithSsoOnPage(authorizeUrl(clientId), atDex());
    expect(unknown.html).toContain("User sso-reader is not provisioned");
    expect(existsSync(grantsFile) ? readGrants().grants : []).toEqual([]);
  });

  it("lets only the accounts in GRIMMORY_MCP_ALLOWED_USERS sign in", async () => {
    const clientId = await serveDocument();
    await start({ GRIMMORY_MCP_ALLOWED_USERS: "admin" });
    const page = await signInWithSsoOnPage(authorizeUrl(clientId), atDex());
    expect(page.status).toBe(200);
    expect(page.html).toContain("this account may not use this server");
    expect(existsSync(grantsFile) ? readGrants().grants : []).toEqual([]);
  });

  it("is the only way in with GRIMMORY_MCP_PASSWORD_SIGN_IN=false, which refuses passwords", async () => {
    const clientId = await serveDocument();
    await start({ GRIMMORY_MCP_PASSWORD_SIGN_IN: "false" });
    const page = await browse(authorizeUrl(clientId));
    expect(page.html).toContain("With Dex");
    expect(page.html).not.toContain('name="password"');
    const password = await signInOnPage(authorizeUrl(clientId));
    expect(password.status).toBe(403);
    expect(password.html).toContain("This server takes no passwords");
    expect(fake.loginCount).toBe(0);
    expect(location(await signInWithSsoOnPage(authorizeUrl(clientId), atDex())).searchParams.get("code")).toBeTruthy();
  });

  it("is left out while Grimmory has it off", async () => {
    fake.on("GET", "/api/v1/public-settings", { oidcEnabled: false, remoteAuthEnabled: false });
    const clientId = await serveDocument();
    await start();
    const page = await browse(authorizeUrl(clientId));
    expect(page.html).not.toContain("With Dex");
    expect(page.html).not.toContain("single sign-on");
    expect(page.html).toContain('name="password"');
    expect(page.headers.get("content-security-policy")).toContain("form-action 'self' http://127.0.0.1:1;");
  });

  it("is said to be unavailable when the provider cannot be reached, while passwords still work", async () => {
    fake.on("GET", "/dex/.well-known/openid-configuration", () => new Response("down", { status: 503 }));
    const clientId = await serveDocument();
    await start();
    const page = await browse(authorizeUrl(clientId));
    expect(page.html).toContain("Single sign-on is unavailable just now");
    expect(location(await signInOnPage(authorizeUrl(clientId))).searchParams.get("code")).toBeTruthy();
  });

  it("leaves only Cancel when Grimmory has it off and the server takes no passwords", async () => {
    fake.on("GET", "/api/v1/public-settings", { oidcEnabled: false, remoteAuthEnabled: false });
    const clientId = await serveDocument();
    await start({ GRIMMORY_MCP_PASSWORD_SIGN_IN: "false" });
    const page = await browse(authorizeUrl(clientId));
    expect(page.html).toContain("No one can sign in here just now");
    expect(page.html).not.toContain('value="read"');
    const cancel = await browse(`${publicUrl}/mcp/authorize`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: page.headers.get("set-cookie")!.split(";")[0]!, Origin: publicUrl },
      body: new URLSearchParams({ request: field(page.html, "request"), csrf: field(page.html, "csrf"), access: "deny" }).toString(),
    });
    expect(location(cancel).searchParams.get("error")).toBe("access_denied");
  });
});

describe("the token endpoint", () => {
  it("refuses a wrong PKCE verifier and a wrong redirect address", async () => {
    const clientId = await serveDocument();
    await start();
    const { challenge } = pkce();
    const code = location(await signInOnPage(authorizeUrl(clientId, { code_challenge: challenge }))).searchParams.get("code")!;
    const wrongVerifier = await post("/mcp/token", { grant_type: "authorization_code", code, redirect_uri: REDIRECT, code_verifier: pkce().verifier, client_id: clientId });
    expect(wrongVerifier.body.error).toBe("invalid_grant");
    const wrongRedirect = await post("/mcp/token", { grant_type: "authorization_code", code, redirect_uri: "http://127.0.0.1:2/callback", code_verifier: pkce().verifier, client_id: clientId });
    expect(wrongRedirect.body.error).toBe("invalid_grant");
  });

  it("ends the grant when its code comes back a second time", async () => {
    const clientId = await serveDocument();
    await start();
    const { verifier, challenge } = pkce();
    const code = location(await signInOnPage(authorizeUrl(clientId, { code_challenge: challenge }))).searchParams.get("code")!;
    const form = { grant_type: "authorization_code", code, redirect_uri: REDIRECT, code_verifier: verifier, client_id: clientId };
    const first = await post("/mcp/token", form);
    expect(first.status).toBe(200);
    expect(await admitted(first.body.access_token as string)).toBe(true);
    const second = await post("/mcp/token", form);
    expect(second.body.error).toBe("invalid_grant");
    expect(await admitted(first.body.access_token as string)).toBe(false);
  });

  it("gives new tokens for a refresh token once, renews the Grimmory session, and ends the grant at a second use", async () => {
    const clientId = await serveDocument();
    await start();
    const tokens = await grant(clientId);
    const before = readGrants().grants[0]!.grimmory.refreshToken;

    const renewed = await post("/mcp/token", { grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: clientId });
    expect(renewed.status).toBe(200);
    expect(renewed.body.refresh_token).not.toBe(tokens.refresh_token);
    expect(readGrants().grants[0]!.grimmory.refreshToken).not.toBe(before);
    // The access token of before stays valid until it expires.
    expect(await admitted(tokens.access_token)).toBe(true);
    expect(await admitted(renewed.body.access_token as string)).toBe(true);

    const replayed = await post("/mcp/token", { grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: clientId });
    expect(replayed.body.error).toBe("invalid_grant");
    expect(await admitted(renewed.body.access_token as string)).toBe(false);
    expect(readGrants().grants).toEqual([]);
  });

  it("ends the grant when Grimmory refuses to renew its session, but not when Grimmory is away", async () => {
    const clientId = await serveDocument();
    await start();
    const tokens = await grant(clientId);

    fake.on("POST", "/api/v1/auth/refresh", () => apiError(503, "Service unavailable"));
    const away = await post("/mcp/token", { grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: clientId });
    expect(away.status).toBe(200);

    refusedRefresh = () => true;
    fake.on("POST", "/api/v1/auth/refresh", () => apiError(401, "Invalid refresh token"));
    const refused = await post("/mcp/token", { grant_type: "refresh_token", refresh_token: away.body.refresh_token as string, client_id: clientId });
    expect(refused.body.error).toBe("invalid_grant");
    expect(refused.body.error_description).toContain("signed out everywhere");
    expect(await admitted(away.body.access_token as string)).toBe(false);
  });

  it("does not take a refresh token from another client", async () => {
    const clientId = await serveDocument();
    await start();
    const tokens = await grant(clientId);
    const registered = await realFetch(`${publicUrl}/mcp/register`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(CLIENT_METADATA) });
    const { client_id: other } = (await registered.json()) as { client_id: string };
    const answer = await post("/mcp/token", { grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: other });
    expect(answer.body.error).toBe("invalid_grant");
    expect(await admitted(tokens.access_token)).toBe(true);
  });

  it("ends a grant that the client revokes", async () => {
    const clientId = await serveDocument();
    await start();
    const tokens = await grant(clientId);
    const answer = await post("/mcp/revoke", { token: tokens.refresh_token, client_id: clientId });
    expect(answer.status).toBe(200);
    expect(await admitted(tokens.access_token)).toBe(false);
  });

  it("renews a grant's Grimmory session when Grimmory refuses its access token during a request", async () => {
    const clientId = await serveDocument();
    await start();
    const client = await authorize(new TestProvider(CLIENT_METADATA, clientId));
    const first = readGrants().grants[0]!.grimmory.accessToken;
    fake.on("GET", "/api/v1/libraries", (request) =>
      request.headers.get("authorization") === `Bearer ${first}` ? apiError(401, "Token expired") : json([]),
    );
    const answer = await callText(client, "grimmory_list_libraries");
    expect(answer.isError).toBe(false);
    expect(readGrants().grants[0]!.grimmory.accessToken).not.toBe(first);
  });
});

describe("registration", () => {
  it("takes https redirect addresses and http on the loopback address only", async () => {
    await start();
    const register = (body: object) =>
      realFetch(`${publicUrl}/mcp/register`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const plain = await register({ ...CLIENT_METADATA, redirect_uris: ["http://client.example/callback"] });
    expect(plain.status).toBe(400);
    expect(((await plain.json()) as { error: string }).error).toBe("invalid_redirect_uri");
    expect((await register({ ...CLIENT_METADATA, token_endpoint_auth_method: "private_key_jwt" })).status).toBe(400);
    expect((await register({ ...CLIENT_METADATA, redirect_uris: ["https://client.example/callback"] })).status).toBe(201);
  });

  it("takes at most 10 registrations an hour from one address", async () => {
    await start();
    const register = () =>
      realFetch(`${publicUrl}/mcp/register`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(CLIENT_METADATA) });
    for (let count = 0; count < 10; count++) expect((await register()).status).toBe(201);
    const refused = await register();
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBeTruthy();
  });
});

describe("the grants file", () => {
  it("is served by one server process at a time", async () => {
    await start();
    const settings = readHttpSettings({ GRIMMORY_MCP_PUBLIC_URL: publicUrl, GRIMMORY_MCP_HTTP_PORT: "0", GRIMMORY_MCP_GRANTS_FILE: grantsFile });
    await expect(startHttpServer({ client: grimmory, readOnly: false, disabled: new Set(), settings })).rejects.toThrow(/Another server process serves the grants/);
  });

  it("lists grants and ends one with the grants command, which the running server notices", async () => {
    const clientId = await serveDocument();
    await start();
    const tokens = await grant(clientId, { access: "read" });
    const run = async (...args: string[]) => {
      let output = "";
      let errors = "";
      const sink = (append: (text: string) => void) => new Writable({ write: (chunk: Buffer, _encoding, done) => (append(chunk.toString()), done()) });
      const code = await runCommand("grants", args, {
        input: process.stdin,
        output: sink((text) => (output += text)),
        errors: sink((text) => (errors += text)),
        env: { GRIMMORY_MCP_GRANTS_FILE: grantsFile },
      });
      return { code, output, errors };
    };
    const listed = await run();
    const id = readGrants().grants[0]!.id;
    expect(listed.output).toContain(`${id}  Test Client (from ${new URL(clientId).host})`);
    expect(listed.output).toContain("acts as admin at https://grimmory.example, allowed reading only");

    expect((await run("revoke", id)).output).toContain(`Ended grant ${id}`);
    expect(await admitted(tokens.access_token)).toBe(false);
    const missing = await run("revoke", id);
    expect(missing.code).toBe(1);
    expect(missing.errors).toContain(`holds no grant ${id}`);
  });

  it("refuses a file that this server did not write", async () => {
    const { writeFileSync } = await import("node:fs");
    writeFileSync(grantsFile, '{"grants": "everything"}');
    await expect(new GrantStore(grantsFile).read()).rejects.toThrow(/not one this server wrote/);
  });
});

describe("client metadata documents", () => {
  it("are read only from addresses on the internet", () => {
    for (const address of ["127.0.0.1", "10.1.2.3", "172.20.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "224.0.0.1"]) {
      expect(isPrivateAddress(address), address).toBe(true);
    }
    for (const address of ["93.184.216.34", "2606:4700::6810:84e5", "::ffff:93.184.216.34"]) {
      expect(isPrivateAddress(address), address).toBe(false);
    }
  });

  it("are refused when they are not https, lie on a private address, redirect, or name another client", async () => {
    const reader = new ClientMetadataReader();
    await expect(reader.read("http://client.example/client.json")).rejects.toThrow(/not an https address/);
    await expect(reader.read("https://127.0.0.1/client.json")).rejects.toThrow(/not an address on the internet/);
    await expect(reader.read("https://client.example/")).rejects.toThrow(/not a valid address of a metadata document/);
    await expect(reader.read("https://client.example/a/./client.json")).rejects.toThrow(/not a valid address of a metadata document/);
    await expect(reader.read("HTTPS://client.example/client.json")).rejects.toThrow(/not a valid address of a metadata document/);

    const loopback = new ClientMetadataReader({ allowLoopback: true });
    const moved = await serveDocument();
    documents!.removeAllListeners("request");
    documents!.on("request", (_request, response) => response.writeHead(302, { Location: "https://client.example/" }).end());
    await expect(loopback.read(moved)).rejects.toThrow(/answered 302/);
  });

  it("are refused when they name another client ID or ask for a client secret", async () => {
    const reader = new ClientMetadataReader({ allowLoopback: true });
    const other = await serveDocument((document) => ({ ...document, client_id: "https://client.example/client.json" }));
    await expect(reader.read(other)).rejects.toThrow(/names another client ID/);
    await new Promise((resolve) => documents!.close(resolve));
    const secret = await serveDocument((document) => ({ ...document, token_endpoint_auth_method: "client_secret_basic" }));
    await expect(reader.read(secret)).rejects.toThrow(/does not offer/);
  });

  it("check redirect addresses and registrations", () => {
    expect(redirectProblem("https://claude.ai/api/mcp/auth_callback")).toBeUndefined();
    expect(redirectProblem("http://localhost:33418/callback")).toBeUndefined();
    expect(redirectProblem("http://client.example/callback")).toContain("neither https");
    expect(redirectProblem("https://client.example/callback#fragment")).toContain("fragment");
    expect(() => readRegistration({ redirect_uris: [REDIRECT], grant_types: ["client_credentials"] })).toThrow(/grant_types/);
    expect(readRegistration({ redirect_uris: [REDIRECT], client_name: "  A\u0000 name\n" }).name).toBe("A name");
  });
});

describe("visitors", () => {
  const request = (remoteAddress: string, forwarded?: string) =>
    ({ socket: { remoteAddress }, headers: forwarded ? { "x-forwarded-for": forwarded } : {} }) as never;

  it("read X-Forwarded-For only from trusted proxies, from the right", () => {
    const proxies = readTrustedProxies("172.18.0.0/16");
    expect(visitorAddress(request("::ffff:172.18.0.5", "198.51.100.7, 203.0.113.9"), proxies)).toBe("203.0.113.9");
    expect(visitorAddress(request("172.18.0.5", "198.51.100.7, 172.18.0.9"), proxies)).toBe("198.51.100.7");
    expect(visitorAddress(request("203.0.113.1", "198.51.100.7"), proxies)).toBe("203.0.113.1");
    expect(visitorAddress(request("172.18.0.5", "198.51.100.7"), undefined)).toBe("172.18.0.5");
  });

  it("are limited to a number of attempts within a window", () => {
    vi.useFakeTimers({ now: Date.parse("2026-12-21T10:00:00Z") });
    const limit = new AttemptLimit(2, 60_000);
    limit.record("a");
    limit.record("a");
    expect(limit.blockedUntil("a")).toBe(Date.parse("2026-12-21T10:01:00Z"));
    expect(limit.blockedUntil("b")).toBeUndefined();
    vi.advanceTimersByTime(60_001);
    expect(limit.blockedUntil("a")).toBeUndefined();
  });
});
