import {
  walkBlock,
  type Block,
  type EnumDecl,
  type Expr,
  type FnDecl,
  type IfExpr,
  type IfStmt,
  type MatchArm,
  type Program,
  type Stmt,
  type StructDecl,
  type TypeNode,
} from './ast.js';
import type { Diagnostics } from './diagnostic.js';
import type { ResolveResult, Symbol } from './resolve.js';
import {
  BOOL,
  ERROR,
  F64,
  I32,
  I64,
  NEVER,
  STRING,
  VOID,
  assignable,
  fitsI32,
  fitsI64,
  isNumeric,
  layoutFields,
  objectSize,
  sameType,
  typeName,
  type EnumInfo,
  type StructInfo,
  type Type,
} from './types.js';
import type { IntSuffix } from './token.js';
import { alignTo, closestName } from './util.js';

export interface TypecheckResult {
  exprTypes: Map<number, Type>;
  symbolTypes: Map<number, Type>;
  structs: Map<string, StructInfo>;
  enums: Map<string, EnumInfo>;
}

export function typecheck(program: Program, resolved: ResolveResult, diagnostics: Diagnostics): TypecheckResult {
  return new Checker(program, resolved, diagnostics).check();
}

class Checker {
  private readonly exprTypes = new Map<number, Type>();
  private readonly symbolTypes = new Map<number, Type>();
  private readonly structs = new Map<string, StructInfo>();
  private readonly enums = new Map<string, EnumInfo>();
  private returnType: Type = VOID;
  private loopDepth = 0;

  constructor(
    private readonly program: Program,
    private readonly resolved: ResolveResult,
    private readonly diagnostics: Diagnostics,
  ) {}

  check(): TypecheckResult {
    for (const item of this.resolved.structs) {
      this.structs.set(item.decl.name.name, { name: item.decl.name.name, fields: [], size: 8 });
    }
    for (const item of this.resolved.enums) {
      this.enums.set(item.decl.name.name, { name: item.decl.name.name, variants: [] });
    }
    for (const item of this.resolved.structs) this.fillStruct(item.decl);
    for (const item of this.resolved.enums) this.fillEnum(item.decl);
    for (const fn of this.resolved.functions) this.declareFn(fn.symbol, fn.decl);
    for (const fn of this.resolved.functions) this.checkFn(fn.symbol, fn.decl);
    this.checkMain();
    return {
      exprTypes: this.exprTypes,
      symbolTypes: this.symbolTypes,
      structs: this.structs,
      enums: this.enums,
    };
  }

  private fillStruct(decl: StructDecl): void {
    const info = this.structs.get(decl.name.name);
    if (!info) return;
    const seen = new Set<string>();
    const pending: { name: string; type: Type }[] = [];
    for (const field of decl.fields) {
      if (seen.has(field.name.name)) {
        this.diagnostics.error(field.name.span, 'duplicate-field', `field \`${field.name.name}\` is already declared`);
        continue;
      }
      seen.add(field.name.name);
      pending.push({ name: field.name.name, type: this.resolveType(field.type) });
    }
    const laid = layoutFields(pending, 0);
    info.fields = laid.fields;
    info.size = objectSize(laid.end);
  }

  private fillEnum(decl: EnumDecl): void {
    const info = this.enums.get(decl.name.name);
    if (!info) return;
    const seen = new Set<string>();
    for (const variant of decl.variants) {
      if (seen.has(variant.name.name)) {
        this.diagnostics.error(variant.name.span, 'duplicate-variant', `variant \`${variant.name.name}\` is already declared`);
        continue;
      }
      seen.add(variant.name.name);
      const payloads = variant.payloads.map((payload) => this.resolveType(payload));
      const laid = layoutFields(
        payloads.map((type, index) => ({ name: `_${index}`, type })),
        4,
      );
      info.variants.push({
        name: variant.name.name,
        tag: info.variants.length,
        fields: laid.fields.map((field) => ({ type: field.type, offset: field.offset })),
        size: Math.max(8, alignTo(Math.max(laid.end, 4), 8)),
      });
    }
  }

  private declareFn(symbol: Symbol, decl: FnDecl): void {
    const params = decl.params.map((param) => this.resolveType(param.type));
    const ret = decl.ret ? this.resolveType(decl.ret) : VOID;
    this.symbolTypes.set(symbol.id, { kind: 'fn', params, ret });
    decl.params.forEach((param, index) => {
      const binding = this.resolved.bindings.get(param.name.id);
      if (binding) this.symbolTypes.set(binding.id, params[index] ?? ERROR);
    });
  }

