import type { Span } from './span.js';
import type { IntSuffix } from './token.js';

let nextId = 1;

export function freshId(): number {
  return nextId++;
}

export interface Node {
  id: number;
  span: Span;
}

export interface Ident extends Node {
  kind: 'ident';
  name: string;
}

export interface Program extends Node {
  kind: 'program';
  items: Item[];
}

export type Item = FnDecl | StructDecl | EnumDecl;

export interface FnDecl extends Node {
  kind: 'fn';
  name: Ident;
  params: Param[];
  ret: TypeNode | null;
  body: Block;
}

export interface Param extends Node {
  kind: 'param';
  name: Ident;
  type: TypeNode;
}

export interface StructDecl extends Node {
  kind: 'struct';
  name: Ident;
  fields: StructField[];
}

export interface StructField extends Node {
  kind: 'field';
  name: Ident;
  type: TypeNode;
}

export interface EnumDecl extends Node {
  kind: 'enum';
  name: Ident;
  variants: VariantDecl[];
}

export interface VariantDecl extends Node {
  kind: 'variant';
  name: Ident;
  payloads: TypeNode[];
}

export type TypeNode = TypeName | TypeArray | TypeFn;

export interface TypeName extends Node {
  kind: 'typeName';
  name: string;
}

export interface TypeArray extends Node {
  kind: 'typeArray';
  elem: TypeNode;
}

export interface TypeFn extends Node {
  kind: 'typeFn';
  params: TypeNode[];
  ret: TypeNode | null;
}

export interface Block extends Node {
  kind: 'block';
  stmts: Stmt[];
  tail: Expr | null;
}

export type Stmt =
  | LetStmt
  | VarStmt
  | ReturnStmt
  | BreakStmt
  | ContinueStmt
  | WhileStmt
  | ForStmt
  | IfStmt
  | AssignStmt
  | ExprStmt;

export interface LetStmt extends Node {
  kind: 'let';
  name: Ident;
  type: TypeNode | null;
  init: Expr;
  mutable: false;
}

export interface VarStmt extends Node {
  kind: 'var';
  name: Ident;
  type: TypeNode | null;
  init: Expr;
  mutable: true;
}

export interface ReturnStmt extends Node {
  kind: 'return';
  value: Expr | null;
}

export interface BreakStmt extends Node {
  kind: 'break';
}

export interface ContinueStmt extends Node {
  kind: 'continue';
}

export interface WhileStmt extends Node {
  kind: 'while';
  cond: Expr;
  body: Block;
}

export interface ForStmt extends Node {
  kind: 'for';
  name: Ident;
  iter: Expr;
  rangeEnd: Expr | null;
  body: Block;
}

export interface IfStmt extends Node {
  kind: 'ifStmt';
  cond: Expr;
  then: Block;
  else: Block | IfStmt | null;
}

export interface AssignStmt extends Node {
  kind: 'assign';
  target: Expr;
  value: Expr;
}

export interface ExprStmt extends Node {
  kind: 'exprStmt';
  expr: Expr;
}

export type Expr =
  | IntExpr
  | FloatExpr
  | StringExpr
  | BoolExpr
  | IdentExpr
  | UnaryExpr
  | BinaryExpr
  | CallExpr
  | IndexExpr
  | FieldExpr
  | ArrayExpr
  | StructExpr
  | VariantExpr
  | IfExpr
  | MatchExpr
  | BlockExpr
  | CastExpr
  | ParenExpr
  | ErrorExpr;

export interface IntExpr extends Node {
  kind: 'int';
  value: bigint;
  suffix: IntSuffix | null;
  raw: string;
}

export interface FloatExpr extends Node {
  kind: 'float';
  value: number;
  raw: string;
}

export interface StringExpr extends Node {
  kind: 'string';
  value: string;
  raw: string;
}

export interface BoolExpr extends Node {
  kind: 'bool';
  value: boolean;
}

export interface IdentExpr extends Node {
  kind: 'ident';
  name: string;
}

export type UnaryOp = '-' | '!' | '~';

export type BinaryOp =
  | '+'
  | '-'
  | '*'
  | '/'
  | '%'
  | '=='
  | '!='
  | '<'
  | '>'
  | '<='
  | '>='
  | '&&'
  | '||'
  | '&'
  | '|'
  | '^'
  | '<<'
  | '>>'
  | '>>>';

export interface UnaryExpr extends Node {
  kind: 'unary';
  op: UnaryOp;
  expr: Expr;
}

export interface BinaryExpr extends Node {
  kind: 'binary';
  op: BinaryOp;
  left: Expr;
  right: Expr;
}

export interface CallExpr extends Node {
  kind: 'call';
  callee: Expr;
  args: Expr[];
}

export interface IndexExpr extends Node {
  kind: 'index';
  object: Expr;
  index: Expr;
}

