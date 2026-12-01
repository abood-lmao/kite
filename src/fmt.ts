import type {
  BinaryOp,
  Block,
  EnumDecl,
  Expr,
  FnDecl,
  IfExpr,
  IfStmt,
  Item,
  MatchArm,
  Pattern,
  Program,
  Stmt,
  StructDecl,
  TypeNode,
} from './ast.js';
import { Diagnostics } from './diagnostic.js';
import { lex } from './lexer.js';
import { parse } from './parser.js';
import type { Span } from './span.js';
import type { Comment } from './token.js';

export interface FormatResult {
  ok: boolean;
  text?: string;
  diagnosticsText: string;
}

export function formatSource(source: string, filename = 'input.kite'): FormatResult {
  const diagnostics = new Diagnostics();
  diagnostics.addFile(filename, source);
  const comments: Comment[] = [];
  const program = parse(lex(source, filename, diagnostics, comments), diagnostics);
  if (diagnostics.hasErrors()) return { ok: false, diagnosticsText: diagnostics.render() };
  return { ok: true, text: new Printer(comments).program(program), diagnosticsText: '' };
}

const LEFTMOST = 1;
const NO_STRUCT = 2;
const POSTFIX = 12;
const UNARY = 11;
const CAST = 10;

class Printer {
  private next = 0;

  constructor(private readonly comments: readonly Comment[]) {}

  program(program: Program): string {
    const out: string[] = [];
    this.list(out, program.items, 0, Number.POSITIVE_INFINITY, (item) => this.item(item), true);
    return out.length === 0 ? '' : `${out.join('\n')}\n`;
  }

  // Prints a sequence of nodes one per line, attaching each comment to the nearest node:
  // comments before a node stay above it, a comment on the line where a node ends stays on
  // that line, and comments after the last node stay before the closing delimiter.
  private list<T extends { span: Span }>(
    out: string[],
    nodes: readonly T[],
    indent: number,
    end: number,
    render: (node: T, index: number) => string,
    separateItems = false,
  ): void {
    const pad = '  '.repeat(indent);
    let previous: 'none' | 'node' | 'comment' = 'none';
    let previousEnd = 0;
    const gapBefore = (startLine: number): void => {
      if (previous === 'none') return;
      const forced = separateItems && previous === 'node';
      if (forced || startLine > previousEnd + 1) out.push('');
    };
    const emitComment = (comment: Comment): void => {
      gapBefore(comment.span.startLine);
      out.push(pad + comment.text);
      previous = 'comment';
      previousEnd = comment.span.endLine;
      this.next += 1;
    };
    nodes.forEach((node, index) => {
      for (let comment = this.peek(); comment && comment.span.start < node.span.start; comment = this.peek()) {
        emitComment(comment);
      }
      gapBefore(node.span.startLine);
      let text = render(node, index);
      const trailing = this.peek();
      if (
        trailing &&
        trailing.span.startLine === node.span.endLine &&
        trailing.span.start >= node.span.end &&
        trailing.span.start < end &&
        !trailing.text.includes('\n')
      ) {
        text += ` ${trailing.text}`;
        this.next += 1;
      }
      out.push(pad + text);
      previous = 'node';
      previousEnd = node.span.endLine;
    });
    for (let comment = this.peek(); comment && comment.span.start < end; comment = this.peek()) emitComment(comment);
  }

  private peek(): Comment | undefined {
    return this.comments[this.next];
  }

  private item(item: Item): string {
    if (item.kind === 'fn') return this.fn(item);
    if (item.kind === 'struct') return this.struct(item);
    return this.enum(item);
  }

  private fn(fn: FnDecl): string {
    const params = fn.params.map((param) => `${param.name.name}: ${printType(param.type)}`).join(', ');
    const ret = fn.ret ? ` -> ${printType(fn.ret)}` : '';
    return `fn ${fn.name.name}(${params})${ret} ${this.block(fn.body, 0)}`;
  }

  private struct(decl: StructDecl): string {
    const out: string[] = [];
    this.list(out, decl.fields, 1, decl.span.end, (field) => `${field.name.name}: ${printType(field.type)},`);
    if (out.length === 0) return `struct ${decl.name.name} {}`;
    return `struct ${decl.name.name} {\n${out.join('\n')}\n}`;
  }

  private enum(decl: EnumDecl): string {
    const out: string[] = [];
    this.list(out, decl.variants, 1, decl.span.end, (variant) => {
      const payload = variant.payloads.length === 0 ? '' : `(${variant.payloads.map(printType).join(', ')})`;
      return `${variant.name.name}${payload},`;
    });
    return `enum ${decl.name.name} {\n${out.join('\n')}\n}`;
  }

