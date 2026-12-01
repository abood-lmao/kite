import { describe, expect, it } from 'vitest';
import { compile } from '../src/compile.js';
import { interpret } from '../src/interpret.js';
import { runModule } from '../src/run.js';

async function both(source: string) {
  const compiled = compile(source);
  if (!compiled.ok) throw new Error(compiled.diagnosticsText);
  return { wasm: await runModule(compiled.wasm), interp: interpret(source) };
}

describe('reference interpreter', () => {
  it('wraps integer arithmetic the way Wasm does', async () => {
    const { wasm, interp } = await both(`
      fn main() {
        println(to_string(2147483647 + 1));
        print_i64(9223372036854775807i64 + 1i64);
        println("");
        print_i64(-9223372036854775807i64 - 1i64 >> 63i64);
        println("");
        print_i32(-7 / 2);
        print(" ");
        print_i32(-7 % 2);
        print(" ");
        print_i32(-1 >>> 28);
        print(" ");
        print_i32(1 << 33);
        println("");
      }
    `);
    expect(interp).toEqual(wasm);
    expect(interp.stdout).toBe('-2147483648\n-9223372036854775808\n-1\n-3 -1 15 2\n');
  });

  it('formats floats the way the host does', async () => {
    const { wasm, interp } = await both(`
      fn main() {
        print_f64(0.1 + 0.2); print(" ");
        print_f64(1.0 / 0.0); print(" ");
        print_f64(-1.0 / 0.0); print(" ");
        print_f64(0.0 / 0.0); print(" ");
        print_f64(-0.0); print(" ");
        print_f64(1e21);
      }
    `);
    expect(interp).toEqual(wasm);
    expect(interp.stdout).toBe('0.30000000000000004 inf -inf nan -0 1e+21');
  });

  it('shares arrays and structs by reference', async () => {
    const { wasm, interp } = await both(`
      struct Box { n: i32 }
      fn bump(b: Box) { b.n = b.n + 1; }
      fn main() -> i32 {
        let b = Box { n: 1 };
        bump(b);
        let xs = [1, 2];
        let ys = xs;
        push(ys, 3);
        b.n * 10 + len(xs)
      }
    `);
    expect(interp).toEqual(wasm);
    expect(interp.value).toBe(23);
  });

  it('stops runaway recursion with the same trap as the engine', () => {
    const result = interpret('fn f(n: i32) -> i32 { f(n + 1) + 1 }\nfn main() -> i32 { f(0) }');
    expect(result.trap).toBe('Maximum call stack size exceeded');
  });

  it('stops after the step budget', () => {
    const result = interpret('fn main() { while true { } }', 'loop.kite', { maxSteps: 1000 });
    expect(result.trap).toBe('step limit exceeded');
  });

  it('refuses programs with errors', () => {
    expect(() => interpret('fn main() { x }')).toThrow(/undefined-name/);
  });
});