  private checkFn(symbol: Symbol, decl: FnDecl): void {
    const type = this.symbolTypes.get(symbol.id);
    this.returnType = type?.kind === 'fn' ? type.ret : ERROR;
    const expected = this.returnType.kind === 'void' ? undefined : this.returnType;
    const bodyType = this.checkBlock(decl.body, expected);
    if (this.returnType.kind === 'void') {
      if (bodyType.kind !== 'void' && bodyType.kind !== 'never' && bodyType.kind !== 'error') {
        const span = decl.body.tail?.span ?? decl.body.span;
        this.diagnostics.error(
          span,
          'type-mismatch',
          `this function returns nothing, but the body produces ${typeName(bodyType)}`,
          'add a semicolon so the last expression is discarded, or add a return type',
        );
      }
      return;
    }
    if (!assignable(bodyType, this.returnType)) {
      this.diagnostics.error(
        decl.name.span,
        'missing-return',
        `function \`${decl.name.name}\` must return ${typeName(this.returnType)}`,
        'add a final expression or a return on every path',
      );
    }
  }

  private checkMain(): void {
    const mains = this.resolved.functions.filter((fn) => fn.origin === 'user' && fn.symbol.name === 'main');
    if (mains.length === 0) {
      const anchor = this.program.items[0]?.span ?? this.program.span;
      this.diagnostics.error(
        anchor,
        'missing-main',
        'this program has no `main` function',
        'add `fn main() { ... }` as the entry point',
      );
      return;
    }
    const type = this.symbolTypes.get(mains[0]!.symbol.id);
    if (type?.kind !== 'fn' || type.params.length !== 0 || (type.ret.kind !== 'void' && type.ret.kind !== 'i32')) {
      this.diagnostics.error(
        mains[0]!.decl.name.span,
        'bad-main',
        '`main` must be `fn main()` or `fn main() -> i32`',
      );
    }
  }

  private checkBlock(block: Block, expected?: Type): Type {
    for (const stmt of block.stmts) this.checkStmt(stmt);
    if (block.tail) return this.checkExpr(block.tail, expected);
    if (this.blockReturns(block)) return NEVER;
    return VOID;
  }

  private blockReturns(block: Block): boolean {
    return block.stmts.some((stmt) => this.stmtReturns(stmt));
  }

  private stmtReturns(stmt: Stmt): boolean {
    switch (stmt.kind) {
      case 'return':
      case 'break':
      case 'continue':
        return true;
      case 'while':
        return isTrueLiteral(stmt.cond) && !containsBreak(stmt.body);
      case 'exprStmt':
        return this.exprTypes.get(stmt.expr.id)?.kind === 'never';
      case 'ifStmt':
        if (!stmt.else) return false;
        return this.branchReturns(stmt.then) && this.branchReturns(stmt.else);
      default:
        return false;
    }
  }

  private branchReturns(node: Block | IfStmt): boolean {
    if (node.kind === 'ifStmt') {
      if (!node.else) return false;
      return this.branchReturns(node.then) && this.branchReturns(node.else);
    }
    if (this.blockReturns(node)) return true;
    return node.tail !== null && this.exprTypes.get(node.tail.id)?.kind === 'never';
  }

