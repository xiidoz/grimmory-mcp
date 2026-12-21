// ============================================================================
// Grimmory MCP Server — API Client with JWT Authentication
// ============================================================================

import {
  ACCOUNT_REREAD_MS,
  API_BASE_PATH,
  DEFAULT_LONG_TIMEOUT_MS,
  DEFAULT_TIMEOUT_MS,
  MAX_TIMEOUT_MS,
  SIGN_IN_RETRY_MS,
  TESTED_GRIMMORY,
} from '../constants.js';
import { readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { PERMISSION_LABELS, readAccount, sameAccess, type Account } from '../permissions.js';
import type { AuthResponse, ErrorBody } from '../types.js';
import {
  SESSION_FILE_ENV,
  SessionFileError,
  SessionStore,
  defaultSessionFile,
  findSession,
  sameAccount,
  type SessionSource,
  type StoredSession,
} from './session-store.js';
import { logError, logInfo } from '../utils.js';

// ---------------------------------------------------------------------------
// Response Types
// ---------------------------------------------------------------------------

/** Why a request failed, so callers can word their message. */
export type ApiErrorKind =
  | 'http' // Grimmory answered with a non-2xx status
  | 'auth' // signing in or refreshing the session failed
  | 'html' // Grimmory answered with its web page: the route does not exist
  | 'parse' // the body was not the JSON or event stream we expected
  | 'timeout' // our own time limit ended the request
  | 'aborted' // the MCP client cancelled the call
  | 'network' // fetch itself failed
  | 'setup'; // the server's settings are wrong, so it sends no request

/** Discriminated union for type-safe API responses. */
export type ApiResponse<T> =
  | { success: true; data: T; status: number }
  | {
      success: false;
      error: string;
      isError: true;
      kind: ApiErrorKind;
      /** HTTP status, when Grimmory answered. */
      status?: number;
    };

/** Events collected from a server-sent event stream. */
export interface SseResult<T> {
  events: T[];
  /** false when the stream was cut short by a timeout, a cancellation or a broken connection. */
  complete: boolean;
  /** Why the stream ended early, when `complete` is false. */
  endedBy?: 'timeout' | 'aborted' | 'error';
  /** `data:` payloads that were not valid JSON. */
  malformed: number;
}

/** A query parameter value; arrays are sent as repeated keys. */
export type QueryValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | ReadonlyArray<string | number | boolean>;

export type QueryParams = Record<string, QueryValue>;

/** Per-call options. */
export interface RequestOptions {
  /** Query parameters for POST, PUT and DELETE (GET takes them positionally). */
  params?: QueryParams;
  /** Abort signal of the MCP request; aborts the HTTP request too. */
  signal?: AbortSignal;
  /** Overrides the configured timeout for this call. */
  timeoutMs?: number;
}

export interface SseRequestOptions<T> extends RequestOptions {
  /** Called with each event as it arrives, before the stream ends. */
  onEvent?: (event: T) => void;
}

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

const ENV_URL = 'GRIMMORY_URL';
const ENV_USERNAME = 'GRIMMORY_USERNAME';
const ENV_EMAIL = 'GRIMMORY_EMAIL';
const ENV_PASSWORD = 'GRIMMORY_PASSWORD';
const ENV_PASSWORD_FILE = 'GRIMMORY_PASSWORD_FILE';
const ENV_HEADERS = 'GRIMMORY_HEADERS';
const ENV_HEADERS_FILE = 'GRIMMORY_HEADERS_FILE';
const ENV_TIMEOUT = 'GRIMMORY_TIMEOUT_MS';
const ENV_LONG_TIMEOUT = 'GRIMMORY_LONG_TIMEOUT_MS';

export interface GrimmoryClientConfig {
  /** Base URL of Grimmory, without `/api/v1`. */
  baseUrl: string;
  /** Grimmory username (not the e-mail address). Needed with a password; a proxy that signs users in names its own. */
  username?: string;
  /** Without a password, the server signs in by the proxy in front of Grimmory, if Grimmory allows that. */
  password?: string;
  /** Where the password came from, for grimmory_get_sign_in_status. */
  passwordSource?: 'environment' | 'file';
  /** Headers for a proxy in front of Grimmory, sent with every request. */
  headers?: Record<string, string>;
  /** Where the login command keeps sessions. Without a password, the client signs in with the one stored there. */
  sessionFile?: string;
  /**
   * A session that someone else signed in and keeps, such as an OAuth grant: the client uses its tokens and has it
   * renew them, and signs in no other way.
   */
  held?: HeldSession;
  /** Timeout of one ordinary request in milliseconds. */
  timeoutMs: number;
  /** Timeout of event streams and other long requests in milliseconds. */
  longTimeoutMs: number;
  /**
   * Why the settings cannot be used. The client then sends no request, and every call fails with this reason, so
   * that the tools can tell the user what to fix.
   */
  problem?: string;
}

/** Thrown for configuration errors the server cannot recover from. */
export class ConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigurationError';
  }
}

/**
 * Strip trailing slashes and a trailing `/api/v1`, so both
 * `https://books.example.org` and `https://books.example.org/api/v1/` work.
 */
export function normaliseBaseUrl(raw: string): string {
  const trimmed = raw.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ConfigurationError(
      `${ENV_URL} is not a valid URL: "${trimmed}". Example: https://books.example.org`,
    );
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ConfigurationError(`${ENV_URL} must start with http:// or https://`);
  }
  if (parsed.search || parsed.hash) {
    throw new ConfigurationError(`${ENV_URL} must not contain a query string or fragment`);
  }
  let base = trimmed.replace(/\/+$/, '');
  if (base.toLowerCase().endsWith(API_BASE_PATH)) {
    base = base.slice(0, -API_BASE_PATH.length).replace(/\/+$/, '');
  }
  return base;
}

function readPositiveInt(env: NodeJS.ProcessEnv, key: string, fallback: number): number {
  const raw = env[key];
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new ConfigurationError(`${key} must be a positive whole number of milliseconds, got "${raw}"`);
  }
  if (value > MAX_TIMEOUT_MS) {
    throw new ConfigurationError(`${key} must be at most ${MAX_TIMEOUT_MS} milliseconds (about 24 days), got "${raw}"`);
  }
  return value;
}

/** Headers this server sets itself, or that carry Grimmory's own token. */
const OWN_HEADERS = new Set(['authorization', 'host', 'origin', 'content-type', 'content-length']);
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
/** What fetch accepts in a header value: Latin-1 without control characters other than tab. */
const HEADER_VALUE = /^[\t\x20-\x7e\x80-\xff]*$/;

/**
 * Read headers for a proxy in front of Grimmory: one per line, `Name: value`, as `curl -H` takes them. Empty lines
 * are skipped. Error messages name the line, never its value, which may be a secret.
 */
export function parseHeaders(text: string, source: string = ENV_HEADERS): Record<string, string> {
  const headers: Record<string, string> = {};
  const seen = new Set<string>();
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim();
    if (!line) return;
    const where = `${source}, line ${index + 1}`;
    const colon = line.indexOf(':');
    const name = colon > 0 ? line.slice(0, colon).trim() : '';
    if (!HEADER_NAME.test(name)) {
      throw new ConfigurationError(`${where}: write each header as "Name: value".`);
    }
    const value = line.slice(colon + 1).trim();
    const key = name.toLowerCase();
    if (key === 'authorization') {
      throw new ConfigurationError(
        `${source} must not set Authorization: it carries Grimmory's own token. A proxy that needs credentials of ` +
          'its own has to take them in another header, such as Proxy-Authorization.',
      );
    }
    if (OWN_HEADERS.has(key)) throw new ConfigurationError(`${source} must not set ${name}: this server sets it itself.`);
    if (seen.has(key)) throw new ConfigurationError(`${source} sets ${name} twice.`);
    if (!value) throw new ConfigurationError(`${where}: ${name} has no value.`);
    if (!HEADER_VALUE.test(value)) {
      throw new ConfigurationError(`${where}: the value of ${name} holds characters that a header cannot carry.`);
    }
    seen.add(key);
    headers[name] = value;
  });
  return headers;
}

