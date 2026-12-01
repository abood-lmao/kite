import {
  freshId,
  ident,
  type AssignStmt,
  type BinaryOp,
  type Block,
  type EnumDecl,
  type ErrorExpr,
  type Expr,
  type ExprStmt,
  type FnDecl,
  type ForStmt,
  type Ident,
  type IfExpr,
  type IfStmt,
  type Item,
  type MatchArm,
  type MatchExpr,
  type Param,
  type Pattern,
  type Program,
  type Stmt,
  type StructDecl,
  type StructExpr,
  type StructField,
  type TypeNode,
  type UnaryOp,
  type VariantDecl,
  type VariantExpr,
  type WhileStmt,
} from './ast.js';
import type { Diagnostics } from './diagnostic.js';
import { mergeSpans, type Span } from './span.js';
import type { Token, TokenKind } from './token.js';

const UNARY_PREC = 11;

export function parse(tokens: Token[], diagnostics: Diagnostics): Program {
  return new Parser(tokens, diagnostics, scanEnumNames(tokens)).parseProgram();
}

function scanEnumNames(tokens: Token[]): Set<string> {
  const names = new Set<string>();
  let depth = 0;
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (!token) break;
    if (token.kind === '{') depth += 1;
    else if (token.kind === '}') depth = Math.max(0, depth - 1);
    else if (depth === 0 && token.kind === 'enum') {
      const name = tokens[i + 1];
      if (name?.kind === 'ident') names.add(name.text);
    }
  }
  return names;
}

type Piece = { kind: 'stmt'; stmt: Stmt } | { kind: 'tail'; expr: Expr } | { kind: 'skip' };

const STATEMENT_START: ReadonlySet<TokenKind> = new Set([
  'let',
  'var',
  'return',
  'break',
  'continue',
  'while',
  'for',
  'if',
  'match',
  'fn',
  'struct',
  'enum',
]);

function pointAfter(span: Span): Span {
  return {
    file: span.file,
    start: span.end,
    end: span.end,
    startLine: span.endLine,
    startCol: span.endCol,
    endLine: span.endLine,
    endCol: span.endCol,
  };
}

class Parser {
  private pos = 0;
  private panicking = false;

  constructor(
    private readonly tokens: Token[],
    private readonly diagnostics: Diagnostics,
    private readonly enumNames: Set<string>,
  ) {}

  parseProgram(): Program {
    const items: Item[] = [];
    const first = this.peek().span;
    while (!this.check('eof')) {
      const before = this.pos;
      if (this.check('fn')) items.push(this.parseFn());
      else if (this.check('struct')) items.push(this.parseStruct());
      else if (this.check('enum')) items.push(this.parseEnum());
      else {
        this.error(
          this.peek().span,
          'expected-item',
          `expected a function, struct, or enum, found '${this.describe(this.peek())}'`,
        );
        this.advance();
      }
      if (this.pos === before) this.advance();
      this.syncItem();
    }
    const span =
      items.length > 0
        ? mergeSpans(items[0]!.span, items[items.length - 1]!.span)
        : first;
    return { kind: 'program', id: freshId(), span, items };
  }

  private parseFn(): FnDecl {
    const start = this.advance();
    const name = this.expectIdent();
    this.expect('(');
    const params: Param[] = [];
    if (!this.check(')') && !this.check('eof')) {
      while (!this.check(')') && !this.check('eof')) {
        const before = this.pos;
        const paramName = this.expectIdent();
        this.expect(':');
        const paramType = this.parseType();
        params.push({
          kind: 'param',
          id: freshId(),
          span: mergeSpans(paramName.span, paramType.span),
          name: paramName,
          type: paramType,
        });
        if (this.eat(',')) {
          if (this.check(')')) break;
          continue;
        }
        if (this.pos === before) this.advance();
        break;
      }
    }
    this.expect(')');
    const ret = this.eat('->') ? this.parseType() : null;
    if (this.check('{')) this.panicking = false;
    const body = this.parseBlock();
    return {
      kind: 'fn',
      id: freshId(),
      span: mergeSpans(start.span, body.span),
      name,
      params,
      ret,
      body,
    };
  }

