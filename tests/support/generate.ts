import { Random } from './random.js';

// Generates random, well-typed kite programs that exercise integer and float arithmetic,
// comparisons, casts, control flow, locals, and calls. Every binary expression is fully
// parenthesized so the generator does not depend on the precedence table it is testing.

type Ty = 'i32' | 'i64' | 'f64' | 'bool';

interface Var {
  name: string;
  type: Ty;
  mutable: boolean;
}

interface Helper {
  name: string;
  params: Ty[];
  ret: Ty;
}

const INT_OPS = ['+', '-', '*', '/', '%', '&', '|', '^', '<<', '>>', '>>>'];
const FLOAT_OPS = ['+', '-', '*', '/'];
const COMPARE_OPS = ['==', '!=', '<', '<=', '>', '>='];
const NUMERIC: Ty[] = ['i32', 'i64', 'f64'];
const ALL: Ty[] = ['i32', 'i64', 'f64', 'bool'];

const I32_EDGES = ['0', '1', '-1', '2', '7', '31', '32', '100', '2147483647', '-2147483648', '65535'];
const I64_EDGES = ['0i64', '1i64', '-1i64', '63i64', '64i64', '9223372036854775807i64', '(-9223372036854775807i64 - 1i64)'];
const F64_EDGES = ['0.0', '1.0', '-1.0', '0.5', '1.5', '0.1', '1e10', '-2.25', '3.0e-5', '255.75'];

export class ProgramGenerator {
  private counter = 0;
  private readonly helpers: Helper[] = [];

  constructor(private readonly random: Random) {}

  program(): string {
    const parts: string[] = [];
    const helperCount = this.random.int(0, 3);
    for (let i = 0; i < helperCount; i += 1) parts.push(this.helper());
    parts.push(this.main());
    return `${parts.join('\n\n')}\n`;
  }

  private fresh(prefix: string): string {
    this.counter += 1;
    return `${prefix}${this.counter}`;
  }

  private helper(): string {
    const name = this.fresh('h');
    const params = Array.from({ length: this.random.int(0, 3) }, () => this.random.pick(ALL));
    const ret = this.random.pick(ALL);
    const scope: Var[] = params.map((type, index) => ({ name: `p${index}`, type, mutable: false }));
    const lines: string[] = [];
    this.statements(lines, scope, 1, this.random.int(0, 4));
    const signature = params.map((type, index) => `p${index}: ${type}`).join(', ');
    const body = `${lines.join('\n')}${lines.length ? '\n' : ''}  ${this.expr(ret, scope, 3)}`;
    // Registered after the body is generated, so helpers only call earlier helpers and the
    // call graph has no cycles.
    this.helpers.push({ name, params, ret });
    return `fn ${name}(${signature}) -> ${ret} {\n${body}\n}`;
  }

  private main(): string {
    const scope: Var[] = [];
    const lines: string[] = [];
    this.statements(lines, scope, 1, this.random.int(2, 7));
    for (const variable of scope) lines.push(`  ${this.printer(variable.type)}(${variable.name});`, '  print(" ");');
    const count = this.random.int(1, 4);
    for (let i = 0; i < count; i += 1) {
      const type = this.random.pick(ALL);
      lines.push(`  ${this.printer(type)}(${this.expr(type, scope, 4)});`, '  print(" ");');
    }
    return `fn main() {\n${lines.join('\n')}\n}`;
  }

  private printer(type: Ty): string {
    return type === 'bool' ? 'print_bool' : `print_${type}`;
  }

