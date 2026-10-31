# Undo and utility-flow implementation verification

The original implementation record below is preserved for commit `804254d9c0a881d00da7ea571dc8f15861674086`. The later mobile-native continuation, including all eleven source/emulation/hardware dispositions, is in [mobile-native-verification.md](mobile-native-verification.md). Its new evidence does not replace the original passing evidence.

Completed locally on `fix/impeccable-ux`, based on trusted main `516fd6b1c39ddfbabc1fc2416ea3ef05a5bec3a1`. The canonical origin was verified without changing it. Only `~/Code/fridgie-ux` was edited. No push, deployment, production data/credentials access or production key rotation.

The full baseline synthesis, all ten heuristic scores totaling **24/40**, observed B evidence versus source hypotheses, detector adjudication and assessment limitations are in [ux-critique.md](ux-critique.md). This is implementation verification, not a new heuristic rescore or a native accessibility certification.

## Root causes and fixes

1. **Undo lifetime and location differed.** The timed general record disappeared after eight seconds; longer-lived records were hidden from mobile Pending. One session-lived last-action control now remains in the common utility flow, including pass end. Ctrl/Cmd-Z works when board focus belongs to the host or renderer iframe, while text undo stays native. Later restores only the local queue. Expected revision and predecessor remain attached to inverse operations. A newer known revision refuses the inverse; a later server rejection replaces pending feedback with an explicit retained-conflict message. An accepted inverse is confirmed separately. No edit-undo stack is promised.
2. **Valid-card save was also the only dirty exit.** The editor now separates keeping an unfinished draft from saving a valid card. Keep draft & leave waits for durable storage; discard is deliberate and does not erase prior autosaves or an existing card. Inline title validation is associated accessibly. Failed storage retains mounted text with copy and retry. Recovery transfers draft ownership atomically. A title becoming invalid during a queued close cannot create a save loop.
3. **Chrome assumed fixed heights and independent overlay space.** Secondary scopes/tags are disclosed; Pending/Done/Trash remain direct and an active secondary scope is named. Header/nav, board, recovery and utilities use actual document layout, with coordinated index/Activity regions. Frequent controls have measured 44px hit targets. The renderer and stored positions do not reflow with chrome.
4. **Unknown state looked like completion.** IndexedDB/remote readiness now gates initial empty claims. Empty Pending, no matches, finite pass completion and offline-only emptiness have distinct copy. Later explains its still-Pending result. Readable conflict content precedes optional technical details. Host baseline `open` is normalized to renderer `Open`.
5. **Dialogs implemented different keyboard promises.** The existing editor/search/sharing surfaces share a small focus helper, including Markdown links and inert background content. Focus enters and returns predictably; Escape follows each surface's safe close rules. Even when every sharing control is disabled, Tab retains focus in the dialog. Sharing has local errors/busy state, an immediate duplicate-submit latch, explicit revocation confirmation and a QR-generation version guard. A newly rotated key remains available if renewal fails. Rotation tests use only fresh synthetic fixtures.

Solid 2, existing fonts/paper identity, original renderer/tear mesh and shader, mobile right-complete/left-later, desktop coordinates, auth/CSRF, offline outbox, idempotency and conflict guards remain. No dependency, service schema, sync protocol, calendar behavior or renderer implementation changed.

## Commands and observed results

Commands come from `package.json`; no CI workflow was present to extend.

| Command | Result | Coverage |
|---|---|---|
| `npm run check` | Pass | App and worker TypeScript projects |
| `npm run build` | Pass | Production Vite/Solid build |
| `npm test` | 39/39 pass | Existing model, review, keyboard, renderer geometry and interaction tests |
| `npm run test:product` | Pass | Auth/origin/cookie, concurrent idempotency, conflicts, restart, CLI/offline and synthetic revocation |
| `npm run test:editor` | Pass | Autosave, positioned creation, delayed owner/revision chains, offline replay, invalid-draft leave/reload |
| `npm run test:parity` | Pass | Upgrade, palette/IME, iframe shortcuts, last-action and durable recovery, purge/stale clients |
| `npm run test:views` | Pass | Counts, tags, persistent device views, Activity, offline shell and phone layout |
| `npm run test:boundaries` | Pass | Empty/one-card, sanitizer, finite Later, offline swipe/reload and durable action routes |
| `npm run test:recovery` | Pass | Real 1/2/4/8/16s retry budget, online event, CLI exact text, watch/restart/purge/revocation |
| `npm run test:cli` | Pass | Ordered identities, batching, trash, external editor, journals, reconnect and upgrade |
| `npm run test:browser` | 15 checks pass | Final full rendered regression: progressive tear, cancel, reading scroll, offline shell, conflicts, exact moves, iframe shortcuts, reduced motion |
| `npm run test:tls-qr` | Pass | Synthetic loopback TLS/cookies/WSS and actual QR decoded offline by macOS Vision |
| `npm run test:ux` | 12 scenario groups pass | New focused suite below |

