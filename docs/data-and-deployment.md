# Data and deployment

## Terms and versions

- **Card**: task or note, stable full ID plus four-character short ID.
- **Status**: `open`, `done`, `archived`. Trash is a separate `deleted_at`
  tombstone, never an ordinary status.
- **Revision**: per-card integer, starts at 1; every successful mutation adds 1.
- **Sequence**: board-wide successful-change sequence. A repeated operation or
  repeated import does not add another change.
- **Operation**: unique ID, card ID, base revision, action and validated fields.
- **Event**: committed action, self-reported actor (default `user`), content-free
  semantic payload and independent monotonic sequence. Imports label actor `import`.
- **Predecessor**: optional `after` operation ID. Success, same card and exact
  resulting base revision are required before a dependent mutation may apply.
- **Purge marker**: content-free permanently reserved card ID and last revision.
- **Draft**: complete rejected operation, retained rather than overwriting.
- **Pass**: device-local review ordering. First left appends once, second left
  retains in remainder. It is not a due-date edit or spatial layout.

Worker SQL schema is **3**, recorded in `schema_version`; tables are `settings`,
`sessions`, `rates`, `items`, `operations`, `changes`, `imports`, `purged`,
`item_events` and `activity`. The additive version-1 upgrade creates `purged`;
the version-2 upgrade adds the journal and bounded activity projection, without
rewriting cards, sessions or receipts. Earlier history is not fabricated.
IndexedDB
`fridgie-v1` is version **1**. CLI device and export formats are version **1**.
Initialization is additive/idempotent. No destructive upgrade or migration of real
data has been run. Future versions require an explicit tested migration.

The one Durable Object is the only authoritative writer. SQL transactionSync
atomically records a mutation and its receipt. A duplicate operation ID returns
the original result before permanent purge; a changed payload using the same ID is rejected. Stale
revisions become retained drafts. Even a matching-revision ordinary edit cannot
resurrect a tombstone; only explicit `restore` can. Tombstones and permanent
purge markers are retained indefinitely. Operation receipts and journal events
use bounded retention (latest 10,000 receipts and 50,000 events), enough for
normal offline retry and CLI catch-up; a device offline longer than those
windows refreshes instead of replaying an evicted receipt. Explicit purge requires a matching trashed
revision, removes the row and scrubs that card's prior receipt payloads/results.
Those old operation IDs subsequently reject rather than replay content.
The purge operation itself remains idempotent. Its content-free marker is
permanent: create, restore and additive import cannot reuse that full ID.
Connected caches merge these markers before considering any item/old reply.
This is logical content removal, not forensic secure erasure of SQLite free
pages, existing backups, offline devices or independently retained user drafts.

Browser IndexedDB writes the operation before attempting HTTP. Queued operations
are overlaid on the last server snapshot. Server items merge by nondecreasing
revision; WebSocket notifications carry a normal mutation's card and activity
event so peers apply it without fetching the whole board, while imports and
sequence gaps trigger a full snapshot refresh. Five retry delays (1/2/4/8/16s) are bounded per
running client; online/manual Retry resets the budget. The queue remains durable
after retry exhaustion. Body editors pin their opening revision and advance only
along their own durable operation chain, not an unrelated remote snapshot.
The server rejects descendants of a failed save, even if their predicted base
happens to equal a later remote revision. This also protects undo operations
from undoing an action that never committed.

Every response carries a restrictive Content-Security-Policy, same-origin frame
policy, nosniff, no-referrer and a minimal Permissions-Policy; HTTPS responses
also send HSTS. The CSP allows the board renderer's bundled inline script/style
and same-origin WebSocket only.

Operation receipts are retained for the latest 10,000 operations and the
journal for the latest 50,000 events. This bounds local storage while keeping
normal retry, conflict and CLI-watch windows; a device offline longer than
those windows may need a fresh sync. Permanent purge markers are never pruned.

The same successful SQL transaction records one `item_events` row and updates a
24-entry `activity` projection. Duplicate/rejected operations emit no event;
each imported card gets a `created` event once, without altering the original
card fields. Journal sequence is independent of board change sequence, because
one import is one board change but may create many events.
Authenticated `GET /api/journal?after=SEQ&limit=N` returns ascending events,
with a validated nonnegative safe-integer cursor and limit 1–100.
The payload records changed field names/status/layout, never title/body copies,
credentials or entire operations. Purge therefore leaves only content-free
historical identity/action records. Activity retains the latest consecutive
actor/item/action group and truncates at 24 groups, not 24 raw saves.
The browser uses this projection in the authenticated snapshot and caches it
for offline reading; it derives titles from current cards, never purged content.
Actors are caller-provided labels, not authenticated identities or a promise
that a live agent is connected.
Cards also retain their latest mutation's actor label, as native structured
output does. This optional field is preserved by export/migration; older
version-1 exports without it still validate without invented historical actors.

CLI watch captures a starting journal cursor before subscribing, then catches up
after subscription/reconnect. Each read is bounded to 100 events, with catch-up
bounded by that refresh's latest snapshot sequence. The in-process cursor
survives transport/runtime disconnects, not termination of the CLI process:
record the last output `seq` and use `--after` to resume explicitly.
JSON stdout contains events only. `--snapshots` is an explicit alternative,
not historical-event compatibility. Logical board backups exclude both journal
and activity; imported backups start a new deployment's history.

