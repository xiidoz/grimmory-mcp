// ============================================================================
// MCP over Streamable HTTP: `grimmory-mcp http` (Grimmory is faked; the server listens on a free local port)
// ============================================================================

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { SkillsClient } from "@modelcontextprotocol/client/ext/skills";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONFIRM_ABOVE } from "../src/constants.js";
import { readHttpSettings, startHttpServer, type HttpServer } from "../src/http.js";
import { GrimmoryClient } from "../src/services/grimmory-client.js";
import { loadServedSkills } from "../src/skills.js";
import { setLogging } from "../src/utils.js";
import { checkAnswer } from "./helpers/answer-check.js";
import { confirmToken } from "./helpers/confirm-token.js";
import { createBook } from "./helpers/factories.js";
import { BASE_URL, FakeGrimmory, empty, json } from "./helpers/fake-grimmory.js";
import { recordedAnswer } from "./helpers/recorded.js";

/** Node's own fetch, for the MCP client: the tests stub the global one with the fake Grimmory. */
const realFetch = globalThis.fetch;
const TOKEN = "test-token-0123456789-abcdefghijklmnopq";
const LEGACY = "2025-11-25";
const MODERN = "2026-07-28";

let fake: FakeGrimmory;
let grimmory: GrimmoryClient;
let server: HttpServer | undefined;
let clients: Client[] = [];

beforeEach(() => {
  fake = new FakeGrimmory();
  vi.stubGlobal("fetch", fake.fetch);
  grimmory = new GrimmoryClient({ baseUrl: BASE_URL, username: "reader", password: "secret", timeoutMs: 2000, longTimeoutMs: 2000 });
});

afterEach(async () => {
  for (const client of clients) await client.close().catch(() => undefined);
  clients = [];
  await server?.close();
  server = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setLogging(true);
});

/** Starts the server on a free port, with the test token and these settings on top. */
async function start(
  env: Record<string, string> = {},
  options: { readOnly?: boolean; skills?: Awaited<ReturnType<typeof loadServedSkills>> } = {},
): Promise<HttpServer> {
  const settings = readHttpSettings({ GRIMMORY_MCP_HTTP_TOKEN: TOKEN, GRIMMORY_MCP_HTTP_PORT: "0", ...env });
  server = await startHttpServer({
    client: grimmory,
    readOnly: options.readOnly ?? false,
    disabled: new Set(),
    skills: options.skills,
    settings,
  });
  return server;
}

/** Connects a client of one revision: 2026-07-28 by default, or 2025-11-25. */
async function connect(
  options: { revision?: typeof LEGACY | typeof MODERN; onToolsChanged?: (names: string[]) => void } = {},
): Promise<{ client: Client; transport: StreamableHTTPClientTransport }> {
  const client = new Client(
    { name: "test-client", version: "0.0.1" },
    {
      // The SDK's client asks for 2026-07-28 with server/discover only when it is told to.
      ...(options.revision === LEGACY ? {} : { versionNegotiation: { mode: { pin: MODERN } } }),
      ...(options.onToolsChanged
        ? {
            listChanged: {
              tools: { onChanged: (_error: Error | null, tools: { name: string }[] | null) => options.onToolsChanged!((tools ?? []).map((tool) => tool.name)) },
            },
          }
        : {}),
    },
  );
  const transport = new StreamableHTTPClientTransport(new URL(server!.url), {
    fetch: realFetch,
    requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } },
  });
  await client.connect(transport);
  clients.push(client);
  return { client, transport };
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args });
  checkAnswer(name, args, result);
  const text = (result.content as { type: string; text: string }[])[0]!.text;
  return { isError: result.isError === true, text };
}