  private parseStruct(): StructDecl {
    const start = this.advance();
    const name = this.expectIdent();
    this.expect('{');
    const fields: StructField[] = [];
    while (!this.check('}') && !this.check('eof')) {
      const before = this.pos;
      const fieldName = this.expectIdent();
      this.expect(':');
      const fieldType = this.parseType();
      fields.push({
        kind: 'field',
        id: freshId(),
        span: mergeSpans(fieldName.span, fieldType.span),
        name: fieldName,
        type: fieldType,
      });
      if (this.eat(',')) {
        if (this.check('}')) break;
        if (this.pos === before) this.advance();
        continue;
      }
      if (this.pos === before) this.advance();
      break;
    }
    const end = this.expect('}');
    return {
      kind: 'struct',
      id: freshId(),
      span: mergeSpans(start.span, end.span),
      name,
      fields,
    };
  }

  private parseEnum(): EnumDecl {
    const start = this.advance();
    const name = this.expectIdent();
    if (name.name === '_') {
      this.error(name.span, 'bad-name', 'enum name `_` is reserved for match wildcards');
    }
    this.expect('{');
    const variants: VariantDecl[] = [];
    while (!this.check('}') && !this.check('eof')) {
      const before = this.pos;
      const variantName = this.expectIdent();
      if (variantName.name === '_') {
        this.error(variantName.span, 'bad-name', 'variant name `_` is reserved for match wildcards');
      }
      const payloads: TypeNode[] = [];
      if (this.eat('(')) {
        if (!this.check(')')) {
          while (!this.check(')') && !this.check('eof')) {
            const typeBefore = this.pos;
            payloads.push(this.parseType());
            if (this.eat(',')) {
              if (this.check(')')) break;
              continue;
            }
            if (this.pos === typeBefore) this.advance();
            break;
          }
        }
        this.expect(')');
      }
      const endSpan = payloads.length > 0 ? payloads[payloads.length - 1]!.span : variantName.span;
      variants.push({
        kind: 'variant',
        id: freshId(),
        span: mergeSpans(variantName.span, endSpan),
        name: variantName,
        payloads,
      });
      if (this.eat(',')) {
        if (this.check('}')) break;
        if (this.pos === before) this.advance();
        continue;
      }
      if (this.pos === before) this.advance();
      break;
    }
    if (variants.length === 0) {
      this.error(name.span, 'empty-enum', `enum ${name.name} needs at least one variant`);
    }
    const end = this.expect('}');
    return {
      kind: 'enum',
      id: freshId(),
      span: mergeSpans(start.span, end.span),
      name,
      variants,
    };
  }

  private parseBlock(): Block {
    if (!this.check('{')) {
      const span = this.peek().span;
      this.error(span, 'expected-token', `expected '{', found '${this.describe(this.peek())}'`);
      return { kind: 'block', id: freshId(), span, stmts: [], tail: null };
    }
    const start = this.advance();
    const stmts: Stmt[] = [];
    let tail: Expr | null = null;
    while (!this.check('}') && !this.check('eof')) {
      const before = this.pos;
      const piece = this.parseStmtOrTail();
      if (piece.kind === 'tail') {
        tail = piece.expr;
        break;
      }
      if (piece.kind === 'stmt') stmts.push(piece.stmt);
      if (this.pos === before) this.advance();
      this.syncStatement();
    }
    const end = this.expect('}');
    return {
      kind: 'block',
      id: freshId(),
      span: mergeSpans(start.span, end.span),
      stmts,
      tail,
    };
  }

