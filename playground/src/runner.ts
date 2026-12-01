import { runModule } from '../../src/run.js';

// Runs in a Web Worker so that a program stuck in a loop can be stopped by terminating the
// worker, which is the only way to interrupt running WebAssembly.
addEventListener('message', (event: MessageEvent<Uint8Array<ArrayBuffer>>) => {
  void runModule(event.data).then((result) => postMessage(result));
});
