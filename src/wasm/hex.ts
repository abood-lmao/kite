export function hexDump(bytes: Uint8Array): string {
  const lines: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 16) {
    const chunk = bytes.subarray(offset, Math.min(bytes.length, offset + 16));
    const hex = Array.from(chunk, (byte) => byte.toString(16).padStart(2, '0')).join(' ');
    const text = Array.from(chunk, (byte) => (byte >= 32 && byte < 127 ? String.fromCharCode(byte) : '.')).join('');
    const gap = offset + 8 < bytes.length ? `${hex.slice(0, 23)}  ${hex.slice(24)}` : hex;
    lines.push(`${offset.toString(16).padStart(8, '0')}  ${gap.padEnd(48, ' ')}  |${text}|`);
  }
  return lines.join('\n');
}
