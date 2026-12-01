import type { Block, Expr, FnDecl, ForStmt, IfExpr, IfStmt, Stmt } from '../ast.js';
import type { ResolvedFunction, ResolveResult, Symbol } from '../resolve.js';
import type { TypecheckResult } from '../typecheck.js';
import { I32, storageSize, wasmValueType, type Type } from '../types.js';
import { unreachable } from '../util.js';
import { Code, WasmModule, type BlockType, type ValType, type WasmBytes } from './module.js';

const F = {
  print: 0,
  printI32: 1,
  printI64: 2,
  printF64: 3,
  printBool: 4,
  panic: 5,
  alloc: 6,
  memcopy: 7,
  concat: 8,
  strEq: 9,
  fromChar: 10,
  charAt: 11,
  substr: 12,
} as const;

const FIRST_USER = 13;
const MSG = {
  oob: 'index out of bounds',
  slice: 'slice out of bounds',
  code: 'invalid code point',
  assert: 'assertion failed',
  oom: 'out of memory',
};

export function emitWasm(resolved: ResolveResult, typed: TypecheckResult): WasmBytes {
  return new Emitter(resolved, typed).build();
}

class Pool {
  private readonly strings: string[] = [];
  private readonly ids = new Map<string, number>();

  intern(value: string): number {
    const existing = this.ids.get(value);
    if (existing !== undefined) return existing;
    const id = this.strings.length;
    this.strings.push(value);
    this.ids.set(value, id);
    return id;
  }

  layout(): { ptr: Map<string, number>; bytes: Uint8Array; heapStart: number } {
    const bytes: number[] = [];
    const ptr = new Map<string, number>();
    while (bytes.length < 16) bytes.push(0);
    for (const value of this.strings) {
      while (bytes.length % 4 !== 0) bytes.push(0);
      ptr.set(value, bytes.length);
      const encoded = new TextEncoder().encode(value);
      const len = encoded.length;
      bytes.push(len & 0xff, (len >> 8) & 0xff, (len >> 16) & 0xff, (len >> 24) & 0xff);
      for (const byte of encoded) bytes.push(byte);
    }
    while (bytes.length % 8 !== 0) bytes.push(0);
    return { ptr, bytes: Uint8Array.from(bytes), heapStart: bytes.length };
  }
}

class Emitter {
  private readonly mod = new WasmModule();
  private readonly wasmIndex = new Map<number, number>();
  private readonly tableIndex = new Map<number, number>();
  private msg = { oob: 0, slice: 0, code: 0, assert: 0, oom: 0 };
  private strings = new Map<string, number>();
  private code = new Code();
  private localOf = new Map<number, number>();
  private extra: ValType[] = [];
  private paramCount = 0;
  private controls: string[] = [];
  private loops: { breakAt: number; continueAt: number }[] = [];

  constructor(
    private readonly resolved: ResolveResult,
    private readonly typed: TypecheckResult,
  ) {}

  build(): WasmBytes {
    const pool = new Pool();
    for (const message of Object.values(MSG)) pool.intern(message);
    for (const fn of this.resolved.functions) collectStrings(fn.decl, pool);
    const layout = pool.layout();
    this.strings = layout.ptr;
    this.msg = {
      oob: this.ptr(MSG.oob),
      slice: this.ptr(MSG.slice),
      code: this.ptr(MSG.code),
      assert: this.ptr(MSG.assert),
      oom: this.ptr(MSG.oom),
    };
    this.mod.addImport('kite', 'print', ['i32'], []);
    this.mod.addImport('kite', 'print_i32', ['i32'], []);
    this.mod.addImport('kite', 'print_i64', ['i64'], []);
    this.mod.addImport('kite', 'print_f64', ['f64'], []);
    this.mod.addImport('kite', 'print_bool', ['i32'], []);
    this.mod.addImport('kite', 'panic', ['i32'], []);
    const runtime = buildRuntime(this.msg);
    for (const func of runtime) {
      this.mod.addFunction(func.name, func.params, func.results, func.locals, func.body);
    }
    this.resolved.functions.forEach((fn, index) => {
      this.wasmIndex.set(fn.symbol.id, FIRST_USER + index);
      this.tableIndex.set(fn.symbol.id, index);
    });
    const bodies = this.resolved.functions.map((fn) => this.emitFunction(fn));
    for (const fn of this.resolved.functions) {
      const body = bodies[this.tableIndex.get(fn.symbol.id) ?? 0]!;
      this.mod.addFunction(fn.symbol.name, body.params, body.results, body.locals, body.body);
    }
    const pages = Math.max(1, Math.ceil(layout.heapStart / 65536));
    this.mod.setMemory(pages);
    this.mod.addGlobal('i32', true, layout.heapStart);
    this.mod.addData(0, layout.bytes);
    this.mod.setFunctionTable(this.resolved.functions.map((fn) => this.wasmIndex.get(fn.symbol.id) ?? 0));
    this.mod.addExport('memory', 'memory', 0);
    const main = this.resolved.functions.find((fn) => fn.origin === 'user' && fn.symbol.name === 'main');
    if (main) this.mod.addExport('main', 'func', this.wasmIndex.get(main.symbol.id) ?? 0);
    return this.mod.toBytes();
  }

  private ptr(value: string): number {
    return this.strings.get(value) ?? 0;
  }

  private emitFunction(fn: ResolvedFunction): { params: ValType[]; results: ValType[]; locals: ValType[]; body: Uint8Array } {
    const prepared = this.prepare(fn.decl);
    this.localOf = prepared.localOf;
    this.extra = prepared.extra;
    this.paramCount = prepared.paramCount;
    this.controls = [];
    this.loops = [];
    this.code = new Code();
    const fnType = this.typed.symbolTypes.get(fn.symbol.id);
    const ret = fnType?.kind === 'fn' ? fnType.ret : { kind: 'void' as const };
    this.emitBlock(fn.decl.body, ret.kind !== 'void' && ret.kind !== 'never');
    this.code.end();
    const params = fnType?.kind === 'fn' ? fnType.params.map((type) => wasmValueType(type) ?? 'i32') : [];
    const result = fnType?.kind === 'fn' ? wasmValueType(fnType.ret) : null;
    return { params, results: result ? [result] : [], locals: this.extra, body: this.code.bytes() };
  }

