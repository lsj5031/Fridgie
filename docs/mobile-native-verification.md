# Mobile-native finding dispositions

This continuation preserves `804254d9c0a881d00da7ea571dc8f15861674086` and its original evidence. It implements the independent mobile audit against the completed UI, not the audit's earlier moving checkpoint. Work stays on `fix/impeccable-ux` in `~/Code/fridgie-ux`. No production access, real credentials, real key rotation, push or deployment.

## All eleven items

“Source implemented” is not a real-phone acceptance claim. Evidence below uses local synthetic cards, Chrome on macOS, Playwright mouse/keyboard/wheel and trusted emulated touch taps. Cancellation, zoom-key/wheel and second-pointer cases also use explicitly synthesized events.

| # | Source disposition | Browser/emulation evidence | Hardware disposition |
|---|---|---|---|
| 1 Hover | Host and iframe hover rules require `hover:hover` and `pointer:fine`. Canvas hover uses each event's `pointerType`, not a device flag. | Coarse/no-hover context does not change button background on hover; unit regression switches mouse → touch → mouse. | Sticky-hover feel and an attached touch/trackpad hybrid remain open. |
| 2 Tap highlight | Suppress only control/gesture-chrome highlights, after adding active feedback. Reading links retain the browser's feedback/callout. | Computed active color appears on press before the sharing click opens its dialog. | Safari/Android tap flash remains open. |
| 3 Viewport/keyboard | Host and iframe add `interactive-widget=resizes-content`. Existing flow layout and `dvh` caps remain; dialogs subtract safe insets and scroll internally. | At 390×320 and other short viewports, first close and last save controls are reachable. | Actual software keyboard, URL-bar changes and iOS visual-viewport offsets remain open. No speculative visualViewport listener, page-scale reset or body scroll lock was added. |
| 4 Input zoom | The remaining 14px project/context select becomes 16px for `(pointer:coarse),(any-pointer:coarse)`; existing 16/18/20px fields retain their larger size. Search gets search type/return hint; opaque keys disable capitalization/correction. | Coarse computed editor/select fonts are ≥16px. Larger fields are not shrunk. Search role assertions follow the new native semantics. | Focus zoom/blur on every editable control still needs phones. Any-coarse hybrid rule has source evidence, not attached-hardware evidence. |
| 5 Tap response | Controls use manipulation and immediate active colors. Mutations still happen on click/release, not pointer-down. | Press feedback precedes dialog open; held right swipe writes nothing. | Perceived tap latency remains open. |
| 6 Overscroll | Root suppresses vertical boundary refresh; inner reading/dialog/draft/index/activity scrollers contain chaining. Normal document and body reading scroll remain enabled. | Real browser wheel scrolls the reading region without editor or card mutation; computed root policy checked. | iOS rubber-banding and Android pull-to-refresh/chaining remain open. |
| 7 Safe areas | Four `env(...,0px)` values apply independently of width. Header/footer protect top/bottom; nav, review, status, drafts, utilities and dialogs protect side edges. Header/footer stay in flow. | Injected four-edge CSS variables at six viewports verify geometry and reachable dialogs, including 844px landscape. These are artificial inset values, not a real notch. | Portrait/landscape notch, home indicator and installed-PWA insets remain open. |
| 8 Selection | Remove whole-card and iframe-body nonselection. Only controls and the actual top/bottom gesture chrome use prefixed selection/callout suppression. | Mouse drag produces a nonempty text selection; clicking chrome with selected content does not edit; reading link click, Enter and emulated tap navigate normally. | Long-press copy, selection handles and link callouts remain open. Canvas text is still inherently rasterized; use editor/preview to copy it. |
| 9 Gestures/zoom | Reading/interactive regions never start review gestures or tap-edit. Chrome owns horizontal swipes with `pan-y pinch-zoom`; canvas reserves single-pointer drag with `pinch-zoom`. Both host and iframe camera handlers release standard Cmd/Ctrl +/-/0; Ctrl/Meta-wheel is native. Explicit camera buttons remain; board shortcuts now require Cmd/Ctrl + Alt. | Cancellation, capture loss, second pointer, blur, resize, vertical and subthreshold cases write nothing. Right completes once on release; left remains queue-only; Undo survives 8.3s. Host/iframe zoom events are not prevented and do not mutate the camera. | Physical pinch, native text/browser magnification, diagonal touch feel and touch-drag cancellation still need hardware. Allowing default is not a measured browser-zoom pass. |
| 10 Theme | Declare the actual light-only scheme in both documents; preserve matching `#f1efe9` theme/manifest colors. No invented dark palette or Apple status-bar metadata. | Computed light scheme and unrestricted viewport checked. | Browser/standalone status bar under both OS scheme preferences remains open. |
| 11 Hardware | No physical iOS/Android device is available. | Source and emulation are recorded separately, never promoted to hardware passes. | Open acceptance work, not a blocker for the completed source fixes. |

Reduced motion is also reactive during a session. Mobile left translation/rotation and progressive/final host curl are suppressed; completion stays immediate and Undo stays available. The iframe reacts to preference changes, disables its DOM transitions and does not simulate decorative hover curls in reduced mode. Normal mesh, shader, texture capture and release thresholds remain original.

