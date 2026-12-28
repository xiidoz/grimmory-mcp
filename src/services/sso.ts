/**
 * Single sign-on through Grimmory's identity provider. Grimmory's web app sends the browser to the provider and hands
 * the code it gets back to Grimmory, which exchanges it for its own tokens. The login command does the same from the
 * user's computer: the provider sends the browser back to a listener on the loopback address, and the code goes to
 * Grimmory with that address as its origin. The sign-in page of `grimmory-mcp http` does it with the server's own
 * address (src/oauth/server.ts).
 */

import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { API_BASE_PATH } from '../constants.js';
import { describeErrorBody } from './grimmory-client.js';

/** The port of the address the provider sends the browser back to, unless --port says otherwise. */
export const DEFAULT_SSO_PORT = 53640;
/** Grimmory accepts a redirect address only with this path. */
const CALLBACK_PATH = '/oauth2-callback';
/** The web app's scopes, for a provider that Grimmory's settings give none for. */
const DEFAULT_SCOPES = 'openid profile email groups offline_access';
/** Grimmory forgets a state 5 minutes after it issued it. */
const STATE_LIFETIME_MS = 5 * 60_000;
const REQUEST_TIMEOUT_MS = 30_000;

export interface SsoOptions {
  baseUrl: string;
  /** Headers for the proxy in front of Grimmory; the provider gets none. */
  headers: Record<string, string>;
  port: number;
  /** Where the listener listens: the loopback address, or every address inside a container. */
  listenAddress: string;
  openBrowser: boolean;
  /** Tells the user what to do, on stderr. */
  tell(text: string): void;
  /**
   * Asks for the address the browser ended on, for a browser that cannot reach the listener. Resolves with what
   * the user pasted, or undefined once the input has ended.
   */
  askForAddress(question: string): Promise<string | undefined>;
}

export interface SsoTokens {
  accessToken: string;
  refreshToken: string;
}

/** A sign-in that failed, in words for the user. */
export class SsoError extends Error {}

/** Where Grimmory is, and the headers for the proxy in front of it. */
export interface GrimmoryAddress {
  baseUrl: string;
  headers: Record<string, string>;
}

/** Grimmory's identity provider, as Grimmory's settings and the provider's own describe it. */
export interface SsoProvider {
  /** Its name for the user: Grimmory's setting, or "the identity provider". */
  name: string;
  clientId: string;
  scopes: string;
  /** Where the browser signs in. */
  authorizationEndpoint: URL;
}

/** One sign-in at the provider: what the provider gets, and what goes to Grimmory with its code. */
export interface SsoAttempt {
  redirectUri: string;
  state: string;
  /** The PKCE verifier; the provider gets its S256 challenge. */
  verifier: string;
  nonce: string;
}

interface ProviderDetails {
  providerName?: string;
  clientId?: string;
  issuerUri?: string;
  scopes?: string;
}

interface Answer {
  code: string;
  /** The browser's request, if the answer came to the listener: it gets a page once the sign-in is done. */
  response?: ServerResponse;
}

async function readJson<T>(url: string, init: RequestInit, what: string): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  } catch (error) {
    throw new SsoError(`Could not reach ${what} at ${url}: ${(error as Error).message}.`);
  }
  const text = await response.text().catch(() => '');
  if (!response.ok) throw new SsoError(`${what} answered ${response.status}: ${describeErrorBody(text) || response.statusText}.`);
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new SsoError(`${what} at ${url} did not answer with JSON.`);
  }
}

function base64Url(bytes: Buffer): string {
  return bytes.toString('base64url');
}

/** Opens the address in the browser; where there is none, as in a container, the user opens it. */
function openInBrowser(url: string): void {
  const [command, args] =
    process.platform === 'win32'
      ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
      : process.platform === 'darwin'
        ? ['open', [url]]
        : ['xdg-open', [url]];
  try {
    const child = spawn(command, args, { stdio: 'ignore', detached: true });
    child.on('error', () => undefined);
    child.unref();
  } catch {
    // The address is printed anyway.
  }
}

function page(response: ServerResponse, status: number, text: string): void {
  const html = `<!DOCTYPE html><meta charset="utf-8"><title>Grimmory MCP server</title><p>${text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')}</p>`;
  response.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  response.end(html);
}

