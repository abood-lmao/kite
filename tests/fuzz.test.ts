import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compile } from '../src/compile.js';
import { formatSource } from '../src/fmt.js';
import { decodeI32, decodeI64, decodeU32, encodeI32, encodeI64, encodeU32 } from '../src/wasm/leb128.js';
import { envNumber, Random } from './support/random.js';

const seed = envNumber('KITE_FUZZ_SEED', 20261201);
const runs = envNumber('KITE_FUZZ_RUNS', 300);
const root = join(import.meta.dirname, '..');

const corpus = ['examples', 'tests/programs']
  .flatMap((dir) =>
    readdirSync(join(root, dir))
      .filter((name) => name.endsWith('.kite'))
      .map((name) => join(root, dir, name)),
  )
  .map((path) => readFileSync(path, 'utf8'));

const VOCABULARY = [
  'fn', 'let', 'var', 'if', 'else', 'while', 'for', 'in', 'return', 'break', 'continue', 'match', 'struct', 'enum',
  'as', 'true', 'false', 'main', 'x', 'y', 'P', 'E', 'A', 'i32', 'i64', 'f64', 'bool', 'string', '0', '1', '2.5',
  '9999999999', '7i64', '"s"', '"', '(', ')', '{', '}', '[', ']', ',', ';', ':', '.', '..', '=>', '->', '=', '==',
  '!=', '<', '>', '<=', '>=', '+', '-', '*', '/', '%', '&&', '||', '!', '&', '|', '^', '~', '<<', '>>', '>>>', '_',
  '//', '/*', '*/', '\n', ' ', '\\', '@', '#',
];

function tokenSoup(random: Random): string {
  const length = random.int(0, 60);
  return Array.from({ length }, () => random.pick(VOCABULARY)).join(random.chance(0.5) ? ' ' : '');
}

function randomBytes(random: Random): string {
  const length = random.int(0, 80);
  return Array.from({ length }, () => String.fromCharCode(random.chance(0.9) ? random.int(9, 126) : random.int(0, 0xffff))).join('');
}

// Damages a real program slightly, which reaches much deeper into the compiler than random
// text because most of the program still parses and type checks.
function mutate(random: Random, source: string): string {
  let text = source;
  const edits = random.int(1, 3);
  for (let i = 0; i < edits; i += 1) {
    const at = random.int(0, text.length);
    const length = random.int(1, 12);
    const roll = random.next();
    if (roll < 0.4) text = text.slice(0, at) + text.slice(at + length);
    else if (roll < 0.7) text = text.slice(0, at) + random.pick(VOCABULARY) + text.slice(at);
    else {
      const from = random.int(0, text.length);
      text = text.slice(0, at) + text.slice(from, from + length) + text.slice(at);
    }
  }
  return text;
}

function checkInput(source: string): void {
  const result = compile(source);
  if (result.ok) {
    expect(WebAssembly.validate(result.wasm)).toBe(true);
  } else {
    expect(result.diagnostics.length).toBeGreaterThan(0);
    for (const item of result.diagnostics) {
      expect(item.span.start).toBeLessThanOrEqual(item.span.end);
    }
  }
  const formatted = formatSource(source);
  if (formatted.ok && formatted.text !== undefined) {
    const again = formatSource(formatted.text);
    expect(again.ok).toBe(true);
    expect(again.text).toBe(formatted.text);
  }
}

describe(`fuzzing the front end (seed ${seed})`, () => {
  it('never throws on random text', () => {
    const random = new Random(seed);
    for (let i = 0; i < runs; i += 1) {
      const source = random.chance(0.5) ? tokenSoup(random) : randomBytes(random);
      try {
        checkInput(source);
      } catch (error) {
        throw new Error(`input ${JSON.stringify(source)}: ${(error as Error).message}`);
      }
    }
  });

  it('never throws on damaged real programs', { timeout: 120_000 }, () => {
    const random = new Random(seed + 1);
    for (let i = 0; i < runs; i += 1) {
      const source = mutate(random, random.pick(corpus));
      try {
        checkInput(source);
      } catch (error) {
        throw new Error(`input ${JSON.stringify(source)}: ${(error as Error).message}`);
      }
    }
  });
});

describe(`LEB128 properties (seed ${seed})`, () => {
  const random = new Random(seed + 2);

  it('round-trips random u32 values using the minimal number of bytes', () => {
    for (let i = 0; i < 2000; i += 1) {
      const value = random.chance(0.2) ? random.int(0, 300) : random.u32();
      const bytes = encodeU32(value);
      expect(decodeU32(Uint8Array.from(bytes), 0)).toEqual({ value, next: bytes.length });
      expect(bytes.length).toBe(Math.max(1, Math.ceil((32 - Math.clz32(value)) / 7)));
    }
  });

  it('round-trips random i32 values', () => {
    for (let i = 0; i < 2000; i += 1) {
      const value = random.u32() | 0;
      const bytes = encodeI32(value);
      expect(decodeI32(Uint8Array.from(bytes), 0)).toEqual({ value, next: bytes.length });
      expect(bytes.length).toBeLessThanOrEqual(5);
    }
  });

  it('round-trips random i64 values', () => {
    for (let i = 0; i < 2000; i += 1) {
      const value = random.chance(0.1) ? BigInt(random.int(-200, 200)) : random.i64();
      const bytes = encodeI64(value);
      expect(decodeI64(Uint8Array.from(bytes), 0)).toEqual({ value, next: bytes.length });
      expect(bytes.length).toBeLessThanOrEqual(10);
    }
  });

  it('sets the continuation bit on every byte but the last', () => {
    for (let i = 0; i < 500; i += 1) {
      const bytes = encodeI64(random.i64());
      bytes.forEach((byte, index) => expect(byte >= 0x80).toBe(index < bytes.length - 1));
    }
  });
});
