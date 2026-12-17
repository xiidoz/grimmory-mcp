// ============================================================================
// Grimmory MCP Server — API Client with JWT Authentication
// ============================================================================

import {
  API_BASE_PATH,
  DEFAULT_LONG_TIMEOUT_MS,
  DEFAULT_TIMEOUT_MS,
  MAX_TIMEOUT_MS,
  SIGN_IN_RETRY_MS,
  TESTED_GRIMMORY_VERSION,
} from '../constants.js';
import type { AuthResponse, ErrorBody } from '../types.js';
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
  | 'network'; // fetch itself failed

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

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

const ENV_URL = 'GRIMMORY_URL';
const ENV_USERNAME = 'GRIMMORY_USERNAME';
const ENV_EMAIL = 'GRIMMORY_EMAIL';
const ENV_PASSWORD = 'GRIMMORY_PASSWORD';
const ENV_TIMEOUT = 'GRIMMORY_TIMEOUT_MS';
const ENV_LONG_TIMEOUT = 'GRIMMORY_LONG_TIMEOUT_MS';

export interface GrimmoryClientConfig {
  /** Base URL of Grimmory, without `/api/v1`. */
  baseUrl: string;
  /** Grimmory username (not the e-mail address). */
  username: string;
  password: string;
  /** Timeout of one ordinary request in milliseconds. */
  timeoutMs: number;
  /** Timeout of event streams and other long requests in milliseconds. */
  longTimeoutMs: number;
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

/**
 * Read the client configuration from environment variables.
 *
 * `GRIMMORY_USERNAME` is the Grimmory username. `GRIMMORY_EMAIL` is accepted
 * as a deprecated alias: Grimmory signs in by username only.
 */
export function readClientConfig(env: NodeJS.ProcessEnv = process.env): GrimmoryClientConfig {
  const url = env[ENV_URL];
  const username = env[ENV_USERNAME]?.trim() || undefined;
  const email = env[ENV_EMAIL]?.trim() || undefined;
  const password = env[ENV_PASSWORD];

  const missing: string[] = [];
  if (!url) missing.push(ENV_URL);
  if (!username && !email) missing.push(ENV_USERNAME);
  if (!password) missing.push(ENV_PASSWORD);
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
    username: (username ?? email)!,
    password: password!,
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

interface DecodedToken {
  exp: number;
  [key: string]: unknown;
}

/**
 * Decode the payload of a JWT without verifying the signature.
 * Returns null if the token is malformed.
 */
function decodeJWTPayload(token: string): DecodedToken | null {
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
function describeErrorBody(text: string): string {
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

class AuthError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = 'AuthError';
  }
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

  constructor(config?: Partial<GrimmoryClientConfig>) {
    const base = config?.baseUrl && config.username && config.password
      ? {
          timeoutMs: DEFAULT_TIMEOUT_MS,
          longTimeoutMs: DEFAULT_LONG_TIMEOUT_MS,
          ...config,
          baseUrl: normaliseBaseUrl(config.baseUrl),
        } as GrimmoryClientConfig
      : { ...readClientConfig(), ...config };
    this.config = base;
    logInfo(`Client configured for ${this.config.baseUrl}`);
  }

  // -------------------------------------------------------------------------
  // Authentication
  // -------------------------------------------------------------------------

  /**
   * Sign in with the username and password. Stores both tokens in memory.
   */
  async authenticate(signal?: AbortSignal): Promise<ApiResponse<void>> {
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

    const url = `${this.config.baseUrl}${API_BASE_PATH}/auth/login`;
    logInfo(`Signing in to Grimmory as "${this.config.username}"...`);

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ username: this.config.username, password: this.config.password }),
        signal: this.withTimeout(signal),
      });
    } catch (err) {
      return this.failure(err, 'POST', 'auth/login');
    }

    const text = await response.text().catch(() => '');
    if (!response.ok) {
      let message = `Sign-in failed (${response.status}): ${describeErrorBody(text) || response.statusText}`;
      if (!/[.!?]$/.test(message)) message += '.';
      if (response.status === 401 && this.config.username.includes('@')) {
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

    let data: AuthResponse;
    try {
      data = JSON.parse(text) as AuthResponse;
    } catch {
      return {
        success: false,
        error: isHtml(response.headers.get('content-type'), text)
          ? `Sign-in failed: ${this.config.baseUrl} answered with a web page, not Grimmory's API. Check GRIMMORY_URL.`
          : 'Sign-in failed: Grimmory sent an unreadable answer.',
        isError: true,
        kind: 'auth',
        status: response.status,
      };
    }
    if (!data?.accessToken) {
      return { success: false, error: 'Sign-in failed: Grimmory sent no access token.', isError: true, kind: 'auth', status: response.status };
    }
    this.accessToken = data.accessToken;
    this.refreshToken = data.refreshToken ?? null;
    this.refusedSignIn = null;
    logInfo('Signed in successfully');
    return { success: true, data: undefined, status: response.status };
  }

  /**
   * Refresh tokens using the stored refresh token, or sign in again.
   * Throws an AuthError when neither works. It takes no caller's signal:
   * other requests may be waiting for the same refresh.
   */
  private async refreshTokens(): Promise<void> {
    if (this.refreshToken) {
      const url = `${this.config.baseUrl}${API_BASE_PATH}/auth/refresh`;
      logInfo('Refreshing tokens...');
      try {
        const response = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ refreshToken: this.refreshToken }),
          signal: this.withTimeout(undefined),
        });
        if (response.ok) {
          const data = (await response.json()) as AuthResponse;
          if (data?.accessToken) {
            this.accessToken = data.accessToken;
            this.refreshToken = data.refreshToken ?? null;
            logInfo('Tokens refreshed successfully');
            return;
          }
        }
        logInfo(`Token refresh failed (${response.status}), signing in again`);
      } catch (err) {
        logError(`Token refresh error: ${err instanceof Error ? err.message : String(err)}`);
      }
      this.refreshToken = null;
    }

    const result = await this.authenticate();
    if (!result.success) {
      this.accessToken = null;
      throw new AuthError(result.error, result.status);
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
    return {
      ...extra,
      ...(this.accessToken ? { Authorization: `Bearer ${this.accessToken}` } : {}),
    };
  }

  /** Map a thrown error to a failed ApiResponse. */
  private failure<T>(err: unknown, method: string, path: string, signal?: AbortSignal): ApiResponse<T> {
    if (err instanceof AuthError) {
      return { success: false, error: err.message, isError: true, kind: 'auth', ...(err.status ? { status: err.status } : {}) };
    }
    const name = err instanceof Error ? err.name : '';
    const write = method !== 'GET';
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
          `(this server is tested with Grimmory v${TESTED_GRIMMORY_VERSION}).`;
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
            `exist on this Grimmory version (this server is tested with Grimmory v${TESTED_GRIMMORY_VERSION}).`,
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
  async sseGet<T>(path: string, params?: QueryParams, options?: RequestOptions): Promise<ApiResponse<SseResult<T>>> {
    return this.sseRequest<T>('GET', path, undefined, params, options);
  }

  /**
   * Perform an authenticated POST request against an event stream and collect
   * every event. Uses the long timeout unless `options.timeoutMs` is set.
   */
  async ssePost<T>(path: string, body: unknown, options?: RequestOptions): Promise<ApiResponse<SseResult<T>>> {
    return this.sseRequest<T>('POST', path, body, options?.params, options);
  }

  private async sseRequest<T>(
    method: string,
    path: string,
    body: unknown,
    params: QueryParams | undefined,
    options: RequestOptions = {},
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
            ? `Grimmory answered ${method} ${path} with its web page instead of an event stream: this route most likely does not exist on this Grimmory version (tested with v${TESTED_GRIMMORY_VERSION}).`
            : `Grimmory answered ${method} ${path} with "${contentType || 'no content type'}" instead of an event stream.`,
          isError: true,
          kind: html ? 'html' : 'parse',
          status: response.status,
        };
      }

      const result = await readEventStream<T>(response, combined);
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
export async function readEventStream<T>(response: Response, signal?: AbortSignal): Promise<SseResult<T>> {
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
    try {
      result.events.push(JSON.parse(payload) as T);
    } catch {
      result.malformed += 1;
    }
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
