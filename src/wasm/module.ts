import { encodeI32, encodeI64, encodeU32 } from './leb128.js';

export type ValType = 'i32' | 'i64' | 'f64';

export type WasmBytes = Uint8Array<ArrayBuffer>;

const VAL: Record<ValType, number> = { i32: 0x7f, i64: 0x7e, f64: 0x7c };

export class Bytes {
  private readonly data: number[] = [];

  u8(value: number): void {
    this.data.push(value & 0xff);
  }

  raw(bytes: ArrayLike<number>): void {
    for (let i = 0; i < bytes.length; i += 1) this.data.push(bytes[i]! & 0xff);
  }

  u32(value: number): void {
    this.raw(encodeU32(value));
  }

  i32(value: number): void {
    this.raw(encodeI32(value));
  }

  i64(value: bigint): void {
    this.raw(encodeI64(value));
  }

  f64(value: number): void {
    const buffer = new ArrayBuffer(8);
    new DataView(buffer).setFloat64(0, value, true);
    this.raw(new Uint8Array(buffer));
  }

  name(value: string): void {
    const encoded = new TextEncoder().encode(value);
    this.u32(encoded.length);
    this.raw(encoded);
  }

  val(type: ValType): void {
    this.u8(VAL[type]);
  }

  toUint8(): WasmBytes {
    return Uint8Array.from(this.data);
  }

  get length(): number {
    return this.data.length;
  }
}

export type BlockType = ValType | null;

export class Code {
  private readonly buf = new Bytes();

  bytes(): Uint8Array {
    return this.buf.toUint8();
  }

  op(opcode: number): this {
    this.buf.u8(opcode);
    return this;
  }

  i32Const(value: number): this {
    this.op(0x41);
    this.buf.i32(value);
    return this;
  }

  i64Const(value: bigint): this {
    this.op(0x42);
    this.buf.i64(value);
    return this;
  }

  f64Const(value: number): this {
    this.op(0x44);
    this.buf.f64(value);
    return this;
  }

  localGet(index: number): this {
    this.op(0x20);
    this.buf.u32(index);
    return this;
  }

  localSet(index: number): this {
    this.op(0x21);
    this.buf.u32(index);
    return this;
  }

  globalGet(index: number): this {
    this.op(0x23);
    this.buf.u32(index);
    return this;
  }

  globalSet(index: number): this {
    this.op(0x24);
    this.buf.u32(index);
    return this;
  }

  call(index: number): this {
    this.op(0x10);
    this.buf.u32(index);
    return this;
  }

  callIndirect(typeIndex: number): this {
    this.op(0x11);
    this.buf.u32(typeIndex);
    this.buf.u8(0x00);
    return this;
  }

  block(type: BlockType): this {
    this.op(0x02);
    this.blockType(type);
    return this;
  }

  loop(type: BlockType = null): this {
    this.op(0x03);
    this.blockType(type);
    return this;
  }

  if(type: BlockType): this {
    this.op(0x04);
    this.blockType(type);
    return this;
  }

  else(): this {
    return this.op(0x05);
  }

  end(): this {
    return this.op(0x0b);
  }

  br(depth: number): this {
    this.op(0x0c);
    this.buf.u32(depth);
    return this;
  }

  brIf(depth: number): this {
    this.op(0x0d);
    this.buf.u32(depth);
    return this;
  }

  ret(): this {
    return this.op(0x0f);
  }

  drop(): this {
    return this.op(0x1a);
  }

  unreachable(): this {
    return this.op(0x00);
  }

  i32Load(offset = 0, align = 2): this {
    return this.mem(0x28, align, offset);
  }

  i64Load(offset = 0, align = 3): this {
    return this.mem(0x29, align, offset);
  }

  f64Load(offset = 0, align = 3): this {
    return this.mem(0x2b, align, offset);
  }

  i32Load8U(offset = 0): this {
    return this.mem(0x2d, 0, offset);
  }

  i32Store(offset = 0, align = 2): this {
    return this.mem(0x36, align, offset);
  }

  i64Store(offset = 0, align = 3): this {
    return this.mem(0x37, align, offset);
  }

  f64Store(offset = 0, align = 3): this {
    return this.mem(0x39, align, offset);
  }

  i32Store8(offset = 0): this {
    return this.mem(0x3a, 0, offset);
  }

  memorySize(): this {
    this.op(0x3f);
    this.buf.u8(0);
    return this;
  }

  memoryGrow(): this {
    this.op(0x40);
    this.buf.u8(0);
    return this;
  }

