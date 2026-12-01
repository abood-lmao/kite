import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compile } from '../src/compile.js';

const dir = join(import.meta.dirname, 'diagnostics');
const files = readdirSync(dir)
  .filter((name) => name.endsWith('.kite'))
  .sort();

describe('diagnostics', () => {
  it.each(files)('%s', async (name) => {
    const result = compile(readFileSync(join(dir, name), 'utf8'), `tests/diagnostics/${name}`);
    expect(result.ok).toBe(false);
    expect(result.diagnostics.length).toBeGreaterThan(0);
    await expect(`${result.diagnosticsText}\n`).toMatchFileSnapshot(join(dir, name.replace(/\.kite$/, '.txt')));
  });

  it('reports every independent error in a file, not just the first', () => {
    const result = compile(readFileSync(join(dir, 'types.kite'), 'utf8'), 'types.kite');
    expect(result.diagnostics.length).toBeGreaterThanOrEqual(8);
  });

  it('reports one error per broken statement', () => {
    const source = 'fn main() {\n  let a = (1 + );\n  let b = 2\n  let c = 3;\n}\n';
    const result = compile(source);
    expect(result.diagnostics.map((d) => [d.code, d.span.startLine])).toEqual([
      ['expected-expression', 2],
      ['expected-token', 3],
    ]);
  });

  it('does not repeat lexer errors as parse errors', () => {
    const result = compile('fn main() {\n  let a = 0x;\n  let b = "\\q";\n  let c = 1 @ 2;\n}\n');
    expect(result.diagnostics.map((d) => d.code)).toEqual(['bad-number', 'bad-escape', 'bad-token']);
  });

  it('suggests only names that are in scope', () => {
    const result = compile('fn main() {\n  let total = 1;\n  print_i32(totl + out);\n}\n');
    expect(result.diagnostics.map((d) => d.hint)).toEqual(['did you mean `total`?', undefined]);
  });
});
