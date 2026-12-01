# Language

This is the specification of kite 0.1.0. The compiler, the reference interpreter, and this file are meant to agree. Where a later section says a program traps, both implementations stop the program and report that message.

A kite program is one UTF-8 source file. A leading byte order mark is ignored. The compiler does not read other files, except that it always compiles the prelude in as if it were part of the program. The prelude's diagnostics, if it ever had any, are reported against `std/prelude.kite`.

## Contents

- [Lexical structure](#lexical-structure)
- [Program structure](#program-structure)
- [Types](#types)
- [Functions](#functions)
- [Statements and expressions](#statements-and-expressions)
- [Operators](#operators)
- [Variables](#variables)
- [Control flow](#control-flow)
- [Structs](#structs)
- [Enums and match](#enums-and-match)
- [Arrays](#arrays)
- [Strings](#strings)
- [Function values](#function-values)
- [Casts](#casts)
- [Built-in functions](#built-in-functions)
- [Prelude](#prelude)
- [Numbers, overflow, and traps](#numbers-overflow-and-traps)
- [Memory](#memory)
- [Running a module](#running-a-module)

## Lexical structure

Comments are `//` to the end of the line, and `/* ... */`. Block comments do not nest. An unclosed block comment is an error.

Identifiers are ASCII: a letter or `_`, then letters, digits, and `_`. Keywords are reserved:

```text
fn let var if else while for in return break continue match
struct enum true false as i32 i64 f64 bool string
```

Integer literals are decimal, `0x` hexadecimal, or `0b` binary. Underscores may separate digits (`1_000`, `0xFFFF_FFFF`). A suffix `i32`, `i64`, or `f64` fixes the type. Without a suffix, the literal takes its type from context: the expected type, or the type of the other operand of an operator, and otherwise `i32`. The value has to fit the type it is given. `-2147483648` is a valid `i32`, because negation of an integer literal is part of the literal. `3000000000` is not an `i32`, and the error suggests an `i64` suffix.

Floating literals use the usual decimal form, including `.5`, `1.5e3`, and `2.5e-7`. They are `f64`. A `f64` suffix is allowed and changes nothing (`1.5f64`, `2f64`). A non-finite value, such as `1e9999`, is an error. `-0.0` is negative zero.

String literals are double quoted. Escapes are `\n`, `\r`, `\t`, `\\`, `\"`, `\0`, and `\u{hex}` with one to six hex digits. The hex value has to be a Unicode scalar: at most `10FFFF`, and not a surrogate. Unknown escapes are an error, and the lexer finishes the string so that one bad escape does not become a second error.

## Program structure

A file is a sequence of items. An item is a function, a struct, or an enum. Items are not nested. Names of items, parameters, locals, and type declarations share one namespace. Declaring a name twice in the same scope is an error. A local may shadow a function from an outer scope. A local may not reuse the name of a struct or enum that is in scope.

Every program has exactly one user-written `main`. It is either

```kite
fn main() { ... }
```

or

```kite
fn main() -> i32 { ... }
```

The `i32` is the exit status of `kite run`. A missing `main`, or a `main` with parameters or a different return type, is an error.

## Types

| Type | Meaning |
|---|---|
| `i32` | 32-bit two's complement integer |
| `i64` | 64-bit two's complement integer |
| `f64` | IEEE-754 binary64 |
| `bool` | `true` or `false` |
| `string` | immutable UTF-8 bytes |
| `T[]` | growable array of `T` |
| a struct name | a struct value |
| an enum name | an enum value |
| `fn(T1, T2) -> R` | function taking those arguments and returning `R` |
| `fn(T1, T2)` | function returning nothing |

`i32`, `i64`, `f64`, and `bool` are stored inline. A struct, enum, array, string, or function value is a reference, four bytes wide. Copying the value copies those four bytes. Two variables can therefore point at the same struct, array, or enum. There is no syntax for a deep copy.

There is no implicit conversion between `i32`, `i64`, and `f64`. An integer literal with no suffix is the one exception, and only when the value fits. `1.5 + 2` is `f64` because `2` adapts. `1.5 + 2i64` is a type error. `if` conditions and `while` conditions are `bool`. Numbers are not truthy.

The type of a `let` or `var` may be written, or left to be inferred from the initializer. An empty array literal has no element type of its own, so it needs a type on the binding or a context that expects one:

```kite
let xs: i32[] = [];
```

## Functions

```kite
fn add(a: i32, b: i32) -> i32 {
  a + b
}
```

Parameters always have types. The return type is omitted when the function returns nothing. The body is a block. If the function returns a value, every path has to produce one: the block's tail expression, or a `return`. If the function returns nothing, a tail expression is an error; end the statement with a semicolon, or omit it.

Functions may call each other in any order, and may recurse. There is no overloading. A function name used as a value has the function's type. See [Function values](#function-values).

## Statements and expressions

A block is a sequence of statements and an optional tail expression. The tail, when there is one, is the value of the block. A semicolon turns an expression into a statement and discards its value.

```kite
let x = {
  let y = 2;
  y + 1
};
```

`x` is `3`. Statements are `let`, `var`, `return`, `break`, `continue`, `while`, `for`, assignment, an expression followed by `;`, and `if`. Each of those ends with `;` except `while`, `for`, and `if`, which end with a block.

`if` without `else` is only a statement. `if` with `else` can be an expression, and both branches then have to have the same type:

```kite
let label = if n > 0 { "positive" } else { "non-positive" };
```

`else if` is an `else` whose body is another `if`. Assignment is `=`, and the left side is a `var` local, a field, or an array index. `let` bindings cannot be assigned.

Operands of a call, operands of an operator, and the parts of an assignment are evaluated left to right. For `a[i] = v` that is the array, then the index, then the value. `&&` and `||` do not evaluate the right operand when the left one decides the result. A direct call evaluates its arguments left to right. An indirect call evaluates the callee, then the arguments.

## Operators

Higher in the table binds tighter. All of these are left associative. Unary operators bind tighter than `as`. Postfix calls, indexing, and field access bind tighter than unary operators, so `-xs[0]` is `-(xs[0])` and `-n as i64` is `(-n) as i64`.

| Operators | Meaning |
|---|---|
| `\|\|` | boolean or, short-circuit |
| `&&` | boolean and, short-circuit |
| `==` `!=` `<` `>` `<=` `>=` | comparison |
| `\|` | bitwise or |
| `^` | bitwise xor |
| `&` | bitwise and |
| `<<` `>>` `>>>` | shift left, arithmetic right, logical right |
| `+` `-` | add, subtract; `+` also concatenates strings |
| `*` `/` `%` | multiply, divide, remainder |
| `as` | cast |
| `!` `~` `-` | boolean not, bitwise not, negation |
| `()` `[]` `.` | call, index, field |

Comparisons do not chain: `a < b < c` parses as `(a < b) < c`, which is a type error because the left side is `bool`. Bitwise operators and shifts require `i32` or `i64`, the same type on both sides. `+` on strings requires a string on the right as well. `<` and the other ordering operators are not defined on strings, arrays, structs, or enums. `==` and `!=` are defined on strings (byte for byte) and on `i32`, `i64`, `f64`, and `bool`. They are not defined on arrays, structs, enums, or functions.

`!` is boolean only. `~` is `i32` or `i64`.

## Variables

```kite
let n = 1;
var count = 0;
count = count + n;
```

`let` is immutable. `var` is mutable. The initializer is required. The scope of a binding is the rest of its block, not the initializer itself, so a name cannot refer to itself in its own initializer. A `for` binding is immutable and is scoped to the loop body. `_` is an ordinary name that is useful when the binding is unused; it is not special.

## Control flow

```kite
while x > 0 {
  x = x - 1;
}

for i in 0..n {
  print_i32(i);
}

for x in xs {
  total = total + x;
}
```

`0..n` is the integers `0, 1, ..., n - 1`. If the start is greater than or equal to the end, the body does not run. There is no step. Both bounds are `i32`.

`for x in xs` reads the length once, before the first iteration. Elements appended during the loop are not visited. Elements already in range are read on each iteration, so a write to an earlier slot is visible. The loop variable is a fresh binding each iteration, holding that element. For an array of structs, the element is a copy of the pointer.

`break` leaves the innermost loop. `continue` starts the next iteration. Neither carries a value. `return` leaves the function. A bare `return` is only valid when the function returns nothing.

## Structs

```kite
struct Point {
  x: i32,
  y: i32,
}

fn origin() -> Point {
  Point { x: 0, y: 0 }
}
```

Fields are stored in source order. Every field is named in a literal; there are no defaults. Field types may mention the struct itself, or another struct, because a struct value is a pointer rather than an inline record:

```kite
struct Node {
  value: i32,
  next: Node,
}
```

That declares a pointer-sized `next`. It does not reserve space for an infinite chain. Reading a field of a value that was never constructed is not something the type system can express: you only get a `Node` by constructing one.

Field assignment writes through the pointer. After `var b = a; b.x = 1`, `a.x` is also `1` when `a` and `b` are structs.

## Enums and match

```kite
enum Shape {
  Circle(f64),
  Rect(f64, f64),
  Nothing,
}

fn area(s: Shape) -> f64 {
  match s {
    Circle(r) => 3.14159 * r * r,
    Rect(w, h) => w * h,
    Nothing => 0.0,
  }
}
```

A variant is constructed with `Enum.Variant` or `Enum.Variant(args)`. The name on the left of the dot is the enum. Variant names are not in scope by themselves, except as patterns.

`match` requires an enum. Arms are separated by commas. A trailing comma is allowed. An arm whose body is a block may omit the comma before the next arm. Patterns are `Variant`, `Variant(binding, ...)`, or `_`. The number of bindings equals the number of payload values. Bindings are immutable and exist only in that arm.

Arms are tested in order. A variant may appear once. `_` makes later arms an error. Without `_`, every variant has to appear, and the error names the ones that do not. All arms have the same type. `match` is an expression.

Each variant is its own heap object: a tag, then the payloads. Variants of one enum do not have to be the same size. Copying an enum value copies the pointer, so two variables can share one variant object. There is no mutation syntax for payloads; construct a new value instead.

## Arrays

```kite
let xs = [3, 1, 4];
xs[0] = 9;
push(xs, 5);
```

Indexing is `i32`. The index has to satisfy `0 <= index < len(xs)`. A negative index is out of bounds, because the check is unsigned. An empty array has length 0. `push` appends one element and returns nothing. Growing an array never moves the array value itself: variables that already hold it see the new length and the new elements. The buffer behind it may be reallocated. See [Memory](#memory).

Nested arrays are arrays of pointers: `i32[][]` is an array whose elements are arrays.

`for` over an array is described above. There is no slice syntax and no `pop`.

## Strings

A string is a sequence of UTF-8 bytes. It is immutable. `+` concatenates by allocating a new string. `==` and `!=` compare bytes. There is no ordering comparison and no Unicode normalization.

`len(s)` is the number of bytes, not the number of scalars. `len("é")` is 2, and `len("🙂")` is 4.

`char_at(s, i)` returns byte `i` as an `i32` in `0..256`, or traps if `i` is out of range. `substr(s, start, end)` returns bytes from `start` inclusive to `end` exclusive, and traps unless `0 <= start <= end <= len(s)`. `from_char(n)` encodes the Unicode scalar `n` as UTF-8, and traps if `n` is outside `0..0x10FFFF` or is a surrogate.

Indexing by byte is deliberate. A scalar-based index would disagree with `len` and with `substr` on any non-ASCII string. Programs that want scalars can still build them with `from_char`.

## Function values

```kite
fn apply(f: fn(i32) -> i32, x: i32) -> i32 {
  f(x)
}

fn double(x: i32) -> i32 {
  x * 2
}

fn main() {
  print_i32(apply(double, 21));
}
```

A function name used where a function value is expected becomes that value. Calling it is an indirect call. The value does not capture locals: there are no lambdas, and a nested `fn` is a syntax error. Two function values compare equal only in the sense that you cannot compare them with `==` at all.

## Casts

`expr as type` converts between `i32`, `i64`, and `f64`.

| From | To | Behavior |
|---|---|---|
| `i32` | `i64` | sign extend |
| `i64` | `i32` | keep the low 32 bits |
| `i32` | `f64` | exact |
| `i64` | `f64` | round to the nearest `f64`; not every `i64` is representable |
| `f64` | `i32` or `i64` | truncate toward zero, and trap if the value is NaN, infinite, or out of range for the destination |

No other casts are allowed. `bool` and `string` are not numeric. Use a comparison, or `to_string` from the prelude, instead.

## Built-in functions

These names are in scope in every program. They are not written in kite; the compiler emits them directly.

| Function | Behavior |
|---|---|
| `print(s: string)` | write the string to the output, with no newline |
| `print_i32(n: i32)` | write the integer in decimal |
| `print_i64(n: i64)` | write the integer in decimal |
| `print_f64(n: f64)` | write `nan`, `inf`, `-inf`, `-0`, or the decimal JavaScript uses for `String(n)` |
| `print_bool(b: bool)` | write `true` or `false` |
| `panic(message: string)` | trap with that message. The type of the call is `never`, so it may stand in for any value |
| `assert(cond: bool)` | trap with `assertion failed` when `cond` is false |
| `len(value)` | byte length of a string, or element count of an array. The argument is one of those two types |
| `push(xs, value)` | append `value` to the array `xs`. `value` has the element type |
| `from_char(n: i32) -> string` | UTF-8 encoding of one scalar |
| `char_at(s: string, i: i32) -> i32` | the byte at `i` |
| `substr(s: string, start: i32, end: i32) -> string` | the byte slice from `start` to `end` |

## Prelude

`std/prelude.kite` is ordinary kite, compiled into every program ahead of the user's items. A user item with the same name shadows the prelude function.

| Function | Behavior |
|---|---|
| `abs(x: i32) -> i32` | absolute value. `abs(-2147483648)` wraps, and the result is `-2147483648` |
| `min(a: i32, b: i32) -> i32` | the smaller argument |
| `max(a: i32, b: i32) -> i32` | the larger argument |
| `clamp(x: i32, lo: i32, hi: i32) -> i32` | `lo` when `x < lo`, `hi` when `x > hi`, otherwise `x` |
| `gcd(a: i32, b: i32) -> i32` | greatest common divisor of the absolute values. `gcd(0, 0)` is `0` |
| `pow(base: i32, exp: i32) -> i32` | `base` raised to `exp` by repeated squaring, for `exp > 0`. A non-positive `exp` returns `1`. Overflow wraps |
| `to_string(n: i32) -> string` | decimal, including the minimum `i32` |
| `repeat(s: string, count: i32) -> string` | `s` concatenated `count` times. A non-positive `count` returns `""` |
| `println(s: string)` | `print(s)` and then a newline |

## Numbers, overflow, and traps

`i32` and `i64` addition, subtraction, multiplication, and negation wrap. They do not trap. Bitwise operations are standard two's complement.

Division and remainder are the signed WebAssembly operations. Division truncates toward zero, so `-7 / 2` is `-3`. The sign of the remainder matches the dividend, so `-7 % 3` is `-1`. Both trap on a zero divisor. Division also traps when the dividend is the minimum value of the type and the divisor is `-1`, because the mathematical result is not representable. The remainder in that case is `0` and does not trap. The same rules apply to `i32` and `i64`.

Shifts use the WebAssembly shift instructions. The shift count is masked to 5 bits for `i32` and 6 bits for `i64`, so `1 << 33` is `1 << 1` on `i32`. `>>` sign-extends. `>>>` zero-fills.

`f64` arithmetic is IEEE-754. Division by zero yields `inf` or `-inf` and does not trap. `0.0 / 0.0` is `nan`. `nan == nan` is false, and `nan != nan` is true. `-0.0 == 0.0` is true. `print_f64` distinguishes `-0` from `0`.

A trap stops the program. The CLI prints `trap:` and the message, and exits with status 1. Output that was already printed is kept. The trap messages from the language are:

| Message | Cause |
|---|---|
| `index out of bounds` | array index, or `char_at` |
| `slice out of bounds` | `substr` |
| `invalid code point` | `from_char` |
| `assertion failed` | `assert` |
| `out of memory` | the allocator cannot grow linear memory |
| the text passed to `panic` | `panic` |
| `divide by zero` | integer division or remainder with a zero divisor |
| `divide result unrepresentable` | integer division of the type's minimum value by `-1` |
| `float unrepresentable in integer range` | an `f64` to `i32` or `i64` cast of a NaN, an infinity, or a value outside the destination |

The three messages above are the text Node's WebAssembly engine reports for those traps. The reference interpreter uses the same strings, so the two stay comparable. The other messages are kite strings, passed to the `panic` import.

## Memory

Linear memory holds, in order:

1. 16 zero bytes. Address 0 is never a valid allocation, so a null data pointer can mean "this array has no buffer yet".
2. String literals. Each is 4-byte aligned and stored as a little-endian byte length followed by the UTF-8 bytes. Equal literals are stored once.
3. The heap. A mutable global holds the next free byte. Allocation rounds the size up to a multiple of 8, with a minimum of 8, and bumps that global. If the new end crosses into an unmapped page, the runtime calls `memory.grow`. Failure traps with `out of memory`.

Nothing is freed, and nothing is reused. The heap only moves forward.

A string value is the address of a length-prefixed byte sequence, the same layout as a literal. Concatenation and `substr` allocate a new one.

An array value is the address of a 12-byte header, which the allocator rounds up to 16:

| Offset | Contents |
|---|---|
| 0 | address of the element buffer, or 0 when the length is 0 |
| 4 | length |
| 8 | capacity, in elements |

Elements are packed at 4 bytes (`i32`, `bool`, and every reference type) or 8 bytes (`i64`, `f64`). `bool` is stored as `0` or `1`. `push` on a full array allocates a buffer of capacity 4, or twice the old capacity, copies the old elements, and updates the header. The header address does not change.

A struct value is the address of its fields, in source order. A field is aligned to 4 bytes, or to 8 when its type is `i64` or `f64`. The allocation is at least 8 bytes and a multiple of 8.

An enum value is the address of one variant. Byte 0 holds the tag, starting at 0 for the first variant in source order. Payloads are laid out after that, with the same alignment rules, starting at offset 4. Each variant is allocated at its own size.

A function value is not an address in linear memory. It is an index into the module's function table.

`for` over an array loads the length from the header once. Later `push` calls update the header's length, which does not change the count the loop already read.

## Running a module

`kite build` writes a WebAssembly module with these imports. `print` and `panic` receive a string address. `print_bool` receives `0` or `1`.

```text
(import "kite" "print"      (func (param i32)))
(import "kite" "print_i32"  (func (param i32)))
(import "kite" "print_i64"  (func (param i64)))
(import "kite" "print_f64"  (func (param f64)))
(import "kite" "print_bool" (func (param i32)))
(import "kite" "panic"      (func (param i32)))
```

The module exports `memory` and `main`. `main` returns nothing or an `i32`, matching the source. The CLI, the playground, and `runModule` in `src/run.ts` supply the imports. A host that does not will fail at instantiation.

`panic` is expected to abort the call. The CLI's import throws, which the runner reports as a trap. A host that returns from `panic` instead will execute the `unreachable` instruction the compiler places after the call.
