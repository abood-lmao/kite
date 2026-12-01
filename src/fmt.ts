import type {
  Block,
  EnumDecl,
  Expr,
  FnDecl,
  IfExpr,
  IfStmt,
  Item,
  Program,
  Stmt,
  StructDecl,
  TypeNode,
} from './ast.js';
import { Diagnostics } from './diagnostic.js';
import { lex } from './lexer.js';
import { parse } from './parser.js';
import type { BinaryOp } from './ast.js';

export interface FormatResult {
  ok: boolean;
  text?: string;
  diagnosticsText: string;
}

export function formatSource(source: string, filename = 'input.kite'): FormatResult {
  const diagnostics = new Diagnostics();
  diagnostics.addFile(filename, source);
  const program = parse(lex(source, filename, diagnostics), diagnostics);
  if (diagnostics.hasErrors()) return { ok: false, diagnosticsText: diagnostics.render() };
  return { ok: true, text: `${printProgram(program)}\n`, diagnosticsText: '' };
}

export function printProgram(program: Program): string {
  return program.items.map(printItem).join('\n\n');
}

function printItem(item: Item): string {
  if (item.kind === 'fn') return printFn(item);
  if (item.kind === 'struct') return printStruct(item);
  return printEnum(item);
}

function printFn(fn: FnDecl): string {
  const params = fn.params.map((param) => `${param.name.name}: ${printType(param.type)}`).join(', ');
  const ret = fn.ret ? ` -> ${printType(fn.ret)}` : '';
  return `fn ${fn.name.name}(${params})${ret} ${printBlock(fn.body, 0)}`;
}

function printStruct(decl: StructDecl): string {
  if (decl.fields.length === 0) return `struct ${decl.name.name} {}`;
  const fields = decl.fields.map((field) => `  ${field.name.name}: ${printType(field.type)},`).join('\n');
  return `struct ${decl.name.name} {\n${fields}\n}`;
}

function printEnum(decl: EnumDecl): string {
  const variants = decl.variants
    .map((variant) => {
      const payload = variant.payloads.length === 0 ? '' : `(${variant.payloads.map(printType).join(', ')})`;
      return `  ${variant.name.name}${payload},`;
    })
    .join('\n');
  return `enum ${decl.name.name} {\n${variants}\n}`;
}

function printType(type: TypeNode): string {
  if (type.kind === 'typeName') return type.name;
  if (type.kind === 'typeArray') return `${printType(type.elem)}[]`;
  const params = type.params.map(printType).join(', ');
  return type.ret ? `fn(${params}) -> ${printType(type.ret)}` : `fn(${params})`;
}

function printBlock(block: Block, indent: number): string {
  const pad = '  '.repeat(indent);
  const inner = '  '.repeat(indent + 1);
  const lines: string[] = [];
  for (const stmt of block.stmts) lines.push(inner + printStmt(stmt, indent + 1));
  if (block.tail) lines.push(inner + printExpr(block.tail, indent + 1, 0));
  if (lines.length === 0) return '{}';
  return `{\n${lines.join('\n')}\n${pad}}`;
}

function printStmt(stmt: Stmt, indent: number): string {
  switch (stmt.kind) {
    case 'let':
    case 'var': {
      const annotation = stmt.type ? `: ${printType(stmt.type)}` : '';
      return `${stmt.kind} ${stmt.name.name}${annotation} = ${printExpr(stmt.init, indent, 0)};`;
    }
    case 'return':
      return stmt.value ? `return ${printExpr(stmt.value, indent, 0)};` : 'return;';
    case 'break':
      return 'break;';
    case 'continue':
      return 'continue;';
    case 'while':
      return `while ${printExpr(stmt.cond, indent, 0)} ${printBlock(stmt.body, indent)}`;
    case 'for': {
      const range = stmt.rangeEnd ? `${printExpr(stmt.iter, indent, 0)}..${printExpr(stmt.rangeEnd, indent, 0)}` : printExpr(stmt.iter, indent, 0);
      return `for ${stmt.name.name} in ${range} ${printBlock(stmt.body, indent)}`;
    }
    case 'ifStmt':
      return printIf(stmt.cond, stmt.then, stmt.else, indent, false);
    case 'assign':
      return `${printExpr(stmt.target, indent, 0)} = ${printExpr(stmt.value, indent, 0)};`;
    case 'exprStmt':
      return `${printExpr(stmt.expr, indent, 0)};`;
  }
}

