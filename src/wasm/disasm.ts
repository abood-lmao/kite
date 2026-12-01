import { decodeI32, decodeI64, decodeU32 } from './leb128.js';

const VAL: Record<number, string> = {
  0x7f: 'i32',
  0x7e: 'i64',
  0x7d: 'f32',
  0x7c: 'f64',
  0x70: 'funcref',
  0x40: 'empty',
};

export function disassemble(bytes: Uint8Array): string {
  try {
    return disassembleModule(bytes);
  } catch {
    return ';; malformed wasm module';
  }
}

function disassembleModule(bytes: Uint8Array): string {
  const view = new Reader(bytes);
  if (bytes.length < 8 || view.u8() !== 0 || view.u8() !== 0x61 || view.u8() !== 0x73 || view.u8() !== 0x6d) {
    return ';; not a wasm module';
  }
  view.u8();
  view.u8();
  view.u8();
  view.u8();
  const lines = ['(module'];
  const funcNames = collectFunctionNames(bytes);
  let importCount = 0;
  const funcTypes: number[] = [];
  while (!view.done) {
    const id = view.u8();
    const size = view.u32();
    const end = view.offset + size;
    if (id === 1) {
      const count = view.u32();
      for (let i = 0; i < count; i += 1) {
        view.u8();
        const params = readValTypes(view);
        const results = readValTypes(view);
        const resultText = results.length === 0 ? '' : ` (result ${results.join(' ')})`;
        lines.push(`  (type $${i} (func${params.length ? ` (param ${params.join(' ')})` : ''}${resultText}))`);
      }
    } else if (id === 2) {
      const count = view.u32();
      for (let i = 0; i < count; i += 1) {
        const module = view.name();
        const name = view.name();
        const kind = view.u8();
        if (kind === 0) {
          const type = view.u32();
          funcNames.set(importCount, name);
          lines.push(`  (import "${module}" "${name}" (func $${name} (type $${type})))`);
          importCount += 1;
        }
      }
    } else if (id === 3) {
      const count = view.u32();
      for (let i = 0; i < count; i += 1) funcTypes.push(view.u32());
    } else if (id === 4) {
      const count = view.u32();
      for (let i = 0; i < count; i += 1) {
        const elem = view.u8();
        const flags = view.u8();
        const min = view.u32();
        const max = flags === 1 ? view.u32() : undefined;
        lines.push(`  (table ${min}${max !== undefined ? ` ${max}` : ''} ${VAL[elem] ?? elem})`);
      }
    } else if (id === 5) {
      const count = view.u32();
      for (let i = 0; i < count; i += 1) {
        const flags = view.u8();
        const min = view.u32();
        if (flags === 1) view.u32();
        lines.push(`  (memory ${min})`);
      }
    } else if (id === 6) {
      const count = view.u32();
      for (let i = 0; i < count; i += 1) {
        const type = VAL[view.u8()] ?? 'i32';
        const mut = view.u8() === 1;
        const init = readInit(view);
        lines.push(`  (global $${i} ${mut ? `(mut ${type})` : type} ${init})`);
      }
    } else if (id === 7) {
      const count = view.u32();
      for (let i = 0; i < count; i += 1) {
        const name = view.name();
        const kind = view.u8();
        const index = view.u32();
        const kindName = kind === 0 ? 'func' : kind === 2 ? 'memory' : 'global';
        const target = kind === 0 ? funcNames.get(index) ?? `f${index}` : String(index);
        lines.push(`  (export "${name}" (${kindName} $${target}))`);
      }
    } else if (id === 9) {
      const count = view.u32();
      for (let i = 0; i < count; i += 1) {
        view.u8();
        readInit(view);
        const n = view.u32();
        const funcs: number[] = [];
        for (let j = 0; j < n; j += 1) funcs.push(view.u32());
        lines.push(`  (elem (i32.const 0) ${funcs.map((fn) => `$${funcNames.get(fn) ?? `f${fn}`}`).join(' ')})`);
      }
    } else if (id === 10) {
      const count = view.u32();
      for (let i = 0; i < count; i += 1) {
        const bodySize = view.u32();
        const bodyEnd = view.offset + bodySize;
        const localGroups = view.u32();
        const locals: string[] = [];
        for (let g = 0; g < localGroups; g += 1) {
          const n = view.u32();
          const type = VAL[view.u8()] ?? 'i32';
          for (let k = 0; k < n; k += 1) locals.push(type);
        }
        const index = importCount + i;
        const name = funcNames.get(index) ?? `f${index}`;
        const typeIndex = funcTypes[i] ?? 0;
        lines.push(`  (func $${name} (type $${typeIndex})${locals.length ? ` (local ${locals.join(' ')})` : ''}`);
        const body = decodeInstrs(view, bodyEnd, funcNames);
        if (body) lines.push(body);
        lines[lines.length - 1] += ')';
        view.offset = bodyEnd;
      }
    } else if (id === 11) {
      const count = view.u32();
      for (let i = 0; i < count; i += 1) {
        view.u8();
        const init = readInit(view);
        const len = view.u32();
        const data = bytes.subarray(view.offset, view.offset + len);
        view.offset += len;
        lines.push(`  (data ${init} ${preview(data)})`);
      }
    } else if (id === 0) {
      const name = view.name();
      if (name === 'name') {
        while (view.offset < end) {
          const sub = view.u8();
          const subSize = view.u32();
          const subEnd = view.offset + subSize;
          if (sub === 1) {
            const count = view.u32();
            for (let i = 0; i < count; i += 1) {
              const index = view.u32();
              funcNames.set(index, view.name());
            }
          }
          view.offset = subEnd;
        }
      }
    }
    view.offset = end;
  }
  lines.push(')');
  return lines.join('\n');
}

