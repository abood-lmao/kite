// Hand-written JavaScript versions of the programs in programs/. Each returns exactly what the
// kite program prints, so the runner can check that both sides did the same work.

function fibOf(n: number): number {
  return n < 2 ? n : fibOf(n - 1) + fibOf(n - 2);
}

function fib(): string {
  return `${fibOf(30)}\n`;
}

function sieve(): string {
  const n = 2000000;
  const composite: boolean[] = [];
  for (let i = 0; i < n; i += 1) composite.push(false);
  let count = 0;
  for (let i = 2; i < n; i += 1) {
    if (!composite[i]) {
      count += 1;
      for (let j = i * 2; j < n; j += i) composite[j] = true;
    }
  }
  return `${count}\n`;
}

function escape(cr: number, ci: number, limit: number): number {
  let zr = 0;
  let zi = 0;
  let n = 0;
  while (n < limit && zr * zr + zi * zi <= 4) {
    const t = zr * zr - zi * zi + cr;
    zi = 2 * zr * zi + ci;
    zr = t;
    n += 1;
  }
  return n;
}

function mandelbrot(): string {
  const width = 400;
  const height = 300;
  let total = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const cr = (x / width) * 3.5 - 2.5;
      const ci = (y / height) * 2 - 1;
      total += escape(cr, ci, 200);
    }
  }
  return `${total}\n`;
}

function sort(xs: number[], lo: number, hi: number): void {
  if (lo >= hi) return;
  const pivot = xs[((lo + hi) / 2) | 0]!;
  let i = lo;
  let j = hi;
  while (i <= j) {
    while (xs[i]! < pivot) i += 1;
    while (xs[j]! > pivot) j -= 1;
    if (i <= j) {
      const t = xs[i]!;
      xs[i] = xs[j]!;
      xs[j] = t;
      i += 1;
      j -= 1;
    }
  }
  sort(xs, lo, j);
  sort(xs, i, hi);
}

function quicksort(): string {
  const n = 200000;
  const xs: number[] = [];
  let seed = 42;
  for (let i = 0; i < n; i += 1) {
    seed = (Math.imul(seed, 1103515245) + 12345) | 0;
    xs.push((seed >>> 8) & 1048575);
  }
  sort(xs, 0, n - 1);
  let ok = true;
  for (let i = 1; i < n; i += 1) {
    if (xs[i - 1]! > xs[i]!) ok = false;
  }
  return `${ok} ${xs[0]! + xs[n / 2]! + xs[n - 1]!}\n`;
}

function strings(): string {
  let s = '';
  for (let i = 0; i < 5000; i += 1) s += String.fromCharCode(97 + (i % 26));
  let vowels = 0;
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i);
    if (c === 97 || c === 101 || c === 105 || c === 111 || c === 117) vowels += 1;
  }
  return `${s.length} ${vowels}\n`;
}

export const JS_PROGRAMS: Record<string, () => string> = { fib, sieve, mandelbrot, quicksort, strings };
