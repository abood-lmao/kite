export { check, compile, type CompileResult } from './compile.js';
export type { Diagnostic } from './diagnostic.js';
export { formatSource } from './fmt.js';
export { formatF64, readString, runModule, type RunResult } from './run.js';
export { VERSION } from './version.js';
export { disassemble } from './wasm/disasm.js';
export { hexDump } from './wasm/hex.js';
