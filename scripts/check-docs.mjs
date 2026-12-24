// Compare the README, the skills and their evaluation cases with the tools the server registers.
// Run after `npm run build`: it loads the built modules from dist/ and sends no requests.

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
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
const { createGrimmoryServer, GrimmoryClient, parseToolNames, PERMISSION_LABELS } = lib;

const client = new GrimmoryClient({ baseUrl: 'http://127.0.0.1', username: 'check-docs', password: 'check-docs' });
const { tools } = createGrimmoryServer(client);
const registered = new Set(tools.registered);

const problems = [];
const report = (where, message) => problems.push(`${where}: ${message}`);
const fullName = (name) => (name.startsWith('grimmory_') ? name : `grimmory_${name}`);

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

/** Report every name in a GRIMMORY_MCP_DISABLE_TOOLS value that is not a registered tool. */
function checkDisableValue(where, value) {
  if (value.includes('<')) return; // a placeholder such as <names>
  for (const name of parseToolNames(value)) {
    if (!registered.has(name)) report(where, `GRIMMORY_MCP_DISABLE_TOOLS names ${name}, which is not a registered tool.`);
  }
}

// GRIMMORY_MCP_DISABLE_TOOLS=<names>, and quoted values after = or : with or without spaces: shell, PowerShell,
// TOML, YAML and JSON ("GRIMMORY_MCP_DISABLE_TOOLS": "<names>").
const DISABLE_VALUE = /GRIMMORY_MCP_DISABLE_TOOLS(?:=([\w,;]+)|"?\s*[=:]\s*(["'])(.*?)\2)/g;

// Examples that turn tools off must name registered tools, fenced code blocks included. Since every tool is on,
// nothing may say that a tool is opt-in or needs to be enabled.
function checkToolSwitches(file, text, { enableNote = false } = {}) {
  text.split('\n').forEach((line, index) => {
    const where = `${file}:${index + 1}`;
    for (const match of line.matchAll(DISABLE_VALUE)) checkDisableValue(where, match[1] ?? match[3]);
    if (/\bopt-in\b|\bneeds [\w`, ]+ enabled\b/i.test(line) && !(enableNote && line.includes('has no effect any more'))) {
      report(where, 'says a tool is opt-in or must be enabled, but every tool is on.');
    }
    if (line.includes('GRIMMORY_MCP_ENABLE_TOOLS') && !(enableNote && line.includes('has no effect any more'))) {
      report(where, 'names GRIMMORY_MCP_ENABLE_TOOLS, which has no effect any more.');
    }
  });
}

// ---------------------------------------------------------------------------
// README
// ---------------------------------------------------------------------------

const README = 'README.md';
const readme = readFileSync(join(root, README), 'utf8').replace(/\r\n?/g, '\n');
checkToolNames(README, readme);
checkToolSwitches(README, readme, { enableNote: true });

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
const switchesSection = section('Turning tools off', true);

// The tool tables: one row per registered tool.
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
    if (!description) report(where, `the row of ${name} has no description.`);
  }
  for (const name of tools.registered) {
    if (!rows.has(name)) report(README, `the tool tables lack ${name}.`);
  }
}

// The permissions table: each tool that needs a permission in the row of that permission, and only there.
const permissionsSection = section('Permissions', true);
/** "Manage Library", or "Manage Library" and "Move/Organize Files". */
const permissionNames = (permissions) => permissions.map((permission) => `"${PERMISSION_LABELS[permission]}"`).join(' and ');
if (permissionsSection) {
  const byLabel = new Map(Object.entries(PERMISSION_LABELS).map(([permission, label]) => [label, permission]));
  const listed = new Map();
  for (const { number, text } of permissionsSection) {
    if (!text.trim().startsWith('|')) continue;
    const cells = text.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((cell) => cell.trim());
    if (cells.length < 2 || /^-+$/.test(cells[0]) || cells[0] === 'Grimmory permission') continue;
    const where = `${README}:${number}`;
    // A row of several permissions, such as "Manage Library and Move/Organize Files", lists the tools that need all.
    const labels = cells[0].startsWith('none') ? [] : cells[0].split(' and ');
    const unknown = labels.filter((label) => !byLabel.has(label));
    if (unknown.length > 0) {
      report(where, `"${unknown.join('", "')}" is not one of Grimmory's permissions.`);
      continue;
    }
    const permissions = labels.map((label) => byLabel.get(label)).sort();
    for (const [, name] of cells[1].matchAll(/`([a-z][a-z0-9_]*)`/g)) {
      const tool = fullName(name);
      if (!registered.has(tool)) continue; // reported below
      listed.set(tool, permissions);
      const needed = [...(tools.permissions.get(tool) ?? [])].sort();
      if (needed.join() !== permissions.join()) {
        report(where, `lists ${name} under "${cells[0]}", but it needs ${needed.length > 0 ? permissionNames(needed) : 'no permission'}.`);
      }
    }
  }
  for (const [tool, permissions] of tools.permissions) {
    if (!listed.has(tool)) report(README, `the permissions table lacks ${tool}, which needs ${permissionNames(permissions)}.`);
  }
}

// These sections name tools without the grimmory_ prefix.
for (const lines of [permissionsSection, switchesSection, section('Safety')]) {
  for (const { number, text } of lines ?? []) {
    for (const [, name] of text.matchAll(/`([a-z][a-z0-9]*(?:_[a-z0-9]+)+)`/g)) {
      if (!name.startsWith('grimmory_') && !registered.has(fullName(name))) {
        report(`${README}:${number}`, `${name} is not a registered tool.`);
      }
    }
  }
}

// The example in the Configuration table's GRIMMORY_MCP_DISABLE_TOOLS row, and the names in the switches section.
for (const { number, text } of [...prose.filter(({ text }) => text.trim().startsWith('| `GRIMMORY_MCP_DISABLE_TOOLS`')), ...(switchesSection ?? [])]) {
  for (const [, value] of text.matchAll(/\bfor example `([^`]+)`/gi)) checkDisableValue(`${README}:${number}`, value);
}

// The number of tools the README states, such as "53 tools".
const expected = tools.registered.length;
let stated = 0;
for (const { number, text } of prose) {
  for (const match of text.matchAll(/\b(\d+) tools\b/g)) {
    stated += 1;
    if (Number(match[1]) !== expected) {
      report(`${README}:${number}`, `says "${match[0]}", but the server registers ${expected} tools.`);
    }
  }
}
if (stated === 0) report(README, `states the number of tools nowhere this script recognises ("${expected} tools").`);

// ---------------------------------------------------------------------------
// Skills
// ---------------------------------------------------------------------------

const skills = readdirSync(join(root, 'skills')).sort();
const namedInSkills = new Set();
for (const skill of skills) {
  const file = `skills/${skill}/SKILL.md`;
  const text = readFileSync(join(root, file), 'utf8').replace(/\r\n?/g, '\n');
  checkToolNames(file, text);
  checkToolSwitches(file, text);
  for (const [name] of text.matchAll(/(?<!\w)grimmory_\w+/g)) namedInSkills.add(name);
}
// The server leaves out a tool whose permission the account lacks. The skills say what a missing tool means, but only
// of those they name.
for (const tool of tools.permissions.keys()) {
  if (!namedInSkills.has(tool)) report('skills/', `no skill names ${tool}, which is missing from the tools when the account lacks its permission.`);
}

// The evaluation cases: evals/<skill>/<case>/ with the question in prompt.md and the checks in graders/.
const caseFiles = readdirSync(join(root, 'evals'), { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
  .map((entry) => relative(root, join(entry.parentPath, entry.name)).split(sep).join('/'));
for (const file of caseFiles) {
  const text = readFileSync(join(root, file), 'utf8').replace(/\r\n?/g, '\n');
  checkToolNames(file, text);
  if (!skills.includes(file.split('/')[1])) report(file, 'belongs to no skill in skills/, so npm run evals leaves it out.');
}
const cases = caseFiles.filter((file) => file.endsWith('/prompt.md')).length;

// The README's table of the skills: one row per skill, and none for others.
const skillRows = (section('Skills', true) ?? []).flatMap(({ text }) => text.match(/^\| `(grimmory-[a-z-]+)` \|/)?.[1] ?? []);
for (const skill of skills) if (!skillRows.includes(skill)) report(README, `the table of skills lacks ${skill}.`);
for (const row of skillRows) if (!skills.includes(row)) report(README, `the table of skills names ${row}, which is not in skills/.`);

if (problems.length > 0) {
  for (const problem of problems) console.error(problem);
  console.error(`check-docs: ${problems.length} mismatch(es) between the docs and the registered tools.`);
  process.exitCode = 1;
} else {
  console.log(
    `check-docs: ${README}, ${skills.length} skills and ${cases} evaluation case(s) match the ${expected} registered tools.`,
  );
}