  private checkStmt(stmt: Stmt): void {
    switch (stmt.kind) {
      case 'let':
      case 'var': {
        const annotated = stmt.type ? this.resolveType(stmt.type) : undefined;
        const initType = this.checkExpr(stmt.init, annotated);
        let finalType = annotated ?? initType;
        if (!annotated && (initType.kind === 'void' || initType.kind === 'never')) {
          this.diagnostics.error(stmt.name.span, 'type-mismatch', `cannot bind a value of type ${typeName(initType)}`);
          finalType = ERROR;
        }
        const binding = this.resolved.bindings.get(stmt.name.id);
        if (binding) this.symbolTypes.set(binding.id, finalType);
        return;
      }
      case 'return': {
        if (stmt.value) {
          if (this.returnType.kind === 'void') {
            this.diagnostics.error(stmt.span, 'type-mismatch', 'this function does not return a value');
            this.checkExpr(stmt.value);
          } else {
            this.checkExpr(stmt.value, this.returnType);
          }
        } else if (this.returnType.kind !== 'void' && this.returnType.kind !== 'error') {
          this.diagnostics.error(
            stmt.span,
            'type-mismatch',
            `expected a ${typeName(this.returnType)} to return`,
          );
        }
        return;
      }
      case 'break':
        if (this.loopDepth === 0) {
          this.diagnostics.error(stmt.span, 'break-outside-loop', '`break` is only allowed inside a loop');
        }
        return;
      case 'continue':
        if (this.loopDepth === 0) {
          this.diagnostics.error(stmt.span, 'continue-outside-loop', '`continue` is only allowed inside a loop');
        }
        return;
      case 'while':
        this.checkExpr(stmt.cond, BOOL);
        this.loopDepth += 1;
        this.checkBlock(stmt.body);
        this.loopDepth -= 1;
        return;
      case 'for': {
        const binding = this.resolved.bindings.get(stmt.name.id);
        if (stmt.rangeEnd) {
          this.checkExpr(stmt.iter, I32);
          this.checkExpr(stmt.rangeEnd, I32);
          if (binding) this.symbolTypes.set(binding.id, I32);
        } else {
          const iterType = this.checkExpr(stmt.iter);
          if (iterType.kind === 'array') {
            if (binding) this.symbolTypes.set(binding.id, iterType.elem);
          } else if (iterType.kind !== 'error') {
            this.diagnostics.error(
              stmt.iter.span,
              'type-mismatch',
              `for expects an array or a range, found ${typeName(iterType)}`,
              'write `for i in start..end` to iterate over integers',
            );
            if (binding) this.symbolTypes.set(binding.id, ERROR);
          }
        }
        this.loopDepth += 1;
        this.checkBlock(stmt.body);
        this.loopDepth -= 1;
        return;
      }
      case 'ifStmt':
        this.checkIfStmt(stmt);
        return;
      case 'assign':
        this.checkAssign(stmt.target, stmt.value);
        return;
      case 'exprStmt':
        this.checkExpr(stmt.expr);
        return;
    }
  }

  private checkIfStmt(stmt: IfStmt): void {
    this.checkExpr(stmt.cond, BOOL);
    this.checkBlock(stmt.then);
    if (!stmt.else) return;
    if (stmt.else.kind === 'block') this.checkBlock(stmt.else);
    else this.checkIfStmt(stmt.else);
  }

  private checkAssign(target: Expr, value: Expr): void {
    const place = unwrap(target);
    if (place.kind === 'ident') {
      const symbol = this.resolved.refs.get(place.id);
      const current = symbol ? this.symbolTypes.get(symbol.id) ?? ERROR : ERROR;
      this.exprTypes.set(place.id, current);
      if (place !== target) this.exprTypes.set(target.id, current);
      if (!symbol || (symbol.kind !== 'local' && symbol.kind !== 'param')) {
        this.diagnostics.error(target.span, 'invalid-assign', 'cannot assign to this expression');
        this.checkExpr(value);
        return;
      }
      if (!symbol.mutable) {
        this.diagnostics.error(
          target.span,
          'immutable-assign',
          `cannot assign to \`${symbol.name}\`, it was declared with \`let\``,
          'use `var` when the binding needs to change',
        );
      }
      this.checkExpr(value, current);
      return;
    }
    if (place.kind === 'field') {
      const fieldType = this.inferField(place);
      this.checkExpr(value, fieldType);
      return;
    }
    if (place.kind === 'index') {
      const elem = this.inferIndex(place);
      this.checkExpr(value, elem);
      return;
    }
    this.diagnostics.error(target.span, 'invalid-assign', 'the left side of an assignment must be a variable, field, or index');
    this.checkExpr(value);
  }

  private checkExpr(expr: Expr, expected?: Type): Type {
    const actual = this.infer(expr, expected);
    if (expected && !assignable(actual, expected)) {
      this.diagnostics.error(
        expr.span,
        'type-mismatch',
        `expected ${typeName(expected)}, found ${typeName(actual)}`,
      );
      this.exprTypes.set(expr.id, ERROR);
      return ERROR;
    }
    this.exprTypes.set(expr.id, actual);
    return actual;
  }

  private infer(expr: Expr, expected?: Type): Type {
    switch (expr.kind) {
      case 'error':
        return ERROR;
      case 'bool':
        return BOOL;
      case 'string':
        return STRING;
      case 'float':
        return F64;
      case 'int':
        return this.typeInt(expr.value, expr.suffix, expected, expr.span);
      case 'paren':
        return this.checkExpr(expr.expr, expected);
      case 'unary':
        return this.inferUnary(expr, expected);
      case 'binary':
        return this.inferBinary(expr, expected);
      case 'ident':
        return this.inferIdent(expr);
      case 'call':
        return this.inferCall(expr);
      case 'index':
        return this.inferIndex(expr);
      case 'field':
        return this.inferField(expr);
      case 'array':
        return this.inferArray(expr, expected);
      case 'struct':
        return this.inferStruct(expr);
      case 'variant':
        return this.inferVariant(expr);
      case 'ifExpr':
        return this.inferIf(expr, expected);
      case 'match':
        return this.inferMatch(expr, expected);
      case 'blockExpr':
        return this.checkBlock(expr.block, expected);
      case 'cast':
        return this.inferCast(expr);
    }
  }

