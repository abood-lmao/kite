#!/usr/bin/env node
import { readFileSync, statSync, writeFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { check, compile } from './compile.js';
import { formatSource } from './fmt.js';
import { runModule } from './run.js';
import { VERSION } from './version.js';

const HELP = `kite ${VERSION}

Usage:
  kite run <file.kite>
  kite build <file.kite> -o <out.wasm>
  kite check <file.kite>
  kite fmt <file.kite>...
  kite fmt --check <file.kite>...
  kite --version
  kite --help
`;

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    process.stdout.write(HELP);
    return;
  }
  if (args.includes('--version') || args.includes('-V')) {
    process.stdout.write(`${VERSION}\n`);
    return;
  }
  const command = args[0];
  if (command === 'run') {
    const file = requiredFile(args[1]);
    const source = readFileSync(file, 'utf8');
    const result = compile(source, file);
    if (!result.ok) fail(result.diagnosticsText);
    const ran = await runModule(result.wasm);
    process.stdout.write(ran.stdout);
    if (ran.trap) {
      process.stderr.write(`trap: ${ran.trap}\n`);
      process.exitCode = 1;
      return;
    }
    if (typeof ran.value === 'number') process.exitCode = ran.value;
    else if (typeof ran.value === 'bigint') process.exitCode = Number(ran.value);
    return;
  }
  if (command === 'build') {
    const file = requiredFile(args[1]);
    const outFlag = args.indexOf('-o');
    const out = outFlag >= 0 ? args[outFlag + 1] : undefined;
    if (!out) fail('build requires -o <out.wasm>');
    const source = readFileSync(file, 'utf8');
    const result = compile(source, file);
    if (!result.ok) fail(result.diagnosticsText);
    writeFileSync(out, result.wasm);
    return;
  }
  if (command === 'check') {
    const file = requiredFile(args[1]);
    const source = readFileSync(file, 'utf8');
    const result = check(source, file);
    if (!result.ok) fail(result.diagnosticsText);
    return;
  }
  if (command === 'fmt') {
    const checkOnly = args.includes('--check');
    const files = expand(args.slice(1).filter((arg) => arg !== '--check'));
    if (files.length === 0) fail('fmt requires at least one file');
    let dirty = false;
    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      const result = formatSource(source, file);
      if (!result.ok || result.text === undefined) fail(result.diagnosticsText);
      if (result.text !== source) {
        dirty = true;
        if (!checkOnly) writeFileSync(file, result.text);
      }
    }
    if (checkOnly && dirty) process.exitCode = 1;
    return;
  }
  fail(`unknown command '${command ?? ''}'\n\n${HELP}`);
}

function requiredFile(path: string | undefined): string {
  if (!path) fail('missing file operand');
  return path;
}

function expand(paths: string[]): string[] {
  const out: string[] = [];
  for (const path of paths) {
    const full = resolve(path);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      for (const entry of readdirSync(full)) {
        if (entry.endsWith('.kite')) out.push(join(full, entry));
      }
    } else out.push(full);
  }
  return out;
}

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`${message}\n`);
  process.exit(1);
});
