# Renderer and model reference notes

Source: supplied read-only archive subset of commit
`3fb4a6830e159d130d6d3eb15f6aba8008400864`, Apache-2.0,
`~/code/fridgie-runner/reference`. No edits were made to the reference sources.

| Actual source | Behavior inspected | Acceptance |
|---|---|---|
| `assets/web/board.html` shaders and note mesh | WebGL2 grain/grid, index-card texture, curl geometry, particles and ripples | BOARD-01, BOARD-03, MOB-02 |
| Same, interaction/camera | Rotated die-cut hit testing, 18px edge grab, inward curl, 0.92 commit threshold, final-only move, pointercancel rollback, pan/zoom | BOARD-02, BOARD-03 |
| Same, bridge/dispatch | Full snapshot, keyed update, select, completion, deleted, reflow, camera, reduced motion | BOARD-01, MOB-09 |
| `crates/board-core/src/model.rs` | Priority A-Z, unique projects/contexts, identifier metadata excluding slash values, five paper colors, deterministic board slots and rotation | EDIT-02, MOB-08 |
| `crates/board-core/src/db.rs` | SQLite schema v2, soft deletion separate from status, immediate transactions, event sequence, title/body search, exact stored positions | EDIT-03, EDIT-04, DATA-04 |
| `crates/board-cli/src/main.rs`, `tests/cli.rs` | CLI commands and native addressing/editor/journal semantics | CLI-01 |
| `SPEC.md`, `README.md`, `docs/cli-agent-guide.md` | Native UI/business inventory completed against full sources below | RUN-02 |

Final byte-integrity checking found the supplied directory had only 86 of 463
files. All 86 matched the pinned commit, including every reused renderer/model/
test file. It was not modified. The complete archive was recovered offline from
the local Git object into the separate read-only directory
`~/code/fridgie-runner/reference-complete-3fb4a683`, with all 463 regular
files byte-verified. See `artifacts/reference-integrity.json`.

## Complete native source crosswalk (start of continuation 002)

Inspected the recovered exact archive, not an inferred web-only substitute.
Paths below are relative to `reference-complete-3fb4a683`. This inventory is
source evidence, **not** evidence that Fridgie already passes each behavior.

| Native source and anchor | Observable contract | Fridgie mapping / remaining gate |
|---|---|---|
| `crates/board-desktop/src/main.rs`, `platform.rs`, `board_webview.rs` | Workspace startup, native chrome/lifecycle and bridge; board is default, hidden surfaces cannot own shortcuts | Direct browser board/iframe bridge; native window integration is intentionally replaced by web/PWA lifecycle (DEP-01, PWA-01) |
| `workspace.rs::note_changed`, `queue_draft_save` | 380ms debounce; text bound to owner ID, generation and saved base; proactive recovery while typing | PARITY-01: initially explicit Save only |
| `workspace/runtime.rs::drive_intents`, `drain_workers`, `owns_draft` | Serialized writes; dirty owner saved before select/filter/new/status/delete/close; stale acknowledgement cannot clear newer typing or another owner; continued typing advances base | PARITY-01; server revisions/conflict drafts already SYNC-05/09, but these alone do not establish editor parity |
| `workspace/runtime.rs::RecoveryWorker`, `recover_drafts` and tests | Each live writer owns its recovery copy; matching-base replay only; changed/trashed/missing owner keeps draft; failed close remains editable and retryable | PARITY-01: browser recovery must use separate per-editor identities, not a shared last-draft slot; IndexedDB/outbox replaces native filesystem/kernel lease |
| `workspace.rs::refresh_palette_hits`, `accept_palette`, `palette_matches` | Global non-trash open/done/archived search, title/body, `#short_id`, `+project`, `@context`; status labels; wrap arrows; Enter selects without reopening completed card; IME Enter ignored | PARITY-02; existing filter-scoped inline search is not equivalent |
| `workspace.rs::key_bindings` | Cmd/Ctrl K palette, N new, Enter complete/reopen, Backspace trash, Shift-P preview, 1 board, 2 editor, Shift-F sidebar; Alt-Up/Down filter cycle; Alt arrows/HJKL pan (96px); +/- zoom (1.12), 0 reset, Shift-0 center; R refresh; Tab/Shift-Tab; Escape; list arrows | PARITY-02; current core bindings insufficient. Cmd/Ctrl-Q belongs to browser/OS, cannot promise browser tab termination; native sidebar focus maps to web filters, native window geometry not applicable |
| `workspace.rs::undo_complete`, `undo_delete`, `runtime.rs::finish_action` | Independent last-completion and last-deletion targets; reopen/restore invalidates matching target; deletion of completed undo target clears it; no cross-target retargeting | PARITY-03; native has separate single-entry histories, not arbitrary multi-level undo; initial Fridgie eight-second latest-action undo is narrower |
| `workspace.rs::purge_from_trash`, `runtime.rs::Intent::Purge`; core `db.rs::purge_item` | Two-step confirmation in Trash; permanent content removal; undo target cleared | PARITY-04; Fridgie additionally needs persistent purged-ID/revision protection and cache invalidation so stale offline create/restore/import cannot resurrect content |
| `workspace.rs::render_editor`, `toggle_priority`, `paint_selected`, `editor_title` | Markdown preview, five paper colors, full title tags/metadata, priorities A-Z; explicit edit targets stable owner | EDIT-01/02; editor options implemented; autosave acknowledgement remains separate |
| `crates/board-nsh/src/lib.rs::Filter`, `Sidebar::rebuild`, `validate_event`; `ui.rs` | Open/Done/Notes/project/context filters; Notes includes task with nonempty body; live counts/tag lists; validated IDs; activity bounded to 24 and coalesced | EDIT-03, PARITY-02; Fridgie currently has status + text search, not full counted/tag sidebar/activity feed |
| `workspace.rs::sync_board`, `handle_board_event`, camera actions | Selected ID in snapshot; final move/layout only; cancel rollback; persisted camera; reflow explicit; search overlay does not distort camera; reduced motion | BOARD-01/02/03, MOB-08/09 already exercised; mobile finite pass is Fridgie-specific, never spatial reflow |
| `workspace/runtime/ui_tests.rs` | Adversarial delayed save/delete/complete, stale ack/IPC, rapid selection, failed close/copy, continued typing, archived search detail, independent undo, hidden-focus/compact resize, IME composition | PARITY-01/02/03 regression checklist; tests read as behavioral specification, not claimed as executed native binaries |
| `crates/board-cli/src/main.rs::Command`, `tests/cli.rs` | Add/list/note/show/priority/title/status/move/trash/restore/archive; stdin; watch stream; batch IDs, aliases, color/actor/json and `$EDITOR`; purge | CLI-01/03; common commands already tested. Still absent initially: batch IDs, aliases/display-index resolution, actor/color options, external editor and structured watch events. CLI-01 stays incomplete until explicitly covered or documented scope decision |
| `crates/board-cli/src/main.rs::watch` | Continuous event stream with sequence/action/actor/payload, no lost events between polls | SYNC-07, CLI-03; Fridgie notifications trigger authoritative snapshot refresh; must catch up after reconnection, not assume payload is current state |
| `crates/board-desktop/src/a11y_tests.rs`, `workspace.rs` focus routes | Reachable visible controls, focus restoration, dialog-owned traversal and labels; hidden editor never receives focus | EDIT-06, PARITY-02; rendered keyboard evidence required separately |

