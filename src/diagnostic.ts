import type { Span } from './span.js';

export interface Diagnostic {
  severity: 'error';
  code: string;
  message: string;
  hint?: string;
  span: Span;
}

export class Diagnostics {
  readonly items: Diagnostic[] = [];
  private readonly files = new Map<string, string>();

  addFile(file: string, source: string): void {
    this.files.set(file, source);
  }

  error(span: Span, code: string, message: string, hint?: string): void {
    const item: Diagnostic = { severity: 'error', code, message, span };
    if (hint !== undefined) item.hint = hint;
    this.items.push(item);
  }

  hasErrors(): boolean {
    return this.items.length > 0;
  }

  source(file: string): string {
    return this.files.get(file) ?? '';
  }

  render(): string {
    return this.items.map((item) => renderDiagnostic(this.source(item.span.file), item)).join('\n\n');
  }
}

export function renderDiagnostic(source: string, diagnostic: Diagnostic): string {
  const { span } = diagnostic;
  const lines = source.split(/\r?\n/);
  const lineText = lines[span.startLine - 1] ?? '';
  const startCol = Math.max(1, span.startCol);
  let caretLen = Math.max(1, span.end - span.start);
  const available = Math.max(1, lineText.length - (startCol - 1));
  if (span.startLine !== span.endLine) caretLen = available;
  caretLen = Math.min(caretLen, available);
  const prefix = '  ';
  const caret = prefix + ' '.repeat(startCol - 1) + '^'.repeat(caretLen);
  const head = `${span.file}:${span.startLine}:${span.startCol}: error[${diagnostic.code}]: ${diagnostic.message}`;
  const body = `${prefix}${lineText}\n${caret}`;
  return diagnostic.hint ? `${head}\n${body}\nhint: ${diagnostic.hint}` : `${head}\n${body}`;
}
