import { StreamLanguage, type StringStream } from '@codemirror/language';

const KEYWORDS = new Set([
  'fn', 'let', 'var', 'if', 'else', 'while', 'for', 'in', 'return', 'break', 'continue', 'match', 'struct', 'enum', 'as',
]);
const TYPES = new Set(['i32', 'i64', 'f64', 'bool', 'string']);
const NUMBER = /^(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|(?:\d[\d_]*)?\.?\d[\d_]*(?:[eE][+-]?\d+)?)(?:i32|i64|f64)?/;
const OPERATOR = /^(?:=>|->|\.\.|==|!=|<=|>=|&&|\|\||>>>|<<|>>|[-+*/%=<>!&|^~])/;

interface State {
  inComment: boolean;
}

function blockComment(stream: StringStream, state: State): string {
  if (stream.skipTo('*/')) {
    stream.match('*/');
    state.inComment = false;
  } else {
    stream.skipToEnd();
  }
  return 'comment';
}

export const kite = StreamLanguage.define<State>({
  name: 'kite',
  startState: () => ({ inComment: false }),
  copyState: (state) => ({ ...state }),
  token(stream, state) {
    if (state.inComment) return blockComment(stream, state);
    if (stream.eatSpace()) return null;
    if (stream.match('//')) {
      stream.skipToEnd();
      return 'comment';
    }
    if (stream.match('/*')) {
      state.inComment = true;
      return blockComment(stream, state);
    }
    if (stream.match(/^"(?:[^"\\]|\\.)*"?/)) return 'string';
    if (stream.match(NUMBER)) return 'number';
    if (stream.match(/^[A-Za-z_][A-Za-z0-9_]*/)) {
      const word = stream.current();
      if (KEYWORDS.has(word)) return 'keyword';
      if (word === 'true' || word === 'false') return 'bool';
      if (TYPES.has(word) || /^[A-Z]/.test(word)) return 'typeName';
      return 'variableName';
    }
    if (stream.match(OPERATOR)) return 'operator';
    stream.next();
    return null;
  },
  languageData: {
    commentTokens: { line: '//', block: { open: '/*', close: '*/' } },
    closeBrackets: { brackets: ['(', '[', '{', '"'] },
  },
});
