// ============================================================================
// Grimmory MCP Server — Checking where Grimmory will move files
// ============================================================================
//
// With "Auto-Move Files on Metadata Update" on, Grimmory v3.6.0 moves a book's files to its library's naming pattern
// after a metadata change, and replaces any file already at the new path. Before such a change, the writes work out
// where each file of each book they change would go, and compare that with the files of the other books in the same
// library folder and with the new paths of the other books of the write.

import type { MergeMetadataType } from '../enums.js';
import {
  changedMetadata,
  effectivePattern,
  foldPath,
  libraryPath,
  PATTERN_FIELDS,
  patternValues,
  planBookMoves,
  type PatternMetadata,
} from '../naming-pattern.js';
import type { GrimmoryClient } from '../services/grimmory-client.js';
import { bookTitle, type FormattedResponse, type ResponseFormatter } from '../services/response-formatter.js';
import type { AuthorDetails, Book, BookFile, BookMetadata, BrowsePage, Library, SidecarMetadata } from '../types.js';
import { asArray, bookFiles, type Progress, readBooks } from './common.js';

/** Books a list page holds, the most Grimmory gives. */
export const PAGE_SIZE = 100;

/** The description sentence of the writes that check the paths first. */
export const PATH_CHECK_NOTE =
  'With auto-move on, it first works out where the files would go, and refuses a change that would move a file ' +
  'onto the file of another book in the same library folder, or onto the new path of another book of the change.';

/** When the writes that check the paths answer with a preview, after "when", for confirmWhenNote. */
export const PATH_RISK = 'a new path differs from another file only in case or accent encoding, or the paths cannot be checked';

// ---------------------------------------------------------------------------
// The check
// ---------------------------------------------------------------------------

/** A book a write changes, read in full, with its metadata after the write. */
export interface BookChange {
  book: Book;
  metadata: PatternMetadata;
  /** The library folder the files move into, when it is not the one they are in. */
  target?: { libraryId: number; root: string };
}

/** A file that would land where another book's file is, or will be. */
export interface Collision {
  bookId: number;
  from: string;
  to: string;
  otherBookId: number;
  /** The other book's file, or its new path in the same write. */
  otherPath: string;
  otherMoves: boolean;
  /** Equal paths; otherwise they differ only in case or accent encoding. */
  exact: boolean;
}

export type PathCheck =
  | { kind: 'clear' }
  | { kind: 'collides'; collisions: Collision[] }
  | { kind: 'unchecked'; reason: string };

const CLEAR: PathCheck = { kind: 'clear' };

const AUTO_MOVE_UNKNOWN: PathCheck = {
  kind: 'unchecked',
  reason: 'Grimmory\'s settings do not say whether "Auto-Move Files on Metadata Update" is on',
};

/** A file's place: the library folder it is in, and its path inside that folder. */
interface Place {
  bookId: number;
  root: string;
  path: string;
  /** A new path of a book of the write. */
  moves: boolean;
}

/** A library folder's path as the check compares it: with `/` between folders and none at the end. */
export function folderRoot(path: string): string {
  return path.replace(/\\/g, '/').replace(/(?<=.)\/+$/, '');
}

/**
 * The library folder a book's files are in, as Grimmory's absolute path of the primary file shows it. A library can
 * have several folders; books whose answer gives no absolute path are placed in their library as a whole.
 */
export function rootOf(book: Book): string {
  const file = book.primaryFile;
  const inside = file && libraryPath(file);
  const full = file?.filePath && folderRoot(file.filePath);
  if (inside && full?.endsWith(`/${inside}`)) return full.slice(0, -inside.length - 1);
  return `library ${book.libraryId}`;
}

const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));
const exactKey = (place: Place) => `${place.root}\u0000${place.path}`;
const foldedKey = (place: Place) => `${place.root}\u0000${foldPath(place.path)}`;

/**
 * Check where the files of these books would go after a write, before it is made. Reads Grimmory's libraries, the
 * book list of each library a file would move in, and the books whose primary file sits in a folder a file would move
 * into, for their other files. Given `listed`, Grimmory's full book list with every file, it takes the other books
 * from it instead.
 */
