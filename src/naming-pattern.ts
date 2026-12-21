/**
 * Grimmory MCP Server - Where Grimmory puts a book's files
 *
 * With "Auto-Move Files on Metadata Update" on, Grimmory moves a book's files to its library's naming pattern after
 * each metadata change. This resolves a naming pattern the way Grimmory v3.6.0 does, so that a change can be shown,
 * and checked, before it is made.
 *
 * The rules come from Grimmory's documentation and from the paths Grimmory made on a live instance:
 * tests/fixtures/naming-patterns.json holds them, the unit tests check this code against them, and the integration
 * tests check them against Grimmory.
 */

import type { Book, BookFile, BookMetadata } from './types.js';

/** The metadata a naming pattern uses, as Grimmory stores it. */
export interface PatternMetadata {
  title?: string | null;
  subtitle?: string | null;
  authors?: readonly string[] | null;
  publishedDate?: string | null;
  seriesName?: string | null;
  seriesNumber?: number | null;
  language?: string | null;
  publisher?: string | null;
  isbn13?: string | null;
  isbn10?: string | null;
}

/** The fields of PatternMetadata, in the order the tools list them. */
export const PATTERN_FIELDS = [
  'title',
  'subtitle',
  'authors',
  'publishedDate',
  'seriesName',
  'seriesNumber',
  'language',
  'publisher',
  'isbn13',
  'isbn10',
] as const satisfies readonly (keyof PatternMetadata)[];

/** A path inside the library folder, with `/` between folders; or why it cannot be told. */
export type Resolution = { ok: true; path: string } | { ok: false; reason: string };

/** Where a book's naming pattern comes from. */
export const PATTERN_SOURCES = ['library', 'default', 'none'] as const;
export type PatternSource = (typeof PATTERN_SOURCES)[number];

/** The pattern Grimmory uses for a library: its own, else the default pattern, else the file keeps its name. */
export function effectivePattern(
  libraryPattern: string | null | undefined,
  defaultPattern: string | null | undefined,
): { pattern: string; source: PatternSource } {
  if (libraryPattern?.trim()) return { pattern: libraryPattern, source: 'library' };
  if (defaultPattern?.trim()) return { pattern: defaultPattern, source: 'default' };
  return { pattern: '{currentFilename}', source: 'none' };
}

const PLACEHOLDERS = [
  'title',
  'subtitle',
  'authors',
  'year',
  'series',
  'seriesIndex',
  'language',
  'publisher',
  'isbn',
  'currentFilename',
  'extension',
] as const;
type Placeholder = (typeof PLACEHOLDERS)[number];

const MODIFIERS = ['first', 'sort', 'initial', 'upper', 'lower'] as const;
type Modifier = (typeof MODIFIERS)[number];

/** A value longer than this, in UTF-8 bytes, is cut: title, subtitle, series and publisher. */
const VALUE_BYTES = 200;
/** The authors, joined, are cut to whole authors when longer than this, and end in AUTHORS_CUT. */
const AUTHORS_BYTES = 180;
const AUTHORS_CUT = ' et al.';
/** A folder or file name longer than this is cut; a file name keeps its extension. */
const NAME_BYTES = 245;

const bytes = (text: string): number => Buffer.byteLength(text, 'utf8');

/** The longest start of `text` that fits in `max` bytes, without splitting a character. */
function cutToBytes(text: string, max: number): string {
  if (bytes(text) <= max) return text;
  let kept = '';
  let used = 0;
  for (const character of text) {
    const size = bytes(character);
    if (used + size > max) break;
    kept += character;
    used += size;
  }
  return kept;
}