  i32Eqz(): this { return this.op(0x45); }
  i32Eq(): this { return this.op(0x46); }
  i32Ne(): this { return this.op(0x47); }
  i32LtS(): this { return this.op(0x48); }
  i32GtS(): this { return this.op(0x4a); }
  i32LeS(): this { return this.op(0x4c); }
  i32GeS(): this { return this.op(0x4e); }
  i32GeU(): this { return this.op(0x4f); }
  i32Add(): this { return this.op(0x6a); }
  i32Sub(): this { return this.op(0x6b); }
  i32Mul(): this { return this.op(0x6c); }
  i32DivS(): this { return this.op(0x6d); }
  i32RemS(): this { return this.op(0x6f); }
  i32And(): this { return this.op(0x71); }
  i32Or(): this { return this.op(0x72); }
  i32Xor(): this { return this.op(0x73); }
  i32Shl(): this { return this.op(0x74); }
  i32ShrS(): this { return this.op(0x75); }
  i32ShrU(): this { return this.op(0x76); }
  i64Eq(): this { return this.op(0x51); }
  i64Ne(): this { return this.op(0x52); }
  i64LtS(): this { return this.op(0x53); }
  i64GtS(): this { return this.op(0x55); }
  i64LeS(): this { return this.op(0x57); }
  i64GeS(): this { return this.op(0x59); }
  i64Add(): this { return this.op(0x7c); }
  i64Sub(): this { return this.op(0x7d); }
  i64Mul(): this { return this.op(0x7e); }
  i64DivS(): this { return this.op(0x7f); }
  i64RemS(): this { return this.op(0x81); }
  i64And(): this { return this.op(0x83); }
  i64Or(): this { return this.op(0x84); }
  i64Xor(): this { return this.op(0x85); }
  i64Shl(): this { return this.op(0x86); }
  i64ShrS(): this { return this.op(0x87); }
  i64ShrU(): this { return this.op(0x88); }
  f64Eq(): this { return this.op(0x61); }
  f64Ne(): this { return this.op(0x62); }
  f64Lt(): this { return this.op(0x63); }
  f64Gt(): this { return this.op(0x64); }
  f64Le(): this { return this.op(0x65); }
  f64Ge(): this { return this.op(0x66); }
  f64Neg(): this { return this.op(0x9a); }
  f64Add(): this { return this.op(0xa0); }
  f64Sub(): this { return this.op(0xa1); }
  f64Mul(): this { return this.op(0xa2); }
  f64Div(): this { return this.op(0xa3); }
  i32WrapI64(): this { return this.op(0xa7); }
  i32TruncF64S(): this { return this.op(0xaa); }
  i64ExtendI32S(): this { return this.op(0xac); }
  i64TruncF64S(): this { return this.op(0xb0); }
  f64ConvertI32S(): this { return this.op(0xb7); }
  f64ConvertI64S(): this { return this.op(0xb9); }

  private mem(opcode: number, align: number, offset: number): this {
    this.op(opcode);
    this.buf.u32(align);
    this.buf.u32(offset);
    return this;
  }

  private blockType(type: BlockType): void {
    // Single-byte valtypes are the negative signed-LEB encodings Wasm uses for block results.
    if (type === null) this.buf.u8(0x40);
    else this.buf.val(type);
  }
}

interface FuncRec {
  type: number;
  locals: ValType[];
  body: Uint8Array;
  name: string;
}

export class WasmModule {
  private readonly types: { params: ValType[]; results: ValType[] }[] = [];
  private readonly typeKeys = new Map<string, number>();
  private readonly imports: { module: string; name: string; type: number }[] = [];
  private readonly funcs: FuncRec[] = [];
  private memory: { min: number } | null = null;
  private readonly globals: { type: ValType; mutable: boolean; init: number }[] = [];
  private readonly exportList: { name: string; kind: number; index: number }[] = [];
  private readonly datas: { offset: number; bytes: Uint8Array }[] = [];
  private tableFuncs: number[] = [];

  internType(params: ValType[], results: ValType[]): number {
    const key = `${params.join(',')}>${results.join(',')}`;
    const found = this.typeKeys.get(key);
    if (found !== undefined) return found;
    const index = this.types.length;
    this.types.push({ params: [...params], results: [...results] });
    this.typeKeys.set(key, index);
    return index;
  }

  addImport(module: string, name: string, params: ValType[], results: ValType[]): number {
    const type = this.internType(params, results);
    const index = this.imports.length;
    this.imports.push({ module, name, type });
    return index;
  }

  addFunction(name: string, params: ValType[], results: ValType[], locals: ValType[], body: Uint8Array): number {
    const type = this.internType(params, results);
    const index = this.imports.length + this.funcs.length;
    this.funcs.push({ type, locals, body, name });
    return index;
  }

  setMemory(min: number): void {
    this.memory = { min };
  }

  addGlobal(type: ValType, mutable: boolean, init: number): number {
    const index = this.globals.length;
    this.globals.push({ type, mutable, init });
    return index;
  }

