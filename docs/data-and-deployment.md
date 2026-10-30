# Data and deployment

## Terms and versions

- **Card**: task or note, stable full ID plus four-character short ID.
- **Status**: `open`, `done`, `archived`. Trash is a separate `deleted_at`
  tombstone, never an ordinary status.
- **Revision**: per-card integer, starts at 1; every successful mutation adds 1.
- **Sequence**: board-wide successful-change sequence. A repeated operation or
  repeated import does not add another change.
- **Operation**: unique ID, card ID, base revision, action and validated fields.
- **Draft**: complete rejected operation, retained rather than overwriting.
- **Pass**: device-local review ordering. First left appends once, second left
  retains in remainder. It is not a due-date edit or spatial layout.

Worker SQL schema is **1**, recorded in `schema_version`; tables are `settings`,
`sessions`, `rates`, `items`, `operations`, `changes`, `imports`. IndexedDB
`fridgie-v1` is version **1**. CLI device and export formats are version **1**.
Initialization is additive/idempotent. No destructive upgrade or migration of real
data has been run. Future versions require an explicit tested migration.

The one Durable Object is the only authoritative writer. SQL transactionSync
atomically records a mutation and its receipt. A duplicate operation ID returns
the original result; a changed payload using the same ID is rejected. Stale
revisions become retained drafts. Even a matching-revision ordinary edit cannot
resurrect a tombstone; only explicit `restore` can. Tombstones and operation
receipts currently have no automatic GC, deliberately preventing old offline
operations from silently resurrecting data.

Browser IndexedDB writes the operation before attempting HTTP. Queued operations
are overlaid on the last server snapshot. Server items merge by nondecreasing
revision; WebSocket notifications trigger refresh, including notifications
received during a running sync. Five retry delays (1/2/4/8/16s) are bounded per
running client; online/manual Retry resets the budget. The queue remains durable
after retry exhaustion. Body editors pin the revision at opening, not saving.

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
anything. Restore a backup to a fresh deployment. Maximum import body is 5 MB;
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
build identities were checked locally; cloud addresses and installed native PWA
identities have not been exercised.

Generate a 256-bit initial key with `fridgie init`; configure the deployment's
`BOARD_KEY` using its secret mechanism outside source control. Do not paste it into
`wrangler.json`. No secret upload or cloud deployment has been attempted here.
After first initialization the DO owns the key hash; changing the bootstrap
environment variable is not rotation. Use authenticated Rotate in Share.

HTTPS sessions set `Secure; HttpOnly; SameSite=Strict; Path=/`. Plain HTTP exchange
is allowed only for loopback local development; non-loopback HTTP is rejected.
The HTTPS cookie branch is source-reviewed, not a live production TLS assertion.
Browser mutation/upgrade origins must match exactly. CLI uses Bearer device
credentials, never a board key in a URL or argument. WS attachments contain only
the session hash; broadcast/message handling checks validity. Rotation closes
existing sockets and revokes previous sessions. No key is returned in an export.

Local development is loopback only. The celld proof does not authorize exposing
an unauthenticated operator port or deploying a self-hosted production runtime.