/** A metadata value as Grimmory puts it in a path: without control characters, `\ / : * ? " < > |` and runs of spaces. */
function clean(value: string | null | undefined): string {
  return (value ?? '')
    .replace(/\p{Cc}/gu, '')
    .replace(/[\\/:*?"<>|]/g, '')
    .replace(/ {2,}/g, ' ')
    .trim();
}

/** The authors, joined with `, `; when too long, as many whole authors as fit, or the first one cut, and AUTHORS_CUT. */
function joinAuthors(authors: readonly string[] | null | undefined): string {
  const names = (authors ?? []).map(clean).filter(Boolean);
  const all = names.join(', ');
  if (bytes(all) <= AUTHORS_BYTES) return all;
  let kept = '';
  for (const name of names) {
    const longer = kept ? `${kept}, ${name}` : name;
    if (bytes(longer) > AUTHORS_BYTES) break;
    kept = longer;
  }
  return `${kept || cutToBytes(names[0]!, AUTHORS_BYTES - bytes(AUTHORS_CUT))}${AUTHORS_CUT}`;
}

/** The series number with at least two digits before the point: 3 is "03", 1.5 is "01.5". */
function seriesIndex(number: number | null | undefined): string {
  if (typeof number !== 'number' || !Number.isFinite(number)) return '';
  const [whole, fraction] = String(number).split('.');
  return `${whole!.padStart(2, '0')}${fraction ? `.${fraction}` : ''}`;
}

/** The part of a file name after its last point, without the point; empty when there is none. */
function extensionOf(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  return dot === -1 ? '' : fileName.slice(dot + 1);
}

/** "Last, First" from the first of a list joined with `, `: the last word, then the others. */
function sortName(value: string): string {
  const first = value.split(', ')[0]!;
  const words = first.split(' ');
  return words.length < 2 ? first : `${words[words.length - 1]}, ${words.slice(0, -1).join(' ')}`;
}

function initial(value: string): string {
  const [character] = value;
  return character ? character.toUpperCase() : '';
}

function applyModifier(placeholder: Placeholder, value: string, modifier: Modifier): string {
  switch (modifier) {
    case 'first':
      return value.split(', ')[0]!;
    case 'sort':
      return sortName(value);
    case 'initial':
      return initial(placeholder === 'authors' ? sortName(value) : value);
    case 'upper':
      return value.toUpperCase();
    case 'lower':
      return value.toLowerCase();
  }
}

const PLACEHOLDER = /\{([^}:]+)(?::([^}]+))?\}/g;
const BLOCK = /<([^<>]*)>/g;

/** The value of each placeholder for a file with this name, of a book with this metadata, before any modifier. */
function placeholderValues(metadata: PatternMetadata, fileName: string): Record<Placeholder, string> {
  const year = /^(\d+)-/.exec(metadata.publishedDate ?? '')?.[1];
  return {
    title: cutToBytes(clean(metadata.title), VALUE_BYTES),
    subtitle: cutToBytes(clean(metadata.subtitle), VALUE_BYTES),
    authors: joinAuthors(metadata.authors),
    year: year ? String(Number(year)) : '',
    series: cutToBytes(clean(metadata.seriesName), VALUE_BYTES),
    seriesIndex: seriesIndex(metadata.seriesNumber),
    language: clean(metadata.language),
    publisher: cutToBytes(clean(metadata.publisher), VALUE_BYTES),
    isbn: clean(metadata.isbn13) || clean(metadata.isbn10),
    currentFilename: fileName,
    extension: extensionOf(fileName),
  };
}

/** A pattern that ends in a slash keeps the file's name in that folder. */
const completePattern = (pattern: string) => (/[/\\]$/.test(pattern) ? `${pattern}{currentFilename}` : pattern);

/**
 * The placeholders a pattern uses that this server knows, each once and in order, with the value each takes for a
 * file with this name, of a book with this metadata, before any modifier.
 */
export function patternValues(pattern: string, metadata: PatternMetadata, fileName: string): { placeholder: string; value: string }[] {
  const values = placeholderValues(metadata, fileName);
  const names = [...completePattern(pattern).matchAll(PLACEHOLDER)].map(([, name]) => name as Placeholder);
  return [...new Set(names.filter((name) => PLACEHOLDERS.includes(name)))].map((name) => ({ placeholder: name, value: values[name] }));
}

