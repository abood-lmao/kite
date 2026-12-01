import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { check, compile } from './compile.js';
import { formatSource } from './fmt.js';
import { runModule } from './run.js';
import { VERSION } from './version.js';
import { disassemble } from './wasm/disasm.js';

export interface CliIo {
  stdout(text: string): void;
  stderr(text: string): void;
}

export const HELP = `kite ${VERSION}

Usage:
  kite run <file.kite>                 compile and run, printing the program's output
  kite build <file.kite> [-o out.wasm] write a WebAssembly module (default: <file>.wasm)
  kite check <file.kite>...            report errors without producing output
  kite fmt [--check] <path>...         format files in place, or list unformatted files
  kite disasm <file.kite|file.wasm>    print the module in WebAssembly text form
  kite --version
  kite --help

Exit status is 0 on success and 1 on any error. For \`kite run\`, a \`main\` that
returns an i32 sets the exit status, and a trap exits with status 1.
`;

class UsageError extends Error {}

export async function runCli(args: string[], io: CliIo): Promise<number> {
  try {
    return await dispatch(args, io);
  } catch (error) {
    if (error instanceof UsageError) {
      io.stderr(`kite: ${error.message}\n`);
      return 1;
    }
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'EISDIR' || code === 'EACCES') {
      io.stderr(`kite: ${(error as Error).message}\n`);
      return 1;
    }
    throw error;
  }
}

async function dispatch(args: string[], io: CliIo): Promise<number> {
  const [command, ...rest] = args;
  if (command === undefined || command === '--help' || command === '-h' || command === 'help') {
    io.stdout(HELP);
    return 0;
  }
  if (command === '--version' || command === '-V' || command === 'version') {
    io.stdout(`${VERSION}\n`);
    return 0;
  }
  switch (command) {
    case 'run':
      return runCommand(rest, io);
    case 'build':
      return buildCommand(rest, io);
    case 'check':
      return checkCommand(rest, io);
    case 'fmt':
      return fmtCommand(rest, io);
    case 'disasm':
      return disasmCommand(rest, io);
    default:
      throw new UsageError(`unknown command '${command}', run 'kite --help' for usage`);
  }
}

async function runCommand(args: string[], io: CliIo): Promise<number> {
  const file = single(args, 'run');
  const result = compile(readFileSync(file, 'utf8'), file);
  if (!result.ok) {
    io.stderr(`${result.diagnosticsText}\n`);
    return 1;
  }
  const ran = await runModule(result.wasm);
  io.stdout(ran.stdout);
  if (ran.trap !== undefined) {
    io.stderr(`trap: ${ran.trap}\n`);
    return 1;
  }
  return typeof ran.value === 'number' ? ran.value : 0;
}

function buildCommand(args: string[], io: CliIo): number {
  const positional: string[] = [];
  let out: string | undefined;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === '-o' || arg === '--out') {
      out = args[i + 1];
      if (out === undefined) throw new UsageError(`${arg} needs a file name`);
      i += 1;
    } else {
      positional.push(arg);
    }
  }
  const file = single(positional, 'build');
  const result = compile(readFileSync(file, 'utf8'), file);
  if (!result.ok) {
    io.stderr(`${result.diagnosticsText}\n`);
    return 1;
  }
  const target = out ?? join(file, '..', `${basename(file, extname(file))}.wasm`);
  writeFileSync(target, result.wasm);
  io.stdout(`wrote ${target} (${result.wasm.length} bytes)\n`);
  return 0;
}

function checkCommand(args: string[], io: CliIo): number {
  if (args.length === 0) throw new UsageError('check needs at least one file');
  let failed = false;
  for (const file of args) {
    const result = check(readFileSync(file, 'utf8'), file);
    if (!result.ok) {
      failed = true;
      io.stderr(`${result.diagnosticsText}\n`);
    }
  }
  if (!failed) io.stdout(args.length === 1 ? `${args[0]}: ok\n` : `${args.length} files ok\n`);
  return failed ? 1 : 0;
}

function fmtCommand(args: string[], io: CliIo): number {
  const checkOnly = args.includes('--check');
  const files = expand(args.filter((arg) => arg !== '--check'));
  if (files.length === 0) throw new UsageError('fmt needs at least one file or directory');
  let status = 0;
  for (const file of files) {
    const source = readFileSync(file, 'utf8');
    const result = formatSource(source, file);
    if (!result.ok || result.text === undefined) {
      io.stderr(`${result.diagnosticsText}\n`);
      status = 1;
      continue;
    }
    if (result.text === source) continue;
    if (checkOnly) {
      io.stdout(`${file}\n`);
      status = 1;
    } else {
      writeFileSync(file, result.text);
      io.stdout(`formatted ${file}\n`);
    }
  }
  return status;
}

function disasmCommand(args: string[], io: CliIo): number {
  const file = single(args, 'disasm');
  if (extname(file) === '.wasm') {
    io.stdout(`${disassemble(new Uint8Array(readFileSync(file)))}\n`);
    return 0;
  }
  const result = compile(readFileSync(file, 'utf8'), file);
  if (!result.ok) {
    io.stderr(`${result.diagnosticsText}\n`);
    return 1;
  }
  io.stdout(`${result.disassembly}\n`);
  return 0;
}

function single(args: string[], command: string): string {
  if (args.length !== 1) throw new UsageError(`${command} needs exactly one file`);
  return args[0]!;
}

function expand(paths: string[]): string[] {
  const out: string[] = [];
  for (const path of paths) {
    if (statSync(path).isDirectory()) {
      for (const entry of readdirSync(path).sort()) {
        if (entry.endsWith('.kite')) out.push(join(path, entry));
      }
    } else {
      out.push(path);
    }
  }
  return out;
}