class Reader {
  offset = 0;
  constructor(private readonly bytes: Uint8Array) {}
  get done(): boolean {
    return this.offset >= this.bytes.length;
  }
  u8(): number {
    return this.bytes[this.offset++] ?? 0;
  }
  u32(): number {
    const decoded = decodeU32(this.bytes, this.offset);
    this.offset = decoded.next;
    return decoded.value;
  }
  i32(): number {
    const decoded = decodeI32(this.bytes, this.offset);
    this.offset = decoded.next;
    return decoded.value;
  }
  i64(): bigint {
    const decoded = decodeI64(this.bytes, this.offset);
    this.offset = decoded.next;
    return decoded.value;
  }
  name(): string {
    const len = this.u32();
    const slice = this.bytes.subarray(this.offset, this.offset + len);
    this.offset += len;
    return new TextDecoder().decode(slice);
  }
  f64(): number {
    const view = new DataView(this.bytes.buffer, this.bytes.byteOffset + this.offset, 8);
    this.offset += 8;
    return view.getFloat64(0, true);
  }
}

function collectFunctionNames(bytes: Uint8Array): Map<number, string> {
  const names = new Map<number, string>();
  const view = new Reader(bytes);
  if (bytes.length < 8) return names;
  view.offset = 8;
  while (!view.done) {
    const id = view.u8();
    const size = view.u32();
    const end = view.offset + size;
    if (id === 0) {
      const name = view.name();
      if (name === 'name') {
        while (view.offset < end) {
          const sub = view.u8();
          const subSize = view.u32();
          const subEnd = view.offset + subSize;
          if (sub === 1) {
            const count = view.u32();
            for (let i = 0; i < count; i += 1) names.set(view.u32(), view.name());
          }
          view.offset = subEnd;
        }
      }
    }
    view.offset = end;
  }
  return names;
}

function readValTypes(view: Reader): string[] {
  const count = view.u32();
  const out: string[] = [];
  for (let i = 0; i < count; i += 1) out.push(VAL[view.u8()] ?? '?');
  return out;
}

function readInit(view: Reader): string {
  const opcode = view.u8();
  if (opcode === 0x41) {
    const value = view.i32();
    view.u8();
    return `(i32.const ${value})`;
  }
  return '(...)';
}

// Data segments use the text format's string syntax: printable ASCII as is, everything else
// as a two-digit hex escape.
function preview(data: Uint8Array): string {
  let out = '"';
  for (const byte of data) {
    if (byte >= 0x20 && byte < 0x7f && byte !== 0x22 && byte !== 0x5c) out += String.fromCharCode(byte);
    else out += `\\${byte.toString(16).padStart(2, '0')}`;
  }
  return `${out}"`;
}