export async function checkPaths(
  client: GrimmoryClient,
  signal: AbortSignal,
  changes: readonly BookChange[],
  uploadPattern: string | null | undefined,
  progress?: Progress,
  listed?: readonly Book[],
): Promise<PathCheck> {
  if (changes.length === 0) return CLEAR;
  const libraries = await client.get<Library[]>('libraries', undefined, { signal });
  if (!libraries.success) return { kind: 'unchecked', reason: `Grimmory's libraries could not be read (${libraries.error})` };
  const patterns = new Map(asArray(libraries.data).map((library) => [library.id, library.fileNamingPattern]));

  const changed = new Set(changes.map((change) => change.book.id));
  const occupied: Place[] = [];
  const targets: (Place & { from: string })[] = [];
  for (const { book, metadata, target } of changes) {
    const libraryId = target?.libraryId ?? book.libraryId;
    if (!patterns.has(libraryId)) return { kind: 'unchecked', reason: `the library of book ${book.id} could not be read` };
    const { pattern } = effectivePattern(patterns.get(libraryId), uploadPattern);
    const from = rootOf(book);
    const root = target?.root ?? from;
    const plan = planBookMoves(book, metadata, pattern, { elsewhere: target !== undefined });
    if (!plan.ok) return { kind: 'unchecked', reason: `the new paths of book ${book.id} cannot be worked out: ${plan.reason}` };
    for (const file of plan.files) {
      occupied.push({ bookId: book.id!, root: from, path: file.from, moves: false });
      if (target !== undefined || file.to !== file.from) targets.push({ bookId: book.id!, root, path: file.to, from: file.from, moves: true });
    }
  }
  if (targets.length === 0) return CLEAR;

  // The other books of each library a file moves in; their other files only where a file moves into their folder.
  const folders = new Set(targets.map((target) => foldPath(`${target.root}\u0000${folderOf(target.path)}`)));
  const movers = new Set(targets.map((target) => target.bookId));
  const libraryIds = new Set(
    changes.filter(({ book }) => movers.has(book.id!)).map(({ book, target }) => target?.libraryId ?? book.libraryId),
  );
  if (listed) {
    for (const item of listed) {
      if (item.id === undefined || changed.has(item.id) || !libraryIds.has(item.libraryId)) continue;
      const root = rootOf(item);
      for (const file of bookFiles(item)) {
        const path = libraryPath(file);
        if (path) occupied.push({ bookId: item.id, root, path, moves: false });
      }
    }
    return collide(occupied, targets);
  }
  const toRead: number[] = [];
  for (const libraryId of libraryIds) {
    for (let page = 0; ; page++) {
      const list = await client.get<BrowsePage<Book>>(
        'books/page',
        // Sending `sort` makes Grimmory page in a defined order.
        { page, size: PAGE_SIZE, sort: 'addedOn', facet: [`library:${libraryId}`] },
        { signal },
      );
      if (!list.success) return { kind: 'unchecked', reason: `the books of library ${libraryId} could not be listed (${list.error})` };
      const totalPages = list.data?.page?.totalPages ?? 1;
      if (progress?.total !== undefined && page === 0) progress.total += totalPages;
      progress?.step(`Listed page ${page + 1} of ${totalPages} of library ${libraryId}`);
      for (const item of asArray(list.data?.content)) {
        const path = item.primaryFile && libraryPath(item.primaryFile);
        if (item.id === undefined || changed.has(item.id) || !path) continue;
        const root = rootOf(item);
        occupied.push({ bookId: item.id, root, path, moves: false });
        if (folders.has(foldPath(`${root}\u0000${folderOf(path)}`))) toRead.push(item.id);
      }
      if (page + 1 >= totalPages) break;
    }
  }
  if (progress?.total !== undefined) progress.total += toRead.length;
  const neighbours = await readBooks(client, toRead, signal, progress);
  if (neighbours.failed) return { kind: 'unchecked', reason: `the books in the new folders could not be read (${neighbours.failed.error})` };
  for (const book of neighbours.books) {
    const root = rootOf(book);
    for (const file of [...(book.alternativeFormats ?? []), ...(book.supplementaryFiles ?? [])] as BookFile[]) {
      const path = libraryPath(file);
      if (path) occupied.push({ bookId: book.id!, root, path, moves: false });
    }
  }

  return collide(occupied, targets);
}

