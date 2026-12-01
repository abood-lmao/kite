import type {
  Block,
  EnumDecl,
  Expr,
  FnDecl,
  Ident,
  Program,
  Stmt,
  StructDecl,
} from './ast.js';
import { Diagnostics } from './diagnostic.js';
import { lex } from './lexer.js';
import { parse } from './parser.js';
import { PRELUDE_FILE, PRELUDE_SOURCE } from './stdlib/prelude.js';

export type BuiltinId =
  | 'print'
  | 'print_i32'
  | 'print_i64'
  | 'print_f64'
  | 'print_bool'
  | 'panic'
  | 'assert'
  | 'len'
  | 'push'
  | 'from_char'
  | 'char_at'
  | 'substr';

export interface Symbol {
  id: number;
  name: string;
  kind: 'builtin' | 'fn' | 'struct' | 'enum' | 'local' | 'param';
  mutable: boolean;
  builtin?: BuiltinId;
  nodeId?: number;
}

export interface ResolvedFunction {
  symbol: Symbol;
  decl: FnDecl;
  origin: 'prelude' | 'user';
}

export interface ResolveResult {
  functions: ResolvedFunction[];
  structs: { symbol: Symbol; decl: StructDecl }[];
  enums: { symbol: Symbol; decl: EnumDecl }[];
  refs: Map<number, Symbol>;
  bindings: Map<number, Symbol>;
}

const BUILTINS: readonly { name: string; id: BuiltinId }[] = [
  { name: 'print', id: 'print' },
  { name: 'print_i32', id: 'print_i32' },
  { name: 'print_i64', id: 'print_i64' },
  { name: 'print_f64', id: 'print_f64' },
  { name: 'print_bool', id: 'print_bool' },
  { name: 'panic', id: 'panic' },
  { name: 'assert', id: 'assert' },
  { name: 'len', id: 'len' },
  { name: 'push', id: 'push' },
  { name: 'from_char', id: 'from_char' },
  { name: 'char_at', id: 'char_at' },
  { name: 'substr', id: 'substr' },
];

let nextSymbol = 1;

class Scope {
  readonly map = new Map<string, Symbol>();

  constructor(readonly parent: Scope | null = null) {}

  lookup(name: string): Symbol | undefined {
    for (let scope: Scope | null = this; scope; scope = scope.parent) {
      const found = scope.map.get(name);
      if (found) return found;
    }
    return undefined;
  }

  shadowsType(name: string): Symbol | undefined {
    for (let scope = this.parent; scope; scope = scope.parent) {
      const found = scope.map.get(name);
      if (found && (found.kind === 'struct' || found.kind === 'enum')) return found;
    }
    return undefined;
  }
}

export function resolve(program: Program, diagnostics: Diagnostics): ResolveResult {
  const resolver = new Resolver(diagnostics);
  return resolver.resolve(program);
}

class Resolver {
  private readonly refs = new Map<number, Symbol>();
  private readonly bindings = new Map<number, Symbol>();
  private readonly functions: ResolvedFunction[] = [];
  private readonly structs: { symbol: Symbol; decl: StructDecl }[] = [];
  private readonly enums: { symbol: Symbol; decl: EnumDecl }[] = [];
  private readonly namesInScope: string[] = [];

  constructor(private readonly diagnostics: Diagnostics) {}