  private prepare(decl: FnDecl): { localOf: Map<number, number>; extra: ValType[]; paramCount: number } {
    const localOf = new Map<number, number>();
    const extra: ValType[] = [];
    decl.params.forEach((param, index) => {
      const symbol = this.resolved.bindings.get(param.name.id);
      if (symbol) localOf.set(symbol.id, index);
    });
    const add = (identId: number): void => {
      const symbol = this.resolved.bindings.get(identId);
      if (!symbol || localOf.has(symbol.id)) return;
      localOf.set(symbol.id, decl.params.length + extra.length);
      extra.push(wasmValueType(this.typed.symbolTypes.get(symbol.id) ?? I32) ?? 'i32');
    };
    const walkExpr = (expr: Expr): void => {
      if (expr.kind === 'match') {
        walkExpr(expr.scrutinee);
        for (const arm of expr.arms) {
          if (arm.pattern.kind === 'variant') for (const binding of arm.pattern.bindings) add(binding.id);
          walkExpr(arm.body);
        }
        return;
      }
      if (expr.kind === 'ifExpr') {
        walkExpr(expr.cond);
        walkBlock(expr.then);
        if (expr.else.kind === 'block') walkBlock(expr.else);
        else walkExpr(expr.else);
        return;
      }
      if (expr.kind === 'blockExpr') {
        walkBlock(expr.block);
        return;
      }
      for (const child of children(expr)) walkExpr(child);
    };
    const walkStmt = (stmt: Stmt): void => {
      if (stmt.kind === 'let' || stmt.kind === 'var') {
        walkExpr(stmt.init);
        add(stmt.name.id);
        return;
      }
      if (stmt.kind === 'for') {
        walkExpr(stmt.iter);
        if (stmt.rangeEnd) walkExpr(stmt.rangeEnd);
        add(stmt.name.id);
        walkBlock(stmt.body);
        return;
      }
      if (stmt.kind === 'while') {
        walkExpr(stmt.cond);
        walkBlock(stmt.body);
        return;
      }
      if (stmt.kind === 'ifStmt') {
        walkExpr(stmt.cond);
        walkBlock(stmt.then);
        if (stmt.else?.kind === 'block') walkBlock(stmt.else);
        else if (stmt.else) walkStmt(stmt.else);
        return;
      }
      if (stmt.kind === 'return' && stmt.value) walkExpr(stmt.value);
      if (stmt.kind === 'assign') {
        walkExpr(stmt.target);
        walkExpr(stmt.value);
      }
      if (stmt.kind === 'exprStmt') walkExpr(stmt.expr);
    };
    const walkBlock = (block: Block): void => {
      for (const stmt of block.stmts) walkStmt(stmt);
      if (block.tail) walkExpr(block.tail);
    };
    walkBlock(decl.body);
    return { localOf, extra, paramCount: decl.params.length };
  }

  private fresh(type: ValType): number {
    const index = this.paramCount + this.extra.length;
    this.extra.push(type);
    return index;
  }

  private local(identId: number): number {
    const symbol = this.resolved.bindings.get(identId) ?? this.resolved.refs.get(identId);
    const index = symbol ? this.localOf.get(symbol.id) : undefined;
    if (index === undefined) return this.fresh('i32');
    return index;
  }

  private typeOf(expr: Expr): Type {
    return this.typed.exprTypes.get(expr.id) ?? { kind: 'error' };
  }

  private emitBlock(block: Block, asValue: boolean): void {
    for (const stmt of block.stmts) this.emitStmt(stmt);
    if (block.tail) {
      if (asValue) this.emitExpr(block.tail);
      else this.emitStmtExpr(block.tail);
      return;
    }
    if (asValue) this.code.unreachable();
  }

  private emitStmt(stmt: Stmt): void {
    switch (stmt.kind) {
      case 'let':
      case 'var':
        this.emitExpr(stmt.init);
        this.code.localSet(this.local(stmt.name.id));
        return;
      case 'return':
        if (stmt.value) this.emitExpr(stmt.value);
        this.code.ret();
        return;
      case 'break': {
        const loop = this.loops[this.loops.length - 1];
        if (loop) this.brTo(loop.breakAt);
        else this.code.unreachable();
        return;
      }
      case 'continue': {
        const loop = this.loops[this.loops.length - 1];
        if (loop) this.brTo(loop.continueAt);
        else this.code.unreachable();
        return;
      }
      case 'while':
        this.emitWhile(stmt);
        return;
      case 'for':
        this.emitFor(stmt);
        return;
      case 'ifStmt':
        this.emitIfStmt(stmt);
        return;
      case 'assign':
        this.emitAssign(stmt.target, stmt.value);
        return;
      case 'exprStmt':
        this.emitStmtExpr(stmt.expr);
        return;
      default:
        unreachable(stmt);
    }
  }

  private emitStmtExpr(expr: Expr): void {
    const type = this.typeOf(expr);
    this.emitExpr(expr);
    if (type.kind !== 'void' && type.kind !== 'never' && type.kind !== 'error') this.code.drop();
  }

  private emitWhile(stmt: Extract<Stmt, { kind: 'while' }>): void {
    const breakAt = this.beginBlock(null);
    const continueAt = this.beginLoop();
    this.loops.push({ breakAt, continueAt });
    this.emitExpr(stmt.cond);
    this.code.i32Eqz();
    this.brIfTo(breakAt);
    this.emitBlock(stmt.body, false);
    this.brTo(continueAt);
    this.loops.pop();
    this.endCtrl();
    this.endCtrl();
  }

