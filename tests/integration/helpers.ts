/**
 * Helpers for the integration tests: they read what the seed wrote and talk to the built server over stdio, as
 * any MCP client does. integration/run.mjs sets GRIMMORY_IT_SEED to the seed's file before the tests start.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { inject } from "vitest";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

export type AccountName = "admin" | "reader" | "editor" | "librarian" | "outsider";

export interface Seed {
  /** Grimmory's address, on 127.0.0.1. */
  url: string;
  version: string;
  accounts: Record<AccountName, { username: string; password: string }>;
  libraries: Record<"Reading" | "Workbench", { id: number; path: string }>;
  /** Book IDs by file in the test set, such as "Reading/Pride and Prejudice.epub". */
  books: Record<string, number>;
  /** Author IDs by name. */
  authors: Record<string, number>;
  /** Shelf IDs by name, for the shelves the seed made. */
  shelves: Record<string, number>;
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

/** Calls Grimmory's API as the admin, for what a test sets up that no tool does, such as a setting. */
export async function asAdmin<T>(method: string, path: string, body?: unknown): Promise<T> {
  adminToken ??= request("POST", "auth/login", undefined, readSeed().accounts.admin).then(
    (answer) => (answer as { accessToken: string }).accessToken,
  );
  return (await request(method, path, await adminToken, body)) as T;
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
}

export interface Connection {
  call(name: string, args?: Record<string, unknown>): Promise<ToolResult>;
  listTools(): Promise<string[]>;
  close(): Promise<void>;
}

/** Starts dist/index.js signed in as one of the seed's accounts and connects to it. */
export async function connectAs(account: AccountName, env: Record<string, string> = {}): Promise<Connection> {
  const { accounts } = readSeed();
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(ROOT, "dist", "index.js")],
    cwd: ROOT,
    env: {
      PATH: process.env.PATH ?? "",
      GRIMMORY_URL: inject("grimmoryUrl"),
      GRIMMORY_USERNAME: accounts[account].username,
      GRIMMORY_PASSWORD: accounts[account].password,
      // A file no test writes, so that no server signs in with a session that someone stored on this computer.
      GRIMMORY_MCP_SESSION_FILE: join(ROOT, "integration", ".run", "no-session.json"),
      ...env,
    },
    stderr: "pipe",
  });
  const client = new Client({ name: "grimmory-mcp-integration", version: "0.0.0" });
  await client.connect(transport);

  return {
    async call(name, args = {}) {
      const result = await client.callTool({ name, arguments: args });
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
  call(account: AccountName, name: string, args?: Record<string, unknown>): Promise<ToolResult>;
  close(): Promise<void>;
}

/** One server per account, shared by the tests of a file; close it in afterAll. */
export function accounts(): Accounts {
  const open = new Map<AccountName, Promise<Connection>>();
  return {
    async call(account, name, args) {
      let connection = open.get(account);
      if (!connection) {
        connection = connectAs(account);
        open.set(account, connection);
      }
      return (await connection).call(name, args);
    },
    async close() {
      for (const connection of open.values()) await (await connection).close();
      open.clear();
    },
  };
}
