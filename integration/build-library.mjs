#!/usr/bin/env node
/**
 * Makes the integration test set in integration/library/ from integration/library/library.json.
 *
 * Run it by hand when the set is to change, then commit the files it writes; the tests only ever use the
 * committed files. It needs git, 7-Zip and ffmpeg, and RARLAB's Rar.exe for the CBR: without Rar.exe it keeps
 * the CBR that is already there. Each tool is looked up on PATH; SEVENZIP, RAR and FFMPEG override that.
 *
 * Standard Ebooks books are fetched from GitHub at the commit library.json names, edited where library.json
 * says so, and packed into an EPUB. Their cover is an SVG, from which Grimmory makes no cover, so the book gets
 * the JPEG of the painting that the repository also keeps. Everything else is made from scratch. Every archive this script writes
 * itself (EPUB, CBZ) is the same byte for byte on every run.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateRawSync } from 'node:zlib';

const HERE = dirname(fileURLToPath(import.meta.url));
const LIBRARY = join(HERE, 'library');
const MANIFEST = join(LIBRARY, 'library.json');
/** Every file this script writes carries this date, so that a rebuild changes nothing that did not change. */
const FIXED_DATE = new Date(Date.UTC(2026, 0, 1, 0, 0, 0));

// ---------------------------------------------------------------------------
// Tools