  private parseStmtOrTail(): Piece {
    if (this.check('fn') || this.check('struct') || this.check('enum')) {
      this.error(
        this.peek().span,
        'nested-item',
        'functions, structs, and enums must be declared at the top level',
      );
      if (this.check('fn')) this.parseFn();
      else if (this.check('struct')) this.parseStruct();
      else this.parseEnum();
      return { kind: 'skip' };
    }
    if (this.check('let')) return { kind: 'stmt', stmt: this.parseBinding(false) };
    if (this.check('var')) return { kind: 'stmt', stmt: this.parseBinding(true) };
    if (this.check('return')) return { kind: 'stmt', stmt: this.parseReturn() };
    if (this.check('break')) return { kind: 'stmt', stmt: this.parseBreak() };
    if (this.check('continue')) return { kind: 'stmt', stmt: this.parseContinue() };
    if (this.check('while')) return { kind: 'stmt', stmt: this.parseWhile() };
    if (this.check('for')) return { kind: 'stmt', stmt: this.parseFor() };
    if (this.check('if')) {
      const stmt = this.parseIfStmt();
      if (ifCanBeExpr(stmt) && this.check('}')) {
        return { kind: 'tail', expr: ifToExpr(stmt) };
      }
      if (ifCanBeExpr(stmt) && this.eat(';')) {
        return { kind: 'stmt', stmt: this.exprStmt(ifToExpr(stmt)) };
      }
      return { kind: 'stmt', stmt };
    }
    if (this.check('match') || this.check('{')) {
      const expr = this.check('match') ? this.parseMatch() : this.parseBlockExpr();
      if (this.check('}')) return { kind: 'tail', expr };
      this.eat(';');
      return { kind: 'stmt', stmt: this.exprStmt(expr) };
    }
    const expr = this.parseExpr(0);
    if (this.eat('=')) {
      const value = this.parseExpr(0);
      this.expect(';');
      const stmt: AssignStmt = {
        kind: 'assign',
        id: freshId(),
        span: mergeSpans(expr.span, value.span),
        target: expr,
        value,
      };
      return { kind: 'stmt', stmt };
    }
    if (this.eat(';')) return { kind: 'stmt', stmt: this.exprStmt(expr) };
    if (this.check('}')) return { kind: 'tail', expr };
    this.error(expr.span, 'expected-semicolon', 'expected `;` after this expression');
    return { kind: 'stmt', stmt: this.exprStmt(expr) };
  }

  private parseBinding(mutable: boolean): Stmt {
    const start = this.advance();
    const name = this.expectIdent();
    const type = this.eat(':') ? this.parseType() : null;
    this.expect('=');
    const init = this.parseExpr(0);
    this.expect(';');
    const span = mergeSpans(start.span, init.span);
    if (mutable) {
      return { kind: 'var', id: freshId(), span, name, type, init, mutable: true };
    }
    return { kind: 'let', id: freshId(), span, name, type, init, mutable: false };
  }

  private parseReturn(): Stmt {
    const start = this.advance();
    if (this.eat(';')) {
      return { kind: 'return', id: freshId(), span: start.span, value: null };
    }
    if (this.check('}') || this.check('eof')) {
      this.error(start.span, 'expected-semicolon', 'expected `;` after `return`');
      return { kind: 'return', id: freshId(), span: start.span, value: null };
    }
    const value = this.parseExpr(0);
    this.expect(';');
    return { kind: 'return', id: freshId(), span: mergeSpans(start.span, value.span), value };
  }

  private parseBreak(): Stmt {
    const start = this.advance();
    this.expect(';');
    return { kind: 'break', id: freshId(), span: start.span };
  }

  private parseContinue(): Stmt {
    const start = this.advance();
    this.expect(';');
    return { kind: 'continue', id: freshId(), span: start.span };
  }

  private parseWhile(): WhileStmt {
    const start = this.advance();
    const cond = this.parseExpr(0, false);
    const body = this.parseBlock();
    return { kind: 'while', id: freshId(), span: mergeSpans(start.span, body.span), cond, body };
  }

  private parseFor(): ForStmt {
    const start = this.advance();
    const name = this.expectIdent();
    this.expect('in');
    const iter = this.parseExpr(0, false);
    const rangeEnd = this.eat('..') ? this.parseExpr(0, false) : null;
    const body = this.parseBlock();
    return {
      kind: 'for',
      id: freshId(),
      span: mergeSpans(start.span, body.span),
      name,
      iter,
      rangeEnd,
      body,
    };
  }

  private parseIfStmt(): IfStmt {
    const start = this.advance();
    const cond = this.parseExpr(0, false);
    const then = this.parseBlock();
    if (!this.eat('else')) {
      return { kind: 'ifStmt', id: freshId(), span: mergeSpans(start.span, then.span), cond, then, else: null };
    }
    if (this.check('if')) {
      const nested = this.parseIfStmt();
      return {
        kind: 'ifStmt',
        id: freshId(),
        span: mergeSpans(start.span, nested.span),
        cond,
        then,
        else: nested,
      };
    }
    const elseBlock = this.parseBlock();
    return {
      kind: 'ifStmt',
      id: freshId(),
      span: mergeSpans(start.span, elseBlock.span),
      cond,
      then,
      else: elseBlock,
    };
  }

