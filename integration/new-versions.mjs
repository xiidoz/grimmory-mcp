#!/usr/bin/env node
/**
 * Runs the integration tests against Grimmory versions newer than the one integration/compose.yaml pins, for the
 * workflow "New Grimmory versions" (.github/workflows/grimmory-versions.yml):
 *
 *   node integration/new-versions.mjs             test the newest release and the newest nightly, if not yet tested
 *   node integration/new-versions.mjs --dry-run   only say what would be tested
 *   node integration/new-versions.mjs --report    keep the issue about failures up to date from the last results
 *
 * The newest release is tested unless it is the pinned version or was tested before; the newest nightly image
 * (nightly-<date>-<commit>) when its commit was not tested before. What was tested, passed or not, is listed in
 * .grimmory-versions/tested.txt, which the workflow keeps in its cache. The results, and Grimmory's log of each
 * failed run, are written to .grimmory-versions/ as well; dist/ has to be built first. Fields that a new version adds
 * to Grimmory's answers do not fail its run; the results name them (see tests/integration/recorded.test.ts).
 */

import { spawnSync } from 'node:child_process';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const STATE = join(ROOT, '.grimmory-versions');
const TESTED = join(STATE, 'tested.txt');
const RESULTS = join(STATE, 'results.json');
const NEW_FIELDS = join(STATE, 'new-fields.txt');
const REPOSITORY = 'grimmory-tools/grimmory';
const IMAGE = `ghcr.io/${REPOSITORY}`;
const NIGHTLY = /^nightly-(\d{8})-([0-9a-f]+)$/;
const ISSUE_TITLE = 'The integration tests fail against a new Grimmory version';

// ---------------------------------------------------------------------------
// What there is to test

async function getJson(url, headers = {}) {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`GET ${url}: HTTP ${response.status}`);
  return response.json();
}

/** The version compose.yaml pins: the tag of its Grimmory image. */
function pinnedVersion() {
  const result = spawnSync('docker', ['compose', '--file', join(HERE, 'compose.yaml'), 'config', '--format', 'json'], {
    encoding: 'utf8',
    env: { ...process.env, GRIMMORY_IT_IMAGE: '', GRIMMORY_IT_BOOKS: STATE },
  });
  if (result.status !== 0) throw new Error(`docker compose config failed: ${result.stderr}`);
  const name = JSON.parse(result.stdout).services.grimmory.image.split('@')[0];
  return name.slice(name.lastIndexOf('/') + 1).split(':')[1];
}

async function latestRelease() {
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  const release = await getJson(`https://api.github.com/repos/${REPOSITORY}/releases/latest`, {
    Accept: 'application/vnd.github+json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  });
  return release.tag_name;
}

async function registryToken() {
  const { token } = await getJson(`https://ghcr.io/token?scope=repository:${REPOSITORY}:pull`);
  return token;
}

async function newestNightly(token) {
  const { tags } = await getJson(`https://ghcr.io/v2/${REPOSITORY}/tags/list?n=10000`, { Authorization: `Bearer ${token}` });
  return tags.filter((tag) => NIGHTLY.test(tag)).sort().at(-1);
}

/** The digest a tag points to now, so that the run tests exactly the image the results name. */
async function digestOf(token, tag) {
  const response = await fetch(`https://ghcr.io/v2/${REPOSITORY}/manifests/${tag}`, {
    method: 'HEAD',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json',
    },
    signal: AbortSignal.timeout(30_000),
  });
  const digest = response.headers.get('docker-content-digest');
  if (!response.ok || !digest) throw new Error(`No digest for ${IMAGE}:${tag}: HTTP ${response.status}`);
  return digest;
}

function readTested() {
  return new Set(existsSync(TESTED) ? readFileSync(TESTED, 'utf8').split('\n').filter(Boolean) : []);
}

async function candidates() {
  const tested = readTested();
  const pinned = pinnedVersion();
  const token = await registryToken();
  const found = [];

  const release = await latestRelease();
  const releaseKey = `release ${release}`;
  if (release === pinned) console.log(`Release ${release} is the pinned version.`);
  else if (tested.has(releaseKey)) console.log(`Release ${release} was tested before.`);
  else found.push({ key: releaseKey, tag: release });

  const nightly = await newestNightly(token);
  if (nightly) {
    const nightlyKey = `nightly ${NIGHTLY.exec(nightly)[2]}`;
    if (tested.has(nightlyKey)) console.log(`Nightly ${nightly}: its commit was tested before.`);
    else found.push({ key: nightlyKey, tag: nightly });
  } else {
    console.log('No nightly image found.');
  }

  for (const candidate of found) {
    candidate.image = `${IMAGE}:${candidate.tag}@${await digestOf(token, candidate.tag)}`;
  }
  return found;
}

// ---------------------------------------------------------------------------
// Testing

function test(candidate) {
  console.log(`\n=== ${candidate.image}\n`);
  rmSync(NEW_FIELDS, { force: true });
  const run = spawnSync(process.execPath, [join(HERE, 'run.mjs')], {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env, GRIMMORY_IT_IMAGE: candidate.image, GRIMMORY_IT_NEW_FIELDS: NEW_FIELDS },
  });
  const passed = run.status === 0;
  const log = join(HERE, '.run', 'grimmory.log');
  if (!passed && existsSync(log)) {
    mkdirSync(join(STATE, 'logs'), { recursive: true });
    copyFileSync(log, join(STATE, 'logs', `${candidate.tag}.log`));
  }
  appendFileSync(TESTED, `${candidate.key}\n`);
  // Two accounts can get the same answer, so the same line can stand there twice.
  const newFields = existsSync(NEW_FIELDS) ? [...new Set(readFileSync(NEW_FIELDS, 'utf8').split('\n').filter(Boolean))] : [];
  return { tag: candidate.tag, image: candidate.image, passed, newFields };
}

