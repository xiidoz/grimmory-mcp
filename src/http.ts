/**
 * Grimmory MCP Server - Streamable HTTP
 *
 * `grimmory-mcp http` serves MCP at /mcp, for clients that cannot start the server as a process of their own. Every
 * request needs the token in GRIMMORY_MCP_HTTP_TOKEN, and every client that holds it acts as the one Grimmory account
 * the server signs in with. The SDK's createMcpHandler serves clients of the 2026-07-28 revision, which has no
 * sessions, and clients of 2025 without sessions. Each request gets a server of its own, built as for stdio.
 *
 * The server speaks plain HTTP: beyond the computer it runs on, a reverse proxy with TLS belongs in front of it. It
 * does not check the Host header, which such a proxy may set to its own name. A page that tries DNS rebinding has no
 * token, and its Origin is refused.
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { createGrimmoryServer } from './server.js';
import { ConfigurationError, readValueOrFile, type GrimmoryClient } from './services/grimmory-client.js';
import { logError, logInfo } from './utils.js';

export const HTTP_TOKEN_ENV = 'GRIMMORY_MCP_HTTP_TOKEN';
export const HTTP_TOKEN_FILE_ENV = 'GRIMMORY_MCP_HTTP_TOKEN_FILE';
export const HTTP_HOST_ENV = 'GRIMMORY_MCP_HTTP_HOST';
export const HTTP_PORT_ENV = 'GRIMMORY_MCP_HTTP_PORT';
export const HTTP_ORIGINS_ENV = 'GRIMMORY_MCP_HTTP_ORIGINS';

export const DEFAULT_HTTP_HOST = '127.0.0.1';
/** Next to Grimmory's 6060. */
export const DEFAULT_HTTP_PORT = 6061;
/** The shortest token accepted. `grimmory-mcp token` makes tokens of 43 characters: 256 random bits. */
export const MIN_TOKEN_LENGTH = 32;
/** The characters of a bearer token (RFC 6750). */
const BEARER_TOKEN = /^[A-Za-z0-9\-._~+/]+=*$/;

const MCP_PATH = '/mcp';
const HEALTH_PATH = '/health';
/** How long a stopping server lets running requests finish before it cancels them. */
const SHUTDOWN_GRACE_MS = 5_000;

export interface HttpSettings {
  token: string;
  host: string;
  /** 0 picks a free port. */
  port: number;
  /** The origins of browser-based clients allowed to send requests, such as http://localhost:6274. */
  origins: string[];
}

/** A new random token for GRIMMORY_MCP_HTTP_TOKEN. */
export function newToken(): string {
  return randomBytes(32).toString('base64url');
}

/** Read the settings of `grimmory-mcp http`; throws a ConfigurationError that says what to fix. */
export function readHttpSettings(env: NodeJS.ProcessEnv = process.env): HttpSettings {
  const setting = readValueOrFile(env, HTTP_TOKEN_ENV, HTTP_TOKEN_FILE_ENV);
  const token = setting?.value.trim() ?? '';
  const source = setting?.from === 'file' ? `The file in ${HTTP_TOKEN_FILE_ENV}` : HTTP_TOKEN_ENV;
  const howToMake = '`grimmory-mcp token` makes one.';
  if (!token) {
    throw new ConfigurationError(
      `Set ${HTTP_TOKEN_ENV} or ${HTTP_TOKEN_FILE_ENV} to the token that clients send as "Authorization: Bearer <token>", ` +
        `of at least ${MIN_TOKEN_LENGTH} characters: ${howToMake}`,
    );
  }
  if (token.length < MIN_TOKEN_LENGTH) {
    throw new ConfigurationError(
      `${source} holds ${token.length} characters, but the token needs at least ${MIN_TOKEN_LENGTH} characters: ${howToMake}`,
    );
  }
  if (!BEARER_TOKEN.test(token)) {
    throw new ConfigurationError(
      `${source} holds characters that a bearer token cannot have: only letters, digits and - . _ ~ + /, and = at ` +
        `the end. ${howToMake}`,
    );
  }

  const rawPort = env[HTTP_PORT_ENV]?.trim();
  let port = DEFAULT_HTTP_PORT;
  if (rawPort) {
    port = /^\d{1,5}$/.test(rawPort) ? Number(rawPort) : NaN;
    if (!(port <= 65535)) throw new ConfigurationError(`${HTTP_PORT_ENV} must be a port number from 0 to 65535, not "${rawPort}".`);
  }

  const origins = (env[HTTP_ORIGINS_ENV] ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const origin = entry.replace(/\/$/, '');
      let parsed: URL | undefined;
      try {
        parsed = new URL(origin);
      } catch {
        parsed = undefined;
      }
      if (!parsed || !['http:', 'https:'].includes(parsed.protocol) || parsed.origin !== origin) {
        throw new ConfigurationError(`${HTTP_ORIGINS_ENV} names "${entry}", which is not an origin such as http://localhost:6274.`);
      }
      return origin;
    });

  return { token, host: env[HTTP_HOST_ENV]?.trim() || DEFAULT_HTTP_HOST, port, origins };
}

export interface HttpServerOptions {
  client: GrimmoryClient;
  readOnly: boolean;
  disabled: ReadonlySet<string>;
  settings: HttpSettings;
}

export interface HttpServer {
  /** Where MCP is served, such as http://127.0.0.1:6061/mcp. */
  readonly url: string;
  /**
   * Stop accepting requests, end the streams of clients that only listen, give running requests up to 5 seconds,
   * then cancel the rest.
   */
  close(): Promise<void>;
}

