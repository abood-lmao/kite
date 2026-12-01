import { defineConfig, type Plugin } from 'vite';

// CodeMirror injects <style> elements, hence 'unsafe-inline' for styles. Only added to the
// production build, because the dev server needs inline scripts and a WebSocket.
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

function contentSecurityPolicy(): Plugin {
  return {
    name: 'kite-csp',
    apply: 'build',
    transformIndexHtml: () => [
      { tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: CSP }, injectTo: 'head-prepend' },
    ],
  };
}

export default defineConfig({
  // Relative asset paths, so the build works under https://<user>.github.io/kite/.
  base: './',
  plugins: [contentSecurityPolicy()],
  server: {
    // The playground imports the compiler from ../src and the examples from ../examples.
    fs: { allow: ['..'] },
  },
  build: {
    target: 'es2022',
    // The editor and the compiler are both needed before the page is usable, so splitting
    // the bundle would add a request without showing anything sooner.
    chunkSizeWarningLimit: 700,
  },
});
