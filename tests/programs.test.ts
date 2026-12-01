import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compile } from '../src/compile.js';
import { interpret } from '../src/interpret.js';
import { runModule, type RunResult } from '../src/run.js';

const root = join(import.meta.dirname, '..');

function kiteFiles(dir: string): string[] {
  return readdirSync(join(root, dir))
    .filter((name) => name.endsWith('.kite'))
    .sort()
    .map((name) => `${dir}/${name}`);
}

function transcript(result: RunResult): string {
  let text = result.stdout;
  if (result.trap !== undefined) text += `[trap] ${result.trap}\n`;
  else if (result.value !== undefined) text += `[exit ${result.value}]\n`;
  return text;
}

describe.each([
  ['examples', kiteFiles('examples')],
  ['tests/programs', kiteFiles('tests/programs')],
])('%s', (_dir, files) => {
  it.each(files)('%s', { timeout: 60_000 }, async (file) => {
    const source = readFileSync(join(root, file), 'utf8');
    const compiled = compile(source, file);
    if (!compiled.ok) throw new Error(compiled.diagnosticsText);
    expect(WebAssembly.validate(compiled.wasm)).toBe(true);

    const result = await runModule(compiled.wasm);
    await expect(transcript(result)).toMatchFileSnapshot(join(root, file.replace(/\.kite$/, '.out')));

    expect(interpret(source, file)).toEqual(result);
  });
});
