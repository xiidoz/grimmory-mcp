/**
 * The sessions that `login` stores, so that the server signs in without a password in the client's configuration.
 *
 * One JSON file per user holds a session per Grimmory address and username: Grimmory's tokens and the proxy headers
 * given to `login`, never a password. Several server processes share the file. Before one changes it, for a refresh
 * above all, it takes a lock file beside it and reads the file again, so that no process sends a refresh token that
 * another has used already: Grimmory accepts each refresh token once.
 */

import { readFile, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, posix, win32 } from 'node:path';
import { replaceFile, withFileLock, type FileKind } from './locked-file.js';

export { LOCK_STALE_MS } from './locked-file.js';

export const SESSION_FILE_ENV = 'GRIMMORY_MCP_SESSION_FILE';

/** How `login` signed in. */
export const SESSION_SOURCES = ['password', 'oidc', 'refresh-token'] as const;
export type SessionSource = (typeof SESSION_SOURCES)[number];

export interface StoredSession {
  /** Grimmory's address, as normaliseBaseUrl gives it. */
  url: string;
  /** The account, as Grimmory names it in the token. */
  username: string;
  source: SessionSource;
  accessToken: string;
  refreshToken: string;
  /** Headers for a proxy in front of Grimmory, given to `login`. */
  headers: Record<string, string>;
  /** When `login` or the last refresh wrote it, as an ISO time. */
  updated: string;
}

interface SessionFile {
  version: 1;
  sessions: StoredSession[];
}

export class SessionFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SessionFileError';
  }
}

/**
 * Where the sessions are kept: GRIMMORY_MCP_SESSION_FILE, or session.json in the user's configuration folder.
 */
export function defaultSessionFile(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): string {
  const override = env[SESSION_FILE_ENV]?.trim();
  if (override) return override;
  const path = platform === 'win32' ? win32 : posix;
  const absolute = (value: string | undefined) => (value?.trim() && path.isAbsolute(value.trim()) ? value.trim() : undefined);
  const folder =
    platform === 'win32'
      ? (absolute(env.APPDATA) ?? path.join(home, 'AppData', 'Roaming'))
      : platform === 'darwin'
        ? path.join(home, 'Library', 'Application Support')
        : (absolute(env.XDG_CONFIG_HOME) ?? path.join(home, '.config'));
  return path.join(folder, 'grimmory-mcp', 'session.json');
}

function isSession(value: unknown): value is StoredSession {
  const session = value as Partial<StoredSession> | null;
  return (
    typeof session === 'object' &&
    session !== null &&
    typeof session.url === 'string' &&
    typeof session.username === 'string' &&
    typeof session.accessToken === 'string' &&
    typeof session.refreshToken === 'string' &&
    (session.source === 'password' || session.source === 'oidc' || session.source === 'refresh-token') &&
    typeof session.headers === 'object' &&
    session.headers !== null &&
    Object.values(session.headers).every((header) => typeof header === 'string')
  );
}

/** Whether two sessions are for the same address and account. */
export function sameAccount(a: Pick<StoredSession, 'url' | 'username'>, b: Pick<StoredSession, 'url' | 'username'>): boolean {
  return a.url === b.url && a.username === b.username;
}

/**
 * The session for `url`, and `username` if given. Without a username, the only session for the address; several
 * are an error, since the server cannot tell which account is meant.
 */
export function findSession(
  sessions: StoredSession[],
  url: string,
  username: string | undefined,
  file: string,
): StoredSession | undefined {
  const forUrl = sessions.filter((session) => session.url === url);
  if (username !== undefined) return forUrl.find((session) => session.username === username);
  if (forUrl.length > 1) {
    throw new SessionFileError(
      `${file} holds sessions for several accounts at ${url}: ${forUrl.map((session) => session.username).join(', ')}. ` +
        'Set GRIMMORY_USERNAME to the one this server should use.',
    );
  }
  return forUrl[0];
}

const SESSION_FILE: FileKind = { name: 'session file', error: (message) => new SessionFileError(message) };

export class SessionStore {
  readonly file: string;

  constructor(file: string) {
    if (!isAbsolute(file)) throw new SessionFileError(`${SESSION_FILE_ENV} must be an absolute path, not ${file}.`);
    this.file = file;
  }

  /** The stored sessions; none when the file does not exist. */
  async read(): Promise<StoredSession[]> {
    let text: string;
    try {
      text = await readFile(this.file, 'utf8');
    } catch (error) {
      if ((error as { code?: unknown }).code === 'ENOENT') return [];
      throw new SessionFileError(`The session file ${this.file} cannot be read: ${(error as Error).message}`);
    }
    let content: Partial<SessionFile>;
    try {
      content = JSON.parse(text) as Partial<SessionFile>;
    } catch {
      content = {};
    }
    if (content.version !== 1 || !Array.isArray(content.sessions) || !content.sessions.every(isSession)) {
      throw new SessionFileError(
        `The session file ${this.file} is not one this server wrote. Delete it, and sign in again with the login command.`,
      );
    }
    return content.sessions;
  }

  /**
   * Change the sessions while holding the lock: `change` gets them as they are now, and returns them as they should
   * be, or undefined to leave the file as it is. Without sessions, the file is deleted.
   */
  async update<T>(
    change: (sessions: StoredSession[]) => Promise<{ sessions?: StoredSession[]; result: T }> | { sessions?: StoredSession[]; result: T },
  ): Promise<T> {
    return withFileLock(this.file, SESSION_FILE, async () => {
      const { sessions, result } = await change(await this.read());
      if (sessions) await this.write(sessions);
      return result;
    });
  }

  /** Write the sessions in place of the file; without sessions, delete it. */
  private async write(sessions: StoredSession[]): Promise<void> {
    if (sessions.length === 0) {
      await rm(this.file, { force: true });
      return;
    }
    const content: SessionFile = { version: 1, sessions };
    await replaceFile(this.file, `${JSON.stringify(content, null, 2)}\n`, SESSION_FILE);
  }
}
