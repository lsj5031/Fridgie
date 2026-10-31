# Fridgie: synthesized Undo and usability critique

Method: coordinator-supplied independent assessments, A read before B. Single implementation writer; no recursive implementation agents.

Target: `src/main.tsx`, editor, sharing, search and utility chrome at trusted `516fd6b1c39ddfbabc1fc2416ea3ef05a5bec3a1`. Impeccable pinned to `df3a4abe7d0840d5f60324812c432e00b66a4e75`. Operate mode, incumbent visual truth. No PRODUCT/DESIGN setup needed or new design system authorized.

## Design specificity and overall impression

This is a shared paper board, not a generic task dashboard. Its desktop positions preserve household spatial memory. Mobile deliberately offers one top sheet, with right-complete and left-later. Warm paper, serif card text, blue marks and the original tear belong together. Preserve Solid 2 and the renderer.

The main problem is that disappearance communicates more clearly than recovery. Make the consequences as legible as the paper, without adding navigation, decorative layers, dependencies or a new board taxonomy.

## Design health before fixes

Design judgments, not usability-test measurements. All ten heuristics apply.

| # | Heuristic | /4 | Main gap |
|---|---|---:|---|
| 1 | Visibility of system status | 2 | Loading resembles pass complete; generic action feedback |
| 2 | Match with the real world | 3 | Strong paper metaphor; technical recovery language |
| 3 | User control and freedom | 1 | Recovery disappears; invalid dirty editor traps users |
| 4 | Consistency and standards | 3 | Sharing lacks the other dialogs' keyboard contract |
| 5 | Error prevention | 3 | Real owner-bound drafts and guards, incomplete exit choices |
| 6 | Recognition rather than recall | 2 | Lasting recovery hidden in a different view/disclosure |
| 7 | Flexibility and efficiency | 3 | Useful keyboard, search, gestures and placement |
| 8 | Aesthetic and minimalist design | 3 | Quiet content, crowded utility chrome |
| 9 | Error recognition and recovery | 2 | Raw codes/payloads; repair requires staying in editor |
| 10 | Help and documentation | 2 | Gesture guidance exists; recovery is not contextual |
| **Total** | | **24/40** | **Acceptable, targeted fixes required** |

## What works

1. The large top sheet makes mobile reading unambiguous. Explicit Later/Edit/Done actions keep gestures optional.
2. The free desktop board preserves actual positions. Fix overlays, not the board's spatial model.
3. Safety is substantive: owner-bound IndexedDB drafts, ordered idempotent operations, revision/predecessor guards, explicit restore, two-step permanent deletion and reduced-motion alternatives.

## Priorities, evidence and acceptance

### P1: lasting recovery is hidden from mobile Pending

A found the eight-second general Undo plus separate completion/deletion session records under the desktop-only card index. B actually completed by button and synthesized right swipe, recovered both before timeout, and recovered with keyboard on the body and desktop iframe. After 8.25 seconds the toast was gone, keyboard did not undo, and mobile Pending had no recovery button. Switching to Done exposed the old persistent control and restored the card.

This is evidence of lost discoverability, not proof the inverse operation was broken. B also confirmed text-field Undo stayed native. After editing the completed card, the guarded inverse did not overwrite the newer body; a conflict draft appeared. Do not remove these guards or claim arbitrary edit Undo.

Fix: one persistent, action-specific last-action recovery line on mobile, pass end and desktop; normal Ctrl/Cmd-Z only when the board owns focus. Later gets queue-only Undo, never a server/date mutation. Keep obvious durable Done/Reopen and Trash/Restore routes after reload.

Acceptance: button/swipe, more than eight seconds, deletion/restoration, offline/in-flight predecessor chains, newer-edit rejection, iframe keyboard, native text undo and reload routes. Direction: clarify + harden.

### P1: dirty invalid editor needs an intentional exit

A traced the empty parsed title rejection through Close, Escape, scrim and navigation. This was source-confirmed, not a browser reproduction in B. Untouched empty editors could already close; the defect specifically affected dirty invalid content.

Fix: distinguish saving a valid card from keeping an unfinished draft. Connect an inline title error accessibly. Offer durable Keep draft & leave, confirmed discard of unsaved changes, and retry/copy when local storage fails. Never claim storage succeeded if it did not.

Acceptance: missing, erased and metadata-only titles; exact notes recovered after reload; existing card unchanged by invalid draft; failed writes retain mounted text, copy and retry; recovery owners do not duplicate. Direction: harden + clarify.

### P2: coordinate utility chrome with available space

A identified six squeezed equal scopes, a permanently visible tag selector, hard-coded mobile board offsets and independently positioned bottom panels. B measured mobile scope heights of 29px, Share 33px, New card 35px, search 33px and connection 21px. Main review actions were already 44px.

Expanded desktop panel collisions, 320px, short landscape and 200% zoom were hypotheses, not proven baseline failures. B's post-injection geometry reported mobile document width 492px at viewport 390px; injected detector UI was present, so this does not alone establish app-origin overflow.

Fix: keep Pending/Done/Trash direct, disclose secondary scopes/tags, increase practical touch targets, use actual document layout instead of fixed offsets. Coordinate the index and Activity in a shared layout region, without writing or reflowing saved card positions. Keep keyboard help secondary.

Acceptance: measured targets, no chrome/board overlap at 320/390, short landscape and zoom-equivalent viewport; Done/Trash, expanded scopes and utilities, exact saved positions unchanged. Direction: adapt + layout.