/**
 * Where a file of a book lands under a naming pattern, inside the library folder.
 *
 * @param pattern The library's naming pattern, as effectivePattern gives it.
 * @param metadata The book's metadata after the change.
 * @param fileName The file's current name, for `{currentFilename}` and the extension.
 */
export function resolvePattern(pattern: string, metadata: PatternMetadata, fileName: string): Resolution {
  const values = placeholderValues(metadata, fileName);
  const full = completePattern(pattern);

  const unknown = new Set<string>();
  for (const [, name, modifier] of full.matchAll(PLACEHOLDER)) {
    if (!PLACEHOLDERS.includes(name as Placeholder)) unknown.add(`{${name}}`);
    else if (modifier !== undefined && !MODIFIERS.includes(modifier as Modifier)) unknown.add(`the modifier ":${modifier}"`);
  }
  if (unknown.size > 0) {
    return {
      ok: false,
      reason: `The naming pattern uses ${[...unknown].join(', ')}, which this server cannot resolve as Grimmory would.`,
    };
  }

  const complete = (text: string) => [...text.matchAll(PLACEHOLDER)].every(([, name]) => values[name as Placeholder] !== '');
  const render = (text: string) =>
    text.replace(PLACEHOLDER, (_, name: Placeholder, modifier: Modifier | undefined) => {
      const value = values[name];
      return modifier && value ? applyModifier(name, value, modifier) : value;
    });

  // Grimmory reads the optional blocks once, innermost `<…>` only; brackets left over stay as they are. The else
  // part, after the first `|`, is used with whatever values it has.
  let resolved = '';
  let last = 0;
  for (const block of full.matchAll(BLOCK)) {
    resolved += render(full.slice(last, block.index));
    last = block.index + block[0].length;
    const [primary, ...rest] = block[1]!.split('|');
    if (complete(primary!)) resolved += render(primary!);
    else if (rest.length > 0) resolved += render(rest.join('|'));
  }
  resolved += render(full.slice(last));

  // A pattern that comes out empty, or as a bare name with a leading point, keeps the file's name.
  let path: string;
  if (resolved === '' || (resolved.startsWith('.') && !resolved.includes('/'))) {
    path = fileName;
  } else {
    const keepsName = /\{(currentFilename|extension)(:[^}]*)?\}/.test(full);
    const extension = values.extension;
    path = keepsName || extension === '' ? resolved : `${resolved}.${extension}`;
  }

  const parts = path.split('/').filter((part) => part !== '');
  const folders = parts
    .slice(0, -1)
    .map((folder) => cutToBytes(folder, NAME_BYTES).replace(/\.+$/, ''))
    .filter((folder) => folder !== '');
  const name = parts[parts.length - 1] ?? fileName;
  return { ok: true, path: [...folders, cutName(name)].join('/') };
}

/** A file name cut to NAME_BYTES, keeping the part from its last point on. */
function cutName(name: string): string {
  if (bytes(name) <= NAME_BYTES) return name;
  const dot = name.lastIndexOf('.');
  const extension = dot > 0 ? name.slice(dot) : '';
  return cutToBytes(name.slice(0, name.length - extension.length), NAME_BYTES - bytes(extension)) + extension;
}

