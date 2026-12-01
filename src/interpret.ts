import type { Block, Expr, FnDecl, IfExpr, IfStmt, Stmt } from './ast.js';
import { analyze, type Analysis } from './compile.js';
import type { Symbol } from './resolve.js';
import { formatF64, type RunResult } from './run.js';
import type { Type } from './types.js';

// A tree-walking evaluator for typed kite programs. It exists as a test oracle: it shares the
// front end with the compiler but none of the backend, so a program that behaves differently
// here and in Wasm points at a codegen or runtime bug.

export interface InterpretOptions {
  maxSteps?: number;
  maxDepth?: number;
}

class KArray {
  constructor(readonly items: Value[]) {}
}

class KStruct {
  constructor(readonly fields: Map<string, Value>) {}
}

class KEnum {
  constructor(
    readonly variant: string,
    readonly values: Value[],
  ) {}
}

class KFn {
  constructor(readonly symbolId: number) {}
}

type Value = number | bigint | boolean | Uint8Array | KArray | KStruct | KEnum | KFn | undefined;

class Trap extends Error {}

class BreakSignal {}
class ContinueSignal {}
class ReturnSignal {
  constructor(readonly value: Value) {}
}

const BREAK = new BreakSignal();
const CONTINUE = new ContinueSignal();
const I64_MIN = -(1n << 63n);
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function interpret(source: string, filename = 'input.kite', options: InterpretOptions = {}): RunResult {
  const analysis = analyze(source, filename);
  if (!analysis.ok) throw new Error(analysis.diagnosticsText);
  return new Machine(analysis, options).run();
}

class Machine {
  private stdout = '';
  private steps = 0;
  private depth = 0;
  private readonly maxSteps: number;
  private readonly maxDepth: number;
  private readonly fns = new Map<number, FnDecl>();
  private frame = new Map<number, Value>();

  constructor(
    private readonly analysis: Analysis,
    options: InterpretOptions,
  ) {
    this.maxSteps = options.maxSteps ?? 50_000_000;
    this.maxDepth = options.maxDepth ?? 2_000;
    for (const fn of analysis.resolved.functions) this.fns.set(fn.symbol.id, fn.decl);
  }

  run(): RunResult {
    const main = this.analysis.resolved.functions.find((fn) => fn.origin === 'user' && fn.symbol.name === 'main');
    if (!main) return { stdout: '', trap: 'missing main export' };
    try {
      const value = this.call(main.symbol.id, []);
      const result: RunResult = { stdout: this.stdout };
      if (typeof value === 'number') result.value = value;
      return result;
    } catch (error) {
      if (error instanceof Trap) return { stdout: this.stdout, trap: error.message };
      if (error instanceof RangeError) return { stdout: this.stdout, trap: 'Maximum call stack size exceeded' };
      throw error;
    }
  }

  private call(symbolId: number, args: Value[]): Value {
    const decl = this.fns.get(symbolId);
    if (!decl) throw new Error(`internal: unknown function ${symbolId}`);
    if (this.depth >= this.maxDepth) throw new Trap('Maximum call stack size exceeded');
    const saved = this.frame;
    this.frame = new Map();
    this.depth += 1;
    try {
      decl.params.forEach((param, index) => this.frame.set(this.binding(param.name.id).id, args[index]));
      return this.block(decl.body);
    } catch (signal) {
      if (signal instanceof ReturnSignal) return signal.value;
      throw signal;
    } finally {
      this.depth -= 1;
      this.frame = saved;
    }
  }

  private tick(): void {
    this.steps += 1;
    if (this.steps > this.maxSteps) throw new Trap('step limit exceeded');
  }

  private binding(identId: number): Symbol {
    const symbol = this.analysis.resolved.bindings.get(identId);
    if (!symbol) throw new Error(`internal: unbound node ${identId}`);
    return symbol;
  }

  private typeOf(expr: Expr): Type {
    return this.analysis.typed.exprTypes.get(expr.id) ?? { kind: 'error' };
  }

  private block(block: Block): Value {
    for (const stmt of block.stmts) this.stmt(stmt);
    return block.tail ? this.expr(block.tail) : undefined;
  }

