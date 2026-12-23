// Check what the npm package would hold: everything the server needs at run time, and nothing else.
// Run after `npm run build`, as `npm run check:package`: npm tells the script where it is, on Windows too.

import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

const npm = process.env.npm_execpath;
if (!npm) {
  console.error('check-package: run it with npm run check:package.');
  process.exit(1);
}
// Without scripts, since prepare would build again and print into the JSON.
const pack = spawnSync(process.execPath, [npm, 'pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: root, encoding: 'utf8' });
if (pack.status !== 0) {
  console.error(`check-package: npm pack failed.\n${pack.stderr}`);
  process.exit(1);
}
const packed = JSON.parse(pack.stdout)[0].files.map((file) => file.path);

const skills = readdirSync(join(root, 'skills'), { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => relative(root, join(entry.parentPath, entry.name)).split(sep).join('/'));
const needed = ['package.json', 'LICENSE', 'README.md', 'dist/index.js', 'dist/lib.js', 'dist/lib.d.ts', ...skills];

const missing = needed.filter((file) => !packed.includes(file));
const extra = packed.filter((file) => !needed.includes(file) && !file.startsWith('dist/'));
if (skills.length === 0 || missing.length > 0 || extra.length > 0) {
  if (skills.length === 0) console.error('check-package: skills/ is empty.');
  if (missing.length > 0) console.error(`check-package: the package lacks ${missing.join(', ')}.`);
  if (extra.length > 0) console.error(`check-package: the package also holds ${extra.join(', ')}.`);
  process.exitCode = 1;
} else {
  console.log(`check-package: ${packed.length} files, among them dist/ and ${skills.length} skills.`);
}
