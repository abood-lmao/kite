import { indentWithTab } from '@codemirror/commands';
import { lintGutter, linter, type Diagnostic as EditorDiagnostic } from '@codemirror/lint';
import { Compartment, EditorState } from '@codemirror/state';
import { oneDark } from '@codemirror/theme-one-dark';
import { EditorView, keymap } from '@codemirror/view';
import { basicSetup } from 'codemirror';
import { compile, type CompileResult } from '../../src/compile.js';
import { formatSource } from '../../src/fmt.js';
import type { RunResult } from '../../src/run.js';
import { VERSION } from '../../src/version.js';
import { hexDump } from '../../src/wasm/hex.js';
import { EXAMPLES } from './examples.js';
import { kite } from './language.js';
import { decodeProgram, encodeProgram } from './share.js';
import './style.css';

const FILE = 'main.kite';
const RUN_TIMEOUT_MS = 5000;
const THEME_KEY = 'kite-playground-theme';

type Tab = 'output' | 'problems' | 'wat' | 'hex';
type Theme = 'light' | 'dark';

function element<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`missing #${id}`);
  return found as T;
}

const ui = {
  version: element('version'),
  examples: element<HTMLSelectElement>('examples'),
  run: element<HTMLButtonElement>('run'),
  format: element<HTMLButtonElement>('format'),
  share: element<HTMLButtonElement>('share'),
  theme: element<HTMLButtonElement>('theme'),
  output: element('panel-output'),
  problems: element('panel-problems'),
  wat: element('panel-wat'),
  hex: element('panel-hex'),
  problemCount: element('problem-count'),
  status: element('status'),
  tabs: Array.from(document.querySelectorAll<HTMLButtonElement>('[role="tab"]')),
};

let latest: { source: string; result: CompileResult; ms: number } | null = null;

function compileCached(source: string): { result: CompileResult; ms: number } {
  if (latest?.source === source) return latest;
  const start = performance.now();
  const result = compile(source, FILE);
  latest = { source, result, ms: performance.now() - start };
  return latest;
}

function showTab(tab: Tab): void {
  for (const button of ui.tabs) button.setAttribute('aria-selected', String(button.dataset.tab === tab));
  for (const panel of [ui.output, ui.problems, ui.wat, ui.hex]) panel.hidden = panel.dataset.panel !== tab;
}

function setStatus(text: string): void {
  ui.status.textContent = text;
}

function updatePanels(result: CompileResult, ms: number): void {
  const own = result.diagnostics.filter((item) => item.span.file === FILE);
  ui.problemCount.textContent = result.ok ? '' : String(result.diagnostics.length);
  if (result.ok) {
    ui.problems.textContent = 'No problems.';
    ui.wat.textContent = result.disassembly;
    ui.hex.textContent = hexDump(result.wasm);
    setStatus(`compiled in ${ms.toFixed(1)} ms, ${result.wasm.length} bytes of WebAssembly`);
  } else {
    ui.problems.textContent = result.diagnosticsText;
    ui.wat.textContent = 'Fix the problems to see the disassembly.';
    ui.hex.textContent = 'Fix the problems to see the module bytes.';
    const count = result.diagnostics.length;
    setStatus(`${count} problem${count === 1 ? '' : 's'}${own.length < count ? ' (some in the prelude)' : ''}`);
  }
}

const kiteLinter = linter(
  (view) => {
    const source = view.state.doc.toString();
    const { result, ms } = compileCached(source);
    updatePanels(result, ms);
    const length = view.state.doc.length;
    return result.diagnostics
      .filter((item) => item.span.file === FILE)
      .map((item): EditorDiagnostic => {
        const from = Math.min(item.span.start, length);
        return {
          from,
          to: Math.min(Math.max(item.span.end, from + 1), length),
          severity: 'error',
          source: item.code,
          message: item.hint ? `${item.message}\nhint: ${item.hint}` : item.message,
        };
      });
  },
  { delay: 250 },
);

let worker: Worker | null = null;

function newWorker(): Worker {
  return new Worker(new URL('./runner.ts', import.meta.url), { type: 'module' });
}

function describe(result: RunResult): string {
  let text = result.stdout;
  if (result.trap !== undefined) text += `${text && !text.endsWith('\n') ? '\n' : ''}trap: ${result.trap}\n`;
  if (result.value !== undefined) text += `${text && !text.endsWith('\n') ? '\n' : ''}main returned ${result.value}\n`;
  return text || '(no output)';
}

