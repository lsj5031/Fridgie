# Data and deployment

## Terms and versions

- **Card**: task or note, stable full ID plus four-character short ID.
- **Status**: `open`, `done`, `archived`. Trash is a separate `deleted_at`
  tombstone, never an ordinary status.
- **Revision**: per-card integer, starts at 1; every successful mutation adds 1.
- **Sequence**: board-wide successful-change sequence. A repeated operation or
  repeated import does not add another change.
- **Operation**: unique ID, card ID, base revision, action and validated fields.
- **Predecessor**: optional `after` operation ID. Success, same card and exact
  resulting base revision are required before a dependent mutation may apply.
- **Purge marker**: content-free permanently reserved card ID and last revision.
- **Draft**: complete rejected operation, retained rather than overwriting.
- **Pass**: device-local review ordering. First left appends once, second left
  retains in remainder. It is not a due-date edit or spatial layout.

Worker SQL schema is **2**, recorded in `schema_version`; tables are `settings`,
`sessions`, `rates`, `items`, `operations`, `changes`, `imports`, `purged`. The
additive version-1 upgrade creates `purged` and normalizes the version row,
without rewriting card data, sessions or receipts. IndexedDB
`fridgie-v1` is version **1**. CLI device and export formats are version **1**.
Initialization is additive/idempotent. No destructive upgrade or migration of real
data has been run. Future versions require an explicit tested migration.

The one Durable Object is the only authoritative writer. SQL transactionSync
atomically records a mutation and its receipt. A duplicate operation ID returns
the original result before permanent purge; a changed payload using the same ID is rejected. Stale
revisions become retained drafts. Even a matching-revision ordinary edit cannot
resurrect a tombstone; only explicit `restore` can. Tombstones and operation
receipts have no automatic GC, deliberately preventing old offline operations
from silently resurrecting data. Explicit purge requires a matching trashed
revision, removes the row and scrubs that card's prior receipt payloads/results.
Those old operation IDs subsequently reject rather than replay content.
The purge operation itself remains idempotent. Its content-free marker is
permanent: create, restore and additive import cannot reuse that full ID.
Connected caches merge these markers before considering any item/old reply.
This is logical content removal, not forensic secure erasure of SQLite free
pages, existing backups, offline devices or independently retained user drafts.

Browser IndexedDB writes the operation before attempting HTTP. Queued operations
are overlaid on the last server snapshot. Server items merge by nondecreasing
revision; WebSocket notifications trigger refresh, including notifications
received during a running sync. Five retry delays (1/2/4/8/16s) are bounded per
running client; online/manual Retry resets the budget. The queue remains durable
after retry exhaustion. Body editors pin their opening revision and advance only
along their own durable operation chain, not an unrelated remote snapshot.
The server rejects descendants of a failed save, even if their predicted base
happens to equal a later remote revision. This also protects undo operations
from undoing an action that never committed.

Every editor instance uses a separate owner ID and monotonic typing generation.
Input is persisted to an owner-bound recovery record immediately, then debounced
380ms into the outbox. Local enqueue clears only that owner's matching generation.
Close/navigation flush continued typing before unmounting. Local persistence or
validation failure leaves the editor mounted. Reload exposes unsaved records for
explicit recovery; it never automatically replays another live tab's draft.
Recovery copies keep the original until explicit discard. Network conflicts keep
complete rejected operations. Local durability is not a server acknowledgement.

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
supports old Board schema 1 and 2, and refuses newer/unknown versions. Schema 1
has no `deleted_at`, so it becomes null. Source data is not reparsed through title
syntax. Exact stored content/status/layout/count/timestamps are preserved. Legacy
`actor`/transient `peel_amount` and event history are not part of the Fridgie card
format. The output file must not already exist. It is deterministic; importing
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
