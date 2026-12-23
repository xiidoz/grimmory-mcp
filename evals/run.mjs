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
 *   npm run evals -- --keep-temp           keep the conversations: the output names a temporary folder for each run,
 *                                          with the conversation in out/trace.jsonl; delete these folders afterwards
 *
 * It needs Docker and a signed-in Claude Code: `claude plugin eval` runs the cases, and every run is a conversation
 * that counts against the plan or the API key of whoever starts it. The costs it prints are list prices.
 *
 * A case is a folder evals/<skill>/<case>/ in the format of `claude plugin eval`
 * (https://code.claude.com/docs/en/plugin-evals): the question in prompt.md and its checks in graders/. The reports stay in
 * integration/.run/evals/ until Grimmory is started anew.
 */

import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { down, prepare, requireBuild, ROOT, RUN, saveLog, SEED, start } from '../integration/grimmory.mjs';

const CASES = dirname(fileURLToPath(import.meta.url));
const SKILLS = readdirSync(join(ROOT, 'skills'));
/** One folder per call, so that --reuse keeps the earlier reports to compare with. */
const OUT = join(RUN, 'evals', new Date().toISOString().replace(/\W/g, '-'));
/** Sees both libraries, has read some of the books and may change metadata. */
const ACCOUNT = 'librarian';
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
    'keep-temp': { type: 'boolean', default: false },
  },
});

/**
 * A plugin with the built server and the cases, and for "with" the skills. The server is a copy without skills/ next
 * to it, so that neither plugin offers them over MCP as well.
 */
function writePlugin(side) {
  const plugin = join(OUT, side);
  mkdirSync(join(plugin, '.claude-plugin'), { recursive: true });
  writeFileSync(join(plugin, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'grimmory', version: '0.0.0', description: 'Evaluation' }));
  cpSync(join(ROOT, 'dist'), join(plugin, 'server', 'dist'), { recursive: true });
  const env = { GRIMMORY_URL: '${EVAL_GRIMMORY_URL}', GRIMMORY_USERNAME: '${EVAL_GRIMMORY_USERNAME}', GRIMMORY_PASSWORD: '${EVAL_GRIMMORY_PASSWORD}' };
  const server = { command: process.execPath, args: [join(plugin, 'server', 'dist', 'index.js')], env };
  writeFileSync(join(plugin, '.mcp.json'), JSON.stringify({ mcpServers: { grimmory: server } }));

  for (const skill of SKILLS) {
    if (side === 'with') cpSync(join(ROOT, 'skills', skill), join(plugin, 'skills', skill), { recursive: true });
    if (!existsSync(join(CASES, skill))) continue;
    cpSync(join(CASES, skill), join(plugin, 'evals', skill), { recursive: true });
    if (side === 'without') continue;
    for (const name of readdirSync(join(CASES, skill))) {
      // With "min: 0" the check always passes, and its explanation says how often the skill was used.
      for (const used of SKILLS) {
        const check = `---\ntype: tool_used\ntool: Skill\ninput_match: '${used}'\nmin: 0\nweight: 0.001\n---\n`;
        writeFileSync(join(plugin, 'evals', skill, name, 'graders', `${USED}${used}.md`), check);
      }
    }
  }
  return plugin;
}

/** Runs the cases with one plugin, its output marked with the side, and resolves with the exit code: 0 when every run finished. */
function evaluate(side, seed) {
  const plugin = writePlugin(side);
  const { username, password } = seed.accounts[ACCOUNT];
  // No score fails the run (threshold 0): the comparison is the result.
  const args = ['plugin', 'eval', plugin, '--trust-plugin', '--no-publish', '--ablation', 'none', '--mocks', 'off', '--threshold', '0'];
  args.push('--model', options.model, '--runs', options.runs, '--concurrency', '3', '--output-dir', join(OUT, `${side}-report`));
  if (options['max-cost-usd']) args.push('--max-cost-usd', String(Number(options['max-cost-usd']) / 2));
  if (options.case) args.push('--case', options.case);
  if (options['keep-temp']) args.push('--keep-temp');
  args.push('--allow-tools', 'mcp__plugin_grimmory_grimmory__*');
  return new Promise((resolve, reject) => {
    const env = { ...process.env, EVAL_GRIMMORY_URL: seed.url, EVAL_GRIMMORY_USERNAME: username, EVAL_GRIMMORY_PASSWORD: password };
    const child = spawn('claude', args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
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

/** What one side came to, or undefined when it ended without a result. */
function readResult(side) {
  const file = join(OUT, `${side}-report`, 'aggregate-result.json');
  if (!existsSync(file)) return undefined;
  const result = JSON.parse(readFileSync(file, 'utf8'));
  const cases = result.cases.map(({ name, arms: { with: runs } }) => {
    return { name, score: mean(runs.map(scoreOf)), usd: mean(runs.map((run) => run.costUsd)), seconds: mean(runs.map((run) => run.durationSeconds)), skills: skillsUsed(runs) };
  });
  return { ...result, cases };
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
  console.log(`Reports: ${join(OUT, 'with-report', 'report.html')} and ${join(OUT, 'without-report', 'report.html')}`);
}

async function main() {
  requireBuild();
  if (!options.reuse) prepare();
  else if (!existsSync(SEED)) throw new Error('There is no Grimmory to reuse: start one with --keep first.');
  try {
    if (!options.reuse) await start();
    const seed = JSON.parse(readFileSync(SEED, 'utf8'));
    const codes = await Promise.all([evaluate('with', seed), evaluate('without', seed)]);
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