  private emitFor(stmt: ForStmt): void {
    if (stmt.rangeEnd) this.emitForRange(stmt);
    else this.emitForArray(stmt);
  }

  private emitForRange(stmt: ForStmt): void {
    const counter = this.fresh('i32');
    const end = this.fresh('i32');
    this.emitExpr(stmt.iter);
    this.code.localSet(counter);
    this.emitExpr(stmt.rangeEnd!);
    this.code.localSet(end);
    const breakAt = this.beginBlock(null);
    const loopAt = this.beginLoop();
    this.code.localGet(counter).localGet(end).i32GeS();
    this.brIfTo(breakAt);
    this.code.localGet(counter).localSet(this.local(stmt.name.id));
    const continueAt = this.beginBlock(null);
    this.loops.push({ breakAt, continueAt });
    this.emitBlock(stmt.body, false);
    this.loops.pop();
    this.endCtrl();
    this.code.localGet(counter).i32Const(1).i32Add().localSet(counter);
    this.brTo(loopAt);
    this.endCtrl();
    this.endCtrl();
  }

  private emitForArray(stmt: ForStmt): void {
    const arr = this.fresh('i32');
    const index = this.fresh('i32');
    const len = this.fresh('i32');
    const iterType = this.typeOf(stmt.iter);
    const elem = iterType.kind === 'array' ? iterType.elem : I32;
    this.emitExpr(stmt.iter);
    this.code.localSet(arr);
    this.code.i32Const(0).localSet(index);
    this.code.localGet(arr).i32Load(4).localSet(len);
    const breakAt = this.beginBlock(null);
    const loopAt = this.beginLoop();
    this.code.localGet(index).localGet(len).i32GeS();
    this.brIfTo(breakAt);
    this.loadElement(arr, index, elem);
    this.code.localSet(this.local(stmt.name.id));
    const continueAt = this.beginBlock(null);
    this.loops.push({ breakAt, continueAt });
    this.emitBlock(stmt.body, false);
    this.loops.pop();
    this.endCtrl();
    this.code.localGet(index).i32Const(1).i32Add().localSet(index);
    this.brTo(loopAt);
    this.endCtrl();
    this.endCtrl();
  }

  private emitIfStmt(stmt: IfStmt): void {
    this.emitExpr(stmt.cond);
    this.beginIf(null);
    this.emitBlock(stmt.then, false);
    if (stmt.else) {
      this.code.else();
      if (stmt.else.kind === 'block') this.emitBlock(stmt.else, false);
      else this.emitIfStmt(stmt.else);
    }
    this.endCtrl();
  }

  private emitAssign(target: Expr, value: Expr): void {
    const place = unwrap(target);
    if (place.kind === 'ident') {
      this.emitExpr(value);
      this.code.localSet(this.local(place.id));
      return;
    }
    if (place.kind === 'field') {
      this.emitExpr(place.object);
      this.emitExpr(value);
      const object = this.typeOf(place.object);
      const field = object.kind === 'struct' ? object.info.fields.find((item) => item.name === place.name) : undefined;
      this.store(field?.type ?? I32, field?.offset ?? 0);
      return;
    }
    if (place.kind === 'index') {
      const arr = this.fresh('i32');
      const index = this.fresh('i32');
      const savedType = wasmValueType(this.typeOf(value)) ?? 'i32';
      const saved = this.fresh(savedType);
      this.emitExpr(place.object);
      this.code.localSet(arr);
      this.emitExpr(place.index);
      this.code.localSet(index);
      this.emitExpr(value);
      this.code.localSet(saved);
      const object = this.typeOf(place.object);
      const elem = object.kind === 'array' ? object.elem : I32;
      this.bounds(arr, index);
      this.code.localGet(arr).i32Load(0);
      this.code.localGet(index).i32Const(storageSize(elem)).i32Mul().i32Add();
      this.code.localGet(saved);
      this.store(elem, 0);
      return;
    }
    this.code.unreachable();
  }

  private emitExpr(expr: Expr): void {
    this.emitExprInner(expr);
    // A `never` expression may leave the validator's operand stack empty, for example an
    // `if` whose branches both return; `unreachable` makes the rest of the block polymorphic.
    if (this.typeOf(expr).kind === 'never') this.code.unreachable();
  }

  private emitExprInner(expr: Expr): void {
    switch (expr.kind) {
      case 'error':
        this.code.unreachable();
        return;
      case 'int':
        this.emitConst(this.typeOf(expr), expr.value);
        return;
      case 'float':
        this.code.f64Const(expr.value);
        return;
      case 'string':
        this.code.i32Const(this.ptr(expr.value));
        return;
      case 'bool':
        this.code.i32Const(expr.value ? 1 : 0);
        return;
      case 'paren':
        this.emitExpr(expr.expr);
        return;
      case 'unary':
        this.emitUnary(expr);
        return;
      case 'binary':
        this.emitBinary(expr);
        return;
      case 'ident':
        this.emitIdent(expr);
        return;
      case 'call':
        this.emitCall(expr);
        return;
      case 'index':
        this.emitIndex(expr);
        return;
      case 'field':
        this.emitField(expr);
        return;
      case 'array':
        this.emitArray(expr);
        return;
      case 'struct':
        this.emitStruct(expr);
        return;
      case 'variant':
        this.emitVariant(expr);
        return;
      case 'ifExpr':
        this.emitIfExpr(expr);
        return;
      case 'match':
        this.emitMatch(expr);
        return;
      case 'blockExpr': {
        const asValue = wasmValueType(this.typeOf(expr)) !== null;
        this.emitBlock(expr.block, asValue);
        return;
      }
      case 'cast':
        this.emitCast(expr);
        return;
      default:
        unreachable(expr);
    }
  }

  private emitConst(type: Type, value: bigint): void {
    if (type.kind === 'i64') this.code.i64Const(value);
    else if (type.kind === 'f64') this.code.f64Const(Number(value));
    else this.code.i32Const(Number(value));
  }

