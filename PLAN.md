# Scope and acceptance

## Product
One deployment opens directly into one board. Separate deployments have distinct names, addresses, manifests and PWA icons. No board directory, accounts, organizations, invitations, roles, OAuth, D1 or Better Auth. All key holders may edit.

## Stack and authentication
Pin Solid 2 (currently next=2.0.0-rc.20; verify live dist-tags and compiler/plugin compatibility), Vite and TypeScript. Worker static assets and API same-origin; single SQLite Durable Object and authenticated WebSocket. Generate long random board key; fragment-only QR exchange immediately clears fragment. Browser uses secure HttpOnly cookie (local HTTP development exception documented); CLI stores device credential with restrictive file permissions. Rotation invalidates previous sessions. Validate API/WS credentials, origin/CSRF boundaries and rate limit key exchange. Never log keys.

## Functional parity
Inventory the pinned reference source, then crosswalk implemented product behavior to stable acceptance IDs. Preserve reusable WebGL2 board/shaders, hit testing, final-position dragging, tear-to-complete, cancellation and reduced motion. Port native editor/UI to Solid. Include task syntax/priority/+project/@context/metadata, Markdown, search/filter, Done/Archive/Trash/recovery, undo where supported, layout/persistence and keyboard flows. Desktop retains the free board. Mobile defaults to a readable card stack with only the top card expanded and a few paper edges underneath. Swipe RIGHT completes with the existing progressive paper-tear effect; swipe LEFT keeps pending and moves to later in the current review queue (assumption; no due-date change). Completing a pass shows pending remainder instead of an endless loop. Tap opens editor. Support threshold/cancel/snap-back, vertical reading versus horizontal swipe, short undo, buttons/keyboard equivalents and reduced motion. Mobile queue order must not overwrite desktop board coordinates. Preserve focused card identity across remote updates, avoid accidental completion while editing/scrolling. Include empty/all-done/one-card and offline swipe/reconnect flows. Do not replace the paper board with generic rectangles to meet tests.

## Sync
IndexedDB cache and durable outbox; unique operation IDs, deduplication and bounded retry. Offline edits survive reload and reconnect. Body conflicts retain drafts rather than silently overwriting. Define version/revision and tombstone behavior so old offline operations cannot resurrect deletion. WebSocket updates all connected devices and CLI. Persist only final drag position. PWA closed does not promise background execution. No CRDT or collaboration cursors.

## Local runtime proof first
celld: ~/Code/experiments/celld-opencode2/bin/celld version 0.6.2. Test HTTP Worker, SQLite DO read/write, restart persistence, authenticated WebSocket upgrade and broadcasts. Compare same fixture with official wrangler dev. Capture real commands/logs; celld alone does not prove Cloudflare compatibility. Do not edit celld or deploy cloud resources.

## Verification and delivery
Add isolated behavior tests for auth/rotation, two-client sync, disconnect/reconnect/outbox reload, duplicate operation IDs, body conflict drafts, deletion followed by stale operations, and drag/tear final state. Use local browser only. Capture real rendered desktop/mobile-width screenshots and gesture phases/recording; label synthetic input versus native touch. Actual iOS/Android device verification remains outstanding without those devices. Never call worker exit acceptance. Retain failed attempts, fix causes and retest.

Provide deploy template and local instructions, schema versions, backups and board export/import roundtrip plus repeatable old-board SQLite migration. Test exact content/status/position/count parity with synthetic fixture. Do not access real user databases.

## Execution
Only one implementation writer. Durable acceptance ledger and evidence in repo docs/artifacts; distinguish passed/failed/blocked/not_run and evidence levels. Each run chooses next verifiable slice, implements/tests/fixes and writes handoff including exact commands, results and remaining work. No publishing/cloud deploy unless separately authorized.