  private statements(lines: string[], scope: Var[], depth: number, count: number): void {
    const pad = '  '.repeat(depth);
    for (let i = 0; i < count; i += 1) {
      const roll = this.random.next();
      const mutables = scope.filter((variable) => variable.mutable);
      if (roll < 0.45 || scope.length === 0 || (roll >= 0.9 && depth >= 3)) {
        const type = this.random.pick(ALL);
        const name = this.fresh('v');
        const mutable = this.random.chance(0.5);
        lines.push(`${pad}${mutable ? 'var' : 'let'} ${name}: ${type} = ${this.expr(type, scope, 3)};`);
        scope.push({ name, type, mutable });
      } else if (roll < 0.65 && mutables.length > 0) {
        const target = this.random.pick(mutables);
        lines.push(`${pad}${target.name} = ${this.expr(target.type, scope, 3)};`);
      } else if (roll < 0.8 && mutables.length > 0 && depth < 3) {
        const target = this.random.pick(mutables);
        const counter = this.fresh('k');
        const inner: Var[] = [...scope, { name: counter, type: 'i32', mutable: false }];
        const bound = this.random.int(0, 6);
        lines.push(`${pad}for ${counter} in 0..${bound} {`);
        lines.push(`${pad}  ${target.name} = ${this.expr(target.type, inner, 3)};`);
        lines.push(`${pad}}`);
      } else if (roll < 0.9 && mutables.length > 0 && depth < 3) {
        const target = this.random.pick(mutables);
        const counter = this.fresh('w');
        const bound = this.random.int(0, 6);
        lines.push(`${pad}var ${counter} = 0;`);
        lines.push(`${pad}while ${counter} < ${bound} {`);
        lines.push(`${pad}  ${counter} = ${counter} + 1;`);
        const inner: Var[] = [...scope, { name: counter, type: 'i32', mutable: false }];
        if (this.random.chance(0.3)) lines.push(`${pad}  if ${this.expr('bool', inner, 2)} {\n${pad}    continue;\n${pad}  }`);
        lines.push(`${pad}  ${target.name} = ${this.expr(target.type, inner, 3)};`);
        if (this.random.chance(0.2)) lines.push(`${pad}  if ${this.expr('bool', inner, 2)} {\n${pad}    break;\n${pad}  }`);
        lines.push(`${pad}}`);
      } else {
        const cond = this.expr('bool', scope, 3);
        lines.push(`${pad}if ${cond} {`);
        this.statements(lines, [...scope], depth + 1, this.random.int(0, 2));
        lines.push(`${pad}} else {`);
        this.statements(lines, [...scope], depth + 1, this.random.int(0, 2));
        lines.push(`${pad}}`);
      }
    }
  }

  expr(type: Ty, scope: readonly Var[], depth: number): string {
    const candidates = scope.filter((variable) => variable.type === type);
    if (depth <= 0 || this.random.chance(0.15)) {
      if (candidates.length > 0 && this.random.chance(0.6)) return this.random.pick(candidates).name;
      return this.literal(type);
    }
    const roll = this.random.next();
    if (roll < 0.1 && candidates.length > 0) return this.random.pick(candidates).name;
    if (roll < 0.15) {
      const callable = this.helpers.filter((helper) => helper.ret === type);
      if (callable.length > 0) {
        const helper = this.random.pick(callable);
        return `${helper.name}(${helper.params.map((param) => this.expr(param, scope, depth - 1)).join(', ')})`;
      }
    }
    if (roll < 0.25) {
      return `(if ${this.expr('bool', scope, depth - 1)} { ${this.expr(type, scope, depth - 1)} } else { ${this.expr(type, scope, depth - 1)} })`;
    }
    if (type === 'bool') return this.boolExpr(scope, depth);
    if (roll < 0.35) {
      const from = this.random.pick(NUMERIC.filter((other) => other !== type || this.random.chance(0.2)));
      return `(${this.expr(from, scope, depth - 1)} as ${type})`;
    }
    if (roll < 0.42) {
      // Negated literals fold into one constant, and 2147483648 is not a valid i32.
      const operand = this.expr(type, scope, depth - 1);
      return operand === '-2147483648' ? operand : `(-(${operand}))`;
    }
    if (roll < 0.45 && type !== 'f64') return `(~(${this.expr(type, scope, depth - 1)}))`;
    const op = this.random.pick(type === 'f64' ? FLOAT_OPS : INT_OPS);
    return `(${this.expr(type, scope, depth - 1)} ${op} ${this.expr(type, scope, depth - 1)})`;
  }

  private boolExpr(scope: readonly Var[], depth: number): string {
    const roll = this.random.next();
    if (roll < 0.5) {
      const type = this.random.pick(NUMERIC);
      return `(${this.expr(type, scope, depth - 1)} ${this.random.pick(COMPARE_OPS)} ${this.expr(type, scope, depth - 1)})`;
    }
    if (roll < 0.65) return `(!${this.expr('bool', scope, depth - 1)})`;
    if (roll < 0.8) return `(${this.expr('bool', scope, depth - 1)} == ${this.expr('bool', scope, depth - 1)})`;
    return `(${this.expr('bool', scope, depth - 1)} ${this.random.pick(['&&', '||'])} ${this.expr('bool', scope, depth - 1)})`;
  }

  private literal(type: Ty): string {
    switch (type) {
      case 'bool':
        return this.random.pick(['true', 'false']);
      case 'i32':
        return this.random.chance(0.4) ? this.random.pick(I32_EDGES) : String(this.random.int(-1000, 1000));
      case 'i64':
        return this.random.chance(0.4) ? this.random.pick(I64_EDGES) : `${this.random.int(-100000, 100000)}i64`;
      case 'f64':
        return this.random.chance(0.5) ? this.random.pick(F64_EDGES) : `${this.random.int(-500, 500)}.${this.random.int(0, 99)}`;
    }
  }
}

export function generateProgram(seed: number): string {
  return new ProgramGenerator(new Random(seed)).program();
}