function findTool(envName, names, fallbacks = []) {
  const fromEnv = process.env[envName];
  if (fromEnv) return fromEnv;
  const finder = process.platform === 'win32' ? 'where' : 'which';
  for (const name of names) {
    try {
      const found = execFileSync(finder, [name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split(/\r?\n/)[0];
      if (found) return found.trim();
    } catch {
      // not on PATH
    }
  }
  return fallbacks.find((path) => existsSync(path));
}

function run(tool, args, options = {}) {
  execFileSync(tool, args, { stdio: ['ignore', 'ignore', 'pipe'], ...options });
}

// ---------------------------------------------------------------------------
// ZIP, as EPUB and CBZ need it: no ZIP64, UTF-8 names, fixed dates

function dosDateTime(date) {
  const time = (date.getUTCHours() << 11) | (date.getUTCMinutes() << 5) | (date.getUTCSeconds() >> 1);
  const day = ((date.getUTCFullYear() - 1980) << 9) | ((date.getUTCMonth() + 1) << 5) | date.getUTCDate();
  return { time, day };
}

/**
 * @param {{ name: string, data: Buffer, store?: boolean }[]} entries in the order they are written
 * @returns {Buffer}
 */
function zip(entries) {
  const { time, day } = dosDateTime(FIXED_DATE);
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const stored = entry.store === true;
    const body = stored ? entry.data : deflateRawSync(entry.data, { level: 9 });
    const crc = crc32(entry.data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(stored ? 0 : 8, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(day, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, body);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4); // version made by
    central.writeUInt16LE(20, 6); // version needed
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(stored ? 0 : 8, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(day, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);

    offset += 30 + name.length + body.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

/** Every file below `root`, as paths with forward slashes, sorted. */
function listFiles(root) {
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else files.push(relative(root, path).split(sep).join('/'));
    }
  };
  walk(root);
  return files.sort();
}

/** An EPUB from an unpacked one: `mimetype` first and stored, as the EPUB container requires. */
function packEpub(root) {
  const names = listFiles(root).filter((name) => name !== 'mimetype');
  return zip([
    { name: 'mimetype', data: readFileSync(join(root, 'mimetype')), store: true },
    ...names.map((name) => ({ name, data: readFileSync(join(root, name)) })),
  ]);
}

// ---------------------------------------------------------------------------
// Standard Ebooks

/** Fetches one commit of a Standard Ebooks repository into `dir` and checks that it is that commit. */
function fetchStandardEbook(git, repository, commit, dir) {
  mkdirSync(dir, { recursive: true });
  run(git, ['init', '-q', dir]);
  run(git, ['-C', dir, 'fetch', '-q', '--depth', '1', `https://github.com/standardebooks/${repository}.git`, commit]);
  run(git, ['-C', dir, '-c', 'advice.detachedHead=false', 'checkout', '-q', 'FETCH_HEAD']);
  const head = execFileSync(git, ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  if (head !== commit) throw new Error(`${repository}: fetched ${head}, expected ${commit}`);
}

/** Replaces exactly one match of `pattern` in `text`, or fails. */
function replaceOnce(text, pattern, replacement, what) {
  const matches = text.match(new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`));
  if (matches?.length !== 1) throw new Error(`${what}: expected one match of ${pattern}, found ${matches?.length ?? 0}`);
  return text.replace(pattern, replacement);
}

const xmlText = (value) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The edits library.json can ask for, applied to the text of content.opf. */
const OPF_EDITS = {
  /** Gives the single author another name, for example in another script. */
  author(opf, edit, what) {
    opf = replaceOnce(opf, /(<dc:creator id="author">)[^<]*(<\/dc:creator>)/, `$1${xmlText(edit.name)}$2`, what);
    return replaceOnce(opf, /(<meta property="file-as" refines="#author">)[^<]*(<\/meta>)/, `$1${xmlText(edit.fileAs)}$2`, what);
  },
  /** Turns several authors into one author entry that names them all, as some libraries have it. */
  joinAuthors(opf, edit, what) {
    const names = [...opf.matchAll(/<dc:creator id="(author-\d+)">([^<]*)<\/dc:creator>/g)];
    if (names.length < 2) throw new Error(`${what}: joinAuthors needs several authors`);
    const [first, ...rest] = names;
    for (const [, id] of rest) {
      opf = opf.replace(new RegExp(`^[^\\n]*(?:id="${id}"|refines="#${id}")[^\\n]*\\n`, 'gm'), '');
    }
    const joined = names.map(([, , name]) => name).join(edit.separator);
    opf = replaceOnce(opf, new RegExp(`(<dc:creator id="${first[1]}">)[^<]*(</dc:creator>)`), `$1${xmlText(joined)}$2`, what);
    return opf.replace(new RegExp(`(<meta property="file-as" refines="#${first[1]}">)[^<]*(</meta>)`), `$1${xmlText(joined)}$2`);
  },
  /** Adds an ISBN, written as given, after the book's own identifier. */
  isbn(opf, edit, what) {
    return replaceOnce(opf, /(<dc:identifier id="uid">[^<]*<\/dc:identifier>)/, `$1\n\t\t<dc:identifier id="isbn">urn:isbn:${edit.value}</dc:identifier>`, what);
  },
  /** Removes the language, which an EPUB must have but some do not. */
  noLanguage(opf, _edit, what) {
    return replaceOnce(opf, /^[^\n]*<dc:language>[^<]*<\/dc:language>[^\n]*\n/m, '', what);
  },
};

/** Replaces the SVG cover with the repository's JPEG of the painting. */
function useJpegCover(checkout, src, opf, what) {
  rmSync(join(src, 'epub', 'images', 'cover.svg'));
  writeFileSync(join(src, 'epub', 'images', 'cover.jpg'), readFileSync(join(checkout, 'images', 'cover.jpg')));
  opf = replaceOnce(
    opf,
    /<item href="images\/cover\.svg" id="cover\.svg" media-type="image\/svg\+xml" properties="cover-image"\/>/,
    '<item href="images/cover.jpg" id="cover.jpg" media-type="image/jpeg" properties="cover-image"/>',
    what,
  );
  const referencing = listFiles(src).filter(
    (name) => /\.(?:xhtml|ncx|css)$/.test(name) && readFileSync(join(src, name), 'utf8').includes('cover.svg'),
  );
  if (opf.includes('cover.svg')) referencing.push('epub/content.opf');
  if (referencing.length > 0) throw new Error(`${what}: ${referencing.join(', ')} still refer to cover.svg`);
  return opf;
}

function buildStandardEbook(git, book, work) {
  const { repository, commit, edits = [] } = book.source.standardEbooks;
  const checkout = join(work, repository);
  if (!existsSync(checkout)) fetchStandardEbook(git, repository, commit, checkout);
  const src = join(work, `${book.file.replace(/[^\w.-]+/g, '_')}.src`);
  rmSync(src, { recursive: true, force: true });
  copyTree(join(checkout, 'src'), src);
  const opfPath = join(src, 'epub', 'content.opf');
  let opf = useJpegCover(checkout, src, readFileSync(opfPath, 'utf8'), book.file);
  for (const edit of edits) {
    const apply = OPF_EDITS[edit.op];
    if (!apply) throw new Error(`${book.file}: unknown edit ${edit.op}`);
    opf = apply(opf, edit, book.file);
  }
  writeFileSync(opfPath, opf);
  return packEpub(src);
}

function copyTree(from, to) {
  for (const name of listFiles(from)) {
    mkdirSync(dirname(join(to, name)), { recursive: true });
    writeFileSync(join(to, name), readFileSync(join(from, name)));
  }
}

// ---------------------------------------------------------------------------
// Made from scratch

/** Public-domain texts the made books carry, a few lines each. */
const TEXTS = {
  'the-raven': [
    'Once upon a midnight dreary, while I pondered, weak and weary,',
    'Over many a quaint and curious volume of forgotten lore,',
    'While I nodded, nearly napping, suddenly there came a tapping,',
    'As of some one gently rapping, rapping at my chamber door.',
    '"\'Tis some visitor," I muttered, "tapping at my chamber door;',
    'Only this, and nothing more."',
  ],
  'the-art-of-war': [
    'I. Laying Plans',
    'Sun Tzu said: The art of war is of vital importance to the State.',
    'It is a matter of life and death, a road either to safety or to ruin.',
    'Hence it is a subject of inquiry which can on no account be neglected.',
  ],
};

/** A minimal EPUB 3 without cover, made from one of TEXTS. */
function makeEpub(book) {
  const { text, title, author, language, date } = book.source.made;
  const lines = TEXTS[text];
  if (!lines) throw new Error(`${book.file}: unknown text ${text}`);
  const opf = [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">',
    '  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">',
    `    <dc:identifier id="uid">urn:grimmory-mcp:test-set:${text}</dc:identifier>`,
    `    <dc:title>${xmlText(title)}</dc:title>`,
    `    <dc:creator id="author">${xmlText(author)}</dc:creator>`,
    '    <meta property="role" refines="#author" scheme="marc:relators">aut</meta>',
    ...(language ? [`    <dc:language>${language}</dc:language>`] : []),
    ...(date ? [`    <dc:date>${date}</dc:date>`] : []),
    '    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>',
    '  </metadata>',
    '  <manifest>',
    '    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
    '    <item id="text" href="text.xhtml" media-type="application/xhtml+xml"/>',
    '  </manifest>',
    '  <spine><itemref idref="text"/></spine>',
    '</package>',
    '',
  ].join('\n');
  const page = (body) =>
    `<?xml version="1.0" encoding="utf-8"?>\n<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>${xmlText(title)}</title></head><body>${body}</body></html>\n`;
  const container =
    '<?xml version="1.0" encoding="utf-8"?>\n<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="EPUB/package.opf" media-type="application/oebps-package+xml"/></rootfiles></container>\n';
  return zip([
    { name: 'mimetype', data: Buffer.from('application/epub+zip'), store: true },
    { name: 'META-INF/container.xml', data: Buffer.from(container) },
    { name: 'EPUB/package.opf', data: Buffer.from(opf) },
    { name: 'EPUB/nav.xhtml', data: Buffer.from(page(`<nav epub:type="toc"><ol><li><a href="text.xhtml">${xmlText(title)}</a></li></ol></nav>`)) },
    { name: 'EPUB/text.xhtml', data: Buffer.from(page(`<h1>${xmlText(title)}</h1>${lines.map((line) => `<p>${xmlText(line)}</p>`).join('')}`)) },
  ]);
}

/** A PDF of one page per paragraph group, with its metadata in the Info dictionary. */
function makePdf(book) {
  const { text, info } = book.source.made;
  const lines = TEXTS[text];
  if (!lines) throw new Error(`${book.file}: unknown text ${text}`);
  const pdfString = (value) => `(${value.replace(/[\\()]/g, (c) => `\\${c}`)})`;
  const stream = ['BT', '/F1 14 Tf', '72 720 Td', '18 TL', ...lines.map((line) => `${pdfString(line)} '`), 'ET'].join('\n');
  const infoEntries = Object.entries(info).map(([key, value]) => `/${key} ${pdfString(value)}`);
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`,
    `<< ${infoEntries.join(' ')} >>`,
  ];
  let body = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n';
  const offsets = [];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(body, 'latin1'));
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(body, 'latin1');
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  body += offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info ${objects.length} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

/** Pages of plain shapes, made with ffmpeg: no font and nothing drawn by anyone else. */
function makeImage(ffmpeg, path, { width, height, colors }) {
  const [background, ...shapes] = colors;
  const boxes = shapes
    .map((color, index) => {
      const inset = 40 + index * 50;
      return `drawbox=x=${inset}:y=${inset}:w=${width - 2 * inset}:h=${Math.round(height / 3)}:color=${color}:t=fill`;
    })
    .join(',');
  run(ffmpeg, [
    '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', `color=c=${background}:s=${width}x${height}:d=1`,
    ...(boxes ? ['-vf', boxes] : []), '-frames:v', '1', '-q:v', '5',
    '-fflags', '+bitexact', '-flags:v', '+bitexact', path,
  ]);
}

const PAGE_COLORS = [
  ['0x1d3557', '0xf1faee', '0xe63946'],
  ['0x2a9d8f', '0xe9c46a', '0x264653'],
  ['0x6d597a', '0xeaac8b', '0xb56576'],
];

function comicInfo(fields) {
  const lines = Object.entries(fields).map(([key, value]) => `  <${key}>${xmlText(String(value))}</${key}>`);
  return `<?xml version="1.0" encoding="utf-8"?>\n<ComicInfo xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema">\n${lines.join('\n')}\n</ComicInfo>\n`;
}

/** A comic's files, made once and packed in every comic format. */
function comicFiles(ffmpeg, comic, id, work) {
  const dir = join(work, `comic-${id}`);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
    for (let page = 1; page <= comic.pages; page += 1) {
      makeImage(ffmpeg, join(dir, `page_${String(page).padStart(3, '0')}.jpg`), {
        width: 400, height: 600, colors: PAGE_COLORS[(page - 1) % PAGE_COLORS.length],
      });
    }
  }
  writeFileSync(join(dir, 'ComicInfo.xml'), comicInfo(comic.comicInfo));
  const names = ['ComicInfo.xml', ...listFiles(dir).filter((name) => name.endsWith('.jpg'))];
  for (const name of names) utimesSync(join(dir, name), FIXED_DATE, FIXED_DATE);
  return { dir, names };
}

function makeComic(tools, comics, book, work, target) {
  const id = book.source.made.comic;
  if (!comics[id]) throw new Error(`${book.file}: unknown comic ${id}`);
  const { dir, names } = comicFiles(tools.ffmpeg, comics[id], id, work);
  const format = book.format;
  if (format === 'cbz') return zip(names.map((name) => ({ name, data: readFileSync(join(dir, name)), store: true })));
  rmSync(target, { force: true });
  if (format === 'cb7') {
    run(tools.sevenZip, ['a', '-t7z', '-mx=9', '-mtm=off', '-mtc=off', '-mta=off', target, ...names], { cwd: dir });
  } else if (format === 'cbr') {
    run(tools.rar, ['a', '-idq', '-ep1', '-ma5', '-tl', target, ...names], { cwd: dir });
  } else {
    throw new Error(`${book.file}: unknown comic format ${format}`);
  }
  return undefined;
}

/** A short audiobook of tones, with tags, chapters and a cover, made with ffmpeg. */
function makeAudiobook(ffmpeg, book, work, target) {
  const { seconds, tags, chapters = [] } = book.source.made;
  const cover = join(work, `${book.file.replace(/[^\w.-]+/g, '_')}.cover.jpg`);
  makeImage(ffmpeg, cover, { width: 500, height: 500, colors: PAGE_COLORS[2] });
  const metadata = join(work, `${book.file.replace(/[^\w.-]+/g, '_')}.ffmeta`);
  const escape = (value) => String(value).replace(/[=;#\\\n]/g, (c) => `\\${c}`);
  const chapterLength = Math.floor((seconds * 1000) / Math.max(chapters.length, 1));
  writeFileSync(
    metadata,
    [
      ';FFMETADATA1',
      ...Object.entries(tags).map(([key, value]) => `${key}=${escape(value)}`),
      ...chapters.flatMap((title, index) => [
        '[CHAPTER]', 'TIMEBASE=1/1000', `START=${index * chapterLength}`, `END=${(index + 1) * chapterLength}`, `title=${escape(title)}`,
      ]),
      '',
    ].join('\n'),
  );
  const mp3 = book.format === 'mp3';
  rmSync(target, { force: true });
  run(ffmpeg, [
    '-y', '-loglevel', 'error',
    '-f', 'lavfi', '-i', `sine=frequency=330:sample_rate=22050:duration=${seconds}`,
    '-i', cover, '-i', metadata,
    '-map', '0:a', '-map', '1:v', '-map_metadata', '2', '-map_chapters', '2',
    ...(mp3 ? ['-c:a', 'libmp3lame', '-b:a', '32k', '-id3v2_version', '3'] : ['-c:a', 'aac', '-b:a', '24k', '-f', 'ipod']),
    '-ac', '1', '-c:v', mp3 ? 'mjpeg' : 'copy', '-disposition:v:0', 'attached_pic',
    '-fflags', '+bitexact', '-flags:a', '+bitexact', '-flags:v', '+bitexact',
    target,
  ]);
  return undefined;
}

// ---------------------------------------------------------------------------

function main() {
  const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8'));
  const tools = {
    git: findTool('GIT', ['git']),
    sevenZip: findTool('SEVENZIP', ['7z', '7zz'], ['C:\\Program Files\\7-Zip\\7z.exe']),
    rar: findTool('RAR', ['rar', 'Rar'], ['C:\\Program Files\\WinRAR\\Rar.exe']),
    ffmpeg: findTool('FFMPEG', ['ffmpeg']),
  };
  for (const [name, path] of Object.entries(tools)) {
    if (!path && name !== 'rar') throw new Error(`${name} not found: put it on PATH or set ${name === 'sevenZip' ? 'SEVENZIP' : name.toUpperCase()}`);
  }

  const work = mkdtempSync(join(tmpdir(), 'grimmory-mcp-library-'));
  try {
    for (const book of manifest.books) {
      const output = join(LIBRARY, ...book.file.split('/'));
      mkdirSync(dirname(output), { recursive: true });
      const before = existsSync(output) ? readFileSync(output) : undefined;

      let data;
      if (book.source.standardEbooks) {
        data = buildStandardEbook(tools.git, book, work);
      } else if (book.source.made?.kind === 'epub') {
        data = makeEpub(book);
      } else if (book.source.made?.kind === 'pdf') {
        data = makePdf(book);
      } else if (book.source.made?.kind === 'comic') {
        if (book.format === 'cbr' && !tools.rar) {
          console.warn(`${book.file}: Rar.exe not found, keeping the committed file`);
          continue;
        }
        data = makeComic(tools, manifest.comics, book, work, output);
      } else if (book.source.made?.kind === 'audiobook') {
        data = makeAudiobook(tools.ffmpeg, book, work, output);
      } else {
        throw new Error(`${book.file}: unknown source`);
      }
      if (data) writeFileSync(output, data);
      utimesSync(output, FIXED_DATE, FIXED_DATE);

      const after = readFileSync(output);
      console.log(`${before?.equals(after) ? 'same   ' : 'changed'} ${(after.length / 1024).toFixed(0).padStart(6)} KB  ${book.file}`);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  const total = manifest.books.reduce((sum, book) => {
    const path = join(LIBRARY, ...book.file.split('/'));
    return sum + (existsSync(path) ? statSync(path).size : 0);
  }, 0);
  console.log(`${manifest.books.length} books, ${(total / 1024 / 1024).toFixed(1)} MB in all`);
}

main();