interface RawAnswer {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

/** One request through node:http, which sends the Host and Origin headers as given. */
function raw(method: string, path: string, headers: Record<string, string> = {}, body?: string): Promise<RawAnswer> {
  const url = new URL(path, server!.url);
  return new Promise((resolve, reject) => {
    const sent = httpRequest(url, { method, headers }, (response) => {
      let text = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => (text += chunk));
      response.on("end", () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: text }));
    });
    sent.on("error", reject);
    sent.end(body);
  });
}

/** A 2025 initialize request, the first a client of that revision sends. */
const INITIALIZE = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: LEGACY, capabilities: {}, clientInfo: { name: "raw", version: "0.0.1" } },
});
const POST_HEADERS = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };

function writeTemp(content: string): { file: string; done: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "grimmory-mcp-http-"));
  const file = join(dir, "token");
  writeFileSync(file, content);
  return { file, done: () => rmSync(dir, { recursive: true, force: true }) };
}

describe("readHttpSettings", () => {
  it("listens on 127.0.0.1:6061 and allows no browser origins by default", () => {
    expect(readHttpSettings({ GRIMMORY_MCP_HTTP_TOKEN: TOKEN })).toEqual({ token: TOKEN, host: "127.0.0.1", port: 6061, origins: [] });
  });

  it("refuses to serve without a token, and says how to make one", () => {
    expect(() => readHttpSettings({})).toThrow(/GRIMMORY_MCP_HTTP_TOKEN.*grimmory-mcp token/s);
  });

  it("refuses a token shorter than 32 characters", () => {
    expect(() => readHttpSettings({ GRIMMORY_MCP_HTTP_TOKEN: "a".repeat(31) })).toThrow(/at least 32 characters/);
    expect(readHttpSettings({ GRIMMORY_MCP_HTTP_TOKEN: "a".repeat(32) }).token).toBe("a".repeat(32));
  });

  it("refuses a token with characters a header cannot carry as a bearer token", () => {
    expect(() => readHttpSettings({ GRIMMORY_MCP_HTTP_TOKEN: `${"a".repeat(32)} b` })).toThrow(/characters/);
  });

  it("reads the token from a file, such as a Docker secret, without its line break", () => {
    const temp = writeTemp(`${TOKEN}\n`);
    try {
      expect(readHttpSettings({ GRIMMORY_MCP_HTTP_TOKEN_FILE: temp.file }).token).toBe(TOKEN);
      expect(() => readHttpSettings({ GRIMMORY_MCP_HTTP_TOKEN: TOKEN, GRIMMORY_MCP_HTTP_TOKEN_FILE: temp.file })).toThrow(/not both/);
    } finally {
      temp.done();
    }
  });

  it("reads the address, the port and the origins", () => {
    const settings = readHttpSettings({
      GRIMMORY_MCP_HTTP_TOKEN: TOKEN,
      GRIMMORY_MCP_HTTP_HOST: "0.0.0.0",
      GRIMMORY_MCP_HTTP_PORT: "8080",
      GRIMMORY_MCP_HTTP_ORIGINS: "http://localhost:6274/, https://inspector.example.com",
    });
    expect(settings).toMatchObject({ host: "0.0.0.0", port: 8080, origins: ["http://localhost:6274", "https://inspector.example.com"] });
  });

  it("refuses a port that is not one, and an origin that is not one", () => {
    for (const port of ["70000", "-1", "80a", "1.5"]) {
      expect(() => readHttpSettings({ GRIMMORY_MCP_HTTP_TOKEN: TOKEN, GRIMMORY_MCP_HTTP_PORT: port })).toThrow(/GRIMMORY_MCP_HTTP_PORT/);
    }
    for (const origin of ["localhost:6274", "http://localhost:6274/inspector", "ftp://example.com"]) {
      expect(() => readHttpSettings({ GRIMMORY_MCP_HTTP_TOKEN: TOKEN, GRIMMORY_MCP_HTTP_ORIGINS: origin })).toThrow(/GRIMMORY_MCP_HTTP_ORIGINS/);
    }
  });
});

