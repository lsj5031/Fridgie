# Third-party notices

Fridgie is licensed under the Apache License, Version 2.0 — see `LICENSE` and
`NOTICE`. This repository does not vendor third-party source code, fonts or
artwork. The board renderer, shaders, icons and interface code in `src/`,
`shared/`, `public/` and `worker/` are original to this project.

Everything third-party arrives through the npm dependencies declared in
`package.json` and pinned in `package-lock.json`. Each package ships its own
license, and the copy installed under `node_modules` is the authoritative text.

## Runtime dependencies

| Package | License |
| --- | --- |
| `solid-js`, `@solidjs/web` | MIT |
| `dompurify` | MPL-2.0 OR Apache-2.0 |
| `html-to-image` | MIT |
| `marked` | MIT |
| `proper-lockfile` | MIT |
| `qrcode` | MIT |
| `ws` | MIT |

Build and deployment tooling (`vite`, `vite-plugin-solid`, `typescript`,
`wrangler`, `cf`, `playwright`, `@cloudflare/workers-types`) is development-only
and carries its own license in the installed package.

## Acknowledgements

The paper-curl and card-rendering interaction work was designed with reference to
Sticker Forge (CatsJuice, MIT, https://github.com/CatsJuice/sticker-forge). No
source from that project is included here; the acknowledgement records the
influence on the interaction design, not a claim of copied code.