Native NSH/GPUI/vendor/font implementation is not portable business logic and is
not copied into the web build. Its filters, mutation ownership, recovery and
focus contracts above are portable. Full parity remains an explicit gate, not
waived by completing this inventory. Mobile review ordering stays independent
of spatial layout. Native iOS/Android touch and actual PWA installation remain
unverified without device access.

## Continuation 002 resolution

The table records the gaps discovered before implementation. At handoff,
PARITY-01–04 have exercised portable implementations: owner/generation recovery
and causal autosave, global palette/keymap, independent undo targets and confirmed
purge. `scripts/verify-editor.mjs` and `verify-parity.mjs` exercise these through
actual browser/API/SQLite state. `verify-recovery.mjs` covers real timed retry,
watch/reconnect/stdin, CLI purge confirmation and watcher revocation.

Notes/project/context destinations and tag counts are implemented; native window
geometry, the full counted NSH sidebar/activity feed and persistent view
preferences are not reproduced. CLI-01 stays incomplete for the differences
listed above. See `artifacts/continuation-002-results.json` for exact receipts,
not an implication that completing this inventory establishes full native parity.

## Continuation 003 resolution

The earlier gap table is historical. `verify-cli.mjs` now exercises native aliases,
default/open-list ordering and display indexes, exact full/short/numeric identity
precedence, whole-batch pre-resolution/dedup/rejection, color/actor/JSON options,
external VISUAL/EDITOR flow and real action/actor/payload journal output.
The CLI `set_title` path preserves omitted priority/tag sets while replacing
explicit nonempty sets, unlike the editor's authoritative tag sets. This was
checked against `db.rs::set_title`, not inferred only from the command parser.
Archive preserves the completion timestamp; reopen clears it.

`worker/index.ts` schema 3 commits journal and bounded activity atomically with
each successful mutation. Watch retains its event cursor through restart,
paginates at 100, catches up after reconnect and supports explicit `--after`.
`--snapshots` is a separate compatibility mode. Journal/actor semantics do not
claim trustworthy user identity or native IPC transport.

`verify-views.mjs` covers portable filter/selection/preview/disclosure persistence,
open/Done/Notes/tag counts, activity selection, newest-first 24-group truncation,
consecutive actor/item/action coalescing, purge-safe titles and offline reload.
The activity projection is persisted separately from the lossless event journal;
250 repeated matching saves do not push unrelated entries out of the panel.
No fake agent-connectivity indicator is supplied.

Intentional web adaptations: explicit device/deployment instead of nearest
workspace discovery; same-origin HTTP/WS instead of native SQLite/IPC; strict
revision conflicts and durable outbox; board-coordinate bounds 8–6000;
confirmed purge only after Trash; portable filter/disclosure controls instead of
native window bounds/NSH panel geometry. Plain piped output has no ANSI codes.
VISUAL/EDITOR is one executable path, like the pinned native implementation,
with safer private unique temporary files and cleanup on failed editing.
Old native event history is not migrated or invented during an upgrade.

Exact exercised receipts and remaining native-device/mutation gates are in
`artifacts/continuation-003-results.json` and `STATUS.md`.
