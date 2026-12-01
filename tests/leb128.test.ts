import { describe, expect, it } from 'vitest';
import { decodeI32, decodeI64, decodeU32, encodeI32, encodeI64, encodeU32 } from '../src/wasm/leb128.js';

describe('leb128', () => {
  it('round-trips unsigned and signed values', () => {
    const numbers = [0, 1, 127, 128, 255, 16384, 2147483647, 4294967295];
    for (const value of numbers) {
      const bytes = Uint8Array.from(encodeU32(value));
      expect(decodeU32(bytes, 0).value).toBe(value >>> 0);
    }
    const signed = [0, 1, -1, 127, 128, -128, 2147483647, -2147483648];
    for (const value of signed) {
      const bytes = Uint8Array.from(encodeI32(value));
      expect(decodeI32(bytes, 0).value).toBe(value);
    }
    const big = [0n, 1n, -1n, 127n, -128n, 9223372036854775807n, -9223372036854775808n];
    for (const value of big) {
      const bytes = Uint8Array.from(encodeI64(value));
      expect(decodeI64(bytes, 0).value).toBe(value);
    }
  });
});
