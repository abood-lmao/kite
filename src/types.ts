import { alignTo } from './util.js';

export interface FieldInfo {
  name: string;
  type: Type;
  offset: number;
}

export interface StructInfo {
  name: string;
  fields: FieldInfo[];
  size: number;
}

export interface VariantInfo {
  name: string;
  tag: number;
  fields: { type: Type; offset: number }[];
  size: number;
}

export interface EnumInfo {
  name: string;
  variants: VariantInfo[];
}

export type Type =
  | { kind: 'i32' }
  | { kind: 'i64' }
  | { kind: 'f64' }
  | { kind: 'bool' }
  | { kind: 'string' }
  | { kind: 'void' }
  | { kind: 'never' }
  | { kind: 'error' }
  | { kind: 'array'; elem: Type }
  | { kind: 'struct'; name: string; info: StructInfo }
  | { kind: 'enum'; name: string; info: EnumInfo }
  | { kind: 'fn'; params: Type[]; ret: Type };

export const I32: Type = { kind: 'i32' };
export const I64: Type = { kind: 'i64' };
export const F64: Type = { kind: 'f64' };
export const BOOL: Type = { kind: 'bool' };
export const STRING: Type = { kind: 'string' };
export const VOID: Type = { kind: 'void' };
export const NEVER: Type = { kind: 'never' };
export const ERROR: Type = { kind: 'error' };

export const I32_MIN = -2147483648n;
export const I32_MAX = 2147483647n;
export const I64_MIN = -9223372036854775808n;
export const I64_MAX = 9223372036854775807n;

export function fitsI32(value: bigint): boolean {
  return value >= I32_MIN && value <= I32_MAX;
}

export function fitsI64(value: bigint): boolean {
  return value >= I64_MIN && value <= I64_MAX;
}

export function sameType(a: Type, b: Type): boolean {
  if (a.kind !== b.kind) return false;
  switch (a.kind) {
    case 'array':
      return b.kind === 'array' && sameType(a.elem, b.elem);
    case 'fn':
      return (
        b.kind === 'fn' &&
        a.params.length === b.params.length &&
        a.params.every((param, i) => sameType(param, b.params[i]!)) &&
        sameType(a.ret, b.ret)
      );
    case 'struct':
      return b.kind === 'struct' && a.name === b.name;
    case 'enum':
      return b.kind === 'enum' && a.name === b.name;
    default:
      return true;
  }
}

export function assignable(from: Type, to: Type): boolean {
  if (from.kind === 'error' || to.kind === 'error') return true;
  if (from.kind === 'never') return true;
  return sameType(from, to);
}

export function typeName(type: Type): string {
  switch (type.kind) {
    case 'i32':
    case 'i64':
    case 'f64':
    case 'bool':
    case 'string':
    case 'void':
    case 'never':
      return type.kind;
    case 'error':
      return '<error>';
    case 'array':
      return `${typeName(type.elem)}[]`;
    case 'struct':
    case 'enum':
      return type.name;
    case 'fn': {
      const params = type.params.map(typeName).join(', ');
      return type.ret.kind === 'void' ? `fn(${params})` : `fn(${params}) -> ${typeName(type.ret)}`;
    }
  }
}

export function isNumeric(type: Type): boolean {
  return type.kind === 'i32' || type.kind === 'i64' || type.kind === 'f64';
}

export function storageSize(type: Type): number {
  if (type.kind === 'i64' || type.kind === 'f64') return 8;
  if (type.kind === 'void' || type.kind === 'never') return 0;
  return 4;
}

export function wasmValueType(type: Type): 'i32' | 'i64' | 'f64' | null {
  if (type.kind === 'i64') return 'i64';
  if (type.kind === 'f64') return 'f64';
  if (type.kind === 'void' || type.kind === 'never') return null;
  return 'i32';
}

export function objectSize(raw: number): number {
  return Math.max(8, alignTo(raw, 8));
}

export function layoutFields(fields: { name: string; type: Type }[], start: number): { fields: FieldInfo[]; end: number } {
  let offset = start;
  const laid: FieldInfo[] = [];
  for (const field of fields) {
    const size = storageSize(field.type);
    if (size === 0) continue;
    offset = alignTo(offset, size === 8 ? 8 : 4);
    laid.push({ name: field.name, type: field.type, offset });
    offset += size;
  }
  return { fields: laid, end: offset };
}