  addExport(name: string, kind: 'func' | 'memory' | 'global', index: number): void {
    const kindByte = kind === 'func' ? 0 : kind === 'memory' ? 2 : 3;
    this.exportList.push({ name, kind: kindByte, index });
  }

  addData(offset: number, bytes: Uint8Array): void {
    this.datas.push({ offset, bytes });
  }

  setFunctionTable(funcIndices: number[]): void {
    this.tableFuncs = [...funcIndices];
  }

  importName(index: number): string {
    return this.imports[index]?.name ?? `import${index}`;
  }

  toBytes(): WasmBytes {
    const out = new Bytes();
    out.raw([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
    this.section(out, 1, (b) => {
      b.u32(this.types.length);
      for (const type of this.types) {
        b.u8(0x60);
        b.u32(type.params.length);
        for (const param of type.params) b.val(param);
        b.u32(type.results.length);
        for (const result of type.results) b.val(result);
      }
    });
    if (this.imports.length > 0) {
      this.section(out, 2, (b) => {
        b.u32(this.imports.length);
        for (const item of this.imports) {
          b.name(item.module);
          b.name(item.name);
          b.u8(0x00);
          b.u32(item.type);
        }
      });
    }
    this.section(out, 3, (b) => {
      b.u32(this.funcs.length);
      for (const func of this.funcs) b.u32(func.type);
    });
    if (this.tableFuncs.length > 0) {
      this.section(out, 4, (b) => {
        b.u32(1);
        b.u8(0x70);
        b.u8(0x00);
        b.u32(this.tableFuncs.length);
      });
    }
    if (this.memory) {
      this.section(out, 5, (b) => {
        b.u32(1);
        b.u8(0x00);
        b.u32(this.memory!.min);
      });
    }
    if (this.globals.length > 0) {
      this.section(out, 6, (b) => {
        b.u32(this.globals.length);
        for (const global of this.globals) {
          b.val(global.type);
          b.u8(global.mutable ? 1 : 0);
          b.u8(0x41);
          b.i32(global.init);
          b.u8(0x0b);
        }
      });
    }
    if (this.exportList.length > 0) {
      this.section(out, 7, (b) => {
        b.u32(this.exportList.length);
        for (const item of this.exportList) {
          b.name(item.name);
          b.u8(item.kind);
          b.u32(item.index);
        }
      });
    }
    if (this.tableFuncs.length > 0) {
      this.section(out, 9, (b) => {
        b.u32(1);
        b.u8(0x00);
        b.u8(0x41);
        b.i32(0);
        b.u8(0x0b);
        b.u32(this.tableFuncs.length);
        for (const index of this.tableFuncs) b.u32(index);
      });
    }
    this.section(out, 10, (b) => {
      b.u32(this.funcs.length);
      for (const func of this.funcs) b.raw(encodeBody(func.locals, func.body));
    });
    if (this.datas.length > 0) {
      this.section(out, 11, (b) => {
        b.u32(this.datas.length);
        for (const data of this.datas) {
          b.u8(0x00);
          b.u8(0x41);
          b.i32(data.offset);
          b.u8(0x0b);
          b.u32(data.bytes.length);
          b.raw(data.bytes);
        }
      });
    }
    this.custom(out, 'name', (b) => {
      const names = new Bytes();
      names.u32(this.imports.length + this.funcs.length);
      this.imports.forEach((item, index) => {
        names.u32(index);
        names.name(item.name);
      });
      this.funcs.forEach((func, index) => {
        names.u32(this.imports.length + index);
        names.name(func.name);
      });
      const payload = names.toUint8();
      b.u8(1);
      b.u32(payload.length);
      b.raw(payload);
    });
    return out.toUint8();
  }

  private section(out: Bytes, id: number, fill: (b: Bytes) => void): void {
    const payload = new Bytes();
    fill(payload);
    const bytes = payload.toUint8();
    out.u8(id);
    out.u32(bytes.length);
    out.raw(bytes);
  }

  private custom(out: Bytes, name: string, fill: (b: Bytes) => void): void {
    const payload = new Bytes();
    payload.name(name);
    fill(payload);
    const bytes = payload.toUint8();
    out.u8(0);
    out.u32(bytes.length);
    out.raw(bytes);
  }
}

function encodeBody(locals: ValType[], instructions: Uint8Array): Uint8Array {
  const groups: { count: number; type: ValType }[] = [];
  for (const type of locals) {
    const last = groups[groups.length - 1];
    if (last && last.type === type) last.count += 1;
    else groups.push({ count: 1, type });
  }
  const body = new Bytes();
  body.u32(groups.length);
  for (const group of groups) {
    body.u32(group.count);
    body.val(group.type);
  }
  body.raw(instructions);
  const inner = body.toUint8();
  const wrapped = new Bytes();
  wrapped.u32(inner.length);
  wrapped.raw(inner);
  return wrapped.toUint8();
}
