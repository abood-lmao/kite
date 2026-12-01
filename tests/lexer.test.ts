import { describe, expect, it } from 'vitest';
import { Diagnostics } from '../src/diagnostic.js';
import { lex } from '../src/lexer.js';
import type { Comment } from '../src/token.js';

function tokens(source: string) {
  const diagnostics = new Diagnostics();
  const result = lex(source, 'test.kite', diagnostics);
  return { tokens: result, diagnostics: diagnostics.items };
}

function kinds(source: string): string[] {
  return tokens(source).tokens.map((token) => token.kind);
}

describe('lexer', () => {
  it('separates keywords, identifiers, and type names', () => {
    expect(kinds('fn let var while for in match struct enum as foo _bar string i64')).toEqual([
      'fn',
      'let',
      'var',
      'while',
      'for',
      'in',
      'match',
      'struct',
      'enum',
      'as',
      'ident',
      'ident',
      'stringType',
      'i64',
      'eof',
    ]);
  });

  it('prefers the longest operator', () => {
    expect(kinds('a >>> b >> c > d >= e => f -> g .. h . i')).toEqual([
      'ident', '>>>', 'ident', '>>', 'ident', '>', 'ident', '>=', 'ident', '=>', 'ident', '->', 'ident', '..',
      'ident', '.', 'ident', 'eof',
    ]);
  });

  it('reads a range as two integers, not a float', () => {
    const { tokens: result } = tokens('0..10');
    expect(result.map((token) => token.kind)).toEqual(['int', '..', 'int', 'eof']);
    expect(result[2]?.intValue).toBe(10n);
  });

  it('reads integer literals in every base with suffixes and separators', () => {
    const { tokens: result, diagnostics } = tokens('1_000 0xff 0b1010 42i64 7f64');
    expect(diagnostics).toEqual([]);
    expect(result.slice(0, 5).map((token) => [token.intValue, token.intSuffix])).toEqual([
      [1000n, undefined],
      [255n, undefined],
      [10n, undefined],
      [42n, 'i64'],
      [7n, 'f64'],
    ]);
  });

  it('reads float literals', () => {
    const { tokens: result } = tokens('1.5 .25 2e3 1.5e-2 3.0f64');
    expect(result.slice(0, 5).map((token) => [token.kind, token.floatValue])).toEqual([
      ['float', 1.5],
      ['float', 0.25],
      ['float', 2000],
      ['float', 0.015],
      ['float', 3],
    ]);
  });

  it('decodes string escapes', () => {
    const { tokens: result, diagnostics } = tokens('"a\\n\\t\\"\\\\\\0\\u{1F680}"');
    expect(diagnostics).toEqual([]);
    expect(result[0]?.stringValue).toBe('a\n\t"\\\0\u{1F680}');
  });

  it('normalizes CRLF inside strings and counts lines', () => {
    const { tokens: result } = tokens('"a\r\nb"\r\nx');
    expect(result[0]?.stringValue).toBe('a\nb');
    expect(result[1]?.span.startLine).toBe(3);
  });

  it('tracks line and column of each token', () => {
    const { tokens: result } = tokens('fn main() {\n  let x = 1;\n}');
    const x = result.find((token) => token.text === 'x');
    expect(x?.span).toMatchObject({ startLine: 2, startCol: 7, endLine: 2, endCol: 8 });
  });

  it('skips comments and hands them to the caller when asked', () => {
    const comments: Comment[] = [];
    const result = lex('// one\nlet /* two */ x', 'test.kite', new Diagnostics(), comments);
    expect(result.map((token) => token.kind)).toEqual(['let', 'ident', 'eof']);
    expect(comments.map((comment) => comment.text)).toEqual(['// one', '/* two */']);
  });

  it('reports bad input and keeps going', () => {
    const { tokens: result, diagnostics } = tokens('0x 1 @ "\\q" 2 /* open');
    expect(diagnostics.map((item) => item.code)).toEqual([
      'bad-number',
      'bad-token',
      'bad-escape',
      'unterminated-comment',
    ]);
    expect(result.map((token) => token.kind)).toEqual(['invalid', 'int', 'invalid', 'invalid', 'int', 'eof']);
  });

  it('rejects unknown suffixes and out-of-range floats', () => {
    expect(tokens('5u8').diagnostics.map((item) => item.code)).toEqual(['bad-number']);
    expect(tokens('1e999').diagnostics.map((item) => item.code)).toEqual(['bad-number']);
  });
});
