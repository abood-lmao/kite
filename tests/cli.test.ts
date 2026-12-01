import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { runCli } from '../src/commands.js';
import { VERSION } from '../src/version.js';

const dir = mkdtempSync(join(tmpdir(), 'kite-cli-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function file(name: string, source: string): string {
  const path = join(dir, name);
  writeFileSync(path, source);
  return path;
}

async function cli(...args: string[]): Promise<{ status: number; stdout: string; stderr: string }> {
  let stdout = '';
  let stderr = '';
  const status = await runCli(args, {
    stdout: (text) => (stdout += text),
    stderr: (text) => (stderr += text),
  });
  return { status, stdout, stderr };
}

const hello = 'fn main() {\n  println("hello");\n}\n';

describe('cli', () => {
  it('prints the version and help', async () => {
    expect(await cli('--version')).toEqual({ status: 0, stdout: `${VERSION}\n`, stderr: '' });
    const help = await cli('--help');
    expect(help.status).toBe(0);
    expect(help.stdout).toContain('kite run <file.kite>');
  });

  it('runs a program', async () => {
    expect(await cli('run', file('hello.kite', hello))).toEqual({ status: 0, stdout: 'hello\n', stderr: '' });
  });

  it('uses the value returned by main as the exit status', async () => {
    const result = await cli('run', file('exit.kite', 'fn main() -> i32 {\n  7\n}\n'));
    expect(result.status).toBe(7);
  });

  it('reports traps on stderr', async () => {
    const result = await cli('run', file('trap.kite', 'fn main() {\n  print("a");\n  let xs = [1];\n  print_i32(xs[3]);\n}\n'));
    expect(result).toEqual({ status: 1, stdout: 'a', stderr: 'trap: index out of bounds\n' });
  });

  it('reports compile errors with the file name', async () => {
    const path = file('bad.kite', 'fn main() {\n  let x: i32 = true;\n}\n');
    const result = await cli('run', path);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`${path}:2:16: error[type-mismatch]`);
  });

  it('builds a module next to the source or at -o', async () => {
    const source = file('build.kite', hello);
    const result = await cli('build', source);
    expect(result.status).toBe(0);
    const wasm = readFileSync(join(dir, 'build.wasm'));
    expect(WebAssembly.validate(wasm)).toBe(true);

    const out = join(dir, 'custom.wasm');
    expect((await cli('build', source, '-o', out)).status).toBe(0);
    expect(existsSync(out)).toBe(true);
  });

  it('checks files', async () => {
    expect(await cli('check', file('ok.kite', hello))).toMatchObject({ status: 0, stdout: expect.stringContaining('ok') });
    expect((await cli('check', file('nope.kite', 'fn main() { x }'))).status).toBe(1);
  });

  it('formats files in place, and --check lists files that would change', async () => {
    const path = file('messy.kite', 'fn main(){println("x");}');
    const checked = await cli('fmt', '--check', path);
    expect(checked).toEqual({ status: 1, stdout: `${path}\n`, stderr: '' });
    expect((await cli('fmt', path)).stdout).toBe(`formatted ${path}\n`);
    expect(readFileSync(path, 'utf8')).toBe('fn main() {\n  println("x");\n}\n');
    expect(await cli('fmt', '--check', path)).toEqual({ status: 0, stdout: '', stderr: '' });
  });

  it('formats every .kite file in a directory', async () => {
    const sub = mkdtempSync(join(dir, 'fmt-'));
    writeFileSync(join(sub, 'a.kite'), 'fn main(){}');
    writeFileSync(join(sub, 'b.txt'), 'not kite');
    const result = await cli('fmt', sub);
    expect(result.stdout).toBe(`formatted ${join(sub, 'a.kite')}\n`);
  });

  it('disassembles source files and wasm files', async () => {
    const source = file('dis.kite', hello);
    const fromSource = await cli('disasm', source);
    expect(fromSource.stdout).toContain('(func $main');
    await cli('build', source);
    const fromWasm = await cli('disasm', join(dir, 'dis.wasm'));
    expect(fromWasm.stdout).toBe(fromSource.stdout);
  });

  it('explains usage mistakes', async () => {
    expect(await cli('launch')).toMatchObject({ status: 1, stderr: expect.stringContaining("unknown command 'launch'") });
    expect(await cli('run')).toMatchObject({ status: 1, stderr: 'kite: run needs exactly one file\n' });
    expect(await cli('build', 'x.kite', '-o')).toMatchObject({ status: 1, stderr: 'kite: -o needs a file name\n' });
    expect(await cli('run', join(dir, 'missing.kite'))).toMatchObject({ status: 1, stderr: expect.stringContaining('ENOENT') });
  });
});
