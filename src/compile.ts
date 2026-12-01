import type { Program } from './ast.js';
import type { Diagnostic } from './diagnostic.js';
import { Diagnostics } from './diagnostic.js';
import { lex } from './lexer.js';
import { parse } from './parser.js';
import { resolve, type ResolveResult } from './resolve.js';
import { PRELUDE_FILE, PRELUDE_SOURCE } from './stdlib/prelude.js';
import { typecheck, type TypecheckResult } from './typecheck.js';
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

export interface CheckSuccess {
  ok: true;
  diagnostics: Diagnostic[];
  diagnosticsText: string;
}

export interface Analysis {
  program: Program;
  resolved: ResolveResult;
  typed: TypecheckResult;
}

export type AnalyzeResult = ({ ok: true } & Analysis) | CompileFailure;

export function analyze(source: string, filename = 'input.kite'): AnalyzeResult {
  const diagnostics = new Diagnostics();
  diagnostics.addFile(filename, source);
  diagnostics.addFile(PRELUDE_FILE, PRELUDE_SOURCE);
  const program = parse(lex(source, filename, diagnostics), diagnostics);
  if (diagnostics.hasErrors()) return failure(diagnostics);
  const resolved = resolve(program, diagnostics);
  const typed = typecheck(program, resolved, diagnostics);
  if (diagnostics.hasErrors()) return failure(diagnostics);
  return { ok: true, program, resolved, typed };
}

export function check(source: string, filename = 'input.kite'): CheckSuccess | CompileFailure {
  const analysis = analyze(source, filename);
  if (!analysis.ok) return analysis;
  return { ok: true, diagnostics: [], diagnosticsText: '' };
}

export function compile(source: string, filename = 'input.kite'): CompileResult {
  const analysis = analyze(source, filename);
  if (!analysis.ok) return analysis;
  const wasm = emitWasm(analysis.resolved, analysis.typed);
  return {
    ok: true,
    diagnostics: [],
    diagnosticsText: '',
    wasm,
    disassembly: disassemble(wasm),
  };
}

function failure(diagnostics: Diagnostics): CompileFailure {
  return { ok: false, diagnostics: diagnostics.items, diagnosticsText: diagnostics.render() };
}