/** The text of the file an environment variable names, such as a Docker secret. */
function readSettingFile(key: string, path: string): string {
  try {
    return readFileSync(path, 'utf8').replace(/^\uFEFF/, '');
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    throw new ConfigurationError(`${key} names a file that cannot be read: ${path}${typeof code === 'string' ? ` (${code})` : ''}.`);
  }
}

/** A setting given directly or as a file, such as GRIMMORY_PASSWORD and GRIMMORY_PASSWORD_FILE. */
export function readValueOrFile(env: NodeJS.ProcessEnv, key: string, fileKey: string): { value: string; from: 'environment' | 'file' } | undefined {
  const value = env[key] || undefined;
  const file = env[fileKey]?.trim() || undefined;
  if (value !== undefined && file !== undefined) throw new ConfigurationError(`Set ${key} or ${fileKey}, not both.`);
  if (value !== undefined) return { value, from: 'environment' };
  if (file !== undefined) return { value: readSettingFile(fileKey, file), from: 'file' };
  return undefined;
}

/** The proxy headers in GRIMMORY_HEADERS or GRIMMORY_HEADERS_FILE. */
export function readHeaderSettings(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const setting = readValueOrFile(env, ENV_HEADERS, ENV_HEADERS_FILE);
  if (!setting) return {};
  return parseHeaders(setting.value, setting.from === 'file' ? `The file in ${ENV_HEADERS_FILE}` : ENV_HEADERS);
}

/** Header sets merged in order: a name counts once, whatever its case, and the later value wins. */
export function mergeHeaders(...sets: Record<string, string>[]): Record<string, string> {
  const merged = new Map<string, [string, string]>();
  for (const set of sets) {
    for (const [name, value] of Object.entries(set)) merged.set(name.toLowerCase(), [name, value]);
  }
  return Object.fromEntries(merged.values());
}

/**
 * Read the client configuration from environment variables.
 *
 * `GRIMMORY_USERNAME` is the Grimmory username. `GRIMMORY_EMAIL` is accepted
 * as a deprecated alias: Grimmory signs in by username only. Without a password, the client signs in by the proxy
 * in front of Grimmory, if Grimmory allows that.
 */
export function readClientConfig(env: NodeJS.ProcessEnv = process.env): GrimmoryClientConfig {
  const url = env[ENV_URL]?.trim() || undefined;
  const username = env[ENV_USERNAME]?.trim() || undefined;
  const email = env[ENV_EMAIL]?.trim() || undefined;
  const passwordSetting = readValueOrFile(env, ENV_PASSWORD, ENV_PASSWORD_FILE);
  // A file usually ends with a line break that is not part of the password.
  const password = passwordSetting?.from === 'file' ? passwordSetting.value.replace(/\r?\n$/, '') : passwordSetting?.value;
  if (passwordSetting?.from === 'file' && !password) throw new ConfigurationError(`The file in ${ENV_PASSWORD_FILE} is empty.`);
  const headers = readHeaderSettings(env);

  const sessionFile = defaultSessionFile(env);
  if (!isAbsolute(sessionFile)) throw new ConfigurationError(`${SESSION_FILE_ENV} must be an absolute path.`);

  const missing: string[] = [];
  if (!url) missing.push(ENV_URL);
  if (password !== undefined && !username && !email) missing.push(ENV_USERNAME);
  if (missing.length > 0) {
    throw new ConfigurationError(
      `Missing required environment variables: ${missing.join(', ')}. ` +
        `Set ${ENV_URL}, ${ENV_USERNAME} (your Grimmory username, not your e-mail address) and ${ENV_PASSWORD}.`,
    );
  }

  if (!username && email) {
    logInfo(
      `${ENV_EMAIL} is deprecated: Grimmory signs in with the username. ` +
        `Rename it to ${ENV_USERNAME} and set it to your Grimmory username.`,
    );
  } else if (username && email && username !== email) {
    logInfo(`Both ${ENV_USERNAME} and ${ENV_EMAIL} are set; using ${ENV_USERNAME} and ignoring ${ENV_EMAIL}.`);
  }

  return {
    baseUrl: normaliseBaseUrl(url!),
    ...(username ?? email ? { username: (username ?? email)! } : {}),
    ...(passwordSetting ? { password: password!, passwordSource: passwordSetting.from } : {}),
    headers,
    sessionFile,
    timeoutMs: readPositiveInt(env, ENV_TIMEOUT, DEFAULT_TIMEOUT_MS),
    longTimeoutMs: readPositiveInt(env, ENV_LONG_TIMEOUT, DEFAULT_LONG_TIMEOUT_MS),
  };
}

// ---------------------------------------------------------------------------
// Path helper
// ---------------------------------------------------------------------------

const DOT_SEGMENT = /^(?:\.|%2e){1,2}$/i;

/**
 * Build an API path from a template, encoding every interpolated value as one
 * path segment:
 *
 *   apiPath`books/${bookId}/metadata`
 *
 * Values that the URL parser would treat as `.` or `..` are refused, because
 * percent-encoding does not stop them from being resolved.
 */
export function apiPath(strings: TemplateStringsArray, ...values: Array<string | number>): string {
  let result = strings[0] ?? '';
  values.forEach((value, index) => {
    const text = String(value);
    if (text === '' || DOT_SEGMENT.test(text)) {
      throw new Error(`Refusing to build an API path with the segment "${text}"`);
    }
    result += encodeURIComponent(text) + (strings[index + 1] ?? '');
  });
  return result;
}

// ---------------------------------------------------------------------------
// JWT Helpers
// ---------------------------------------------------------------------------

export interface DecodedToken {
  exp: number;
  /** Grimmory puts the username here. */
  sub?: string;
  [key: string]: unknown;
}

/**
 * Decode the payload of a JWT without verifying the signature.
 * Returns null if the token is malformed.
 */
export function decodeJWTPayload(token: string): DecodedToken | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const json = Buffer.from(parts[1]!, 'base64url').toString('utf8');
    return JSON.parse(json) as DecodedToken;
  } catch {
    return null;
  }
}

/**
 * Check if a JWT is expired or will expire within the given buffer (seconds).
 * Returns true if there is no token or it's expired/about to expire.
 */
function isTokenExpired(token: string | null, bufferSeconds: number = 30): boolean {
  if (!token) return true;
  const decoded = decodeJWTPayload(token);
  if (!decoded?.exp) return true;
  // exp is in seconds, Date.now() is in milliseconds
  return Date.now() >= (decoded.exp - bufferSeconds) * 1000;
}

// ---------------------------------------------------------------------------
// Error helpers
// ---------------------------------------------------------------------------

/** Turn Grimmory's error body into one readable line. */
export function describeErrorBody(text: string): string {
  if (!text) return '';
  try {
    const body = JSON.parse(text) as Partial<ErrorBody>;
    if (body && typeof body.message === 'string') {
      const details = Array.isArray(body.details) && body.details.length > 0 ? ` (${body.details.join('; ')})` : '';
      return body.message + details;
    }
  } catch {
    // not JSON
  }
  return text.length > 500 ? `${text.slice(0, 500)}…` : text;
}