export interface FieldExpr extends Node {
  kind: 'field';
  object: Expr;
  name: string;
  nameSpan: Span;
}

export interface ArrayExpr extends Node {
  kind: 'array';
  elements: Expr[];
}

export interface StructFieldInit {
  name: string;
  nameSpan: Span;
  value: Expr;
}

export interface StructExpr extends Node {
  kind: 'struct';
  name: string;
  nameSpan: Span;
  fields: StructFieldInit[];
}

export interface VariantExpr extends Node {
  kind: 'variant';
  enumName: string;
  enumSpan: Span;
  variant: string;
  variantSpan: Span;
  args: Expr[];
}

export interface IfExpr extends Node {
  kind: 'ifExpr';
  cond: Expr;
  then: Block;
  else: Block | IfExpr;
}

export interface MatchExpr extends Node {
  kind: 'match';
  scrutinee: Expr;
  arms: MatchArm[];
}

export interface MatchArm extends Node {
  kind: 'arm';
  pattern: Pattern;
  body: Expr;
}

export type Pattern = WildcardPattern | VariantPattern;

export interface WildcardPattern extends Node {
  kind: 'wildcard';
}

export interface VariantPattern extends Node {
  kind: 'variant';
  name: string;
  bindings: Ident[];
}

export interface BlockExpr extends Node {
  kind: 'blockExpr';
  block: Block;
}

export interface CastExpr extends Node {
  kind: 'cast';
  expr: Expr;
  type: TypeNode;
}

export interface ParenExpr extends Node {
  kind: 'paren';
  expr: Expr;
}

export interface ErrorExpr extends Node {
  kind: 'error';
}

export function ident(span: Span, name: string): Ident {
  return { kind: 'ident', id: freshId(), span, name };
}

export interface Visitor {
  expr?(expr: Expr): void;
  stmt?(stmt: Stmt): void;
}

export function walkBlock(block: Block, visitor: Visitor): void {
  for (const stmt of block.stmts) walkStmt(stmt, visitor);
  if (block.tail) walkExpr(block.tail, visitor);
}

export function walkStmt(stmt: Stmt, visitor: Visitor): void {
  visitor.stmt?.(stmt);
  switch (stmt.kind) {
    case 'let':
    case 'var':
      walkExpr(stmt.init, visitor);
      return;
    case 'return':
      if (stmt.value) walkExpr(stmt.value, visitor);
      return;
    case 'break':
    case 'continue':
      return;
    case 'while':
      walkExpr(stmt.cond, visitor);
      walkBlock(stmt.body, visitor);
      return;
    case 'for':
      walkExpr(stmt.iter, visitor);
      if (stmt.rangeEnd) walkExpr(stmt.rangeEnd, visitor);
      walkBlock(stmt.body, visitor);
      return;
    case 'ifStmt':
      walkExpr(stmt.cond, visitor);
      walkBlock(stmt.then, visitor);
      if (stmt.else?.kind === 'block') walkBlock(stmt.else, visitor);
      else if (stmt.else) walkStmt(stmt.else, visitor);
      return;
    case 'assign':
      walkExpr(stmt.target, visitor);
      walkExpr(stmt.value, visitor);
      return;
    case 'exprStmt':
      walkExpr(stmt.expr, visitor);
      return;
  }
}

export function walkExpr(expr: Expr, visitor: Visitor): void {
  visitor.expr?.(expr);
  switch (expr.kind) {
    case 'unary':
    case 'paren':
    case 'cast':
      walkExpr(expr.expr, visitor);
      return;
    case 'binary':
      walkExpr(expr.left, visitor);
      walkExpr(expr.right, visitor);
      return;
    case 'call':
      walkExpr(expr.callee, visitor);
      for (const arg of expr.args) walkExpr(arg, visitor);
      return;
    case 'index':
      walkExpr(expr.object, visitor);
      walkExpr(expr.index, visitor);
      return;
    case 'field':
      walkExpr(expr.object, visitor);
      return;
    case 'array':
      for (const element of expr.elements) walkExpr(element, visitor);
      return;
    case 'struct':
      for (const field of expr.fields) walkExpr(field.value, visitor);
      return;
    case 'variant':
      for (const arg of expr.args) walkExpr(arg, visitor);
      return;
    case 'ifExpr':
      walkExpr(expr.cond, visitor);
      walkBlock(expr.then, visitor);
      if (expr.else.kind === 'block') walkBlock(expr.else, visitor);
      else walkExpr(expr.else, visitor);
      return;
    case 'match':
      walkExpr(expr.scrutinee, visitor);
      for (const arm of expr.arms) walkExpr(arm.body, visitor);
      return;
    case 'blockExpr':
      walkBlock(expr.block, visitor);
      return;
    case 'int':
    case 'float':
    case 'string':
    case 'bool':
    case 'ident':
    case 'error':
      return;
  }
}