function digest(text: string): Buffer {
  return createHash('sha256').update(text).digest();
}

/** The bearer token in an Authorization header, if it holds one. */
function bearerToken(header: string | undefined): string | undefined {
  const match = /^Bearer +(\S+) *$/i.exec(header ?? '');
  return match?.[1];
}

function sendJson(response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  response.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  response.end(JSON.stringify(body));
}

/** A JSON-RPC error without an ID, as the SDK answers requests it refuses before reading them. */
function rpcError(message: string): unknown {
  return { jsonrpc: '2.0', error: { code: -32000, message }, id: null };
}

/** Start serving MCP over HTTP with the settings given, once the address is bound. */
export async function startHttpServer(options: HttpServerOptions): Promise<HttpServer> {
  const { client, settings } = options;
  const report = (error: Error) => logError(`MCP over HTTP: ${error.message}`);
  const mcp = createMcpHandler(() => createGrimmoryServer(client, { readOnly: options.readOnly, disabled: options.disabled }).server, {
    onerror: report,
  });
  const serve = toNodeHandler(mcp, { onerror: report });
  // Each request's server reads the account's permissions as it is built. Clients that listen hear when they change.
  const stopWatching = client.onAccountChange(() => mcp.notify.toolsChanged());
  const expected = digest(settings.token);

  /** The responses being sent, and whether each is a stream that a client only listens to. */
  const running = new Map<ServerResponse, boolean>();
  let stopping: Promise<void> | undefined;

  const refuse = (request: IncomingMessage, response: ServerResponse, status: number, reason: string, message: string, headers = {}) => {
    const address = (request.socket.remoteAddress ?? 'an unknown address').replace(/^::ffff:/, '');
    logInfo(`Refused ${request.method} ${MCP_PATH} from ${address}: ${reason}.`);
    sendJson(response, status, rpcError(message), headers);
  };

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const path = new URL(request.url ?? '/', 'http://localhost').pathname;
    if (path === HEALTH_PATH) {
      if (request.method === 'GET' || request.method === 'HEAD') sendJson(response, 200, { status: 'ok' });
      else sendJson(response, 405, { error: 'method_not_allowed' }, { Allow: 'GET, HEAD' });
      return;
    }
    if (path !== MCP_PATH) {
      sendJson(response, 404, { error: 'not_found', error_description: `MCP is served at ${MCP_PATH}.` });
      return;
    }

    const origin = request.headers.origin;
    if (origin !== undefined) {
      if (!settings.origins.includes(origin)) {
        refuse(request, response, 403, `its origin ${JSON.stringify(origin).slice(0, 200)} is not in ${HTTP_ORIGINS_ENV}`, 'Origin not allowed.');
        return;
      }
      response.setHeader('Access-Control-Allow-Origin', origin);
      response.setHeader('Vary', 'Origin');
      response.setHeader('Access-Control-Expose-Headers', 'Mcp-Protocol-Version, Mcp-Session-Id, WWW-Authenticate');
      if (request.method === 'OPTIONS') {
        response.writeHead(204, {
          'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
          'Access-Control-Allow-Headers': request.headers['access-control-request-headers'] ?? 'Authorization, Content-Type',
          'Access-Control-Max-Age': '600',
        });
        response.end();
        return;
      }
    }

    const token = bearerToken(request.headers.authorization);
    const unauthorized = 'Send the server\'s token as "Authorization: Bearer <token>".';
    if (token === undefined) {
      refuse(request, response, 401, 'no bearer token', unauthorized, { 'WWW-Authenticate': 'Bearer realm="grimmory-mcp"' });
      return;
    }
    if (!timingSafeEqual(digest(token), expected)) {
      refuse(request, response, 401, 'wrong bearer token', unauthorized, {
        'WWW-Authenticate': 'Bearer realm="grimmory-mcp", error="invalid_token"',
      });
      return;
    }

    running.set(response, request.headers['mcp-method'] === 'subscriptions/listen');
    response.once('close', () => {
      running.delete(response);
      // A stopping server closes a connection as soon as its last response is sent.
      if (stopping) httpServer.closeIdleConnections();
    });
    await serve(request, response);
  };

  const httpServer = createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      report(error instanceof Error ? error : new Error(String(error)));
      if (!response.headersSent) sendJson(response, 500, rpcError('Internal error.'));
      else response.destroy();
    });
  });
  await new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(settings.port, settings.host, () => {
      httpServer.off('error', reject);
      resolve();
    });
  });
  const { port } = httpServer.address() as AddressInfo;
  const host = settings.host.includes(':') ? `[${settings.host}]` : settings.host;

  const stop = async (): Promise<void> => {
    stopWatching();
    const closed = new Promise<void>((resolve) => httpServer.close(() => resolve()));
    httpServer.closeIdleConnections();
    for (const [response, listening] of running) if (listening) response.destroy();
    let timer: NodeJS.Timeout | undefined;
    const grace = new Promise<void>((resolve) => (timer = setTimeout(resolve, SHUTDOWN_GRACE_MS)));
    await Promise.race([closed, grace]);
    clearTimeout(timer);
    await mcp.close();
    httpServer.closeAllConnections();
    await closed;
  };

  return {
    url: `http://${host}:${port}${MCP_PATH}`,
    close() {
      stopping ??= stop();
      return stopping;
    },
  };
}
