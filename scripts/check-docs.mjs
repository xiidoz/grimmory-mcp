// Compare the README and the skills with the tools the server registers.
// Run after `npm run build`: it loads the built modules from dist/ and sends no requests.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

// Building the server needs no network; make sure nothing reaches one.
globalThis.fetch = () => Promise.reject(new Error('check-docs sends no requests'));

let lib;
try {
  lib = await import(new URL('../dist/lib.js', import.meta.url).href);
} catch (error) {
  console.error(`check-docs: cannot load dist/lib.js. Run npm run build first. (${error.message})`);
  process.exit(1);
}
const { createGrimmoryServer, GrimmoryClient, OPT_IN_TOOLS, parseEnabledTools } = lib;

const client = new GrimmoryClient({ baseUrl: 'http://127.0.0.1', username: 'check-docs', password: 'check-docs' });
const { tools } = createGrimmoryServer(client);
const registered = new Set(tools.registered);
const optIn = new Set(OPT_IN_TOOLS);

const problems = [];
const report = (where, message) => problems.push(`${where}: ${message}`);
const fullName = (name) => (name.startsWith('grimmory_') ? name : `grimmory_${name}`);

for (const name of OPT_IN_TOOLS) {
  if (!registered.has(name)) {
    report('src/tools/common.ts', `OPT_IN_TOOLS names ${name}, which the server does not register.`);
  }
}

// Every grimmory_* name in the text must be a registered tool.
function checkToolNames(file, text) {
  text.split('\n').forEach((line, index) => {
    // Claude Code names the tools mcp__<server>__grimmory_list_books, for example in allowed-tools.
    const unprefixed = line.replace(/mcp__[\w-]+__(?=grimmory_)/g, '');
    for (const [match] of unprefixed.matchAll(/(?<!\w)grimmory_\w+/g)) {
      const name = match.replace(/_+$/, '');
      if (name !== 'grimmory' && !registered.has(name)) {
        report(`${file}:${index + 1}`, `${name} is not a registered tool.`);
      }
    }
  });
}

/** Report every name in a GRIMMORY_MCP_ENABLE_TOOLS value that the server would ignore. */
function checkEnableValue(where, value) {
  if (value.includes('<')) return; // a placeholder such as <names>
  for (const name of parseEnabledTools(value).ignored) {
    if (name.startsWith('grimmory_')) continue; // checkToolNames reports these
    const what = registered.has(fullName(name.toLowerCase())) ? 'is always on' : 'is not a registered tool';
    report(where, `GRIMMORY_MCP_ENABLE_TOOLS ignores ${name}, which ${what}.`);
  }
}