/** The new fields of a result as list items below its line. */
function newFieldLines({ newFields }) {
  return newFields.map((added) => `\n  - New in Grimmory's answer to \`${added}\``).join('');
}

function summarise(results) {
  const lines = results.map((result) => `- ${result.passed ? 'passed' : '**failed**'}: \`${result.image}\`${newFieldLines(result)}`);
  const text = results.length > 0 ? `Integration tests against new Grimmory versions:\n\n${lines.join('\n')}\n` : 'No new Grimmory version to test.\n';
  console.log(`\n${text}`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
}

// ---------------------------------------------------------------------------
// The issue: opened by the first failure, added to by later ones, closed by a run in which everything passed

async function github(method, path, body) {
  const response = await fetch(`https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}/${path}`, {
    method,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${process.env.GH_TOKEN}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`${method} ${path}: HTTP ${response.status} ${await response.text()}`);
  return response.json();
}

async function report() {
  if (!existsSync(RESULTS)) return console.log('No results to report.');
  const results = JSON.parse(readFileSync(RESULTS, 'utf8'));
  if (results.length === 0) return console.log('Nothing was tested.');
  if (!process.env.GH_TOKEN || !process.env.GITHUB_REPOSITORY) throw new Error('--report needs GH_TOKEN and GITHUB_REPOSITORY.');

  const open = (await github('GET', 'issues?state=open&per_page=100')).find(
    (issue) => !issue.pull_request && issue.title === ISSUE_TITLE,
  );
  const run = `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`;
  const lines = results
    .map((result) => `- ${result.passed ? 'Passed' : 'Failed'}: \`${result.image}\`${newFieldLines(result)}`)
    .join('\n');
  const failed = results.some((result) => !result.passed);

  if (failed && open) {
    await github('POST', `issues/${open.number}/comments`, { body: `${lines}\n\n[The run](${run}) keeps Grimmory's log.` });
    console.log(`Added to issue #${open.number}.`);
  } else if (failed) {
    const issue = await github('POST', 'issues', {
      title: ISSUE_TITLE,
      body:
        `The workflow "New Grimmory versions" ran the integration tests against Grimmory versions newer than the one ` +
        `integration/compose.yaml pins:\n\n${lines}\n\n[The run](${run}) keeps Grimmory's log. Later failures are ` +
        `added here, and a run in which every new version passes closes this issue.`,
    });
    console.log(`Opened issue #${issue.number}.`);
  } else if (open) {
    await github('POST', `issues/${open.number}/comments`, { body: `${lines}\n\n[The run](${run}) passed.` });
    await github('PATCH', `issues/${open.number}`, { state: 'closed', state_reason: 'completed' });
    console.log(`Closed issue #${open.number}.`);
  } else {
    console.log('Every new version passed, and no issue was open.');
  }
}

// ---------------------------------------------------------------------------

async function main() {
  if (process.argv.includes('--report')) return report();

  mkdirSync(STATE, { recursive: true });
  const found = await candidates();
  if (process.argv.includes('--dry-run')) {
    for (const { image } of found) console.log(`Would test ${image}`);
    if (found.length === 0) console.log('Nothing to test.');
    return;
  }
  const results = found.map(test);
  writeFileSync(RESULTS, `${JSON.stringify(results, null, 2)}\n`);
  summarise(results);
  if (results.some((result) => !result.passed)) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
