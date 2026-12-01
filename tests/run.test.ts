import { describe, expect, it } from 'vitest';
import { compile } from '../src/compile.js';
import { runModule } from '../src/run.js';

async function run(source: string): Promise<{ stdout: string; trap?: string; value?: number | bigint }> {
  const compiled = compile(source, 'test.kite');
  if (!compiled.ok) throw new Error(compiled.diagnosticsText);
  expect(WebAssembly.validate(compiled.wasm)).toBe(true);
  return runModule(compiled.wasm);
}

describe('compile and run', () => {
  it('prints a string', async () => {
    const result = await run(`
      fn main() {
        print("hi");
      }
    `);
    expect(result.trap).toBeUndefined();
    expect(result.stdout).toBe('hi');
  });

  it('adds integers', async () => {
    const result = await run(`
      fn main() -> i32 {
        1 + 2
      }
    `);
    expect(result.value).toBe(3);
  });

  it('wraps i32 overflow', async () => {
    const result = await run(`
      fn main() -> i32 {
        2147483647 + 1
      }
    `);
    expect(result.value).toBe(-2147483648);
  });

  it('runs if, while, and for', async () => {
    const result = await run(`
      fn main() -> i32 {
        var s = 0;
        var i = 0;
        while i < 4 {
          s = s + i;
          i = i + 1;
        }
        for n in 0..3 {
          s = s + n;
        }
        s
      }
    `);
    expect(result.value).toBe(9);
  });

  it('builds strings', async () => {
    const result = await run(`
      fn main() {
        println(to_string(-42));
        println("ab" + "c");
      }
    `);
    expect(result.stdout).toBe('-42\nabc\n');
  });
});