  private inferUnary(expr: Extract<Expr, { kind: 'unary' }>, expected?: Type): Type {
    if (expr.op === '-' ) {
      const folded = foldedInt(expr);
      if (folded) return this.typeInt(folded.value, folded.suffix, expected, expr.span);
    }
    if (expr.op === '!') {
      this.checkExpr(expr.expr, BOOL);
      return BOOL;
    }
    const inner = this.checkExpr(expr.expr);
    if (inner.kind === 'error') return ERROR;
    if (expr.op === '-' && isNumeric(inner)) return inner;
    if (expr.op === '~' && (inner.kind === 'i32' || inner.kind === 'i64')) return inner;
    this.diagnostics.error(
      expr.span,
      'type-mismatch',
      `cannot apply \`${expr.op}\` to ${typeName(inner)}`,
    );
    return ERROR;
  }

  private inferBinary(expr: Extract<Expr, { kind: 'binary' }>, expected?: Type): Type {
    if (expr.op === '&&' || expr.op === '||') {
      this.checkExpr(expr.left, BOOL);
      this.checkExpr(expr.right, BOOL);
      return BOOL;
    }
    if (expr.op === '+' && expected?.kind === 'string') {
      this.checkExpr(expr.left, STRING);
      this.checkExpr(expr.right, STRING);
      return STRING;
    }
    const flow = expected && isNumeric(expected) && expr.op !== '==' && expr.op !== '!=' && !isCmp(expr.op) ? expected : undefined;
    const leftLiteral = foldedInt(expr.left);
    let left: Type;
    let right: Type;
    if (leftLiteral && !leftLiteral.suffix && !foldedInt(expr.right)) {
      // An unsuffixed literal on the left takes its type from the right operand, so `2 * x` works for any numeric x.
      right = this.checkExpr(expr.right, flow);
      left = this.checkExpr(expr.left, isNumeric(right) ? right : flow);
    } else {
      left = this.checkExpr(expr.left, flow);
      if (expr.op === '+' && left.kind === 'string') {
        const rest = this.checkExpr(expr.right, STRING);
        return rest.kind === 'error' ? ERROR : STRING;
      }
      const rightExpect = isNumeric(left) || left.kind === 'bool' || left.kind === 'string' ? left : flow;
      right = this.checkExpr(expr.right, rightExpect);
    }
    left = this.retargetLiteral(expr.left, left, right);
    right = this.retargetLiteral(expr.right, right, left);
    if (left.kind === 'error' || right.kind === 'error') return ERROR;
    if (!sameType(left, right)) {
      this.diagnostics.error(
        expr.span,
        'type-mismatch',
        `cannot apply \`${expr.op}\` to ${typeName(left)} and ${typeName(right)}`,
      );
      return ERROR;
    }
    if (expr.op === '==' || expr.op === '!=') {
      if (isNumeric(left) || left.kind === 'bool' || left.kind === 'string') return BOOL;
    } else if (isCmp(expr.op)) {
      if (isNumeric(left)) return BOOL;
    } else if (expr.op === '+' || expr.op === '-' || expr.op === '*' || expr.op === '/') {
      if (isNumeric(left)) return left;
    } else if (expr.op === '%') {
      if (left.kind === 'i32' || left.kind === 'i64') return left;
    } else if (expr.op === '&' || expr.op === '|' || expr.op === '^' || expr.op === '<<' || expr.op === '>>' || expr.op === '>>>') {
      if (left.kind === 'i32' || left.kind === 'i64') return left;
    }
    this.diagnostics.error(
      expr.span,
      'type-mismatch',
      `cannot apply \`${expr.op}\` to ${typeName(left)}`,
    );
    return ERROR;
  }

  private inferIdent(expr: Extract<Expr, { kind: 'ident' }>): Type {
    const symbol = this.resolved.refs.get(expr.id);
    if (!symbol) return ERROR;
    if (symbol.kind === 'builtin') {
      this.diagnostics.error(
        expr.span,
        'builtin-value',
        `\`${symbol.name}\` is a built-in function and cannot be used as a value`,
        'call it directly',
      );
      return ERROR;
    }
    if (symbol.kind === 'struct' || symbol.kind === 'enum') {
      this.diagnostics.error(expr.span, 'type-as-value', `\`${symbol.name}\` is a type, not a value`);
      return ERROR;
    }
    return this.symbolTypes.get(symbol.id) ?? ERROR;
  }