/** Hints for a refused sign-in; the API hints do not fit it. */
const SIGN_IN_HINTS: Record<number, string> = {
  403: 'Grimmory may allow only OIDC sign-in, which leaves password sign-in to admins.',
  429: 'Too many failed sign-in attempts; Grimmory blocks this account and address for 15 minutes.',
};

const STATUS_HINTS: Record<number, string> = {
  401: 'Grimmory did not accept the session.',
  403: 'The Grimmory account lacks the permission for this action, or the item is outside its libraries.',
  404: 'Not found.',
  429: 'Too many failed sign-in attempts; Grimmory blocks this account and address for 15 minutes.',
};

function isHtml(contentType: string | null, text: string): boolean {
  if (contentType?.toLowerCase().includes('text/html')) return true;
  return /^\s*<(!doctype html|html)/i.test(text);
}

function isCancelledBody(data: unknown): boolean {
  // Grimmory answers an interrupted request with 200 and an error body.
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  const body = data as Record<string, unknown>;
  return body.status === 200 && body.message === 'Request was cancelled.' && Object.keys(body).every((k) => ['status', 'message', 'timestamp', 'details'].includes(k));
}

/** A sign-in or renewal that failed; `status` is Grimmory's answer, when there was one. */
export class AuthError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly kind: 'auth' | 'setup' = 'auth',
  ) {
    super(message);
    this.name = 'AuthError';
  }
}

/**
 * How the server signs in: with a password from the environment or a file, with a session the login command
 * stored, by the proxy in front of Grimmory, or with an OAuth client's grant, whose user signed in on this server's
 * sign-in page.
 */
export const SIGN_IN_METHODS = ['password', 'password-file', 'session', 'proxy', 'grant'] as const;
export type SignInMethod = (typeof SIGN_IN_METHODS)[number];

/** Grimmory's two tokens of a session. */
export interface SessionTokens {
  accessToken: string;
  refreshToken: string;
}

/** What grimmory_get_sign_in_status reports of an OAuth grant. */
export interface GrantStatus {
  /** The client's name, and where it comes from. */
  client: string;
  /** Whether the user allowed reading only, or reading and changes. */
  access: 'read' | 'read-write';
  /** How the user signed in on the sign-in page. */
  signedInWith: 'password' | 'oidc';
  /** When the user signed in, as an ISO time. */
  since: string;
  /** When the grant ends unless the client uses it before then, as an ISO time. */
  expires: string;
}

/** A Grimmory session that someone else signed in and keeps, such as an OAuth grant. */
export interface HeldSession {
  /** Its tokens as they are now. */
  readonly tokens: SessionTokens;
  /**
   * Renew the session with `send`, which sends Grimmory a refresh token, keep the new tokens and return them.
   * Throws an AuthError when the session has ended.
   */
  renew(send: (refreshToken: string) => Promise<ApiResponse<SessionTokens>>): Promise<SessionTokens>;
  /** For grimmory_get_sign_in_status. */
  describe(): GrantStatus;
}

/** What grimmory_get_sign_in_status reports. Holds no token and no password. */
export interface SignInStatus {
  /** Grimmory's address, or undefined when the settings are wrong. */
  url?: string;
  /** Why the settings cannot be used; nothing is sent to Grimmory then. */
  problem?: string;
  method?: SignInMethod;
  /** With a stored session: the file it is kept in, and how the login command signed in. */
  session?: { file: string; source: SessionSource };
  /** The username in the settings. */
  username?: string;
  /** The account the current session belongs to, as Grimmory named it in the token. */
  signedInAs?: string;
  /** When the access token ends, as an ISO time; the server renews it before then. */
  accessTokenExpires?: string;
  /** When the session ends unless it is used: the refresh token's end, as an ISO time. */
  sessionExpires?: string;
  /** The last sign-in or refresh. */
  last?: { what: 'sign-in' | 'refresh'; at: string; ok: boolean; error?: string };
  /** After a refused password: the earliest time the server tries again, as an ISO time. */
  retryAfter?: string;
  /** The names of the proxy headers sent with every request; never their values. */
  proxyHeaders: string[];
  /** What the account may do, as Grimmory reported it at the last sign-in or renewal: labels and library names. */
  account?: { permissions: string[]; libraries: string[] };
  /** With an OAuth client's grant: the client, the access the user allowed, and how long the grant lasts. */
  grant?: GrantStatus;
}

// ---------------------------------------------------------------------------
// GrimmoryClient
// ---------------------------------------------------------------------------

/**
 * HTTP client for the Grimmory API with automatic JWT authentication and
 * transparent token refresh protected by a mutex to prevent concurrent
 * refresh races.
 */
export class GrimmoryClient {
  readonly config: GrimmoryClientConfig;

  private accessToken: string | null = null;
  private refreshToken: string | null = null;
  /** Mutex: non-null while a refresh is in flight. */
  private refreshMutex: Promise<void> | null = null;
  /** A sign-in Grimmory refused, kept so that the server does not lock the account by trying again and again. */
  private refusedSignIn: { until: number; error: string; status: number } | null = null;
  /** The last sign-in or refresh, for grimmory_get_sign_in_status. */
  private lastAttempt: { what: 'sign-in' | 'refresh'; at: number; ok: boolean; error?: string } | null = null;
  /** Where the login command keeps sessions, if the settings name a file. */
  private readonly sessionStore: SessionStore | null = null;
  /** The stored session in use. */
  private storedSession: StoredSession | null = null;
  /** A stored refresh token Grimmory refused: it is not sent again, so that failed refreshes do not pile up. */
  private endedRefreshToken: string | null = null;
  /** Without a password: how the last sign-in went, by a stored session or by the proxy. */
  private activeMethod: 'session' | 'proxy' | null = null;
  /** What the account may do, as Grimmory last reported it. */
  private currentAccount: Account | undefined;
  /** When the account was last read, in ms. */
  private accountReadAt = 0;
  private readonly accountListeners = new Set<(account: Account) => void>();

  /**
   * Without a configuration, or with one that lacks the address, the client reads the environment variables and
   * throws a ConfigurationError when they are wrong. GrimmoryClient.unusable makes a client that reports a problem
   * instead.
   */
  constructor(config?: Partial<GrimmoryClientConfig>) {
    const defaults = { timeoutMs: DEFAULT_TIMEOUT_MS, longTimeoutMs: DEFAULT_LONG_TIMEOUT_MS, headers: {} };
    if (config?.problem !== undefined) {
      this.config = { baseUrl: '', ...defaults, ...config };
      return;
    }
    this.config = config?.baseUrl
      ? { ...defaults, ...config, baseUrl: normaliseBaseUrl(config.baseUrl) }
      : { ...readClientConfig(), ...config };
    if (this.config.held) {
      ({ accessToken: this.accessToken, refreshToken: this.refreshToken } = this.config.held.tokens);
      return;
    }
    if (this.config.sessionFile) this.sessionStore = new SessionStore(this.config.sessionFile);
    logInfo(`Client configured for ${this.config.baseUrl}`);
  }

  /**
   * A client for settings that cannot be used: it sends nothing, and every call fails with `problem`, so that the
   * server can start and its tools can say what to fix.
   */
  static unusable(problem: string): GrimmoryClient {
    return new GrimmoryClient({ problem });
  }

  /** The error every call gets from a client whose settings cannot be used. */
  private setupError(): string {
    return (
      `This server cannot reach Grimmory, because its settings are wrong: ${this.config.problem} ` +
      "Fix them in the MCP client's configuration and restart the server."
    );
  }

