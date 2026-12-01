import { describe, expect, it } from 'vitest';
import { check } from '../src/compile.js';

function codes(body: string, items = ''): string[] {
  return check(`${items}\nfn main() {\n${body}\n}\n`).diagnostics.map((item) => item.code);
}

describe('type checker', () => {
  it('accepts well-typed programs', () => {
    expect(
      codes(`
        let a: i64 = 5;
        let b: f64 = 1;
        let c = 1.5 * 2;
        let d = 2 * 1.5;
        let e = [1i64, 2, 3];
        let f: string[] = [];
        let g = if a > 2 { "big" } else { "small" };
        let h = a as f64 + b;
      `),
    ).toEqual([]);
  });

  it('gives unsuffixed integer literals the type their context expects', () => {
    expect(codes('let big: i64 = 3000000000;')).toEqual([]);
    expect(codes('let big = 3000000000;')).toEqual(['integer-range']);
    expect(codes('let small: i32 = -2147483648;')).toEqual([]);
  });

  it('requires both operands to have the same type', () => {
    expect(codes('let x = 1i64 + 1i32;')).toEqual(['type-mismatch']);
    expect(codes('let x = 1.0 == 1i64;')).toEqual(['type-mismatch']);
  });

  it('restricts operators to the types they make sense for', () => {
    expect(codes('let x = 7 % 2; let y = 7i64 >> 1i64;')).toEqual([]);
    expect(codes('let x = 1.5 % 2.0;')).toEqual(['type-mismatch']);
    expect(codes('let x = 1.5 & 2.0;')).toEqual(['type-mismatch']);
    expect(codes('let x = true + false;')).toEqual(['type-mismatch']);
    expect(codes('let x = "a" + "b";')).toEqual([]);
    expect(codes('let x = "a" < "b";')).toEqual(['type-mismatch']);
  });

  it('checks function calls and function values', () => {
    const items = 'fn inc(x: i32) -> i32 { x + 1 }';
    expect(codes('let f: fn(i32) -> i32 = inc; let y = f(2);', items)).toEqual([]);
    expect(codes('let y = inc(1, 2);', items)).toEqual(['arity-mismatch']);
    expect(codes('let y = inc("one");', items)).toEqual(['type-mismatch']);
  });

  it('treats diverging expressions as any type', () => {
    expect(codes('let x: i32 = if true { 1 } else { panic("no") };')).toEqual([]);
    expect(check('fn f() -> i32 { while true { } }\nfn main() {}').ok).toBe(true);
    expect(check('fn f() -> i32 { return 1; }\nfn main() {}').ok).toBe(true);
  });

  it('requires a return on every path', () => {
    expect(check('fn f(x: i32) -> i32 { if x > 0 { return 1; } }\nfn main() {}').diagnostics.map((d) => d.code)).toEqual([
      'missing-return',
    ]);
    expect(check('fn f(x: i32) -> i32 { while true { if x > 0 { break; } } }\nfn main() {}').ok).toBe(false);
  });

  it('checks match arms for exhaustiveness and payload arity', () => {
    const items = 'enum E { A, B(i32), C(i32, i32) }';
    expect(codes('let e = E.A; let n = match e { A => 0, B(x) => x, C(x, y) => x + y };', items)).toEqual([]);
    expect(codes('let e = E.A; let n = match e { A => 0, B(x) => x };', items)).toEqual(['not-exhaustive']);
    expect(codes('let e = E.A; let n = match e { A => 0, _ => 1 };', items)).toEqual([]);
    expect(codes('let e = E.B(1, 2);', items)).toEqual(['arity-mismatch']);
  });

  it('only allows assignment to var bindings, fields, and elements', () => {
    const items = 'struct P { x: i32 }';
    expect(codes('var a = 1; a = 2; let p = P { x: 1 }; p.x = 2; let xs = [1]; xs[0] = 2;', items)).toEqual([]);
    expect(codes('let a = 1; a = 2;')).toEqual(['immutable-assign']);
  });

  it('keeps types and values in separate roles', () => {
    expect(codes('let i32 = 1;')).not.toEqual([]);
    expect(codes('let P = 1;', 'struct P { x: i32 }')).toEqual(['name-conflicts']);
  });

  it('allows shadowing in nested scopes', () => {
    expect(codes('let x = 1; { let x = "s"; print(x); } print_i32(x);')).toEqual([]);
  });

  it('checks the built-in functions', () => {
    expect(codes('let xs = [1]; push(xs, 2); let n = len(xs) + len("abc");')).toEqual([]);
    expect(codes('push([1], "x");')).toEqual(['type-mismatch']);
    expect(codes('let n = len(5);')).toEqual(['type-mismatch']);
  });

  it('collects independent errors from several functions', () => {
    const result = check('fn a() -> i32 { true }\nfn b() -> bool { 1 }\nfn main() { c(); }');
    expect(result.diagnostics.map((d) => d.code)).toEqual(['type-mismatch', 'type-mismatch', 'undefined-name']);
  });
});
