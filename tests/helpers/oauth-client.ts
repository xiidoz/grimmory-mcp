// ============================================================================
// An OAuth client and a browser for the tests of `grimmory-mcp http` with OAuth: the SDK's client signs in, and the
// tests do in the browser's place what a person does on the sign-in page.
// ============================================================================

import {
  Client,
  StreamableHTTPClientTransport,
  UnauthorizedError,
  type OAuthClientMetadata,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
  type StoredOAuthClientInformation,
  type StoredOAuthTokens,
} from "@modelcontextprotocol/client";
import { expect } from "vitest";

/** Node's own fetch, taken before any test stubs the global one with a fake Grimmory. */
const realFetch = globalThis.fetch;
/** Where the client wants the browser back; nothing listens there, the tests read the address. */
export const REDIRECT = "http://127.0.0.1:1/callback";
const MODERN = "2026-07-28";

export const CLIENT_METADATA: OAuthClientMetadata = {
  client_name: "Registered Client",
  redirect_uris: [REDIRECT],
  grant_types: ["authorization_code", "refresh_token"],
  response_types: ["code"],
  token_endpoint_auth_method: "none",
};

/** An OAuth client for the SDK, which keeps everything in memory. */
export class TestProvider implements OAuthClientProvider {
  info: StoredOAuthClientInformation | undefined;
  saved: StoredOAuthTokens | undefined;
  verifier: string | undefined;
  authorizationUrl: URL | undefined;
  discovery: OAuthDiscoveryState | undefined;

  /** With a client ID, the client uses it, such as the address of its metadata document; without, it registers. */
  constructor(
    private readonly metadata: OAuthClientMetadata = CLIENT_METADATA,
    clientId?: string,
  ) {
    if (clientId) this.info = { client_id: clientId };
  }

  get redirectUrl() {
    return REDIRECT;
  }
  get clientMetadata() {
    return this.metadata;
  }
  clientInformation() {
    return this.info;
  }
  saveClientInformation(info: StoredOAuthClientInformation) {
    this.info = info;
  }
  tokens() {
    return this.saved;
  }
  saveTokens(tokens: StoredOAuthTokens) {
    this.saved = tokens;
  }
  redirectToAuthorization(url: URL) {
    this.authorizationUrl = url;
  }
  saveCodeVerifier(verifier: string) {
    this.verifier = verifier;
  }
  codeVerifier() {
    return this.verifier!;
  }
  saveDiscoveryState(state: OAuthDiscoveryState) {
    this.discovery = state;
  }
  discoveryState() {
    return this.discovery;
  }
}

export interface Page {
  status: number;
  headers: Headers;
  html: string;
}

/** What a browser gets for an address, without following redirects. */
export async function browse(url: string | URL, init: RequestInit = {}): Promise<Page> {
  const answer = await realFetch(url, { redirect: "manual", ...init });
  return { status: answer.status, headers: answer.headers, html: await answer.text() };
}

/** The value of a hidden field of the page's form. */
export function field(html: string, name: string): string {
  const match = new RegExp(`name="${name}" value="([^"]*)"`).exec(html);
  if (!match) throw new Error(`The page has no field ${name}:\n${html}`);
  return match[1]!;
}

export interface SignIn {
  username: string;
  password: string;
  /** The button: read, read-write or deny. Default read-write. */
  access?: string;
}

const REFERRER_POLICIES = new Set([
  "no-referrer",
  "no-referrer-when-downgrade",
  "same-origin",
  "origin",
  "strict-origin",
  "origin-when-cross-origin",
  "strict-origin-when-cross-origin",
  "unsafe-url",
]);

/**
 * The Origin header that a browser sends with a form that a page at `page` posts to `target`: the page's origin, or
 * "null" where the page's Referrer-Policy hides it (the Fetch standard, "append a request Origin header").
 */
function formOrigin(page: URL, target: URL, referrerPolicy: string | null): string {
  const policy =
    (referrerPolicy ?? "")
      .split(",")
      .map((token) => token.trim().toLowerCase())
      .filter((token) => REFERRER_POLICIES.has(token))
      .at(-1) ?? "strict-origin-when-cross-origin";
  const downgrade = page.protocol === "https:" && target.protocol !== "https:";
  switch (policy) {
    case "no-referrer":
      return "null";
    case "same-origin":
      return page.origin === target.origin ? page.origin : "null";
    case "no-referrer-when-downgrade":
    case "strict-origin":
    case "strict-origin-when-cross-origin":
      return downgrade ? "null" : page.origin;
    default:
      return page.origin;
  }
}