  private parseExpr(minPrec: number, structOk = true): Expr {
    let left = this.parsePrefix(structOk);
    while (true) {
      const token = this.peek();
      const prec = infixPrec(token.kind);
      if (prec < minPrec) break;
      this.advance();
      if (token.kind === 'as') {
        const type = this.parseType();
        left = {
          kind: 'cast',
          id: freshId(),
          span: mergeSpans(left.span, type.span),
          expr: left,
          type,
        };
        continue;
      }
      const right = this.parseExpr(prec + 1, structOk);
      left = {
        kind: 'binary',
        id: freshId(),
        span: mergeSpans(left.span, right.span),
        op: token.kind as BinaryOp,
        left,
        right,
      };
    }
    return left;
  }

  private parsePrefix(structOk: boolean): Expr {
    const token = this.peek();
    if (token.kind === '-' || token.kind === '!' || token.kind === '~') {
      this.advance();
      const expr = this.parseExpr(UNARY_PREC, structOk);
      const op: UnaryOp = token.kind;
      return { kind: 'unary', id: freshId(), span: mergeSpans(token.span, expr.span), op, expr };
    }
    return this.parsePrimary(structOk);
  }

  private parsePrimary(structOk: boolean): Expr {
    const token = this.peek();
    if (token.kind === 'int' && token.intValue !== undefined) {
      this.advance();
      return {
        kind: 'int',
        id: freshId(),
        span: token.span,
        value: token.intValue,
        suffix: token.intSuffix ?? null,
        raw: token.text,
      };
    }
    if (token.kind === 'float' && token.floatValue !== undefined) {
      this.advance();
      return { kind: 'float', id: freshId(), span: token.span, value: token.floatValue, raw: token.text };
    }
    if (token.kind === 'string') {
      this.advance();
      return {
        kind: 'string',
        id: freshId(),
        span: token.span,
        value: token.stringValue ?? '',
        raw: token.text.replace(/\r\n?/g, '\n'),
      };
    }
    if (token.kind === 'true' || token.kind === 'false') {
      this.advance();
      return { kind: 'bool', id: freshId(), span: token.span, value: token.kind === 'true' };
    }
    if (this.eat('(')) {
      if (this.check(')')) {
        const end = this.advance();
        this.error(token.span, 'expected-expression', 'expected an expression');
        return this.errorExpr(mergeSpans(token.span, end.span));
      }
      const expr = this.parseExpr(0, true);
      const end = this.expect(')');
      return this.parsePostfix({
        kind: 'paren',
        id: freshId(),
        span: mergeSpans(token.span, end.span),
        expr,
      });
    }
    if (this.check('{')) return this.parseBlockExpr();
    if (this.check('if')) return this.parseIfExpr();
    if (this.check('match')) return this.parseMatch();
    if (this.check('[')) return this.parsePostfix(this.parseArray());
    if (token.kind === 'ident') {
      this.advance();
      if (structOk && this.check('{')) return this.parsePostfix(this.parseStructBody(token));
      if (this.check('.') && this.enumNames.has(token.text) && this.lookahead(1).kind === 'ident') {
        return this.parsePostfix(this.parseVariantRest(token));
      }
      return this.parsePostfix({ kind: 'ident', id: freshId(), span: token.span, name: token.text });
    }
    if (token.kind === 'invalid') {
      this.advance();
      return this.errorExpr(token.span);
    }
    this.error(token.span, 'expected-expression', `expected an expression, found '${this.describe(token)}'`);
    if (!this.check('eof')) this.advance();
    return this.errorExpr(token.span);
  }

  private parseBlockExpr(): Expr {
    const block = this.parseBlock();
    return { kind: 'blockExpr', id: freshId(), span: block.span, block };
  }

  private parseIfExpr(): IfExpr {
    const start = this.advance();
    const cond = this.parseExpr(0, false);
    const then = this.parseBlock();
    if (!this.eat('else')) {
      this.error(
        then.span,
        'missing-else',
        'if expression requires an else branch',
        'add `else`, or use `if` as a statement',
      );
      return {
        kind: 'ifExpr',
        id: freshId(),
        span: mergeSpans(start.span, then.span),
        cond,
        then,
        else: { kind: 'block', id: freshId(), span: then.span, stmts: [], tail: null },
      };
    }
    if (this.check('if')) {
      const nested = this.parseIfExpr();
      return {
        kind: 'ifExpr',
        id: freshId(),
        span: mergeSpans(start.span, nested.span),
        cond,
        then,
        else: nested,
      };
    }
    const elseBlock = this.parseBlock();
    return {
      kind: 'ifExpr',
      id: freshId(),
      span: mergeSpans(start.span, elseBlock.span),
      cond,
      then,
      else: elseBlock,
    };
  }

