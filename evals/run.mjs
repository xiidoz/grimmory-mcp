#!/usr/bin/env node
/**
 * Measures what the skills in skills/ add to the tools: asks Claude the questions in evals/ about the test library,
 * once with the skills and once with the server's tools alone, and prints both scores.
 *
 *   npm run evals                          build, then every case three times with and three times without the skills
 *   npm run evals -- --case <glob>         only the cases whose name matches
 *   npm run evals -- --runs <n>            how often each case runs per side (default 3)
 *   npm run evals -- --model <model>       the model that answers (default sonnet)
 *   npm run evals -- --max-cost-usd <usd>  start no more runs once they have cost this much
 *   npm run evals -- --keep                leave Grimmory running afterwards
 *   npm run evals -- --reuse               use the Grimmory that --keep left running
 *
 * It needs Docker and a signed-in Claude Code: `claude plugin eval` runs the cases, and every run is a conversation
 * that counts against the plan or the API key of whoever starts it. The costs it prints are list prices.
 *
 * A case is a folder evals/<skill>/<case>/ in the format of `claude plugin eval`
 * (https://code.claude.com/docs/en/plugin-evals): the question in prompt.md and its checks in graders/. The reports
 * and the conversations stay in integration/.run/evals/ until Grimmory is started anew.
 */

import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { changesMetadata, createReader } from './account.mjs';
import { down, prepare, requireBuild, ROOT, RUN, saveLog, SEED, start } from '../integration/grimmory.mjs';

const CASES = dirname(fileURLToPath(import.meta.url));
const SKILLS = readdirSync(join(ROOT, 'skills'));
/** One folder per call, so that --reuse keeps the earlier reports to compare with. */
const OUT = join(RUN, 'evals', new Date().toISOString().replace(/\W/g, '-'));
const SERVER = join(OUT, 'server');
const ACCOUNTS = join(OUT, 'accounts');
/** The names of the checks that count how often a skill was used; the score leaves them out. */
const USED = 'used-';

const { values: options } = parseArgs({
  options: {
    case: { type: 'string' },
    runs: { type: 'string', default: '3' },
    model: { type: 'string', default: 'sonnet' },
    'max-cost-usd': { type: 'string' },
    keep: { type: 'boolean', default: false },
    reuse: { type: 'boolean', default: false },
  },
});

/** The cases to run: the skill each belongs to, by the case's name. */
const cases = new Map(SKILLS.filter((skill) => existsSync(join(CASES, skill))).flatMap((skill) => readdirSync(join(CASES, skill)).map((name) => [name, skill])));
if (options.case) {
  const wanted = new RegExp(`^${options.case.replace(/[^\w*-]/g, '\\$&').replaceAll('*', '.*')}$`);
  for (const name of [...cases.keys()].filter((name) => !wanted.test(name))) cases.delete(name);
}
/**
 * Each group is a call of `claude plugin eval` per side. The runs of the first group overlap; a case that changes
 * metadata has a group of its own, whose runs follow one another.
 */
const groups = [
  { group: 'reading', names: [...cases.keys()].filter((name) => !changesMetadata(name)), concurrency: 3 },
  ...[...cases.keys()].filter(changesMetadata).map((name) => ({ group: name, names: [name], concurrency: 1, metadataOf: name })),
].filter(({ names }) => names.length > 0);

/** Makes an account for every run, before the first one starts, so that a run does not wait for its account. */
async function writeAccounts() {
  mkdirSync(ACCOUNTS, { recursive: true });
  const seed = JSON.parse(readFileSync(SEED, 'utf8'));
  let left = cases.size * Number(options.runs) * 2;
  const makeSome = async () => {
    while (left-- > 0) {
      const account = await createReader(seed);
      writeFileSync(join(ACCOUNTS, `${account.username}.json`), JSON.stringify(account));
    }
  };
  await Promise.all(Array.from({ length: 6 }, makeSome));
}