  /** How the client signs in: set by a password, otherwise by how the last sign-in went. */
  get method(): SignInMethod | undefined {
    if (this.config.held) return 'grant';
    if (this.config.password !== undefined) return this.config.passwordSource === 'file' ? 'password-file' : 'password';
    return this.activeMethod ?? undefined;
  }

  /** What the account may do, as Grimmory reported it at the last sign-in or renewal; undefined until then. */
  get account(): Account | undefined {
    return this.currentAccount;
  }

  /**
   * Read what the account may do, unless it was read already: a held session, such as an OAuth grant's, starts
   * without a sign-in that would read it.
   */
  async loadAccount(): Promise<Account | undefined> {
    if (!this.currentAccount) await this.readAccount();
    return this.currentAccount;
  }

  /** Call `listener` each time what the account may do changes. Returns a function that stops the calls. */
  onAccountChange(listener: (account: Account) => void): () => void {
    this.accountListeners.add(listener);
    return () => this.accountListeners.delete(listener);
  }

  /**
   * Read what the account may do, with the current access token. It sends the request itself, without renewing the
   * session, since it runs while a renewal holds the lock. When Grimmory does not say, what was read before stays.
   */
  private async readAccount(): Promise<void> {
    if (!this.accessToken) return;
    this.accountReadAt = Date.now();
    let account: Account | undefined;
    let problem: string;
    try {
      const response = await fetch(this.buildUrl('users/me'), {
        headers: this.authHeaders({ Accept: 'application/json' }),
        signal: this.withTimeout(undefined),
      });
      const text = await response.text();
      try {
        account = response.ok ? readAccount(JSON.parse(text)) : undefined;
      } catch {
        account = undefined;
      }
      problem = response.ok ? 'its answer names no permissions' : `GET users/me answered ${response.status}`;
    } catch (error) {
      problem = error instanceof Error ? error.message : String(error);
    }
    if (!account) {
      const kept = this.currentAccount ? 'those read before stay' : 'every tool stays on';
      logError(`Grimmory did not report the account's permissions (${problem}); ${kept}.`);
      return;
    }
    if (sameAccess(account, this.currentAccount)) return;
    this.currentAccount = account;
    const labels = account.permissions.map((name) => PERMISSION_LABELS[name]);
    logInfo(
      `The account's permissions: ${labels.length > 0 ? labels.join(', ') : 'none'}; ` +
        `its libraries: ${account.libraries.map((library) => library.name).join(', ') || 'none'}`,
    );
    for (const listener of this.accountListeners) listener(account);
  }

  /** Grimmory's tokens of the current session, for the login command to store. */
  get tokens(): { accessToken: string; refreshToken: string } | null {
    return this.accessToken && this.refreshToken ? { accessToken: this.accessToken, refreshToken: this.refreshToken } : null;
  }

  /**
   * Headers for the proxy in front of Grimmory, those stored with the session first, then these. A name counts once,
   * whatever its case: the later value wins.
   */
  private headers(extra: Record<string, string>): Record<string, string> {
    return mergeHeaders(this.storedSession?.headers ?? {}, this.config.headers ?? {}, extra);
  }

  // -------------------------------------------------------------------------
  // Authentication
  // -------------------------------------------------------------------------

  /**
   * Sign in with the username and password. Stores both tokens in memory.
   */
  async authenticate(signal?: AbortSignal): Promise<ApiResponse<void>> {
    if (this.config.problem !== undefined) {
      return { success: false, error: this.setupError(), isError: true, kind: 'setup' };
    }
    const refused = this.refusedSignIn;
    if (refused && Date.now() < refused.until) {
      const minutes = Math.ceil((refused.until - Date.now()) / 60_000);
      return {
        success: false,
        error: `${refused.error} This server tries to sign in again in ${minutes} minute(s) at the earliest.`,
        isError: true,
        kind: 'auth',
        status: refused.status,
      };
    }
    if (this.config.held) {
      try {
        await this.refreshOnce(signal);
        return { success: true, data: undefined, status: 200 };
      } catch (error) {
        const auth = error instanceof AuthError ? error : new AuthError(String(error));
        return { success: false, error: auth.message, isError: true, kind: 'auth', ...(auth.status ? { status: auth.status } : {}) };
      }
    }
    const result =
      this.config.password !== undefined
        ? await this.signInWithPassword(signal)
        : ((await this.signInWithStoredSession()) ?? (await this.signInByProxy(signal)));
    this.lastAttempt = { what: 'sign-in', at: Date.now(), ok: result.success, ...(result.success ? {} : { error: result.error }) };
    if (result.success) await this.readAccount();
    return result;
  }

