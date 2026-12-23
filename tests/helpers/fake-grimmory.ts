/**
 * A stand-in for Grimmory's HTTP API, installed by stubbing `fetch`.
 *
 * Tests register routes, call tools through a real MCP client, and then
 * assert the requests the server sent: method, path, query and body.
 */

import { vi } from "vitest";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import type { McpServer } from "@modelcontextprotocol/server";
import { GrimmoryClient } from "../../src/services/grimmory-client.js";
import type { PageInfo, summariseBook } from "../../src/services/response-formatter.js";
import { createGrimmoryServer, type GrimmoryServerOptions } from "../../src/server.js";
import { recordedAnswer } from "./recorded.js";
import { confirmToken } from "./confirm-token.js";
import { checkAnswer } from "./answer-check.js";

export const BASE_URL = "https://grimmory.example";

/** A request as Grimmory would see it. */
export interface RecordedRequest {
  method: string;
  /** Path below the host, such as /api/v1/books/page. */
  path: string;
  query: URLSearchParams;
  /** Parsed JSON body, or undefined. */
  body: unknown;
  headers: Headers;
  signal: AbortSignal | undefined;
}

type Handler = (request: RecordedRequest) => Response | Promise<Response>;

interface Route {
  method: string;
  path: string | RegExp;
  handler: Handler;
}

/** A JWT for `subject` (Grimmory puts the username there) whose payload expires in an hour. */
export function fakeJwt(expiresInSeconds = 3600, subject = "reader"): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const exp = Math.floor(Date.now() / 1000) + expiresInSeconds;
  return `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ sub: subject, exp })}.signature`;
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/** An empty answer, as Grimmory gives for `ResponseEntity.ok().build()`. */
export function empty(status = 200): Response {
  return new Response(null, { status });
}

/** Grimmory's error body, as it answered a refused request. */
export function apiError(status: number, message: string): Response {
  return json({ ...recordedAnswer<object>("book-refused"), status, message }, status);
}

/** What Grimmory answers for a GET to a route it does not have: its web app. */
export function webAppPage(): Response {
  return new Response("<!doctype html><html><body>app</body></html>", {
    status: 200,
    headers: { "content-type": "text/html" },
  });
}

/** A server-sent event stream with one `data:` line per event. */
export function eventStream(events: unknown[], options: { trailingNewline?: boolean; raw?: string } = {}): Response {
  let text = options.raw ?? events.map((event) => `data:${JSON.stringify(event)}\n\n`).join("");
  if (options.trailingNewline === false) text = text.replace(/\n+$/, "");
  return new Response(text, { status: 200, headers: { "content-type": "text/event-stream" } });
}

export class FakeGrimmory {
  readonly requests: RecordedRequest[] = [];
  private readonly routes: Route[] = [];
  loginCount = 0;

  constructor() {
    this.on("POST", "/api/v1/auth/login", () => {
      this.loginCount += 1;
      return json({ ...recordedAnswer<object>("login"), accessToken: fakeJwt(), refreshToken: fakeJwt(86400) });
    });
    // After each sign-in and renewal the server reads what the account may do: here an admin, who may do everything.
    this.on("GET", "/api/v1/users/me", () => json(recordedAnswer<object>("user-admin")));
  }

  /**
   * Register a route; later registrations win. Give a handler, a Response
   * (served as a copy each time) or a value to send as JSON.
   */
  on(method: string, path: string | RegExp, handler: Handler | Response | object | null): this {
    const fn: Handler =
      typeof handler === "function"
        ? (handler as Handler)
        : handler instanceof Response
          ? () => handler.clone()
          : () => json(handler);
    this.routes.unshift({ method, path, handler: fn });
    return this;
  }

  /** Requests other than those of signing in, which reads what the account may do as well. */
  get apiRequests(): RecordedRequest[] {
    return this.requests.filter(
      (request) => !request.path.startsWith("/api/v1/auth/") && request.path !== "/api/v1/users/me",
    );
  }

  /** The only API request; fails if there were more or fewer. */
  single(): RecordedRequest {
    const requests = this.apiRequests;
    if (requests.length !== 1) {
      throw new Error(`Expected one API request, got ${requests.length}: ${requests.map((r) => `${r.method} ${r.path}`).join(", ")}`);
    }
    return requests[0]!;
  }

  find(method: string, path: string): RecordedRequest | undefined {
    return this.apiRequests.find((request) => request.method === method && request.path === path);
  }