  private emitUnary(expr: Extract<Expr, { kind: 'unary' }>): void {
    if (expr.op === '-' && expr.expr.kind === 'int') {
      this.emitConst(this.typeOf(expr), -expr.expr.value);
      return;
    }
    if (expr.op === '-' && expr.expr.kind === 'paren') {
      const folded = foldedNegative(expr);
      if (folded !== null) {
        this.emitConst(this.typeOf(expr), folded);
        return;
      }
    }
    this.emitExpr(expr.expr);
    const inner = this.typeOf(expr.expr);
    if (expr.op === '!') {
      this.code.i32Eqz();
      return;
    }
    if (expr.op === '~') {
      if (inner.kind === 'i64') this.code.i64Const(-1n).i64Xor();
      else this.code.i32Const(-1).i32Xor();
      return;
    }
    if (inner.kind === 'f64') {
      this.code.f64Neg();
      return;
    }
    const temp = this.fresh(inner.kind === 'i64' ? 'i64' : 'i32');
    this.code.localSet(temp);
    if (inner.kind === 'i64') this.code.i64Const(0n).localGet(temp).i64Sub();
    else this.code.i32Const(0).localGet(temp).i32Sub();
  }

  private emitBinary(expr: Extract<Expr, { kind: 'binary' }>): void {
    if (expr.op === '&&') {
      this.emitExpr(expr.left);
      this.beginIf('i32');
      this.emitExpr(expr.right);
      this.code.else().i32Const(0);
      this.endCtrl();
      return;
    }
    if (expr.op === '||') {
      this.emitExpr(expr.left);
      this.beginIf('i32');
      this.code.i32Const(1);
      this.code.else();
      this.emitExpr(expr.right);
      this.endCtrl();
      return;
    }
    const left = this.typeOf(expr.left);
    if (expr.op === '+' && left.kind === 'string') {
      this.emitExpr(expr.left);
      this.emitExpr(expr.right);
      this.code.call(F.concat);
      return;
    }
    if ((expr.op === '==' || expr.op === '!=') && left.kind === 'string') {
      this.emitExpr(expr.left);
      this.emitExpr(expr.right);
      this.code.call(F.strEq);
      if (expr.op === '!=') this.code.i32Eqz();
      return;
    }
    this.emitExpr(expr.left);
    this.emitExpr(expr.right);
    this.emitNumeric(expr.op, left);
  }

  private emitNumeric(op: Extract<Expr, { kind: 'binary' }>['op'], type: Type): void {
    const kind = type.kind === 'i64' ? 'i64' : type.kind === 'f64' ? 'f64' : 'i32';
    if (kind === 'i32') {
      if (op === '+') this.code.i32Add();
      else if (op === '-') this.code.i32Sub();
      else if (op === '*') this.code.i32Mul();
      else if (op === '/') this.code.i32DivS();
      else if (op === '%') this.code.i32RemS();
      else if (op === '&') this.code.i32And();
      else if (op === '|') this.code.i32Or();
      else if (op === '^') this.code.i32Xor();
      else if (op === '<<') this.code.i32Shl();
      else if (op === '>>') this.code.i32ShrS();
      else if (op === '>>>') this.code.i32ShrU();
      else if (op === '==') this.code.i32Eq();
      else if (op === '!=') this.code.i32Ne();
      else if (op === '<') this.code.i32LtS();
      else if (op === '>') this.code.i32GtS();
      else if (op === '<=') this.code.i32LeS();
      else if (op === '>=') this.code.i32GeS();
      return;
    }
    if (kind === 'i64') {
      if (op === '+') this.code.i64Add();
      else if (op === '-') this.code.i64Sub();
      else if (op === '*') this.code.i64Mul();
      else if (op === '/') this.code.i64DivS();
      else if (op === '%') this.code.i64RemS();
      else if (op === '&') this.code.i64And();
      else if (op === '|') this.code.i64Or();
      else if (op === '^') this.code.i64Xor();
      else if (op === '<<') this.code.i64Shl();
      else if (op === '>>') this.code.i64ShrS();
      else if (op === '>>>') this.code.i64ShrU();
      else if (op === '==') this.code.i64Eq();
      else if (op === '!=') this.code.i64Ne();
      else if (op === '<') this.code.i64LtS();
      else if (op === '>') this.code.i64GtS();
      else if (op === '<=') this.code.i64LeS();
      else if (op === '>=') this.code.i64GeS();
      return;
    }
    if (op === '+') this.code.f64Add();
    else if (op === '-') this.code.f64Sub();
    else if (op === '*') this.code.f64Mul();
    else if (op === '/') this.code.f64Div();
    else if (op === '==') this.code.f64Eq();
    else if (op === '!=') this.code.f64Ne();
    else if (op === '<') this.code.f64Lt();
    else if (op === '>') this.code.f64Gt();
    else if (op === '<=') this.code.f64Le();
    else if (op === '>=') this.code.f64Ge();
    else this.code.unreachable();
  }

  private emitIdent(expr: Extract<Expr, { kind: 'ident' }>): void {
    const symbol = this.resolved.refs.get(expr.id);
    if (symbol?.kind === 'fn') {
      this.code.i32Const(this.tableIndex.get(symbol.id) ?? 0);
      return;
    }
    this.code.localGet(this.local(expr.id));
  }

  private emitCall(expr: Extract<Expr, { kind: 'call' }>): void {
    const callee = unwrap(expr.callee);
    if (callee.kind === 'ident') {
      const symbol = this.resolved.refs.get(callee.id);
      if (symbol?.kind === 'builtin') {
        this.emitBuiltin(symbol, expr);
        return;
      }
      if (symbol?.kind === 'fn') {
        for (const arg of expr.args) this.emitExpr(arg);
        this.code.call(this.wasmIndex.get(symbol.id) ?? 0);
        return;
      }
    }
    for (const arg of expr.args) this.emitExpr(arg);
    this.emitExpr(expr.callee);
    const type = this.typeOf(expr.callee);
    if (type.kind !== 'fn') {
      this.code.unreachable();
      return;
    }
    const params = type.params.map((param) => wasmValueType(param) ?? 'i32');
    const result = wasmValueType(type.ret);
    this.code.callIndirect(this.mod.internType(params, result ? [result] : []));
  }

