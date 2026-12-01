import type { WasmBytes } from './wasm/module.js';

export interface RunResult {
  stdout: string;
  trap?: string;
  value?: number | bigint;
}

export function formatF64(value: number): string {
  if (Number.isNaN(value)) return 'nan';
  if (value === Infinity) return 'inf';
  if (value === -Infinity) return '-inf';
  if (Object.is(value, -0)) return '-0';
  return String(value);
}

export function readString(memory: WebAssembly.Memory, pointer: number): string {
  const view = new DataView(memory.buffer);
  const length = view.getInt32(pointer, true);
  const bytes = new Uint8Array(memory.buffer, pointer + 4, length);
  return new TextDecoder().decode(bytes);
}

export async function runModule(wasm: WasmBytes): Promise<RunResult> {
  let stdout = '';
  const memoryRef: { current: WebAssembly.Memory | null } = { current: null };
  const text = (pointer: number): string => {
    if (!memoryRef.current) return '';
    return readString(memoryRef.current, pointer);
  };
  const imports = {
    kite: {
      print(pointer: number): void {
        stdout += text(pointer);
      },
      print_i32(value: number): void {
        stdout += String(value);
      },
      print_i64(value: bigint): void {
        stdout += value.toString();
      },
      print_f64(value: number): void {
        stdout += formatF64(value);
      },
      print_bool(value: number): void {
        stdout += value ? 'true' : 'false';
      },
      panic(pointer: number): void {
        throw new Error(text(pointer));
      },
    },
  };
  const { instance } = await WebAssembly.instantiate(wasm, imports);
  memoryRef.current = instance.exports.memory as WebAssembly.Memory;
  const main = instance.exports.main as (() => number | bigint | undefined) | undefined;
  if (!main) return { stdout, trap: 'missing main export' };
  try {
    const value = main();
    const result: RunResult = { stdout };
    if (typeof value === 'number' || typeof value === 'bigint') result.value = value;
    return result;
  } catch (error) {
    return { stdout, trap: errorText(error) };
  }
}

function errorText(error: unknown): string {
  if (error instanceof Error) {
    const cause = error.cause instanceof Error ? error.cause.message : '';
    return cause ? `${error.message}: ${cause}` : error.message;
  }
  return String(error);
}
