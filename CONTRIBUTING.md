# Contributing

Bugs, docs, and small language changes are welcome. Please open an issue before a change that adds syntax or a type rule, because those have to stay in step with `docs/language.md`, the interpreter, and the tests.

## Setup

Node.js 22 or newer and npm. There is no Makefile. On Windows, the same npm scripts are the ones CI runs.

```sh
git clone https://github.com/abood-lmao/kite.git
cd kite
npm ci
npm ci --prefix playground
```

## Checks

Run these before opening a pull request:

```sh
npm run lint
npm run typecheck
npm test
npx tsx src/cli.ts fmt --check examples tests/programs benchmarks/programs std playground/src
```

`npm run coverage` prints V8 coverage for `src/`. A change to the compiler should not drop the coverage of the stage it touches without a reason.

`npm run build` writes `dist/`, which is gitignored. `npm run build:playground` typechecks the playground and writes `playground/dist/`, also gitignored.

The prelude that the compiler embeds is generated:

```sh
npm run gen:prelude
```

Edit `std/prelude.kite`, run that script, and commit both files. Do not hand-edit `src/stdlib/prelude.ts`.

## Tests

New behavior needs a test. A language change usually needs all of:

- a program in `tests/programs/` and the golden `.out` file next to it, which `npm test` will write on the first run if you use Vitest's snapshot update (`npx vitest run -u tests/programs.test.ts`)
- the same behavior in `src/interpret.ts`, because the differential test compares the two
- a diagnostic snapshot in `tests/diagnostics/` when the change is about an error

`docs/testing.md` explains the fuzzer and the seed variables.

## Docs

`docs/language.md` is the specification. If the implementation and that file disagree, fix one of them in the same change. `docs/design.md` should stay accurate about the pipeline and the memory layout. The benchmark table in `docs/benchmarks.md` is regenerated with `npm run bench`; replace the numbers only when you have re-run it, and keep the machine description that the script prints.

## Style

TypeScript is strict, ESM, and formatted the way the existing files are: two-space indent, no semicolons omitted where the file uses them. kite sources go through `kite fmt`. Match the tone of the README: plain description, no marketing language.

Commit messages should say what changed and why, in a sentence or two.