New `scripts/verify-ux.mjs` uses the existing local-runtime helper and Playwright, not source assertions. It tests:

- delayed IndexedDB **and** remote read before truly empty;
- Done and synthesized right swipe, **8.3-second** persistent recovery and Cmd-Z;
- local-only Later, Undo Later at pass end, exact metadata/coordinates and finite remainder;
- offline complete/inverse predecessor chain, reconnect once to Pending;
- held in-flight operation plus concurrent edit, `conflict` and `predecessor-failed`, readable recovery and truthful rejected-Undo feedback;
- deletion recovery after 8.3 seconds and Done/Reopen plus Trash/Restore after reload;
- untitled and metadata-only drafts, deliberate exit/discard, exact reload recovery and no duplicate owner;
- injected local-write failure, exact retained text, no false kept message, clipboard copy and successful retry;
- native editor text undo, preview-link focus containment, actual review-link tap, inert background and editor/search entry/return/Escape;
- desktop iframe Ctrl-Z, native search undo and newer-revision refusal;
- measured 320×700, 390×844, short 700×360 and 720×500 zoom-equivalent layouts, Pending/Done/Trash, expanded scopes and both utilities;
- sharing entry/trap/return/Escape, deliberate cancel/confirm, in-dialog error, disabled-all-controls focus, slow double-submit prevention and synthetic-only successful rotation.

Across all 12 measured scope/viewport combinations: **zero horizontal overflow**, frequent target minimum height **44px**, minimum width **44px**, main content below actual navigation. Exact card positions remained unchanged. The two expanded desktop utility boxes did not overlap.

Existing suites were updated only where the authorized interaction contract changed: disclosure selectors, empty-state wording, readable conflict markup, deliberate invalid-draft exit and last-action Undo versus durable recovery of a superseded action.

## Failures and limitations, not hidden

- Initial concurrent test startup exposed Wrangler's shared internal socket: `Address already in use (socket "direct:1:default")` in parity/views, despite separate HTTP ports. Those runs did not establish product failures. Subsequent runtime suites ran **serially**, in separate named detached tmux sessions, and passed.
- The first editor rerun found a stale `.card-index summary` selector after help became nested disclosure. It now targets the direct summary. A views retry using `includeHidden` also included CSS count text in accessible names; the count assertion now reads the real DOM count while hidden. Both passed after harness correction.
- A CDP detector execution was cancelled by the user before launch: `tools.Execute: Tool execution cancelled by user`. It was **not retried**. The final rendered checks use the pinned in-page Impeccable bundle instead. No debugging listener or live-server cleanup workaround was used.
- `mutator` was not installed/exposed. No mutation-tool pass is claimed. Fault-injection browser checks cover the risky storage, predecessor, conflict and slow-request boundaries.
- Native iOS/Android touch, Safari, VoiceOver and hardware/browser chrome/keyboard behavior were unavailable. Synthesized pointers and keyboard on macOS Chrome are not native-device passes. 720×500 is a **200%-equivalent reflow viewport**, not an independently measured browser zoom setting.
- Last-action Undo and the Later queue are session-local. After reload, use durable Done/Reopen and Trash/Restore. Arbitrary edits, movement and a multi-action history are not promised as undoable.
- The unchanged data/origin/runtime adapter suites were not rerun; relevant product, CLI, TLS, editor, views, recovery, browser and boundary suites above were run. No deployment verification was attempted.

## Detector result and adjudication

Final changed-markup command:

```sh
~/code/fridgie-runner/impeccable/.agents/skills/impeccable/scripts/impeccable detect --json \
  ~/Code/fridgie-ux/src/main.tsx \
  ~/Code/fridgie-ux/src/editor.tsx \
  ~/Code/fridgie-ux/src/palette.tsx \
  ~/Code/fridgie-ux/src/sharing.tsx
```

Exit 0, `[]`. The final scan followed the actual markup fixes; provisional scans are not substituted for rendered verification.

Five authenticated synthetic rendered states were scanned through `window.impeccableDetectAsync()` from the exact pinned `crates/live/assets/detect-antipatterns-browser.js`. Injection succeeded. Automatic overlays were disabled, so neither a human-visible overlay nor contrast-on-images certification is claimed.

| Rendered state | Finding instances | Disposition |
|---|---:|---|
| Desktop | 1 | Intentional cream paper background |
| Mobile | 1 | Same intentional palette finding |
| Editor | 1 | Same intentional palette finding |
| Sharing | 2 | Same palette; one `straggler` advisory |
| Search | 1 | Same intentional palette finding |

**Six raw instances: five intentional palette exceptions, one non-blocking line-wrap advisory, zero remaining actionable primary findings.** The sharing paragraph's final “string.” line does not obscure meaning or controls; avoiding an orphan is not worth adding forced line breaks or changing an accurate sharing explanation. Functional undersized text, placeholder contrast and layout occlusion seen in baseline B are absent from these final scans. No rules were globally suppressed.

