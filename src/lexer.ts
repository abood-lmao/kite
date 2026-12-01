import { Diagnostics } from './diagnostic.js';
import type { Span } from './span.js';
import { KEYWORDS, type Comment, type IntSuffix, type Token, type TokenKind } from './token.js';

export function lex(source: string, file: string, diagnostics: Diagnostics, comments?: Comment[]): Token[] {
  const lexer = new Lexer(source, file, diagnostics, comments);
  return lexer.tokenize();
}

class Lexer {
  private index = 0;
  private line = 1;
  private col = 1;
  private readonly tokens: Token[] = [];

  constructor(
    private readonly source: string,
    private readonly file: string,
    private readonly diagnostics: Diagnostics,
    private readonly comments?: Comment[],
  ) {}

  tokenize(): Token[] {
    if (this.source.charCodeAt(0) === 0xfeff) this.bump();
    while (!this.eof()) this.scan();
    this.tokens.push(this.make('eof', this.mark(), this.mark(), ''));
    return this.tokens;
  }

  private eof(): boolean {
    return this.index >= this.source.length;
  }

  private peek(offset = 0): string {
    return this.source[this.index + offset] ?? '';
  }

  private mark(): { index: number; line: number; col: number } {
    return { index: this.index, line: this.line, col: this.col };
  }

  private bump(): string {
    const ch = this.source[this.index] ?? '';
    if (ch === '\r') {
      this.index += 1;
      if (this.peek() === '\n') this.index += 1;
      this.line += 1;
      this.col = 1;
      return '\n';
    }
    this.index += 1;
    if (ch === '\n') {
      this.line += 1;
      this.col = 1;
    } else {
      this.col += 1;
    }
    return ch;
  }

  private span(from: { index: number; line: number; col: number }, to = this.mark()): Span {
    return {
      file: this.file,
      start: from.index,
      end: to.index,
      startLine: from.line,
      startCol: from.col,
      endLine: to.line,
      endCol: to.col,
    };
  }

  private make(
    kind: TokenKind,
    from: { index: number; line: number; col: number },
    to: { index: number; line: number; col: number },
    text: string,
  ): Token {
    return { kind, span: this.span(from, to), text };
  }

  private emit(
    kind: TokenKind,
    from: { index: number; line: number; col: number },
    extra?: Partial<Token>,
  ): void {
    const to = this.mark();
    const token = this.make(kind, from, to, this.source.slice(from.index, to.index));
    Object.assign(token, extra);
    this.tokens.push(token);
  }

