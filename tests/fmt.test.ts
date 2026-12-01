import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compile } from '../src/compile.js';
import { formatSource } from '../src/fmt.js';

const root = join(import.meta.dirname, '..');

function fmt(source: string): string {
  const result = formatSource(source);
  if (!result.ok || result.text === undefined) throw new Error(result.diagnosticsText);
  return result.text;
}

const corpus = ['examples', 'tests/programs', 'std'].flatMap((dir) =>
  readdirSync(join(root, dir))
    .filter((name) => name.endsWith('.kite'))
    .map((name) => `${dir}/${name}`),
);

describe('formatter', () => {
  it.each(corpus)('leaves %s unchanged', (file) => {
    const source = readFileSync(join(root, file), 'utf8').replace(/\r\n/g, '\n');
    expect(fmt(source)).toBe(source);
  });

  it('normalizes spacing, indentation, and trailing commas', () => {
    const messy = 'struct P{x:i32,y:i32}\nfn main( ){let p=P{x:1,y:2};if p.x>0{print_i32(p.x+p.y*2)}else{print("no");}}';
    expect(fmt(messy)).toBe(
      [
        'struct P {',
        '  x: i32,',
        '  y: i32,',
        '}',
        '',
        'fn main() {',
        '  let p = P { x: 1, y: 2 };',
        '  if p.x > 0 {',
        '    print_i32(p.x + p.y * 2)',
        '  } else {',
        '    print("no");',
        '  }',
        '}',
        '',
      ].join('\n'),
    );
  });

  it('keeps comments and single blank lines', () => {
    const source = [
      '// header',
      '',
      '',
      'fn main() { // trailing',
      '  /* before */ let x = 1;',
      '',
      '',
      '  print_i32(x); // after',
      '  // last',
      '}',
      '',
    ].join('\n');
    expect(fmt(source)).toBe(
      [
        '// header',
        '',
        'fn main() {',
        '  // trailing',
        '  /* before */',
        '  let x = 1;',
        '',
        '  print_i32(x); // after',
        '  // last',
        '}',
        '',
      ].join('\n'),
    );
  });

  it('keeps literals as written', () => {
    expect(fmt('fn main() { let a = 0xFF_FF; let b = 1e3; let c = "\\u{1F680}\\n"; }')).toContain(
      'let a = 0xFF_FF;\n  let b = 1e3;\n  let c = "\\u{1F680}\\n";',
    );
  });

  it('adds only the parentheses that precedence needs', () => {
    expect(fmt('fn main() -> i32 { ((1 + 2)) * (3 * 4) - (5 - 6) }')).toContain('(1 + 2) * (3 * 4) - (5 - 6)');
    expect(fmt('fn main() -> i32 { (a) + (f(b)) }')).toContain('a + f(b)');
  });

  it('keeps a struct literal in a condition wrapped in parentheses', () => {
    const source = 'struct P {\n  x: i32,\n}\n\nfn main() {\n  if (P { x: 1 }).x == 1 {\n    print("y");\n  }\n}\n';
    expect(fmt(source)).toBe(source);
  });

  it('keeps the line structure the author chose for calls and arrays', () => {
    const items = Array.from({ length: 30 }, (_, i) => i * 1000);
    const flat = fmt(`fn main() { let xs = [${items.join(', ')}]; }`);
    expect(flat.split('\n')).toHaveLength(4);
    const split = fmt(`fn main() { let xs = [\n${items.join(',\n')}]; f(\n1, 2); g(1,\n2); }`);
    expect(split).toContain('  let xs = [\n    0,\n    1000,\n');
    expect(split).toContain('  f(\n    1,\n    2,\n  );\n  g(1, 2);');
    expect(fmt(split)).toBe(split);
  });

  it('refuses to format code that does not parse', () => {
    const result = formatSource('fn main( {');
    expect(result.ok).toBe(false);
    expect(result.diagnosticsText).toContain('error[');
  });

  it.each(corpus)('does not change what %s compiles to', (file) => {
    const source = readFileSync(join(root, file), 'utf8');
    if (file.startsWith('std/')) return;
    const flattened = source.replace(/^[ \t]+/gm, '');
    const before = compile(source, file);
    const after = compile(fmt(flattened), file);
    if (!before.ok || !after.ok) throw new Error('compile failed');
    expect(Buffer.from(after.wasm).equals(Buffer.from(before.wasm))).toBe(true);
  });
});
