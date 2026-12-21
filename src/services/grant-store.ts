/**
 * The OAuth grants of `grimmory-mcp http`, and the clients that registered with it: one JSON file, by default
 * grants.json beside the session file. A grant is one client's access to one Grimmory account. The file holds
 * Grimmory's tokens of each grant's session and only hashes of the server's own tokens. It is written like the
 * session file: under a lock file, readable only by this user, a new file in place of the old one.
 *
 * One server process serves one grants file: a second lock file, which the serving process touches while it runs,
 * keeps another from serving it too. The grants command changes the file under the ordinary lock while the server
 * runs; the server reads the file again whenever it changed.
 */

import { hostname } from 'node:os';
import { open, readFile, rm, stat, utimes } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import type { SessionTokens } from './grimmory-client.js';
import { replaceFile, withFileLock, type FileKind } from './locked-file.js';
import { defaultSessionFile } from './session-store.js';

export const GRANTS_FILE_ENV = 'GRIMMORY_MCP_GRANTS_FILE';

/** How often the serving process touches its lock file, and when a lock file not touched counts as abandoned. */
const SERVING_HEARTBEAT_MS = 20_000;
const SERVING_STALE_MS = 60_000;

export class GrantFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GrantFileError';
  }
}

const GRANTS_FILE: FileKind = { name: 'grants file', error: (message) => new GrantFileError(message) };

export type Access = 'read' | 'read-write';
export type ClientAuthMethod = 'none' | 'client_secret_basic' | 'client_secret_post';

/** A client that registered with the server (RFC 7591). */
export interface StoredClient {
  id: string;
  /** The name it gave itself; nobody checked it. */
  name: string;
  redirectUris: string[];
  authMethod: ClientAuthMethod;
  /** The SHA-256 hash of its secret, for clients that authenticate with one. */
  secretHash?: string;
  /** When it registered, as an ISO time. */
  registered: string;
}

/** A token of the server's, kept as its SHA-256 hash, and when it ends as an ISO time. */
export interface TokenHash {
  hash: string;
  expires: string;
}

export interface StoredGrant {
  /** A short ID, for `grimmory-mcp grants revoke`. */
  id: string;
  client: {
    id: string;
    name: string;
    /** A Client ID Metadata Document, whose host vouches for the name, or a client that registered. */
    source: 'metadata-document' | 'registered';
  };
  /** Grimmory's address, as normaliseBaseUrl gives it. */
  url: string;
  /** The account, as Grimmory names it. */
  username: string;
  access: Access;
  signedInWith: 'password' | 'oidc';
  /** Grimmory's tokens of the grant's own session. */
  grimmory: SessionTokens;
  /** The access tokens that are still valid, newest first. */
  accessTokens: TokenHash[];
  refreshToken: TokenHash;
  /** Hashes of refresh tokens used before: a second use of one ends the grant. Newest first. */
  usedRefreshTokens: string[];
  /** When the user signed in, and when the client last used the grant, as ISO times. */
  created: string;
  lastUsed: string;
}

export interface GrantFile {
  version: 1;
  clients: StoredClient[];
  grants: StoredGrant[];
}

const isString = (value: unknown): value is string => typeof value === 'string';
const isTokenHash = (value: unknown): value is TokenHash =>
  typeof value === 'object' && value !== null && isString((value as TokenHash).hash) && isString((value as TokenHash).expires);

function isClient(value: unknown): value is StoredClient {
  const client = value as Partial<StoredClient> | null;
  return (
    typeof client === 'object' &&
    client !== null &&
    isString(client.id) &&
    isString(client.name) &&
    Array.isArray(client.redirectUris) &&
    client.redirectUris.every(isString) &&
    (client.authMethod === 'none' || client.authMethod === 'client_secret_basic' || client.authMethod === 'client_secret_post') &&
    (client.secretHash === undefined || isString(client.secretHash)) &&
    isString(client.registered)
  );
}

function isGrant(value: unknown): value is StoredGrant {
  const grant = value as Partial<StoredGrant> | null;
  return (
    typeof grant === 'object' &&
    grant !== null &&
    isString(grant.id) &&
    typeof grant.client === 'object' &&
    grant.client !== null &&
    isString(grant.client.id) &&
    isString(grant.client.name) &&
    (grant.client.source === 'metadata-document' || grant.client.source === 'registered') &&
    isString(grant.url) &&
    isString(grant.username) &&
    (grant.access === 'read' || grant.access === 'read-write') &&
    (grant.signedInWith === 'password' || grant.signedInWith === 'oidc') &&
    typeof grant.grimmory === 'object' &&
    grant.grimmory !== null &&
    isString(grant.grimmory.accessToken) &&
    isString(grant.grimmory.refreshToken) &&
    Array.isArray(grant.accessTokens) &&
    grant.accessTokens.every(isTokenHash) &&
    isTokenHash(grant.refreshToken) &&
    Array.isArray(grant.usedRefreshTokens) &&
    grant.usedRefreshTokens.every(isString) &&
    isString(grant.created) &&
    isString(grant.lastUsed)
  );
}