  private inferCall(expr: Extract<Expr, { kind: 'call' }>): Type {
    const callee = unwrap(expr.callee);
    if (callee.kind === 'ident') {
      const symbol = this.resolved.refs.get(callee.id);
      if (symbol?.kind === 'builtin') return this.inferBuiltin(symbol, expr);
    }
    const calleeType = this.checkExpr(expr.callee);
    if (calleeType.kind === 'error') {
      for (const arg of expr.args) this.checkExpr(arg);
      return ERROR;
    }
    if (calleeType.kind !== 'fn') {
      this.diagnostics.error(expr.callee.span, 'not-a-function', `cannot call a value of type ${typeName(calleeType)}`);
      for (const arg of expr.args) this.checkExpr(arg);
      return ERROR;
    }
    this.checkArgs(expr, calleeType.params);
    return calleeType.ret;
  }

  private inferBuiltin(symbol: Symbol, expr: Extract<Expr, { kind: 'call' }>): Type {
    const args = expr.args;
    const need = (count: number): boolean => {
      if (args.length === count) return true;
      this.diagnostics.error(
        expr.span,
        'arity-mismatch',
        `\`${symbol.name}\` expects ${count} argument${count === 1 ? '' : 's'}, found ${args.length}`,
      );
      for (const arg of args) this.checkExpr(arg);
      return false;
    };
    switch (symbol.builtin) {
      case 'print':
        if (!need(1)) return ERROR;
        this.checkExpr(args[0]!, STRING);
        return VOID;
      case 'print_i32':
        if (!need(1)) return ERROR;
        this.checkExpr(args[0]!, I32);
        return VOID;
      case 'print_i64':
        if (!need(1)) return ERROR;
        this.checkExpr(args[0]!, I64);
        return VOID;
      case 'print_f64':
        if (!need(1)) return ERROR;
        this.checkExpr(args[0]!, F64);
        return VOID;
      case 'print_bool':
        if (!need(1)) return ERROR;
        this.checkExpr(args[0]!, BOOL);
        return VOID;
      case 'panic':
        if (!need(1)) return ERROR;
        this.checkExpr(args[0]!, STRING);
        return NEVER;
      case 'assert':
        if (!need(1)) return ERROR;
        this.checkExpr(args[0]!, BOOL);
        return VOID;
      case 'from_char':
        if (!need(1)) return ERROR;
        this.checkExpr(args[0]!, I32);
        return STRING;
      case 'char_at':
        if (!need(2)) return ERROR;
        this.checkExpr(args[0]!, STRING);
        this.checkExpr(args[1]!, I32);
        return I32;
      case 'substr':
        if (!need(3)) return ERROR;
        this.checkExpr(args[0]!, STRING);
        this.checkExpr(args[1]!, I32);
        this.checkExpr(args[2]!, I32);
        return STRING;
      case 'len': {
        if (!need(1)) return ERROR;
        const inner = this.checkExpr(args[0]!);
        if (inner.kind === 'string' || inner.kind === 'array' || inner.kind === 'error') return I32;
        this.diagnostics.error(args[0]!.span, 'type-mismatch', `len expects a string or an array, found ${typeName(inner)}`);
        return ERROR;
      }
      case 'push': {
        if (!need(2)) return ERROR;
        const inner = this.checkExpr(args[0]!);
        if (inner.kind === 'array') {
          this.checkExpr(args[1]!, inner.elem);
          return VOID;
        }
        this.checkExpr(args[1]!);
        if (inner.kind !== 'error') {
          this.diagnostics.error(args[0]!.span, 'type-mismatch', `push expects an array, found ${typeName(inner)}`);
        }
        return ERROR;
      }
      default:
        return ERROR;
    }
  }

  private checkArgs(expr: Extract<Expr, { kind: 'call' }>, params: Type[]): void {
    if (expr.args.length !== params.length) {
      this.diagnostics.error(
        expr.span,
        'arity-mismatch',
        `expected ${params.length} argument${params.length === 1 ? '' : 's'}, found ${expr.args.length}`,
      );
    }
    expr.args.forEach((arg, index) => {
      const expected = params[index];
      this.checkExpr(arg, expected);
    });
  }

  private inferIndex(expr: Extract<Expr, { kind: 'index' }>): Type {
    const object = this.checkExpr(expr.object);
    this.checkExpr(expr.index, I32);
    if (object.kind === 'error') return ERROR;
    if (object.kind !== 'array') {
      this.diagnostics.error(expr.object.span, 'type-mismatch', `cannot index a value of type ${typeName(object)}`);
      return ERROR;
    }
    return object.elem;
  }