Every editor instance uses a separate owner ID and monotonic typing generation.
Input is persisted to an owner-bound recovery record immediately, then debounced
380ms into the outbox. Local enqueue clears only that owner's matching generation.
Close/navigation flush continued typing before unmounting. Local persistence or
validation failure leaves the editor mounted. Reload exposes unsaved records for
explicit recovery; it never automatically replays another live tab's draft.
Recovery copies keep the original until explicit discard. Network conflicts keep
complete rejected operations. Local durability is not a server acknowledgement.

Browser/origin-local `fridgie-view` preferences persist filter, selected identity,
preview and card-index/activity disclosures. Data is validated/projected on read;
malformed or unavailable storage falls back without vetoing card persistence.
Native window bounds and NSH left/right panel geometry are web adaptations,
not emulated native windows. The existing `fridgie-viewport` camera key remains
separate from card coordinates and the finite review queue.

## Logical backups and migration

Use a device already authenticated to the intended board:

```sh
node cli/fridgie.mjs export --file .fixtures/backup.json \
  --device .fixtures/local/device.json
node cli/fridgie.mjs import --file .fixtures/backup.json \
  --device .fixtures/another-board/device.json
node cli/fridgie.mjs migrate-board \
  --sqlite .fixtures/synthetic-board.sqlite --file .fixtures/migrated.json
node cli/fridgie.mjs import --file .fixtures/migrated.json \
  --device .fixtures/another-board/device.json
```

Exports are canonical logical backups of all cards, including bodies, metadata,
statuses, timestamps, tombstones, positions, rotations, stacking and revisions.
They exclude keys, sessions and operation history. Exports require a drained
outbox; retain the private device file separately if it contains unsent work or
conflict drafts. Backups are plaintext, mode 0600. Keep independent copies in
storage you control; no upload is performed.

Imports are additive and atomic, never silent overwrite. Reimporting identical
canonical data is a no-op, including after subsequent edits/recovery. A different
import colliding with existing full or short IDs returns 409 without replacing
anything. Distinct imports containing purged IDs also reject; a previously
imported identical fingerprint remains a no-op, never a resurrection.
Restore a backup to a fresh deployment. Export
schema remains 1 and omits purge markers; restoring to a fresh deployment is an
explicit new board, not authority to resurrect content on the original board.
Maximum import body is 5 MB;
unsupported schemas or invalid entries are rejected.

The migrator opens only the explicitly supplied SQLite file with `readOnly:true`,
supports old-board schema 1 and 2, and refuses newer/unknown versions. Schema 1
has no `deleted_at`, so it becomes null. Source data is not reparsed through title
syntax. Exact stored content/status/layout/count/timestamps are preserved. Legacy
transient `peel_amount` and event history are not part of the Fridgie card
format; a valid stored `actor` label is preserved. The output file must not
already exist. It is deterministic; importing
repeated migration output does not duplicate cards. Tested only with generated
synthetic databases, with source hash unchanged. Stop the source application and
use a consistent backup including its WAL when operating on your own data later.

## One deployment, one identity

`wrangler.json` binds one SQLite `Board` class and same-origin static assets.
There is no board directory, account system, role service, D1 or OAuth. Every valid
key holder can edit the one board.

For a separate deployment, give its template a distinct Worker name/address and
`BOARD_NAME`, and build its own assets:

```sh
VITE_BOARD_NAME=Kitchen VITE_BOARD_ID=kitchen npm run build
```

The build writes a distinct document title, manifest name/ID and generated PWA
icon. Set the deployment template's `name` and `BOARD_NAME` to match. Use separate
deployments/origins, not path-based board directories. Distinct Kitchen/Garden
builds were exercised on actual separate local origins, including host-only
cookie, IndexedDB and offline-shell isolation. Cookies are not isolated by port:
the check uses distinct loopback hostnames, not merely two ports on one host.
Cloud addresses and installed native PWA identities have not been exercised.
The service worker precaches a generated build asset inventory during install,
so first-visit offline reload does not require a second online visit.

Generate a 256-bit initial key with `fridgie init`; configure the deployment's
`BOARD_KEY` using its secret mechanism outside source control. Do not paste it into
`wrangler.json`. No secret upload or cloud deployment has been attempted here.
After first initialization the DO owns the key hash; changing the bootstrap
environment variable is not rotation. Use authenticated Rotate in Share.

HTTPS sessions set `Secure; HttpOnly; SameSite=Strict; Path=/`. Plain HTTP exchange
is allowed only for loopback local development; non-loopback HTTP is rejected.
The HTTPS cookie and authenticated WSS branch are exercised with a local
self-signed test certificate, not production TLS certification. Generated QR PNGs
are decoded offline with macOS Vision and exchanged in a fresh browser context;
this is not evidence of native phone scanning or installation.
Browser mutation/upgrade origins must match exactly. CLI uses Bearer device
credentials, never a board key in a URL or argument. WS attachments contain only
the session hash; broadcast/message handling checks validity. Rotation closes
existing sockets and revokes previous sessions. No key is returned in an export.

Local development is loopback only. The celld proof does not authorize exposing
an unauthenticated operator port or deploying a self-hosted production runtime.

## Cloudflare CLI deployment

The production cf CLI configuration is cloudflare.config.ts; wrangler.config.ts
sets the asset build directory. wrangler.json remains the local fixture template.
Both configurations use one SQLite Board and route /api/* through the Worker.
Run npm run build, npm run check, then cf deploy --dry-run before deployment.
Supply BOARD_KEY using cf deploy --secrets-file with a private .env file outside
this repository. Never commit that file or real board exports/device files.
The account must remain on Workers Free; do not add a paid subscription. SQLite
Durable Objects are supported on Free, and exceeding Free limits fails requests
rather than enabling paid overage. Observability persistence is disabled here.
