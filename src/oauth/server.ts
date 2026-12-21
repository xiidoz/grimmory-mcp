/**
 * OAuth for `grimmory-mcp http`: the server is its own authorization server, so that clients that cannot send a
 * header of their own, such as claude.ai, sign in with OAuth 2.1. GRIMMORY_MCP_PUBLIC_URL turns it on.
 *
 * Every endpoint but the two metadata documents lies under /mcp, so that the server can share an address with
 * Grimmory, whose web app answers every other path:
 *
 * - /.well-known/oauth-protected-resource/mcp names the resource, <address>/mcp, and this server as its authorization
 *   server (RFC 9728); /.well-known/oauth-authorization-server/mcp describes the issuer <address>/mcp (RFC 8414);
 * - /mcp/authorize checks the client, its redirect address, PKCE and the resource, and shows the sign-in page, where
 *   the user signs in to Grimmory, with a password or with Grimmory's single sign-on, and chooses what the client may
 *   do;
 * - /mcp/oauth2-callback is where Grimmory's identity provider sends the browser back, for single sign-on;
 * - /mcp/token exchanges a code, or a refresh token, for the server's own tokens;
 * - /mcp/register registers a client (RFC 7591), for clients that do not use Client ID Metadata Documents;
 * - /mcp/revoke ends the grant of a token (RFC 7009).
 */

import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { BlockList } from 'node:net';
import { bearerAuthChallengeResponse, OAuthError, OAuthErrorCode, verifyBearerToken, type AuthInfo } from '@modelcontextprotocol/server';
import { ConfigurationError, decodeJWTPayload, GrimmoryClient, type SessionTokens } from '../services/grimmory-client.js';
import { GrantStore, type Access } from '../services/grant-store.js';
import {
  finishSso,
  newSsoSecrets,
  newSsoState,
  readSsoProvider,
  ssoAddress,
  SsoError,
  type GrimmoryAddress,
  type SsoAttempt,
  type SsoProvider,
  type SsoTokens,
} from '../services/sso.js';
import { logError, logInfo } from '../utils.js';
import { ClientError, ClientMetadataReader, readRegistration, type OAuthClient } from './clients.js';
import { Grants, hashSecret, newSecret, type GrantDraft } from './grants.js';
import { errorPage, pageHeaders, signInPage } from './page.js';
import { AttemptLimit, readTrustedProxies, TRUSTED_PROXIES_ENV, visitorAddress } from './visitors.js';

export const PUBLIC_URL_ENV = 'GRIMMORY_MCP_PUBLIC_URL';
export const ALLOWED_USERS_ENV = 'GRIMMORY_MCP_ALLOWED_USERS';
export const PASSWORD_SIGN_IN_ENV = 'GRIMMORY_MCP_PASSWORD_SIGN_IN';

/** How long a sign-in page stays valid, and a code. */
const PENDING_TTL_MS = 10 * 60_000;
const CODE_TTL_MS = 5 * 60_000;
/** Failed password sign-ins a visitor may have within 15 minutes; Grimmory allows its address 5. */
const FAILED_SIGN_INS = 3;
const FAILED_SIGN_IN_WINDOW_MS = 15 * 60_000;
/** Clients one visitor may register within an hour. */
const REGISTRATIONS = 10;
const REGISTRATION_WINDOW_MS = 60 * 60_000;
const MAX_BODY_BYTES = 64 * 1024;
/**
 * The cookie the sign-in form's CSRF token is bound to. SameSite=Lax, not Strict: it has to come back when the
 * identity provider sends the browser to the callback, a navigation from another site.
 */
const COOKIE = '__Host-grimmory-mcp';
/** How long the server keeps what it read of Grimmory's identity provider, and how long a failure to read it. */
const PROVIDER_TTL_MS = 5 * 60_000;
const PROVIDER_RETRY_MS = 30_000;

const WELL_KNOWN_RESOURCE = '/.well-known/oauth-protected-resource/mcp';
const WELL_KNOWN_SERVER = '/.well-known/oauth-authorization-server/mcp';
const AUTHORIZE = '/mcp/authorize';
const TOKEN = '/mcp/token';
const REGISTER = '/mcp/register';
const REVOKE = '/mcp/revoke';
/** Grimmory accepts a redirect address for its identity provider only with a path that ends in /oauth2-callback. */
const CALLBACK = '/mcp/oauth2-callback';
const PATHS = new Set([WELL_KNOWN_RESOURCE, WELL_KNOWN_SERVER, AUTHORIZE, TOKEN, REGISTER, REVOKE, CALLBACK]);

const PKCE_VERIFIER = /^[A-Za-z0-9\-._~]{43,128}$/;
const PKCE_CHALLENGE = /^[A-Za-z0-9\-_]{43}$/;