  private inferField(expr: Extract<Expr, { kind: 'field' }>): Type {
    const object = this.checkExpr(expr.object);
    if (object.kind === 'error') return ERROR;
    if (object.kind !== 'struct') {
      this.diagnostics.error(expr.span, 'type-mismatch', `type ${typeName(object)} has no fields`);
      return ERROR;
    }
    const field = object.info.fields.find((item) => item.name === expr.name);
    if (!field) {
      const known = object.info.fields.map((item) => item.name).join(', ');
      this.diagnostics.error(
        expr.nameSpan,
        'unknown-field',
        `struct ${object.name} has no field \`${expr.name}\``,
        known ? `known fields: ${known}` : 'this struct has no fields',
      );
      return ERROR;
    }
    return field.type;
  }

  private inferArray(expr: Extract<Expr, { kind: 'array' }>, expected?: Type): Type {
    const elemExpected = expected?.kind === 'array' ? expected.elem : undefined;
    if (expr.elements.length === 0) {
      if (!elemExpected) {
        this.diagnostics.error(
          expr.span,
          'inference-failure',
          'cannot infer the element type of an empty array',
          'add a type annotation, for example `let xs: i32[] = []`',
        );
        return ERROR;
      }
      return { kind: 'array', elem: elemExpected };
    }
    let elem = this.checkExpr(expr.elements[0]!, elemExpected);
    for (const element of expr.elements.slice(1)) {
      const next = this.checkExpr(element, elem.kind === 'error' ? elemExpected : elem);
      if (elem.kind === 'error') elem = next;
    }
    if (elem.kind === 'error') return ERROR;
    return { kind: 'array', elem };
  }

  private inferStruct(expr: Extract<Expr, { kind: 'struct' }>): Type {
    const info = this.structs.get(expr.name);
    if (!info) {
      this.diagnostics.error(expr.nameSpan, 'unknown-type', `unknown struct \`${expr.name}\``);
      for (const field of expr.fields) this.checkExpr(field.value);
      return ERROR;
    }
    const seen = new Set<string>();
    for (const field of expr.fields) {
      if (seen.has(field.name)) {
        this.diagnostics.error(field.nameSpan, 'duplicate-field', `field \`${field.name}\` is specified twice`);
        this.checkExpr(field.value);
        continue;
      }
      seen.add(field.name);
      const infoField = info.fields.find((item) => item.name === field.name);
      if (!infoField) {
        this.diagnostics.error(field.nameSpan, 'unknown-field', `struct ${info.name} has no field \`${field.name}\``);
        this.checkExpr(field.value);
        continue;
      }
      this.checkExpr(field.value, infoField.type);
    }
    for (const field of info.fields) {
      if (!seen.has(field.name)) {
        this.diagnostics.error(expr.span, 'missing-field', `missing field \`${field.name}\` in ${info.name}`);
      }
    }
    return { kind: 'struct', name: info.name, info };
  }

  private inferVariant(expr: Extract<Expr, { kind: 'variant' }>): Type {
    const info = this.enums.get(expr.enumName);
    if (!info) {
      this.diagnostics.error(expr.enumSpan, 'unknown-type', `unknown enum \`${expr.enumName}\``);
      for (const arg of expr.args) this.checkExpr(arg);
      return ERROR;
    }
    const variant = info.variants.find((item) => item.name === expr.variant);
    if (!variant) {
      const known = info.variants.map((item) => item.name).join(', ');
      this.diagnostics.error(
        expr.variantSpan,
        'unknown-variant',
        `enum ${info.name} has no variant \`${expr.variant}\``,
        `known variants: ${known}`,
      );
      for (const arg of expr.args) this.checkExpr(arg);
      return ERROR;
    }
    if (expr.args.length !== variant.fields.length) {
      this.diagnostics.error(
        expr.span,
        'arity-mismatch',
        `variant ${info.name}.${variant.name} expects ${variant.fields.length} value${variant.fields.length === 1 ? '' : 's'}, found ${expr.args.length}`,
      );
    }
    expr.args.forEach((arg, index) => this.checkExpr(arg, variant.fields[index]?.type));
    return { kind: 'enum', name: info.name, info };
  }

  private inferIf(expr: IfExpr, expected?: Type): Type {
    this.checkExpr(expr.cond, BOOL);
    const thenType = this.checkBlock(expr.then, expected);
    const elseType = expr.else.kind === 'block' ? this.checkBlock(expr.else, expected) : this.checkExpr(expr.else, expected);
    const unified = unify(thenType, elseType);
    if (!unified) {
      this.diagnostics.error(
        expr.span,
        'type-mismatch',
        `if branches have types ${typeName(thenType)} and ${typeName(elseType)}`,
        'both branches must produce the same type',
      );
      return ERROR;
    }
    return unified;
  }