/** The new paths that meet a file, or the new path of another book. */
function collide(occupied: readonly Place[], targets: readonly (Place & { from: string })[]): PathCheck {
  const index = new Map<string, Place[]>();
  for (const place of [...occupied, ...targets]) index.set(foldedKey(place), [...(index.get(foldedKey(place)) ?? []), place]);
  const collisions: Collision[] = [];
  const pairs = new Set<string>();
  for (const target of targets) {
    for (const other of index.get(foldedKey(target)) ?? []) {
      if (other.bookId === target.bookId) continue;
      // Two new paths that meet are one collision, not two.
      if (other.moves) {
        const pair = `${Math.min(target.bookId, other.bookId)}:${Math.max(target.bookId, other.bookId)}:${foldedKey(target)}`;
        if (pairs.has(pair)) continue;
        pairs.add(pair);
      }
      collisions.push({
        bookId: target.bookId,
        from: target.from,
        to: target.path,
        otherBookId: other.bookId,
        otherPath: other.path,
        otherMoves: other.moves,
        exact: exactKey(other) === exactKey(target),
      });
    }
  }
  return collisions.length > 0 ? { kind: 'collides', collisions } : CLEAR;
}

// ---------------------------------------------------------------------------
// Paths that books share, or would share
// ---------------------------------------------------------------------------

/** A file of a book: where it is, where it would go at the book's next metadata change, and which of the two counts. */
interface Spot {
  bookId: number;
  root: string;
  from: string;
  to: string;
  /** The file's new path; otherwise where it is now. */
  arrives: boolean;
}

/** A path that files of several books point at, now or after their next metadata change. */
export interface PathMeeting {
  libraryId: number;
  /** The path inside the library folder, as the first of the files has it. */
  path: string;
  /** Equal paths; otherwise they differ only in case or accent encoding. */
  exact: boolean;
  /** The files that are there, with where they would go, and the files that would go there. */
  files: { bookId: number; title: string; from: string; to: string }[];
  /** The placeholders of the naming pattern that give the books that would end up there the same value, with it. */
  sharedValues: Record<string, string>;
}

export interface PathCollisions {
  /** Paths that files of several books point at now. */
  shared: PathMeeting[];
  /** Paths that a file would move to while another book's file is there, or that files of several books would move to. */
  collisions: PathMeeting[];
  /** Books whose new paths cannot be worked out. */
  unpredicted: { bookId: number; reason: string }[];
}

const spotPlace = (spot: Spot): Place => ({ bookId: spot.bookId, root: spot.root, path: spot.arrives ? spot.to : spot.from, moves: spot.arrives });
const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1);

/**
 * Find the paths that files of several of these books point at now, and those they would meet at after each book's
 * next metadata change, with "Auto-Move Files on Metadata Update" on. Books are compared within their library folder,
 * without regard to case or accent encoding; the books need all their files, as Grimmory's full book list gives them.
 */
