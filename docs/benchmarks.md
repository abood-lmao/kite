# Benchmarks

These numbers compare kite with the same algorithms written in plain JavaScript. Both run in one Node process: kite is compiled to WebAssembly and instantiated with the `kite` imports, and the JavaScript calls the equivalent function directly. The point of the table is to show where the implementation is fine and where it is not. It is one machine, one Node version, and a handful of small programs.

Regenerate it with:

```sh
npm run bench
```

The script checks that both sides print the same text before it times anything. A program that has drifted fails the run instead of publishing a number.

## Method

Compile time is the whole pipeline, from source text to Wasm bytes. It is the median of 30 runs, after 5 warm-up runs.

Run time is instantiation plus `main` for kite, and the equivalent function for JavaScript. It is the median of 21 runs, after 5 warm-up runs. The JavaScript has already been parsed by Node. The kite run time includes `WebAssembly.instantiate`, which a long-running host would pay once. For these programs that cost is small next to the loop, except where the loop itself is tiny.

The clock is `performance.now()`. The timed call goes through a function built with `new Function`, and the return value is stored on the global object. A direct call in `benchmarks/run.ts` can be inlined, and a pure function whose result is ignored can be deleted or moved outside the two clock reads. The indirect call cannot. `KITE_BENCH_SAMPLES=1` prints every sample to stderr, with the low and the high, so a stalled sample is visible instead of being averaged away in silence.

The machine below is whatever `npm run bench` printed on the day the table was updated.

## Results

Recorded on 1 December 2026. These are two invocations, one after the other, on the same machine. Byte sizes do not move. Times do.

```text
Node v22.23.4, AMD Ryzen 5 3500 6-Core Processor, win32
```

First invocation:

| program | lines | wasm bytes | compile (ms) | kite run (ms) | JS run (ms) | kite / JS |
|---|---:|---:|---:|---:|---:|---:|
| fib | 13 | 1762 | 4.23 | 8.09 | 11.8 | 0.69x |
| sieve | 21 | 2088 | 2.62 | 62.9 | 166.5 | 0.38x |
| mandelbrot | 28 | 2035 | 3.74 | 20.9 | 23.9 | 0.87x |
| quicksort | 47 | 2640 | 2.32 | 29.1 | 38.2 | 0.76x |
| strings | 18 | 1923 | 1.40 | 36.6 | 0.08 | 468.28x |

Second invocation, immediately afterwards:

| program | lines | wasm bytes | compile (ms) | kite run (ms) | JS run (ms) | kite / JS |
|---|---:|---:|---:|---:|---:|---:|
| fib | 13 | 1762 | 2.14 | 8.20 | 16.7 | 0.49x |
| sieve | 21 | 2088 | 2.77 | 68.5 | 301.7 | 0.23x |
| mandelbrot | 28 | 2035 | 3.91 | 37.2 | 36.8 | 1.01x |
| quicksort | 47 | 2640 | 12.0 | 106.4 | 88.2 | 1.21x |
| strings | 18 | 1923 | 4.85 | 146.4 | 0.07 | 2146.90x |

A ratio below 1 means the kite run finished sooner. Compile time is not part of the ratio.

The second invocation was slower in several rows, and the quicksort ratio crossed 1. Samples from `KITE_BENCH_SAMPLES=1` on the same day show the shape of that noise: most samples of a short run cluster, and a few are several times slower, which is a pause in the process. A median of 21 still moves when many samples are paused. The JavaScript string loop is short enough that a pause usually misses it, so its median stays near 0.08 ms while kite's median absorbs the pause. The strings ratio from a noisy run is an upper bound.

## What each program does

`benchmarks/programs/` holds the kite. `benchmarks/js.ts` holds the JavaScript. They are smaller than the examples, so that the timed part dominates file size.

- **fib.** Recursive `fib(30)` on `i32`. Both sides do the same tree of calls. The ratio in these two runs is 0.69x and 0.49x. Other runs the same day sat between about 0.5x and 1.1x. kite is close to JavaScript here. The function is small, the arithmetic wraps the same way, and neither implementation gets a closed form.
- **sieve.** Count the primes below 2,000,000 with an array of flags. kite was faster on every run, including runs not shown here. The ratio was between about 0.2x and 0.5x. kite's array is a typed buffer with an explicit bounds check. The JavaScript is a dense array of booleans, which V8 handles less directly.
- **mandelbrot.** Escape-time iteration over a 400 by 300 grid, 200 iterations, `f64` arithmetic, no allocation inside the loop. The two runs are 0.87x and 1.01x. Other runs gave the win to either side. Both are scalar floating-point with a similar loop. kite is not auto-vectorized. This is not a stable gap.
- **quicksort.** Sort 200,000 integers from a linear congruential generator, then scan the result. The JavaScript uses `Math.imul` so the generator wraps like `i32`. The first run is 0.76x and the second is 1.21x. When the samples are not paused, the two sides are in the same range: a typed buffer against a packed array of numbers, both doing the same comparisons.
- **strings.** Build a 5,000-byte string one byte at a time, then count vowels. kite concatenates by allocating a new string and copying both sides, so this loop copies about `5000 * 5001 / 2` bytes. JavaScript strings are a different representation, and V8 optimizes this append pattern. After warm-up the JavaScript median stayed at 0.07 ms or 0.08 ms in every run. kite's fastest samples were about 15 ms, which is about 200x, and the medians in the tables are higher because paused samples pull them up. The gap is the representation, not the pause: a builder that kept a growable buffer would remove most of it. The language does not have one.

## What this does not show

- It does not compare against Rust, clang, or a Binaryen-optimized module. Those would measure a different compiler.
- It does not separate `WebAssembly.instantiate` from the loop. A program that ran for several seconds would dilute that overhead further; `fib(30)` is the shortest of these loops.
- It does not pin the process to an empty machine. The two tables are the evidence: byte sizes match, and several medians do not. Sieve's direction survived that. Quicksort's direction did not. The strings direction survived, and the size of the ratio did not.
- Compile time of these files is a few milliseconds when a sample is not paused. A 10,000-line program is not in this table. The pipeline does not optimize, which is part of why a small file compiles this quickly, and also why the generated code is what the tables measure.
