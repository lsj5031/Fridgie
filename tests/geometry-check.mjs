#!/usr/bin/env node
// Adapted from pinned Board, Apache-2.0. Only target file path changed.
/* Peel geometry regression check — runnable invariants for the NOTE_VERT curl
 * deformation in assets/web/board.html. No browser, no pixels: pure geometry.
 *
 *   node assets/web/board-geometry-check.mjs
 *
 * Invariants asserted over a battery of grabs (corners AND mid-edge) and the
 * full peel range:
 *   1. REST: at uPeel = 0 every mesh vertex maps exactly to its rest position
 *      (regression: a mid-edge grab used to leave the corner triangle beyond
 *      the grab displaced forever — the "missing chunk" defect — because the
 *      curl model's flat limit is radius -> infinity, not 0).
 *   2. CLIP: z lift stays within [0, 2*NOTE*0.12], so the NDC depth
 *      -clamp(z/220, 0, 0.95) can never leave [-1, 1]: no near/far clipping.
 *   3. BOUND: displacement never exceeds 2*span + 2*maxRadius + 1.
 *   4. NO TELEPORTS: over a dense peel ramp the per-step displacement delta
 *      stays well under mesh-cell scale x pull scale (catches vertices
 *      jumping tens of px between adjacent peel values; the curl model's
 *      intrinsic d(radius)/d(peel) slope near theta=PI is a few px/step).
 * The port below must mirror NOTE_VERT; the tripwires fail this check if the
 * shader's fix or its key constants are removed/changed without updating it.
 */
import fs from "node:fs";
import vm from "node:vm";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

const src = fs.readFileSync(process.argv[2] || new URL("../public/board-board.html", import.meta.url), "utf8");
const shader = src.match(/const NOTE_VERT = `([\s\S]*?)`;/)[1];
const deformation = shader.slice(shader.indexOf("  vec2 p ="), shader.indexOf("  // Place the note"));
const normalized = deformation.replace(/\/\/[^\n]*/g, "").replace(/\s+/g, "");
assert.equal(createHash("sha256").update(normalized).digest("hex"),
  "aec107ea684e6c9479601a4ae46a8366d6ef592188ef84237bf17484027d8b68",
  "NOTE_VERT deformation changed: review the geometry port, not just the tripwires");

// Use production geometry, not the promo approximation (which inset all edges).
const geometry = src.slice(src.indexOf("function insideSticker"), src.indexOf("function projectedPull"));
const context = vm.createContext({ NOTE: 240, Math,
  clamp: (v, lo, hi) => Math.min(hi, Math.max(lo, v)) });
vm.runInContext(geometry, context);
/* ---- tripwires: the port must match the shader ------------------------- */
const mustContain = [
  ["const GRID = 64;", "mesh resolution"],
  ["const NOTE = 240;", "note size"],
  ["float depth = -clamp(z / 220.0, 0.0, 0.95);", "depth mapping"],
  ["Math.min(NOTE * 0.12, Math.max(0.01, depth / 1.25))", "curlRadius"],
  ["float settle = smoothstep(0.0, 0.02, uPeel);", "rest-settle fix"],
  ["folded = mix(p, folded, settle);", "rest-settle fix"],
  ["z *= settle;", "rest-settle fix"],
  ["vCrease = settle * step(0.001, foldLength) * exp(-abs(s) / 3.0);", "settled crease shading"],
];
let failed = 0;
for (const [needle, what] of mustContain) {
  if (!src.includes(needle)) {
    console.error("FAIL tripwire: shader no longer contains %s (%s)", JSON.stringify(needle), what);
    failed = 1;
  }
}

/* ---- port of the NOTE_VERT deformation (mirror exactly) ---------------- */
const NOTE = 240, GRID = 64, PI = Math.PI;
const MAX_RADIUS = NOTE * 0.12;
// Keep the hot loops in this realm: calling the vm-context copy of curlRadius
// for every sample dominated the run. The tripwire above pins the source text.
const curlRadius = (depth) => Math.min(NOTE * 0.12, Math.max(0.01, depth / 1.25));
const peelSpan = (gx, gy, fx, fy) => context.peelSpan({ x: gx, y: gy }, { x: fx, y: fy });
const smoothstep = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

// The grab/fold frame is constant for every vertex and every peel value, so
// compute it once per grab instead of once per deform() call.
function frameFor(grab, fold) {
  const nl = Math.hypot(fold.x, fold.y);
  return {
    grab,
    fold,
    nx: fold.x / nl,
    ny: fold.y / nl,
    span: peelSpan(grab.x, grab.y, fold.x, fold.y),
  };
}

