export interface Span {
  file: string;
  start: number;
  end: number;
  startLine: number;
  startCol: number;
  endLine: number;
  endCol: number;
}

export function mergeSpans(a: Span, b: Span): Span {
  const start = a.start <= b.start ? a : b;
  const end = a.end >= b.end ? a : b;
  return {
    file: a.file,
    start: start.start,
    end: end.end,
    startLine: start.startLine,
    startCol: start.startCol,
    endLine: end.endLine,
    endCol: end.endCol,
  };
}

export function dummySpan(file = '<unknown>'): Span {
  return {
    file,
    start: 0,
    end: 0,
    startLine: 1,
    startCol: 1,
    endLine: 1,
    endCol: 1,
  };
}