  resolve(program: Program): ResolveResult {
    const builtinScope = new Scope();
    for (const builtin of BUILTINS) {
      const symbol = this.symbol(builtin.name, 'builtin', false);
      symbol.builtin = builtin.id;
      builtinScope.map.set(builtin.name, symbol);
      this.namesInScope.push(builtin.name);
    }

    const preludeScope = new Scope(builtinScope);
    const prelude = this.parsePrelude();
    const preludeFns: FnDecl[] = [];
    for (const item of prelude.items) {
      if (item.kind !== 'fn') {
        this.diagnostics.error(item.span, 'prelude', 'the prelude only contains functions');
        continue;
      }
      const symbol = this.symbol(item.name.name, 'fn', false, item.id);
      this.define(preludeScope, symbol, item.name.span, false);
      this.functions.push({ symbol, decl: item, origin: 'prelude' });
      preludeFns.push(item);
    }
    for (const fn of preludeFns) this.resolveFn(fn, preludeScope);

    const userScope = new Scope(preludeScope);
    const userFns: FnDecl[] = [];
    for (const item of program.items) {
      if (item.kind === 'struct') {
        const symbol = this.symbol(item.name.name, 'struct', false, item.id);
        if (this.define(userScope, symbol, item.name.span, false)) this.structs.push({ symbol, decl: item });
      } else if (item.kind === 'enum') {
        const symbol = this.symbol(item.name.name, 'enum', false, item.id);
        if (this.define(userScope, symbol, item.name.span, false)) this.enums.push({ symbol, decl: item });
      }
    }
    for (const item of program.items) {
      if (item.kind !== 'fn') continue;
      const symbol = this.symbol(item.name.name, 'fn', false, item.id);
      if (this.define(userScope, symbol, item.name.span, false)) {
        this.functions.push({ symbol, decl: item, origin: 'user' });
        userFns.push(item);
      }
    }
    for (const fn of userFns) this.resolveFn(fn, userScope);

    return {
      functions: this.functions,
      structs: this.structs,
      enums: this.enums,
      refs: this.refs,
      bindings: this.bindings,
    };
  }

  private parsePrelude(): Program {
    const diagnostics = new Diagnostics();
    diagnostics.addFile(PRELUDE_FILE, PRELUDE_SOURCE);
    const tokens = lex(PRELUDE_SOURCE, PRELUDE_FILE, diagnostics);
    const program = parse(tokens, diagnostics);
    if (diagnostics.hasErrors()) {
      throw new Error(`internal compiler error in prelude\n${diagnostics.render()}`);
    }
    return program;
  }

  private resolveFn(fn: FnDecl, parent: Scope): void {
    const scope = new Scope(parent);
    for (const param of fn.params) {
      const symbol = this.symbol(param.name.name, 'param', false, param.name.id);
      this.define(scope, symbol, param.name.span, true);
      this.bindings.set(param.name.id, symbol);
    }
    this.resolveBlock(fn.body, scope);
  }

  private resolveBlock(block: Block, parent: Scope): void {
    const scope = new Scope(parent);
    for (const stmt of block.stmts) this.resolveStmt(stmt, scope);
    if (block.tail) this.resolveExpr(block.tail, scope);
  }

  private resolveStmt(stmt: Stmt, scope: Scope): void {
    switch (stmt.kind) {
      case 'let':
      case 'var': {
        this.resolveExpr(stmt.init, scope);
        const symbol = this.symbol(stmt.name.name, 'local', stmt.kind === 'var', stmt.name.id);
        this.define(scope, symbol, stmt.name.span, true);
        this.bindings.set(stmt.name.id, symbol);
        return;
      }
      case 'return':
        if (stmt.value) this.resolveExpr(stmt.value, scope);
        return;
      case 'break':
      case 'continue':
        return;
      case 'while':
        this.resolveExpr(stmt.cond, scope);
        this.resolveBlock(stmt.body, scope);
        return;
      case 'for': {
        this.resolveExpr(stmt.iter, scope);
        if (stmt.rangeEnd) this.resolveExpr(stmt.rangeEnd, scope);
        const loop = new Scope(scope);
        const symbol = this.symbol(stmt.name.name, 'local', false, stmt.name.id);
        this.define(loop, symbol, stmt.name.span, true);
        this.bindings.set(stmt.name.id, symbol);
        this.resolveBlock(stmt.body, loop);
        return;
      }
      case 'ifStmt':
        this.resolveExpr(stmt.cond, scope);
        this.resolveBlock(stmt.then, scope);
        if (stmt.else?.kind === 'block') this.resolveBlock(stmt.else, scope);
        else if (stmt.else) this.resolveStmt(stmt.else, scope);
        return;
      case 'assign':
        this.resolveExpr(stmt.target, scope);
        this.resolveExpr(stmt.value, scope);
        return;
      case 'exprStmt':
        this.resolveExpr(stmt.expr, scope);
        return;
    }
  }