  private stmt(stmt: Stmt): void {
    switch (stmt.kind) {
      case 'let':
      case 'var':
        this.frame.set(this.binding(stmt.name.id).id, this.expr(stmt.init));
        return;
      case 'return':
        throw new ReturnSignal(stmt.value ? this.expr(stmt.value) : undefined);
      case 'break':
        throw BREAK;
      case 'continue':
        throw CONTINUE;
      case 'while':
        while (this.expr(stmt.cond) === true) {
          this.tick();
          if (this.loopBody(stmt.body)) break;
        }
        return;
      case 'for':
        this.forLoop(stmt);
        return;
      case 'ifStmt':
        this.ifStmt(stmt);
        return;
      case 'assign':
        this.assign(stmt.target, stmt.value);
        return;
      case 'exprStmt':
        this.expr(stmt.expr);
        return;
    }
  }

  private loopBody(body: Block): boolean {
    try {
      this.block(body);
    } catch (signal) {
      if (signal === BREAK) return true;
      if (signal === CONTINUE) return false;
      throw signal;
    }
    return false;
  }

  private forLoop(stmt: Extract<Stmt, { kind: 'for' }>): void {
    const slot = this.binding(stmt.name.id).id;
    if (stmt.rangeEnd) {
      const start = this.expr(stmt.iter) as number;
      const end = this.expr(stmt.rangeEnd) as number;
      for (let i = start; i < end; i += 1) {
        this.tick();
        this.frame.set(slot, i);
        if (this.loopBody(stmt.body)) break;
      }
      return;
    }
    const array = this.expr(stmt.iter) as KArray;
    const length = array.items.length;
    for (let i = 0; i < length; i += 1) {
      this.tick();
      this.frame.set(slot, this.element(array, i));
      if (this.loopBody(stmt.body)) break;
    }
  }

  private ifStmt(stmt: IfStmt): void {
    if (this.expr(stmt.cond) === true) this.block(stmt.then);
    else if (stmt.else?.kind === 'block') this.block(stmt.else);
    else if (stmt.else) this.ifStmt(stmt.else);
  }

  private assign(target: Expr, value: Expr): void {
    const place = unwrap(target);
    if (place.kind === 'ident') {
      const symbol = this.analysis.resolved.refs.get(place.id);
      if (!symbol) throw new Error('internal: unresolved assignment target');
      this.frame.set(symbol.id, this.expr(value));
      return;
    }
    if (place.kind === 'field') {
      const object = this.expr(place.object) as KStruct;
      object.fields.set(place.name, this.expr(value));
      return;
    }
    if (place.kind === 'index') {
      const array = this.expr(place.object) as KArray;
      const index = this.expr(place.index) as number;
      const stored = this.expr(value);
      this.checkIndex(array, index);
      array.items[index] = stored;
      return;
    }
    throw new Error('internal: invalid assignment target');
  }

  private expr(expr: Expr): Value {
    switch (expr.kind) {
      case 'int':
        return literal(this.typeOf(expr), expr.value);
      case 'float':
        return expr.value;
      case 'string':
        return encoder.encode(expr.value);
      case 'bool':
        return expr.value;
      case 'paren':
        return this.expr(expr.expr);
      case 'ident':
        return this.ident(expr);
      case 'unary':
        return this.unary(expr);
      case 'binary':
        return this.binary(expr);
      case 'call':
        return this.callExpr(expr);
      case 'index': {
        const array = this.expr(expr.object) as KArray;
        const index = this.expr(expr.index) as number;
        return this.element(array, index);
      }
      case 'field':
        return (this.expr(expr.object) as KStruct).fields.get(expr.name);
      case 'array':
        return new KArray(expr.elements.map((element) => this.expr(element)));
      case 'struct': {
        const fields = new Map<string, Value>();
        for (const field of expr.fields) fields.set(field.name, this.expr(field.value));
        return new KStruct(fields);
      }
      case 'variant':
        return new KEnum(expr.variant, expr.args.map((arg) => this.expr(arg)));
      case 'ifExpr':
        return this.ifExpr(expr);
      case 'match':
        return this.match(expr);
      case 'blockExpr':
        return this.block(expr.block);
      case 'cast':
        return cast(this.expr(expr.expr), this.typeOf(expr.expr), this.typeOf(expr));
      case 'error':
        throw new Error('internal: error node reached the interpreter');
    }
  }

  private ident(expr: Extract<Expr, { kind: 'ident' }>): Value {
    const symbol = this.analysis.resolved.refs.get(expr.id);
    if (!symbol) throw new Error(`internal: unresolved name ${expr.name}`);
    if (symbol.kind === 'fn') return new KFn(symbol.id);
    return this.frame.get(symbol.id);
  }

  private ifExpr(expr: IfExpr): Value {
    if (this.expr(expr.cond) === true) return this.block(expr.then);
    return expr.else.kind === 'block' ? this.block(expr.else) : this.ifExpr(expr.else);
  }