  private emitBuiltin(symbol: Symbol, expr: Extract<Expr, { kind: 'call' }>): void {
    const arg = expr.args[0];
    switch (symbol.builtin) {
      case 'print':
        if (arg) this.emitExpr(arg);
        this.code.call(F.print);
        return;
      case 'print_i32':
        if (arg) this.emitExpr(arg);
        this.code.call(F.printI32);
        return;
      case 'print_i64':
        if (arg) this.emitExpr(arg);
        this.code.call(F.printI64);
        return;
      case 'print_f64':
        if (arg) this.emitExpr(arg);
        this.code.call(F.printF64);
        return;
      case 'print_bool':
        if (arg) this.emitExpr(arg);
        this.code.call(F.printBool);
        return;
      case 'panic':
        if (arg) this.emitExpr(arg);
        this.code.call(F.panic).unreachable();
        return;
      case 'assert':
        if (arg) this.emitExpr(arg);
        this.code.i32Eqz();
        this.beginIf(null);
        this.code.i32Const(this.msg.assert).call(F.panic).unreachable();
        this.endCtrl();
        return;
      case 'from_char':
        if (arg) this.emitExpr(arg);
        this.code.call(F.fromChar);
        return;
      case 'char_at':
        if (expr.args[0]) this.emitExpr(expr.args[0]);
        if (expr.args[1]) this.emitExpr(expr.args[1]);
        this.code.call(F.charAt);
        return;
      case 'substr':
        for (const item of expr.args) this.emitExpr(item);
        this.code.call(F.substr);
        return;
      case 'len':
        if (!arg) return;
        this.emitExpr(arg);
        if (this.typeOf(arg).kind === 'string') this.code.i32Load(0);
        else this.code.i32Load(4);
        return;
      case 'push': {
        const arr = expr.args[0];
        const value = expr.args[1];
        if (!arr || !value) return;
        const arrType = this.typeOf(arr);
        this.emitPush(arr, value, arrType.kind === 'array' ? arrType.elem : I32);
        return;
      }
      default:
        this.code.unreachable();
    }
  }

  private emitPush(arr: Expr, value: Expr, elem: Type): void {
    const arrL = this.fresh('i32');
    const valL = this.fresh(wasmValueType(elem) ?? 'i32');
    const lenL = this.fresh('i32');
    const capL = this.fresh('i32');
    const newCap = this.fresh('i32');
    const newData = this.fresh('i32');
    const oldData = this.fresh('i32');
    const elemSize = storageSize(elem);
    this.emitExpr(arr);
    this.code.localSet(arrL);
    this.emitExpr(value);
    this.code.localSet(valL);
    this.code.localGet(arrL).i32Load(4).localSet(lenL);
    this.code.localGet(arrL).i32Load(8).localSet(capL);
    this.code.localGet(lenL).localGet(capL).i32Eq();
    this.beginIf(null);
    this.code.localGet(capL).i32Eqz();
    this.beginIf('i32');
    this.code.i32Const(4);
    this.code.else();
    this.code.localGet(capL).i32Const(1).i32Shl();
    this.endCtrl();
    this.code.localSet(newCap);
    this.code.localGet(newCap).i32Const(elemSize).i32Mul().call(F.alloc).localSet(newData);
    this.code.localGet(arrL).i32Load(0).localSet(oldData);
    this.code.localGet(oldData);
    this.beginIf(null);
    this.code.localGet(newData).localGet(oldData).localGet(lenL).i32Const(elemSize).i32Mul().call(F.memcopy);
    this.endCtrl();
    this.code.localGet(arrL).localGet(newData).i32Store(0);
    this.code.localGet(arrL).localGet(newCap).i32Store(8);
    this.endCtrl();
    this.code.localGet(arrL).i32Load(0);
    this.code.localGet(lenL).i32Const(elemSize).i32Mul().i32Add();
    this.code.localGet(valL);
    this.store(elem, 0);
    this.code.localGet(arrL).localGet(lenL).i32Const(1).i32Add().i32Store(4);
  }

  private emitIndex(expr: Extract<Expr, { kind: 'index' }>): void {
    const arr = this.fresh('i32');
    const index = this.fresh('i32');
    this.emitExpr(expr.object);
    this.code.localSet(arr);
    this.emitExpr(expr.index);
    this.code.localSet(index);
    const object = this.typeOf(expr.object);
    this.loadElement(arr, index, object.kind === 'array' ? object.elem : I32);
  }

  private emitField(expr: Extract<Expr, { kind: 'field' }>): void {
    this.emitExpr(expr.object);
    const object = this.typeOf(expr.object);
    const field = object.kind === 'struct' ? object.info.fields.find((item) => item.name === expr.name) : undefined;
    this.load(field?.type ?? I32, field?.offset ?? 0);
  }

  private emitArray(expr: Extract<Expr, { kind: 'array' }>): void {
    const type = this.typeOf(expr);
    const elem = type.kind === 'array' ? type.elem : I32;
    const elemSize = storageSize(elem);
    const data = this.fresh('i32');
    if (expr.elements.length === 0) this.code.i32Const(0).localSet(data);
    else {
      this.code.i32Const(expr.elements.length * elemSize).call(F.alloc).localSet(data);
      expr.elements.forEach((element, index) => {
        this.code.localGet(data).i32Const(index * elemSize).i32Add();
        this.emitExpr(element);
        this.store(elem, 0);
      });
    }
    const obj = this.fresh('i32');
    this.code.i32Const(12).call(F.alloc).localSet(obj);
    this.code.localGet(obj).localGet(data).i32Store(0);
    this.code.localGet(obj).i32Const(expr.elements.length).i32Store(4);
    this.code.localGet(obj).i32Const(expr.elements.length).i32Store(8);
    this.code.localGet(obj);
  }