  private parseMatch(): MatchExpr {
    const start = this.advance();
    const scrutinee = this.parseExpr(0, false);
    this.expect('{');
    const arms: MatchArm[] = [];
    while (!this.check('}') && !this.check('eof')) {
      const before = this.pos;
      const pattern = this.parsePattern();
      this.expect('=>');
      const body = this.parseExpr(0);
      arms.push({
        kind: 'arm',
        id: freshId(),
        span: mergeSpans(pattern.span, body.span),
        pattern,
        body,
      });
      if (this.eat(',')) {
        if (this.pos === before) this.advance();
        continue;
      }
      if (this.check('}')) break;
      if (body.kind === 'blockExpr') continue;
      this.error(body.span, 'expected-comma', 'expected `,` between match arms');
      if (this.pos === before) this.advance();
      else break;
    }
    const end = this.expect('}');
    return {
      kind: 'match',
      id: freshId(),
      span: mergeSpans(start.span, end.span),
      scrutinee,
      arms,
    };
  }

  private parsePattern(): Pattern {
    const token = this.peek();
    if (token.kind === 'ident' && token.text === '_') {
      this.advance();
      return { kind: 'wildcard', id: freshId(), span: token.span };
    }
    const name = this.expectIdent();
    if (!this.eat('(')) {
      return { kind: 'variant', id: freshId(), span: name.span, name: name.name, bindings: [] };
    }
    const bindings: Ident[] = [];
    if (!this.check(')')) {
      while (!this.check(')') && !this.check('eof')) {
        const before = this.pos;
        bindings.push(this.expectIdent());
        if (this.eat(',')) {
          if (this.check(')')) break;
          continue;
        }
        if (this.pos === before) this.advance();
        break;
      }
    }
    const end = this.expect(')');
    return {
      kind: 'variant',
      id: freshId(),
      span: mergeSpans(name.span, end.span),
      name: name.name,
      bindings,
    };
  }

  private parseArray(): Expr {
    const start = this.advance();
    const elements: Expr[] = [];
    if (!this.check(']')) {
      while (!this.check(']') && !this.check('eof')) {
        const before = this.pos;
        elements.push(this.parseExpr(0));
        if (this.eat(',')) {
          if (this.check(']')) break;
          if (this.pos === before) this.advance();
          continue;
        }
        if (this.pos === before) this.advance();
        break;
      }
    }
    const end = this.expect(']');
    return {
      kind: 'array',
      id: freshId(),
      span: mergeSpans(start.span, end.span),
      elements,
    };
  }

  private parseStructBody(nameToken: Token): StructExpr {
    this.expect('{');
    const fields: StructExpr['fields'] = [];
    if (!this.check('}')) {
      while (!this.check('}') && !this.check('eof')) {
        const before = this.pos;
        const fieldName = this.expectIdent();
        this.expect(':');
        const value = this.parseExpr(0);
        fields.push({ name: fieldName.name, nameSpan: fieldName.span, value });
        if (this.eat(',')) {
          if (this.check('}')) break;
          if (this.pos === before) this.advance();
          continue;
        }
        if (this.pos === before) this.advance();
        break;
      }
    }
    const end = this.expect('}');
    return {
      kind: 'struct',
      id: freshId(),
      span: mergeSpans(nameToken.span, end.span),
      name: nameToken.text,
      nameSpan: nameToken.span,
      fields,
    };
  }

  private parseVariantRest(enumToken: Token): VariantExpr {
    this.expect('.');
    const variant = this.expectIdent();
    const args: Expr[] = [];
    let endSpan = variant.span;
    if (this.eat('(')) {
      if (!this.check(')')) {
        while (!this.check(')') && !this.check('eof')) {
          const before = this.pos;
          args.push(this.parseExpr(0));
          if (this.eat(',')) {
            if (this.check(')')) break;
            continue;
          }
          if (this.pos === before) this.advance();
          break;
        }
      }
      const end = this.expect(')');
      endSpan = end.span;
    }
    return {
      kind: 'variant',
      id: freshId(),
      span: mergeSpans(enumToken.span, endSpan),
      enumName: enumToken.text,
      enumSpan: enumToken.span,
      variant: variant.name,
      variantSpan: variant.span,
      args,
    };
  }

