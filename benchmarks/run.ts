import { readFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { compile } from '../src/compile.js';
import { runModule } from '../src/run.js';
import { JS_PROGRAMS } from './js.js';

// Compile time is the median of many runs of the whole pipeline, source text to Wasm bytes.
// Run time is the median of several runs of instantiate + main for kite, and of the
// equivalent function for JavaScript; both include their own warm-up runs first.
const COMPILE_RUNS = 30;
const RUN_RUNS = 7;
const WARMUP = 2;

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

async function time(runs: number, body: () => unknown): Promise<number> {
  for (let i = 0; i < WARMUP; i += 1) await body();
  const samples: number[] = [];
  for (let i = 0; i < runs; i += 1) {
    const start = performance.now();
    await body();
    samples.push(performance.now() - start);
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

    const compileMs = await time(COMPILE_RUNS, () => compile(source, `${name}.kite`));
    const kiteMs = await time(RUN_RUNS, () => runModule(compiled.wasm));
    const jsMs = await time(RUN_RUNS, js);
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
