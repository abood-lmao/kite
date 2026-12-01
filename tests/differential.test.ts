import { describe, expect, it } from 'vitest';
import { compile } from '../src/compile.js';
import { formatSource } from '../src/fmt.js';
import { interpret } from '../src/interpret.js';
import { runModule } from '../src/run.js';
import { generateProgram } from './support/generate.js';
import { envNumber } from './support/random.js';

// Differential testing: random well-typed programs run both as Wasm and in the reference
// interpreter, and the two must agree on output, trap, and return value. The seed and the
// number of programs can be changed with KITE_FUZZ_SEED and KITE_FUZZ_RUNS.
const seed = envNumber('KITE_FUZZ_SEED', 20261201);
const runs = envNumber('KITE_FUZZ_RUNS', 300);

describe(`differential testing (seed ${seed}, ${runs} programs)`, () => {
  it('Wasm and the interpreter agree on every generated program', { timeout: 300_000 }, async () => {
    const stats = { traps: 0, outputs: 0 };
    for (let i = 0; i < runs; i += 1) {
      const programSeed = seed + i;
      const source = generateProgram(programSeed);
      const context = `program seed ${programSeed}:\n${source}`;

      const compiled = compile(source, `gen-${programSeed}.kite`);
      if (!compiled.ok) throw new Error(`generator produced an ill-typed ${context}\n${compiled.diagnosticsText}`);
      expect(WebAssembly.validate(compiled.wasm), context).toBe(true);

      const wasm = await runModule(compiled.wasm);
      const reference = interpret(source, `gen-${programSeed}.kite`);
      expect(reference, context).toEqual(wasm);

      if (wasm.trap) stats.traps += 1;
      stats.outputs += wasm.stdout.length;
    }
    // Guards against a generator that silently degenerates into programs that trap at once.
    expect(stats.traps).toBeLessThan(runs / 2);
    expect(stats.outputs).toBeGreaterThan(runs * 10);
  });

  it('the formatter is idempotent and meaning-preserving on generated programs', () => {
    for (let i = 0; i < Math.min(runs, 100); i += 1) {
      const source = generateProgram(seed + 100_000 + i);
      const once = formatSource(source);
      if (!once.ok || once.text === undefined) throw new Error(once.diagnosticsText);
      expect(formatSource(once.text).text).toBe(once.text);
      const before = compile(source);
      const after = compile(once.text);
      if (!before.ok || !after.ok) throw new Error('compile failed');
      expect(Buffer.from(after.wasm).equals(Buffer.from(before.wasm))).toBe(true);
    }
  });
});