  private parsePostfix(expr: Expr): Expr {
    while (true) {
      if (this.eat('(')) {
        const args: Expr[] = [];
        if (!this.check(')')) {
          while (!this.check(')') && !this.check('eof')) {
            const before = this.pos;
            args.push(this.parseExpr(0));
            if (this.eat(',')) {
              if (this.check(')')) break;
              continue;
            }
            if (this.pos === before) this.advance();
            break;
          }
        }
        const end = this.expect(')');
        expr = {
          kind: 'call',
          id: freshId(),
          span: mergeSpans(expr.span, end.span),
          callee: expr,
          args,
        };
        continue;
      }
      if (this.eat('[')) {
        const index = this.parseExpr(0);
        const end = this.expect(']');
        expr = {
          kind: 'index',
          id: freshId(),
          span: mergeSpans(expr.span, end.span),
          object: expr,
          index,
        };
        continue;
      }
      if (this.check('.') && this.lookahead(1).kind === 'ident') {
        this.advance();
        const name = this.advance();
        expr = {
          kind: 'field',
          id: freshId(),
          span: mergeSpans(expr.span, name.span),
          object: expr,
          name: name.text,
          nameSpan: name.span,
        };
        continue;
      }
      break;
    }
    return expr;
  }

  private parseType(): TypeNode {
    let node = this.parseTypeBase();
    while (this.check('[') && this.lookahead(1).kind === ']') {
      this.advance();
      const end = this.advance();
      node = {
        kind: 'typeArray',
        id: freshId(),
        span: mergeSpans(node.span, end.span),
        elem: node,
      };
    }
    return node;
  }

  private parseTypeBase(): TypeNode {
    const token = this.peek();
    if (token.kind === 'fn') return this.parseFnType();
    if (this.eat('(')) {
      const inner = this.parseType();
      const end = this.expect(')');
      return { ...inner, span: mergeSpans(token.span, end.span) };
    }
    if (
      token.kind === 'ident' ||
      token.kind === 'i32' ||
      token.kind === 'i64' ||
      token.kind === 'f64' ||
      token.kind === 'bool' ||
      token.kind === 'stringType'
    ) {
      this.advance();
      const name = token.kind === 'ident' ? token.text : token.kind === 'stringType' ? 'string' : token.kind;
      return { kind: 'typeName', id: freshId(), span: token.span, name };
    }
    this.error(token.span, 'expected-type', `expected a type, found '${this.describe(token)}'`);
    if (!this.check('eof')) this.advance();
    return { kind: 'typeName', id: freshId(), span: token.span, name: '<error>' };
  }

  private parseFnType(): TypeNode {
    const start = this.advance();
    this.expect('(');
    const params: TypeNode[] = [];
    if (!this.check(')')) {
      while (!this.check(')') && !this.check('eof')) {
        const before = this.pos;
        params.push(this.parseType());
        if (this.eat(',')) {
          if (this.check(')')) break;
          continue;
        }
        if (this.pos === before) this.advance();
        break;
      }
    }
    const endParen = this.expect(')');
    let endSpan = endParen.span;
    let ret: TypeNode | null = null;
    if (this.eat('->')) {
      ret = this.parseType();
      endSpan = ret.span;
    }
    return {
      kind: 'typeFn',
      id: freshId(),
      span: mergeSpans(start.span, endSpan),
      params,
      ret,
    };
  }

  private exprStmt(expr: Expr): ExprStmt {
    return { kind: 'exprStmt', id: freshId(), span: expr.span, expr };
  }

  private errorExpr(span: Span): ErrorExpr {
    return { kind: 'error', id: freshId(), span };
  }

  private expectIdent(): Ident {
    const token = this.peek();
    if (token.kind !== 'ident') {
      this.error(token.span, 'expected-name', `expected a name, found '${this.describe(token)}'`);
      return ident(token.span, '<error>');
    }
    this.advance();
    return ident(token.span, token.text);
  }

  private peek(): Token {
    return this.tokens[this.pos] ?? this.tokens[this.tokens.length - 1]!;
  }

  private lookahead(offset: number): Token {
    return this.tokens[this.pos + offset] ?? this.peek();
  }