## Focused regression additions

New `npm run test:mobile` reuses installed Playwright and `localRuntime`; it adds no dependency or server infrastructure. Seven scenario groups cover reading/selection/links; cancellation including capture loss/second pointer/resize; held/released tear and persistent Undo; queue-only Later; reactive reduced motion; six viewport/inset combinations and dialog reachability; coarse input/press policy; and native-zoom event ownership.

The six viewports are 320×700, 390×320, 700×360, 844×390, 720×500 and 1440×1000. The 720×500 viewport is reflow evidence, not actual 200% zoom. Saved card coordinates stay exact; frequent targets remain at least 44×44px. Injected inset values are top 24, right 20, bottom 18 and left 20 CSS pixels.

Two new renderer unit tests cover second-touch cancellation without writes and per-event hybrid hover. The existing modifier-key test now reserves browser zoom and tests the nonconflicting Alt camera map. Existing browser/UX/boundary swipes start on chrome; reading tests stay in reading. Existing parity exercises the new camera modifiers. Test-only held screenshots use viewport capture because full-page capture temporarily resizes Chrome and correctly cancels the gesture.

## Visual critique and detector

DEGRADED: single-context visual review, as the user explicitly required no agents. This is a post-change visual critique, not a fresh independent Nielsen score. The previous 24/40 baseline is preserved.

Inspected mobile, desktop, expanded desktop, editor, sharing and search screenshots. The paper identity, serif hierarchy and blue action remain intact. Mobile chrome offers a distinct 44px gesture boundary; it reduces the reading region to 203px at 390px width, so long copy must scroll. The hint now names the swipe regions and wraps to two lines. Explicit Edit is preferable to invisible reading-area tap behavior. Desktop utilities remain separate and below the spatial board.

Dialogs keep visible focus, readable cream/ink contrast and consistent close actions. A short final line in the sharing explanation and a truncated search placeholder remain minor, nonblocking observations. Full-page modal screenshots include document space below the fixed viewport scrim; that extra captured strip is not an on-screen overlay defect.

The pinned detector is `df3a4abe7d0840d5f60324812c432e00b66a4e75`. Source scanning includes changed host markup **and the iframe HTML**, unlike the earlier implementation's host-only scan. Its initial 3.1:1 camera-label warning was fixed using the existing muted ink, now 4.62:1. The final source exit is **2**, with one intentional cream-paper palette warning, not a clean exit or hidden suppression. The original mesh/shader was not changed.

The first expanded rendered scan also found three 7px index-button padding warnings and a singleton last word in the new gesture hint. These prompted two CSS-only refinements after the passing combined gate: index padding is now 8px and the short hint uses balanced wrapping. A subsequent production build, five-width rendered index-control geometry check and five-state detector pass verify those changes without repeating unaffected behavior suites. The final 60 measured index targets have minimum height 44px and minimum width 49.06px, with zero horizontal overflow. The final mobile hint forms two balanced lines; desktop expanded rows remain distinct and do not overlap Activity.

Final rendered findings: mobile 1, expanded desktop 1, editor 1, sharing 2, search 1. **Six instances total: five intentional cream-palette warnings and one nonblocking sharing straggler advisory; zero actionable primary findings.** No global ignores were added. Earlier raw scans and screenshots remain in `mobile-evidence/detector-first-render/`.

Visual assessment A was recorded before this new detector scan in `mobile-evidence/visual-assessment-a.md`. Rendered detection uses the pinned in-page bundle with automatic overlays disabled. The previously cancelled CDP command remains cancelled; no CDP connection or debugging listener is used.

## Evidence and remaining acceptance

Local evidence root: `~/code/fridgie-runner/ux`.

1. Original commit evidence remains at `implementation-evidence/accepted/`, `regression-evidence/` and the original test logs. No baseline was rerun or overwritten.
2. Mobile iteration logs `mobile-focus*.log` preserve failures as well as progress. Two capture/resize timing issues and a canonical iframe-URL lookup were harness corrections. The first combined gate caught a real remaining renderer key handler, fixed at the source rather than skipped.
3. `mobile-evidence/accepted-final/results.json` records focused behavioral results, exact geometry, input provenance and hardware gaps.
4. `mobile-evidence/ux-regression/` records the existing persistent-Undo, offline/concurrency and modal regression checks against the updated UI.
5. `mobile-evidence/final/` contains final screenshots, computed render measurements and rendered detector results. `mobile-evidence/detector-source-final.json` is the exact final source finding, including the intentional exception.
6. `mobile-combined-final.log` and `.exit` record the relevant combined gate. Untouched product/CLI/recovery/TLS/data/origin/runtime suites retain their prior evidence; no claim that those full suites were rerun.

Real-device acceptance still needs older iPhone Safari and Android Chrome, browser and installed PWA, portrait/landscape, software keyboard open, input focus/blur, selection/link long-press, physical pinch/browser zoom, overscroll boundaries, touch+mouse, and reduced motion. No hardware pass, Safari pass or VoiceOver certification is claimed. `mutator` is not installed/exposed; no mutation-tool pass is claimed.
