/**
 * Helpers for the integration tests: they read what the seed wrote and talk to the built server as any MCP client
 * does, over stdio, or over HTTP with GRIMMORY_IT_TRANSPORT=http, or to a server in this process for what the built
 * one does not do. integration/run.mjs sets GRIMMORY_IT_SEED to the seed's file before the tests start.
 */

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client, InMemoryTransport, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { expect, inject } from "vitest";
import { TESTED_GRIMMORY_VERSIONS } from "../../src/constants.js";
import { createGrimmoryServer, GrimmoryClient } from "../../src/lib.js";
import { confirmToken } from "../helpers/confirm-token.js";
import { checkAnswer } from "../helpers/answer-check.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

export type AccountName = "admin" | "reader" | "editor" | "librarian" | "outsider";

export interface Seed {
  /** Grimmory's address, on 127.0.0.1. */
  url: string;
  version: string;
  accounts: Record<AccountName, { username: string; password: string }>;
  /** What the seed let each account other than the admin do: Grimmory's permissions, such as permissionEditMetadata. */
  roles: Record<Exclude<AccountName, "admin">, { permissions: string[]; libraries: ("Reading" | "Workbench")[] }>;
  libraries: Record<"Reading" | "Workbench", { id: number; path: string }>;
  /** Book IDs by file in the test set, such as "Reading/Pride and Prejudice.epub". */
  books: Record<string, number>;
  /** Author IDs by name. */
  authors: Record<string, number>;
  /** Shelf IDs by name, for the shelves the seed made. */
  shelves: Record<string, number>;
  /** Magic shelf IDs by name, for the magic shelves the seed made. */
  magicShelves: Record<string, number>;
  /** Dex, Grimmory's single sign-on provider, and its account, with the username Grimmory gives it. */
  sso: { issuer: string; email: string; username: string; password: string };
}

/** What Grimmory stores for a book once it has imported it, as library.json records it. */
export interface StoredMetadata {
  title: string;
  authors: string[];
  seriesName?: string;
  seriesNumber?: number;
  language?: string;
  isbn13?: string;
  publishedDate?: string;
  publisher?: string;
  categories?: string[];
  pageCount?: number;
}

const STORED_FIELDS = [
  "title",
  "authors",
  "seriesName",
  "seriesNumber",
  "language",
  "isbn13",
  "publishedDate",
  "publisher",
  "categories",
  "pageCount",
] as const satisfies readonly (keyof StoredMetadata)[];

/** The fields of Grimmory's metadata that library.json records: empty ones left out, categories sorted. */
export function storedMetadata(metadata: Record<string, unknown>): StoredMetadata {
  const stored: Record<string, unknown> = {};
  for (const field of STORED_FIELDS) {
    const value = metadata[field];
    if (value === undefined || value === null || (Array.isArray(value) && value.length === 0)) continue;
    stored[field] = field === "categories" ? [...(value as string[])].sort() : value;
  }
  return stored as unknown as StoredMetadata;
}

export interface ManifestBook {
  file: string;
  format: string;
  source: { made?: { kind: string; chapters?: string[]; comic?: string } };
  metadata: StoredMetadata;
}

export interface LibraryManifest {
  comics: Record<string, { pages: number; comicInfo: Record<string, string | number> }>;
  books: ManifestBook[];
}

let seed: Seed | undefined;

/** What the seed wrote: the address, the accounts and the IDs it created. */
export function readSeed(): Seed {
  if (seed) return seed;
  const path = process.env.GRIMMORY_IT_SEED;
  if (!path) throw new Error("GRIMMORY_IT_SEED is not set: run the integration tests with `npm run test:integration`.");
  seed = JSON.parse(readFileSync(path, "utf8")) as Seed;
  return seed;
}

/** Whether the Grimmory under test is this release, such as "3.7.0", or newer. A nightly image counts as newer. */
export function grimmoryAtLeast(release: string): boolean {
  const version = /^v(\d+)\.(\d+)\.(\d+)$/.exec(readSeed().version);
  if (!version) return true;
  const wanted = release.split(".").map(Number);
  for (let part = 0; part < 3; part += 1) {
    const difference = Number(version[part + 1]) - wanted[part]!;
    if (difference !== 0) return difference > 0;
  }
  return true;
}

/** Whether the Grimmory under test is one of the tested versions older than the one integration/compose.yaml pins. */
export function olderTestedGrimmory(): boolean {
  return TESTED_GRIMMORY_VERSIONS.slice(0, -1).some((version) => readSeed().version === `v${version}`);
}

/** Whether the Grimmory under test is newer than the tested versions, such as a nightly image. */
export function newerGrimmory(): boolean {
  return !TESTED_GRIMMORY_VERSIONS.some((version) => readSeed().version === `v${version}`);
}

/** The ID Grimmory gave the book in this file of the test set, such as "Reading/The Raven.epub". */
export function bookId(file: string): number {
  const id = readSeed().books[file];
  if (id === undefined) throw new Error(`The seed found no book ${file}.`);
  return id;
}

