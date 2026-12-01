# kite

kite is a small statically typed language. The compiler is written in TypeScript and writes a WebAssembly binary itself: no Binaryen, no wabt, and no LLVM. A program is one source file. `kite run` compiles it and runs it, and the same compiler runs in the browser.

```kite
fn fizzbuzz(n: i32) -> string {
  if n % 15 == 0 {
    "FizzBuzz"
  } else if n % 3 == 0 {
    "Fizz"
  } else if n % 5 == 0 {
    "Buzz"
  } else {
    to_string(n)
  }
}

fn main() {
  for i in 1..31 {
    println(fizzbuzz(i));
  }
}
```

`npm run kite -- run examples/fizzbuzz.kite` prints `1`, `2`, `Fizz`, and so on through `FizzBuzz` at 30. The range `1..31` includes 1 and excludes 31.

## Contents

- [Playground](#playground)
- [Requirements](#requirements)
- [Install](#install)
- [Command line](#command-line)
- [Language tour](#language-tour)
- [How the compiler works](#how-the-compiler-works)
- [Examples](#examples)
- [Tests](#tests)
- [Limitations](#limitations)
- [Roadmap](#roadmap)
- [License](#license)

## Playground

The playground compiles in the page. Diagnostics show up in the editor. Run executes the module in a worker and prints its output. Two other tabs show a disassembly of the module and a hex dump of the bytes. Share copies a URL whose fragment is the source; the fragment is not sent to a server.

The playground is deployed from `main` by [.github/workflows/pages.yml](.github/workflows/pages.yml). After that workflow has run, it is at <https://abood-lmao.github.io/kite/>. Before the first deploy, that address does not serve it.

The light theme, after running the hello example:

![kite playground in the light theme. The editor shows a program that sums the areas of a circle and a rectangle, and the output panel shows the total and five lines of stars.](docs/screenshots/playground.png)

To work on it locally:

```sh
npm ci
npm ci --prefix playground
npm run dev --prefix playground
```

The production build, which is what Pages serves, is:

```sh
npm run build:playground
npm run preview --prefix playground
```

## Requirements

Node.js 22 or newer, with npm. The compiler and the tests run on Windows, macOS, and Linux. Nothing else is required to compile or run a program: the runner uses the WebAssembly engine built into Node.

## Install

kite is not published to npm. The `package.json` is set up for a later publish (`bin`, `files`, `exports`, and type declarations) but the install path today is the source tree.

```sh
git clone https://github.com/abood-lmao/kite.git
cd kite
npm ci
npm run build
node dist/cli.js --version
node dist/cli.js run examples/fizzbuzz.kite
```

During development you can skip the build and run the TypeScript entry directly:

```sh
npm run kite -- run examples/fizzbuzz.kite
npm run kite -- --help
```

## Command line

```text
kite run <file.kite>                 compile and run
kite build <file.kite> [-o out.wasm] write a WebAssembly module
kite check <file.kite>...            report errors, write nothing
kite fmt [--check] <path>...         format files, or list files that differ
kite disasm <file.kite|file.wasm>    print the module as text
kite --version
kite --help
```

`kite run` prints the program's output. If `main` returns an `i32`, that value is the process exit status. A trap prints `trap: ...` to stderr and exits with status 1. Any other error, including a type error, also exits with status 1.

`kite build` writes `<name>.wasm` next to the source file unless `-o` (or `--out`) names another path. The module imports its printing functions from the module `kite` and exports `memory` and `main`. [docs/language.md](docs/language.md) lists the import signatures.

`kite fmt` rewrites `.kite` files in place and is idempotent: formatting the result again changes nothing. `kite fmt --check` prints the paths that are not formatted and exits with status 1. Directories are not walked recursively; a directory argument formats the `.kite` files directly inside it.

`kite check` and `kite fmt` accept more than one path. `kite run`, `kite build`, and `kite disasm` take one file.

A type error names the file, line, and column, reprints the source line, and underlines the span:

```text
tests/diagnostics/types.kite:17:11: error[integer-range]: integer literal does not fit in i32
    let h = 3000000000;
            ^^^^^^^^^^
hint: add an `i64` suffix, or use it where an i64 is expected
```

That line is one of nine errors in the same file. The compiler keeps going after an error and reports the others in source order.

## Language tour

A program is a list of functions, structs, and enums. Execution starts at `main`, which is either `fn main()` or `fn main() -> i32`.

```kite
struct Point {
  x: f64,
  y: f64,
}

fn length(p: Point) -> f64 {
  let dx = p.x;
  let dy = p.y;
  dx * dx + dy * dy
}
```

`let` binds an immutable local. `var` binds a mutable one. The type is optional and is inferred from the initializer. Parameters and fields always have a written type. `i32` and `i64` wrap on overflow. `f64` is IEEE-754. `bool` is `true` or `false`. Strings are immutable UTF-8. Arrays grow with `push` and are checked on every index.

```kite
enum Expr {
  Num(i32),
  Add(Expr, Expr),
}

fn eval(e: Expr) -> i32 {
  match e {
    Num(n) => n,
    Add(left, right) => eval(left) + eval(right),
  }
}
```

`match` on an enum has to cover every variant, or end in `_`. `if` and `{ ... }` are expressions as well as statements. The value of a block is its last expression; a semicolon discards that value. `for i in 0..n` counts from `0` up to but not including `n`. `for x in xs` walks an array.

The full rules, including overflow, traps, and the memory layout, are in [docs/language.md](docs/language.md).

## How the compiler works

`compile` in `src/compile.ts` runs five steps.

1. The lexer splits the file into tokens and records a line and column for each one. Comments are kept for the formatter and otherwise dropped.
2. The parser is a recursive descent with precedence climbing. On a syntax error it skips to the next statement or item, so one missing token does not flood the rest of the file with follow-on errors.
3. Name resolution loads the prelude, builds nested scopes, and resolves every use to a symbol. Suggestions are drawn from names that are actually in scope.
4. The type checker infers local types, checks that `match` is exhaustive, and lays out structs and enum variants. It records a type for every expression.
5. Code generation walks that typed tree and emits Wasm instructions. A separate encoder writes the binary: LEB128 integers, then the type, import, function, table, memory, global, export, element, code, and data sections, and a `name` custom section.

There is no intermediate language between the typed tree and Wasm. That choice, the calling convention, and the allocator are explained in [docs/design.md](docs/design.md).

The bytes are checked with `WebAssembly.validate` in the tests, and a disassembler in `src/wasm/disasm.ts` prints them back as text. The playground's Disassembly tab is that printer. `src/interpret.ts` is a second implementation of the same language, used to check the code generator. It shares the front end and none of the backend.

## Examples

| File | What it does |
|---|---|
| [examples/fizzbuzz.kite](examples/fizzbuzz.kite) | FizzBuzz from 1 to 30 |
| [examples/fibonacci.kite](examples/fibonacci.kite) | Recursive `i32` Fibonacci and an iterative `i64` one, including `fib(90)` |
| [examples/quicksort.kite](examples/quicksort.kite) | Quicksort over an array filled from a linear congruential generator |
| [examples/calculator.kite](examples/calculator.kite) | An expression tree of structs and enums, with division by zero as a value |
| [examples/strings.kite](examples/strings.kite) | Reverse, palindrome, and a byte-wise rotation |
| [examples/mandelbrot.kite](examples/mandelbrot.kite) | The Mandelbrot set as text |
| [examples/life.kite](examples/life.kite) | Conway's Game of Life, a glider on a wrapping grid |

Each file has a golden output next to it (`fizzbuzz.out`, and the same for the others). `npm test` compiles every example, validates the module, runs it, and compares. The same check covers `tests/programs/`.

[docs/benchmarks.md](docs/benchmarks.md) times five of these workloads against the same algorithm in plain JavaScript, in one Node process. The numbers are medians from one machine, and the page shows two runs because the medians move. They are not a general claim about WebAssembly.

## Tests

```sh
npm test
npm run coverage
npm run lint
npm run typecheck
```

`npm test` is the Vitest suite: lexer, parser, resolver and type checker, diagnostics snapshots, formatter, encoder, disassembler, CLI, the example programs, fuzzing, and differential testing. [docs/testing.md](docs/testing.md) describes each of those and the two environment variables that change the fuzzer. `npm run lint` is ESLint. `npm run typecheck` is `tsc --noEmit` with strict options. `npm run coverage` is the same tests with V8 coverage of `src/`.

CI runs lint, the type checker, `kite fmt --check` on the committed kite sources, the tests on Ubuntu, macOS, and Windows, a production `npm run build`, `node dist/cli.js run examples/fizzbuzz.kite`, and the playground build.

## Limitations

- One file. There are no modules, no imports of other kite files, and no separate compilation.
- `main` is required. `kite check` on a snippet that has no `main` reports an error.
- Structs, enums, arrays, and strings are pointers. Assigning one copies the pointer, and a field write is visible through every copy. Nothing is freed. A long-running loop that allocates will grow memory until `memory.grow` fails, and then trap.
- Function values do not capture locals. There are no lambdas and no nested functions.
- Strings are compared and indexed by raw UTF-8 bytes. `len("é")` is 2. Concatenation copies both sides.
- `match` only accepts enums. Integer and boolean matches are not supported.
- No generics, no overloading, no methods, and no operator definitions.
- The code generator does not optimize. Locals are not reused across disjoint scopes, and there is no inlining.
- The only host functions are printing and `panic`. There is no file access, no clock, and no allocation API exposed to the program beyond `push` and string concatenation.
- `print_f64` prints a short decimal, the same conversion JavaScript uses for `String(number)`. It is not a bit-exact dump.
- The playground kills a run after 5 seconds. That limit is in the page, not in the language.

## Roadmap

Ideas for later, not commitments:

- Reclaiming unreachable allocations
- Closures
- Splitting a program across files
- A language server, using the diagnostics the compiler already produces
- Source maps from Wasm locations back to kite source

Not planned: an LLVM or Cranelift backend, a self-hosting compiler, macros, a package manager, async, threads, and a hosted multi-user playground. The point of kite is that the whole pipeline is small enough to read.

## License

[MIT](LICENSE). Copyright (c) 2026 Abdelrahman Almasri.