export function findPathCollisions(books: readonly Book[], patternOf: (book: Book) => string): PathCollisions {
  const byId = new Map<number, Book>();
  const spots: Spot[] = [];
  const unpredicted: PathCollisions['unpredicted'] = [];
  for (const book of books) {
    if (book.id === undefined) continue;
    byId.set(book.id, book);
    const root = rootOf(book);
    const plan = planBookMoves(book, changedMetadata(book.metadata), patternOf(book));
    let files: { from: string; to: string }[];
    if (plan.ok) files = plan.files;
    else {
      unpredicted.push({ bookId: book.id, reason: plan.reason });
      const all = [book.primaryFile, ...(book.alternativeFormats ?? []), ...(book.supplementaryFiles ?? [])] as (BookFile | undefined)[];
      files = all.flatMap((file) => {
        const path = file && libraryPath(file);
        return path ? [{ from: path, to: path }] : [];
      });
    }
    for (const file of files) {
      spots.push({ bookId: book.id, root, ...file, arrives: false });
      if (file.to !== file.from) spots.push({ bookId: book.id, root, ...file, arrives: true });
    }
  }

  const groups = new Map<string, Spot[]>();
  for (const spot of spots) {
    const key = foldedKey(spotPlace(spot));
    groups.set(key, [...(groups.get(key) ?? []), spot]);
  }
  const meeting = (group: readonly Spot[]): PathMeeting => {
    const first = spotPlace(group[0]!);
    // The books that would end up at this path, and the values of the pattern they have in common.
    const landing = group.filter((spot) => foldPath(spot.to) === foldPath(first.path));
    const values = landing.map((spot) => {
      const book = byId.get(spot.bookId)!;
      return patternValues(patternOf(book), changedMetadata(book.metadata), nameOf(spot.from));
    });
    const sharedValues: Record<string, string> = {};
    for (const { placeholder, value } of values[0] ?? []) {
      const all = values.map((list) => list.find((entry) => entry.placeholder === placeholder)?.value ?? '');
      if (value !== '' && all.every((other) => foldPath(other) === foldPath(value))) sharedValues[placeholder] = value;
    }
    const files = [...new Map(group.map((spot) => [`${spot.bookId}\u0000${spot.from}`, spot])).values()];
    return {
      libraryId: byId.get(first.bookId)!.libraryId!,
      path: first.path,
      exact: group.every((spot) => exactKey(spotPlace(spot)) === exactKey(first)),
      files: files.map(({ bookId, from, to }) => ({ bookId, title: bookTitle(byId.get(bookId)!), from, to })),
      sharedValues: landing.length > 1 ? sharedValues : {},
    };
  };

  const shared: PathMeeting[] = [];
  const collisions: PathMeeting[] = [];
  const owners = (group: readonly Spot[]) => new Set(group.map((spot) => spot.bookId)).size;
  for (const group of groups.values()) {
    const there = group.filter((spot) => !spot.arrives);
    if (owners(there) > 1) shared.push(meeting(there));
    if (group.some((spot) => spot.arrives) && owners(group) > 1) collisions.push(meeting(group));
  }
  const order = (a: PathMeeting, b: PathMeeting) => a.libraryId - b.libraryId || a.path.localeCompare(b.path);
  return { shared: shared.sort(order), collisions: collisions.sort(order), unpredicted };
}

// ---------------------------------------------------------------------------
// The metadata after a write
// ---------------------------------------------------------------------------

/** What checkFileSettings reads of the settings that decide whether and where files move. */
export interface MoveSettings {
  autoMove: boolean | undefined;
  uploadPattern: string | null | undefined;
}

/** A name as Grimmory's database compares author names, series names and other values: without case or accents. */
export function foldName(name: string): string {
  return name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trimEnd();
}

const isMissing = (value: unknown) => value === undefined || value === null || (typeof value === 'string' && value.trim() === '');

/**
 * The names Grimmory gives the authors of a write, by given name. Grimmory looks each name up without regard to case
 * or accents and gives the book the name of the author it finds, as authors/by-name does; a name it does not find
 * becomes a new author, which later names of the same write then find. Undefined when an author could not be looked
 * up.
 */
export async function storedAuthorNames(
  client: GrimmoryClient,
  names: readonly string[],
  signal: AbortSignal,
): Promise<Map<string, string> | undefined> {
  const stored = new Map<string, string>();
  const created = new Map<string, string>();
  for (const name of new Set(names.filter((name) => !isMissing(name)))) {
    const found = await client.get<AuthorDetails>('authors/by-name', { name }, { signal });
    if (found.success && found.data?.name) {
      stored.set(name, found.data.name);
      continue;
    }
    // Grimmory v3.6.0 answers a name it does not know with 400 (or 404).
    if (found.success || found.kind !== 'http' || (found.status !== 400 && found.status !== 404)) return undefined;
    const key = foldName(name);
    if (!created.has(key)) created.set(key, name);
    stored.set(name, created.get(key)!);
  }
  return stored;
}

/** A change of one book's metadata, as a write gives it to Grimmory. */
export interface MetadataChange {
  book: Book;
  change: Partial<PatternMetadata>;
  clear?: readonly string[];
  /** The given authors are added to the current ones instead of replacing them. */
  mergeAuthors?: boolean;
  /** Grimmory leaves locked fields as they are, as in sidecar imports. */
  keepLocked?: boolean;
}

