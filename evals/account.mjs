/**
 * What a run of the evaluations finds in Grimmory. All runs share one Grimmory, several at a time, so each signs in
 * with an account of its own, which has read the same books as the others. Metadata belongs to all accounts: the cases
 * that change it run one after the other, and find it as they need it.
 */

import { randomUUID } from 'node:crypto';
import { applyReading, bookIds, createAccount, READING, request, signIn, useGrimmory } from '../integration/seed.ts';

/** Sees both libraries, may see the statistics and change metadata, but may not move files. */
const ROLE = 'librarian';
/** The librarian's reading, and the reader's notes on Pride and Prejudice. The reader's highlights there come on top. */
const HISTORY = { ...READING.librarian, notes: READING.reader.notes };
/** The last addition of highlights: Grimmory's database can lock up when two accounts add one to the same book at once. */
let highlighted = Promise.resolve();

/**
 * The metadata that a case is about and may change, by the case's name. `lock` is a field locked on these books, and
 * `leftover` an author that a run may leave behind without books.
 */
const METADATA = {
  'locked-publisher': { books: { 'Reading/Narrative of the Life of Frederick Douglass.epub': { publisher: 'Standard Ebooks' } }, lock: 'publisherLocked' },
  'merge-genres': { books: { 'Reading/The Art of War.pdf': { categories: ['war', 'strategy'] } } },
  'rename-author': { books: { 'Reading/Poetry - Wilfred Owen.epub': { authors: ['Wilfred Owen'] } }, leftover: 'Wilfred Edward Salter Owen' },
  'two-spellings': {
    books: { 'Reading/The Raven.epub': { authors: ['Edgar Allan Poe'] }, 'Workbench/The Tell-Tale Heart.mp3': { authors: ['Poe, Edgar Allan'] } },
  },
};
/** Whether runs of the case must not overlap. */
export const changesMetadata = (name) => name in METADATA;

/** Puts the metadata of a case in place, given what the seed wrote. */
export async function restoreMetadata(seed, name) {
  const { books, lock, leftover } = METADATA[name];
  useGrimmory(seed.url);
  const token = await signIn(seed.accounts.admin.username, seed.accounts.admin.password);
  for (const [book, metadata] of Object.entries(books)) {
    const id = seed.books[book];
    const setLock = (action) => request('PUT', 'books/metadata/toggle-field-locks', token, { bookIds: [id], fieldActions: { [lock]: action } });
    // Grimmory leaves a locked field as it is.
    if (lock) await setLock('UNLOCK');
    await request('PUT', `books/${id}/metadata?replaceMode=REPLACE_WHEN_PROVIDED&mergeCategories=false`, token, { metadata, clearFlags: {} });
    if (lock) await setLock('LOCK');
  }
  if (leftover) {
    const author = await request('GET', `authors/by-name?name=${encodeURIComponent(leftover)}`, token).catch(() => undefined);
    if (author) await request('DELETE', 'authors', token, [author.id]);
  }
}

/** Makes an account for one run and resolves with its name and password. */
export async function createReader(seed) {
  useGrimmory(seed.url);
  const admin = await signIn(seed.accounts.admin.username, seed.accounts.admin.password);
  const account = await createAccount(admin, ROLE, seed.libraries, `reader-${randomUUID().slice(0, 8)}`);
  const token = await signIn(account.username, account.password);
  const books = await bookIds(token, 'Reading');
  await applyReading(token, books, HISTORY);
  highlighted = highlighted.then(() => applyReading(token, books, { highlights: READING.reader.highlights }));
  await highlighted;
  return account;
}