/**
 * A plugin with a group's cases and the built server, and for "with" the skills. The server is a copy without skills/
 * next to it, so that neither plugin offers them over MCP as well.
 */
function writePlugin(side, { group, names, metadataOf }) {
  const plugin = join(OUT, side, group, 'plugin');
  mkdirSync(join(plugin, '.claude-plugin'), { recursive: true });
  writeFileSync(join(plugin, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'grimmory', version: '0.0.0', description: 'Evaluation' }));
  const args = [join(CASES, 'server.mjs'), join(SERVER, 'dist', 'index.js'), SEED, ACCOUNTS, ...(metadataOf ? [metadataOf] : [])];
  writeFileSync(join(plugin, '.mcp.json'), JSON.stringify({ mcpServers: { grimmory: { command: process.execPath, args } } }));
  const save = [process.execPath, join(CASES, 'save-conversation.mjs'), CASES, join(OUT, side, 'conversations')];
  const command = save.map((part) => `"${part.replaceAll('\\', '/')}"`).join(' ');
  mkdirSync(join(plugin, 'hooks'));
  writeFileSync(join(plugin, 'hooks', 'hooks.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command }] }] } }));

  if (side === 'with') cpSync(join(ROOT, 'skills'), join(plugin, 'skills'), { recursive: true });
  for (const name of names) {
    const target = join(plugin, 'evals', name);
    cpSync(join(CASES, cases.get(name), name), target, { recursive: true });
    if (side === 'without') continue;
    // With "min: 0" the check always passes, and its explanation says how often the skill was used.
    for (const skill of SKILLS) {
      const check = `---\ntype: tool_used\ntool: Skill\ninput_match: '${skill}'\nmin: 0\nweight: 0.001\n---\n`;
      writeFileSync(join(target, 'graders', `${USED}${skill}.md`), check);
    }
  }
  return plugin;
}

const reportOf = (side, { group }) => join(OUT, side, group, 'report');

/** Runs a group's cases on one side, its output marked with the side, and resolves with the exit code: 0 when every run finished. */
function evaluate(side, group) {
  // No score fails the run (threshold 0): the comparison is the result.
  const args = ['plugin', 'eval', writePlugin(side, group), '--trust-plugin', '--no-publish', '--ablation', 'none', '--mocks', 'off', '--threshold', '0'];
  args.push('--model', options.model, '--runs', options.runs, '--concurrency', String(group.concurrency), '--output-dir', reportOf(side, group));
  if (options['max-cost-usd']) args.push('--max-cost-usd', String((Number(options['max-cost-usd']) / 2) * (group.names.length / cases.size)));
  args.push('--allow-tools', 'mcp__plugin_grimmory_grimmory__*');
  return new Promise((resolve, reject) => {
    const child = spawn('claude', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    for (const stream of [child.stdout, child.stderr]) {
      createInterface({ input: stream }).on('line', (line) => {
        if (!line.includes(` ${USED}`)) console.log(`[${side}] ${line}`);
      });
    }
    child.on('error', (error) => reject(error.code === 'ENOENT' ? new Error('There is no program `claude`: install Claude Code first.') : error));
    child.on('close', resolve);
  });
}

const sum = (values) => values.reduce((total, value) => total + value, 0);
const mean = (values) => sum(values) / values.length;

/** The share of a run's checks that passed, by weight. A run that broke off has no checks and scores 0. */
function scoreOf(run) {
  const checks = run.graders.filter(({ name }) => !name.startsWith(USED));
  return checks.length === 0 ? 0 : sum(checks.filter(({ passed }) => passed).map(({ weight }) => weight)) / sum(checks.map(({ weight }) => weight));
}

/** "grimmory-insights 3/3": the skills used, each with the number of runs that used it. */
function skillsUsed(runs) {
  const used = (run, skill) => run.graders.some(({ name, explanation }) => name === `${USED}${skill}` && !/ called 0x /.test(explanation));
  return SKILLS.map((skill) => [skill, runs.filter((run) => used(run, skill)).length])
    .filter(([, count]) => count > 0)
    .map(([skill, count]) => `${skill} ${count}/${runs.length}`)
    .join(', ');
}

/** What one side came to over all groups, or undefined when a group ended without a result. */
function readResult(side) {
  const files = groups.map((group) => join(reportOf(side, group), 'aggregate-result.json'));
  if (!files.every((file) => existsSync(file))) return undefined;
  const results = files.map((file) => JSON.parse(readFileSync(file, 'utf8')));
  const summaries = results.flatMap((result) => result.cases).map(({ name, arms: { with: runs } }) => {
    return { name, score: mean(runs.map(scoreOf)), usd: mean(runs.map((run) => run.costUsd)), seconds: mean(runs.map((run) => run.durationSeconds)), skills: skillsUsed(runs) };
  });
  return {
    cases: [...cases.keys()].flatMap((name) => summaries.find((summary) => summary.name === name) ?? []),
    costUsd: sum(results.map((result) => result.costUsd)),
    claudeVersion: results[0].claudeVersion,
    partial: results.some((result) => result.partial),
  };
}

/** Prints the two results next to each other. */
function printComparison(withSkills, without) {
  const pairs = withSkills.cases.flatMap((a) => {
    const b = without.cases.find(({ name }) => name === a.name);
    return b ? [[a, b]] : [];
  });
  const difference = (value) => `${value < 0 ? '-' : '+'}${Math.abs(value).toFixed(2)}`;
  const cells = (name, a, b, skills) => [
    name,
    a.score.toFixed(2),
    b.score.toFixed(2),
    difference(a.score - b.score),
    `$${a.usd.toFixed(3)} ${a.seconds.toFixed(0)} s`,
    `$${b.usd.toFixed(3)} ${b.seconds.toFixed(0)} s`,
    skills,
  ];
  const average = (index) => Object.fromEntries(['score', 'usd', 'seconds'].map((key) => [key, mean(pairs.map((pair) => pair[index][key]))]));
  const table = [
    ['Case', 'With skills', 'Without', 'Difference', 'A run with', 'A run without', 'Skills used'],
    ...pairs.map(([a, b]) => cells(a.name, a, b, a.skills || 'none')),
    cells('Mean', average(0), average(1), ''),
  ];
  const widths = table[0].map((_, column) => Math.max(...table.map((row) => row[column].length)));
  console.log();
  for (const row of table) console.log(row.map((cell, column) => cell.padEnd(widths[column])).join('  ').trimEnd());
  console.log(`\n${options.model}, Claude Code ${withSkills.claudeVersion}. All runs: $${(withSkills.costUsd + without.costUsd).toFixed(2)} at list prices.`);
  if (withSkills.partial || without.partial) console.log('Not every run took place, so the scores do not compare.');
  console.log(`Reports and conversations: ${OUT}`);
}

async function main() {
  if (cases.size === 0) throw new Error(`No case in evals/ is named ${options.case}.`);
  requireBuild();
  if (!options.reuse) prepare();
  else if (!existsSync(SEED)) throw new Error('There is no Grimmory to reuse: start one with --keep first.');
  try {
    if (!options.reuse) await start();
    cpSync(join(ROOT, 'dist'), join(SERVER, 'dist'), { recursive: true });
    await writeAccounts();
    const codes = await Promise.all(
      groups.map(async (group) => {
        if (group.metadataOf) return Math.max(await evaluate('with', group), await evaluate('without', group));
        return Math.max(...(await Promise.all([evaluate('with', group), evaluate('without', group)])));
      }),
    );
    const [withSkills, without] = [readResult('with'), readResult('without')];
    if (withSkills && without) printComparison(withSkills, without);
    return Math.max(...codes);
  } finally {
    saveLog();
    if (options.keep || options.reuse) console.log('Grimmory is left running. Remove it with: node integration/run.mjs --down');
    else down();
  }
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  },
);