/** The metadata a book's file names come from after a change, with the authors' names as Grimmory stores them. */
export function metadataAfter(change: MetadataChange, stored: ReadonlyMap<string, string>): PatternMetadata {
  const metadata = change.book.metadata;
  const locked = (field: string) => change.keepLocked === true && metadata?.[`${field}Locked`] === true;
  const given: Partial<PatternMetadata> = {};
  for (const field of PATTERN_FIELDS) {
    const value = change.change[field];
    if (!isMissing(value) && !locked(field)) Object.assign(given, { [field]: value });
  }
  if (given.authors) {
    const names = [...new Set(given.authors.filter((name) => !isMissing(name)).map((name) => stored.get(name) ?? name))];
    const current = metadata?.authors ?? [];
    given.authors = change.mergeAuthors ? [...current, ...names.filter((name) => !current.includes(name))] : names;
    if (given.authors.length === 0) delete given.authors;
  }
  return changedMetadata(metadata, given, (change.clear ?? []).filter((field) => !locked(field)));
}

/**
 * The change that importing a sidecar file makes to a book's metadata; undefined when the file holds no metadata, so
 * Grimmory changes nothing.
 */
export function sidecarChange(sidecar: SidecarMetadata | undefined): Partial<PatternMetadata> | undefined {
  const m = sidecar?.metadata;
  if (!m || typeof m !== 'object') return undefined;
  const text = (value: unknown) => (typeof value === 'string' ? value : undefined);
  const series = typeof m.series === 'object' && m.series !== null ? (m.series as Record<string, unknown>) : {};
  return {
    title: text(m.title),
    subtitle: text(m.subtitle),
    authors: Array.isArray(m.authors) ? m.authors.filter((name): name is string => typeof name === 'string') : undefined,
    publisher: text(m.publisher),
    publishedDate: text(m.publishedDate),
    language: text(m.language),
    isbn13: text(m.isbn13),
    isbn10: text(m.isbn10),
    seriesName: text(series.name),
    seriesNumber: typeof series.number === 'number' ? series.number : undefined,
  };
}

/** The check of a write that changes these books' metadata: clear while auto-move is off. */
export async function checkMetadataChanges(
  client: GrimmoryClient,
  signal: AbortSignal,
  settings: MoveSettings,
  changes: readonly MetadataChange[],
  progress?: Progress,
): Promise<PathCheck> {
  if (settings.autoMove === false) return CLEAR;
  if (settings.autoMove === undefined) return AUTO_MOVE_UNKNOWN;
  const names = changes.flatMap((change) => (change.clear?.includes('authors') ? [] : (change.change.authors ?? [])));
  const stored = await storedAuthorNames(client, names, signal);
  if (!stored) return { kind: 'unchecked', reason: 'the authors could not be looked up in Grimmory' };
  const books = changes.map((change) => ({ book: change.book, metadata: metadataAfter(change, stored) }));
  return checkPaths(client, signal, books, settings.uploadPattern, progress);
}

/** What grimmory_consolidate_metadata or grimmory_delete_metadata_values does to the books with the values. */
export type ManagedChange = { merge: readonly string[]; into: readonly string[] } | { delete: readonly string[] };

/**
 * The metadata a book's file names come from after a merge or a deletion of values. Grimmory matches the values
 * without case or accents. A merge gives each target the given spelling, removes each merged author from the book
 * and adds the targets at the end of its authors, once for each merged author it had.
 */
export function metadataAfterManaged(type: MergeMetadataType, metadata: BookMetadata | undefined, change: ManagedChange): PatternMetadata {
  const after = changedMetadata(metadata);
  const matches = (value: string | null | undefined, values: readonly string[]) =>
    typeof value === 'string' && values.some((other) => foldName(other) === foldName(value));
  const single = (field: 'seriesName' | 'publisher' | 'language') => {
    if ('delete' in change) {
      if (!matches(after[field], change.delete)) return after;
      const { [field]: _, ...rest } = after;
      // Deleting a series also empties the series number.
      if (field === 'seriesName') delete rest.seriesNumber;
      return rest;
    }
    return matches(after[field], change.merge) ? { ...after, [field]: change.into[0] } : after;
  };
  switch (type) {
    case 'authors': {
      let authors = [...(after.authors ?? [])];
      if ('delete' in change) authors = authors.filter((name) => !matches(name, change.delete));
      else {
        authors = authors.map((name) => change.into.find((target) => foldName(target) === foldName(name)) ?? name);
        for (const merged of new Set(change.merge.map(foldName))) {
          const at = authors.findIndex((name) => foldName(name) === merged);
          if (at < 0) continue;
          authors.splice(at, 1);
          authors.push(...change.into);
        }
      }
      const { authors: _, ...rest } = after;
      return authors.length > 0 ? { ...rest, authors } : rest;
    }
    case 'series':
      return single('seriesName');
    case 'publishers':
      return single('publisher');
    case 'languages':
      return single('language');
    default:
      // Genres, moods and tags are not in file names, but Grimmory still moves the books' files to their pattern.
      return after;
  }
}