  private emitStruct(expr: Extract<Expr, { kind: 'struct' }>): void {
    const type = this.typeOf(expr);
    if (type.kind !== 'struct') {
      this.code.unreachable();
      return;
    }
    const ptr = this.fresh('i32');
    this.code.i32Const(type.info.size).call(F.alloc).localSet(ptr);
    for (const field of type.info.fields) {
      const init = expr.fields.find((item) => item.name === field.name);
      if (!init) continue;
      this.code.localGet(ptr);
      this.emitExpr(init.value);
      this.store(field.type, field.offset);
    }
    this.code.localGet(ptr);
  }

  private emitVariant(expr: Extract<Expr, { kind: 'variant' }>): void {
    const type = this.typeOf(expr);
    if (type.kind !== 'enum') {
      this.code.unreachable();
      return;
    }
    const variant = type.info.variants.find((item) => item.name === expr.variant);
    if (!variant) {
      this.code.unreachable();
      return;
    }
    const ptr = this.fresh('i32');
    this.code.i32Const(variant.size).call(F.alloc).localSet(ptr);
    this.code.localGet(ptr).i32Const(variant.tag).i32Store(0);
    variant.fields.forEach((field, index) => {
      const arg = expr.args[index];
      if (!arg) return;
      this.code.localGet(ptr);
      this.emitExpr(arg);
      this.store(field.type, field.offset);
    });
    this.code.localGet(ptr);
  }

  private emitIfExpr(expr: IfExpr): void {
    const result = wasmValueType(this.typeOf(expr));
    this.emitExpr(expr.cond);
    this.beginIf(result);
    this.emitBlock(expr.then, result !== null);
    this.code.else();
    if (expr.else.kind === 'block') this.emitBlock(expr.else, result !== null);
    else this.emitIfExpr(expr.else);
    this.endCtrl();
  }

  private emitMatch(expr: Extract<Expr, { kind: 'match' }>): void {
    const result = wasmValueType(this.typeOf(expr));
    const scrut = this.fresh('i32');
    const tag = this.fresh('i32');
    this.emitExpr(expr.scrutinee);
    this.code.localSet(scrut);
    this.code.localGet(scrut).i32Load(0).localSet(tag);
    const scrutType = this.typeOf(expr.scrutinee);
    this.emitArms(expr.arms, 0, result, scrut, tag, scrutType.kind === 'enum' ? scrutType.info : undefined);
  }

  private emitArms(
    arms: Extract<Expr, { kind: 'match' }>['arms'],
    index: number,
    result: ValType | null,
    scrut: number,
    tag: number,
    info: { variants: { name: string; tag: number; fields: { type: Type; offset: number }[] }[] } | undefined,
  ): void {
    const arm = arms[index];
    if (!arm) {
      this.code.unreachable();
      return;
    }
    const pattern = arm.pattern;
    const emitBody = (): void => {
      if (pattern.kind === 'variant' && info) {
        const found = info.variants.find((item) => item.name === pattern.name);
        found?.fields.forEach((field, fieldIndex) => {
          const binding = pattern.bindings[fieldIndex];
          if (!binding) return;
          this.code.localGet(scrut);
          this.load(field.type, field.offset);
          this.code.localSet(this.local(binding.id));
        });
      }
      this.emitExpr(arm.body);
    };
    if (pattern.kind === 'wildcard' || index === arms.length - 1) {
      emitBody();
      return;
    }
    const found = info?.variants.find((item) => item.name === pattern.name);
    this.code.localGet(tag).i32Const(found?.tag ?? 0).i32Eq();
    this.beginIf(result);
    emitBody();
    this.code.else();
    this.emitArms(arms, index + 1, result, scrut, tag, info);
    this.endCtrl();
  }

  private emitCast(expr: Extract<Expr, { kind: 'cast' }>): void {
    const from = this.typeOf(expr.expr);
    const to = this.typeOf(expr);
    this.emitExpr(expr.expr);
    if (from.kind === to.kind) return;
    if (from.kind === 'i32' && to.kind === 'i64') this.code.i64ExtendI32S();
    else if (from.kind === 'i64' && to.kind === 'i32') this.code.i32WrapI64();
    else if (from.kind === 'i32' && to.kind === 'f64') this.code.f64ConvertI32S();
    else if (from.kind === 'i64' && to.kind === 'f64') this.code.f64ConvertI64S();
    else if (from.kind === 'f64' && to.kind === 'i32') this.code.i32TruncF64S();
    else if (from.kind === 'f64' && to.kind === 'i64') this.code.i64TruncF64S();
  }

  private loadElement(arr: number, index: number, elem: Type): void {
    this.bounds(arr, index);
    this.code.localGet(arr).i32Load(0);
    this.code.localGet(index).i32Const(storageSize(elem)).i32Mul().i32Add();
    this.load(elem, 0);
  }

  private bounds(arr: number, index: number): void {
    this.code.localGet(index).localGet(arr).i32Load(4).i32GeU();
    this.beginIf(null);
    this.code.i32Const(this.msg.oob).call(F.panic).unreachable();
    this.endCtrl();
  }

  private load(type: Type, offset: number): void {
    if (type.kind === 'i64') this.code.i64Load(offset);
    else if (type.kind === 'f64') this.code.f64Load(offset);
    else this.code.i32Load(offset);
  }

  private store(type: Type, offset: number): void {
    if (type.kind === 'i64') this.code.i64Store(offset);
    else if (type.kind === 'f64') this.code.f64Store(offset);
    else this.code.i32Store(offset);
  }