export interface OAuthSettings {
  /** The https address clients reach, without a path, such as https://grimmory.example.com. */
  publicUrl: string;
  /** The Grimmory usernames that may sign in, in lower case; any account when undefined. */
  allowedUsers?: string[];
  /** The reverse proxies whose X-Forwarded-For the server believes. */
  trustedProxies?: BlockList;
  grantsFile: string;
  /** Whether the sign-in page takes Grimmory passwords; without, only single sign-on. */
  passwordSignIn: boolean;
}

const LOOPBACK = new Set(['127.0.0.1', '[::1]', 'localhost']);

function readSwitch(name: string, raw: string | undefined, fallback: boolean): boolean {
  const value = (raw ?? '').trim().toLowerCase();
  if (value === '') return fallback;
  if (['false', '0', 'no', 'off'].includes(value)) return false;
  if (['true', '1', 'yes', 'on'].includes(value)) return true;
  throw new ConfigurationError(`${name} must be true or false, not "${raw}".`);
}

/** Read the OAuth settings; undefined when GRIMMORY_MCP_PUBLIC_URL is not set. Throws a ConfigurationError. */
export function readOAuthSettings(env: NodeJS.ProcessEnv = process.env): OAuthSettings | undefined {
  const raw = env[PUBLIC_URL_ENV]?.trim();
  if (!raw) return undefined;
  let url: URL | undefined;
  try {
    url = new URL(raw);
  } catch {
    url = undefined;
  }
  const example = 'such as https://grimmory.example.com';
  if (!url || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new ConfigurationError(`${PUBLIC_URL_ENV} must be an address without a path, ${example}, not "${raw}".`);
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK.has(url.hostname))) {
    throw new ConfigurationError(
      `${PUBLIC_URL_ENV} must be an https address, ${example}: OAuth sends tokens and passwords through it. Only the ` +
        `loopback address may be http, for tests.`,
    );
  }
  const allowedUsers = (env[ALLOWED_USERS_ENV] ?? '')
    .split(',')
    .map((name) => name.trim().toLowerCase())
    .filter(Boolean);
  const grantsFile = GrantStore.defaultFile(env);
  new GrantStore(grantsFile);
  return {
    publicUrl: url.origin,
    ...(allowedUsers.length > 0 ? { allowedUsers } : {}),
    ...(env[TRUSTED_PROXIES_ENV]?.trim() ? { trustedProxies: readTrustedProxies(env[TRUSTED_PROXIES_ENV]) } : {}),
    grantsFile,
    passwordSignIn: readSwitch(PASSWORD_SIGN_IN_ENV, env[PASSWORD_SIGN_IN_ENV], true),
  };
}

interface Pending {
  client: OAuthClient;
  redirectUri: string;
  state?: string;
  codeChallenge: string;
  /** The hash of the browser's cookie, which the form's token has to match. */
  binding: string;
  expires: number;
  /** The sign-in at the identity provider that the user started on the page, until the provider sends the browser back. */
  sso?: { attempt: SsoAttempt; access: Access };
}

/** An account Grimmory signed in on the page, for a pending authorization. */
interface SignedIn {
  account: string;
  access: Access;
  signedInWith: 'password' | 'oidc';
  tokens: SessionTokens;
  visitor: string;
}

interface Code {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  draft: GrantDraft;
  expires: number;
}

type Fields = URLSearchParams;

function digest(text: string): string {
  return createHash('sha256').update(text).digest('base64url');
}

function same(a: string, b: string): boolean {
  const left = Buffer.from(digest(a));
  const right = Buffer.from(digest(b));
  return timingSafeEqual(left, right);
}

function sendJson(response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers });
  response.end(JSON.stringify(body));
}

function oauthError(response: ServerResponse, status: number, error: string, description: string, headers: Record<string, string> = {}): void {
  sendJson(response, status, { error, error_description: description }, headers);
}

function sendPage(response: ServerResponse, status: number, html: string, headers: Record<string, string> = pageHeaders()): void {
  response.writeHead(status, headers);
  response.end(html);
}