/** The code in an address the provider sent the browser to, if it belongs to this sign-in. */
function codeFrom(params: URLSearchParams, state: string): { code?: string; refused?: string } {
  if (params.get('state') !== state) return {};
  const error = params.get('error');
  if (error) {
    const description = params.get('error_description');
    return { refused: `The provider refused the sign-in: ${error}${description ? ` (${description})` : ''}.` };
  }
  const code = params.get('code');
  return code ? { code } : {};
}

function grimmoryApi(grimmory: GrimmoryAddress): { api: string; headers: Record<string, string> } {
  return { api: `${grimmory.baseUrl}${API_BASE_PATH}`, headers: { ...grimmory.headers, Accept: 'application/json' } };
}

/** Grimmory's identity provider; undefined while Grimmory has single sign-on off. Throws an SsoError. */
export async function readSsoProvider(grimmory: GrimmoryAddress): Promise<SsoProvider | undefined> {
  const { api, headers } = grimmoryApi(grimmory);
  const settings = await readJson<{ oidcEnabled?: boolean; oidcProviderDetails?: ProviderDetails }>(
    `${api}/public-settings`,
    { headers },
    'Grimmory',
  );
  const details = settings.oidcProviderDetails;
  if (!settings.oidcEnabled || !details?.clientId || !details.issuerUri) return undefined;
  const name = details.providerName?.trim() || 'the identity provider';
  const discovery = await readJson<{ authorization_endpoint?: unknown }>(
    `${details.issuerUri.replace(/\/+$/, '')}/.well-known/openid-configuration`,
    { headers: { Accept: 'application/json' } },
    `${name}'s settings`,
  );
  const endpoint = typeof discovery.authorization_endpoint === 'string' ? URL.parse(discovery.authorization_endpoint) : null;
  // The address goes to the browser: nothing but a web page.
  if (!endpoint || (endpoint.protocol !== 'https:' && endpoint.protocol !== 'http:')) {
    throw new SsoError(`${name}'s settings give no usable sign-in address (authorization_endpoint).`);
  }
  return { name, clientId: details.clientId, scopes: details.scopes?.trim() || DEFAULT_SCOPES, authorizationEndpoint: endpoint };
}

/** A state for one sign-in from Grimmory, which accepts it once, within 5 minutes. Throws an SsoError. */
export async function newSsoState(grimmory: GrimmoryAddress): Promise<string> {
  const { api, headers } = grimmoryApi(grimmory);
  const state = (await readJson<{ state?: string }>(`${api}/auth/oidc/state`, { headers }, 'Grimmory')).state ?? '';
  if (!state) throw new SsoError('Grimmory sent no state for the sign-in.');
  return state;
}

/** A new PKCE verifier and nonce for a sign-in. */
export function newSsoSecrets(): { verifier: string; nonce: string } {
  return { verifier: base64Url(randomBytes(32)), nonce: base64Url(randomBytes(32)) };
}

/** The provider's address for a sign-in, where the browser goes. */
export function ssoAddress(provider: SsoProvider, attempt: SsoAttempt): URL {
  const address = new URL(provider.authorizationEndpoint);
  for (const [name, value] of Object.entries({
    response_type: 'code',
    client_id: provider.clientId,
    redirect_uri: attempt.redirectUri,
    scope: provider.scopes,
    code_challenge: base64Url(createHash('sha256').update(attempt.verifier).digest()),
    code_challenge_method: 'S256',
    state: attempt.state,
    nonce: attempt.nonce,
  })) {
    address.searchParams.set(name, value);
  }
  return address;
}