function run(): void {
  const { result, ms } = compileCached(view.state.doc.toString());
  updatePanels(result, ms);
  if (!result.ok) {
    ui.output.textContent = 'The program has problems; see the Problems tab.';
    showTab('problems');
    return;
  }
  worker ??= newWorker();
  const current = worker;
  const started = performance.now();
  ui.output.textContent = 'Running...';
  ui.run.disabled = true;
  showTab('output');
  const finish = (text: string, status: string): void => {
    clearTimeout(timer);
    ui.output.textContent = text;
    ui.run.disabled = false;
    setStatus(status);
  };
  const timer = setTimeout(() => {
    current.terminate();
    worker = null;
    finish(`Stopped: the program ran for more than ${RUN_TIMEOUT_MS / 1000} seconds.`, 'stopped');
  }, RUN_TIMEOUT_MS);
  current.onmessage = (event: MessageEvent<RunResult>) => {
    const elapsed = performance.now() - started;
    finish(describe(event.data), `ran in ${elapsed.toFixed(1)} ms${event.data.trap !== undefined ? ', trapped' : ''}`);
  };
  current.onerror = (event) => {
    event.preventDefault();
    current.terminate();
    worker = null;
    finish(`The runner failed: ${event.message}`, 'runner failed');
  };
  current.postMessage(result.wasm);
}

function format(): void {
  const source = view.state.doc.toString();
  const formatted = formatSource(source, FILE);
  if (!formatted.ok || formatted.text === undefined) {
    setStatus('cannot format: the program has syntax errors');
    showTab('problems');
    return;
  }
  if (formatted.text !== source) {
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: formatted.text } });
  }
  setStatus('formatted');
}

async function share(): Promise<void> {
  const hash = encodeProgram(view.state.doc.toString());
  history.replaceState(null, '', hash);
  try {
    await navigator.clipboard.writeText(location.href);
    setStatus('link copied to the clipboard');
  } catch {
    setStatus('link is in the address bar');
  }
}

const themeCompartment = new Compartment();

function preferredTheme(): Theme {
  const saved = localStorage.getItem(THEME_KEY);
  if (saved === 'light' || saved === 'dark') return saved;
  return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
  ui.theme.textContent = theme === 'dark' ? 'Light' : 'Dark';
  ui.theme.setAttribute('aria-label', `Switch to the ${theme === 'dark' ? 'light' : 'dark'} theme`);
}

function setSource(source: string): void {
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: source } });
}

const shared = decodeProgram(location.hash);
let theme = preferredTheme();
applyTheme(theme);

const view = new EditorView({
  parent: element('editor'),
  state: EditorState.create({
    doc: shared ?? EXAMPLES[0]!.source,
    extensions: [
      keymap.of([
        {
          key: 'Mod-Enter',
          run: () => {
            run();
            return true;
          },
        },
        {
          key: 'Shift-Alt-f',
          run: () => {
            format();
            return true;
          },
        },
        indentWithTab,
      ]),
      basicSetup,
      kite,
      kiteLinter,
      lintGutter(),
      EditorState.tabSize.of(2),
      themeCompartment.of(theme === 'dark' ? oneDark : []),
      EditorView.theme({ '&': { height: '100%' }, '.cm-scroller': { fontFamily: 'var(--mono)' } }),
    ],
  }),
});

ui.version.textContent = `v${VERSION}`;
if (shared !== null) ui.examples.add(new Option('shared program', ''));
for (const example of EXAMPLES) ui.examples.add(new Option(example.name, example.name));
ui.examples.value = shared !== null ? '' : EXAMPLES[0]!.name;

ui.examples.addEventListener('change', () => {
  const example = EXAMPLES.find((item) => item.name === ui.examples.value);
  if (!example) return;
  setSource(example.source);
  history.replaceState(null, '', location.pathname + location.search);
  ui.output.textContent = '';
  showTab('output');
});
ui.run.addEventListener('click', run);
ui.format.addEventListener('click', format);
ui.share.addEventListener('click', () => void share());
ui.theme.addEventListener('click', () => {
  theme = theme === 'dark' ? 'light' : 'dark';
  localStorage.setItem(THEME_KEY, theme);
  applyTheme(theme);
  view.dispatch({ effects: themeCompartment.reconfigure(theme === 'dark' ? oneDark : []) });
});
for (const button of ui.tabs) button.addEventListener('click', () => showTab(button.dataset.tab as Tab));

const initial = compileCached(view.state.doc.toString());
updatePanels(initial.result, initial.ms);
showTab('output');
ui.output.textContent = 'Press Run or Ctrl+Enter to run the program.';
view.focus();
