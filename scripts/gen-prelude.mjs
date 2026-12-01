// Embeds std/prelude.kite into src/stdlib/prelude.ts so the compiler works the same in Node
// and in the browser, where there is no file system to read the prelude from.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const source = readFileSync(join(root, 'std', 'prelude.kite'), 'utf8').replace(/\r\n/g, '\n');
const out = `// This file is written by scripts/gen-prelude.mjs from std/prelude.kite. Do not edit it by hand.

export const PRELUDE_FILE = 'std/prelude.kite';

export const PRELUDE_SOURCE = ${JSON.stringify(source)};
`;
writeFileSync(join(root, 'src', 'stdlib', 'prelude.ts'), out);
