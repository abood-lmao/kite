import type { Diagnostic } from './diagnostic.js';
import { Diagnostics } from './diagnostic.js';
import { lex } from './lexer.js';
import { parse } from './parser.js';
import { resolve } from './resolve.js';
import { PRELUDE_FILE, PRELUDE_SOURCE } from './stdlib/prelude.js';
import { typecheck } from './typecheck.js';
import { disassemble } from './wasm/disasm.js';
import { emitWasm } from './wasm/emit.js';
import type { WasmBytes } from './wasm/module.js';

export interface CompileSuccess {
  ok: true;
  diagnostics: Diagnostic[];
  diagnosticsText: string;
  wasm: WasmBytes;
  disassembly: string;
}

export interface CompileFailure {
  ok: false;
  diagnostics: Diagnostic[];
  diagnosticsText: string;
}

export type CompileResult = CompileSuccess | CompileFailure;

export function check(source: string, filename = 'input.kite'): CompileFailure | { ok: true; diagnostics: Diagnostic[]; diagnosticsText: string } {
  const front = frontend(source, filename);
  if (!front.ok) return { ok: false, diagnostics: front.diagnostics.items, diagnosticsText: front.diagnostics.render() };
  return { ok: true, diagnostics: [], diagnosticsText: '' };
}

export function compile(source: string, filename = 'input.kite'): CompileResult {
  const front = frontend(source, filename);
  if (!front.ok) return { ok: false, diagnostics: front.diagnostics.items, diagnosticsText: front.diagnostics.render() };
  const wasm = emitWasm(front.resolved, front.typed);
  return {
    ok: true,
    diagnostics: [],
    diagnosticsText: '',
    wasm,
    disassembly: disassemble(wasm),
  };
}

function frontend(source: string, filename: string) {
  const diagnostics = new Diagnostics();
  diagnostics.addFile(filename, source);
  diagnostics.addFile(PRELUDE_FILE, PRELUDE_SOURCE);
  const program = parse(lex(source, filename, diagnostics), diagnostics);
  if (diagnostics.hasErrors()) return { ok: false as const, diagnostics };
  const resolved = resolve(program, diagnostics);
  const typed = typecheck(program, resolved, diagnostics);
  if (diagnostics.hasErrors()) return { ok: false as const, diagnostics };
  return { ok: true as const, diagnostics, resolved, typed };
}