const OP: Record<number, string> = {
  0x00: 'unreachable',
  0x01: 'nop',
  0x0f: 'return',
  0x1a: 'drop',
  0x45: 'i32.eqz',
  0x46: 'i32.eq',
  0x47: 'i32.ne',
  0x48: 'i32.lt_s',
  0x49: 'i32.lt_u',
  0x4a: 'i32.gt_s',
  0x4c: 'i32.le_s',
  0x4d: 'i32.le_u',
  0x4e: 'i32.ge_s',
  0x4f: 'i32.ge_u',
  0x51: 'i64.eq',
  0x52: 'i64.ne',
  0x53: 'i64.lt_s',
  0x55: 'i64.gt_s',
  0x57: 'i64.le_s',
  0x59: 'i64.ge_s',
  0x61: 'f64.eq',
  0x62: 'f64.ne',
  0x63: 'f64.lt',
  0x64: 'f64.gt',
  0x65: 'f64.le',
  0x66: 'f64.ge',
  0x6a: 'i32.add',
  0x6b: 'i32.sub',
  0x6c: 'i32.mul',
  0x6d: 'i32.div_s',
  0x6f: 'i32.rem_s',
  0x71: 'i32.and',
  0x72: 'i32.or',
  0x73: 'i32.xor',
  0x74: 'i32.shl',
  0x75: 'i32.shr_s',
  0x76: 'i32.shr_u',
  0x7c: 'i64.add',
  0x7d: 'i64.sub',
  0x7e: 'i64.mul',
  0x7f: 'i64.div_s',
  0x81: 'i64.rem_s',
  0x83: 'i64.and',
  0x84: 'i64.or',
  0x85: 'i64.xor',
  0x86: 'i64.shl',
  0x87: 'i64.shr_s',
  0x88: 'i64.shr_u',
  0x9a: 'f64.neg',
  0xa0: 'f64.add',
  0xa1: 'f64.sub',
  0xa2: 'f64.mul',
  0xa3: 'f64.div',
  0xa7: 'i32.wrap_i64',
  0xaa: 'i32.trunc_f64_s',
  0xac: 'i64.extend_i32_s',
  0xb0: 'i64.trunc_f64_s',
  0xb7: 'f64.convert_i32_s',
  0xb9: 'f64.convert_i64_s',
};

function decodeInstrs(view: Reader, end: number, funcNames: Map<number, string>): string {
  const lines: string[] = [];
  let depth = 0;
  const pad = () => ' '.repeat(4 + depth * 2);
  while (view.offset < end) {
    const opcode = view.u8();
    if (opcode === 0x0b) {
      // The last `end` closes the function body itself and has no line in the text format.
      if (depth === 0) continue;
      depth -= 1;
      lines.push(`${pad()}end`);
      continue;
    }
    if (opcode === 0x02 || opcode === 0x03 || opcode === 0x04) {
      const name = opcode === 0x02 ? 'block' : opcode === 0x03 ? 'loop' : 'if';
      const type = view.u8();
      const label = type === 0x40 ? '' : ` (result ${VAL[type] ?? type.toString(16)})`;
      lines.push(`${pad()}${name}${label}`);
      depth += 1;
      continue;
    }
    if (opcode === 0x05) {
      depth -= 1;
      lines.push(`${pad()}else`);
      depth += 1;
      continue;
    }
    if (opcode === 0x41) {
      lines.push(`${pad()}i32.const ${view.i32()}`);
      continue;
    }
    if (opcode === 0x42) {
      lines.push(`${pad()}i64.const ${view.i64()}`);
      continue;
    }
    if (opcode === 0x44) {
      lines.push(`${pad()}f64.const ${view.f64()}`);
      continue;
    }
    if (opcode === 0x20 || opcode === 0x21 || opcode === 0x22) {
      const name = opcode === 0x20 ? 'local.get' : opcode === 0x21 ? 'local.set' : 'local.tee';
      lines.push(`${pad()}${name} ${view.u32()}`);
      continue;
    }
    if (opcode === 0x23 || opcode === 0x24) {
      lines.push(`${pad()}${opcode === 0x23 ? 'global.get' : 'global.set'} ${view.u32()}`);
      continue;
    }
    if (opcode === 0x10) {
      const index = view.u32();
      const name = funcNames.get(index);
      lines.push(`${pad()}call ${name === undefined ? index : `$${name}`}`);
      continue;
    }
    if (opcode === 0x11) {
      const type = view.u32();
      view.u8();
      lines.push(`${pad()}call_indirect (type ${type})`);
      continue;
    }
    if (opcode === 0x0c || opcode === 0x0d) {
      lines.push(`${pad()}${opcode === 0x0c ? 'br' : 'br_if'} ${view.u32()}`);
      continue;
    }
    if (opcode >= 0x28 && opcode <= 0x3e) {
      const align = view.u32();
      const offset = view.u32();
      const names: Record<number, string> = {
        0x28: 'i32.load',
        0x29: 'i64.load',
        0x2b: 'f64.load',
        0x2d: 'i32.load8_u',
        0x36: 'i32.store',
        0x37: 'i64.store',
        0x39: 'f64.store',
        0x3a: 'i32.store8',
      };
      lines.push(`${pad()}${names[opcode] ?? `mem.${opcode.toString(16)}`} offset=${offset} align=${align}`);
      continue;
    }
    if (opcode === 0x3f || opcode === 0x40) {
      view.u8();
      lines.push(`${pad()}${opcode === 0x3f ? 'memory.size' : 'memory.grow'}`);
      continue;
    }
    lines.push(`${pad()}${OP[opcode] ?? `opcode 0x${opcode.toString(16)}`}`);
  }
  return lines.join('\n');
}
