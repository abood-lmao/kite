# Design

kite is a compiler you can read in a weekend. The implementation is the TypeScript under `src/`. This note walks the pipeline in the order a source file goes through it, then the parts that are easy to get wrong: the binary encoding, the memory layout, and the places where a production compiler would do something else.

## Contents

- [Pipeline](#pipeline)
- [Lexer](#lexer)
- [Parser](#parser)
- [Name resolution](#name-resolution)
- [Type checker](#type-checker)
- [Why there is no separate IR](#why-there-is-no-separate-ir)
- [WebAssembly bytes](#webassembly-bytes)
- [Code generation](#code-generation)
- [Memory strategy](#memory-strategy)
- [Disassembler](#disassembler)
- [Reference interpreter](#reference-interpreter)
- [Trade-offs](#trade-offs)
- [What a production compiler does differently](#what-a-production-compiler-does-differently)

## Pipeline

`compile` in `src/compile.ts` is the whole driver.

```text
source
  -> tokens          src/lexer.ts
  -> syntax tree     src/parser.ts
  -> symbols         src/resolve.ts
  -> typed tree      src/typecheck.ts
  -> bytes           src/wasm/emit.ts, src/wasm/module.ts
```

Each stage appends to one diagnostic list. A stage that finds an error still returns a tree, so later stages can look at the parts that parsed, but `compile` stops before code generation if any error was reported. Diagnostics are then sorted into source order. They arrive grouped by stage, and a reader expects the order of the file.

`check` is the same function without the encoder. The formatter stops after the parser: it reprints the tree and does not need types. That is why `kite fmt` can format a program that does not typecheck, and why it refuses a program that does not parse.

## Lexer

`src/lexer.ts` scans one character at a time and records, for every token, the file, the byte range, and the start and end line and column. The diagnostic printer uses the start column and the byte length to draw the carets. A span that crosses a newline is underlined only on its first line, out to the end of that line. Strings may contain raw newlines; a carriage return inside a string is dropped.

The lexer reports its own errors: a bad number, a bad escape, an unclosed string, an unclosed comment, a character that is not part of the language. Those tokens have kind `invalid`. The parser does not emit a second error for them. That is a deliberate filter. Without it, `0x` would be "bad number" from the lexer and "expected expression" from the parser, for one mistake.

Comments are not tokens. The formatter asks the lexer for them as a side list and prints them back next to the item or statement they were attached to. The parser never sees them, so a comment cannot change the parse.

Integer values are `bigint` at this stage, so a literal bigger than `i64` can still be tokenized and then rejected by the type checker with a span pointing at the digits. The lexer does not decide whether `3000000000` fits in `i32`.

## Parser

`src/parser.ts` is recursive descent. Expressions use precedence climbing: `parseExpr` parses a prefix, then consumes infix operators whose precedence is at least the minimum it was given. The precedence numbers live in `infixPrec`. Unary operators call `parseExpr` again with a higher minimum, which is what makes `-n as i64` group as `(-n) as i64`.

The grammar is small enough that there is no parser generator and no precedence table to keep in sync with one. The cost is that some decisions are written out by hand. `if` is a statement when it has no `else` and an expression when it does. A `{` in expression position is a block expression. A name followed by `{` is a struct literal. In an `if` condition, a `for` iterator, and a `match` scrutinee the following `{` is the body, so the parser does not treat it as a struct literal there. A struct literal in one of those positions is written in parentheses. Enum literals are recognized by a set of enum names collected in a pre-scan, so `Shape.Circle(1.0)` can be distinguished from a field access followed by a call. That pre-scan is a second walk of the tokens, not a second parser.

Error recovery is local. On a bad statement the parser skips tokens until it sees `;`, `}`, or the start of another statement or item. On a bad item it skips to the next `fn`, `struct`, or `enum` at brace depth zero. The goal is one error per broken statement, which `tests/diagnostics.test.ts` locks in. Recovery will sometimes skip a good statement that sits in the middle of a bad one. That is the usual trade: fewer cascading messages, and occasionally a swallowed span.

The tree in `src/ast.ts` is concrete enough to reprint. Integer and string nodes keep both the parsed value and the original spelling, so the formatter can leave `1_000` and `0x10` as they were written.

## Name resolution

`src/resolve.ts` parses the prelude, then builds scopes. Built-in functions sit in the outermost scope, prelude functions inside that, and the user's items inside that. A user function named `min` therefore hides the prelude `min`, and a local named `min` hides both.

Resolution is a walk, not a rewrite. Each identifier node is entered in a map from node id to symbol. Later stages do not look up strings again, so a misspelled name cannot accidentally bind in the backend. The "did you mean" hint asks the scopes that are live at that identifier, which is why a suggestion never names a local from a different function.

Struct and enum names are bound before their bodies are resolved. That is what allows `Node` to mention `Node`, and two structs to mention each other. Function signatures are bound the same way, before bodies, so recursion and mutual recursion fall out.

One namespace holds types and values. The alternative is Rust's approach, two namespaces, so a struct and a function may share a name. A single namespace is less to explain and makes `Point { ... }` unambiguous. The cost is that a local cannot be named after a struct that is in scope.

## Type checker

`src/typecheck.ts` is a second walk. It fills in `symbolTypes` and `exprTypes`. Inference is local and goes one way: the expected type is pushed into literals, `if` branches, and `match` arms, and an omitted local type is pulled from the initializer. There is no unification across a whole function and no general type inference. Parameters are annotated because the alternative, inferring them from call sites, needs a constraint solver and produces worse errors when it fails.

Integer literals are typed late on purpose. `1.5 + 2` would be an error if `2` were eagerly `i32`. The checker looks at an operator, sees an unsuffixed literal on one side and a concrete type on the other, and types the literal as that concrete type when the value fits. The encoder then has to fold `-2147483648` the same way, or the literal and the negation disagree about which node carries the type. `foldedInt` in the encoder mirrors that rule.

`match` exhaustiveness is a set difference between the enum's variants and the arms. `_` covers the rest. This is the Elm or Rust rule, reduced to a single pattern form. Nested patterns, or-patterns, and literal patterns are absent, so the check stays a set and not a matrix.

The checker also computes layout: field offsets, variant tags, and sizes. Those numbers are a code-generation concern living in the type checker because every later consumer, including the interpreter, needs the same offsets if it wants to agree with the binary. The interpreter does not use the offsets; it uses names. The duplication is only in the compiler's head, and the differential tests are what catch a disagreement.

Diagnostics carry a code (`type-mismatch`, `not-exhaustive`, `integer-range`, and the rest), a message, a span, and an optional hint. `src/diagnostic.ts` renders `file:line:col`, the source line, carets, and `hint:`. Rendering is separate from collecting so tests can snapshot the text without starting a terminal. The compiler does not stop at the first error. A function with five bad locals produces five messages. An error type on an expression suppresses some follow-on complaints, which is the difference between "keep going" and "complain that `<error>` is not `i32`" all the way down the file.

## Why there is no separate IR

A typical optimizing compiler lowers the typed tree to a smaller intermediate language, optimizes that, and only then picks instructions. kite emits Wasm opcodes straight from the typed tree.

The typed tree is already close to the machine kite has. Control flow is structured, the same shape Wasm requires: blocks, loops, and `if`, with no arbitrary goto. Expression types map onto `i32`, `i64`, and `f64` with a short table. Adding an IR would mean a second set of types and a second interpreter for that IR, in exchange for passes kite does not have. Inlining, register allocation, and dead code elimination are real, and they want an IR. They are also the reason the backend of LLVM is not a weekend project.

The practical consequence is visible in the bytes. Each local lives in one Wasm local for the whole function, including locals from branches that never run together. A block used as a value is just the block's instructions, not a temporary. Calls are direct `call` instructions when the callee is a named function, and `call_indirect` when the callee is a value. Nobody reorders independent expressions. Evaluation order in the source is evaluation order in the module, which keeps the interpreter honest.

## WebAssembly bytes

A module starts with the eight bytes `00 61 73 6d 01 00 00 00`: the magic number `\0asm` and version 1. After that is a sequence of sections. Each section is an id byte, a LEB128 payload length, and the payload. The encoder is `src/wasm/module.ts`. It emits sections in the order the specification requires.

| Id | Section | What kite puts in it |
|---|---|---|
| 1 | type | one function type per distinct `(params, results)` pair |
| 2 | import | the six `kite` host functions |
| 3 | function | type index of each local function |
| 4 | table | one `funcref` table, when the program has any functions |
| 5 | memory | one memory, minimum size in pages of 64 KiB, no maximum |
| 6 | global | one mutable `i32`, the bump pointer, initialized to the first heap byte |
| 7 | export | `memory`, and `main` when the program has one |
| 9 | element | the table's initial entries, active at offset 0 |
| 10 | code | locals and body of each function |
| 11 | data | one active data segment at offset 0, the literal pool |
| 0 | custom | the `name` section, function names only |

Ids 0 and the gaps are not a mistake. Custom sections use id 0 and may sit at the end. The element section is 9 because 8 is the start section, which kite does not use: the host calls the `main` export itself.

Integers in the binary are LEB128. Unsigned LEB128 stores seven bits per byte and sets the high bit on every byte except the last. Signed LEB128 is the same idea with sign extension, so a negative number does not need a fixed ten-byte encoding. `src/wasm/leb128.ts` is that codec. Floating constants are little-endian IEEE-754, written with a `DataView`.

A function body is a LEB128 size, then a compressed list of local types, then the instructions, then `0x0b` (`end`). Locals are grouped by type: a run of three `i32` locals is a count and one type byte, not three entries. The encoder groups them. Parameters are not in that list; they are locals `0 .. paramCount-1` already.

The `name` section is what lets the disassembler and browser developer tools show `fib` instead of `func13`. It is a custom section, so an engine that does not care about names still validates the module. kite writes subsection 1, function names, and skips local names. The specification allows either.

`WebAssembly.validate` accepts or rejects the finished buffer. The tests run it on every module the suite emits, including modules built by hand through `WasmModule` to pin a particular section layout. Validation is not a proof that the module matches the source. It is a proof that the bytes are a module. The differential tests are the other half.

## Code generation

`src/wasm/emit.ts` walks the typed tree and appends opcodes to a `Code` buffer. A few mappings are worth knowing before reading it.

Wasm values are `i32`, `i64`, or `f64`. kite `bool` is an `i32` that is only ever `0` or `1`, enforced by construction: comparisons produce those, `!` is `i32.eqz`, and `if` consumes the `i32`. References are `i32` addresses. The type checker is what stops a pointer being added to an integer; the Wasm type system cannot tell them apart.

Structured control uses Wasm's structured control. A `while` is `block`, `loop`, the condition, `br_if` out of the block, the body, `br` back to the loop, `end`, `end`. `break` is a branch to the block. `continue` is a branch to a nested block that sits just before the increment, so the increment still runs. A `for` over a range is that loop with an integer local. A `for` over an array loads the length once into a local and uses the same shape.

`if` as an expression is a Wasm `if` with a result type. Both branches push one value. When the type checker has given the `if` type `never`, because both branches return, the encoder still emits `unreachable` afterwards. Wasm's validator treats `unreachable` as producing whatever type the context wants. Without that, a `return` inside one branch would leave the stack short and the module would not validate. This is the sort of constraint a production backend hides inside its IR validator. Here it is a comment next to the instruction.

Calls to named functions are `call` with a static index. The first thirteen index slots are reserved: six imports (`print`, `print_i32`, `print_i64`, `print_f64`, `print_bool`, `panic`) and seven runtime functions (`alloc`, `memcopy`, `concat`, `str_eq`, `from_char`, `char_at`, `substr`). User functions, prelude included, follow. A function value is the index of that function inside the table, which is a dense list of the user and prelude functions. `call_indirect` takes the index, typechecks it against the type index of the expected signature, and traps if the dynamic type is wrong. The kite type checker rejects a bad call before then. The engine check is still there, because the table is untyped storage from Wasm's point of view.

Integer division is `i32.div_s` or `i64.div_s`. Those trap on zero and on the minimum value divided by `-1`. kite does not insert a check of its own; the trap is the specified behavior, and wrapping instead would be a silent disagreement with the language note. Addition is the wrapping add, on purpose.

## Memory strategy

Everything kite allocates lives in one linear memory. There is no garbage collector, and there is no free list. `alloc` is a bump pointer.

The data segment occupies the front of the memory. The first 16 bytes are zeros, so address 0 can be used as "no buffer" by empty arrays without aliasing a real object. String literals follow, each aligned to 4 bytes: a little-endian `i32` length, then the bytes, with no trailing NUL. Sharing is by interning. Two occurrences of `"hello"` are one address, which means a string comparison of two literals often compares equal pointers, but the compiler does not rely on that. `str_eq` always compares lengths and bytes, so a concatenated string compares equal to a literal with the same contents.

The heap starts at the next 8-byte boundary after the literals. Global 0 holds that address and moves forward. `alloc(n)` treats `n == 0` as 8, rounds up to a multiple of 8, checks that the new end does not overflow a 32-bit address, and grows the memory by enough 64 KiB pages to cover it. `memory.grow` returning `-1` is `out of memory`. The initial page count is whatever the literal pool needs, and at least one page.

This is simple, and it is also why long-running programs that allocate are unbounded. Game of Life in `examples/life.kite` allocates a new grid every generation and abandons the old one. For a small number of generations that is fine. For a server it would not be. A production runtime would use a garbage collector, or region allocation, or a pool for the grid. kite documents the bump pointer so the behavior is predictable: allocation order is source order, addresses only increase, and a use-after-free cannot happen because free does not exist. A use of a stale length can happen, and the array header is designed around that.

Arrays are a header plus a buffer, on purpose. If the elements lived inside the header, `push` would have to move the whole object and update every variable that held it. Wasm has no way to find those variables. An extra indirection fixes it. The header is stable, the buffer moves, and every copy of the array value sees the write. The cost is one load on every index, plus the bounds check.

The bounds check is `index >= length` as an unsigned compare, then a call to `panic` with the message `index out of bounds`, then `unreachable`. Unsigned is what makes a negative index fail closed. The check is not optional and not hoisted. A loop that indexes `xs[i]` pays it every iteration. Removing it would be an optimization, and it would be wrong for any index the compiler cannot prove.

Strings use the same length-prefix layout and the same allocator. Concatenation allocates `4 + leftLen + rightLen` and copies both sides. That is quadratic when a loop appends one byte at a time, which `docs/benchmarks.md` measures rather than hides. A rope, or a builder that amortizes, would be a library change with a different cost model. The language picked immutable strings with an obvious representation over a fast append.

Structs are a single allocation, fields in order, aligned. Enums are a tag plus payloads, and each variant has its own size. The alternative, a uniform size equal to the largest variant, wastes space and complicates the allocator for no benefit, because values are pointers: the surrounding array stores the pointer, not the payload. A language that puts enums inline in arrays, as Rust does, has to pick one size. kite's representation cannot do the Rust optimization of a null-pointer niche, and it cannot match on an enum without a load.

`bool` in memory is a normal `i32` load and store. It wastes three bytes per element inside a struct that also holds an `i32`. Packing booleans into a bitset would shrink `examples/life.kite` and complicate every load. Not worth it at this size.

The runtime helpers are themselves Wasm functions in the module, not host imports. `alloc`, `memcopy`, and the string helpers are ordinary code sections. A host that only implements the six documented imports can run a kite module. Putting `alloc` in the module means the memory policy is part of the binary, which a reader can disassemble, instead of a secret in the CLI.

## Disassembler

`src/wasm/disasm.ts` reads a module and prints a text form: types, imports, functions with indented bodies, the memory, the globals, the exports, and data segments. String data is printed as strings when the bytes are valid UTF-8. Call instructions print the callee's name from the `name` section when there is one.

It is a reader for the bytes kite writes. It is not a complete implementation of the WebAssembly text format, and it is not a second validator. Tests use it as an oracle in the other direction: encode a small module by hand, disassemble, and check that the text names the instructions that were just encoded. The playground shows the same text. If the encoder and the disassembler drift, those tests fail before a person has to diff hex.

`src/wasm/hex.ts` is the hex dump on the other tab. Sixteen bytes per line, offset, hex, and printable ASCII. No intelligence.

## Reference interpreter

`src/interpret.ts` evaluates the typed tree directly. Values are JavaScript numbers, bigints, booleans, byte arrays, and small objects for arrays, structs, enums, and functions. It does not look at Wasm at all.

Sharing the front end is intentional. A differential test that parsed twice could disagree with itself about the grammar and call it a backend bug. Sharing the backend would test nothing. The interpreter therefore reimplements overflow with the same wrapping arithmetic, the same division traps, the same bounds checks, and the same string rules. When both sides agree on a few hundred random programs and on every example, the encoder is probably implementing the language the type checker accepted. When they disagree, the failure includes the generated source, which is the useful part.

The interpreter is not a second product. It has no REPL, and `kite run` does not call it. It exists so the backend has something to be wrong against.

## Trade-offs

Boxed aggregates make the allocator and the calling convention uniform, and they make recursive enums trivial. They also mean every `Point` is a heap object, including ones that live and die inside a single call. A production compiler would pass a two-`f64` struct in registers or in locals and only allocate if the value escaped. kite has no escape analysis, so it allocates.

No garbage collector makes the memory story fit in one function. It also means the language is honest only about short programs. The examples are short programs.

Emitting bytes directly, instead of printing Wasm text and calling `wat2wasm`, removes a dependency and makes the encoder testable in-process. It also means kite does not get Binaryen's optimizations, and a bug in LEB128 is kite's bug. The LEB128 tests exist because of that.

Structured Wasm is a good match for kite's structured statements, and a bad match for a language with goto, irreducible control flow, or exceptions as a general mechanism. kite has none of those, so the backend never has to restructure a control-flow graph. Adding exceptions later would be a larger change than adding a new arithmetic operator.

Diagnostics that continue after an error are more useful and harder to test. The golden files in `tests/diagnostics/` are the contract. A "small" cleanup that drops a message or changes a span fails the snapshot, which is what you want in a compiler and annoying in an application.

## What a production compiler does differently

A compiler aimed at large programs splits these jobs across more pieces.

**Front end.** Production type checkers still do what kite does, carefully: many errors, stable codes, and spans that survive refactoring. They add module systems, incremental rechecking, and a language server that reuses the same diagnostics. The inference is usually a real constraint solver, because annotating every local is acceptable in kite and not in a language people write all day.

**IR.** LLVM, Cranelift, and the Go compiler's SSA form exist so that inlining, constant folding, bounds-check elimination, and register allocation are written once. The IR is verified by its own type checker. kite's "IR" is the typed AST, and the only checker is the Wasm validator at the end plus the tests. That catches malformed modules. It does not catch "this local is dead" or "this bounds check is redundant", because those are not invalid.

**Backend.** A production WebAssembly backend runs Binaryen or an equivalent, which rewrites the standard instruction sequences, merges locals, and removes unreachable blocks. An alternative is to emit LLVM IR and let LLVM's Wasm backend do it. Both pull in a large C++ dependency and a second mental model. kite's encoder is a few hundred lines and is the whole story.

**Memory.** Production languages pick a story and then spend years on it. Rust does not allocate in the first place for most values, and uses a borrow checker to make that safe. Go, OCaml, and Java allocate freely and collect. Wasm GC is a third option, with typed heap objects the engine can trace, which needs a different binary format for the objects. kite's bump pointer is the smallest story that can express strings and growable arrays. It will not scale, and the language documentation says so in the layout section rather than in a footnote.

**Linking.** Production toolchains compile a file at a time to an object format, then link. kite cannot, because the prelude is concatenated, types have no nominal identity across files, and the memory layout of the literal pool is decided at the end. Separate compilation needs a real module system first.

**Testing.** The differential setup is something production compilers do, usually against an older version of themselves or against a specification interpreter. The scale is different. A C compiler has decades of reduced test cases. kite generates a few hundred small programs from a fixed seed so that a failure is reproducible with `KITE_FUZZ_SEED`. That is the right size for this compiler, and it is not a substitute for a corpus of real programs. The `examples/` directory is the start of a corpus, not the end.