  private inferMatch(expr: Extract<Expr, { kind: 'match' }>, expected?: Type): Type {
    const scrutinee = this.checkExpr(expr.scrutinee);
    if (scrutinee.kind === 'error') {
      for (const arm of expr.arms) this.checkArmLoose(arm);
      return ERROR;
    }
    if (scrutinee.kind !== 'enum') {
      this.diagnostics.error(expr.scrutinee.span, 'type-mismatch', `match expects an enum, found ${typeName(scrutinee)}`);
      for (const arm of expr.arms) this.checkArmLoose(arm);
      return ERROR;
    }
    const seen = new Set<string>();
    let result: Type | undefined;
    let wildcard = false;
    for (const arm of expr.arms) {
      const pattern = arm.pattern;
      if (wildcard) {
        this.diagnostics.error(pattern.span, 'unreachable-pattern', 'this arm can never match, an earlier `_` covers it');
      }
      if (pattern.kind === 'wildcard') {
        wildcard = true;
      } else {
        const variant = scrutinee.info.variants.find((item) => item.name === pattern.name);
        if (!variant) {
          const known = scrutinee.info.variants.map((item) => item.name).join(', ');
          this.diagnostics.error(
            pattern.span,
            'unknown-variant',
            `${scrutinee.name} has no variant \`${pattern.name}\``,
            `known variants: ${known}`,
          );
          for (const binding of pattern.bindings) {
            const symbol = this.resolved.bindings.get(binding.id);
            if (symbol) this.symbolTypes.set(symbol.id, ERROR);
          }
        } else {
          if (seen.has(variant.name)) {
            this.diagnostics.error(pattern.span, 'duplicate-pattern', `variant \`${variant.name}\` is matched more than once`);
          }
          seen.add(variant.name);
          if (pattern.bindings.length !== variant.fields.length) {
            this.diagnostics.error(
              pattern.span,
              'arity-mismatch',
              `variant ${variant.name} has ${variant.fields.length} value${variant.fields.length === 1 ? '' : 's'}, found ${pattern.bindings.length}`,
            );
          }
          pattern.bindings.forEach((binding, index) => {
            const symbol = this.resolved.bindings.get(binding.id);
            const type = variant.fields[index]?.type ?? ERROR;
            if (symbol) this.symbolTypes.set(symbol.id, type);
          });
        }
      }
      const armType = this.checkExpr(arm.body, result && result.kind !== 'error' && result.kind !== 'never' ? result : expected);
      result = result ? unify(result, armType) ?? ERROR : armType;
    }
    if (!wildcard) {
      const missing = scrutinee.info.variants.filter((variant) => !seen.has(variant.name)).map((variant) => variant.name);
      if (missing.length > 0) {
        this.diagnostics.error(
          expr.span,
          'not-exhaustive',
          `match is not exhaustive, missing ${missing.map((name) => `\`${name}\``).join(', ')}`,
          'add the missing variants or a `_` wildcard',
        );
      }
    }
    if (!result) {
      this.diagnostics.error(expr.span, 'not-exhaustive', 'match has no arms');
      return ERROR;
    }
    if (result.kind === 'error') return ERROR;
    return result;
  }

  private checkArmLoose(arm: MatchArm): void {
    if (arm.pattern.kind === 'variant') {
      for (const binding of arm.pattern.bindings) {
        const symbol = this.resolved.bindings.get(binding.id);
        if (symbol) this.symbolTypes.set(symbol.id, ERROR);
      }
    }
    this.checkExpr(arm.body);
  }

  private inferCast(expr: Extract<Expr, { kind: 'cast' }>): Type {
    const inner = this.checkExpr(expr.expr);
    const target = this.resolveType(expr.type);
    if (inner.kind === 'error' || target.kind === 'error') return target.kind === 'error' ? ERROR : target;
    if (canCast(inner, target)) return target;
    this.diagnostics.error(
      expr.span,
      'invalid-cast',
      `cannot cast ${typeName(inner)} to ${typeName(target)}`,
      'casts are only allowed between i32, i64, and f64',
    );
    return ERROR;
  }

  private retargetLiteral(expr: Expr, current: Type, other: Type): Type {
    const folded = foldedInt(expr);
    if (!folded || folded.suffix || !isNumeric(other) || sameType(current, other)) return current;
    const next = this.typeInt(folded.value, null, other, expr.span);
    if (next.kind === 'error') return current;
    this.paintLiteral(expr, next);
    return next;
  }

  private paintLiteral(expr: Expr, type: Type): void {
    this.exprTypes.set(expr.id, type);
    if (expr.kind === 'paren') this.paintLiteral(expr.expr, type);
  }

  private typeInt(value: bigint, suffix: IntSuffix | null, expected: Type | undefined, span: Expr['span']): Type {
    if (suffix === 'i32') return this.ranged(value, I32, fitsI32(value), 'i32', span);
    if (suffix === 'i64') return this.ranged(value, I64, fitsI64(value), 'i64', span);
    if (suffix === 'f64') return F64;
    if (expected?.kind === 'i32') return this.ranged(value, I32, fitsI32(value), 'i32', span);
    if (expected?.kind === 'i64') return this.ranged(value, I64, fitsI64(value), 'i64', span);
    if (expected?.kind === 'f64') return F64;
    if (fitsI32(value)) return I32;
    this.diagnostics.error(
      span,
      'integer-range',
      'integer literal does not fit in i32',
      'add an `i64` suffix, or use it where an i64 is expected',
    );
    return ERROR;
  }

  private ranged(_value: bigint, type: Type, ok: boolean, label: string, span: Expr['span']): Type {
    if (ok) return type;
    this.diagnostics.error(span, 'integer-range', `integer literal does not fit in ${label}`);
    return ERROR;
  }

  private resolveType(node: TypeNode): Type {
    switch (node.kind) {
      case 'typeName':
        return this.resolveTypeName(node.name, node.span);
      case 'typeArray': {
        const elem = this.resolveType(node.elem);
        return elem.kind === 'error' ? ERROR : { kind: 'array', elem };
      }
      case 'typeFn': {
        const params = node.params.map((param) => this.resolveType(param));
        const ret = node.ret ? this.resolveType(node.ret) : VOID;
        if (params.some((param) => param.kind === 'error') || ret.kind === 'error') return ERROR;
        return { kind: 'fn', params, ret };
      }
    }
  }

  private resolveTypeName(name: string, span: TypeNode['span']): Type {
    switch (name) {
      case 'i32':
        return I32;
      case 'i64':
        return I64;
      case 'f64':
        return F64;
      case 'bool':
        return BOOL;
      case 'string':
        return STRING;
      case '<error>':
        return ERROR;
      default: {
        const structInfo = this.structs.get(name);
        if (structInfo) return { kind: 'struct', name, info: structInfo };
        const enumInfo = this.enums.get(name);
        if (enumInfo) return { kind: 'enum', name, info: enumInfo };
        const hint = closestName(name, ['i32', 'i64', 'f64', 'bool', 'string', ...this.structs.keys(), ...this.enums.keys()]);
        this.diagnostics.error(span, 'unknown-type', `unknown type \`${name}\``, hint ? `did you mean \`${hint}\`?` : undefined);
        return ERROR;
      }
    }
  }
}