/**
 * Opens the sign-in page at `authorizationUrl` and sends one of its forms, with these fields, as a browser does: with
 * the page's cookie, and the Origin header that the page's Referrer-Policy lets the browser send, unless `origin` says
 * otherwise. The answer to the form, and the cookie.
 */
async function sendForm(
  authorizationUrl: string | URL,
  fields: Record<string, string>,
  options: { origin?: string } = {},
): Promise<{ answer: Page; cookie: string }> {
  const page = await browse(authorizationUrl);
  expect(page.status, page.html).toBe(200);
  const cookie = page.headers.get("set-cookie")!.split(";")[0]!;
  const body = new URLSearchParams({ request: field(page.html, "request"), csrf: field(page.html, "csrf"), ...fields });
  const target = new URL("authorize", authorizationUrl);
  const answer = await browse(target, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Cookie: cookie,
      Origin: options.origin ?? formOrigin(new URL(authorizationUrl), target, page.headers.get("referrer-policy")),
    },
    body: body.toString(),
  });
  return { answer, cookie };
}

/** Signs in on the page with a Grimmory password, as a browser does (see sendForm). The answer to the form. */
export async function signInOnPage(authorizationUrl: string | URL, signIn: SignIn, options: { origin?: string } = {}): Promise<Page> {
  const fields = { username: signIn.username, password: signIn.password, access: signIn.access ?? "read-write" };
  return (await sendForm(authorizationUrl, fields, options)).answer;
}

/** Sends the page's form for single sign-on, as a browser does: the answer, which sends the browser to the provider. */
export function startSsoOnPage(authorizationUrl: string | URL, access = "read-write"): Promise<{ answer: Page; cookie: string }> {
  return sendForm(authorizationUrl, { method: "sso", access });
}

/** What a person does at the provider: signs in there, and gets the address the provider sends the browser back to. */
export type AtProvider = (providerAddress: URL) => Promise<string>;

/**
 * Signs in on the page with single sign-on, as a browser does: sends the page's form for it, lets `atProvider` do
 * what a person does at the provider, and goes to the address the provider sends the browser back to, with the page's
 * cookie, or `cookie` in its place. The server's answer there.
 */
export async function signInWithSsoOnPage(
  authorizationUrl: string | URL,
  atProvider: AtProvider,
  options: { access?: string; cookie?: string } = {},
): Promise<Page> {
  const started = await startSsoOnPage(authorizationUrl, options.access);
  const back = await atProvider(location(started.answer));
  return browse(back, { headers: { Cookie: options.cookie ?? started.cookie } });
}

/** Where a page sends the browser. */
export function location(page: Page): URL {
  expect(page.status, page.html).toBe(303);
  return new URL(page.headers.get("location")!);
}

function transport(mcpUrl: string, provider: TestProvider): StreamableHTTPClientTransport {
  return new StreamableHTTPClientTransport(new URL(mcpUrl), { fetch: realFetch, authProvider: provider });
}

/** Connects a client of 2026-07-28 that has its tokens already. */
export async function connectClient(mcpUrl: string, provider: TestProvider): Promise<Client> {
  const client = new Client({ name: "test-client", version: "0.0.1" }, { versionNegotiation: { mode: { pin: MODERN } } });
  await client.connect(transport(mcpUrl, provider));
  return client;
}

/**
 * Lets the SDK's client sign in as a person would, on the page, and connects it: with a password, or as `onPage` does
 * on the page at the address it gets, such as signing in with single sign-on.
 */
export async function authorizeClient(mcpUrl: string, provider: TestProvider, signIn: SignIn | ((authorizationUrl: URL) => Promise<Page>)): Promise<Client> {
  const first = transport(mcpUrl, provider);
  const client = new Client({ name: "test-client", version: "0.0.1" }, { versionNegotiation: { mode: { pin: MODERN } } });
  await expect(client.connect(first)).rejects.toBeInstanceOf(UnauthorizedError);
  const page = typeof signIn === "function" ? await signIn(provider.authorizationUrl!) : await signInOnPage(provider.authorizationUrl!, signIn);
  const back = location(page);
  await first.finishAuth(back.searchParams);
  return connectClient(mcpUrl, provider);
}

/** Exchanges a refresh token at the server's token endpoint. */
export async function refresh(publicUrl: string, clientId: string, refreshToken: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const answer = await realFetch(`${publicUrl}/mcp/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken, client_id: clientId }).toString(),
  });
  return { status: answer.status, body: (await answer.json()) as Record<string, unknown> };
}

/** Whether an access token still gets into /mcp. */
export async function admitted(publicUrl: string, accessToken: string): Promise<boolean> {
  const answer = await realFetch(`${publicUrl}/mcp`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "Mcp-Method": "server/discover",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "server/discover", params: {} }),
  });
  await answer.text();
  return answer.status !== 401;
}
