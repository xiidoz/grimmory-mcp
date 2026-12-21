/**
 * Grants: one OAuth client's access to one Grimmory account, with tokens of the server's own. The server gives
 * clients random 256-bit tokens and keeps only their SHA-256 hashes; each grant holds a Grimmory session of its own,
 * which no client ever sees. An access token lasts an hour. A refresh token works once and lasts 30 days, but never
 * longer than the Grimmory session it rests on; each use renews that session too, and a second use ends the grant.
 * When Grimmory refuses to renew a grant's session, as after the account signed out everywhere, the grant ends.
 */

import { createHash, randomBytes } from 'node:crypto';
import {
  AuthError,
  decodeJWTPayload,
  type ApiResponse,
  type GrantStatus,
  type HeldSession,
  type SessionTokens,
} from '../services/grimmory-client.js';
import type { Access, ClientAuthMethod, GrantFile, GrantStore, StoredClient, StoredGrant } from '../services/grant-store.js';
import { logError, logInfo } from '../utils.js';

export const ACCESS_TOKEN_TTL_MS = 60 * 60_000;
export const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60_000;
/** How many refresh tokens used before a grant remembers, to end it at a second use. */
const USED_REFRESH_TOKENS = 20;
/** How often the time a grant was last used is written to the file. */
const LAST_USED_WRITE_MS = 60 * 60_000;
/** Registered clients the server keeps at most, and how long it keeps one that has no grant. */
export const MAX_CLIENTS = 1_000;
const CLIENT_WITHOUT_GRANT_MS = 24 * 60 * 60_000;

/** A new random token of 256 bits. */
export function newSecret(): string {
  return randomBytes(32).toString('base64url');
}

/** The hash the server keeps of one of its tokens. */
export function hashSecret(secret: string): string {
  return createHash('sha256').update(secret).digest('base64url');
}

/** The tokens a client gets. */
export interface IssuedTokens {
  accessToken: string;
  refreshToken: string;
  /** Seconds the access token lasts. */
  expiresIn: number;
}

/** What a sign-in on the page settles: who signed in, for which client, with which access. */
export interface GrantDraft {
  client: StoredGrant['client'];
  username: string;
  access: Access;
  signedInWith: StoredGrant['signedInWith'];
  grimmory: SessionTokens;
}

/** Why a refresh token was refused, as the token endpoint says it. */
export type RefreshRefusal = { refused: string };

const iso = (ms: number) => new Date(ms).toISOString();
const later = (time: string) => Date.parse(time) > Date.now();

/** When Grimmory's refresh token ends, in ms; 30 days from now when it does not say. */
function grimmoryRefreshEnd(tokens: SessionTokens): number {
  const exp = decodeJWTPayload(tokens.refreshToken)?.exp;
  return typeof exp === 'number' ? exp * 1000 : Date.now() + REFRESH_TOKEN_TTL_MS;
}

/** A grant's client, as the sign-in status and the grants command name it. */
export function describeClient(client: StoredGrant['client']): string {
  if (client.source === 'registered') return `${client.name} (named itself when it registered)`;
  let host: string;
  try {
    host = new URL(client.id).host;
  } catch {
    host = client.id;
  }
  return `${client.name} (from ${host})`;
}

export class Grants {
  /** One renewal of a grant's Grimmory session at a time. */
  private readonly renewing = new Map<string, Promise<SessionTokens>>();
  /** One refresh of a grant's tokens at a time. */
  private readonly refreshing = new Map<string, Promise<unknown>>();
  /** Called when a grant ends, with its ID. */
  onEnded: (id: string) => void = () => undefined;

  constructor(
    readonly store: GrantStore,
    /** Grimmory's address: grants for another one are not used. */
    readonly url: string,
  ) {}

  /** The grant that `accessToken` belongs to, if it is valid. */
  async verify(accessToken: string): Promise<StoredGrant | undefined> {
    const hash = hashSecret(accessToken);
    const { grants } = await this.store.read();
    const grant = grants.find(
      (candidate) => candidate.url === this.url && candidate.accessTokens.some((token) => token.hash === hash && later(token.expires)),
    );
    if (grant && Date.now() - Date.parse(grant.lastUsed) > LAST_USED_WRITE_MS) {
      this.store
        .update((content) => {
          const stored = content.grants.find((candidate) => candidate.id === grant.id);
          if (!stored) return { result: undefined };
          stored.lastUsed = iso(Date.now());
          return { content, result: undefined };
        })
        .catch((error: unknown) => logError(`The grants file: ${(error as Error).message}`));
    }
    return grant;
  }

  /** When an access token ends, in seconds since the epoch, for the SDK's bearer check. */
  static accessTokenExpiry(grant: StoredGrant, accessToken: string): number {
    const hash = hashSecret(accessToken);
    const token = grant.accessTokens.find((candidate) => candidate.hash === hash);
    return Math.floor(Date.parse(token?.expires ?? grant.refreshToken.expires) / 1000);
  }

