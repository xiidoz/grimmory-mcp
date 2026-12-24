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

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { clear, down, LOG, prepare, requireBuild, ROOT, runShown, saveLog, SEED, start } from './grimmory.mjs';

const keep = process.argv.includes('--keep');
const vitestOptions = process.argv.slice(2).filter((option) => option !== '--keep' && option !== '--down');

async function main() {
  if (process.argv.includes('--down')) {
    down();
    clear();
    return 0;
  }
  requireBuild();
  prepare();
  let code = 1;
  try {
    await start();
    const vitest = join(ROOT, 'node_modules', 'vitest', 'vitest.mjs');
    code = await runShown(process.execPath, [vitest, 'run', '--config', join(ROOT, 'vitest.integration.config.ts'), ...vitestOptions], {
      ...process.env,
      GRIMMORY_IT_SEED: SEED,
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    code = 1;
  } finally {
    saveLog();
    if (keep) {
      const seed = existsSync(SEED) ? JSON.parse(readFileSync(SEED, 'utf8')) : undefined;
      console.log(`Left running${seed ? ` at ${seed.url}` : ''}. Seed: ${SEED}. Remove it with: node integration/run.mjs --down`);
    } else {
      down();
      if (code === 0) clear();
      else console.log(`Grimmory's log: ${LOG}`);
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