  private resolveExpr(expr: Expr, scope: Scope): void {
    switch (expr.kind) {
      case 'ident': {
        if (expr.name === '<error>') return;
        const symbol = scope.lookup(expr.name);
        if (!symbol) {
          const hint = this.suggestion(expr.name);
          this.diagnostics.error(
            expr.span,
            'undefined-name',
            `cannot find \`${expr.name}\``,
            hint ? `did you mean \`${hint}\`?` : undefined,
          );
          return;
        }
        this.refs.set(expr.id, symbol);
        return;
      }
      case 'unary':
      case 'paren':
      case 'cast':
        this.resolveExpr(expr.kind === 'cast' ? expr.expr : expr.kind === 'paren' ? expr.expr : expr.expr, scope);
        return;
      case 'binary':
        this.resolveExpr(expr.left, scope);
        this.resolveExpr(expr.right, scope);
        return;
      case 'call':
        this.resolveExpr(expr.callee, scope);
        for (const arg of expr.args) this.resolveExpr(arg, scope);
        return;
      case 'index':
        this.resolveExpr(expr.object, scope);
        this.resolveExpr(expr.index, scope);
        return;
      case 'field':
        this.resolveExpr(expr.object, scope);
        return;
      case 'array':
        for (const element of expr.elements) this.resolveExpr(element, scope);
        return;
      case 'struct':
        for (const field of expr.fields) this.resolveExpr(field.value, scope);
        return;
      case 'variant':
        for (const arg of expr.args) this.resolveExpr(arg, scope);
        return;
      case 'ifExpr':
        this.resolveExpr(expr.cond, scope);
        this.resolveBlock(expr.then, scope);
        if (expr.else.kind === 'block') this.resolveBlock(expr.else, scope);
        else this.resolveExpr(expr.else, scope);
        return;
      case 'match':
        this.resolveExpr(expr.scrutinee, scope);
        for (const arm of expr.arms) {
          const armScope = new Scope(scope);
          if (arm.pattern.kind === 'variant') {
            for (const binding of arm.pattern.bindings) this.bindLocal(binding, armScope);
          }
          this.resolveExpr(arm.body, armScope);
        }
        return;
      case 'blockExpr':
        this.resolveBlock(expr.block, scope);
        return;
      case 'int':
      case 'float':
      case 'string':
      case 'bool':
      case 'error':
        return;
    }
  }

  private bindLocal(name: Ident, scope: Scope): void {
    const symbol = this.symbol(name.name, 'local', false, name.id);
    this.define(scope, symbol, name.span, true);
    this.bindings.set(name.id, symbol);
  }

  private define(scope: Scope, symbol: Symbol, span: Ident['span'], local: boolean): boolean {
    if (symbol.name === '<error>') return false;
    if (local) {
      const typeSymbol = scope.shadowsType(symbol.name);
      if (typeSymbol) {
        this.diagnostics.error(
          span,
          'name-conflicts',
          `\`${symbol.name}\` is already a type`,
          'type names and value names share one namespace',
        );
        return false;
      }
    }
    const existing = scope.map.get(symbol.name);
    if (existing && existing.kind !== 'builtin') {
      this.diagnostics.error(span, 'duplicate-definition', `\`${symbol.name}\` is already defined`);
      return false;
    }
    scope.map.set(symbol.name, symbol);
    this.namesInScope.push(symbol.name);
    return true;
  }

  private symbol(name: string, kind: Symbol['kind'], mutable: boolean, nodeId?: number): Symbol {
    const symbol: Symbol = { id: nextSymbol++, name, kind, mutable };
    if (nodeId !== undefined) symbol.nodeId = nodeId;
    return symbol;
  }

  private suggestion(name: string): string | undefined {
    let best: string | undefined;
    let bestDistance = 3;
    const seen = new Set<string>();
    for (const candidate of this.namesInScope) {
      if (candidate === name || seen.has(candidate) || candidate === '<error>') continue;
      seen.add(candidate);
      const distance = editDistance(name, candidate);
      if (distance < bestDistance) {
        best = candidate;
        bestDistance = distance;
      }
    }
    return best;
  }
}

function editDistance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 3;
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    let previous = row[0] ?? 0;
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const current = row[j] ?? 0;
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      row[j] = Math.min((row[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1, previous + cost);
      previous = current;
    }
  }
  return row[b.length] ?? 3;
}
