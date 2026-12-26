# Fridgie

[![CI](https://github.com/lsj5031/Fridgie/actions/workflows/ci.yml/badge.svg)](https://github.com/lsj5031/Fridgie/actions/workflows/ci.yml)

A shared household fridge board: one deployment, one board, one shared key.

Solid 2 PWA + Cloudflare Worker + one SQLite Durable Object + `fridgie` CLI.

Implemented: paper board, mobile review, editor, authenticated Worker/SQLite
Durable Object, WebSocket sync, IndexedDB cache/outbox, offline PWA shell and Node
CLI. Live at [fridgie.liu.nz](https://fridgie.liu.nz); the landing page and promo
video are on [GitHub Pages](https://lsj5031.github.io/Fridgie/). Remaining
parity/verification is tracked in [`docs/STATUS.md`](docs/STATUS.md) and
[`docs/acceptance.csv`](docs/acceptance.csv).

## Run on this Mac

Node 22.12+ (Node 26 used here), npm and a local WebGL2 browser. Solid **2.0.0-rc.20**
and its compatible prerelease compiler are pinned in the lockfile.

```sh
cd /path/to/Fridgie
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
returns exit code 2 and retains a draft. `watch` reconnects with five bounded
delays and catches up committed events and the latest device outbox on open.
`watch --json` emits newline-delimited journal events with `seq`, `short_id`,
`action`, `actor`, `payload` and `created_at`, never banners or snapshots.
It starts at the current event sequence; use `--after SEQ` to replay/resume.
`--snapshots` explicitly selects the older snapshot stream. Run watch again
after retry exhaustion or log in after revocation. Do not place credentials or backups in Git.

The default command is the open list; `--json` selects structured output.
Addresses are exact full IDs, case-insensitive short IDs (optional `#`) or
positive display indexes, in priority/creation order. Exact identities, including
numeric short IDs and Trash identities, take precedence over indexes. Batches
resolve and validate against one snapshot before queuing any operations.
Aliases: `a`, `do`, `ls`, `n`, `p`/`pri`, `dp`, `app`, `prep`, `del`/`rm`.
Use `--color` on add/new note/move and `--actor` for a self-reported event label,
not a trusted account or agent identity. CLI title edits preserve omitted tag
sets/priority, replacing sets explicitly supplied in the new text.

`note ID --edit` launches the executable in `VISUAL`, then `EDITOR`, then `vi`,
with the current body in a private temporary file. Executable paths are not
shell-evaluated; use a wrapper executable if arguments are needed. Successful
empty output intentionally clears the body. Failure, invalid UTF-8 or an
oversized file leaves the card unchanged and removes the temporary file.
The device lock is released while editing; concurrent changes become retained
conflict drafts. Web adaptations remain explicit: no workspace-directory
discovery, coordinates stay within 8–6000, and purge requires Trash plus
`--confirm` (also `del ID --purge --confirm`).

## Use the board

Desktop keeps the WebGL2 free board: drag the middle to place a
card, pull an edge inward to complete, release early to cancel. Only the final
position is stored. Open Cards for accessible card actions and explicit Tidy.

Phone width opens a list, newest added first. Choose Oldest, Priority or A–Z to
change the order on this device (saved for the next visit). Open a card to read
or edit it, or use the circle to complete it directly. Pending, Done and New
card stay at the bottom. Choose Stack to review the current Pending list in
order; switching back to List ends the pass.

In Stack, swipe horizontally from the card body, including its title or prose,
with touch or pen. Right completes with the original
curl shader and the actual readable card texture. Left defers to the end once; a second
left leaves that card in the pass remainder. No due date or desktop coordinate
changes. The pass ends instead of cycling indefinitely. Tap the card chrome or
Details for full reading and grouped Edit/status actions. Reading remains selectable, vertically scrollable
and pinch-zoomable. Links and interactive controls keep their native actions.
Mouse body drags select text; mouse swipes remain available on the card chrome.
Horizontal intent locks after 10px and requires 96px to commit on release.
Direction labels and a progress bar show Complete or Next card while dragging.
Releasing early springs back; vertical intent scrolls instead. Cancellation,
capture loss, a second pointer, blur or resize restores the card without writing.
A stationary body hold of more than 350ms yields to text selection. Native
long-press selection handles and diagonal gesture feel still need physical phone
checks; a quick horizontal drag intentionally swipes rather than selecting.
Last-action Undo stays available for the current page session, including at pass
end. Undo next card only restores the local queue. After reload, open Done and use
the directly visible Return to pending button, or More → Trash → Restore card.
A newer card revision is never overwritten by Undo.
Arrow keys and buttons work without swiping; reduced motion skips animated curls.

Done and Trash use readable card lists, never a phone-width desktop canvas.
Return to pending and Restore card save locally even offline and survive reload.
Every platform opens the same full reading details: Mark complete for Pending,
Return to pending for Done/Archive, Edit for content, and secondary More actions
for Archive or Move to Trash. Leaving Edit flushes the same guarded draft logic
and returns to details; closing details returns focus to the originating card.
Status feedback names the card and offers an explicit inverse such as Undo complete.
Last-action Undo is session-local; the Done/Trash recovery routes persist.

Title syntax: `(A)`–`(Z)`, `+project`, `@context`, `key:value`. Stored metadata is
retained when a shortcut is omitted. Markdown preview is sanitized. Done, Archive
and Trash are distinct; Trash recovery is explicit. Changes autosave after 380ms.
Close/Escape and editor keyboard navigation first flush the latest owner-bound
draft to the durable local outbox. Invalid titles offer Keep draft & leave,
copy or deliberate discard; retained drafts remain recoverable after reload.
“Saved locally” is not a server acknowledgement.
Unsent edits and rejected revisions remain available as drafts.

There is one search field. This view filters the active view; All cards searches
Pending, Done and Archive, including `#short_id`, `+project` and `@context`.
Cmd/Ctrl-K focuses that field in All cards scope. Arrows choose results, Enter
opens details, and Escape returns to This view. Trash is a separate view.
Notes, Archive, All and project/context filters remain under More views.
Share board, Trash and keyboard help live in More.

Cmd/Ctrl-N creates; Enter completes or returns a card to pending;
Backspace trashes; Shift-P previews; 1 returns to the board; 2 edits;
Shift-F focuses filters; Alt-arrows/HJKL pan; Alt +/- steps the board zoom through
50, 75, 100, 125, 150, 200 and 240%; Alt-0 resets to 100% centered on the cards;
Shift-0 centers at the current zoom; R retries sync. Reset view and the zoom
buttons sit in the always-visible board toolbar, and clicking the GRID percentage
also resets. Standard Cmd/Ctrl +/-/0 control browser content zoom. Pinch on the
desktop canvas zooms continuously from 50% to 240%; pinch still zooms page content
on the phone review screen.
Cmd/Ctrl-Q remains the browser/OS command. Plain Tab traverses web controls.
Filter, selected card, preview and panel disclosure preferences persist on this
browser/origin, separately from card data. Camera persistence remains local.
Activity shows the newest 24 committed actor/item/action groups; consecutive
matching saves coalesce without evicting unrelated entries. Selecting an entry
opens its current card without changing status. Counts exclude Trash and tag
counts include only open work. No live-agent connectivity is inferred.

Trash offers a two-step **Delete forever** confirmation. CLI equivalent:
`fridgie purge ID --confirm`. Permanent purge removes active board content and
its historical operation payloads, retaining a content-free ID/revision marker.
It cannot erase already downloaded device drafts, independent backups or
physical SQLite free pages. See the data semantics below.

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
npm run test:recovery
npm run test:editor
npm run test:parity
npm run test:tls-qr
npm run test:origins
npm run test:cli
npm run test:views
npm run test:mobile
npm run test:swipe-body
npm run test:interactions
npm run test:ux
npm run test:ui-audit
node scripts/verify-review-undo.mjs
```

All test databases are freshly generated under ignored `.fixtures/` or the
runtime fixture's ignored `.runs/`. No real user database is accessed. Browser
checks use the installed Mac Chrome with fresh profiles and genuine rendering,
but **synthetic** mouse/pointer/keyboard input, not native iOS/Android touch.
The body-swipe suite uses trusted CDP emulated touch, including measured vertical
scrolling and two-finger browser pinch zoom. This is not a physical phone pass.
Tests write structured receipts/screenshots in `docs/artifacts/`; execution
output belongs in `~/code/fridgie-runner/logs/`.
The recovery suite uses actual elapsed 1/2/4/8/16-second timers, plus an 18-second
quiet window. TLS/QR verification uses a private ephemeral self-signed local
certificate and macOS Vision/Swift for offline decoding, not a native phone scan.

The runtime fixture was copied to `claw` and exercised under celld 0.6.2, then
compared with official Wrangler on Mac. See
[`runtime-comparison.md`](docs/artifacts/runtime-comparison.md).

## Data and deployment

Live at [fridgie.liu.nz](https://fridgie.liu.nz). See
[`docs/data-and-deployment.md`](docs/data-and-deployment.md) for versioning,
backups, repeatable board migration, import constraints and separate deployment
identities. `cloudflare.config.ts` holds the Worker bindings, custom domain and
one SQLite Durable Object; after `npx cf auth login`, `npm run build && npm run
deploy` publishes it. `wrangler.json` remains the local template.

Licensing: [LICENSE](LICENSE) (Apache-2.0), [NOTICE](NOTICE) and
[public/THIRD_PARTY_NOTICES.md](public/THIRD_PARTY_NOTICES.md) for bundled
third-party material. Design notes: [docs/reference-inventory.md](docs/reference-inventory.md).
Full accepted scope: [PLAN.md](PLAN.md).