async function request(method: string, path: string, token: string | undefined, body?: unknown): Promise<unknown> {
  const response = await fetch(`${readSeed().url}/api/v1/${path}`, {
    method,
    headers: {
      Accept: "application/json",
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} /api/v1/${path}: HTTP ${response.status} ${text.slice(0, 500)}`);
  return text ? (JSON.parse(text) as unknown) : undefined;
}

let adminToken: Promise<string> | undefined;

function signInAsAdmin(): Promise<string> {
  adminToken ??= request("POST", "auth/login", undefined, readSeed().accounts.admin).then(
    (answer) => (answer as { accessToken: string }).accessToken,
  );
  return adminToken;
}

/** Calls Grimmory's API as the admin, for what a test sets up that no tool does, such as a setting. */
export async function asAdmin<T>(method: string, path: string, body?: unknown): Promise<T> {
  return (await request(method, path, await signInAsAdmin(), body)) as T;
}

/** Downloads a file from Grimmory's API as the admin, such as a book's cover image. */
export async function downloadAsAdmin(path: string): Promise<Buffer> {
  const response = await fetch(`${readSeed().url}/api/v1/${path}`, {
    headers: { Authorization: `Bearer ${await signInAsAdmin()}` },
  });
  if (!response.ok) throw new Error(`GET /api/v1/${path}: HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

/**
 * Changes one of Grimmory's settings as the admin, and returns a function that puts it back. `name` is the
 * setting as Grimmory saves it, `field` the same setting as Grimmory lists it, such as "METADATA_PROVIDER_SETTINGS"
 * and "metadataProviderSettings".
 */
export async function changeSetting<T>(
  name: string,
  field: string,
  change: (value: T) => T,
): Promise<() => Promise<void>> {
  const before = (await asAdmin<Record<string, T>>("GET", "settings"))[field];
  if (before === undefined) throw new Error(`Grimmory lists no setting ${field}.`);
  await asAdmin("PUT", "settings", [{ name, value: change(before) }]);
  return async () => {
    await asAdmin("PUT", "settings", [{ name, value: before }]);
  };
}

/** The test set's manifest, integration/library/library.json. */
export function readManifest(): LibraryManifest {
  return JSON.parse(readFileSync(join(ROOT, "integration", "library", "library.json"), "utf8")) as LibraryManifest;
}

export interface ToolResult {
  isError: boolean;
  text: string;
  json<T>(): T;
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
  /** Asks for progress, and receives it. */
  onprogress?: (update: ProgressUpdate) => void;
}

export interface Connection {
  call(name: string, args?: Record<string, unknown>, options?: CallOptions): Promise<ToolResult>;
  listTools(): Promise<string[]>;
  close(): Promise<void>;
}

/** How the tests reach the built server: over stdio, as by default, or over HTTP. */
const TRANSPORT = process.env.GRIMMORY_IT_TRANSPORT === "http" ? "http" : "stdio";

/** Starts dist/index.js signed in as one of the seed's accounts and connects to it, over stdio or HTTP. */
export async function connectAs(account: AccountName, env: Record<string, string> = {}): Promise<Connection> {
  const { accounts } = readSeed();
  const serverEnv = {
    PATH: process.env.PATH ?? "",
    GRIMMORY_URL: inject("grimmoryUrl"),
    GRIMMORY_USERNAME: accounts[account].username,
    GRIMMORY_PASSWORD: accounts[account].password,
    // A file no test writes, so that no server signs in with a session that someone stored on this computer.
    GRIMMORY_MCP_SESSION_FILE: join(ROOT, "integration", ".run", "no-session.json"),
    ...env,
  };
  if (TRANSPORT === "http") return connectOverHttp(serverEnv);
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(ROOT, "dist", "index.js")],
    cwd: ROOT,
    env: serverEnv,
    stderr: "pipe",
  });
  const client = new Client({ name: "grimmory-mcp-integration", version: "0.0.0" });
  await client.connect(transport);
  return connection(client);
}

/**
 * Starts `dist/index.js http` on a free port with a token of its own, and connects to it as a client of 2026-07-28;
 * the tests over stdio use the 2025 opening. Closing the connection stops the server.
 */
async function connectOverHttp(env: Record<string, string>): Promise<Connection> {
  const token = randomBytes(32).toString("base64url");
  const child = spawn(process.execPath, [join(ROOT, "dist", "index.js"), "http"], {
    cwd: ROOT,
    env: { ...env, GRIMMORY_MCP_HTTP_TOKEN: token, GRIMMORY_MCP_HTTP_PORT: "0" },
    stdio: ["ignore", "ignore", "pipe"],
  });
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  const url = await new Promise<string>((resolve, reject) => {
    let log = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (text: string) => {
      log += text;
      const serving = /Serving MCP at (\S+)/.exec(log);
      if (serving) resolve(serving[1]!);
    });
    child.once("exit", (code) => reject(new Error(`The HTTP server exited with ${code} before it served: ${log}`)));
  });
  const client = new Client({ name: "grimmory-mcp-integration", version: "0.0.0" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
  const transport = new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } });
  try {
    await client.connect(transport);
  } catch (error) {
    child.kill();
    throw error;
  }
  const connected = connection(client);
  return {
    ...connected,
    async close() {
      await connected.close();
      child.kill();
      await exited;
    },
  };
}

