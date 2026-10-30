# Board reference crosswalk

Source: supplied read-only archive subset of commit
`3fb4a6830e159d130d6d3eb15f6aba8008400864`, Apache-2.0,
`~/code/fridgie-runner/reference`. No edits to original Board.

| Actual source | Behavior inspected | Acceptance |
|---|---|---|
| `assets/web/board.html` shaders and note mesh | WebGL2 grain/grid, index-card texture, curl geometry, particles and ripples | BOARD-01, BOARD-03, MOB-02 |
| Same, interaction/camera | Rotated die-cut hit testing, 18px edge grab, inward curl, 0.92 commit threshold, final-only move, pointercancel rollback, pan/zoom | BOARD-02, BOARD-03 |
| Same, bridge/dispatch | Full snapshot, keyed update, select, completion, deleted, reflow, camera, reduced motion | BOARD-01, MOB-09 |
| `crates/board-core/src/model.rs` | Priority A-Z, unique projects/contexts, identifier metadata excluding slash values, five paper colors, deterministic board slots and rotation | EDIT-02, MOB-08 |
| `crates/board-core/src/db.rs` | SQLite schema v2, soft deletion separate from status, immediate transactions, event sequence, title/body search, exact stored positions | EDIT-03, EDIT-04, DATA-04 |
| `crates/board-cli/src/main.rs`, `tests/cli.rs` | CLI inventory (further port pending) | CLI-01 |
| `SPEC.md`, `README.md`, `docs/cli-agent-guide.md` | Remaining native UI/business inventory must be completed against implemented flows | RUN-02 |

Final byte-integrity checking found the supplied directory had only 86 of 463
files. All 86 matched the pinned commit, including every reused renderer/model/
test file. It was not modified. The complete archive was recovered offline from
the local Git object into the separate read-only directory
`~/code/fridgie-runner/reference-complete-3fb4a683`, with all 463 regular
files byte-verified. See `artifacts/reference-integrity.json`.

The recovered source **does** contain `crates/board-desktop` and
`crates/board-nsh`, fonts, scripts and vendored native libraries. Initial
runtime.rs inspection confirms save acknowledgement ownership/revision handling
and unsaved-draft recovery not yet ported by Fridgie. The full native crosswalk
must continue from this recovered source; RUN-02 is not complete.
Mobile review ordering remains separate from spatial layout.
