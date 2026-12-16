// Runs `node --test` on the test files in the directories named on the command
// line (relative to test/), listing them here rather than with a shell glob. npm
// runs scripts with cmd.exe on Windows, which doesn't expand `test/unit/*.test.mjs`,
// and `node --test` only expands globs itself from Node 21.
//
//   node test/run.mjs unit
//   node test/run.mjs integration

import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dirs = process.argv.slice(2);
const files = dirs.flatMap((dir) =>
  readdirSync(path.join(here, dir))
    .filter((name) => name.endsWith('.test.mjs'))
    .sort()
    .map((name) => path.relative(process.cwd(), path.join(here, dir, name)))
);

if (files.length === 0) {
  process.stderr.write(`No test files in ${dirs.join(', ') || '(no directory given)'}\n`);
  process.exit(1);
}

const { status } = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' });
process.exit(status ?? 1);
