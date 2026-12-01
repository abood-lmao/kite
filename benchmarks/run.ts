import { readFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { join } from 'node:path';
import { compile } from '../src/compile.js';
import { runModule } from '../src/run.js';
import { JS_PROGRAMS } from './js.js';

// Compile time is the median of many runs of the whole pipeline, source text to Wasm bytes.
// Run time is the median of many runs of instantiate + main for kite, and of the
// equivalent function for JavaScript. Warm-up runs come first, so the samples are
// taken after the first compiles rather than during them. One stalled sample should
// not decide the median; set KITE_BENCH_SAMPLES=1 to print every sample.
const COMPILE_RUNS = 30;
const RUN_RUNS = 21;
const WARMUP = 5;

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

// Built at runtime so the timer is compiled apart from the programs it measures.
// Inside it, the program is an indirect call: the engine cannot delete that call
// when the return value looks unused, and it cannot slide the call outside the
// two clock reads. A direct call in this file can be inlined and then removed.
// `performance` is the global one. A function created this way is not a closure.
const timeOnce = new Function(
  'fn',
  `return (async () => {
    const start = performance.now();
    const value = await fn();
    const elapsed = performance.now() - start;
    globalThis.__kiteBenchSink = value;
    return elapsed;
  })();`,
) as (fn: () => unknown) => Promise<number>;

async function time(runs: number, body: () => unknown, label: string): Promise<number> {
  for (let i = 0; i < WARMUP; i += 1) await timeOnce(body);
  const samples: number[] = [];
  for (let i = 0; i < runs; i += 1) samples.push(await timeOnce(body));
  if (process.env.KITE_BENCH_SAMPLES === '1') {
    const low = Math.min(...samples);
    const high = Math.max(...samples);
    const listed = samples.map((sample) => sample.toFixed(2)).join(' ');
    console.error(`${label} ${low.toFixed(2)} .. ${high.toFixed(2)} ${listed}`);
  }
  return median(samples);
}

function ms(value: number): string {
  return value < 10 ? value.toFixed(2) : value.toFixed(1);
}

async function main(): Promise<void> {
  const root = join(import.meta.dirname, 'programs');
  const rows: string[] = [];
  for (const [name, js] of Object.entries(JS_PROGRAMS)) {
    const source = readFileSync(join(root, `${name}.kite`), 'utf8');
    const compiled = compile(source, `${name}.kite`);
    if (!compiled.ok) throw new Error(compiled.diagnosticsText);

    const ran = await runModule(compiled.wasm);
    const expected = js();
    if (ran.trap !== undefined || ran.stdout !== expected) {
      throw new Error(`${name}: kite printed ${JSON.stringify(ran.stdout)}, JavaScript ${JSON.stringify(expected)}`);
    }

    const compileMs = await time(COMPILE_RUNS, () => compile(source, `${name}.kite`), `${name} compile`);
    const kiteMs = await time(RUN_RUNS, () => runModule(compiled.wasm), `${name} kite`);
    const jsMs = await time(RUN_RUNS, js, `${name} js`);
    rows.push(
      `| ${name} | ${source.split('\n').length} | ${compiled.wasm.length} | ${ms(compileMs)} | ${ms(kiteMs)} | ${ms(jsMs)} | ${(kiteMs / jsMs).toFixed(2)}x |`,
    );
  }
  console.log(`Node ${process.version}, ${cpus()[0]?.model.trim() ?? 'unknown CPU'}, ${process.platform}`);
  console.log('');
  console.log('| program | lines | wasm bytes | compile (ms) | kite run (ms) | JS run (ms) | kite / JS |');
  console.log('|---|---:|---:|---:|---:|---:|---:|');
  for (const row of rows) console.log(row);
}

await main();