  private beginBlock(type: BlockType): number {
    this.code.block(type);
    this.controls.push('block');
    return this.controls.length - 1;
  }

  private beginLoop(): number {
    this.code.loop(null);
    this.controls.push('loop');
    return this.controls.length - 1;
  }

  private beginIf(type: BlockType): void {
    this.code.if(type);
    this.controls.push('if');
  }

  private endCtrl(): void {
    this.code.end();
    this.controls.pop();
  }

  private brTo(index: number): void {
    this.code.br(this.controls.length - 1 - index);
  }

  private brIfTo(index: number): void {
    this.code.brIf(this.controls.length - 1 - index);
  }
}

function unwrap(expr: Expr): Expr {
  let current = expr;
  while (current.kind === 'paren') current = current.expr;
  return current;
}

function foldedNegative(expr: Extract<Expr, { kind: 'unary' }>): bigint | null {
  let inner: Expr = expr.expr;
  while (inner.kind === 'paren') inner = inner.expr;
  if (inner.kind === 'int') return -inner.value;
  return null;
}

function children(expr: Expr): Expr[] {
  switch (expr.kind) {
    case 'unary':
    case 'paren':
    case 'cast':
      return [expr.expr];
    case 'binary':
      return [expr.left, expr.right];
    case 'call':
      return [expr.callee, ...expr.args];
    case 'index':
      return [expr.object, expr.index];
    case 'field':
      return [expr.object];
    case 'array':
      return expr.elements;
    case 'struct':
      return expr.fields.map((field) => field.value);
    case 'variant':
      return expr.args;
    case 'ifExpr':
      return expr.else.kind === 'ifExpr' ? [expr.cond, expr.else] : [expr.cond];
    case 'blockExpr':
      return expr.block.tail ? [expr.block.tail] : [];
    default:
      return [];
  }
}

function collectStrings(decl: FnDecl, pool: Pool): void {
  const visitExpr = (expr: Expr): void => {
    if (expr.kind === 'string') pool.intern(expr.value);
    if (expr.kind === 'ifExpr') {
      visitBlock(expr.then);
      if (expr.else.kind === 'block') visitBlock(expr.else);
    }
    if (expr.kind === 'match') for (const arm of expr.arms) visitExpr(arm.body);
    if (expr.kind === 'blockExpr') visitBlock(expr.block);
    for (const child of children(expr)) visitExpr(child);
  };
  const visitStmt = (stmt: Stmt): void => {
    if (stmt.kind === 'let' || stmt.kind === 'var') visitExpr(stmt.init);
    if (stmt.kind === 'return' && stmt.value) visitExpr(stmt.value);
    if (stmt.kind === 'while') {
      visitExpr(stmt.cond);
      visitBlock(stmt.body);
    }
    if (stmt.kind === 'for') {
      visitExpr(stmt.iter);
      if (stmt.rangeEnd) visitExpr(stmt.rangeEnd);
      visitBlock(stmt.body);
    }
    if (stmt.kind === 'ifStmt') {
      visitExpr(stmt.cond);
      visitBlock(stmt.then);
      if (stmt.else?.kind === 'block') visitBlock(stmt.else);
      else if (stmt.else) visitStmt(stmt.else);
    }
    if (stmt.kind === 'assign') {
      visitExpr(stmt.target);
      visitExpr(stmt.value);
    }
    if (stmt.kind === 'exprStmt') visitExpr(stmt.expr);
  };
  const visitBlock = (block: Block): void => {
    for (const stmt of block.stmts) visitStmt(stmt);
    if (block.tail) visitExpr(block.tail);
  };
  visitBlock(decl.body);
}

interface Built {
  name: string;
  params: ValType[];
  results: ValType[];
  locals: ValType[];
  body: Uint8Array;
}

function buildRuntime(msg: { oob: number; slice: number; code: number; oom: number }): Built[] {
  return [alloc(msg.oom), memcopy(), concat(), strEq(), fromChar(msg.code), charAt(msg.oob), substr(msg.slice)];
}

function alloc(oom: number): Built {
  const c = new Code();
  c.localGet(0).i32Eqz();
  c.if(null);
  c.i32Const(8).localSet(0);
  c.end();
  c.localGet(0).i32Const(7).i32Add().i32Const(-8).i32And().localSet(0);
  c.globalGet(0).localSet(1);
  c.localGet(1).localGet(0).i32Add().localSet(2);
  c.localGet(2).localGet(1).op(0x49);
  c.if(null);
  c.i32Const(oom).call(F.panic).unreachable();
  c.end();
  c.localGet(2).i32Const(65535).i32Add().i32Const(16).i32ShrU().localSet(3);
  c.localGet(3).memorySize().i32GtS();
  c.if(null);
  c.localGet(3).memorySize().i32Sub().memoryGrow().i32Const(-1).i32Eq();
  c.if(null);
  c.i32Const(oom).call(F.panic).unreachable();
  c.end();
  c.end();
  c.localGet(2).globalSet(0);
  c.localGet(1);
  c.end();
  return { name: 'alloc', params: ['i32'], results: ['i32'], locals: ['i32', 'i32', 'i32'], body: c.bytes() };
}

function memcopy(): Built {
  const c = new Code();
  c.block(null).loop(null);
  c.localGet(3).localGet(2).i32GeU().brIf(1);
  c.localGet(0).localGet(3).i32Add();
  c.localGet(1).localGet(3).i32Add().i32Load8U();
  c.i32Store8();
  c.localGet(3).i32Const(1).i32Add().localSet(3);
  c.br(0).end().end().end();
  return { name: 'memcopy', params: ['i32', 'i32', 'i32'], results: [], locals: ['i32'], body: c.bytes() };
}