/**
 * Starts a server in this process, signed in as one of the seed's accounts, with every tool on, also those whose
 * permission the account lacks: for checking that Grimmory refuses what the server leaves out.
 */
export async function connectWithEveryTool(account: AccountName): Promise<Connection> {
  const { username, password } = readSeed().accounts[account];
  const grimmory = new GrimmoryClient({
    baseUrl: inject("grimmoryUrl"),
    username,
    password,
    timeoutMs: 30_000,
    longTimeoutMs: 120_000,
  });
  const signIn = await grimmory.authenticate();
  if (!signIn.success) throw new Error(`Signing in as ${account} failed: ${signIn.error}`);
  const { server, tools } = createGrimmoryServer(grimmory);
  tools.applyAccount(undefined);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "grimmory-mcp-integration", version: "0.0.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return connection(client);
}

function connection(client: Client): Connection {
  return {
    async call(name, args = {}, options = {}) {
      const result = await client.callTool({ name, arguments: args }, options.onprogress ? { onprogress: options.onprogress } : undefined);
      checkAnswer(name, args, result);
      const text = (result.content as { type: string; text?: string }[])
        .filter((block) => block.type === "text")
        .map((block) => block.text ?? "")
        .join("\n");
      return {
        isError: result.isError === true,
        text,
        json<T>() {
          return JSON.parse((result.content as { text: string }[])[0]!.text) as T;
        },
        structured<T>() {
          return result.structuredContent as T;
        },
      };
    },
    async listTools() {
      return (await client.listTools()).tools.map((tool) => tool.name);
    },
    async close() {
      await client.close();
    },
  };
}

export interface Accounts {
  /** Calls a tool as one of the seed's accounts, starting the server for that account on first use. */
  call(account: AccountName, name: string, args?: Record<string, unknown>, options?: CallOptions): Promise<ToolResult>;
  /** Calls a tool that answers with a preview first, then again with the preview's token: the second answer. */
  confirmed(account: AccountName, name: string, args?: Record<string, unknown>): Promise<ToolResult>;
  /** The tools the server offers the account. */
  listTools(account: AccountName): Promise<string[]>;
  /** Calls a tool as the account through a server that offers every tool, also those whose permission it lacks. */
  callAnyway(account: AccountName, name: string, args?: Record<string, unknown>): Promise<ToolResult>;
  /**
   * Checks that the server does not offer the tool to the account, and that Grimmory refuses the call when a server
   * makes it anyway, with an answer that matches `refusal`: the account lacks the permission that the tool needs.
   */
  expectWithheld(account: AccountName, name: string, args?: Record<string, unknown>, refusal?: RegExp): Promise<void>;
  close(): Promise<void>;
}

/** One server per account, shared by the tests of a file; close it in afterAll. */
export function accounts(): Accounts {
  const open = new Map<AccountName, Promise<Connection>>();
  const unrestricted = new Map<AccountName, Promise<Connection>>();
  const connected = (account: AccountName) => {
    let connection = open.get(account);
    if (!connection) {
      connection = connectAs(account);
      open.set(account, connection);
    }
    return connection;
  };
  return {
    async call(account, name, args, options) {
      return (await connected(account)).call(name, args, options);
    },
    async confirmed(account, name, args = {}) {
      const preview = await this.call(account, name, args);
      const token = confirmToken(preview);
      if (!token) throw new Error(`${name} as ${account} answered without a preview: ${preview.text}`);
      return this.call(account, name, { ...args, confirm: token });
    },
    async listTools(account) {
      return (await connected(account)).listTools();
    },
    async callAnyway(account, name, args) {
      let connection = unrestricted.get(account);
      if (!connection) {
        connection = connectWithEveryTool(account);
        unrestricted.set(account, connection);
      }
      return (await connection).call(name, args);
    },
    async expectWithheld(account, name, args, refusal = /with 403/) {
      expect(await this.listTools(account), `the tools offered to ${account}`).not.toContain(name);
      let result = await this.callAnyway(account, name, args);
      const token = confirmToken(result);
      if (token) result = await this.callAnyway(account, name, { ...args, confirm: token });
      expect(result.isError, `${name} as ${account}`).toBe(true);
      expect(result.text, `${name} as ${account}`).toMatch(refusal);
    },
    async close() {
      for (const connection of [...open.values(), ...unrestricted.values()]) await (await connection).close();
      open.clear();
      unrestricted.clear();
    },
  };
}

/**
 * What the browser does on Dex's pages: follows its redirects and fills in its sign-in form, until Dex sends it to
 * the redirect address. Returns that address, with the code.
 */
export async function signInAtDex(address: URL): Promise<string> {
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
