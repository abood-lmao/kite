# Testing

The test runner is Vitest, configured in `vitest.config.ts`. `npm test` runs every file matching `tests/**/*.test.ts`. `npm run coverage` is the same run with V8 coverage of `src/`, excluding `src/cli.ts`, which only forwards to `src/commands.ts`.

## Contents

- [Per stage](#per-stage)
- [Programs and golden output](#programs-and-golden-output)
- [Diagnostics](#diagnostics)
- [Fuzzing](#fuzzing)
- [Differential testing](#differential-testing)
- [Coverage](#coverage)

## Per stage

| File | What it locks |
|---|---|
| `tests/lexer.test.ts` | token kinds, spans, numeric suffixes, string escapes, comments |
| `tests/parser.test.ts` | precedence, struct and enum literals, `if` as expression or statement, error recovery |
| `tests/typecheck.test.ts` | inference, `match` exhaustiveness, `main`, casts |
| `tests/diagnostics.test.ts` | the rendered text of multi-error programs |
| `tests/fmt.test.ts` | comment placement, literal spelling, and formatting twice |
| `tests/leb128.test.ts` | fixed LEB128 vectors, including the `i64` extremes |
| `tests/wasm.test.ts` | section order, a hand-built module that runs, disassembly, hex dump |
| `tests/cli.test.ts` | `run`, `build`, `check`, `fmt`, `disasm`, exit status |
| `tests/run.test.ts` | the host imports: print, trap text, `main`'s return value |
| `tests/interpret.test.ts` | the reference interpreter on its own |

Every module the suite emits, including modules from later tests, is passed to `WebAssembly.validate`. A module that does not validate is a failed test even if the runner would never have reached it.

The formatter tests include idempotence: `format(format(source))` equals `format(source)`. The differential file repeats that check on generated programs and also checks that formatting does not change the bytes of a well-typed program. The formatter is allowed to change whitespace and the placement of trivia. It is not allowed to change what the encoder emits.

## Programs and golden output

`tests/programs.test.ts` reads every `*.kite` file in `examples/` and `tests/programs/`. For each file it:

1. compiles the source,
2. checks `WebAssembly.validate` on the bytes,
3. runs the module,
4. compares a transcript with the `.out` file next to the source,
5. runs the reference interpreter on the same source and expects the same stdout, trap, and return value.

The transcript is the stdout, then either `[trap] ...` or `[exit n]` when `main` returns an `i32`. A program that traps still has a golden file. `tests/programs/trap_divide.kite` prints one line and then traps; the golden file records both.

Updating a golden file on purpose is `npx vitest run -u tests/programs.test.ts`. Review the diff. A change in a trap message or a floating print can update many files at once, and some of those updates are the bug.

`tests/programs/` holds cases the examples do not need to show: wrapping arithmetic, the exact division traps, casts that lose bits, memory growth past the first page, shadowing, and evaluation order. The examples are there to be read. Both directories are held to the same bar.

## Diagnostics

`tests/diagnostics/*.kite` are programs that are supposed to fail. The test compiles each one and compares the rendered diagnostics with the `.txt` file of the same name. The text includes the file name, the line, the column, the source line, the carets, and any hint. A change to wording or to a span updates the snapshot, which is the point of checking the rendered form instead of the diagnostic objects: the text is what a person sees.

One test compiles a file with several independent mistakes and expects several errors, so a regression that returns only the first error fails even if the snapshot was trimmed by accident. Another feeds the parser a statement with a syntax error followed by a good statement, and expects the good statement to be checked rather than skipped.

## Fuzzing

`tests/fuzz.test.ts` generates inputs from a deterministic generator in `tests/support/random.ts`. Nothing is left to `Math.random`. A failure reprints the input.

Two environment variables change the run:

| Variable | Default | Effect |
|---|---|---|
| `KITE_FUZZ_SEED` | `20261201` | seed for the generator |
| `KITE_FUZZ_RUNS` | `300` | how many inputs to try |

The front-end fuzz does not try to be well typed. Half of the inputs are a soup of real tokens glued together with or without spaces. Half are random bytes, including non-ASCII. A second test takes a real program from `examples/` or `tests/programs/` and deletes, inserts, or duplicates a small slice. For every input the contract is:

- `compile` and `formatSource` return. They do not throw.
- A successful compile validates as WebAssembly.
- A failed compile produces at least one diagnostic, and every span has a start at or before its end.
- If the formatter accepts the input, formatting the formatted text again is a no-op.

LEB128 fuzzing in the same file round-trips random `u32`, `i32`, and `i64` values, checks that an unsigned encoding uses the minimum number of bytes, and checks that only the last byte lacks the continuation bit.

## Differential testing

`tests/differential.test.ts` asks `tests/support/generate.ts` for programs that are supposed to be well typed: a handful of functions, straight-line arithmetic, branches, loops with a bounded trip count, arrays, and strings. The generator is not a second type checker. Each program is compiled, and a program that does not typecheck fails the test immediately, because that is a generator bug.

Each program then runs in Wasm and in the interpreter. The two results have to match on stdout, on whether it trapped, and on the trap text or the return value. The Wasm module has to validate. A counterexample prints the seed and the whole generated source.

The generator aims at programs that do some work. The test fails if more than half of them trap, or if they produce almost no output. Those guards exist so a generator that emits `panic("x")` in `main` and nothing else cannot go green.

The seed and the count are the same variables as the fuzzer. To replay one program, set `KITE_FUZZ_SEED` to the program seed from the failure and `KITE_FUZZ_RUNS` to `1`. Program `i` is generated from `seed + i`, so a failure that names `program seed 20261242` is replayed with that seed and one run.

```sh
KITE_FUZZ_SEED=20261242 KITE_FUZZ_RUNS=1 npx vitest run tests/differential.test.ts
```

```powershell
$env:KITE_FUZZ_SEED = "20261242"
$env:KITE_FUZZ_RUNS = "1"
npx vitest run tests/differential.test.ts
```

The interpreter shares the lexer, parser, resolver, and type checker with the compiler. A bug in those stages is invisible to the comparison. The stage tests and the fuzzer are what cover them. The comparison is there to catch the encoder, the runtime helpers, and the interpreter drifting apart.

## Coverage

`npm run coverage` prints a table for `src/**/*.ts`. The CLI entry is excluded because it is a dozen lines of process wiring, covered indirectly by `tests/cli.test.ts` through `runCli`.

Coverage is a floor, not a goal. A high number on `src/parser.ts` does not mean the recovery paths are right; the diagnostic snapshots are what mean that. A high number on `src/wasm/emit.ts` means the generated programs exercised most instruction selections. The differential generator is written to reach arrays, strings, calls, and branches so that those lines are not only covered by the hand-written examples.

The playground is not part of this coverage run. It is typechecked and bundled by `npm run build:playground`, and CI does that on Ubuntu. There is no browser test that clicks Run. The screenshot in the README is produced by hand from that build, and it is not a regression test.
