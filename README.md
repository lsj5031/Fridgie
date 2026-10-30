# Fridgie

A shared household fridge board: one deployment, one board, one shared key.

Solid 2 PWA + Cloudflare Worker + one SQLite Durable Object + `fridgie` CLI.

Implemented locally: paper board, mobile review, editor, authenticated Worker/SQLite
Durable Object, WebSocket sync, IndexedDB cache/outbox, offline PWA shell and Node
CLI. No cloud deployment or publishing. Remaining parity/verification is tracked in
[`docs/STATUS.md`](docs/STATUS.md) and [`docs/acceptance.csv`](docs/acceptance.csv).

## Run on this Mac

Node 22.12+ (Node 26 used here), npm and a local WebGL2 browser. Solid **2.0.0-rc.20**
and its compatible prerelease compiler are pinned in the lockfile.

```sh
cd ~/Code/fridgie-implementation
npm ci --no-audit --no-fund
npm run build
node cli/fridgie.mjs init --dir .fixtures/local
CLOUDFLARE_CF_FETCH_ENABLED=false WRANGLER_SEND_METRICS=false \
  WRANGLER_LOG_PATH=~/code/fridgie-runner/logs/local-dev.log \
  npm run worker -- --config .fixtures/local/wrangler.json \
  --persist-to .fixtures/local/state
```

Open `http://127.0.0.1:8787`. Enter the generated private `board-key` through the
unlock form, or exchange it using a local fragment QR in Share. The CLI never
prints it. Do not put keys in query parameters or terminal arguments. `init`
refuses to overwrite an existing board. Restart with the same config/state to
retain data. A missing initial key returns 503, not an unauthenticated board.

For Vite HMR, keep that Worker running and use `npm run dev` in another terminal.
Vite proxies `/api` and WebSockets to 8787. Offline-shell checks use the built
Worker assets, not the development server.

```sh
node cli/fridgie.mjs login --url http://127.0.0.1:8787 \
  --key-file .fixtures/local/board-key --device .fixtures/local/device.json
node cli/fridgie.mjs add "Get milk +home @shops" --body "Oat milk" \
  --device .fixtures/local/device.json
node cli/fridgie.mjs list --device .fixtures/local/device.json
node cli/fridgie.mjs help
```

Device files contain a credential, cache, durable outbox and conflict drafts,
mode 0600. Concurrent CLI processes serialize writes with `proper-lockfile`.
Offline commands save before networking; `sync` retries. A new edit conflict
returns exit code 2 and retains a draft. `watch` streams changes while running;
reconnect is explicit. Do not place credentials/backups in Git.

## Use the board

Desktop keeps the actual Board WebGL2 free board: drag the middle to place a
card, pull an edge inward to complete, release early to cancel. Only the final
position is stored. Open Cards & keyboard actions for buttons and explicit Tidy.

Phone width opens a readable paper stack. Right completes with the original curl
shader and the actual readable card texture. Left defers to the end once; a second
left leaves that card in the pass remainder. No due date or desktop coordinate
changes. The pass ends instead of cycling indefinitely. Tap or Edit opens the
Solid editor. Vertical reading scrolls; horizontal input locks after 10px and
requires 96px to commit. Pointer cancellation restores the card. Undo lasts 8s.
Arrow keys and buttons work without swiping; reduced motion skips animated curls.

Title syntax: `(A)`–`(Z)`, `+project`, `@context`, `key:value`. Stored metadata is
retained when a shortcut is omitted. Markdown preview is sanitized. Done, Archive
and Trash are distinct; Trash recovery is explicit. Changes are saved on **Save
card**, not autosave. Native editor autosave/shortcut parity remains outstanding.

Local copies remain on a device after revocation. Rotation invalidates network
sessions, not already cached data. Closed PWAs do not execute background sync.

## Verify

```sh
npm run check
npm test
npm run build
npm run test:runtime
npm run test:product
npm run test:data
TMPDIR=~/code/fridgie-runner/tmp npm run test:browser
TMPDIR=~/code/fridgie-runner/tmp npm run test:boundaries
```

All test databases are freshly generated under ignored `.fixtures/` or the
runtime fixture's ignored `.runs/`. No real user database is accessed. Browser
checks use the installed Mac Chrome with fresh profiles and genuine rendering,
but **synthetic** mouse/pointer/keyboard input, not native iOS/Android touch.
Tests write structured receipts/screenshots in `docs/artifacts/`; execution
output belongs in `~/code/fridgie-runner/logs/`.

The runtime fixture was copied to `claw` and exercised under celld 0.6.2, then
compared with official Wrangler on Mac. See
[`runtime-comparison.md`](docs/artifacts/runtime-comparison.md).

## Data and deployment template

See [`docs/data-and-deployment.md`](docs/data-and-deployment.md) for versioning,
backups, repeatable Board migration, import constraints and separate deployment
identities. `wrangler.json` is a template, not a deployment already performed.

Board remains unchanged. Pinned source:
`3fb4a6830e159d130d6d3eb15f6aba8008400864` (Apache-2.0).
See [NOTICE](NOTICE), [LICENSE](LICENSE) and the [crosswalk](docs/reference-inventory.md).
Full accepted scope: [PLAN.md](PLAN.md).
