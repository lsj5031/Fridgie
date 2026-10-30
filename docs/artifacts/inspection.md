# Rendered inspection

Latest evidence: `browser-1793393242737` and `boundaries-1793393250838`.
Opened actual PNGs, not merely checked file existence:

- `mobile-rest.png`: readable prominent paper card; only real pending-card edges,
  correct title/body, no desktop grid.
- `mobile-editor.png`: wrapping title shortcuts and full editable Markdown body;
  visible Save/Cancel controls.
- `tear-progress-25/55/90/125.png`: progressive original cylindrical paper mesh;
  actual mobile DOM artwork is used as texture. The left edge lifts inward.
  The back is intentionally unprinted, as in the reference.
- `desktop-tear-progress.png`: original shader and paper/painter on the free
  WebGL board; overlaying cards retain their spatial order. Completion occurs
  only on release (HTTP state checked while held and after release).
- `one-card.png`: no invented underlying card edges.
- `offline-swipe-reload.png`: all-clear and one locally saved operation remain
  after an actual offline navigation reload; reconnect is checked separately.

Earlier `browser-1793392071573` revealed a grid/HUD under the mobile surface and
an original excerpt replacing the expanded artwork mid-tear. Fixed with an alpha
review context and maintained html-to-image texture capture, retaining the
reference shaders rather than substituting a generic transition.
`browser-1793392257485` retains the startup-error failure; later runs are clean.

Local installed Chrome, Mac, fresh profiles. All input is synthetic mouse,
pointer events, wheel and keyboard. Video is raw browser capture, not a simulated
or composited demonstration. No iOS/Android/native touch conclusion is drawn.