const emptyFile = (): GrantFile => ({ version: 1, clients: [], grants: [] });

export class GrantStore {
  readonly file: string;
  private cache: { mtimeMs: number; size: number; content: GrantFile } | undefined;
  /** Changes of this process, one after the other: the lock file keeps out other processes only. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(file: string) {
    if (!isAbsolute(file)) throw new GrantFileError(`${GRANTS_FILE_ENV} must be an absolute path, not ${file}.`);
    this.file = file;
  }

  /** Where the grants are kept: GRIMMORY_MCP_GRANTS_FILE, or grants.json beside the session file. */
  static defaultFile(env: NodeJS.ProcessEnv = process.env): string {
    return env[GRANTS_FILE_ENV]?.trim() || join(dirname(defaultSessionFile(env)), 'grants.json');
  }

  /** The grants and clients as the file holds them now; none when it does not exist. */
  async read(): Promise<GrantFile> {
    let info;
    try {
      info = await stat(this.file);
    } catch (error) {
      if ((error as { code?: unknown }).code === 'ENOENT') {
        this.cache = undefined;
        return emptyFile();
      }
      throw new GrantFileError(`The grants file ${this.file} cannot be read: ${(error as Error).message}`);
    }
    if (this.cache && this.cache.mtimeMs === info.mtimeMs && this.cache.size === info.size) return this.cache.content;
    let text: string;
    try {
      text = await readFile(this.file, 'utf8');
    } catch (error) {
      if ((error as { code?: unknown }).code === 'ENOENT') return emptyFile();
      throw new GrantFileError(`The grants file ${this.file} cannot be read: ${(error as Error).message}`);
    }
    let content: Partial<GrantFile>;
    try {
      content = JSON.parse(text) as Partial<GrantFile>;
    } catch {
      content = {};
    }
    if (
      content.version !== 1 ||
      !Array.isArray(content.clients) ||
      !content.clients.every(isClient) ||
      !Array.isArray(content.grants) ||
      !content.grants.every(isGrant)
    ) {
      throw new GrantFileError(
        `The grants file ${this.file} is not one this server wrote. Delete it; its clients then sign in again.`,
      );
    }
    this.cache = { mtimeMs: info.mtimeMs, size: info.size, content: content as GrantFile };
    return content as GrantFile;
  }

  /**
   * Change the file while holding the lock: `change` gets the content as it is now, and returns it as it should be,
   * or no content to leave the file as it is.
   */
  update<T>(change: (content: GrantFile) => Promise<{ content?: GrantFile; result: T }> | { content?: GrantFile; result: T }): Promise<T> {
    const next = this.queue.then(() =>
      withFileLock(this.file, GRANTS_FILE, async () => {
        this.cache = undefined;
        const current = structuredClone(await this.read());
        const { content, result } = await change(current);
        if (content) {
          await replaceFile(this.file, `${JSON.stringify(content, null, 2)}\n`, GRANTS_FILE);
          this.cache = undefined;
        }
        return result;
      }),
    );
    this.queue = next.catch(() => undefined);
    return next;
  }

  /**
   * Claim the file for this server process, or throw a GrantFileError when another process serves it. The claim
   * lasts until `release`; a process that ends without releasing it leaves a claim that lapses after a minute.
   */
  async serve(): Promise<{ release(): Promise<void> }> {
    const lockFile = `${this.file}.serving`;
    // Make the folder, as the first change would.
    await withFileLock(this.file, GRANTS_FILE, () => Promise.resolve());
    for (let attempt = 0; ; attempt++) {
      try {
        const handle = await open(lockFile, 'wx', 0o600);
        await handle.writeFile(`${process.pid} ${hostname()}\n`);
        await handle.close();
        break;
      } catch (error) {
        if ((error as { code?: unknown }).code !== 'EEXIST' || attempt > 0) {
          throw new GrantFileError(`The lock file ${lockFile} cannot be made: ${(error as Error).message}`);
        }
      }
      const held = await stat(lockFile).catch(() => undefined);
      if (held && Date.now() - held.mtimeMs < SERVING_STALE_MS) {
        throw new GrantFileError(
          `Another server process serves the grants in ${this.file}: it touched ${lockFile} ` +
            `${Math.round((Date.now() - held.mtimeMs) / 1000)} seconds ago. One process serves one grants file: stop ` +
            `the other one, or set ${GRANTS_FILE_ENV} to another file.`,
        );
      }
      await rm(lockFile, { force: true });
    }
    const heartbeat = setInterval(() => {
      const now = new Date();
      utimes(lockFile, now, now).catch(() => undefined);
    }, SERVING_HEARTBEAT_MS);
    heartbeat.unref();
    return {
      async release() {
        clearInterval(heartbeat);
        await rm(lockFile, { force: true }).catch(() => undefined);
      },
    };
  }
}
