# Changelog

The version in `package.json` is the version of this tree. kite has not been published to npm and has not been tagged.

## 0.1.0 - 2026-12-01

First version.

- Language: `i32`, `i64`, `f64`, `bool`, immutable UTF-8 strings, growable arrays, structs, enums with payloads, exhaustive `match`, function references, and local type inference. `if` and blocks are expressions. Loops support `break`, `continue`, and `return`.
- Compiler: lexer, recursive-descent parser, name resolution, type checker with multi-error diagnostics, and a WebAssembly binary encoder. Modules are validated in tests. A disassembler prints them back.
- Tooling: `kite run`, `kite build`, `kite check`, `kite fmt`, `kite disasm`, and `kite --version`.
- Standard prelude in `std/prelude.kite`, embedded into the compiler so the browser build can use it.
- Examples under `examples/`, each with golden output.
- Tests for each stage, fuzzing, and differential testing against a reference interpreter.
- A browser playground and a GitHub Actions workflow that can deploy it to GitHub Pages.
- Benchmark numbers against plain JavaScript, recorded in `docs/benchmarks.md`.