  /** Start a grant for a code the client exchanged. */
  async create(draft: GrantDraft): Promise<{ grant: StoredGrant; tokens: IssuedTokens }> {
    const now = Date.now();
    const accessToken = newSecret();
    const refreshToken = newSecret();
    const grant: StoredGrant = {
      id: randomBytes(6).toString('hex'),
      client: draft.client,
      url: this.url,
      username: draft.username,
      access: draft.access,
      signedInWith: draft.signedInWith,
      grimmory: draft.grimmory,
      accessTokens: [{ hash: hashSecret(accessToken), expires: iso(now + ACCESS_TOKEN_TTL_MS) }],
      refreshToken: { hash: hashSecret(refreshToken), expires: iso(Math.min(now + REFRESH_TOKEN_TTL_MS, grimmoryRefreshEnd(draft.grimmory))) },
      usedRefreshTokens: [],
      created: iso(now),
      lastUsed: iso(now),
    };
    await this.store.update((content) => {
      content.grants.push(grant);
      return { content, result: undefined };
    });
    logInfo(`Started grant ${grant.id}: ${describeClient(grant.client)} for "${grant.username}", ${grant.access}.`);
    return { grant, tokens: { accessToken, refreshToken, expiresIn: ACCESS_TOKEN_TTL_MS / 1000 } };
  }

  /**
   * Exchange a refresh token of `clientId` for new tokens. It renews the grant's Grimmory session too, so that the
   * new refresh token can last as long as its own. A token used before ends the grant.
   */
  async refresh(refreshToken: string, clientId: string, send: (token: string) => Promise<ApiResponse<SessionTokens>>): Promise<IssuedTokens | RefreshRefusal> {
    const hash = hashSecret(refreshToken);
    const { grants } = await this.store.read();
    const grant = grants.find((candidate) => candidate.url === this.url && candidate.refreshToken.hash === hash);
    if (!grant) {
      const reused = grants.find((candidate) => candidate.usedRefreshTokens.includes(hash));
      if (reused) {
        await this.end(reused.id, 'its refresh token was used a second time');
        return { refused: 'This refresh token was used before, so the grant has ended. Sign in again.' };
      }
      return { refused: 'The refresh token is not valid. Sign in again.' };
    }
    if (grant.client.id !== clientId) return { refused: 'The refresh token was issued to another client.' };
    if (!later(grant.refreshToken.expires)) return { refused: 'The refresh token has expired. Sign in again.' };

    const previous = this.refreshing.get(grant.id);
    if (previous) await previous.catch(() => undefined);
    const work = this.rotate(grant.id, hash, send);
    this.refreshing.set(grant.id, work);
    try {
      return await work;
    } finally {
      if (this.refreshing.get(grant.id) === work) this.refreshing.delete(grant.id);
    }
  }

  private async rotate(id: string, hash: string, send: (token: string) => Promise<ApiResponse<SessionTokens>>): Promise<IssuedTokens | RefreshRefusal> {
    let grimmory: SessionTokens | undefined;
    try {
      grimmory = await this.renewGrimmory(id, send);
    } catch (error) {
      if (error instanceof AuthError && error.status === 401) return { refused: error.message };
      // Grimmory may be away for a moment: the session is renewed at the next use.
      logError((error as Error).message);
    }
    const accessToken = newSecret();
    const refreshToken = newSecret();
    return this.store.update<IssuedTokens | RefreshRefusal>((content) => {
      const grant = content.grants.find((candidate) => candidate.id === id);
      if (!grant) return { result: { refused: 'The grant has ended. Sign in again.' } };
      if (grant.refreshToken.hash !== hash) {
        // Another request used this refresh token in the meantime.
        content.grants = content.grants.filter((candidate) => candidate.id !== id);
        this.ended(grant, 'its refresh token was used a second time');
        return { content, result: { refused: 'This refresh token was used before, so the grant has ended. Sign in again.' } };
      }
      const now = Date.now();
      grant.usedRefreshTokens = [hash, ...grant.usedRefreshTokens].slice(0, USED_REFRESH_TOKENS);
      grant.accessTokens = [
        { hash: hashSecret(accessToken), expires: iso(now + ACCESS_TOKEN_TTL_MS) },
        ...grant.accessTokens.filter((token) => later(token.expires)),
      ].slice(0, 2);
      grant.refreshToken = {
        hash: hashSecret(refreshToken),
        expires: iso(Math.min(now + REFRESH_TOKEN_TTL_MS, grimmoryRefreshEnd(grimmory ?? grant.grimmory))),
      };
      grant.lastUsed = iso(now);
      return { content, result: { accessToken, refreshToken, expiresIn: ACCESS_TOKEN_TTL_MS / 1000 } };
    });
  }