function concat(): Built {
  const c = new Code();
  c.localGet(0).i32Load(0).localSet(2);
  c.localGet(1).i32Load(0).localSet(3);
  c.localGet(2).localGet(3).i32Add().i32Const(4).i32Add().call(F.alloc).localSet(4);
  c.localGet(4).localGet(2).localGet(3).i32Add().i32Store(0);
  c.localGet(4).i32Const(4).i32Add();
  c.localGet(0).i32Const(4).i32Add();
  c.localGet(2).call(F.memcopy);
  c.localGet(4).i32Const(4).i32Add().localGet(2).i32Add();
  c.localGet(1).i32Const(4).i32Add();
  c.localGet(3).call(F.memcopy);
  c.localGet(4).end();
  return { name: 'concat', params: ['i32', 'i32'], results: ['i32'], locals: ['i32', 'i32', 'i32'], body: c.bytes() };
}

function strEq(): Built {
  const c = new Code();
  c.localGet(0).i32Load(0).localSet(2);
  c.localGet(2).localGet(1).i32Load(0).i32Ne();
  c.if(null);
  c.i32Const(0).ret();
  c.end();
  c.block(null).loop(null);
  c.localGet(3).localGet(2).i32GeU().brIf(1);
  c.localGet(0).i32Const(4).i32Add().localGet(3).i32Add().i32Load8U();
  c.localGet(1).i32Const(4).i32Add().localGet(3).i32Add().i32Load8U();
  c.i32Ne();
  c.if(null);
  c.i32Const(0).ret();
  c.end();
  c.localGet(3).i32Const(1).i32Add().localSet(3);
  c.br(0).end().end();
  c.i32Const(1).end();
  return { name: 'str_eq', params: ['i32', 'i32'], results: ['i32'], locals: ['i32', 'i32'], body: c.bytes() };
}

function charAt(oob: number): Built {
  const c = new Code();
  c.localGet(1).localGet(0).i32Load(0).i32GeU();
  c.if(null);
  c.i32Const(oob).call(F.panic).unreachable();
  c.end();
  c.localGet(0).i32Const(4).i32Add().localGet(1).i32Add().i32Load8U().end();
  return { name: 'char_at', params: ['i32', 'i32'], results: ['i32'], locals: [], body: c.bytes() };
}

function substr(slice: number): Built {
  const c = new Code();
  c.localGet(0).i32Load(0).localSet(3);
  c.localGet(1).i32Const(0).i32LtS();
  c.localGet(2).localGet(1).i32LtS().i32Or();
  c.localGet(2).localGet(3).i32GtS().i32Or();
  c.if(null);
  c.i32Const(slice).call(F.panic).unreachable();
  c.end();
  c.localGet(2).localGet(1).i32Sub().localSet(4);
  c.localGet(4).i32Const(4).i32Add().call(F.alloc).localSet(5);
  c.localGet(5).localGet(4).i32Store(0);
  c.localGet(5).i32Const(4).i32Add();
  c.localGet(0).i32Const(4).i32Add().localGet(1).i32Add();
  c.localGet(4).call(F.memcopy);
  c.localGet(5).end();
  return { name: 'substr', params: ['i32', 'i32', 'i32'], results: ['i32'], locals: ['i32', 'i32', 'i32'], body: c.bytes() };
}

function fromChar(code: number): Built {
  const c = new Code();
  c.localGet(0).i32Const(0).i32LtS();
  c.localGet(0).i32Const(0x10ffff).i32GtS().i32Or();
  c.localGet(0).i32Const(0xd800).i32GeU();
  c.i32Const(0xdfff).localGet(0).i32GeU().i32And().i32Or();
  c.if(null);
  c.i32Const(code).call(F.panic).unreachable();
  c.end();
  c.localGet(0).i32Const(0x80).op(0x49);
  c.if('i32');
  c.i32Const(1);
  c.else();
  c.localGet(0).i32Const(0x800).op(0x49);
  c.if('i32');
  c.i32Const(2);
  c.else();
  c.localGet(0).i32Const(0x10000).op(0x49);
  c.if('i32');
  c.i32Const(3);
  c.else();
  c.i32Const(4);
  c.end().end().end();
  c.localSet(1);
  c.localGet(1).i32Const(4).i32Add().call(F.alloc).localSet(2);
  c.localGet(2).localGet(1).i32Store(0);
  const byte = (offset: number, value: () => void): void => {
    c.localGet(2).i32Const(4 + offset).i32Add();
    value();
    c.i32Store8();
  };
  c.localGet(1).i32Const(1).i32Eq();
  c.if(null);
  byte(0, () => c.localGet(0));
  c.else();
  c.localGet(1).i32Const(2).i32Eq();
  c.if(null);
  byte(0, () => c.i32Const(0xc0).localGet(0).i32Const(6).i32ShrU().i32Or());
  byte(1, () => c.i32Const(0x80).localGet(0).i32Const(0x3f).i32And().i32Or());
  c.else();
  c.localGet(1).i32Const(3).i32Eq();
  c.if(null);
  byte(0, () => c.i32Const(0xe0).localGet(0).i32Const(12).i32ShrU().i32Or());
  byte(1, () => c.i32Const(0x80).localGet(0).i32Const(6).i32ShrU().i32Const(0x3f).i32And().i32Or());
  byte(2, () => c.i32Const(0x80).localGet(0).i32Const(0x3f).i32And().i32Or());
  c.else();
  byte(0, () => c.i32Const(0xf0).localGet(0).i32Const(18).i32ShrU().i32Or());
  byte(1, () => c.i32Const(0x80).localGet(0).i32Const(12).i32ShrU().i32Const(0x3f).i32And().i32Or());
  byte(2, () => c.i32Const(0x80).localGet(0).i32Const(6).i32ShrU().i32Const(0x3f).i32And().i32Or());
  byte(3, () => c.i32Const(0x80).localGet(0).i32Const(0x3f).i32And().i32Or());
  c.end();
  c.end();
  c.end();
  c.localGet(2).end();
  return { name: 'from_char', params: ['i32'], results: ['i32'], locals: ['i32', 'i32'], body: c.bytes() };
}