/** Signs in through Grimmory's identity provider, and returns Grimmory's tokens. */
export async function signInWithSso(options: SsoOptions): Promise<SsoTokens> {
  const grimmory = { baseUrl: options.baseUrl, headers: options.headers };
  const details = await readSsoProvider(grimmory);
  if (!details) throw new SsoError(`Single sign-on (OIDC) is not on in the Grimmory at ${options.baseUrl}.`);
  const provider = details.name;

  let answered: (answer: Answer) => void = () => undefined;
  let failed: (error: Error) => void = () => undefined;
  const answer = new Promise<Answer>((resolve, reject) => {
    answered = resolve;
    failed = reject;
  });
  let state = '';
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (request.method !== 'GET' || url.pathname !== CALLBACK_PATH) {
      page(response, 404, 'Not found.');
      return;
    }
    const { code, refused } = codeFrom(url.searchParams, state);
    if (refused) {
      page(response, 400, `${refused} You can close this window.`);
      failed(new SsoError(refused));
    } else if (code) {
      answered({ code, response });
    } else {
      page(response, 400, 'This address does not belong to the sign-in that is waiting.');
    }
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(options.port, options.listenAddress, () => resolve());
    });
  } catch (error) {
    const { code, message } = error as NodeJS.ErrnoException;
    const another = `--port with another port that ${provider} allows for Grimmory's client.`;
    if (code === 'EADDRINUSE') throw new SsoError(`Port ${options.port} is in use. Free it, or pass ${another}`);
    // Windows sets ranges of ports aside, for Hyper-V for example; on Linux, the ports below 1024 are for root.
    if (code === 'EACCES') throw new SsoError(`The system has reserved port ${options.port}. Pass ${another}`);
    throw new SsoError(`Could not listen on ${options.listenAddress}:${options.port}: ${message}.`);
  }
  const port = (server.address() as AddressInfo).port;
  const origin = `http://127.0.0.1:${port}`;
  const redirectUri = `${origin}${CALLBACK_PATH}`;

  try {
    state = await newSsoState(grimmory);
    const attempt = { redirectUri, state, ...newSsoSecrets() };
    const endpoint = ssoAddress(details, attempt);

    options.tell(
      `Sign in to ${provider} in the browser${options.openBrowser ? ', which opens now' : ''}. If it does not open, ` +
        `open this address:\n\n${endpoint.href}\n\n` +
        `${provider} sends the browser back to ${redirectUri}. If its admin has not allowed that address for ` +
        `Grimmory's client, ${provider} says so instead.\n`,
    );
    if (options.openBrowser) openInBrowser(endpoint.href);

    // A browser on another computer cannot reach the listener: the user pastes the address it ended on.
    void (async () => {
      for (;;) {
        const pasted = await options.askForAddress(`If the browser cannot reach this computer, paste the address it ended on: `);
        if (pasted === undefined) return;
        const url = URL.parse(pasted.trim());
        const { code, refused } = url ? codeFrom(url.searchParams, state) : {};
        if (refused) return failed(new SsoError(refused));
        if (code) return answered({ code });
        options.tell(`That is not the address of this sign-in: it starts with ${redirectUri}.`);
      }
    })().catch(() => undefined);

    let timer: NodeJS.Timeout | undefined;
    const { code, response } = await Promise.race([
      answer,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new SsoError('No answer came within 5 minutes, after which Grimmory forgets the sign-in. Run the command again.')),
          STATE_LIFETIME_MS,
        );
      }),
    ]).finally(() => clearTimeout(timer));

    try {
      const tokens = await finishSso(grimmory, origin, attempt, code);
      if (response) page(response, 200, 'Signed in to Grimmory. You can close this window.');
      return tokens;
    } catch (error) {
      if (response) page(response, 502, `${(error as Error).message} You can close this window.`);
      throw error;
    }
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

/**
 * Hands the provider's code to Grimmory, which exchanges it with the provider for its own tokens. `origin` is the
 * origin of the redirect address: Grimmory takes the code only from there. Throws an SsoError.
 */
export async function finishSso(grimmory: GrimmoryAddress, origin: string, attempt: SsoAttempt, code: string): Promise<SsoTokens> {
  const { api, headers } = grimmoryApi(grimmory);
  const body = { code, codeVerifier: attempt.verifier, redirectUri: attempt.redirectUri, nonce: attempt.nonce, state: attempt.state };
  let response: Response;
  try {
    response = await fetch(`${api}/auth/oidc/callback`, {
      method: 'POST',
      // Grimmory accepts the redirect address only from the origin it belongs to.
      headers: { ...headers, 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    throw new SsoError(`Could not reach Grimmory to finish the sign-in: ${(error as Error).message}.`);
  }
  const text = await response.text().catch(() => '');
  if (response.status === 403 && text.includes('Invalid CORS request')) {
    throw new SsoError(
      `Grimmory refused the sign-in from ${origin}: its ALLOWED_ORIGINS setting has to list ${origin}, or be *.`,
    );
  }
  let tokens: { accessToken?: string; refreshToken?: string } | undefined;
  try {
    tokens = JSON.parse(text) as typeof tokens;
  } catch {
    tokens = undefined;
  }
  if (!response.ok || !tokens?.accessToken || !tokens.refreshToken) {
    const reason = response.ok ? 'Grimmory sent no tokens' : describeErrorBody(text) || response.statusText;
    throw new SsoError(`Grimmory refused the sign-in (${response.status}): ${reason}.`);
  }
  return { accessToken: tokens.accessToken, refreshToken: tokens.refreshToken };
}
