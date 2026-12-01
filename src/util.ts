export function alignTo(value: number, align: number): number {
  return (value + align - 1) & ~(align - 1);
}

export function unreachable(value: never, message = 'unexpected value'): never {
  throw new Error(`${message}: ${JSON.stringify(value)}`);
}
