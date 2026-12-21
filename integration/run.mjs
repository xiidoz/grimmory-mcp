#!/usr/bin/env node
/**
 * Runs the integration tests: copies the test set into a temporary folder, starts Grimmory and MariaDB with
 * integration/compose.yaml, waits until Grimmory answers, seeds it, runs the tests and removes everything again.
 *
 *   node integration/run.mjs           the whole run (npm run test:integration builds first, then calls this)
 *   node integration/run.mjs --keep    leave the instance running afterwards, for debugging
 *   node integration/run.mjs --down    remove an instance that --keep left running
 *   node integration/run.mjs -u        write what this run recorded into tests/fixtures/grimmory/ (see
 *                                      tests/integration/recorded.test.ts); other options go to vitest as well
 *
 * GRIMMORY_IT_IMAGE runs the tests against another Grimmory image, given with its tag, such as
 * ghcr.io/grimmory-tools/grimmory:nightly-20261218-7d7a74348: Grimmory has to report that tag as its version.
 * GRIMMORY_IT_TRANSPORT=http has the tests talk to the built server over HTTP instead of stdio.
 *
 * The seed's file, Grimmory's log, the requests the servers sent with Grimmory's answers and, with --keep, the copy of
 * the test set stay in integration/.run/.
 */

import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const RUN = join(HERE, '.run');
const PROJECT = 'grimmory-mcp-it';
const COMPOSE = ['compose', '--project-name', PROJECT, '--file', join(HERE, 'compose.yaml')];
/** A fresh database takes Grimmory a minute or two to migrate; on a slow runner, longer. */
const READY_TIMEOUT_MS = 5 * 60_000;

const keep = process.argv.includes('--keep');
const vitestOptions = process.argv.slice(2).filter((option) => option !== '--keep' && option !== '--down');
const libraryCopy = join(RUN, 'books');
const composeEnv = {
  ...process.env,
  GRIMMORY_IT_BOOKS: libraryCopy,
  // On Linux, Grimmory runs as the host's user, so that it can change the files of the copy.
  ...(process.getuid ? { GRIMMORY_IT_UID: String(process.getuid()), GRIMMORY_IT_GID: String(process.getgid()) } : {}),
};

function docker(args, options = {}) {
  const result = spawnSync('docker', [...COMPOSE, ...args], { env: composeEnv, encoding: 'utf8', ...options });
  if (result.error) throw result.error;
  return result;
}

function down() {
  docker(['down', '--volumes', '--remove-orphans'], { stdio: 'inherit' });
}

function saveLog() {
  const log = docker(['logs', '--no-color', '--timestamps'], { stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
  writeFileSync(join(RUN, 'grimmory.log'), `${log.stdout ?? ''}${log.stderr ?? ''}`);
}

/** Runs a command with the output shown, and resolves with its exit code. */
function runShown(command, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: ROOT, env, stdio: 'inherit' });
    child.on('error', reject);
    child.on('exit', (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });
}

/** The Grimmory image compose.yaml starts, and the version it has to report: the image's tag. */
function grimmoryImage() {
  const config = docker(['config', '--format', 'json'], { stdio: ['ignore', 'pipe', 'inherit'] });
  if (config.status !== 0) throw new Error('docker compose config failed.');
  const image = JSON.parse(config.stdout).services.grimmory.image;
  const name = image.split('@')[0];
  const version = name.slice(name.lastIndexOf('/') + 1).split(':')[1];
  if (!version) throw new Error(`The Grimmory image ${image} has no tag, so the version it should report is unknown.`);
  return { image, version };
}

async function waitUntilReady(url, expected) {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  let last = '';
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${url}/api/v1/healthcheck`, { signal: AbortSignal.timeout(5_000) });
      if (response.ok) {
        const body = await response.json();
        const version = body?.data?.version ?? body?.version;
        if (version === expected) return;
        last = `version ${String(version)}`;
      } else {
        last = `HTTP ${response.status}`;
      }
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
  throw new Error(`Grimmory was not ready within ${READY_TIMEOUT_MS / 1000} s (last: ${last}); expected ${expected}.`);
}

async function main() {
  if (process.argv.includes('--down')) {
    down();
    rmSync(RUN, { recursive: true, force: true });
    return 0;
  }
  if (!existsSync(join(ROOT, 'dist', 'index.js'))) throw new Error('dist/index.js is missing: run `npm run build` first.');

  const grimmory = grimmoryImage();
  console.log(`Grimmory image: ${grimmory.image}`);

  rmSync(RUN, { recursive: true, force: true });
  mkdirSync(RUN, { recursive: true });
  // Grimmory sees only this copy: the write tests change files in Workbench.
  for (const library of ['Reading', 'Workbench']) {
    cpSync(join(HERE, 'library', library), join(libraryCopy, library), { recursive: true });
  }

  down();
  let code = 1;
  try {
    const up = docker(['up', '--detach', '--quiet-pull'], { stdio: 'inherit' });
    if (up.status !== 0) throw new Error('docker compose up failed.');
    const port = docker(['port', 'grimmory', '6060'], { stdio: ['ignore', 'pipe', 'inherit'] }).stdout.trim().split(/\r?\n/)[0];
    if (!port) throw new Error('Grimmory publishes no port.');
    const url = `http://${port.replace(/^0\.0\.0\.0:/, '127.0.0.1:')}`;
    console.log(`Grimmory: ${url}`);
    await waitUntilReady(url, grimmory.version);
    console.log(`Grimmory ${grimmory.version} is ready.`);

    const seedFile = join(RUN, 'seed.json');
    const seeded = await runShown(process.execPath, ['--disable-warning=ExperimentalWarning', join(HERE, 'seed.ts'), url, seedFile], process.env);
    if (seeded !== 0) throw new Error('The seed failed.');

    const vitest = join(ROOT, 'node_modules', 'vitest', 'vitest.mjs');
    code = await runShown(process.execPath, [vitest, 'run', '--config', join(ROOT, 'vitest.integration.config.ts'), ...vitestOptions], {
      ...process.env,
      GRIMMORY_IT_SEED: seedFile,
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    code = 1;
  } finally {
    saveLog();
    if (keep) {
      const seed = existsSync(join(RUN, 'seed.json')) ? JSON.parse(readFileSync(join(RUN, 'seed.json'), 'utf8')) : undefined;
      console.log(`Left running${seed ? ` at ${seed.url}` : ''}. Seed: ${join(RUN, 'seed.json')}. Remove it with: node integration/run.mjs --down`);
    } else {
      down();
      if (code === 0) rmSync(RUN, { recursive: true, force: true });
      else console.log(`Grimmory's log: ${join(RUN, 'grimmory.log')}`);
    }
  }
  return code;
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  },
);