  private block(block: Block, indent: number): string {
    const nodes: (Stmt | Expr)[] = [...block.stmts];
    if (block.tail) nodes.push(block.tail);
    const out: string[] = [];
    const tailIndex = block.tail ? nodes.length - 1 : -1;
    const lastStmt = block.stmts.length - 1;
    this.list(out, nodes, indent + 1, block.span.end, (node, index) => {
      if (index === tailIndex) return this.expr(node as Expr, indent + 1, 0, LEFTMOST);
      return this.stmt(node as Stmt, indent + 1, index === lastStmt && !block.tail);
    });
    if (out.length === 0) return '{}';
    return `{\n${out.join('\n')}\n${'  '.repeat(indent)}}`;
  }

  private stmt(stmt: Stmt, indent: number, lastWithoutTail: boolean): string {
    switch (stmt.kind) {
      case 'let':
      case 'var': {
        const annotation = stmt.type ? `: ${printType(stmt.type)}` : '';
        return `${stmt.kind} ${stmt.name.name}${annotation} = ${this.expr(stmt.init, indent, 0, 0)};`;
      }
      case 'return':
        return stmt.value ? `return ${this.expr(stmt.value, indent, 0, 0)};` : 'return;';
      case 'break':
        return 'break;';
      case 'continue':
        return 'continue;';
      case 'while':
        return `while ${this.expr(stmt.cond, indent, 0, NO_STRUCT)} ${this.block(stmt.body, indent)}`;
      case 'for': {
        const iter = this.expr(stmt.iter, indent, 0, NO_STRUCT);
        const range = stmt.rangeEnd ? `${iter}..${this.expr(stmt.rangeEnd, indent, 0, NO_STRUCT)}` : iter;
        return `for ${stmt.name.name} in ${range} ${this.block(stmt.body, indent)}`;
      }
      case 'ifStmt':
        return this.ifChain(stmt, indent);
      case 'assign':
        return `${this.expr(stmt.target, indent, 0, LEFTMOST)} = ${this.expr(stmt.value, indent, 0, 0)};`;
      case 'exprStmt': {
        const text = this.expr(stmt.expr, indent, 0, LEFTMOST);
        return isBlockLike(stmt.expr) && !lastWithoutTail ? text : `${text};`;
      }
    }
  }

  private ifChain(node: IfStmt | IfExpr, indent: number): string {
    let text = `if ${this.expr(node.cond, indent, 0, NO_STRUCT)} ${this.block(node.then, indent)}`;
    const rest = node.else;
    if (rest?.kind === 'block') text += ` else ${this.block(rest, indent)}`;
    else if (rest) text += ` else ${this.ifChain(rest, indent)}`;
    return text;
  }

  private expr(expr: Expr, indent: number, parent: number, flags: number): string {
    switch (expr.kind) {
      case 'int':
      case 'float':
      case 'string':
        return expr.raw;
      case 'bool':
        return expr.value ? 'true' : 'false';
      case 'ident':
        return expr.name;
      case 'error':
        return '()';
      case 'paren':
        return this.expr(expr.expr, indent, parent, flags);
      case 'unary': {
        const operand = this.expr(expr.expr, indent, UNARY, flags & NO_STRUCT);
        // `--x` parses, but it reads like a decrement operator kite does not have.
        const text = expr.op === '-' && operand.startsWith('-') ? `-(${operand})` : `${expr.op}${operand}`;
        return UNARY < parent ? `(${text})` : text;
      }
      case 'binary': {
        const prec = binaryPrec(expr.op);
        const left = this.expr(expr.left, indent, prec, flags);
        const right = this.expr(expr.right, indent, prec + 1, flags & NO_STRUCT);
        const text = `${left} ${expr.op} ${right}`;
        return prec < parent ? `(${text})` : text;
      }
      case 'cast': {
        const text = `${this.expr(expr.expr, indent, UNARY, flags)} as ${printType(expr.type)}`;
        return CAST < parent ? `(${text})` : text;
      }
      case 'call':
        return `${this.expr(expr.callee, indent, POSTFIX, flags)}${this.sequence('(', ')', expr.args, expr.span, indent)}`;
      case 'index':
        return `${this.expr(expr.object, indent, POSTFIX, flags)}[${this.expr(expr.index, indent, 0, 0)}]`;
      case 'field':
        return `${this.expr(expr.object, indent, POSTFIX, flags)}.${expr.name}`;
      case 'array':
        return this.sequence('[', ']', expr.elements, expr.span, indent);
      case 'struct': {
        const text = this.structLiteral(expr, indent);
        return flags & NO_STRUCT ? `(${text})` : text;
      }
      case 'variant': {
        const name = `${expr.enumName}.${expr.variant}`;
        return expr.args.length === 0 ? name : `${name}${this.sequence('(', ')', expr.args, expr.span, indent)}`;
      }
      case 'ifExpr':
        return this.wrapBlockLike(this.ifChain(expr, indent), parent, flags);
      case 'match':
        return this.wrapBlockLike(this.match(expr, indent), parent, flags);
      case 'blockExpr':
        return this.wrapBlockLike(this.block(expr.block, indent), parent, flags);
    }
  }

