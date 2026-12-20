/**
 * Vitest's global setup for the integration tests: a proxy between the servers that the tests start and Grimmory.
 * It forwards every request, and writes the server's requests with Grimmory's answers to exchanges.jsonl beside the
 * seed's file, one per line in the order the requests came. recorded.test.ts compares them with the recordings.
 */

import { appendFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import type { TestProject } from "vitest/node";
import { readSeed } from "./helpers.js";

declare module "vitest" {
  export interface ProvidedContext {
    /** The proxy's address, for GRIMMORY_URL. */
    grimmoryUrl: string;
  }
}

/** A request the server sent and Grimmory's answer. */
export interface Exchange {
  /** The order in which the requests came. */
  seq: number;
  /** The user name the server was signed in as. */
  account: string | undefined;
  method: string;
  /** The path below /api/v1/, such as "books/12", or the whole path of a route outside it, such as "/api/magic-shelves". */
  path: string;
  query: Record<string, string | string[]>;
  body?: unknown;
  status: number;
  answer?: unknown;
}

const API = "/api/v1/";

function readBody(request: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks)));
    request.on("error", reject);
  });
}

function parse(text: string, contentType: string | null): unknown {
  if (!text) return undefined;
  if (contentType?.includes("json")) {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return text;
    }
  }
  return text;
}

function queryOf(url: URL): Record<string, string | string[]> {
  const query: Record<string, string | string[]> = {};
  for (const key of new Set(url.searchParams.keys())) {
    const values = url.searchParams.getAll(key);
    query[key] = values.length === 1 ? values[0]! : values;
  }
  return query;
}

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const seed = readSeed();
  const file = join(dirname(process.env.GRIMMORY_IT_SEED!), "exchanges.jsonl");
  writeFileSync(file, "");
  let next = 0;
  /** User names by the tokens Grimmory gave them. */
  const tokens = new Map<string, string>();

  const proxy = createServer((request, response) => {
    const seq = next++;
    void (async () => {
      const url = new URL(request.url ?? "/", seed.url);
      const body = await readBody(request);
      const headers: Record<string, string> = {};
      for (const name of ["accept", "authorization", "content-type"]) {
        const value = request.headers[name];
        if (typeof value === "string") headers[name] = value;
      }
      const answer = await fetch(new URL(url.pathname + url.search, seed.url), {
        method: request.method,
        headers,
        body: body.length > 0 ? body : undefined,
      });
      const bytes = Buffer.from(await answer.arrayBuffer());
      const contentType = answer.headers.get("content-type");
      response.writeHead(answer.status, contentType ? { "content-type": contentType } : {});
      response.end(bytes);

      if (!url.pathname.startsWith("/api/")) return;
      const path = url.pathname.startsWith(API) ? url.pathname.slice(API.length) : url.pathname;
      const sent = parse(body.toString("utf8"), request.headers["content-type"] ?? null);
      const answered = parse(bytes.toString("utf8"), contentType);
      const bearer = headers.authorization?.replace(/^Bearer /, "");
      let account = bearer ? tokens.get(bearer) : undefined;
      if (path === "auth/login") account = (sent as { username?: string }).username;
      if (path === "auth/refresh") account = tokens.get((sent as { refreshToken?: string }).refreshToken ?? "");
      if (account && answer.ok && (path === "auth/login" || path === "auth/refresh")) {
        const { accessToken, refreshToken } = answered as { accessToken: string; refreshToken: string };
        tokens.set(accessToken, account);
        tokens.set(refreshToken, account);
      }
      const exchange: Exchange = {
        seq,
        account,
        method: request.method ?? "GET",
        path,
        query: queryOf(url),
        ...(sent === undefined ? {} : { body: sent }),
        status: answer.status,
        ...(answered === undefined ? {} : { answer: answered }),
      };
      appendFileSync(file, `${JSON.stringify(exchange)}\n`);
    })().catch((error: unknown) => {
      const message = `The recording proxy failed: ${error instanceof Error ? error.message : String(error)}`;
      if (response.headersSent) {
        console.error(message);
        return;
      }
      response.writeHead(502, { "content-type": "text/plain" });
      response.end(message);
    });
  });
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  project.provide("grimmoryUrl", `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`);

  return () => new Promise<void>((resolve) => proxy.close(() => resolve()));
}