/** The check of a merge or deletion of values, for the books with them that this account can see. */
export async function checkManagedChange(
  client: GrimmoryClient,
  signal: AbortSignal,
  settings: MoveSettings,
  type: MergeMetadataType,
  change: ManagedChange,
  books: readonly Book[],
  progress?: Progress,
): Promise<PathCheck> {
  if (settings.autoMove === false) return CLEAR;
  if (settings.autoMove === undefined) return AUTO_MOVE_UNKNOWN;
  const changes = books.map((book) => ({ book, metadata: metadataAfterManaged(type, book.metadata, change) }));
  return checkPaths(client, signal, changes, settings.uploadPattern, progress);
}

// ---------------------------------------------------------------------------
// What the writes tell the user
// ---------------------------------------------------------------------------

/** One line per collision. */
export function collisionLines(collisions: readonly Collision[]): string[] {
  return collisions.map((c) => {
    const other = c.otherMoves ? `the new path of book ${c.otherBookId} in this change` : `the file of book ${c.otherBookId}`;
    return c.exact
      ? `book ${c.bookId}: \`${c.from}\` → \`${c.to}\`, onto ${other}`
      : `book ${c.bookId}: \`${c.from}\` → \`${c.to}\`, which differs only in case or accent encoding from \`${c.otherPath}\`, ${other}`;
  });
}

/**
 * What moves the files: auto-move after a metadata change, or grimmory_move_files, which moves them whatever that
 * setting says.
 */
export type MoveCause = 'auto-move' | 'move';

const REPLACES: Record<MoveCause, string> = {
  'auto-move': 'With "Auto-Move Files on Metadata Update" on, Grimmory replaces any file already at a new path.',
  move: 'Grimmory replaces any file already at a new path.',
};

/** The refusal of a write that would move a file onto another book's file; undefined when there is none. */
export function pathRefusal(formatter: ResponseFormatter, check: PathCheck, cause: MoveCause = 'auto-move'): FormattedResponse | undefined {
  if (check.kind !== 'collides') return undefined;
  const exact = check.collisions.filter((collision) => collision.exact);
  if (exact.length === 0) return undefined;
  return formatter.formatError(
    [
      cause === 'auto-move'
        ? 'Refused: with "Auto-Move Files on Metadata Update" on, Grimmory would move files onto those of other books, ' +
          'and Grimmory replaces a file already at a new path, so a book would lose its file. Nothing was changed.'
        : 'Refused: Grimmory would move files onto those of other books, and it replaces a file already at a new path, ' +
          'so a book would lose its file. Nothing was moved.',
      ...collisionLines(exact).map((line) => `- ${line}`),
      cause === 'auto-move'
        ? 'Give the books metadata that leads to different paths; grimmory_preview_file_moves shows where the files would go.'
        : 'Give the books metadata that leads to different paths, or move them into another folder.',
    ].join('\n'),
  );
}

/** For a preview: why the new paths need the user's agreement, with the files concerned; undefined when they do not. */
export function pathRiskNote(check: PathCheck, cause: MoveCause = 'auto-move'): string | undefined {
  if (check.kind === 'clear') return undefined;
  if (check.kind === 'unchecked') {
    return `This server could not check where Grimmory will move the files: ${check.reason}. ${REPLACES[cause]}`;
  }
  return [
    'These new paths differ from other files only in case or accent encoding. Whether they are one file depends on ' +
      'the storage, which this server cannot see: Linux file systems such as ext4, Btrfs, XFS and ZFS keep them ' +
      "apart; NTFS, exFAT, FAT, macOS's default APFS, TrueNAS datasets made with the SMB preset and many SMB shares " +
      'treat them as one, and there Grimmory would replace the other file.',
    ...collisionLines(check.collisions).map((line) => `- ${line}`),
  ].join('\n');
}