  /** Sign in with the username and password. */
  private async signInWithPassword(signal?: AbortSignal): Promise<ApiResponse<void>> {
    const url = `${this.config.baseUrl}${API_BASE_PATH}/auth/login`;
    const username = this.config.username ?? '';
    logInfo(`Signing in to Grimmory as "${username}"...`);

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: this.headers({ 'Content-Type': 'application/json', Accept: 'application/json' }),
        body: JSON.stringify({ username, password: this.config.password }),
        signal: this.withTimeout(signal),
      });
    } catch (err) {
      return this.failure(err, 'POST', 'auth/login');
    }

    const text = await response.text().catch(() => '');
    if (!response.ok) {
      let message = `Sign-in failed (${response.status}): ${describeErrorBody(text) || response.statusText}`;
      if (!/[.!?]$/.test(message)) message += '.';
      if (response.status === 401 && username.includes('@')) {
        message += ' Grimmory signs in with the username, not the e-mail address: set GRIMMORY_USERNAME to the username.';
      } else if (SIGN_IN_HINTS[response.status]) {
        message += ` ${SIGN_IN_HINTS[response.status]}`;
      }
      if (response.status === 401 || response.status === 403 || response.status === 429) {
        // Trying again with the same password fails again and counts towards Grimmory's lockout.
        this.refusedSignIn = { until: Date.now() + SIGN_IN_RETRY_MS, error: message, status: response.status };
        message +=
          ' This server waits 15 minutes before it tries again, so that Grimmory does not lock the account and this ' +
          'address; fix the settings and restart the server to try at once.';
      }
      logError(message);
      return { success: false, error: message, isError: true, kind: 'auth', status: response.status };
    }

    const accepted = this.acceptTokens(response, text);
    if (accepted.success) this.refusedSignIn = null;
    return accepted;
  }

  /**
   * Sign in as the user the proxy in front of Grimmory names in its headers, with Grimmory's remote authentication.
   * Used when no password is set.
   */
  private async signInByProxy(signal?: AbortSignal): Promise<ApiResponse<void>> {
    const noPassword =
      `No password is set (${ENV_PASSWORD} or ${ENV_PASSWORD_FILE})` +
      (this.sessionStore ? `, no session for ${this.config.baseUrl} is stored in ${this.sessionStore.file}` : '');
    const whatToDo =
      `Sign in once in a terminal with this server's login command (see the README), or set ${ENV_USERNAME} and ` +
      `${ENV_PASSWORD} in the MCP client's configuration.`;
    let settings: Response;
    try {
      settings = await fetch(`${this.config.baseUrl}${API_BASE_PATH}/public-settings`, {
        headers: this.headers({ Accept: 'application/json' }),
        signal: this.withTimeout(signal),
      });
    } catch (err) {
      return this.failure(err, 'GET', 'public-settings');
    }
    const settingsText = await settings.text().catch(() => '');
    let remoteAuthEnabled: unknown;
    try {
      remoteAuthEnabled = (JSON.parse(settingsText) as { remoteAuthEnabled?: unknown }).remoteAuthEnabled;
    } catch {
      remoteAuthEnabled = undefined;
    }
    if (!settings.ok || typeof remoteAuthEnabled !== 'boolean') {
      const message =
        `Sign-in failed: ${noPassword}, and Grimmory's public settings could not be read ` +
        `(${settings.status}${isHtml(settings.headers.get('content-type'), settingsText) ? ', a web page' : ''}), ` +
        `so this server cannot tell whether a proxy signs users in. Check ${ENV_URL}. ${whatToDo}`;
      logError(message);
      return { success: false, error: message, isError: true, kind: 'auth', status: settings.status };
    }
    if (!remoteAuthEnabled) {
      const message =
        `Sign-in failed: ${noPassword}, and Grimmory does not let a proxy sign users in (its remote authentication ` +
        `is off). ${whatToDo}`;
      logError(message);
      return { success: false, error: message, isError: true, kind: 'auth' };
    }

    logInfo('Signing in to Grimmory by the proxy in front of it...');
    let response: Response;
    try {
      response = await fetch(`${this.config.baseUrl}${API_BASE_PATH}/auth/remote`, {
        headers: this.headers({ Accept: 'application/json' }),
        signal: this.withTimeout(signal),
      });
    } catch (err) {
      return this.failure(err, 'GET', 'auth/remote');
    }
    const text = await response.text().catch(() => '');
    if (!response.ok) {
      let message = `Sign-in by the proxy failed (${response.status}): ${describeErrorBody(text) || response.statusText}`;
      if (!/[.!?]$/.test(message)) message += '.';
      if (response.status === 400) {
        message +=
          ' The proxy in front of Grimmory named no user: check that it signs this server in, with the headers in ' +
          `${ENV_HEADERS} if it needs credentials.`;
      }
      logError(message);
      return { success: false, error: message, isError: true, kind: 'auth', status: response.status };
    }
    const accepted = this.acceptTokens(response, text);
    if (accepted.success) this.activeMethod = 'proxy';
    return accepted;
  }

  /**
   * Sign in with the session the login command stored for this address, and the username if one is set. Undefined
   * when none is stored, so that the next method can be tried.
   */
  private async signInWithStoredSession(): Promise<ApiResponse<void> | undefined> {
    const store = this.sessionStore;
    if (!store) return undefined;
    let session: StoredSession | undefined;
    try {
      session = findSession(await store.read(), this.config.baseUrl, this.config.username, store.file);
    } catch (error) {
      const message = `Sign-in failed: ${(error as Error).message}`;
      logError(message);
      return { success: false, error: message, isError: true, kind: 'auth' };
    }
    if (!session) return undefined;
    this.useSession(session);
    logInfo(`Signing in with the session stored for "${session.username}"`);
    if (isTokenExpired(session.accessToken)) {
      try {
        await this.refreshStoredSession();
      } catch (error) {
        const auth = error instanceof AuthError ? error : new AuthError(String(error));
        return { success: false, error: auth.message, isError: true, kind: 'auth', ...(auth.status ? { status: auth.status } : {}) };
      }
    }
    return { success: true, data: undefined, status: 200 };
  }

  private useSession(session: StoredSession): void {
    this.storedSession = session;
    this.activeMethod = 'session';
    this.accessToken = session.accessToken;
    this.refreshToken = session.refreshToken;
  }

  /**
   * Renew the stored session, holding the session file's lock: another process may have renewed it already, and
   * then its tokens are used. 'gone' when the session is no longer stored, after a logout for one.
   */
  private async refreshStoredSession(): Promise<'renewed' | 'gone'> {
    const store = this.sessionStore!;
    const mine = this.storedSession!;
    const name = `The session stored for "${mine.username}" at ${mine.url}`;
    try {
      return await store.update(async (sessions) => {
        const index = sessions.findIndex((session) => sameAccount(session, mine));
        const stored = sessions[index];
        if (!stored) return { result: 'gone' as const };
        if (stored.refreshToken !== this.refreshToken && !isTokenExpired(stored.accessToken)) {
          logInfo('Using the session another process renewed');
          this.useSession(stored);
          return { result: 'renewed' as const };
        }
        if (stored.refreshToken === this.endedRefreshToken) {
          throw new AuthError(`${name} has ended. Sign in again with this server's login command.`);
        }
        this.useSession(stored);
        const notBefore = decodeJWTPayload(stored.refreshToken)?.nbf;
        if (typeof notBefore === 'number' && notBefore * 1000 > Date.now()) {
          throw new AuthError(`${name} can be renewed only from ${new Date(notBefore * 1000).toISOString()}.`);
        }
        const answer = await this.sendRefresh(stored.refreshToken);
        if (!answer.success) {
          if (answer.status === 401) {
            this.endedRefreshToken = stored.refreshToken;
            throw new AuthError(
              `${name} has ended: Grimmory refused it (401). A session ends after 30 days without use, and when ` +
                "the account signs out everywhere. Sign in again with this server's login command.",
              401,
            );
          }
          throw new AuthError(`${name} could not be renewed: ${answer.error}`, answer.status);
        }
        const renewed: StoredSession = {
          ...stored,
          accessToken: answer.data.accessToken,
          refreshToken: answer.data.refreshToken,
          updated: new Date().toISOString(),
        };
        sessions[index] = renewed;
        this.useSession(renewed);
        logInfo('Renewed the stored session');
        return { sessions, result: 'renewed' as const };
      });
    } catch (error) {
      if (error instanceof AuthError) throw error;
      throw new AuthError(error instanceof SessionFileError ? error.message : `${name} could not be renewed: ${String(error)}`);
    }
  }

  /**
   * Exchange a refresh token for new tokens, without signing in another way when Grimmory refuses it. It changes
   * nothing of this client's own session, so that it serves sessions held elsewhere too, such as OAuth grants.
   */
  async sendRefresh(refreshToken: string, signal?: AbortSignal): Promise<ApiResponse<SessionTokens>> {
    if (this.config.problem !== undefined) return { success: false, error: this.setupError(), isError: true, kind: 'setup' };
    let response: Response;
    try {
      response = await fetch(`${this.config.baseUrl}${API_BASE_PATH}/auth/refresh`, {
        method: 'POST',
        headers: this.headers({ 'Content-Type': 'application/json', Accept: 'application/json' }),
        body: JSON.stringify({ refreshToken }),
        signal: this.withTimeout(signal),
      });
    } catch (err) {
      return this.failure(err, 'POST', 'auth/refresh');
    }
    const text = await response.text().catch(() => '');
    let data: Partial<AuthResponse> | undefined;
    try {
      data = JSON.parse(text) as Partial<AuthResponse>;
    } catch {
      data = undefined;
    }
    if (!response.ok || !data?.accessToken || !data.refreshToken) {
      const reason = response.ok ? 'Grimmory sent no tokens' : describeErrorBody(text) || response.statusText;
      return { success: false, error: `Refresh failed (${response.status}): ${reason}`, isError: true, kind: 'auth', status: response.status };
    }
    return { success: true, data: { accessToken: data.accessToken, refreshToken: data.refreshToken }, status: response.status };
  }

  /**
   * Sign in another account with its username and password, for OAuth's sign-in page: returns Grimmory's tokens of
   * the new session, and changes nothing of this client's own. The status of a failure is Grimmory's answer.
   */
  async signInAccount(username: string, password: string, signal?: AbortSignal): Promise<ApiResponse<SessionTokens>> {
    if (this.config.problem !== undefined) return { success: false, error: this.setupError(), isError: true, kind: 'setup' };
    let response: Response;
    try {
      response = await fetch(`${this.config.baseUrl}${API_BASE_PATH}/auth/login`, {
        method: 'POST',
        headers: this.headers({ 'Content-Type': 'application/json', Accept: 'application/json' }),
        body: JSON.stringify({ username, password }),
        signal: this.withTimeout(signal),
      });
    } catch (err) {
      return this.failure(err, 'POST', 'auth/login');
    }
    const text = await response.text().catch(() => '');
    let data: Partial<AuthResponse> | undefined;
    try {
      data = JSON.parse(text) as Partial<AuthResponse>;
    } catch {
      data = undefined;
    }
    if (!response.ok || !data?.accessToken || !data.refreshToken) {
      const reason = response.ok ? 'Grimmory sent no tokens' : describeErrorBody(text) || response.statusText;
      return { success: false, error: `Sign-in failed (${response.status}): ${reason}`, isError: true, kind: 'auth', status: response.status };
    }
    return { success: true, data: { accessToken: data.accessToken, refreshToken: data.refreshToken }, status: response.status };
  }

  /**
   * Sign in with a refresh token, such as one copied from Grimmory's web app, for the login command. Grimmory
   * accepts it once: the client keeps the new tokens it answers with.
   */
  async signInWithRefreshToken(refreshToken: string, signal?: AbortSignal): Promise<ApiResponse<void>> {
    const answer = await this.sendRefresh(refreshToken, signal);
    this.lastAttempt = { what: 'refresh', at: Date.now(), ok: answer.success, ...(answer.success ? {} : { error: answer.error }) };
    if (!answer.success) return answer;
    this.accessToken = answer.data.accessToken;
    this.refreshToken = answer.data.refreshToken;
    return { success: true, data: undefined, status: answer.status };
  }

  /** Keep the tokens of a successful sign-in. */
  private acceptTokens(response: Response, text: string): ApiResponse<void> {
    const refuse = (error: string): ApiResponse<void> => {
      logError(error);
      return { success: false, error, isError: true, kind: 'auth', status: response.status };
    };
    let data: AuthResponse;
    try {
      data = JSON.parse(text) as AuthResponse;
    } catch {
      return refuse(
        isHtml(response.headers.get('content-type'), text)
          ? `Sign-in failed: ${this.config.baseUrl} answered with a web page, not Grimmory's API. Check GRIMMORY_URL.`
          : 'Sign-in failed: Grimmory sent an unreadable answer.',
      );
    }
    if (!data?.accessToken) return refuse('Sign-in failed: Grimmory sent no access token.');
    this.accessToken = data.accessToken;
    this.refreshToken = data.refreshToken ?? null;
    logInfo(`Signed in successfully as "${decodeJWTPayload(data.accessToken)?.sub ?? 'unknown'}"`);
    return { success: true, data: undefined, status: response.status };
  }

  /**
   * How the client signs in and whether it works. Unless the settings are wrong or a refused password is waiting
   * out its pause, it first signs in or renews the session if that is due, so that the answer is current.
   */
  async signInStatus(signal?: AbortSignal): Promise<SignInStatus> {
    const paused = this.refusedSignIn !== null && Date.now() < this.refusedSignIn.until;
    if (this.config.problem === undefined && !paused && isTokenExpired(this.accessToken)) {
      await this.refreshOnce(signal).catch(() => undefined);
    }
    const proxyHeaders = Object.keys(this.headers({}));
    if (this.config.problem !== undefined) return { problem: this.config.problem, proxyHeaders };
    const access = this.accessToken ? decodeJWTPayload(this.accessToken) : null;
    const refresh = this.refreshToken ? decodeJWTPayload(this.refreshToken) : null;
    const valid = access !== null && !isTokenExpired(this.accessToken, 0);
    const iso = (seconds: number | undefined) => (seconds ? new Date(seconds * 1000).toISOString() : undefined);
    const last = this.lastAttempt;
    const refused = this.refusedSignIn;
    return {
      url: this.config.baseUrl,
      ...(this.method ? { method: this.method } : {}),
      ...(this.method === 'session' && this.storedSession && this.sessionStore
        ? { session: { file: this.sessionStore.file, source: this.storedSession.source } }
        : {}),
      ...(this.config.username ? { username: this.config.username } : {}),
      ...(valid && access.sub ? { signedInAs: access.sub } : {}),
      ...(valid ? { accessTokenExpires: iso(access.exp) } : {}),
      ...(valid && refresh?.exp ? { sessionExpires: iso(refresh.exp) } : {}),
      ...(last
        ? { last: { what: last.what, at: new Date(last.at).toISOString(), ok: last.ok, ...(last.error ? { error: last.error } : {}) } }
        : {}),
      ...(refused && Date.now() < refused.until ? { retryAfter: new Date(refused.until).toISOString() } : {}),
      proxyHeaders,
      ...(this.currentAccount
        ? {
            account: {
              permissions: this.currentAccount.permissions.map((name) => PERMISSION_LABELS[name]),
              libraries: this.currentAccount.libraries.map((library) => library.name),
            },
          }
        : {}),
      ...(this.config.held ? { grant: this.config.held.describe() } : {}),
    };
  }

  /**
   * Refresh tokens using the stored refresh token, or sign in again.
   * Throws an AuthError when neither works. It takes no caller's signal:
   * other requests may be waiting for the same refresh.
   */
  private async refreshTokens(): Promise<void> {
    const held = this.config.held;
    if (held) {
      try {
        ({ accessToken: this.accessToken, refreshToken: this.refreshToken } = await held.renew((token) => this.sendRefresh(token)));
      } catch (error) {
        this.accessToken = null;
        const message = error instanceof Error ? error.message : String(error);
        this.lastAttempt = { what: 'refresh', at: Date.now(), ok: false, error: message };
        logError(message);
        throw error instanceof AuthError ? error : new AuthError(message);
      }
      this.lastAttempt = { what: 'refresh', at: Date.now(), ok: true };
      await this.readAccount();
      return;
    }
    if (this.storedSession) {
      let outcome: 'renewed' | 'gone';
      try {
        outcome = await this.refreshStoredSession();
      } catch (error) {
        this.accessToken = null;
        const message = error instanceof Error ? error.message : String(error);
        this.lastAttempt = { what: 'refresh', at: Date.now(), ok: false, error: message };
        logError(message);
        throw error;
      }
      if (outcome === 'renewed') {
        this.lastAttempt = { what: 'refresh', at: Date.now(), ok: true };
        await this.readAccount();
        return;
      }
      logInfo('The stored session is gone, signing in again');
      this.storedSession = null;
      this.activeMethod = null;
      this.accessToken = null;
      this.refreshToken = null;
    }
    if (this.refreshToken) {
      logInfo('Refreshing tokens...');
      const answer = await this.sendRefresh(this.refreshToken);
      if (answer.success) {
        this.accessToken = answer.data.accessToken;
        this.refreshToken = answer.data.refreshToken;
        this.lastAttempt = { what: 'refresh', at: Date.now(), ok: true };
        logInfo('Tokens refreshed successfully');
        await this.readAccount();
        return;
      }
      logInfo(`${answer.error}; signing in again`);
      this.refreshToken = null;
    }

    const result = await this.authenticate();
    if (!result.success) {
      this.accessToken = null;
      throw new AuthError(result.error, result.status, result.kind === 'setup' ? 'setup' : 'auth');
    }
  }

  /** Run one refresh at a time; concurrent callers wait for it, each until its own signal aborts. */
  private async refreshOnce(signal?: AbortSignal): Promise<void> {
    if (!this.refreshMutex) {
      this.refreshMutex = this.refreshTokens().finally(() => {
        this.refreshMutex = null;
      });
    }
    await untilAborted(this.refreshMutex, signal);
  }

  /**
   * Ensure we have a valid, non-expired access token.
   */
  private async ensureAuthenticated(signal?: AbortSignal): Promise<void> {
    if (!isTokenExpired(this.accessToken)) return;
    await this.refreshOnce(signal);
  }

  // -------------------------------------------------------------------------
  // HTTP Methods
  // -------------------------------------------------------------------------

  /**
   * Build the full URL for an API path (with optional query parameters).
   * Relative paths are resolved under `/api/v1/`.
   */
  buildUrl(path: string, params?: QueryParams): string {
    if (/(^|\/)(?:\.|%2e){1,2}(\/|$)/i.test(path) || path.includes('?') || path.includes('#')) {
      throw new Error(`Refusing to request the path "${path}"`);
    }
    const fullPath = path.startsWith('/')
      ? `${this.config.baseUrl}${path}`
      : `${this.config.baseUrl}${API_BASE_PATH}/${path}`;

    if (!params) return fullPath;

    const searchParams = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value === undefined || value === null) continue;
      if (Array.isArray(value)) {
        for (const item of value) searchParams.append(key, String(item));
      } else {
        searchParams.append(key, String(value));
      }
    }
    const qs = searchParams.toString();
    return qs ? `${fullPath}?${qs}` : fullPath;
  }

  /** Combine the caller's signal with a timeout. */
  private withTimeout(signal: AbortSignal | undefined, timeoutMs: number = this.config.timeoutMs): AbortSignal {
    const timeout = AbortSignal.timeout(timeoutMs);
    return signal ? AbortSignal.any([signal, timeout]) : timeout;
  }

  private authHeaders(extra: Record<string, string>): Record<string, string> {
    return this.headers({
      ...extra,
      ...(this.accessToken ? { Authorization: `Bearer ${this.accessToken}` } : {}),
    });
  }

  /** Map a thrown error to a failed ApiResponse. */
  private failure<T>(err: unknown, method: string, path: string, signal?: AbortSignal): ApiResponse<T> {
    if (err instanceof AuthError) {
      return { success: false, error: err.message, isError: true, kind: err.kind, ...(err.status ? { status: err.status } : {}) };
    }
    const name = err instanceof Error ? err.name : '';
    // Signing in, renewing and signing out change no item the user could read again.
    const write = method !== 'GET' && !path.startsWith('auth/');
    const unknownState = write
      ? ' Grimmory may already have applied the change: read the item again before retrying.'
      : '';
    if (signal?.aborted || name === 'AbortError') {
      return { success: false, error: `Request ${method} ${path} was cancelled.${unknownState}`, isError: true, kind: 'aborted' };
    }
    if (name === 'TimeoutError') {
      return {
        success: false,
        error: `Grimmory did not answer ${method} ${path} in time.${unknownState}`,
        isError: true,
        kind: 'timeout',
      };
    }
    const cause = (err as { cause?: { code?: unknown } } | undefined)?.cause?.code;
    const message = `${err instanceof Error ? err.message : String(err)}${typeof cause === 'string' ? ` (${cause})` : ''}`;
    logError(`Request ${method} ${path} failed: ${message}`);
    // Only these mean that the request cannot have reached Grimmory.
    const notSent = typeof cause === 'string' && ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN'].includes(cause);
    return {
      success: false,
      error: `Could not reach Grimmory at ${this.config.baseUrl}: ${message}.${notSent ? '' : unknownState}`,
      isError: true,
      kind: 'network',
    };
  }

  /**
   * A 2xx answer whose body could not be read: Grimmory has answered, so a
   * change was most likely made.
   */
  private brokenAnswer<T>(err: unknown, status: number, method: string, path: string, signal?: AbortSignal): ApiResponse<T> {
    const name = err instanceof Error ? err.name : '';
    const kind = signal?.aborted || name === 'AbortError' ? 'aborted' : name === 'TimeoutError' ? 'timeout' : 'network';
    const reason =
      kind === 'aborted'
        ? 'the request was cancelled'
        : kind === 'timeout'
          ? 'the time ran out'
          : `the connection broke off (${err instanceof Error ? err.message : String(err)})`;
    const applied = method === 'GET' ? '' : ' The change was most likely made: read the item again before retrying.';
    const error = `Grimmory answered ${method} ${path} with ${status}, but ${reason} before the answer was read.${applied}`;
    logError(error);
    return { success: false, error, isError: true, kind, status };
  }

  /** Read a non-2xx response into a failed ApiResponse. */
  private async httpFailure<T>(response: Response, method: string, path: string): Promise<ApiResponse<T>> {
    const text = await response.text().catch(() => '');
    const detail = isHtml(response.headers.get('content-type'), text) ? '' : describeErrorBody(text);
    const hint = STATUS_HINTS[response.status];
    const parts = [`Grimmory answered ${method} ${path} with ${response.status}`];
    if (detail) parts.push(`: ${detail}`);
    let message = parts.join('');
    if (hint && !(detail && response.status === 404)) message += `${/[.!?]$/.test(message) ? '' : '.'} ${hint}`;
    logError(message);
    return { success: false, error: message, isError: true, kind: 'http', status: response.status };
  }

  /**
   * Send a request with the session's access token. On a 401 the client
   * refreshes the session once and sends the request again. `init` is called
   * for each attempt, so the second one carries the new token.
   */
  private async sendWithSession(url: string, init: () => RequestInit, signal?: AbortSignal): Promise<Response> {
    await this.ensureAuthenticated(signal);
    const token = this.accessToken;
    const response = await fetch(url, init());
    if (response.status !== 401) return response;
    logInfo('Received 401, refreshing the session and retrying once');
    await response.body?.cancel().catch(() => undefined);
    // Another request may have renewed the session meanwhile: only the token this request sent is dropped.
    if (this.accessToken === token) {
      this.accessToken = null;
      await this.refreshOnce(signal);
    }
    return fetch(url, init());
  }

  /**
   * Execute an authenticated HTTP request with automatic token management.
   * If a 401 is received, the client refreshes the tokens once and retries.
   */
  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
    params?: QueryParams,
    options: RequestOptions = {},
  ): Promise<ApiResponse<T>> {
    const { signal } = options;
    try {
      const url = this.buildUrl(path, params);
      const response = await this.sendWithSession(
        url,
        () => ({
          method,
          headers: this.authHeaders({
            Accept: 'application/json',
            ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          }),
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
          signal: this.withTimeout(signal, options.timeoutMs),
        }),
        signal,
      );

      if (!response.ok) {
        // An admin may have taken a permission away since the last read.
        if (response.status === 403 && Date.now() - this.accountReadAt >= ACCOUNT_REREAD_MS) await this.readAccount();
        return this.httpFailure<T>(response, method, path);
      }

      let text: string;
      try {
        text = await response.text();
      } catch (err) {
        return this.brokenAnswer<T>(err, response.status, method, path, signal);
      }
      if (response.status === 204 || text.trim() === '') {
        return { success: true, data: undefined as T, status: response.status };
      }
      if (isHtml(response.headers.get('content-type'), text)) {
        const message =
          `Grimmory answered ${method} ${path} with its web page instead of data: ` +
          `this route most likely does not exist on this Grimmory version ` +
          `(this server is tested with Grimmory ${TESTED_GRIMMORY}).`;
        logError(message);
        return { success: false, error: message, isError: true, kind: 'html', status: response.status };
      }
      let data: T;
      try {
        data = JSON.parse(text) as T;
      } catch {
        return {
          success: false,
          error: `Grimmory answered ${method} ${path} with something that is not JSON.`,
          isError: true,
          kind: 'parse',
          status: response.status,
        };
      }
      if (isCancelledBody(data)) {
        return {
          success: false,
          error: `Grimmory reports that ${method} ${path} was cancelled. Read the item again before retrying.`,
          isError: true,
          kind: 'http',
          status: response.status,
        };
      }
      return { success: true, data, status: response.status };
    } catch (err) {
      return this.failure<T>(err, method, path, signal);
    }
  }

  /** Perform an authenticated GET request. */
  async get<T>(path: string, params?: QueryParams, options?: RequestOptions): Promise<ApiResponse<T>> {
    return this.request<T>('GET', path, undefined, params, options);
  }

  /** Perform an authenticated POST request. */
  async post<T>(path: string, body?: unknown, options?: RequestOptions): Promise<ApiResponse<T>> {
    return this.request<T>('POST', path, body, options?.params, options);
  }

  /** Perform an authenticated PUT request. */
  async put<T>(path: string, body?: unknown, options?: RequestOptions): Promise<ApiResponse<T>> {
    return this.request<T>('PUT', path, body, options?.params, options);
  }

  /** Perform an authenticated DELETE request. */
  async delete<T>(path: string, body?: unknown, options?: RequestOptions): Promise<ApiResponse<T>> {
    return this.request<T>('DELETE', path, body, options?.params, options);
  }

  /**
   * Download a file Grimmory serves, such as an author's thumbnail, as bytes.
   * Answers with `data: null` when Grimmory has no such file (404).
   */
  async getFile(path: string, options: RequestOptions = {}): Promise<ApiResponse<Uint8Array | null>> {
    const { signal } = options;
    try {
      const url = this.buildUrl(path, options.params);
      const response = await this.sendWithSession(
        url,
        () => ({
          method: 'GET',
          headers: this.authHeaders({ Accept: '*/*' }),
          signal: this.withTimeout(signal, options.timeoutMs),
        }),
        signal,
      );
      if (response.status === 404) {
        await response.body?.cancel().catch(() => undefined);
        return { success: true, data: null, status: 404 };
      }
      if (!response.ok) return this.httpFailure(response, 'GET', path);
      if (isHtml(response.headers.get('content-type'), '')) {
        await response.body?.cancel().catch(() => undefined);
        return {
          success: false,
          error:
            `Grimmory answered GET ${path} with its web page instead of a file: this route most likely does not ` +
            `exist on this Grimmory version (this server is tested with Grimmory ${TESTED_GRIMMORY}).`,
          isError: true,
          kind: 'html',
          status: response.status,
        };
      }
      try {
        return { success: true, data: new Uint8Array(await response.arrayBuffer()), status: response.status };
      } catch (err) {
        return this.brokenAnswer<Uint8Array | null>(err, response.status, 'GET', path, signal);
      }
    } catch (err) {
      return this.failure<Uint8Array | null>(err, 'GET', path, signal);
    }
  }

  // -----------------------------------------------------------------------
  // Server-sent event streams, read to the end
  // -----------------------------------------------------------------------

  /**
   * Perform an authenticated GET request against an event stream and collect
   * every event. Uses the long timeout unless `options.timeoutMs` is set.
   */
  async sseGet<T>(path: string, params?: QueryParams, options?: SseRequestOptions<T>): Promise<ApiResponse<SseResult<T>>> {
    return this.sseRequest<T>('GET', path, undefined, params, options);
  }

  /**
   * Perform an authenticated POST request against an event stream and collect
   * every event. Uses the long timeout unless `options.timeoutMs` is set.
   */
  async ssePost<T>(path: string, body: unknown, options?: SseRequestOptions<T>): Promise<ApiResponse<SseResult<T>>> {
    return this.sseRequest<T>('POST', path, body, options?.params, options);
  }

  private async sseRequest<T>(
    method: string,
    path: string,
    body: unknown,
    params: QueryParams | undefined,
    options: SseRequestOptions<T> = {},
  ): Promise<ApiResponse<SseResult<T>>> {
    const { signal } = options;
    const timeoutMs = options.timeoutMs ?? this.config.longTimeoutMs;
    const timeout = AbortSignal.timeout(timeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;

    try {
      const url = this.buildUrl(path, params);
      const response = await this.sendWithSession(
        url,
        () => ({
          method,
          headers: this.authHeaders({
            Accept: 'text/event-stream',
            ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          }),
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
          signal: combined,
        }),
        signal,
      );

      if (!response.ok) {
        return this.httpFailure<SseResult<T>>(response, method, path);
      }

      const contentType = response.headers.get('content-type') ?? '';
      if (!contentType.toLowerCase().includes('text/event-stream')) {
        const text = await response.text().catch(() => '');
        const html = isHtml(contentType, text);
        return {
          success: false,
          error: html
            ? `Grimmory answered ${method} ${path} with its web page instead of an event stream: this route most likely does not exist on this Grimmory version (this server is tested with Grimmory ${TESTED_GRIMMORY}).`
            : `Grimmory answered ${method} ${path} with "${contentType || 'no content type'}" instead of an event stream.`,
          isError: true,
          kind: html ? 'html' : 'parse',
          status: response.status,
        };
      }

      const result = await readEventStream<T>(response, combined, options.onEvent);
      if (!result.complete && !result.endedBy) {
        result.endedBy = signal?.aborted ? 'aborted' : 'timeout';
      }
      return { success: true, data: result, status: response.status };
    } catch (err) {
      return this.failure<SseResult<T>>(err, method, path, signal);
    }
  }
}

