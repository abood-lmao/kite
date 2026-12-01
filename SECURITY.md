# Security

kite compiles and runs programs you give it. Those programs are untrusted code.

## What runs where

`kite run` instantiates the emitted module in the Node process and calls `main`. A program can loop, and it can grow its linear memory until the engine refuses. It cannot read the Node filesystem: the only imports it receives are the six `kite` print and panic functions described in `docs/language.md`. It can still use a lot of CPU and memory.

The playground does the same compilation in the browser and runs the module inside a Web Worker. The page terminates that worker after 5 seconds. Termination is the only interrupt; the language has no timeout of its own. A module can allocate until the tab hits a browser limit, or until the allocator traps with `out of memory`. The production build sends a Content-Security-Policy that allows scripts and workers from the page itself and `wasm-unsafe-eval`, and nothing else. There is no server-side execution and no telemetry.

Share links put the source in the URL fragment (`#code=`). Browsers do not include the fragment in the request, so the source stays on the machine that opened the link.

## Reporting

Please report a vulnerability privately, through the Security Advisories form on the GitHub repository [abood-lmao/kite](https://github.com/abood-lmao/kite), and not as a public issue. Include a program or a page that demonstrates the problem, and what you expected to happen instead.

There is no bounty.