function unify(left: Type, right: Type): Type | null {
  if (left.kind === 'error' || right.kind === 'error') return ERROR;
  if (left.kind === 'never') return right;
  if (right.kind === 'never') return left;
  if (sameType(left, right)) return left;
  return null;
}

// Conservative: a `break` that belongs to an inner loop also counts, which can only cause a
// spurious missing-return error, never an unsound "diverges" verdict.
function containsBreak(body: Block): boolean {
  let found = false;
  walkBlock(body, {
    stmt(stmt) {
      if (stmt.kind === 'break') found = true;
    },
  });
  return found;
}

function isTrueLiteral(expr: Expr): boolean {
  const inner = unwrap(expr);
  return inner.kind === 'bool' && inner.value;
}

function unwrap(expr: Expr): Expr {
  let current = expr;
  while (current.kind === 'paren') current = current.expr;
  return current;
}

function foldedInt(expr: Expr): { value: bigint; suffix: IntSuffix | null } | null {
  if (expr.kind === 'paren') return foldedInt(expr.expr);
  if (expr.kind === 'int') return { value: expr.value, suffix: expr.suffix };
  if (expr.kind === 'unary' && expr.op === '-') {
    const inner = foldedInt(expr.expr);
    if (!inner) return null;
    return { value: -inner.value, suffix: inner.suffix };
  }
  return null;
}

function isCmp(op: string): boolean {
  return op === '<' || op === '>' || op === '<=' || op === '>=';
}

function canCast(from: Type, to: Type): boolean {
  if (!isNumeric(from) || !isNumeric(to)) return false;
  return true;
}
