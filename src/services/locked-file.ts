/**
 * Files that several processes change: the session file and the grants file. A change takes a lock file beside the
 * file, reads it again and writes a new file in place of the old one, so that no process reads half a file or
 * overwrites what another wrote in the meantime.
 */

import { randomBytes } from 'node:crypto';
import { mkdir, open, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

/** A lock older than this counts as abandoned by a process that ended while it held it. */
export const LOCK_STALE_MS = 60_000;
const LOCK_RETRY_MS = 50;
/** How long a lock file that cannot be made counts as one being deleted, before the error is reported. */
const LOCK_REFUSED_MS = 2_000;

/** How a file's errors are reported: its name in messages, such as "session file", and the error to throw. */
export interface FileKind {
  name: string;
  error: (message: string) => Error;
}

/** Run `change` while holding the lock file beside `file`, waiting while another process holds it. */
export async function withFileLock<T>(file: string, kind: FileKind, change: () => Promise<T>): Promise<T> {
  const lockFile = `${file}.lock`;
  await mkdir(dirname(file), { recursive: true, mode: 0o700 }).catch((error: Error) => {
    throw kind.error(`The folder of the ${kind.name} ${file} cannot be made: ${error.message}`);
  });
  const deadline = Date.now() + LOCK_STALE_MS + 10_000;
  let refusedSince: number | undefined;
  for (;;) {
    try {
      const handle = await open(lockFile, 'wx', 0o600);
      await handle.writeFile(`${process.pid}\n`);
      await handle.close();
      break;
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      // Windows refuses to make a file that another process is deleting: the lock is about to be free.
      const refused = code === 'EPERM' || code === 'EACCES' || code === 'EBUSY';
      refusedSince = refused ? (refusedSince ?? Date.now()) : undefined;
      if (code !== 'EEXIST' && !(refused && Date.now() - refusedSince! < LOCK_REFUSED_MS)) {
        throw kind.error(`The lock file ${lockFile} cannot be made: ${(error as Error).message}`);
      }
    }
    const held = await stat(lockFile).catch(() => undefined);
    if (held && Date.now() - held.mtimeMs > LOCK_STALE_MS) {
      await rm(lockFile, { force: true });
      continue;
    }
    if (Date.now() > deadline) throw kind.error(`Another process holds the lock file ${lockFile} and does not let it go.`);
    await delay(LOCK_RETRY_MS);
  }
  try {
    return await change();
  } finally {
    await rm(lockFile, { force: true }).catch(() => undefined);
  }
}

/** Write `text` to a new file, readable only by this user, and put it in place of `file`. */
export async function replaceFile(file: string, text: string, kind: FileKind): Promise<void> {
  const temporary = `${file}.${process.pid}-${randomBytes(4).toString('hex')}.tmp`;
  await writeFile(temporary, text, { mode: 0o600 });
  for (let attempt = 1; ; attempt++) {
    try {
      await rename(temporary, file);
      return;
    } catch (error) {
      // On Windows, a virus scanner or indexer may hold the file for a moment.
      const code = (error as { code?: unknown }).code;
      if (attempt >= 10 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) {
        await rm(temporary, { force: true });
        throw kind.error(`The ${kind.name} ${file} cannot be written: ${(error as Error).message}`);
      }
      await delay(LOCK_RETRY_MS * attempt);
    }
  }
}