### P2: name loading, empty, deferred and conflict states accurately

A found initial empty review while connection was still connecting, generic “Card updated,” absent Later feedback, raw conflict JSON and lowercase host `open` against renderer baseline `Open`. B observed Later moving the top card without server mutation or toast and a finite pass retaining all three pending cards and calendar metadata.

Loading duration, search-empty ambiguity and renderer baseline were source findings, not B-interactively verified failures. Fix them without changing the renderer.

Fix: hydration/remote readiness gate; separate truly empty, no matches, offline-only emptiness and finite pass completion. Name each action, including Later's still-Pending outcome. Show a readable retained draft and plain recovery steps, with technical payloads under disclosure. Normalize baseline at the host boundary.

Acceptance: delayed IndexedDB/remote reads, truly empty and no matches, finite pass/remainder, rejected draft copy/compare, ordinary baseline empty renderer. Direction: clarify + harden.

### P1: all three dialogs need the same focus contract

A found sharing's modal semantics unsupported by focus entry/trap/return or Escape, editor traversal omitting Markdown links, sharing errors outside the active dialog, and immediate one-click session revocation. These were source findings; B did not exercise sharing or rotate a key.

Fix: a small shared focus helper for existing dialogs, including links, background inertness, Escape and focus return. Keep sharing busy/error feedback local, prevent duplicate requests, explain revocation and require deliberate confirmation. Retain the key if renewal fails after successful rotation.

Acceptance: keyboard entry/Tab/Shift-Tab/return and Escape across editor/search/sharing; preview links; slow/failing rotation and double-submit, only on a synthetic local fixture. Native VoiceOver is unavailable and must not be reported as passed. Direction: audit + harden.

## Cognitive load, personas and emotional journey

Three of eight cognitive-load checks failed: chunking, minimal choices and working-memory support. The six equal scopes were a decision cluster; lasting recovery required recalling a different view and disclosure. Single focus, grouping, hierarchy, sequencing and some progressive disclosure already worked. Many spatial cards are content, not automatically command overload.

- **Casey, interrupted mobile user:** large reading object and action alternatives work; missed timed Undo and an unfinished title leave no visible way back.
- **Jordan, first-timer:** can infer paper and Done, not hidden recovery or what Later does after a second pass.
- **Sam, keyboard/screen-reader user:** useful accessible index and accelerators; sharing focus escapes its promise, preview links break the traversal edge, defer outcomes lack announcements.

Reading is calm and the tear is the peak. A mistaken tear after the toast expires is the valley. Recovery should restore agency, not require interpreting JSON or inventing a title to leave.

## Detector adjudication

Baseline source scan: `detector-src.json` is `[]`, zero findings. That is not a browser pass.

B successfully injected the browser detector on mobile, editor and desktop; the result files report no browser errors and browser closure. Raw findings:

| State | Finding instances | Breakdown |
|---|---:|---|
| Mobile | 13 | 8 undersized UI, 1 low contrast, 1 tiny body, 1 occlusion, 1 heading advisory, 1 cream palette |
| Editor | 12 | 8 undersized UI, 2 tiny body, 1 heading advisory, 1 cream palette |
| Desktop | 6 | 3 undersized UI, 1 low contrast, 1 wide tracking, 1 cream palette |

Counts are finding instances, not unique root causes; the same underlying page appears in the editor scan too.

- **Accept:** functional connection/metadata/footer text below 11px, small hint text and 4.0:1 placeholder contrast. Make these legible without promoting metadata above titles.
- **Accept with context:** footer/Activity occlusion is a real coordination concern visible in the screenshot; post-injection dimensions are not independent overflow proof.
- **Advisory:** balance the synthetic heading naturally. Never rewrite household content to satisfy a detector.
- **Reject as intentional false positive:** cream/beige is the explicitly preserved paper-world surface, not evidence of generic design.
- **Accept narrowly:** wide tracking on sentence-case footer copy; keep tracking only where it helps short uppercase labels.

Final changed-markup and rendered-state detector dispositions belong in the implementation verification report, not retroactively in these baseline counts.

## Provenance and limits

Inputs under `~/code/fridgie-runner/ux/`:

- `assessment-a.md.result`, independent design/source assessment. A used coordinator-supplied production screenshots only as visual truth. No personal content is transcribed or copied here.
- `assessment-b-evidence/*results.json`, `detector-src.json`, `browser-*-findings.json`, geometry, and synthetic screenshots. B used installed macOS Chrome through Playwright, mouse/pointer/keyboard synthesis, real local API/IndexedDB/WebGL, no native phone touch.
- Before comparisons: `assessment-b-evidence/mobile-rest.png` and `desktop-rest.png`, inspected directly during implementation. Synthetic only.

A was completed without B findings. This writer read A first, then B. No completed baseline rerun was necessary. Coordinator supplied completed context setup; no context/setup interviews repeated. No ignore list was supplied in this worktree. No new human-visible detector overlay is claimed by this report: B's screenshots/console JSON are recorded evidence from its own tabs.

B exited at a cleanup-permission boundary after successful browser evidence. Its destructive cleanup was not repeated. Its servers were reported stopped; implementation inspected listeners before starting independent fixtures. An unrelated listener at 18799 is not this product's test server and was left alone.

No physical iOS/Android, Safari, VoiceOver, user study or production mutation establishes these claims. Source hypotheses above are explicitly separated from observed browser results. Implementation checks must establish their own passes.

Questions skipped: explicit user authorization supersedes critique interviews; all five priorities are authorized, incumbent visual world is binding.
