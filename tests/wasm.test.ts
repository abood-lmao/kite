import { describe, expect, it } from 'vitest';
import { compile } from '../src/compile.js';
import { disassemble } from '../src/wasm/disasm.js';
import { hexDump } from '../src/wasm/hex.js';
import { WasmModule } from '../src/wasm/module.js';

function compiled(source: string): Uint8Array<ArrayBuffer> {
  const result = compile(source);
  if (!result.ok) throw new Error(result.diagnosticsText);
  return result.wasm;
}

// Walks the top-level section list and returns the section ids in order.
function sectionIds(bytes: Uint8Array): number[] {
  const ids: number[] = [];
  let offset = 8;
  while (offset < bytes.length) {
    const id = bytes[offset]!;
    offset += 1;
    let size = 0;
    let shift = 0;
    for (;;) {
      const byte = bytes[offset]!;
      offset += 1;
      size |= (byte & 0x7f) << shift;
      shift += 7;
      if ((byte & 0x80) === 0) break;
    }
    ids.push(id);
    offset += size;
  }
  return ids;
}

describe('wasm encoder', () => {
  it('encodes a hand-built module that the engine accepts and runs', async () => {
    const module = new WasmModule();
    // local.get 0, local.get 1, i32.add, end
    const add = module.addFunction('add', ['i32', 'i32'], ['i32'], [], Uint8Array.of(0x20, 0, 0x20, 1, 0x6a, 0x0b));
    module.addExport('add', 'func', add);
    const bytes = module.toBytes();
    expect(Array.from(bytes.slice(0, 8))).toEqual([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
    expect(WebAssembly.validate(bytes)).toBe(true);
    const { instance } = await WebAssembly.instantiate(bytes);
    const fn = instance.exports.add as (a: number, b: number) => number;
    expect(fn(2, 40)).toBe(42);
  });

  it('deduplicates function types', () => {
    const module = new WasmModule();
    expect(module.internType(['i32'], ['i32'])).toBe(0);
    expect(module.internType(['i64'], [])).toBe(1);
    expect(module.internType(['i32'], ['i32'])).toBe(0);
  });

  it('writes known sections in ascending order with the name section last', () => {
    const bytes = compiled('fn twice(f: fn(i32) -> i32, x: i32) -> i32 { f(f(x)) }\nfn inc(x: i32) -> i32 { x + 1 }\nfn main() { println(to_string(twice(inc, 1))); }');
    const ids = sectionIds(bytes);
    const known = ids.filter((id) => id !== 0);
    expect(known).toEqual([...known].sort((a, b) => a - b));
    expect(known).toEqual([1, 2, 3, 4, 5, 6, 7, 9, 10, 11]);
    expect(ids[ids.length - 1]).toBe(0);
  });

  it('stores function names for stack traces and tools', () => {
    const bytes = compiled('fn helper() -> i32 { 1 }\nfn main() { print_i32(helper()); }');
    const text = new TextDecoder().decode(bytes);
    expect(text).toContain('name');
    expect(text).toContain('helper');
  });

  it('produces modules that validate for every language feature', () => {
    const bytes = compiled(`
      struct P { x: i64, y: f64 }
      enum E { A, B(i64, f64), C(string) }
      fn pick(e: E) -> f64 { match e { A => 0.0, B(i, f) => i as f64 + f, C(s) => len(s) as f64 } }
      fn main() -> i32 {
        var xs: P[] = [];
        for i in 0..10 { push(xs, P { x: i as i64, y: 0.5 }); }
        var total = 0.0;
        for p in xs { total = total + pick(E.B(p.x, p.y)); }
        let f: fn(E) -> f64 = pick;
        if f(E.C("abc")) == 3.0 && total > 0.0 { 0 } else { 1 }
      }
    `);
    expect(WebAssembly.validate(bytes)).toBe(true);
  });
});

describe('disassembler', () => {
  it('prints the module in text form with names', () => {
    const text = disassemble(compiled('fn sq(x: i32) -> i32 { x * x }\nfn main() -> i32 { sq(7) }'));
    expect(text.startsWith('(module')).toBe(true);
    expect(text).toContain('(import "kite" "print" (func $print');
    expect(text).toContain('(func $sq (type $');
    expect(text).toMatch(/local\.get 0\n\s+local\.get 0\n\s+i32\.mul\)/);
    expect(text).toContain('call $sq');
    expect(text).toContain('(export "main" (func $main))');
    expect(text.trimEnd().endsWith(')')).toBe(true);
  });

  it('indents nested blocks and prints string data readably', () => {
    const text = disassemble(compiled('fn main() { var i = 0; while i < 3 { if i == 1 { print("one"); } i = i + 1; } }'));
    expect(text).toMatch(/\n {4}block\n {6}loop\n/);
    expect(text).toMatch(/\(data \(i32\.const 0\) ".*\\03\\00\\00\\00one/);
  });

  it('does not throw on malformed input', () => {
    expect(disassemble(Uint8Array.of(1, 2, 3))).toBe(';; not a wasm module');
    const truncated = compiled('fn main() { print("x"); }').slice(0, 60);
    expect(() => disassemble(truncated)).not.toThrow();
  });
});

describe('hex dump', () => {
  it('prints offsets, sixteen bytes per row, and printable ASCII', () => {
    const bytes = new TextEncoder().encode('\0asm kite! 0123456789');
    const lines = hexDump(bytes).split('\n');
    expect(lines[0]).toMatch(/^00000000 {2}00 61 73 6d 20 6b 69 74 {2}65 21 20 30 31 32 33 34 {2}\|\.asm kite! 01234\|$/);
    expect(lines[1]).toMatch(/^00000010 {2}35 36 37 38 39/);
  });
});
