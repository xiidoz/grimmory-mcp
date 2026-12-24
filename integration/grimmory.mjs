/**
 * The throwaway Grimmory of the integration tests and the evaluations: Grimmory, MariaDB and Dex in Docker
 * (integration/compose.yaml), with a copy of the test set as its library and the accounts and reading of
 * integration/seed.ts.
 *
 * integration/.run/ holds the seed's file, the copy of the test set and Grimmory's log.
 */

import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = join(HERE, '..');
export const RUN = join(HERE, '.run');
/** What the seed wrote: the address, the accounts and the IDs it created. */
export const SEED = join(RUN, 'seed.json');
export const LOG = join(RUN, 'grimmory.log');
const LIBRARY_COPY = join(RUN, 'books');
const PROJECT = 'grimmory-mcp-it';
const COMPOSE = ['compose', '--project-name', PROJECT, '--file', join(HERE, 'compose.yaml')];
/** A fresh database takes Grimmory a minute or two to migrate; on a slow runner, longer. */
const READY_TIMEOUT_MS = 5 * 60_000;

const composeEnv = {
  ...process.env,
  GRIMMORY_IT_BOOKS: LIBRARY_COPY,
  // On Linux, Grimmory runs as the host's user, so that it can change the files of the copy.
  ...(process.getuid ? { GRIMMORY_IT_UID: String(process.getuid()), GRIMMORY_IT_GID: String(process.getgid()) } : {}),
};

function docker(args, options = {}) {
  const result = spawnSync('docker', [...COMPOSE, ...args], { env: composeEnv, encoding: 'utf8', ...options });
  if (result.error) throw result.error;
  return result;
}

/** Removes the containers and their data. */
export function down() {
  docker(['down', '--volumes', '--remove-orphans'], { stdio: 'inherit' });
}

/** Empties integration/.run/. */
export function clear() {
  rmSync(RUN, { recursive: true, force: true });
}

export function saveLog() {
  const log = docker(['logs', '--no-color', '--timestamps'], { stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
  writeFileSync(LOG, `${log.stdout ?? ''}${log.stderr ?? ''}`);
}

/** Runs a command with the output shown, and resolves with its exit code. */
export function runShown(command, args, env) {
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

/** Throws when the server is not built, which both runs need. */
export function requireBuild() {
  if (!existsSync(join(ROOT, 'dist', 'index.js'))) throw new Error('dist/index.js is missing: run `npm run build` first.');
}

/**
 * Empties integration/.run/, puts a copy of the test set there and removes an instance that an earlier run left.
 * Call it before start().
 */
export function prepare() {
  console.log(`Grimmory image: ${grimmoryImage().image}`);
  clear();
  mkdirSync(RUN, { recursive: true });
  // Grimmory sees only this copy: the write tests change files in Workbench.
  for (const library of ['Reading', 'Workbench']) {
    cpSync(join(HERE, 'library', library), join(LIBRARY_COPY, library), { recursive: true });
  }
  down();
}

/** Starts Grimmory, waits until it answers and seeds it. */
export async function start() {
  const { version } = grimmoryImage();
  const up = docker(['up', '--detach', '--quiet-pull'], { stdio: 'inherit' });
  if (up.status !== 0) throw new Error('docker compose up failed.');
  const port = docker(['port', 'grimmory', '6060'], { stdio: ['ignore', 'pipe', 'inherit'] }).stdout.trim().split(/\r?\n/)[0];
  if (!port) throw new Error('Grimmory publishes no port.');
  const url = `http://${port.replace(/^0\.0\.0\.0:/, '127.0.0.1:')}`;
  console.log(`Grimmory: ${url}`);
  await waitUntilReady(url, version);
  console.log(`Grimmory ${version} is ready.`);

  const seeded = await runShown(process.execPath, ['--disable-warning=ExperimentalWarning', join(HERE, 'seed.ts'), url, SEED], process.env);
  if (seeded !== 0) throw new Error('The seed failed.');
}