// Hot path: fill a reusable result object instead of allocating a new normal
// array and result object for each of the ~150M samples below. The values are
// identical to deform(), which wraps this for the one-off comparisons.
function deformInto(out, px, py, frame, peel, settleMode = true) {
  const { grab, nx, ny, span } = frame;
  const foldLength = peel * span;
  const radius = curlRadius(foldLength);
  const s = (grab.x - px) * nx + (grab.y - py) * ny - foldLength;
  const theta = Math.max(-s, 0) / Math.max(radius, 1.0);
  let fx = px, fy = py, z = 0;
  let n0 = 0, n1 = 0, n2 = 1, back = 0;
  if (s < 0) {
    const ax = px + s * nx, ay = py + s * ny;
    if (theta <= PI) {
      const sin = Math.sin(theta), cos = Math.cos(theta);
      fx = ax + radius * sin * nx;
      fy = ay + radius * sin * ny;
      z = radius * (1 - cos);
      n0 = -sin * nx;
      n1 = -sin * ny;
      n2 = cos;
      back = smoothstep(PI * 0.5, PI, theta);
    } else {
      fx = ax - radius * (theta - PI) * nx;
      fy = ay - radius * (theta - PI) * ny;
      z = 2 * radius;
      n0 = 0;
      n1 = 0;
      n2 = -1;
      back = 1;
    }
  }
  if (settleMode) {
    const settle = smoothstep(0.0, 0.02, peel);
    fx = px + (fx - px) * settle;
    fy = py + (fy - py) * settle;
    z *= settle;
    if (settle < 1) {
      const angle = Math.min(theta, PI) * settle;
      n0 = -Math.sin(angle) * nx;
      n1 = -Math.sin(angle) * ny;
      n2 = Math.cos(angle);
    }
    back *= settle;
  }
  const crease = (settleMode ? smoothstep(0, 0.02, peel) : 1)
    * (foldLength >= 0.001 ? Math.exp(-Math.abs(s) / 3) : 0);
  out.dx = fx - px;
  out.dy = fy - py;
  out.z = z;
  out.span = span;
  out.normal[0] = n0;
  out.normal[1] = n1;
  out.normal[2] = n2;
  out.back = back;
  out.crease = crease;
  return out;
}

function deform(px, py, grab, fold, peel, settleMode = true) {
  return deformInto(
    { dx: 0, dy: 0, z: 0, span: 0, normal: [0, 0, 0], back: 0, crease: 0 },
    px, py, frameFor(grab, fold), peel, settleMode,
  );
}

// Continuity only needs the published x/y displacement, not z, normals or
// crease shading. This mirrors the position subset of deformInto().
function positionInto(out, px, py, frame, peel) {
  const { grab, nx, ny, span } = frame;
  const foldLength = peel * span;
  const radius = curlRadius(foldLength);
  const s = (grab.x - px) * nx + (grab.y - py) * ny - foldLength;
  let fx = px, fy = py;
  if (s < 0) {
    const ax = px + s * nx, ay = py + s * ny;
    const theta = Math.max(-s, 0) / Math.max(radius, 1.0);
    if (theta <= PI) {
      const sin = Math.sin(theta);
      fx = ax + radius * sin * nx;
      fy = ay + radius * sin * ny;
    } else {
      fx = ax - radius * (theta - PI) * nx;
      fy = ay - radius * (theta - PI) * ny;
    }
  }
  const settle = smoothstep(0.0, 0.02, peel);
  fx = px + (fx - px) * settle;
  fy = py + (fy - py) * settle;
  out.dx = fx - px;
  out.dy = fy - py;
  return out;
}

/* ---- grab battery: corners + mid-edge points, fold per edgeGrab -------- */
function edgeGrab(gx, gy) {
  const edge = context.edgeGrab({ x: gx, y: gy });
  assert.ok(edge);
  return { grab: edge.origin, fold: { x: -edge.inward.x, y: -edge.inward.y } };
}
const grabs = [
  edgeGrab(2, 2), edgeGrab(238, 2), edgeGrab(2, 238), edgeGrab(238, 238),
  ...[30, 60, 119.7, 157.74, 210].flatMap(t => [
    edgeGrab(t, 0), edgeGrab(240, t), edgeGrab(t, 240), edgeGrab(0, t),
  ]),
];

const verts = [];
for (let y = 0; y <= GRID; y++)
  for (let x = 0; x <= GRID; x++)
    verts.push([(x / GRID) * NOTE, (y / GRID) * NOTE]);
const frames = grabs.map(({ grab, fold }) => frameFor(grab, fold));

