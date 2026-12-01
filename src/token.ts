import type { Span } from './span.js';

export type TokenKind =
  | 'eof'
  | 'ident'
  | 'int'
  | 'float'
  | 'string'
  | 'fn'
  | 'let'
  | 'var'
  | 'if'
  | 'else'
  | 'while'
  | 'for'
  | 'in'
  | 'return'
  | 'break'
  | 'continue'
  | 'match'
  | 'struct'
  | 'enum'
  | 'true'
  | 'false'
  | 'as'
  | 'i32'
  | 'i64'
  | 'f64'
  | 'bool'
  | 'stringType'
  | '('
  | ')'
  | '{'
  | '}'
  | '['
  | ']'
  | ','
  | ';'
  | ':'
  | '.'
  | '..'
  | '=>'
  | '->'
  | '='
  | '=='
  | '!='
  | '<'
  | '>'
  | '<='
  | '>='
  | '+'
  | '-'
  | '*'
  | '/'
  | '%'
  | '&&'
  | '||'
  | '!'
  | '&'
  | '|'
  | '^'
  | '~'
  | '<<'
  | '>>'
  | '>>>'
  | 'invalid';

export type IntSuffix = 'i32' | 'i64' | 'f64';

export interface Token {
  kind: TokenKind;
  span: Span;
  text: string;
  intValue?: bigint;
  intSuffix?: IntSuffix;
  floatValue?: number;
  stringValue?: string;
}

export interface Comment {
  text: string;
  span: Span;
}

export const KEYWORDS: ReadonlyMap<string, TokenKind> = new Map([
  ['fn', 'fn'],
  ['let', 'let'],
  ['var', 'var'],
  ['if', 'if'],
  ['else', 'else'],
  ['while', 'while'],
  ['for', 'for'],
  ['in', 'in'],
  ['return', 'return'],
  ['break', 'break'],
  ['continue', 'continue'],
  ['match', 'match'],
  ['struct', 'struct'],
  ['enum', 'enum'],
  ['true', 'true'],
  ['false', 'false'],
  ['as', 'as'],
  ['i32', 'i32'],
  ['i64', 'i64'],
  ['f64', 'f64'],
  ['bool', 'bool'],
  ['string', 'stringType'],
]);
