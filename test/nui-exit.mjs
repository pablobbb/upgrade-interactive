// Runs nui on this process's terminal, then prints its exit code. tui-test reports
// an exit code only for a command typed into a shell it opened, and a shell
// brings in the user's rc files, so test/terminal.mjs runs this instead.
//
//   node test/nui-exit.mjs [nui args...]

import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { EXIT_MARK } from './terminal.mjs';

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));

// A Ctrl+C that nui doesn't take as a key (outside the TUI's raw mode) reaches
// the whole terminal's foreground group. nui decides what it means; this stays
// alive to report how nui ended.
process.on('SIGINT', () => {});

const child = spawn(process.execPath, [CLI, ...process.argv.slice(2)], { stdio: 'inherit' });
// A nui that never started still gets a mark, so the test fails on the cause
// rather than waiting out its timeout.
child.on('error', (err) => {
  process.stdout.write(`\nCouldn't start nui: ${err.message}\n${EXIT_MARK}${/** @type {NodeJS.ErrnoException} */ (err).code ?? 'error'}]\n`);
  process.exitCode = 1;
});
child.on('exit', (code, signal) => {
  process.stdout.write(`\n${EXIT_MARK}${code ?? signal}]\n`);
  process.exitCode = code ?? 1;
});
