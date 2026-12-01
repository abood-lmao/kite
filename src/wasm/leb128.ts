export function encodeU32(value: number): number[] {
  let v = value >>> 0;
  const out: number[] = [];
  do {
    let byte = v & 0x7f;
    v >>>= 7;
    if (v !== 0) byte |= 0x80;
    out.push(byte);
  } while (v !== 0);
  return out;
}

export function encodeI32(value: number): number[] {
  let v = value | 0;
  const out: number[] = [];
  while (true) {
    const byte = v & 0x7f;
    v >>= 7;
    const sign = (byte & 0x40) !== 0;
    if ((v === 0 && !sign) || (v === -1 && sign)) {
      out.push(byte);
      break;
    }
    out.push(byte | 0x80);
  }
  return out;
}

export function encodeI64(value: bigint): number[] {
  let v = BigInt.asIntN(64, value);
  const out: number[] = [];
  for (let i = 0; i < 10; i += 1) {
    const byte = Number(v & 0x7fn);
    v >>= 7n;
    const sign = (byte & 0x40) !== 0;
    if ((v === 0n && !sign) || (v === -1n && sign)) {
      out.push(byte);
      break;
    }
    out.push(byte | 0x80);
  }
  return out;
}

export function decodeU32(bytes: Uint8Array, offset: number): { value: number; next: number } {
  let result = 0;
  let shift = 0;
  let i = offset;
  for (;;) {
    const byte = bytes[i] ?? 0;
    i += 1;
    result |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return { value: result >>> 0, next: i };
    shift += 7;
    if (shift > 28) break;
  }
  return { value: result >>> 0, next: i };
}

export function decodeI32(bytes: Uint8Array, offset: number): { value: number; next: number } {
  let result = 0;
  let shift = 0;
  let i = offset;
  let byte = 0;
  do {
    byte = bytes[i] ?? 0;
    i += 1;
    result |= (byte & 0x7f) << shift;
    shift += 7;
  } while (byte & 0x80);
  if (shift < 32 && byte & 0x40) result |= ~0 << shift;
  return { value: result | 0, next: i };
}

export function decodeI64(bytes: Uint8Array, offset: number): { value: bigint; next: number } {
  let result = 0n;
  let shift = 0n;
  let i = offset;
  let byte = 0;
  do {
    byte = bytes[i] ?? 0;
    i += 1;
    result |= BigInt(byte & 0x7f) << shift;
    shift += 7n;
  } while (byte & 0x80);
  if (shift < 64n && byte & 0x40) result |= -1n << shift;
  return { value: BigInt.asIntN(64, result), next: i };
}