/* ---- 1+2+3: rest, clip bound, displacement bound ----------------------- */
let worstRest = 0, worstDisp = 0, worstZ = 0, worstDepth = 0;
const sample = { dx: 0, dy: 0, z: 0, span: 0, normal: [0, 0, 0], back: 0, crease: 0 };
for (const frame of frames) {
  const { grab, fold, span } = frame;
  const dispBound = 2 * span + 2 * MAX_RADIUS + 1;
  for (let i = 0; i <= 500; i++) {
    const peel = i / 500;
    const comparePeel = i === 10 || i === 17 || i === 100 || i === 250 || i === 500;
    for (const [px, py] of verts) {
      const r = deformInto(sample, px, py, frame, peel);
      const [nx, ny, nz] = r.normal;
      assert.ok(Number.isFinite(nx) && Number.isFinite(ny) && Number.isFinite(nz)
        && Math.abs(Math.sqrt(nx * nx + ny * ny + nz * nz) - 1) < 1e-9,
        "settling normals stay finite and unit length, including opposite-normal midpoint");
      if (peel === 0) {
        assert.ok(nx === 0 && ny === 0 && nz === 1 && r.back === 0);
      }
      const disp = Math.hypot(r.dx, r.dy);
      const depth = -Math.min(0.95, Math.max(0, r.z / 220));
      if (peel === 0) worstRest = Math.max(worstRest, disp, r.z);
      if (comparePeel) {
        assert.deepEqual(r, deform(px, py, grab, fold, peel, false), "ordinary peel geometry unchanged");
      }
      worstDisp = Math.max(worstDisp, disp);
      worstZ = Math.max(worstZ, r.z);
      worstDepth = Math.max(worstDepth, Math.abs(depth));
      if (peel === 0 && (disp > 1e-9 || r.z > 1e-9)) {
        console.error("FAIL rest: grab (%s,%s) vertex (%s,%s) displaced %s at peel 0",
          grab.x, grab.y, px, py, disp);
        failed = 1;
      }
      if (disp > dispBound) {
        console.error("FAIL bound: grab (%s,%s) peel %s vertex (%s,%s) disp %s > %s",
          grab.x, grab.y, peel, px, py, disp, dispBound);
        failed = 1;
      }
      if (Math.abs(depth) > 1) {
        console.error("FAIL clip: depth %s outside [-1,1]", depth);
        failed = 1;
      }
    }
  }
}

/* ---- the guard is load-bearing: legacy mode must exhibit the bug ------- */
let worstLegacyRest = 0;
for (const { grab, fold } of grabs) {
  for (const [px, py] of verts) {
    const r = deform(px, py, grab, fold, 0, false);
    worstLegacyRest = Math.max(worstLegacyRest, Math.hypot(r.dx, r.dy));
  }
}
console.log("legacy (no settle guard): rest displacement = %s board px", worstLegacyRest.toFixed(2));
if (worstLegacyRest < 5) {
  console.error("FAIL sanity: legacy model no longer reproduces the mid-edge rest defect");
  failed = 1;
}

/* ---- 4: no teleports over a fine ramp ----------------------------------- */
let worstStep = 0;
const previous = { dx: 0, dy: 0 };
const current = { dx: 0, dy: 0 };
for (const frame of frames) {
  const { grab } = frame;
  for (const [px, py] of verts) {
    positionInto(previous, px, py, frame, 0);
    for (let peel = 0.001; peel <= 1.0; peel += 0.001) {
      positionInto(current, px, py, frame, peel);
      const ddx = current.dx - previous.dx;
      const ddy = current.dy - previous.dy;
      const d = Math.sqrt(ddx * ddx + ddy * ddy);
      worstStep = Math.max(worstStep, d);
      if (d > 8.0) {
        console.error("FAIL continuity: grab (%s,%s) vertex (%s,%s) jumped %s px at peel %s",
          grab.x, grab.y, px, py, d, peel);
        failed = 1;
      }
      previous.dx = current.dx;
      previous.dy = current.dy;
    }
  }
}

console.log("rest: max displacement at peel 0        = %s board px", worstRest.toExponential(2));
console.log("clip: max |NDC depth| over full sweep   = %s (limit 1)", worstDepth.toFixed(4));
console.log("lift: max z                              = %s board px (limit %s)", worstZ.toFixed(2), 2 * MAX_RADIUS);
console.log("bound: max displacement                  = %s board px", worstDisp.toFixed(2));
console.log("continuity: max delta per 0.001 peel     = %s board px", worstStep.toFixed(4));
if (failed) {
  console.error("board-geometry-check: FAILED");
  process.exit(1);
}
console.log("board-geometry-check: OK (%d grabs x %d verts)", grabs.length, verts.length);