/** The request body as text, at most 64 KiB. */
async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new Error('The request body is too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** A form, as the token, revocation and authorization endpoints take one. */
async function readForm(request: IncomingMessage): Promise<Fields> {
  const type = String(request.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
  if (type !== 'application/x-www-form-urlencoded') throw new Error('Send the parameters as application/x-www-form-urlencoded.');
  return new URLSearchParams(await readBody(request));
}

/** A parameter that a request has at most once (RFC 6749 3.1). */
function single(fields: Fields, name: string): string | undefined {
  const values = fields.getAll(name);
  if (values.length > 1) throw new Error(`${name} is given more than once.`);
  return values[0];
}

/** The cookie of this name in the request. */
function cookie(request: IncomingMessage, name: string): string | undefined {
  for (const part of String(request.headers.cookie ?? '').split(';')) {
    const [key, ...value] = part.trim().split('=');
    if (key === name) return value.join('=');
  }
  return undefined;
}

/** The address with these parameters added to its query. */
function withParams(address: string, params: Record<string, string | undefined>): string {
  const url = new URL(address);
  for (const [key, value] of Object.entries(params)) if (value !== undefined) url.searchParams.append(key, value);
  return url.href;
}

/** Without a trailing slash or fragment, as resource indicators compare. */
function canonicalResource(value: string): string {
  return value.replace(/#.*$/, '').replace(/\/$/, '');
}

const CORS = { 'Access-Control-Allow-Origin': '*' };

/** A client the token or revocation endpoint cannot authenticate: invalid_client. */
class ClientAuthError extends Error {}

export interface AuthorizationServerOptions {
  settings: OAuthSettings;
  grants: Grants;
  /** The server's own Grimmory client: it signs accounts in on the page and renews grants' sessions. */
  grimmory: GrimmoryClient;
  clientMetadata?: ClientMetadataReader;
}

/** The answer to a request to /mcp without a valid token. */
export interface Refusal {
  status: number;
  headers: Record<string, string>;
  body: string;
  reason: string;
}

export class AuthorizationServer {
  readonly publicUrl: string;
  /** The resource that tokens are issued for, and the issuer: <address>/mcp. */
  readonly resource: string;
  readonly resourceMetadataUrl: string;
  readonly grants: Grants;
  private readonly settings: OAuthSettings;
  private readonly grimmory: GrimmoryClient;
  private readonly clientMetadata: ClientMetadataReader;
  private readonly pending = new Map<string, Pending>();
  private readonly codes = new Map<string, Code>();
  /** Codes exchanged already, and the grants they started, to end a grant when its code comes back. */
  private readonly usedCodes = new Map<string, { grant: string; expires: number }>();
  private readonly failedSignIns = new AttemptLimit(FAILED_SIGN_INS, FAILED_SIGN_IN_WINDOW_MS);
  private readonly registrations = new AttemptLimit(REGISTRATIONS, REGISTRATION_WINDOW_MS);
  private provider?: { value?: SsoProvider; unavailable?: boolean; expires: number };

  constructor(options: AuthorizationServerOptions) {
    this.settings = options.settings;
    this.grants = options.grants;
    this.grimmory = options.grimmory;
    this.clientMetadata = options.clientMetadata ?? new ClientMetadataReader();
    this.publicUrl = options.settings.publicUrl;
    this.resource = `${this.publicUrl}/mcp`;
    this.resourceMetadataUrl = `${this.publicUrl}${WELL_KNOWN_RESOURCE}`;
  }

  /** Whether a path is one of this server's endpoints. */
  handles(path: string): boolean {
    return PATHS.has(path);
  }

  /** The metadata of the authorization server (RFC 8414). */
  metadata(): Record<string, unknown> {
    return {
      issuer: this.resource,
      authorization_endpoint: `${this.publicUrl}${AUTHORIZE}`,
      token_endpoint: `${this.publicUrl}${TOKEN}`,
      registration_endpoint: `${this.publicUrl}${REGISTER}`,
      revocation_endpoint: `${this.publicUrl}${REVOKE}`,
      response_types_supported: ['code'],
      response_modes_supported: ['query'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none', 'client_secret_basic', 'client_secret_post'],
      revocation_endpoint_auth_methods_supported: ['none', 'client_secret_basic', 'client_secret_post'],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    };
  }

  /** Check the bearer token of a request to /mcp: the grant's AuthInfo, or the answer that refuses the request. */
  async authenticate(request: IncomingMessage): Promise<AuthInfo | Refusal> {
    const options = {
      verifier: {
        verifyAccessToken: async (token: string): Promise<AuthInfo> => {
          const grant = await this.grants.verify(token);
          if (!grant) throw new OAuthError(OAuthErrorCode.InvalidToken, 'The access token is not valid, or its grant has ended.');
          return {
            token,
            clientId: grant.client.id,
            scopes: grant.access === 'read' ? ['read'] : ['read', 'write'],
            expiresAt: Grants.accessTokenExpiry(grant, token),
            resource: new URL(this.resource),
            extra: { grant: grant.id },
          };
        },
      },
      expectedResource: new URL(this.resource),
      resourceMetadataUrl: this.resourceMetadataUrl,
    };
    try {
      return await verifyBearerToken(request.headers.authorization, options);
    } catch (error) {
      const answer = bearerAuthChallengeResponse(error, { resourceMetadataUrl: this.resourceMetadataUrl });
      const headers: Record<string, string> = {};
      answer.headers.forEach((value, key) => (headers[key] = value));
      const reason = request.headers.authorization ? 'its token is not valid' : 'no bearer token';
      return { status: answer.status, headers, body: await answer.text(), reason };
    }
  }

  /** Answer a request to one of the endpoints. */
  async handle(request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> {
    const path = url.pathname;
    const method = request.method ?? 'GET';
    if (path === WELL_KNOWN_RESOURCE || path === WELL_KNOWN_SERVER) {
      if (method === 'OPTIONS') return this.preflight(response, 'GET, OPTIONS');
      if (method !== 'GET' && method !== 'HEAD') return oauthError(response, 405, 'invalid_request', 'Use GET.', { Allow: 'GET, HEAD, OPTIONS', ...CORS });
      const document =
        path === WELL_KNOWN_RESOURCE
          ? { resource: this.resource, authorization_servers: [this.resource], bearer_methods_supported: ['header'], resource_name: 'Grimmory' }
          : this.metadata();
      return sendJson(response, 200, document, { ...CORS, 'Cache-Control': 'public, max-age=3600' });
    }
    if (path === AUTHORIZE) {
      if (method === 'GET') return this.authorize(request, response, url.searchParams);
      if (method === 'POST') return this.signIn(request, response);
      return sendPage(response, 405, errorPage('Not allowed', 'This address takes GET and POST only.'));
    }
    if (path === CALLBACK) {
      if (method === 'GET') return this.ssoCallback(request, response, url.searchParams);
      return sendPage(response, 405, errorPage('Not allowed', 'This address takes GET only.'));
    }
    if (method === 'OPTIONS') return this.preflight(response, 'POST, OPTIONS');
    if (method !== 'POST') return oauthError(response, 405, 'invalid_request', 'Use POST.', { Allow: 'POST, OPTIONS', ...CORS });
    if (path === TOKEN) return this.token(request, response);
    if (path === REGISTER) return this.register(request, response);
    return this.revoke(request, response);
  }

  private preflight(response: ServerResponse, methods: string): void {
    response.writeHead(204, {
      ...CORS,
      'Access-Control-Allow-Methods': methods,
      'Access-Control-Allow-Headers': 'Authorization, Content-Type, Mcp-Protocol-Version',
      'Access-Control-Max-Age': '600',
    });
    response.end();
  }

  /** The client a client ID names, or a ClientError that says why there is none. */
  private async client(id: string): Promise<OAuthClient> {
    if (this.clientMetadata.isDocumentId(id)) return this.clientMetadata.read(id);
    const stored = await this.grants.client(id);
    if (!stored) {
      throw new ClientError(
        'This client is not registered with this server, or it registered more than a day ago without signing in. ' +
          'Remove the server from the client, and add it again.',
      );
    }
    return { ...stored, source: 'registered' };
  }

  // -------------------------------------------------------------------------
  // The authorization endpoint and the sign-in page
  // -------------------------------------------------------------------------

  private async authorize(request: IncomingMessage, response: ServerResponse, query: URLSearchParams): Promise<void> {
    const refuse = (message: string, status = 400) => sendPage(response, status, errorPage('This sign-in cannot start', message));
    let clientId: string | undefined;
    let redirectParam: string | undefined;
    try {
      clientId = single(query, 'client_id');
      redirectParam = single(query, 'redirect_uri');
    } catch (error) {
      return refuse((error as Error).message);
    }
    if (!clientId) return refuse('The request names no client (client_id).');
    let client: OAuthClient;
    try {
      client = await this.client(clientId);
    } catch (error) {
      return refuse((error as Error).message);
    }
    const redirectUri = redirectParam ?? (client.redirectUris.length === 1 ? client.redirectUris[0] : undefined);
    if (!redirectUri || !client.redirectUris.includes(redirectUri)) {
      return refuse(`The request's redirect address is not one that ${client.name} registered.`);
    }

    // From here on, errors go back to the client.
    const state = query.get('state') ?? undefined;
    const back = (error: string, description: string) => {
      response.writeHead(303, { Location: withParams(redirectUri, { error, error_description: description, state, iss: this.resource }), 'Cache-Control': 'no-store' });
      response.end();
    };
    let responseType: string | undefined;
    let challenge: string | undefined;
    let challengeMethod: string | undefined;
    try {
      for (const name of ['response_type', 'code_challenge', 'code_challenge_method', 'state', 'scope']) single(query, name);
      responseType = single(query, 'response_type');
      challenge = single(query, 'code_challenge');
      challengeMethod = single(query, 'code_challenge_method');
    } catch (error) {
      return back('invalid_request', (error as Error).message);
    }
    if (responseType !== 'code') return back('unsupported_response_type', 'This server issues codes only: response_type=code.');
    if (!challenge || !PKCE_CHALLENGE.test(challenge)) return back('invalid_request', 'A PKCE code_challenge is required.');
    if (challengeMethod !== 'S256') return back('invalid_request', 'code_challenge_method must be S256.');
    const resources = query.getAll('resource');
    if (resources.some((resource) => canonicalResource(resource) !== this.resource)) {
      return back('invalid_target', `This server issues tokens only for ${this.resource}.`);
    }

    const browser = cookie(request, COOKIE);
    const binding = browser && /^[A-Za-z0-9_-]{43}$/.test(browser) ? browser : newSecret();
    const id = newSecret();
    this.prunePending();
    this.pending.set(id, {
      client,
      redirectUri,
      ...(state !== undefined ? { state } : {}),
      codeChallenge: challenge,
      binding: digest(binding),
      expires: Date.now() + PENDING_TTL_MS,
    });
    await this.showPage(response, 200, id, this.pending.get(id)!, digest(`${binding}.${id}`), {}, {
      'Set-Cookie': `${COOKIE}=${binding}; Path=/; Secure; HttpOnly; SameSite=Lax`,
    });
  }

  private grimmoryAddress(): GrimmoryAddress {
    return { baseUrl: this.grimmory.config.baseUrl, headers: this.grimmory.config.headers ?? {} };
  }

  /** Grimmory's identity provider, as the server read it last; unavailable when it could not be read. */
  private async ssoProvider(): Promise<{ value?: SsoProvider; unavailable?: boolean }> {
    const now = Date.now();
    if (!this.provider || this.provider.expires <= now) {
      try {
        const value = await readSsoProvider(this.grimmoryAddress());
        this.provider = { ...(value ? { value } : {}), expires: now + PROVIDER_TTL_MS };
      } catch (error) {
        logError(`Reading Grimmory's single sign-on settings failed: ${(error as Error).message}`);
        this.provider = { unavailable: true, expires: now + PROVIDER_RETRY_MS };
      }
    }
    return this.provider;
  }

  /** The sign-in page for a pending authorization. */
  private async showPage(
    response: ServerResponse,
    status: number,
    id: string,
    pending: Pending,
    csrf: string,
    view: { error?: string; username?: string } = {},
    headers: Record<string, string> = {},
  ): Promise<void> {
    const provider = await this.ssoProvider();
    const sso = provider.value;
    const formTargets = new Set([new URL(pending.redirectUri).origin, ...(sso ? [sso.authorizationEndpoint.origin] : [])]);
    const html = signInPage({
      client: pending.client,
      redirectUri: pending.redirectUri,
      request: id,
      csrf,
      publicUrl: this.publicUrl,
      passwords: this.settings.passwordSignIn,
      ...(sso ? { sso: { name: sso.name, host: sso.authorizationEndpoint.host } } : {}),
      ...(provider.unavailable ? { ssoUnavailable: true } : {}),
      ...view,
    });
    sendPage(response, status, html, { ...pageHeaders([...formTargets]), ...headers });
  }

  private allowed(account: string): boolean {
    return !this.settings.allowedUsers || this.settings.allowedUsers.includes(account.toLowerCase());
  }

  /** Ends the pending authorization with a code for the account, and sends the browser back to the client. */
  private issueCode(response: ServerResponse, id: string, pending: Pending, signedIn: SignedIn): void {
    const { client, redirectUri, state } = pending;
    this.pending.delete(id);
    const code = newSecret();
    this.codes.set(hashSecret(code), {
      clientId: client.id,
      redirectUri,
      codeChallenge: pending.codeChallenge,
      draft: {
        client: { id: client.id, name: client.name, source: client.source },
        username: signedIn.account,
        access: signedIn.access,
        signedInWith: signedIn.signedInWith,
        grimmory: signedIn.tokens,
      },
      expires: Date.now() + CODE_TTL_MS,
    });
    logInfo(
      `"${signedIn.account}" signed in for ${client.name} from ${signedIn.visitor}${signedIn.signedInWith === 'oidc' ? ' with single sign-on' : ''}, ` +
        `allowing ${signedIn.access === 'read' ? 'reading' : 'reading and changes'}.`,
    );
    response.writeHead(303, { Location: withParams(redirectUri, { code, state, iss: this.resource }), 'Cache-Control': 'no-store' });
    response.end();
  }

  private prunePending(): void {
    const now = Date.now();
    for (const [id, pending] of this.pending) if (pending.expires <= now) this.pending.delete(id);
    for (const [hash, code] of this.codes) if (code.expires <= now) this.codes.delete(hash);
    for (const [hash, used] of this.usedCodes) if (used.expires <= now) this.usedCodes.delete(hash);
  }

  /** The sign-in form: check it, sign the user in to Grimmory, and send the browser back with a code. */
  private async signIn(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const expired = () =>
      sendPage(response, 400, errorPage('This sign-in has ended', 'This sign-in page has expired or was used already. Start again from the client.'));
    const origin = request.headers.origin;
    if (origin !== undefined && origin !== this.publicUrl) {
      return sendPage(response, 403, errorPage('Sign-in refused', 'This form was not sent from this server\'s sign-in page.'));
    }
    let form: Fields;
    try {
      form = await readForm(request);
    } catch (error) {
      return sendPage(response, 400, errorPage('Sign-in refused', (error as Error).message));
    }
    const id = form.get('request') ?? '';
    const pending = this.pending.get(id);
    if (!pending || pending.expires <= Date.now()) return expired();
    const browser = cookie(request, COOKIE) ?? '';
    if (!same(digest(browser), pending.binding) || !same(form.get('csrf') ?? '', digest(`${browser}.${id}`))) {
      return sendPage(response, 403, errorPage('Sign-in refused', 'This form was not sent from this server\'s sign-in page in this browser. Start again from the client.'));
    }
    const { client, redirectUri, state } = pending;
    const again = (error: string, status = 200) =>
      this.showPage(response, status, id, pending, form.get('csrf') ?? '', { error, username: form.get('username') ?? '' });

    const access = form.get('access');
    if (access === 'deny') {
      this.pending.delete(id);
      response.writeHead(303, {
        Location: withParams(redirectUri, { error: 'access_denied', error_description: 'The user cancelled the sign-in.', state, iss: this.resource }),
        'Cache-Control': 'no-store',
      });
      response.end();
      return;
    }
    if (access !== 'read' && access !== 'read-write') return again('Choose what the client may do.');
    if (form.get('method') === 'sso') return this.startSso(response, pending, access, again);
    if (!this.settings.passwordSignIn) return again('This server takes no passwords. Sign in with single sign-on.', 403);
    const visitor = visitorAddress(request, this.settings.trustedProxies);
    const blocked = this.failedSignIns.blockedUntil(visitor);
    if (blocked) {
      return again(`Too many failed sign-ins from your address. Try again after ${new Date(blocked).toISOString().slice(11, 16)} UTC.`, 429);
    }
    const username = (form.get('username') ?? '').trim();
    const password = form.get('password') ?? '';
    if (!username || !password) return again('Enter your Grimmory username and password.');
    const refused = 'Wrong username or password, or this account may not use this server.';
    if (!this.allowed(username)) {
      this.failedSignIns.record(visitor);
      logInfo(`Refused a sign-in as "${username}" for ${client.name} from ${visitor}: not in ${ALLOWED_USERS_ENV}.`);
      return again(refused);
    }

    const answer = await this.grimmory.signInAccount(username, password);
    if (!answer.success) {
      if (answer.status === 401) {
        this.failedSignIns.record(visitor);
        logInfo(`Refused a sign-in as "${username}" for ${client.name} from ${visitor}: Grimmory refused the password.`);
        return again(refused);
      }
      logError(`Signing in "${username}" for ${client.name} failed: ${answer.error}`);
      if (answer.status === 429) {
        return again('Grimmory refuses sign-ins for now, after too many failed ones. Try again in 15 minutes.', 429);
      }
      return again('Grimmory could not sign you in just now. Try again later; the server\'s log says why.', 502);
    }
    const account = decodeJWTPayload(answer.data.accessToken)?.sub ?? username;
    if (!this.allowed(account)) {
      this.failedSignIns.record(visitor);
      logInfo(`Refused a sign-in as "${account}" for ${client.name} from ${visitor}: not in ${ALLOWED_USERS_ENV}.`);
      return again(refused);
    }
    this.issueCode(response, id, pending, { account, access, signedInWith: 'password', tokens: answer.data, visitor });
  }

  /**
   * Single sign-on, once the user chose what the client may do: a state from Grimmory, and the browser to the
   * provider, which sends it back to the callback. The page's 10 minutes start again.
   */
  private async startSso(response: ServerResponse, pending: Pending, access: Access, again: (error: string, status?: number) => Promise<void>): Promise<void> {
    const provider = (await this.ssoProvider()).value;
    if (!provider) return again('Single sign-on is unavailable just now. The server\'s log says why.', 502);
    let state: string;
    try {
      state = await newSsoState(this.grimmoryAddress());
    } catch (error) {
      logError(`Starting single sign-on for ${pending.client.name} failed: ${(error as Error).message}`);
      return again('Grimmory could not start the single sign-on just now. Try again later; the server\'s log says why.', 502);
    }
    const attempt: SsoAttempt = { redirectUri: `${this.publicUrl}${CALLBACK}`, state, ...newSsoSecrets() };
    pending.sso = { attempt, access };
    pending.expires = Date.now() + PENDING_TTL_MS;
    response.writeHead(303, { Location: ssoAddress(provider, attempt).href, 'Cache-Control': 'no-store' });
    response.end();
  }

  /**
   * Where the provider sends the browser back: in the browser that started the sign-in, once. Grimmory exchanges the
   * code for its own tokens; the code goes to it from the server's own address, the origin of the redirect address.
   */
  private async ssoCallback(request: IncomingMessage, response: ServerResponse, query: URLSearchParams): Promise<void> {
    const state = query.get('state') ?? '';
    const found = state ? [...this.pending].find(([, entry]) => entry.sso && same(entry.sso.attempt.state, state)) : undefined;
    if (!found || found[1].expires <= Date.now()) {
      return sendPage(response, 400, errorPage('This sign-in has ended', 'This sign-in has expired or was finished already. Start again from the client.'));
    }
    const [id, pending] = found;
    const browser = cookie(request, COOKIE) ?? '';
    if (!same(digest(browser), pending.binding)) {
      return sendPage(response, 403, errorPage('Sign-in refused', 'This sign-in was started in another browser. Start again from the client, in this browser.'));
    }
    const { attempt, access } = pending.sso!;
    delete pending.sso;
    const again = (error: string, status = 200) => this.showPage(response, status, id, pending, digest(`${browser}.${id}`), { error });
    const name = (await this.ssoProvider()).value?.name ?? 'The identity provider';
    const refused = query.get('error');
    if (refused) {
      const description = query.get('error_description');
      return again(`${name} refused the sign-in: ${refused}${description ? ` (${description})` : ''}.`);
    }
    const code = query.get('code');
    if (!code) return again(`${name} sent the browser back without a code.`, 400);

    const visitor = visitorAddress(request, this.settings.trustedProxies);
    let tokens: SsoTokens;
    try {
      tokens = await finishSso(this.grimmoryAddress(), this.publicUrl, attempt, code);
    } catch (error) {
      const message = error instanceof SsoError ? error.message : 'Grimmory could not sign you in just now.';
      logError(`Single sign-on for ${pending.client.name} from ${visitor} failed: ${(error as Error).message}`);
      return again(message, 502);
    }
    const account = decodeJWTPayload(tokens.accessToken)?.sub;
    if (!account) {
      logError(`Single sign-on for ${pending.client.name} from ${visitor}: Grimmory's token names no account.`);
      return again('Grimmory could not sign you in just now.', 502);
    }
    if (!this.allowed(account)) {
      logInfo(`Refused a single sign-on as "${account}" for ${pending.client.name} from ${visitor}: not in ${ALLOWED_USERS_ENV}.`);
      return again(`You signed in as ${account}, but this account may not use this server.`);
    }
    this.issueCode(response, id, pending, { account, access, signedInWith: 'oidc', tokens, visitor });
  }

  // -------------------------------------------------------------------------
  // The token, registration and revocation endpoints
  // -------------------------------------------------------------------------

  /** The client that sends a request to the token or revocation endpoint, authenticated as it registered. */
  private async authenticateClient(request: IncomingMessage, form: Fields): Promise<OAuthClient> {
    let id = single(form, 'client_id');
    let secret = single(form, 'client_secret');
    const basic = /^Basic +(\S+)$/i.exec(request.headers.authorization ?? '');
    if (basic) {
      const [user = '', ...rest] = Buffer.from(basic[1]!, 'base64').toString('utf8').split(':');
      id = decodeURIComponent(user.replace(/\+/g, ' '));
      secret = decodeURIComponent(rest.join(':').replace(/\+/g, ' '));
    }
    if (!id) throw new ClientAuthError('The request names no client (client_id).');
    let client: OAuthClient;
    try {
      client = await this.client(id);
    } catch (error) {
      throw new ClientAuthError((error as Error).message);
    }
    if (client.authMethod !== 'none' && (!secret || !client.secretHash || !same(hashSecret(secret), client.secretHash))) {
      throw new ClientAuthError('The client secret is missing or wrong.');
    }
    return client;
  }

  private async token(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const fail = (status: number, error: string, description: string) =>
      oauthError(response, status, error, description, { ...CORS, Pragma: 'no-cache' });
    let form: Fields;
    let client: OAuthClient;
    try {
      form = await readForm(request);
      client = await this.authenticateClient(request, form);
      for (const name of ['grant_type', 'code', 'redirect_uri', 'code_verifier', 'refresh_token']) single(form, name);
    } catch (error) {
      if (error instanceof ClientAuthError) return fail(401, 'invalid_client', error.message);
      return fail(400, 'invalid_request', (error as Error).message);
    }
    if (form.getAll('resource').some((resource) => canonicalResource(resource) !== this.resource)) {
      return fail(400, 'invalid_target', `This server issues tokens only for ${this.resource}.`);
    }
    const grantType = form.get('grant_type');
    let tokens;
    if (grantType === 'authorization_code') {
      const code = form.get('code') ?? '';
      const hash = hashSecret(code);
      const stored = this.codes.get(hash);
      if (!stored || stored.expires <= Date.now()) {
        const used = this.usedCodes.get(hash);
        if (used) {
          this.usedCodes.delete(hash);
          await this.grants.end(used.grant, 'its code was used a second time');
          return fail(400, 'invalid_grant', 'This code was used before, so the grant it started has ended. Sign in again.');
        }
        return fail(400, 'invalid_grant', 'The code is not valid or has expired. Sign in again.');
      }
      if (stored.clientId !== client.id) return fail(400, 'invalid_grant', 'The code was issued to another client.');
      if (form.get('redirect_uri') !== stored.redirectUri) return fail(400, 'invalid_grant', 'redirect_uri is not the one the code was issued for.');
      const verifier = form.get('code_verifier') ?? '';
      if (!PKCE_VERIFIER.test(verifier) || createHash('sha256').update(verifier).digest('base64url') !== stored.codeChallenge) {
        return fail(400, 'invalid_grant', 'The PKCE code_verifier does not match the code_challenge.');
      }
      this.codes.delete(hash);
      const { grant, tokens: issued } = await this.grants.create(stored.draft);
      this.usedCodes.set(hash, { grant: grant.id, expires: stored.expires });
      tokens = issued;
    } else if (grantType === 'refresh_token') {
      const refreshToken = form.get('refresh_token');
      if (!refreshToken) return fail(400, 'invalid_request', 'refresh_token is required.');
      const answer = await this.grants.refresh(refreshToken, client.id, (token) => this.grimmory.sendRefresh(token));
      if ('refused' in answer) return fail(400, 'invalid_grant', answer.refused);
      tokens = answer;
    } else {
      return fail(400, 'unsupported_grant_type', 'This server takes authorization_code and refresh_token.');
    }
    sendJson(
      response,
      200,
      { access_token: tokens.accessToken, token_type: 'Bearer', expires_in: tokens.expiresIn, refresh_token: tokens.refreshToken },
      { ...CORS, Pragma: 'no-cache' },
    );
  }

  private async register(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const visitor = visitorAddress(request, this.settings.trustedProxies);
    const blocked = this.registrations.blockedUntil(visitor);
    if (blocked) {
      return oauthError(response, 429, 'invalid_client_metadata', `Too many registrations from this address; try again after ${new Date(blocked).toISOString()}.`, {
        ...CORS,
        'Retry-After': String(Math.ceil((blocked - Date.now()) / 1000)),
      });
    }
    let body: unknown;
    try {
      const type = String(request.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
      if (type !== 'application/json') throw new ClientError('Send the registration as application/json.');
      body = JSON.parse(await readBody(request));
    } catch (error) {
      return oauthError(response, 400, 'invalid_client_metadata', error instanceof ClientError ? error.message : 'The registration is not JSON.', CORS);
    }
    let registration;
    try {
      registration = readRegistration(body);
    } catch (error) {
      const message = (error as Error).message;
      return oauthError(response, 400, /redirect/i.test(message) ? 'invalid_redirect_uri' : 'invalid_client_metadata', message, CORS);
    }
    this.registrations.record(visitor);
    const secret = registration.authMethod === 'none' ? undefined : newSecret();
    let client;
    try {
      client = await this.grants.register({ ...registration, ...(secret ? { secretHash: hashSecret(secret) } : {}) });
    } catch (error) {
      logError(`A client could not register: ${(error as Error).message}`);
      return oauthError(response, 503, 'temporarily_unavailable', 'This server cannot register more clients now.', CORS);
    }
    logInfo(`Registered the client "${client.name}" from ${visitor}.`);
    sendJson(
      response,
      201,
      {
        client_id: client.id,
        client_id_issued_at: Math.floor(Date.parse(client.registered) / 1000),
        ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
        client_name: client.name,
        redirect_uris: client.redirectUris,
        token_endpoint_auth_method: client.authMethod,
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
      },
      CORS,
    );
  }

  private async revoke(request: IncomingMessage, response: ServerResponse): Promise<void> {
    let form: Fields;
    let client: OAuthClient;
    try {
      form = await readForm(request);
      client = await this.authenticateClient(request, form);
    } catch (error) {
      if (error instanceof ClientAuthError) return oauthError(response, 401, 'invalid_client', error.message, CORS);
      return oauthError(response, 400, 'invalid_request', (error as Error).message, CORS);
    }
    const token = form.get('token');
    if (!token) return oauthError(response, 400, 'invalid_request', 'token is required.', CORS);
    await this.grants.revoke(token, client.id);
    response.writeHead(200, { ...CORS, 'Cache-Control': 'no-store' });
    response.end();
  }
}