  private match(expr: Extract<Expr, { kind: 'match' }>): Value {
    const value = this.expr(expr.scrutinee) as KEnum;
    for (const arm of expr.arms) {
      const pattern = arm.pattern;
      if (pattern.kind === 'variant' && pattern.name !== value.variant) continue;
      if (pattern.kind === 'variant') {
        pattern.bindings.forEach((binding, index) => this.frame.set(this.binding(binding.id).id, value.values[index]));
      }
      return this.expr(arm.body);
    }
    throw new Trap('unreachable');
  }

  private element(array: KArray, index: number): Value {
    this.checkIndex(array, index);
    return array.items[index];
  }

  private checkIndex(array: KArray, index: number): void {
    if (index >>> 0 >= array.items.length) throw new Trap('index out of bounds');
  }

  private unary(expr: Extract<Expr, { kind: 'unary' }>): Value {
    const type = this.typeOf(expr);
    if (expr.op === '-') {
      const folded = foldedInt(expr);
      if (folded !== null) return literal(type, folded);
    }
    const value = this.expr(expr.expr);
    if (expr.op === '!') return !(value as boolean);
    if (expr.op === '~') return typeof value === 'bigint' ? BigInt.asIntN(64, ~value) : ~(value as number);
    if (type.kind === 'i64') return BigInt.asIntN(64, -(value as bigint));
    if (type.kind === 'f64') return -(value as number);
    return (0 - (value as number)) | 0;
  }

  private binary(expr: Extract<Expr, { kind: 'binary' }>): Value {
    if (expr.op === '&&') return this.expr(expr.left) === true ? this.expr(expr.right) : false;
    if (expr.op === '||') return this.expr(expr.left) === true ? true : this.expr(expr.right);
    const kind = this.typeOf(expr.left).kind;
    const left = this.expr(expr.left);
    const right = this.expr(expr.right);
    if (kind === 'string') {
      const a = left as Uint8Array;
      const b = right as Uint8Array;
      if (expr.op === '+') return concat(a, b);
      if (expr.op === '==') return bytesEqual(a, b);
      return !bytesEqual(a, b);
    }
    if (kind === 'bool') return expr.op === '==' ? left === right : left !== right;
    if (kind === 'i64') return i64Op(expr.op, left as bigint, right as bigint);
    if (kind === 'f64') return f64Op(expr.op, left as number, right as number);
    return i32Op(expr.op, left as number, right as number);
  }

  private callExpr(expr: Extract<Expr, { kind: 'call' }>): Value {
    const callee = unwrap(expr.callee);
    if (callee.kind === 'ident') {
      const symbol = this.analysis.resolved.refs.get(callee.id);
      if (symbol?.kind === 'builtin') return this.builtin(symbol, expr);
      if (symbol?.kind === 'fn') {
        const args = expr.args.map((arg) => this.expr(arg));
        return this.call(symbol.id, args);
      }
    }
    const target = this.expr(expr.callee) as KFn;
    const args = expr.args.map((arg) => this.expr(arg));
    return this.call(target.symbolId, args);
  }

  private builtin(symbol: Symbol, expr: Extract<Expr, { kind: 'call' }>): Value {
    const args = expr.args.map((arg) => this.expr(arg));
    switch (symbol.builtin) {
      case 'print':
        this.stdout += decoder.decode(args[0] as Uint8Array);
        return undefined;
      case 'print_i32':
        this.stdout += String(args[0]);
        return undefined;
      case 'print_i64':
        this.stdout += (args[0] as bigint).toString();
        return undefined;
      case 'print_f64':
        this.stdout += formatF64(args[0] as number);
        return undefined;
      case 'print_bool':
        this.stdout += args[0] ? 'true' : 'false';
        return undefined;
      case 'panic':
        throw new Trap(decoder.decode(args[0] as Uint8Array));
      case 'assert':
        if (args[0] !== true) throw new Trap('assertion failed');
        return undefined;
      case 'len': {
        const target = args[0];
        return target instanceof KArray ? target.items.length : (target as Uint8Array).length;
      }
      case 'push':
        (args[0] as KArray).items.push(args[1]);
        return undefined;
      case 'from_char':
        return fromChar(args[0] as number);
      case 'char_at': {
        const text = args[0] as Uint8Array;
        const index = args[1] as number;
        if (index >>> 0 >= text.length) throw new Trap('index out of bounds');
        return text[index]!;
      }
      case 'substr': {
        const text = args[0] as Uint8Array;
        const start = args[1] as number;
        const end = args[2] as number;
        if (start < 0 || end < start || end > text.length) throw new Trap('slice out of bounds');
        return text.slice(start, end);
      }
      default:
        throw new Error(`internal: unknown builtin ${symbol.name}`);
    }
  }
}