  private check(kind: TokenKind): boolean {
    return this.peek().kind === kind;
  }

  private eat(kind: TokenKind): boolean {
    if (!this.check(kind)) return false;
    this.advance();
    return true;
  }

  private advance(): Token {
    const token = this.peek();
    if (this.pos < this.tokens.length) this.pos += 1;
    return token;
  }

  private expect(kind: TokenKind): Token {
    const token = this.peek();
    if (token.kind !== kind) {
      const previous = this.tokens[this.pos - 1];
      // A missing `;` is reported where it belongs, not at the start of the next line.
      const span =
        kind === ';' && previous !== undefined && token.span.startLine > previous.span.endLine
          ? pointAfter(previous.span)
          : token.span;
      this.error(span, 'expected-token', `expected '${kind}', found '${this.describe(token)}'`);
      return token;
    }
    return this.advance();
  }

  // Panic mode: after the first error, later errors are dropped until the parser has skipped
  // to a statement or item boundary. Without this one typo produces a page of follow-on errors.
  // Errors on an invalid token are dropped as well, because the lexer already reported it.
  private error(span: Span, code: string, message: string, hint?: string): void {
    if (this.panicking) return;
    this.panicking = true;
    if (this.peek().kind === 'invalid') return;
    if (this.check('eof') && this.tokens[this.pos - 1]?.kind === 'invalid') return;
    this.diagnostics.error(span, code, message, hint);
  }

  // At the end of the file there is nothing left to recover, so panic mode stays on and the
  // unclosed blocks around the first error are not reported again.
  private syncStatement(): void {
    if (!this.panicking || this.check('eof')) return;
    this.panicking = false;
    const previous = this.tokens[this.pos - 1];
    if (previous?.kind === ';' || previous?.kind === '}' || this.check('}')) return;
    let depth = 0;
    while (!this.check('eof')) {
      const token = this.peek();
      if (depth === 0) {
        if (token.kind === ';') {
          this.advance();
          return;
        }
        if (token.kind === '}') return;
        const last = this.tokens[this.pos - 1];
        if (STATEMENT_START.has(token.kind) && last !== undefined && token.span.startLine > last.span.endLine) return;
      }
      if (token.kind === '{' || token.kind === '(' || token.kind === '[') depth += 1;
      else if (token.kind === '}' || token.kind === ')' || token.kind === ']') depth = Math.max(0, depth - 1);
      this.advance();
    }
    this.panicking = true;
  }

  private syncItem(): void {
    if (!this.panicking || this.check('eof')) return;
    this.panicking = false;
    let depth = 0;
    while (!this.check('eof')) {
      const kind = this.peek().kind;
      if (depth === 0 && (kind === 'fn' || kind === 'struct' || kind === 'enum')) return;
      if (kind === '{') depth += 1;
      else if (kind === '}') depth = Math.max(0, depth - 1);
      this.advance();
    }
  }

  private describe(token: Token): string {
    if (token.kind === 'eof') return 'end of file';
    if (token.kind === 'stringType') return 'string';
    if (token.text) return token.text;
    return token.kind;
  }
}

function infixPrec(kind: TokenKind): number {
  switch (kind) {
    case '||':
      return 1;
    case '&&':
      return 2;
    case '==':
    case '!=':
    case '<':
    case '>':
    case '<=':
    case '>=':
      return 3;
    case '|':
      return 4;
    case '^':
      return 5;
    case '&':
      return 6;
    case '<<':
    case '>>':
    case '>>>':
      return 7;
    case '+':
    case '-':
      return 8;
    case '*':
    case '/':
    case '%':
      return 9;
    case 'as':
      return 10;
    default:
      return -1;
  }
}

function ifCanBeExpr(stmt: IfStmt): boolean {
  if (stmt.else === null) return false;
  if (stmt.else.kind === 'ifStmt') return ifCanBeExpr(stmt.else);
  return true;
}

function ifToExpr(stmt: IfStmt): IfExpr {
  if (stmt.else === null) {
    throw new Error('if statement has no else');
  }
  const elseBranch = stmt.else.kind === 'ifStmt' ? ifToExpr(stmt.else) : stmt.else;
  return {
    kind: 'ifExpr',
    id: stmt.id,
    span: stmt.span,
    cond: stmt.cond,
    then: stmt.then,
    else: elseBranch,
  };
}