  /**
   * Renew a grant's Grimmory session with `send`, and keep the new tokens. Grimmory accepts a refresh token only
   * from 2 minutes after it issued it: before then, the tokens stay as they are. When Grimmory refuses the refresh
   * token, the grant ends, and the refresh is never sent again.
   */
  renewGrimmory(id: string, send: (token: string) => Promise<ApiResponse<SessionTokens>>): Promise<SessionTokens> {
    const running = this.renewing.get(id);
    if (running) return running;
    const work = (async () => {
      const grant = (await this.store.read()).grants.find((candidate) => candidate.id === id);
      if (!grant) throw new AuthError('This sign-in has ended. Sign in again in the client.', 401);
      const notBefore = decodeJWTPayload(grant.grimmory.refreshToken)?.nbf;
      if (typeof notBefore === 'number' && notBefore * 1000 > Date.now()) return grant.grimmory;
      const answer = await send(grant.grimmory.refreshToken);
      const name = `The sign-in of ${describeClient(grant.client)} as "${grant.username}"`;
      if (!answer.success) {
        if (answer.status === 401) {
          await this.end(id, 'Grimmory refused to renew its session');
          throw new AuthError(
            `${name} has ended: Grimmory refused to renew its session (401), as it does after the account signed out ` +
              'everywhere. Sign in again in the client.',
            401,
          );
        }
        throw new AuthError(`${name} could not be renewed: ${answer.error}`, answer.status);
      }
      const tokens = answer.data;
      await this.store.update((content) => {
        const stored = content.grants.find((candidate) => candidate.id === id);
        if (!stored) return { result: undefined };
        stored.grimmory = tokens;
        return { content, result: undefined };
      });
      return tokens;
    })();
    this.renewing.set(id, work);
    return work.finally(() => this.renewing.delete(id));
  }

  /** The Grimmory session of a grant, for a GrimmoryClient; `current` gives the grant as last read. */
  held(current: () => StoredGrant): HeldSession {
    return {
      get tokens() {
        return current().grimmory;
      },
      renew: (sendRefresh) => this.renewGrimmory(current().id, sendRefresh),
      describe: () => this.status(current()),
    };
  }

  private status(grant: StoredGrant): GrantStatus {
    return {
      client: describeClient(grant.client),
      access: grant.access,
      signedInWith: grant.signedInWith,
      since: grant.created,
      expires: grant.refreshToken.expires,
    };
  }

  /** End the grant that `token`, an access or refresh token of `clientId`, belongs to. */
  async revoke(token: string, clientId: string): Promise<void> {
    const hash = hashSecret(token);
    const { grants } = await this.store.read();
    const grant = grants.find(
      (candidate) =>
        candidate.client.id === clientId &&
        (candidate.refreshToken.hash === hash || candidate.accessTokens.some((access) => access.hash === hash)),
    );
    if (grant) await this.end(grant.id, 'the client revoked it');
  }

  /** End a grant; whether there was one. */
  async end(id: string, reason: string): Promise<boolean> {
    return this.store.update((content) => {
      const grant = content.grants.find((candidate) => candidate.id === id);
      if (!grant) return { result: false };
      content.grants = content.grants.filter((candidate) => candidate !== grant);
      this.ended(grant, reason);
      return { content, result: true };
    });
  }

  private ended(grant: StoredGrant, reason: string): void {
    logInfo(`Ended grant ${grant.id} of ${describeClient(grant.client)} for "${grant.username}": ${reason}.`);
    this.onEnded(grant.id);
  }

  /** A registered client. */
  async client(id: string): Promise<StoredClient | undefined> {
    return (await this.store.read()).clients.find((client) => client.id === id);
  }

  /** Keep a client that registered; throws when the server keeps as many as it may. */
  async register(client: { name: string; redirectUris: string[]; authMethod: ClientAuthMethod; secretHash?: string }): Promise<StoredClient> {
    const stored: StoredClient = { id: randomBytes(16).toString('base64url'), registered: iso(Date.now()), ...client };
    return this.store.update((content) => {
      prune(content);
      if (content.clients.length >= MAX_CLIENTS) throw new Error('too many registered clients');
      content.clients.push(stored);
      return { content, result: stored };
    });
  }

  /** Drop grants that have run out, and registered clients that have had no grant for a day. */
  async prune(): Promise<void> {
    await this.store.update((content) => {
      const before = content.grants.length + content.clients.length;
      prune(content);
      return { content: content.grants.length + content.clients.length === before ? undefined : content, result: undefined };
    });
  }
}

function prune(content: GrantFile): void {
  content.grants = content.grants.filter((grant) => later(grant.refreshToken.expires));
  const withGrant = new Set(content.grants.map((grant) => grant.client.id));
  content.clients = content.clients.filter(
    (client) => withGrant.has(client.id) || Date.now() - Date.parse(client.registered) < CLIENT_WITHOUT_GRANT_MS,
  );
}
