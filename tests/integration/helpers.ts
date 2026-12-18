/**
 * Helpers for the integration tests: they read what the seed wrote and talk to the built server over stdio, as
 * any MCP client does. integration/run.mjs sets GRIMMORY_IT_SEED to the seed's file before the tests start.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

export type AccountName = "admin" | "reader" | "editor" | "librarian" | "outsider";

export interface Seed {
  /** Grimmory's address, on 127.0.0.1. */
  url: string;
  version: string;
  accounts: Record<AccountName, { username: string; password: string }>;
  libraries: Record<"Reading" | "Workbench", { id: number; path: string }>;
}

export interface LibraryManifest {
  books: { file: string; format: string }[];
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
  const { url, accounts } = readSeed();
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(ROOT, "dist", "index.js")],
    cwd: ROOT,
    env: {
      PATH: process.env.PATH ?? "",
      GRIMMORY_URL: url,
      GRIMMORY_USERNAME: accounts[account].username,
      GRIMMORY_PASSWORD: accounts[account].password,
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