/** Wait for `promise`, or reject with the signal's reason once `signal` aborts. */
function untilAborted<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

/**
 * Read a server-sent event stream until it ends or `signal` aborts.
 *
 * Events are separated by blank lines; the `data:` lines of one event are
 * joined with newlines and parsed as JSON. A last event without a trailing
 * blank line is kept, as Grimmory's own web app does.
 */
export async function readEventStream<T>(
  response: Response,
  signal?: AbortSignal,
  onEvent?: (event: T) => void,
): Promise<SseResult<T>> {
  const result: SseResult<T> = { events: [], complete: true, malformed: 0 };
  // fetch's body yields bytes; Node's types leave the chunk type open.
  const reader = (response.body as ReadableStream<Uint8Array> | null)?.getReader();
  if (!reader) return result;

  const decoder = new TextDecoder();
  let buffer = '';
  let dataLines: string[] = [];

  const dispatch = () => {
    if (dataLines.length === 0) return;
    const payload = dataLines.join('\n');
    dataLines = [];
    if (payload.trim() === '') return;
    let event: T;
    try {
      event = JSON.parse(payload) as T;
    } catch {
      result.malformed += 1;
      return;
    }
    result.events.push(event);
    onEvent?.(event);
  };

  const handleLine = (rawLine: string) => {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (line === '') {
      dispatch();
      return;
    }
    if (line.startsWith(':')) return; // comment
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'data') dataLines.push(value);
  };

  // Cancelling the reader ends a pending read, even on a stream that would stay open.
  const onAbort = () => {
    reader.cancel().catch(() => undefined);
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    while (true) {
      if (signal?.aborted) {
        result.complete = false;
        break;
      }
      const { done, value } = await reader.read();
      if (done) {
        if (signal?.aborted) result.complete = false;
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) handleLine(line);
    }
  } catch (err) {
    const name = err instanceof Error ? err.name : '';
    result.complete = false;
    // A broken connection keeps the events received so far.
    if (!(name === 'AbortError' || name === 'TimeoutError' || signal?.aborted)) {
      result.endedBy = 'error';
      logError(`Event stream broke off: ${err instanceof Error ? err.message : String(err)}`);
    }
  } finally {
    signal?.removeEventListener('abort', onAbort);
    reader.releaseLock?.();
  }

  if (result.complete) {
    buffer += decoder.decode();
    if (buffer !== '') handleLine(buffer);
  }
  dispatch();
  return result;
}
