/**
 * The sessions that `login` stores, so that the server signs in without a password in the client's configuration.
 *
 * One JSON file per user holds a session per Grimmory address and username: Grimmory's tokens and the proxy headers
 * given to `login`, never a password. Several server processes share the file. Before one changes it, for a refresh
 * above all, it takes a lock file beside it and reads the file again, so that no process sends a refresh token that
 * another has used already: Grimmory accepts each refresh token once.
 */

import { randomBytes } from 'node:crypto';
import { mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, posix, win32 } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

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

/** A lock older than this counts as abandoned by a process that ended while it held it. */
export const LOCK_STALE_MS = 60_000;
const LOCK_RETRY_MS = 50;
/** How long a lock file that cannot be made counts as one being deleted, before the error is reported. */
const LOCK_REFUSED_MS = 2_000;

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

export class SessionStore {
  readonly file: string;
  private readonly lockFile: string;

  constructor(file: string) {
    if (!isAbsolute(file)) throw new SessionFileError(`${SESSION_FILE_ENV} must be an absolute path, not ${file}.`);
    this.file = file;
    this.lockFile = `${file}.lock`;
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
    await this.lock();
    try {
      const { sessions, result } = await change(await this.read());
      if (sessions) await this.write(sessions);
      return result;
    } finally {
      await rm(this.lockFile, { force: true }).catch(() => undefined);
    }
  }

  /** Take the lock file, waiting while another process holds it, and taking over one it abandoned. */
  private async lock(): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true, mode: 0o700 }).catch((error: Error) => {
      throw new SessionFileError(`The folder of the session file ${this.file} cannot be made: ${error.message}`);
    });
    const deadline = Date.now() + LOCK_STALE_MS + 10_000;
    let refusedSince: number | undefined;
    for (;;) {
      try {
        const handle = await open(this.lockFile, 'wx', 0o600);
        await handle.writeFile(`${process.pid}\n`);
        await handle.close();
        return;
      } catch (error) {
        const code = (error as { code?: unknown }).code;
        // Windows refuses to make a file that another process is deleting: the lock is about to be free.
        const refused = code === 'EPERM' || code === 'EACCES' || code === 'EBUSY';
        refusedSince = refused ? (refusedSince ?? Date.now()) : undefined;
        if (code !== 'EEXIST' && !(refused && Date.now() - refusedSince! < LOCK_REFUSED_MS)) {
          throw new SessionFileError(`The lock file ${this.lockFile} cannot be made: ${(error as Error).message}`);
        }
      }
      const held = await stat(this.lockFile).catch(() => undefined);
      if (held && Date.now() - held.mtimeMs > LOCK_STALE_MS) {
        await rm(this.lockFile, { force: true });
        continue;
      }
      if (Date.now() > deadline) {
        throw new SessionFileError(`Another process holds the lock file ${this.lockFile} and does not let it go.`);
      }
      await delay(LOCK_RETRY_MS);
    }
  }

  /** Write a new file and put it in place of the old one, so that no process reads half a file. */
  private async write(sessions: StoredSession[]): Promise<void> {
    if (sessions.length === 0) {
      await rm(this.file, { force: true });
      return;
    }
    const content: SessionFile = { version: 1, sessions };
    const temporary = `${this.file}.${process.pid}-${randomBytes(4).toString('hex')}.tmp`;
    await writeFile(temporary, `${JSON.stringify(content, null, 2)}\n`, { mode: 0o600 });
    for (let attempt = 1; ; attempt++) {
      try {
        await rename(temporary, this.file);
        return;
      } catch (error) {
        // On Windows, a virus scanner or indexer may hold the file for a moment.
        const code = (error as { code?: unknown }).code;
        if (attempt >= 10 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) {
          await rm(temporary, { force: true });
          throw new SessionFileError(`The session file ${this.file} cannot be written: ${(error as Error).message}`);
        }
        await delay(LOCK_RETRY_MS * attempt);
      }
    }
  }
}
