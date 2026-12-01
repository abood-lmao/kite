import { describe, expect, it } from 'vitest';
import type { Expr, FnDecl, Program, Stmt } from '../src/ast.js';
import { Diagnostics } from '../src/diagnostic.js';
import { lex } from '../src/lexer.js';
import { parse } from '../src/parser.js';

function parseProgram(source: string): { program: Program; codes: string[] } {
  const diagnostics = new Diagnostics();
  const program = parse(lex(source, 'test.kite', diagnostics), diagnostics);
  return { program, codes: diagnostics.items.map((item) => item.code) };
}

// Prints an expression as an S-expression so precedence and associativity are visible.
function show(expr: Expr): string {
  switch (expr.kind) {
    case 'int':
    case 'float':
      return expr.raw;
    case 'string':
      return expr.raw;
    case 'bool':
      return String(expr.value);
    case 'ident':
      return expr.name;
    case 'unary':
      return `(${expr.op} ${show(expr.expr)})`;
    case 'binary':
      return `(${expr.op} ${show(expr.left)} ${show(expr.right)})`;
    case 'cast':
      return `(as ${show(expr.expr)} ${expr.type.kind === 'typeName' ? expr.type.name : '?'})`;
    case 'call':
      return `(call ${[expr.callee, ...expr.args].map(show).join(' ')})`;
    case 'index':
      return `(index ${show(expr.object)} ${show(expr.index)})`;
    case 'field':
      return `(. ${show(expr.object)} ${expr.name})`;
    case 'paren':
      return show(expr.expr);
    case 'array':
      return `[${expr.elements.map(show).join(' ')}]`;
    case 'variant':
      return `(${expr.enumName}.${expr.variant}${expr.args.map((arg) => ` ${show(arg)}`).join('')})`;
    case 'struct':
      return `(${expr.name} {${expr.fields.map((field) => `${field.name}: ${show(field.value)}`).join(', ')}})`;
    case 'ifExpr':
      return '(if ...)';
    case 'match':
      return `(match ${show(expr.scrutinee)} ${expr.arms.length})`;
    case 'blockExpr':
      return '{...}';
    case 'error':
      return '<error>';
  }
}

function expr(source: string): string {
  const { program, codes } = parseProgram(`fn main() { ${source} }`);
  expect(codes).toEqual([]);
  const fn = program.items[0] as FnDecl;
  if (!fn.body.tail) throw new Error('expected a tail expression');
  return show(fn.body.tail);
}

function stmts(source: string): Stmt[] {
  const { program, codes } = parseProgram(`fn main() { ${source} }`);
  expect(codes).toEqual([]);
  return (program.items[0] as FnDecl).body.stmts;
}

describe('parser', () => {
  it('follows operator precedence', () => {
    expect(expr('1 + 2 * 3')).toBe('(+ 1 (* 2 3))');
    expect(expr('1 * 2 + 3')).toBe('(+ (* 1 2) 3)');
    expect(expr('a || b && c')).toBe('(|| a (&& b c))');
    expect(expr('a == b + c')).toBe('(== a (+ b c))');
    expect(expr('a < b == c')).toBe('(== (< a b) c)');
    expect(expr('a | b ^ c & d')).toBe('(| a (^ b (& c d)))');
    expect(expr('1 << 2 + 3')).toBe('(<< 1 (+ 2 3))');
    expect(expr('-a * b')).toBe('(* (- a) b)');
    expect(expr('!a && b')).toBe('(&& (! a) b)');
    expect(expr('x as i64 + 1')).toBe('(+ (as x i64) 1)');
  });

  it('is left-associative', () => {
    expect(expr('1 - 2 - 3')).toBe('(- (- 1 2) 3)');
    expect(expr('8 / 4 / 2')).toBe('(/ (/ 8 4) 2)');
  });

  it('parses postfix chains', () => {
    expect(expr('f(1)(2)')).toBe('(call (call f 1) 2)');
    expect(expr('a.b[0].c')).toBe('(. (index (. a b) 0) c)');
    expect(expr('(a + b).len')).toBe('(. (+ a b) len)');
  });

  it('parses literals of every kind', () => {
    expect(expr('[1, 2, 3]')).toBe('[1 2 3]');
    expect(expr('Point { x: 1, y: 2 }')).toBe('(Point {x: 1, y: 2})');
    expect(expr('"hi"')).toBe('"hi"');
    expect(expr('0xff')).toBe('0xff');
  });

  it('parses enum variants only for declared enums', () => {
    const { program } = parseProgram('enum Shape { Dot, Circle(f64) }\nfn main() { Shape.Circle(1.0) }');
    const fn = program.items[1] as FnDecl;
    expect(show(fn.body.tail!)).toBe('(Shape.Circle 1.0)');
    expect(expr('point.x')).toBe('(. point x)');
  });

  it('does not read a block after an if condition as a struct literal', () => {
    const [stmt] = stmts('if ready { go(); }');
    expect(stmt?.kind).toBe('ifStmt');
    if (stmt?.kind === 'ifStmt') expect(show(stmt.cond)).toBe('ready');
  });

  it('treats a trailing if/else and match as the block value', () => {
    expect(expr('if a { 1 } else { 2 }')).toBe('(if ...)');
    const { program } = parseProgram('enum E { A, B }\nfn f(e: E) -> i32 { match e { A => 1, B => { 2 } } }');
    expect(show((program.items[1] as FnDecl).body.tail!)).toBe('(match e 2)');
  });

  it('parses every statement form', () => {
    const kinds = stmts(`
      let a = 1;
      var b: i64 = 2;
      b = 3;
      while b > 0 { b = b - 1; }
      for i in 0..10 { continue; }
      for x in xs { break; }
      if a { } else if b { } else { }
      f();
      return;
    `).map((stmt) => stmt.kind);
    expect(kinds).toEqual(['let', 'var', 'assign', 'while', 'for', 'for', 'ifStmt', 'exprStmt', 'return']);
  });

  it('parses declarations', () => {
    const { program, codes } = parseProgram(`
      struct P { x: i32, y: f64, }
      enum Op { Add, Num(i64), Pair(i32, i32) }
      fn apply(f: fn(i32) -> i32, xs: i32[][], fs: (fn() -> i32)[]) -> i32[] { [] }
    `);
    expect(codes).toEqual([]);
    expect(program.items.map((item) => item.kind)).toEqual(['struct', 'enum', 'fn']);
  });

  it('reports nested items', () => {
    expect(parseProgram('fn main() { fn inner() {} }').codes).toEqual(['nested-item']);
  });

  it('recovers and keeps parsing later items', () => {
    const { program, codes } = parseProgram('fn a( { }\nfn b() { let = ; }\nfn c() { }');
    expect(codes.length).toBe(2);
    expect(program.items.map((item) => item.kind === 'fn' && item.name.name)).toContain('c');
  });
});