function literal(type: Type, value: bigint): Value {
  if (type.kind === 'i64') return BigInt.asIntN(64, value);
  if (type.kind === 'f64') return Number(value);
  return Number(BigInt.asIntN(32, value));
}

function foldedInt(expr: Expr): bigint | null {
  if (expr.kind === 'paren') return foldedInt(expr.expr);
  if (expr.kind === 'int') return expr.value;
  if (expr.kind === 'unary' && expr.op === '-') {
    const inner = foldedInt(expr.expr);
    return inner === null ? null : -inner;
  }
  return null;
}

function unwrap(expr: Expr): Expr {
  let current = expr;
  while (current.kind === 'paren') current = current.expr;
  return current;
}

function i32Op(op: string, a: number, b: number): Value {
  switch (op) {
    case '+':
      return (a + b) | 0;
    case '-':
      return (a - b) | 0;
    case '*':
      return Math.imul(a, b);
    case '/':
      if (b === 0) throw new Trap('divide by zero');
      if (a === -2147483648 && b === -1) throw new Trap('divide result unrepresentable');
      return (a / b) | 0;
    case '%':
      if (b === 0) throw new Trap('remainder by zero');
      return a % b | 0;
    case '&':
      return a & b;
    case '|':
      return a | b;
    case '^':
      return a ^ b;
    case '<<':
      return a << b;
    case '>>':
      return a >> b;
    case '>>>':
      return (a >>> b) | 0;
    default:
      return compare(op, a, b);
  }
}

function i64Op(op: string, a: bigint, b: bigint): Value {
  switch (op) {
    case '+':
      return BigInt.asIntN(64, a + b);
    case '-':
      return BigInt.asIntN(64, a - b);
    case '*':
      return BigInt.asIntN(64, a * b);
    case '/':
      if (b === 0n) throw new Trap('divide by zero');
      if (a === I64_MIN && b === -1n) throw new Trap('divide result unrepresentable');
      return a / b;
    case '%':
      if (b === 0n) throw new Trap('remainder by zero');
      return BigInt.asIntN(64, a % b);
    case '&':
      return a & b;
    case '|':
      return a | b;
    case '^':
      return a ^ b;
    case '<<':
      return BigInt.asIntN(64, a << (b & 63n));
    case '>>':
      return a >> (b & 63n);
    case '>>>':
      return BigInt.asIntN(64, BigInt.asUintN(64, a) >> (b & 63n));
    default:
      return compare(op, a, b);
  }
}

function f64Op(op: string, a: number, b: number): Value {
  switch (op) {
    case '+':
      return a + b;
    case '-':
      return a - b;
    case '*':
      return a * b;
    case '/':
      return a / b;
    default:
      return compare(op, a, b);
  }
}

function compare<T extends number | bigint>(op: string, a: T, b: T): boolean {
  switch (op) {
    case '==':
      return a === b;
    case '!=':
      return a !== b;
    case '<':
      return a < b;
    case '>':
      return a > b;
    case '<=':
      return a <= b;
    case '>=':
      return a >= b;
    default:
      throw new Error(`internal: unknown operator ${op}`);
  }
}

function cast(value: Value, from: Type, to: Type): Value {
  if (from.kind === to.kind) return value;
  if (from.kind === 'i32' && to.kind === 'i64') return BigInt(value as number);
  if (from.kind === 'i64' && to.kind === 'i32') return Number(BigInt.asIntN(32, value as bigint));
  if (from.kind === 'i32' && to.kind === 'f64') return value as number;
  if (from.kind === 'i64' && to.kind === 'f64') return Number(value as bigint);
  const x = value as number;
  if (from.kind === 'f64' && to.kind === 'i32') {
    if (!(x > -2147483649 && x < 2147483648)) throw new Trap('float unrepresentable in integer range');
    return Math.trunc(x) | 0;
  }
  if (!(x >= -9223372036854775808 && x < 9223372036854775808)) {
    throw new Trap('float unrepresentable in integer range');
  }
  return BigInt(Math.trunc(x));
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

function fromChar(code: number): Uint8Array {
  if (code < 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) throw new Trap('invalid code point');
  return encoder.encode(String.fromCodePoint(code));
}