// GRIMMORY_MCP_ENABLE_TOOLS=<names>, and quoted values after = or : with or without spaces: shell, PowerShell,
// TOML, YAML and JSON ("GRIMMORY_MCP_ENABLE_TOOLS": "<names>").
const ENABLE_VALUE = /GRIMMORY_MCP_ENABLE_TOOLS(?:=([\w,;]+)|"?\s*[=:]\s*(["'])(.*?)\2)/g;
// "(needs update_rating enabled)", also with several names, in backticks or not.
const TOOL_NAME = /[a-z][a-z0-9]*(?:_[a-z0-9]+)+/g;
const NAME = `\`?${TOOL_NAME.source}\`?`;
const NEEDS_ENABLED = new RegExp(`\\b[Nn]eeds (${NAME}(?:(?:, |,? and )${NAME})*) enabled\\b`, 'g');

// Examples that enable tools must name opt-in tools, fenced code blocks included.
function checkEnableExamples(file, text) {
  text.split('\n').forEach((line, index) => {
    const where = `${file}:${index + 1}`;
    for (const match of line.matchAll(ENABLE_VALUE)) checkEnableValue(where, match[1] ?? match[3]);
    for (const [, list] of line.matchAll(NEEDS_ENABLED)) {
      for (const [name] of list.matchAll(TOOL_NAME)) {
        const full = fullName(name);
        if (registered.has(full) && !optIn.has(full)) {
          report(where, `says ${name} needs to be enabled, but it is always on.`);
        } else if (!registered.has(full) && !name.startsWith('grimmory_')) {
          report(where, `${name} is not a registered tool.`); // checkToolNames reports grimmory_* names
        }
      }
    }
  });
}

// ---------------------------------------------------------------------------
// README
// ---------------------------------------------------------------------------

const README = 'README.md';
const readme = readFileSync(join(root, README), 'utf8').replace(/\r\n?/g, '\n');
checkToolNames(README, readme);
checkEnableExamples(README, readme);

// Lines outside fenced code blocks and HTML comments, with their line numbers.
const prose = [];
let fence;
let fenceLine = 0;
let comment = false;
let commentLine = 0;
readme.split('\n').forEach((line, index) => {
  if (fence) {
    // As in CommonMark: the same character, at least as many, and nothing after it.
    const close = line.match(/^\s*(`{3,}|~{3,})\s*$/)?.[1];
    if (close?.[0] === fence[0] && close.length >= fence.length) fence = undefined;
    return;
  }
  const open = comment ? undefined : line.match(/^\s*(`{3,}|~{3,})(.*)/);
  if (open && !(open[1][0] === '`' && open[2].includes('`'))) {
    fence = open[1];
    fenceLine = index + 1;
    return;
  }
  // Leave out what <!-- ... --> hides, also across lines.
  const text = `${comment ? '<!--' : ''}${line}`.replace(/<!--.*?-->/g, '');
  const start = text.indexOf('<!--');
  if (start !== -1 && !comment) commentLine = index + 1;
  comment = start !== -1;
  const kept = comment ? text.slice(0, start) : text;
  if (kept === line || kept.trim()) prose.push({ number: index + 1, text: kept });
});
// An unclosed fence or comment runs to the end of the file, so nothing after it would be checked.
if (fence) report(`${README}:${fenceLine}`, 'this code fence is never closed.');
if (comment) report(`${README}:${commentLine}`, 'this HTML comment is never closed.');

/** The prose lines of a `## title` section, or undefined when there is none. */
function section(title, required) {
  const start = prose.findIndex((line) => line.text.trim() === `## ${title}`);
  if (start === -1) {
    if (required) report(README, `has no "## ${title}" section.`);
    return undefined;
  }
  const end = prose.findIndex((line, index) => index > start && /^#{1,2} /.test(line.text));
  return prose.slice(start + 1, end === -1 ? undefined : end);
}

const toolsSection = section('Tools', true);
const optInSection = section('Opt-in tools', true);

// The tool tables: one row per registered tool, "Opt-in." exactly on the opt-in tools.
if (toolsSection) {
  const rows = new Map();
  for (const { number, text } of toolsSection) {
    if (!text.trim().startsWith('|')) continue;
    const cells = text.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((cell) => cell.trim());
    const name = cells[0].match(/^`(grimmory_\w+)`$/)?.[1];
    if (!name) continue;
    if (rows.has(name)) report(`${README}:${number}`, `the tool tables list ${name} twice.`);
    rows.set(name, { number, description: cells[1] ?? '' });
  }
  for (const [name, { number, description }] of rows) {
    const where = `${README}:${number}`;
    if (!registered.has(name)) continue; // reported by checkToolNames
    const marked = description.startsWith('Opt-in.');
    if (optIn.has(name) && !marked) report(where, `${name} is opt-in, but its row does not start with "Opt-in.".`);
    if (!optIn.has(name) && marked) report(where, `${name} is always on, but its row starts with "Opt-in.".`);
  }
  for (const name of tools.registered) {
    if (!rows.has(name)) report(README, `the tool tables lack ${name}.`);
  }
}

const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven',
  'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];

/** The count a sentence such as "Seven delete data ...:" states for the list after it. */
function statedCount(sentence) {
  if (!sentence.endsWith(':')) return undefined;
  const first = sentence.match(/^\w+/)?.[0].toLowerCase();
  if (first === undefined) return undefined;
  if (/^\d+$/.test(first)) return Number(first);
  const index = NUMBER_WORDS.indexOf(first);
  return index === -1 ? undefined : index;
}

// The opt-in section: its lines that hold only tool names list exactly OPT_IN_TOOLS.
if (optInSection) {
  const listed = new Map();
  let previous = '';
  for (const { number, text } of optInSection) {
    const names = [...text.matchAll(/`([a-z0-9_]+)`/g)].map((match) => fullName(match[1]));
    const rest = text.replace(/`[a-z0-9_]+`/g, '').replace(/\band\b/g, '').replace(/[\s,.;]/g, '');
    if (names.length > 0 && rest === '') {
      const count = statedCount(previous);
      if (count !== undefined && count !== names.length) {
        const message = `this list holds ${names.length} tools, but the sentence before it says ${count}.`;
        report(`${README}:${number}`, message);
      }
      for (const name of names) {
        if (listed.has(name)) report(`${README}:${number}`, `the opt-in section lists ${name} twice.`);
        listed.set(name, number);
      }
    }
    if (text.trim()) previous = text.trim();
  }
  if (listed.size === 0) {
    report(README, 'the opt-in section has no line that lists the opt-in tools.');
  } else {
    for (const name of OPT_IN_TOOLS) {
      if (!listed.has(name)) report(README, `the opt-in section does not list ${name}.`);
    }
    for (const [name, number] of listed) {
      if (!optIn.has(name)) report(`${README}:${number}`, `the opt-in section lists ${name}, which is not opt-in.`);
    }
  }
}

// These sections name tools without the grimmory_ prefix.
for (const lines of [section('Permissions'), optInSection, section('Safety')]) {
  for (const { number, text } of lines ?? []) {
    for (const [, name] of text.matchAll(/`([a-z][a-z0-9]*(?:_[a-z0-9]+)+)`/g)) {
      if (!name.startsWith('grimmory_') && !registered.has(fullName(name))) {
        report(`${README}:${number}`, `${name} is not a registered tool.`);
      }
    }
  }
}

// The example in the Configuration table's GRIMMORY_MCP_ENABLE_TOOLS row.
for (const { number, text } of prose) {
  if (!text.trim().startsWith('| `GRIMMORY_MCP_ENABLE_TOOLS`')) continue;
  for (const [, value] of text.matchAll(/\bfor example `([^`]+)`/gi)) checkEnableValue(`${README}:${number}`, value);
}

// The counts the README states: "52 tools", "21 of them stay off", "These 21 write tools stay hidden".
const expected = { tools: tools.registered.length, off: tools.disabled.length };
const COUNTS = [
  { kind: 'tools', pattern: /\b(\d+) tools\b(?! stay)/g },
  { kind: 'off', pattern: /\b(\d+) (?:of them|(?:opt-in |write )?tools) stay (?:off|hidden)\b/g },
  { kind: 'off', pattern: /\b(\d+) opt-in tools\b(?! stay)/g },
];
const stated = { tools: 0, off: 0 };
for (const { number, text } of prose) {
  for (const { kind, pattern } of COUNTS) {
    for (const match of text.matchAll(pattern)) {
      stated[kind] += 1;
      if (Number(match[1]) !== expected[kind]) {
        const truth =
          kind === 'tools' ? `the server registers ${expected.tools} tools` : `${expected.off} tools are opt-in`;
        report(`${README}:${number}`, `says "${match[0]}", but ${truth}.`);
      }
    }
  }
}
if (stated.tools === 0) {
  report(README, `states the number of tools nowhere this script recognises ("${expected.tools} tools").`);
}
if (stated.off === 0) {
  report(README, `states nowhere this script recognises how many tools stay off ("${expected.off} of them stay off").`);
}

// ---------------------------------------------------------------------------
// Skills (their test-results.md files are upstream leftovers and not checked)
// ---------------------------------------------------------------------------

const skillsDir = join(root, 'skills');
const skillFiles = existsSync(skillsDir)
  ? readdirSync(skillsDir, { recursive: true })
      .map((path) => `skills/${path.split(sep).join('/')}`)
      .filter((path) => path.endsWith('/SKILL.md') || /\/evals\/[^/]+\.json$/.test(path))
      .sort()
  : [];
for (const file of skillFiles) {
  const text = readFileSync(join(root, file), 'utf8').replace(/\r\n?/g, '\n');
  checkToolNames(file, text);
  checkEnableExamples(file, text);
}

if (problems.length > 0) {
  for (const problem of problems) console.error(problem);
  console.error(`check-docs: ${problems.length} mismatch(es) between the docs and the registered tools.`);
  process.exitCode = 1;
} else {
  console.log(
    `check-docs: ${README} and ${skillFiles.length} skill files match the ${expected.tools} registered tools ` +
      `(${expected.off} opt-in).`,
  );
}