  readonly fetch = vi.fn(async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.origin !== BASE_URL) throw new TypeError(`Unexpected host ${url.origin}`);
    const rawBody = typeof init.body === "string" ? init.body : undefined;
    const request: RecordedRequest = {
      method: (init.method ?? "GET").toUpperCase(),
      path: url.pathname,
      query: url.searchParams,
      body: rawBody === undefined ? undefined : JSON.parse(rawBody),
      headers: new Headers(init.headers),
      signal: init.signal ?? undefined,
    };
    this.requests.push(request);
    if (request.signal?.aborted) throw request.signal.reason ?? new DOMException("Aborted", "AbortError");
    const route = this.routes.find(
      (candidate) =>
        candidate.method === request.method &&
        (typeof candidate.path === "string" ? candidate.path === request.path : candidate.path.test(request.path)),
    );
    if (!route) {
      if (request.method === "GET") return webAppPage();
      return apiError(404, "Resource not found.");
    }
    return route.handler(request);
  });
}

/** A list as the tools give it in JSON (see ResponseFormatter.list). */
export interface ListJson<T> {
  content: T[];
  page?: PageInfo;
  hasNext?: boolean;
  omitted?: number;
  omittedNote?: string;
  note?: string;
}

/** A book in a list, as summariseBook gives it. */
export type BookSummary = ReturnType<typeof summariseBook>;

export interface ToolResult {
  isError: boolean;
  text: string;
  /** The text parsed as JSON; T is the shape the test expects. */
  json<T = unknown>(): T;
  /** The structured content; T is the shape the test expects. */
  structured<T = Record<string, unknown>>(): T;
}

/** A progress notification as the client passes it on. */
export interface ProgressUpdate {
  progress: number;
  total?: number;
  message?: string;
}

export interface CallOptions {
  signal?: AbortSignal;
  /** Asks for progress, and receives it. */
  onprogress?: (update: ProgressUpdate) => void;
}

export interface Harness {
  fake: FakeGrimmory;
  client: GrimmoryClient;
  mcp: Client;
  server: McpServer;
  call(name: string, args?: Record<string, unknown>, options?: CallOptions): Promise<ToolResult>;
  /**
   * Calls a tool that answers with a preview first, then again with the preview's token, and gives the second answer.
   * The requests of the first call are forgotten, so that tests see those of the change.
   */
  confirmed(name: string, args?: Record<string, unknown>): Promise<ToolResult>;
  close(): Promise<void>;
}


/**
 * Start the real server with a fake Grimmory behind it.
 *
 * @param options.readOnly  leave only the read tools on (GRIMMORY_MCP_READ_ONLY).
 * @param options.disable  tools to turn off by full name (GRIMMORY_MCP_DISABLE_TOOLS).
 * @param options.client  a client of the test's own.
 * @param options.skills  the skills to serve; none by default.
 */
export async function createHarness(
  options: {
    readOnly?: boolean;
    disable?: string[];
    timeoutMs?: number;
    longTimeoutMs?: number;
    /** A client of the test's own, in place of one signed in as "reader". */
    client?: GrimmoryClient;
    skills?: GrimmoryServerOptions["skills"];
  } = {},
): Promise<Harness> {
  const fake = new FakeGrimmory();
  vi.stubGlobal("fetch", fake.fetch);

  const client =
    options.client ??
    new GrimmoryClient({
      baseUrl: BASE_URL,
      username: "reader",
      password: "secret",
      timeoutMs: options.timeoutMs ?? 2000,
      longTimeoutMs: options.longTimeoutMs ?? 2000,
    });
  const { server } = createGrimmoryServer(client, {
    readOnly: options.readOnly,
    disabled: options.disable && new Set(options.disable),
    skills: options.skills,
  });

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const mcp = new Client({ name: "test-client", version: "0.0.1" });
  await Promise.all([server.connect(serverTransport), mcp.connect(clientTransport)]);

  const harness: Harness = {
    fake,
    client,
    mcp,
    server,
    async call(name, args = {}, callOptions = {}) {
      const result = await mcp.callTool(
        { name, arguments: args },
        callOptions.signal || callOptions.onprogress ? { signal: callOptions.signal, onprogress: callOptions.onprogress } : undefined,
      );
      checkAnswer(name, args, result);
      const content = (result.content ?? []) as Array<{ type: string; text?: string }>;
      const text = content.filter((block) => block.type === "text").map((block) => block.text ?? "").join("\n");
      return {
        isError: result.isError === true,
        text,
        json: <T>() => JSON.parse(text) as T,
        structured: <T>() => result.structuredContent as T,
      };
    },
    async confirmed(name, args = {}) {
      const preview = await harness.call(name, args);
      const token = confirmToken(preview);
      if (!token) throw new Error(`${name} answered without a preview: ${preview.text}`);
      fake.requests.splice(0);
      return harness.call(name, { ...args, confirm: token });
    },
    async close() {
      await mcp.close();
      await server.close();
      vi.unstubAllGlobals();
    },
  };
  return harness;
}