/** A file's path inside its library folder, with `/` between folders; undefined when Grimmory gives no name. */
export function libraryPath(file: BookFile): string | undefined {
  if (!file.fileName) return undefined;
  const folder = (file.fileSubPath ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  return folder ? `${folder}/${file.fileName}` : file.fileName;
}

// ---------------------------------------------------------------------------
// The files of a book
// ---------------------------------------------------------------------------

/** A file of a book: where it is and where it would go, inside the library folder. Equal paths: it stays. */
export interface PlannedFile {
  from: string;
  to: string;
}

/** Where a book's files would go, or why this server cannot tell. */
export type BookMoves = { ok: true; moves: boolean; files: PlannedFile[] } | { ok: false; reason: string };

/** The metadata a change leaves a book with: the book's, with the change's fields set and the cleared ones empty. */
export function changedMetadata(
  metadata: BookMetadata | undefined,
  change: Partial<PatternMetadata> = {},
  clear: readonly string[] = [],
): PatternMetadata {
  const result: PatternMetadata = {};
  for (const field of PATTERN_FIELDS) {
    const value = clear.includes(field) ? undefined : (change[field] ?? metadata?.[field]);
    if (value !== undefined && value !== null) Object.assign(result, { [field]: value });
  }
  return result;
}

/**
 * Where Grimmory would put the files of a book with this metadata. Grimmory resolves the pattern for the primary
 * file first: when that gives its current path, no file moves. Otherwise each file in a book format goes to the
 * pattern's path with its own extension, and the other files go into the new folder under their own names.
 *
 * With `elsewhere`, the files go into another library folder, so every file moves, also one whose path inside the
 * folder stays the same.
 */
export function planBookMoves(book: Book, metadata: PatternMetadata, pattern: string, options: { elsewhere?: boolean } = {}): BookMoves {
  const primary = book.primaryFile;
  const formats = [primary, ...(book.alternativeFormats ?? [])].filter((file): file is BookFile => file !== undefined);
  const others = book.supplementaryFiles ?? [];
  const from = (file: BookFile) => libraryPath(file);
  if (!primary || [...formats, ...others].some((file) => from(file) === undefined)) {
    return { ok: false, reason: 'Grimmory does not list the name of every file of this book.' };
  }
  if (formats.some((file) => file.folderBased)) {
    return { ok: false, reason: 'The book is kept as a folder; this server cannot yet tell where Grimmory moves folders.' };
  }
  const target = resolvePattern(pattern, metadata, primary.fileName!);
  if (!target.ok) return target;
  if (!options.elsewhere && target.path === from(primary)) {
    return { ok: true, moves: false, files: [...formats, ...others].map((file) => ({ from: from(file)!, to: from(file)! })) };
  }

  const slash = target.path.lastIndexOf('/');
  const folder = slash === -1 ? '' : target.path.slice(0, slash + 1);
  const files: PlannedFile[] = [];
  for (const file of formats) {
    const to = file === primary ? target : resolvePattern(pattern, metadata, file.fileName!);
    if (!to.ok) return to;
    files.push({ from: from(file)!, to: to.path });
  }
  for (const file of others) files.push({ from: from(file)!, to: `${folder}${file.fileName}` });
  return { ok: true, moves: options.elsewhere === true || files.some((file) => file.from !== file.to), files };
}

/** A path as many volumes compare names: without regard to case or to how accented letters are encoded. */
export function foldPath(path: string): string {
  return path.normalize('NFC').toLowerCase();
}

/**
 * The paths that files of more than one book point at. Paths are compared within a library and without regard to
 * case or accent encoding (see foldPath).
 */
export function pathsInCommon(
  files: readonly { bookId: number; libraryId: number; path: string }[],
): { path: string; bookIds: number[] }[] {
  const owners = new Map<string, { path: string; bookIds: Set<number> }>();
  for (const { bookId, libraryId, path } of files) {
    const key = `${libraryId}:${foldPath(path)}`;
    const owner = owners.get(key) ?? { path, bookIds: new Set<number>() };
    owners.set(key, { path: owner.path, bookIds: owner.bookIds.add(bookId) });
  }
  return [...owners.values()]
    .filter((owner) => owner.bookIds.size > 1)
    .map((owner) => ({ path: owner.path, bookIds: [...owner.bookIds].sort((a, b) => a - b) }));
}
