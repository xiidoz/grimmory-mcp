/**
 * The MCP server of one run, as the plugins of evals/run.mjs start it: takes one of the accounts that run.mjs made,
 * then starts the built server with it. For a case that changes metadata, it first puts that metadata in place.
 *
 *   node evals/server.mjs <dist/index.js> <seed-file> <folder of the accounts> [case]
 */

import { readdirSync, readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createReader, restoreMetadata } from './account.mjs';

const [entry, seedFile, accounts, name] = process.argv.slice(2);
const seed = JSON.parse(readFileSync(seedFile, 'utf8'));

/** Takes an account that no other run has: only one of them can rename its file. */
function takeAccount() {
  for (const file of readdirSync(accounts).filter((file) => file.endsWith('.json'))) {
    const taken = join(accounts, `${file}.taken`);
    try {
      renameSync(join(accounts, file), taken);
    } catch {
      continue;
    }
    return JSON.parse(readFileSync(taken, 'utf8'));
  }
  return undefined;
}

if (name) await restoreMetadata(seed, name);
const account = takeAccount() ?? (await createReader(seed));
Object.assign(process.env, { GRIMMORY_URL: seed.url, GRIMMORY_USERNAME: account.username, GRIMMORY_PASSWORD: account.password });
process.argv.splice(2);
await import(pathToFileURL(entry).href);