## Evidence and direct visual inspection

All paths below are local. `UX` means `~/code/fridgie-runner/ux`.

- Baseline synthetic screenshots, inspected: `UX/assessment-b-evidence/mobile-rest.png`, `desktop-rest.png`.
- Comparable final three-card states, inspected: `UX/implementation-evidence/final-mobile.png`, `final-desktop.png`, `final-desktop-expanded.png`, `final-editor.png`, `final-sharing.png`, `final-search.png`.
- Ordered new-scenario evidence: `UX/implementation-evidence/accepted/01-loading.png` through `11-sharing-local-error.png`, plus `layout-*.png`; all meaningful recovery/layout states were inspected directly.
- Actual raw phone interaction recording: `UX/implementation-evidence/accepted/page@b596a5c039f2acce5468913a4fb1ee01.webm`, VP9, **390×844**, **23.76s**, **1,706,277 bytes**. Final recording frames 01–03 were decoded with FFmpeg and inspected. This is unedited automation evidence, not a polished or narrated demo.
- Final full browser evidence: `UX/regression-evidence/browser-1793410554991/`, including progressive curl, vertical reading, desktop held/released movement and cancellation, and its real recording/results.
- Focused behavior JSON: `UX/implementation-evidence/accepted/results.json`, 12 passing groups, no page errors, full measured geometry and explicit gaps.
- Detector raw files: `UX/detector-final-source.json`, `UX/implementation-evidence/detector-final-{desktop,mobile,editor,sharing,search}.json`, `detector-rendered-results.json`; retained replay script `detector-replay.mjs`.
- Test logs: `UX/product.log`; `editor-final.log`, `parity-final.log`, `recovery-final.log`, `cli-final.log`, `tls-qr-final.log`; `views-verified.log`, `boundaries-verified.log`; `ux-accepted.log`, `browser-accepted.log`, `detector-accepted.log`, with corresponding `.exit` files.

Only newly generated regression artifacts were archived from this worktree's `docs/artifacts/` into `UX/regression-evidence/`. Earlier failure captures remain recoverable there. Existing tracked evidence and the pre-existing untracked `node_modules` symlink were neither staged nor removed. Synthetic fixture state remains private and ignored; reports/screenshots contain no personal board data.

Every newly started server and browser was stopped in explicit cleanup. Final listener inspection found none on owned test ports or proposed debugging port 18814. The pre-existing unrelated `openclaw-node` loopback listener at 18799 was identified and left alone. The pre-existing `fridgie-ux-implement` shell session was not repurposed or killed.

## Mobile-native continuation

The final relevant combined gate passes: `npm run check`, `npm run build`, nine selected keyboard/canvas units, new `npm run test:mobile` (7 groups), existing `test:ux` (12), `test:parity` (8), `test:browser` (15) and `test:boundaries` (5). Runtime suites ran serially with fresh synthetic fixtures in named detached tmux servers. Full untouched product/CLI/recovery/TLS/data/origin/runtime suites and baseline were not repeated.

Reading/links/selection now remain native while top/bottom card chrome owns swipes; explicit Edit remains. Normal tear, coordinates, durable outbox, concurrent conflict protection and session-lived Undo retain their passing behavior. Browser zoom is released by the host, bridge, **and** renderer's own key handler; camera buttons remain and modifier camera zoom/reset now require Alt. Control-only active/selection/tap rules, capability-gated hover/input sizing, four-edge safe spacing, short dialog reachability, reactive reduced motion and the explicit light scheme are covered by the continuation report.

The first combined attempt found the remaining renderer key interception; it was fixed and the corrected combined gate passed. Early focused attempts also exposed test-only screenshot resizing, async resize delivery and canonical iframe URL assumptions. Failed logs remain beside the final passing logs, not overwritten.

The final source scan now includes iframe HTML. Exit **2** is one intentional cream-palette finding; the actionable 3.1:1 camera-label contrast finding was corrected to 4.62:1. Final mobile/desktop and dialog screenshots were inspected; the pinned in-page detector was used without retrying the cancelled CDP path. See the continuation report for final rendered counts and visual critique.

After the combined gate, rendered detection prompted only 7px→8px index-button padding and balanced gesture-hint wrapping. The subsequent production build, five-width/60-target geometry check and five-state rendered detector passed. No behavior logic changed after the combined gate. The six final rendered instances are five intentional cream warnings and one nonblocking sharing wrap advisory.

Evidence: `UX/mobile-combined-final.log` / `.exit`; `UX/mobile-evidence/accepted-final/results.json`; `ux-regression/`, `browser-regression/`, `boundaries-regression/` and `final/` under `UX/mobile-evidence/`. Physical phone, software keyboard, native pinch/selection, safe-area and installed-PWA acceptance remain open. Emulation is not hardware validation.