  private scan(): void {
    const ch = this.peek();
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      this.bump();
      return;
    }
    if (ch === '/' && this.peek(1) === '/') {
      this.lineComment();
      return;
    }
    if (ch === '/' && this.peek(1) === '*') {
      this.blockComment();
      return;
    }
    const start = this.mark();
    if (this.isIdentStart(ch)) {
      this.ident(start);
      return;
    }
    if (this.isDigit(ch) || (ch === '.' && this.isDigit(this.peek(1)))) {
      this.number(start);
      return;
    }
    if (ch === '"') {
      this.string(start);
      return;
    }
    this.symbol(start);
  }

  private lineComment(): void {
    const start = this.mark();
    while (!this.eof() && this.peek() !== '\n' && this.peek() !== '\r') this.bump();
    this.comments?.push({ text: this.source.slice(start.index, this.index).trimEnd(), span: this.span(start) });
  }

  private blockComment(): void {
    const start = this.mark();
    this.bump();
    this.bump();
    while (!this.eof() && !(this.peek() === '*' && this.peek(1) === '/')) this.bump();
    if (this.eof()) {
      this.diagnostics.error(this.span(start), 'unterminated-comment', 'unterminated block comment');
      return;
    }
    this.bump();
    this.bump();
    this.comments?.push({ text: this.source.slice(start.index, this.index).replace(/\r\n?/g, '\n'), span: this.span(start) });
  }

  private ident(start: { index: number; line: number; col: number }): void {
    while (this.isIdentContinue(this.peek())) this.bump();
    const text = this.source.slice(start.index, this.index);
    const keyword = KEYWORDS.get(text);
    this.emit(keyword ?? 'ident', start);
  }

  private number(start: { index: number; line: number; col: number }): void {
    if (this.peek() === '0' && (this.peek(1) === 'x' || this.peek(1) === 'X')) {
      this.bump();
      this.bump();
      const digits = this.readDigits(16);
      if (digits.length === 0) {
        this.diagnostics.error(this.span(start), 'bad-number', 'hexadecimal literal needs digits');
        this.emit('invalid', start);
        return;
      }
      this.finishInt(start, BigInt('0x' + digits));
      return;
    }
    if (this.peek() === '0' && (this.peek(1) === 'b' || this.peek(1) === 'B')) {
      this.bump();
      this.bump();
      const digits = this.readDigits(2);
      if (digits.length === 0) {
        this.diagnostics.error(this.span(start), 'bad-number', 'binary literal needs digits');
        this.emit('invalid', start);
        return;
      }
      this.finishInt(start, BigInt('0b' + digits));
      return;
    }

    let text = '';
    let isFloat = false;
    if (this.peek() === '.') {
      isFloat = true;
      text += this.bump();
      text += this.readDigits(10);
    } else {
      text += this.readDigits(10);
      if (this.peek() === '.' && this.peek(1) !== '.') {
        isFloat = true;
        text += this.bump();
        text += this.readDigits(10);
      }
    }
    if (this.peek() === 'e' || this.peek() === 'E') {
      isFloat = true;
      text += this.bump();
      if (this.peek() === '+' || this.peek() === '-') text += this.bump();
      const exp = this.readDigits(10);
      if (exp.length === 0) {
        this.diagnostics.error(this.span(start), 'bad-number', 'exponent needs digits');
        this.emit('invalid', start);
        return;
      }
      text += exp;
    }
    if (isFloat) {
      const value = Number(text);
      if (!Number.isFinite(value)) {
        this.diagnostics.error(this.span(start), 'bad-number', 'floating literal is out of range');
        this.emit('invalid', start);
        return;
      }
      const suffix = this.readSuffix(start, true);
      if (suffix === 'bad') return;
      this.emit('float', start, { floatValue: value });
      return;
    }
    this.finishInt(start, BigInt(text));
  }

  private finishInt(start: { index: number; line: number; col: number }, value: bigint): void {
    const suffix = this.readSuffix(start, false);
    if (suffix === 'bad') return;
    const extra: Partial<Token> = { intValue: value };
    if (suffix) extra.intSuffix = suffix;
    this.emit('int', start, extra);
  }

  private readSuffix(
    start: { index: number; line: number; col: number },
    float: boolean,
  ): IntSuffix | null | 'bad' {
    if (!this.isIdentStart(this.peek())) return null;
    const suffixStart = this.mark();
    while (this.isIdentContinue(this.peek())) this.bump();
    const text = this.source.slice(suffixStart.index, this.index);
    if (!float && (text === 'i32' || text === 'i64' || text === 'f64')) return text;
    if (float && text === 'f64') return null;
    this.diagnostics.error(this.span(start), 'bad-number', `invalid numeric suffix '${text}'`);
    this.emit('invalid', start);
    return 'bad';
  }

  private readDigits(base: number): string {
    let out = '';
    while (!this.eof()) {
      const ch = this.peek();
      if (ch === '_') {
        this.bump();
        continue;
      }
      if (!this.isDigitOf(ch, base)) break;
      out += this.bump();
    }
    return out;
  }

  private string(start: { index: number; line: number; col: number }): void {
    this.bump();
    let value = '';
    let valid = true;
    while (!this.eof() && this.peek() !== '"') {
      const escStart = this.mark();
      const ch = this.bump();
      if (ch === '\\') {
        if (this.eof()) break;
        const esc = this.bump();
        const mapped = this.escape(esc, escStart);
        if (mapped === null) valid = false;
        else value += mapped;
        continue;
      }
      value += ch === '\r' ? '' : ch;
    }
    if (this.peek() !== '"') {
      this.diagnostics.error(this.span(start), 'unterminated-string', 'unterminated string');
      this.emit('invalid', start, { stringValue: value });
      return;
    }
    this.bump();
    this.emit(valid ? 'string' : 'invalid', start, { stringValue: value });
  }

  private escape(esc: string, start: { index: number; line: number; col: number }): string | null {
    switch (esc) {
      case 'n':
        return '\n';
      case 'r':
        return '\r';
      case 't':
        return '\t';
      case '\\':
        return '\\';
      case '"':
        return '"';
      case '0':
        return '\0';
      case 'u': {
        if (this.peek() !== '{') {
          this.diagnostics.error(this.span(start), 'bad-escape', 'expected { after \\u');
          return null;
        }
        this.bump();
        let hex = '';
        while (this.isDigitOf(this.peek(), 16)) hex += this.bump();
        if (this.peek() !== '}' || hex.length === 0 || hex.length > 6) {
          this.diagnostics.error(this.span(start), 'bad-escape', 'invalid unicode escape');
          return null;
        }
        this.bump();
        const code = Number.parseInt(hex, 16);
        if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
          this.diagnostics.error(this.span(start), 'bad-escape', 'invalid unicode scalar');
          return null;
        }
        return String.fromCodePoint(code);
      }
      default:
        this.diagnostics.error(this.span(start), 'bad-escape', `unknown string escape '\\${esc}'`);
        return null;
    }
  }

  private symbol(start: { index: number; line: number; col: number }): void {
    const ch = this.bump();
    const next = this.peek();
    const two = ch + next;
    const three = two + this.peek(1);
    if (three === '>>>') {
      this.bump();
      this.bump();
      this.emit('>>>', start);
      return;
    }
    const twoKind = TWO.get(two);
    if (twoKind) {
      this.bump();
      this.emit(twoKind, start);
      return;
    }
    const one = ONE.get(ch);
    if (one) {
      this.emit(one, start);
      return;
    }
    this.diagnostics.error(this.span(start), 'bad-token', `unexpected character '${ch}'`);
    this.emit('invalid', start);
  }

  private isIdentStart(ch: string): boolean {
    return /[A-Za-z_]/.test(ch);
  }

  private isIdentContinue(ch: string): boolean {
    return /[A-Za-z0-9_]/.test(ch);
  }

  private isDigit(ch: string): boolean {
    return ch >= '0' && ch <= '9';
  }

  private isDigitOf(ch: string, base: number): boolean {
    const code = ch.codePointAt(0) ?? 0;
    if (base === 2) return ch === '0' || ch === '1';
    if (base === 10) return code >= 48 && code <= 57;
    return (code >= 48 && code <= 57) || (code >= 65 && code <= 70) || (code >= 97 && code <= 102);
  }
}

const TWO: ReadonlyMap<string, TokenKind> = new Map([
  ['==', '=='],
  ['!=', '!='],
  ['<=', '<='],
  ['>=', '>='],
  ['&&', '&&'],
  ['||', '||'],
  ['->', '->'],
  ['=>', '=>'],
  ['..', '..'],
  ['<<', '<<'],
  ['>>', '>>'],
]);

const ONE: ReadonlyMap<string, TokenKind> = new Map([
  ['(', '('],
  [')', ')'],
  ['{', '{'],
  ['}', '}'],
  ['[', '['],
  [']', ']'],
  [',', ','],
  [';', ';'],
  [':', ':'],
  ['.', '.'],
  ['=', '='],
  ['<', '<'],
  ['>', '>'],
  ['+', '+'],
  ['-', '-'],
  ['*', '*'],
  ['/', '/'],
  ['%', '%'],
  ['!', '!'],
  ['&', '&'],
  ['|', '|'],
  ['^', '^'],
  ['~', '~'],
]);