  // `if`, `match`, and blocks end at their closing brace, so they need parentheses where the
  // parser would otherwise stop: at the start of a statement or before a postfix operator.
  private wrapBlockLike(text: string, parent: number, flags: number): string {
    if (parent === POSTFIX || (parent > 0 && flags & LEFTMOST)) return `(${text})`;
    return text;
  }

  private match(expr: Extract<Expr, { kind: 'match' }>, indent: number): string {
    const scrutinee = this.expr(expr.scrutinee, indent, 0, NO_STRUCT);
    const out: string[] = [];
    this.list(out, expr.arms, indent + 1, expr.span.end, (arm: MatchArm) => {
      const body = this.expr(arm.body, indent + 1, 0, 0);
      return `${printPattern(arm.pattern)} => ${body}${arm.body.kind === 'blockExpr' ? '' : ','}`;
    });
    if (out.length === 0) return `match ${scrutinee} {}`;
    return `match ${scrutinee} {\n${out.join('\n')}\n${'  '.repeat(indent)}}`;
  }

  private structLiteral(expr: Extract<Expr, { kind: 'struct' }>, indent: number): string {
    if (expr.fields.length === 0) return `${expr.name} {}`;
    if (expr.span.startLine === expr.span.endLine) {
      const fields = expr.fields.map((field) => `${field.name}: ${this.expr(field.value, indent, 0, 0)}`);
      return `${expr.name} { ${fields.join(', ')} }`;
    }
    const out: string[] = [];
    const nodes = expr.fields.map((field) => ({ field, span: mergeFieldSpan(field.nameSpan, field.value.span) }));
    this.list(out, nodes, indent + 1, expr.span.end, ({ field }) => `${field.name}: ${this.expr(field.value, indent + 1, 0, 0)},`);
    return `${expr.name} {\n${out.join('\n')}\n${'  '.repeat(indent)}}`;
  }

  // Short sequences stay on one line. A sequence the author already split across lines is
  // printed one element per line, which keeps long literal tables readable.
  private sequence(open: string, close: string, items: readonly Expr[], span: Span, indent: number): string {
    if (items.length === 0) return `${open}${close}`;
    if (span.startLine === span.endLine || !this.itemsOnSeparateLines(items, span)) {
      return `${open}${items.map((item) => this.expr(item, indent, 0, 0)).join(', ')}${close}`;
    }
    const out: string[] = [];
    this.list(out, items, indent + 1, span.end, (item) => `${this.expr(item, indent + 1, 0, 0)},`);
    return `${open}\n${out.join('\n')}\n${'  '.repeat(indent)}${close}`;
  }

  private itemsOnSeparateLines(items: readonly Expr[], span: Span): boolean {
    const first = items[0]!;
    return first.span.startLine > span.startLine;
  }
}

function mergeFieldSpan(name: Span, value: Span): Span {
  return { ...name, end: value.end, endLine: value.endLine, endCol: value.endCol };
}

function isBlockLike(expr: Expr): boolean {
  return expr.kind === 'ifExpr' || expr.kind === 'match' || expr.kind === 'blockExpr';
}

function printPattern(pattern: Pattern): string {
  if (pattern.kind === 'wildcard') return '_';
  if (pattern.bindings.length === 0) return pattern.name;
  return `${pattern.name}(${pattern.bindings.map((binding) => binding.name).join(', ')})`;
}

function printType(type: TypeNode): string {
  if (type.kind === 'typeName') return type.name;
  if (type.kind === 'typeArray') {
    const elem = printType(type.elem);
    return type.elem.kind === 'typeFn' && type.elem.ret ? `(${elem})[]` : `${elem}[]`;
  }
  const params = type.params.map(printType).join(', ');
  return type.ret ? `fn(${params}) -> ${printType(type.ret)}` : `fn(${params})`;
}

function binaryPrec(op: BinaryOp): number {
  switch (op) {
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
  }
}