function printIf(
  cond: Expr,
  then: Block,
  elseBranch: Block | IfStmt | IfExpr | null,
  indent: number,
  asExpr: boolean,
): string {
  let text = `if ${printExpr(cond, indent, 0)} ${printBlock(then, indent)}`;
  if (elseBranch?.kind === 'block') text += ` else ${printBlock(elseBranch, indent)}`;
  else if (elseBranch) text += ` else ${printIf(elseBranch.cond, elseBranch.then, elseBranch.else, indent, elseBranch.kind === 'ifExpr')}`;
  if (asExpr) return text;
  return text;
}

function printExpr(expr: Expr, indent: number, parent: number): string {
  switch (expr.kind) {
    case 'int': {
      const suffix = expr.suffix ? expr.suffix : '';
      return `${expr.value.toString()}${suffix}`;
    }
    case 'float':
      return Number.isInteger(expr.value) ? `${expr.value}.0` : String(expr.value);
    case 'string':
      return JSON.stringify(expr.value);
    case 'bool':
      return expr.value ? 'true' : 'false';
    case 'ident':
      return expr.name;
    case 'paren':
      return printExpr(expr.expr, indent, parent);
    case 'unary': {
      const inner = printExpr(expr.expr, indent, 11);
      const text = `${expr.op}${inner}`;
      return 11 < parent ? `(${text})` : text;
    }
    case 'binary': {
      const prec = binaryPrec(expr.op);
      const text = `${printExpr(expr.left, indent, prec)} ${expr.op} ${printExpr(expr.right, indent, prec + 1)}`;
      return prec < parent ? `(${text})` : text;
    }
    case 'call':
      return `${printExpr(expr.callee, indent, 12)}(${expr.args.map((arg) => printExpr(arg, indent, 0)).join(', ')})`;
    case 'index':
      return `${printExpr(expr.object, indent, 12)}[${printExpr(expr.index, indent, 0)}]`;
    case 'field':
      return `${printExpr(expr.object, indent, 12)}.${expr.name}`;
    case 'array':
      return `[${expr.elements.map((element) => printExpr(element, indent, 0)).join(', ')}]`;
    case 'struct': {
      const fields = expr.fields.map((field) => `${field.name}: ${printExpr(field.value, indent, 0)}`).join(', ');
      return `${expr.name} { ${fields} }`;
    }
    case 'variant': {
      const args = expr.args.length === 0 ? '' : `(${expr.args.map((arg) => printExpr(arg, indent, 0)).join(', ')})`;
      return `${expr.enumName}.${expr.variant}${args}`;
    }
    case 'ifExpr':
      return printIf(expr.cond, expr.then, expr.else, indent, true);
    case 'match': {
      const pad = '  '.repeat(indent + 1);
      const arms = expr.arms
        .map((arm) => {
          const pattern = arm.pattern.kind === 'wildcard'
            ? '_'
            : arm.pattern.bindings.length === 0
              ? arm.pattern.name
              : `${arm.pattern.name}(${arm.pattern.bindings.map((binding) => binding.name).join(', ')})`;
          return `${pad}${pattern} => ${printExpr(arm.body, indent + 1, 0)},`;
        })
        .join('\n');
      return `match ${printExpr(expr.scrutinee, indent, 0)} {\n${arms}\n${'  '.repeat(indent)}}`;
    }
    case 'blockExpr':
      return printBlock(expr.block, indent);
    case 'cast': {
      const text = `${printExpr(expr.expr, indent, 11)} as ${printType(expr.type)}`;
      return 10 < parent ? `(${text})` : text;
    }
    case 'error':
      return '()';
  }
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
    default:
      return 0;
  }
}