describe("the HTTP server", () => {
  it("serves clients of 2026-07-28: they list the tools and call them", async () => {
    await start();
    const { client, transport } = await connect();

    expect(transport.protocolVersion).toBe(MODERN);
    const names = (await client.listTools()).tools.map((tool) => tool.name);
    expect(names).toContain("grimmory_get_sign_in_status");
    const status = await call(client, "grimmory_get_sign_in_status");
    expect(status.isError).toBe(false);
  });

  it("serves clients of 2025 without sessions", async () => {
    await start();
    const { client, transport } = await connect({ revision: LEGACY });

    expect(transport.protocolVersion).toBe(LEGACY);
    expect(transport.sessionId).toBeUndefined();
    expect((await call(client, "grimmory_get_sign_in_status")).isError).toBe(false);
  });

  it.each([MODERN, LEGACY] as const)("serves its skills to clients of %s", async (revision) => {
    await start({}, { skills: await loadServedSkills() });
    const { client } = await connect({ revision });
    const skills = new SkillsClient(client);

    const listed = (await skills.list()).skills;

    expect(listed).toHaveLength(5);
    for (const skill of listed) expect((await skills.read(skill)).verified, skill.uri).toBe(true);
  });

  it("confirms a preview in a later request", async () => {
    const id = (path: string) => Number(path.split("/").pop());
    fake.on("GET", /^\/api\/v1\/books\/\d+$/, (request) => json(createBook({ id: id(request.path) })));
    fake.on("PUT", /.*/, () => empty());
    fake.on("POST", /^\/api\/v1\/books\/.*/, () => empty());
    await start();
    const { client } = await connect();
    const args = { bookIds: Array.from({ length: CONFIRM_ABOVE + 1 }, (_, index) => index + 1), locked: true };

    const preview = await call(client, "grimmory_toggle_all_locks", args);
    const token = confirmToken(preview);
    expect(token).toBeDefined();
    const writes = () => fake.requests.filter((request) => request.method !== "GET" && !request.path.startsWith("/api/v1/auth/")).length;
    expect(writes()).toBe(0);

    const confirmed = await call(client, "grimmory_toggle_all_locks", { ...args, confirm: token });
    expect(confirmed.isError).toBe(false);
    expect(writes()).toBeGreaterThan(0);
  });

  it("refuses a request without the token, or with a wrong one, with 401 and never logs the token", async () => {
    await start();
    const logged = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const wrong = "x".repeat(40);

    const missing = await raw("POST", "/mcp", POST_HEADERS, INITIALIZE);
    const refused = await raw("POST", "/mcp", { ...POST_HEADERS, Authorization: `Bearer ${wrong}` }, INITIALIZE);
    const notBearer = await raw("POST", "/mcp", { ...POST_HEADERS, Authorization: `Basic ${TOKEN}` }, INITIALIZE);

    expect(missing.status).toBe(401);
    expect(missing.headers["www-authenticate"]).toBe('Bearer realm="grimmory-mcp"');
    expect(refused.status).toBe(401);
    expect(refused.headers["www-authenticate"]).toBe('Bearer realm="grimmory-mcp", error="invalid_token"');
    expect(notBearer.status).toBe(401);
    const log = logged.mock.calls.map(([text]) => String(text)).join("");
    expect(log).toMatch(/Refused POST \/mcp from 127\.0\.0\.1: no bearer token/);
    expect(log).toMatch(/Refused POST \/mcp from 127\.0\.0\.1: wrong bearer token/);
    expect(log).not.toContain(wrong);
    expect(log).not.toContain(TOKEN);
  });

  it("refuses an Origin that is not allowed with 403, and answers allowed origins with CORS", async () => {
    await start({ GRIMMORY_MCP_HTTP_ORIGINS: "http://localhost:6274" });
    const authorized = { ...POST_HEADERS, Authorization: `Bearer ${TOKEN}` };

    const foreign = await raw("POST", "/mcp", { ...authorized, Origin: "http://attacker.example:6061" }, INITIALIZE);
    const allowed = await raw("POST", "/mcp", { ...authorized, Origin: "http://localhost:6274" }, INITIALIZE);
    const preflight = await raw("OPTIONS", "/mcp", {
      Origin: "http://localhost:6274",
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": "authorization, content-type, mcp-protocol-version",
    });

    expect(foreign.status).toBe(403);
    expect(foreign.headers["access-control-allow-origin"]).toBeUndefined();
    expect(allowed.status).toBe(200);
    expect(allowed.headers["access-control-allow-origin"]).toBe("http://localhost:6274");
    expect(preflight.status).toBe(204);
    expect(preflight.headers["access-control-allow-origin"]).toBe("http://localhost:6274");
    expect(preflight.headers["access-control-allow-methods"]).toContain("POST");
    expect(preflight.headers["access-control-allow-headers"]).toBe("authorization, content-type, mcp-protocol-version");
  });

  it("accepts the Host that a reverse proxy passes on", async () => {
    await start();

    const proxied = await raw("POST", "/mcp", { ...POST_HEADERS, Authorization: `Bearer ${TOKEN}`, Host: "grimmory.example.com" }, INITIALIZE);

    expect(proxied.status).toBe(200);
  });

  it("answers GET and DELETE on /mcp with 405", async () => {
    await start();
    const authorized = { Authorization: `Bearer ${TOKEN}`, Accept: "text/event-stream" };

    expect((await raw("GET", "/mcp", authorized)).status).toBe(405);
    expect((await raw("DELETE", "/mcp", authorized)).status).toBe(405);
  });

  it("answers /health without a token, and other paths with 404", async () => {
    await start();

    const health = await raw("GET", "/health");
    expect(health.status).toBe(200);
    expect(JSON.parse(health.body)).toEqual({ status: "ok" });
    expect((await raw("GET", "/")).status).toBe(404);
    expect((await raw("POST", "/mcp/other", { Authorization: `Bearer ${TOKEN}` })).status).toBe(404);
  });

  it("leaves no listeners on the Grimmory client after many requests", async () => {
    await start();
    const listeners = () => (grimmory as unknown as { accountListeners: Set<unknown> }).accountListeners.size;
    const before = listeners();
    const { client } = await connect();

    for (let round = 0; round < 25; round += 1) await client.listTools();
    await call(client, "grimmory_get_sign_in_status");

    expect(listeners()).toBe(before);
  });

  it("tells clients that listen when the account's permissions change the tools", async () => {
    await start();
    const changes: string[][] = [];
    await connect({ onToolsChanged: (names) => changes.push(names) });

    fake.on("GET", "/api/v1/users/me", recordedAnswer("user-editor"));
    await grimmory.authenticate();

    await vi.waitFor(() => expect(changes).toHaveLength(1));
    expect(changes[0]).toContain("grimmory_update_book_metadata");
    expect(changes[0]).not.toContain("grimmory_bulk_edit_metadata");
  });

  it("stops at once when only listening clients are left, and then accepts no requests", async () => {
    await start();
    await connect({ onToolsChanged: () => undefined });

    const began = Date.now();
    await server!.close();

    expect(Date.now() - began).toBeLessThan(2000);
    await expect(raw("GET", "/health")).rejects.toThrow();
    server = undefined;
  });

  it("lets a running request finish when it stops", async () => {
    let release: () => void = () => undefined;
    fake.on("GET", "/api/v1/libraries", () => new Promise<Response>((resolve) => (release = () => resolve(json(recordedAnswer("libraries"))))));
    await start();
    const { client } = await connect();

    const running = call(client, "grimmory_list_libraries");
    await vi.waitFor(() => expect(fake.requests.some((request) => request.path === "/api/v1/libraries")).toBe(true));
    const stopped = server!.close();
    release();

    expect((await running).isError).toBe(false);
    await stopped;
    server = undefined;
  });
});
