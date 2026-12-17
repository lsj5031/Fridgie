// Adapted from pinned Board, Apache-2.0. Only target file path changed.
import { readFileSync } from "node:fs";
import vm from "node:vm";
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const html = readFileSync(new URL("../public/board.html", import.meta.url), "utf8");
const textLayout = () => {
  const c = vm.createContext({ Intl });
  vm.runInContext(html.slice(html.indexOf("function cleanBodyExcerpt("), html.indexOf("function paintNoteTexture(")), c);
  return c;
};
const measured = { measureText: text => ({ width: [...text].length * 10 }) };

test("camera IPC publishes final input state without relying on animation frames", () => {
  const messages = [], microtasks = [];
  const board = { pan: { x: 0, y: 0 }, zoom: 1 };
  let connected = true;
  const c = vm.createContext({
    board,
    frame() {},
    requestAnimationFrame() { return 1; },
    queueMicrotask(fn) { microtasks.push(fn); },
    post(message) {
      if (!connected) return false;
      messages.push(JSON.parse(JSON.stringify(message)));
      return true;
    },
  });
  vm.runInContext(html.slice(html.indexOf('let publishedCamera = ""'), html.indexOf("function noteState(")), c);
  const flush = () => { while (microtasks.length) microtasks.shift()(); };
  c.wake();
  flush();
  assert.deepEqual(messages.pop(), { type: "camera_changed", pan_x: 0, pan_y: 0, zoom: 1 });

  // Wheel input wakes before mutating the camera; hiding a view can suspend RAF.
  c.wake();
  board.pan.x = 2000.5;
  board.pan.y = -900.25;
  board.zoom = 0.5;
  c.wake();
  flush();
  assert.deepEqual(messages, [{ type: "camera_changed", pan_x: 2000.5, pan_y: -900.25, zoom: 0.5 }]);
  c.wake();
  flush();
  assert.equal(messages.length, 1, "hover/animation wakes do not repeat camera IPC");

  connected = false;
  board.zoom = 2;
  c.wake();
  flush();
  connected = true;
  c.wake();
  flush();
  assert.equal(messages.at(-1).zoom, 2, "failed publication must be retried");
});

test("the renderer stops on an idle board and wakes for input and animation", () => {
  const callbacks = [];
  let draws = 0;
  const board = { notes: new Map(), ripples: [], particles: [] };
  const c = vm.createContext({ board, REDUCED_MOTION: false,
    requestAnimationFrame(fn) { callbacks.push(fn); return callbacks.length; },
    updateHud() {}, draw() { draws++; }, step() { board.ripples.pop(); }, queueMicrotask() {},
  });
  vm.runInContext(html.slice(html.indexOf('let publishedCamera = ""'), html.indexOf("function noteState(")), c);
  vm.runInContext(html.slice(html.indexOf("function needsFrame("), html.indexOf("// Canvas text is baked")), c);
  callbacks.shift()(16);
  assert.equal(draws, 1);
  assert.equal(callbacks.length, 0, "no frame callbacks while settled");

  board.ripples.push({}, {});
  c.wake();
  c.wake();
  assert.equal(callbacks.length, 1, "input bursts share one callback");
  callbacks.shift()(1000);
  assert.equal(callbacks.length, 1, "an active animation requests another frame");
  callbacks.shift()(1016);
  assert.equal(draws, 3);
  assert.equal(callbacks.length, 0);
});

test("Markdown excerpts retain block boundaries and list separators", () => {
  const c = textLayout();
  const excerpt = c.cleanBodyExcerpt("# Heading\n\n- First task\n- Second task\n\n## 日本語\n1. café\n2. مرحبا");
  assert.equal(excerpt, "Heading\n• First task\n• Second task\n日本語\n• café\n• مرحبا");
  assert.deepEqual(Array.from(c.wrapLines(measured, excerpt, 200, 3)), ["Heading", "• First task", "• Second task…"]);
  assert.equal(c.cleanBodyExcerpt("Before\n```js\nignored()\n```\nAfter"), "Before\nAfter");
  assert.equal(c.cleanBodyExcerpt("**Read** https://example.com/a_b/~user?q=x_y"), "Read https://example.com/a_b/~user?q=x_y");
});

test("URL wrapping prefers delimiters, preserves tokens and falls back for long segments", () => {
  const c = textLayout();
  const url = "https://example.com/research/long-section?mode=review";
  const lines = Array.from(c.wrapLines(measured, url, 240, 10));
  assert.deepEqual(lines, ["https://example.com/", "research/long-section?", "mode=review"]);
  assert.equal(lines.join(""), url);
  assert.deepEqual(Array.from(c.wrapLines(measured, "https://a.test/first-second-third", 200, 10)),
    ["https://a.test/", "first-second-third"]);
  assert.deepEqual(Array.from(c.wrapLines(measured, "https://a.test/first-second-third", 150, 10)),
    ["https://a.test/", "first-second-", "third"]);
  const fallback = Array.from(c.wrapLines(measured, "https://example.com/" + "界".repeat(50), 240, 10));
  assert.equal(fallback.join(""), "https://example.com/" + "界".repeat(50));
  assert.ok(fallback.every(line => measured.measureText(line).width <= 240));
  const clusters = Array.from(c.wrapLines(measured, "👩‍💻".repeat(8), 40, 20));
  assert.ok(clusters.every(line => line === "👩‍💻"), "do not split grapheme clusters");
});

test("tag row reserves honest overflow and truncates long multilingual entries", () => {
  const c = textLayout();
  for (const names of [
    ["one", "two", "三", "four", "five", "six"],
    ["非常に長いプロジェクト名".repeat(10), "café", "家庭", "مراجعة"],
    ["👩‍💻".repeat(20), "café"],
  ]) {
    const tags = names.map(text => ({ text: "+" + text, project: true }));
    const row = c.layoutTags(measured, tags, 208);
    assert.ok(row.entries.length > 0);
    assert.equal(row.hidden, tags.length - row.entries.length);
    assert.equal(row.overflow, "+" + row.hidden);
    assert.ok(row.width <= 208);
    assert.equal(tags[0].text, "+" + names[0], "full source attributes remain intact");
    if (names[0].length > 30) assert.ok(row.entries[0].text.endsWith("…"));
  }
  assert.equal(c.layoutTags(measured, [{ text: "+one" }], 208).overflow, "");
});

test("production card painter displays overflow including width-hidden tags", () => {
  for (const projects of [["one", "two", "three", "four"], ["非常に長い名前".repeat(30), "two"]]) {
    const painted = [];
    const ctx = new Proxy({ measureText: text => ({ width: [...text].length * 6 }),
      fillText(text, x, y) { painted.push({ text, x, y }); } },
    { get: (target, key) => key in target ? target[key] : () => {} });
    const c = vm.createContext({ Intl, NOTE: 240, PX: 2, COLOR_PAPER: { cream: "#fff" },
      COLOR_BACK: "#fff", textCanvas: {}, tctx: ctx });
    vm.runInContext(html.slice(html.indexOf("function cleanBodyExcerpt("), html.indexOf("function ensureTexture(")), c);
    const note = { projects, contexts: ["home", "研究"], title: "Tags", shortId: "test", bodyMd: "", status: "open" };
    c.paintNoteTexture(note);
    const row = painted.filter(entry => entry.y === 214);
    const overflow = row.find(entry => /^\+\d+$/.test(entry.text));
    assert.ok(overflow, "painted card must disclose omitted tags");
    assert.equal(Number(overflow.text.slice(1)), projects.length + 2 - (row.length - 1));
    assert.ok(row.every(entry => entry.x + ctx.measureText(entry.text).width <= 224));
  }
});

function resizeHarness() {
  const note = { id: "edge", x: 790, y: 150, targetX: 790, targetY: 150, rotation: 0.15 };
  const board = { notes: new Map([["edge", note]]), selectedId: "edge", viewW: 1100, viewH: 700,
    pan: { x: 0, y: 0 }, zoom: 1, drag: null };
  const window = { innerWidth: 1100, innerHeight: 700, devicePixelRatio: 1 };
  const c = vm.createContext({ NOTE: 240, MARGIN: 24, TOP_MARGIN: 74, board, window,
    CANVAS: { width: 1100, height: 700 }, wake() {}, clamp: (v, a, b) => Math.min(b, Math.max(a, v)) });
  vm.runInContext(html.slice(html.indexOf("function visibleRect("), html.indexOf("function overlapsExisting(")), c);
  vm.runInContext(html.slice(html.indexOf("function resize()"), html.indexOf('window.addEventListener("resize"')), c);
  return { c, board, note, window };
}

test("viewport shrink reveals the visible selection without moving stored cards", () => {
  const { c, board, note, window } = resizeHarness();
  const original = JSON.stringify(note);
  window.innerWidth = 650;
  c.handleResize();
  assert.ok(c.fullyVisible(note));
  assert.ok(board.pan.x > 0);
  assert.equal(board.pan.y, 0, "only adjust the clipped axis");
  assert.equal(board.zoom, 1);
  assert.equal(JSON.stringify(note), original);
  const pan = JSON.stringify(board.pan);
  window.innerWidth = 1100;
  c.handleResize();
  assert.equal(JSON.stringify(board.pan), pan, "growing viewport does not undo user camera");
});

test("resize does not fight user panning, zooming or an active gesture", () => {
  for (const mode of ["offscreen", "drag", "unselected"]) {
    const { c, board, window } = resizeHarness();
    if (mode === "offscreen") board.pan.x = -1000;
    if (mode === "drag") board.drag = { mode: "pan" };
    if (mode === "unselected") board.selectedId = null;
    const pan = JSON.stringify(board.pan);
    window.innerWidth = 650;
    c.handleResize();
    assert.equal(JSON.stringify(board.pan), pan);
  }
  const { c, board, note, window } = resizeHarness();
  board.zoom = 0.8;
  window.innerWidth = 500;
  c.handleResize();
  assert.ok(c.fullyVisible(note));
  assert.equal(board.zoom, 0.8);
  const top = resizeHarness();
  Object.assign(top.note, { y: 10, targetY: 10, rotation: 0 });
  top.window.innerWidth = 650;
  top.c.handleResize();
  assert.equal(top.board.pan.y, 0, "do not add a margin on an already visible axis");
});

test("height shrink and undersized viewports reveal without oscillating or changing zoom", () => {
  const { c, board, note, window } = resizeHarness();
  window.innerHeight = 300;
  c.handleResize();
  assert.ok(c.fullyVisible(note));
  assert.equal(board.pan.x, 0);
  assert.equal(board.zoom, 1);
  window.innerWidth = 180;
  c.handleResize();
  const bounds = c.noteBounds(note);
  assert.ok(Math.abs(bounds.x + bounds.size / 2 - board.pan.x - 90) < 0.01);
  const pan = JSON.stringify(board.pan);
  c.handleResize();
  assert.equal(JSON.stringify(board.pan), pan);
  c.scrollIntoView(note);
  assert.equal(JSON.stringify(board.pan), pan);
  assert.equal(note.targetX, 790);
  assert.equal(note.targetY, 150);
});

test("long unspaced titles wrap inside the card and truncate explicitly", () => {
  const c = textLayout();
  const ctx = { measureText: text => ({ width: [...text].length * 10 }) };
  const lines = c.wrapLines(ctx, "abcdefghijklmnopqrstuvwxyz", 60, 6);
  assert.equal(lines.join(""), "abcdefghijklmnopqrstuvwxyz");
  assert.ok(lines.every(line => ctx.measureText(line).width <= 60));
  const clipped = c.wrapLines(ctx, "a".repeat(100), 60, 3);
  assert.equal(clipped.length, 3);
  assert.ok(clipped[2].endsWith("…"));
  assert.ok(clipped.every(line => ctx.measureText(line).width <= 60));
});

test("sync, completion refresh and resize preserve placement; tidy alone rearranges", () => {
  const notes = new Map(); const messages = [];
  const board = { notes, order: [], pan: { x: 0, y: 0 }, zoom: 1 };
  let reflows = 0;
  const c = vm.createContext({ board, wake() {}, updateEmpty() {}, resize() {},
    upsert(item) { notes.set(item.id, { ...item, targetX: item.pos_x, targetY: item.pos_y }); },
    removeNote(id) { notes.delete(id); },
    reflow() { reflows++; messages.push({ type: "layout_notes" }); },
  });
  vm.runInContext(html.slice(html.indexOf("function parseMessage("), html.indexOf("function centerOn(")), c);
  vm.runInContext(html.slice(html.indexOf("function handleResize("), html.indexOf('window.addEventListener("resize"')), c);
  const a = { id: "a", pos_x: -200, pos_y: 5 }, b = { id: "b", pos_x: 2000, pos_y: 900 };
  c.dispatch({ type: "sync", items: [a, b] });
  c.handleResize();
  c.dispatch({ type: "sync", items: [b] });
  assert.equal(notes.get("b").targetX, 2000);
  assert.equal(notes.get("b").targetY, 900);
  assert.equal(reflows, 0); assert.equal(messages.length, 0);
  c.dispatch({ type: "reflow" });
  assert.equal(reflows, 1); assert.equal(messages[0].type, "layout_notes");
});
test("saving a desktop card places it on screen without reflowing saved positions", () => {
  const host = readFileSync(new URL("../src/main.tsx", import.meta.url), "utf8");
  const existing = { id: "existing", pos_x: 96, pos_y: 96 };
  // The default slot for a card created on a full board sits below the fold.
  const created = { id: "new", pos_x: 96, pos_y: 1152, rotation: 0.1 };
  let items = [existing], revealId = created.id, selectedId = null;
  const board = { notes: new Map(), pan: { x: 0, y: 0 }, zoom: 1, viewW: 800, viewH: 480 };
  const moved = [];
  const c = vm.createContext({ NOTE: 240, MARGIN: 24, TOP_MARGIN: 74, GAP: 24, CELL: 264, board, frame: {},
    clamp: (v, lo, hi) => Math.min(hi, Math.max(lo, v)),
    wake() {}, updateEmpty() {}, post(message) { moved.push(message); },
    upsert(item) { board.notes.set(item.id, { id: item.id, targetX: item.pos_x, targetY: item.pos_y, rotation: item.rotation }); },
    isReview: () => false, isList: () => false, filtered: () => items, filter: () => "open", query: () => "",
    cardsById: () => new Map(items.map(item => [item.id, item])),
    selected: () => selectedId, setSelected: id => { selectedId = id; },
    revealNewCard: () => revealId, setRevealNewCard: id => { revealId = id; },
  });
  vm.runInContext(html.slice(html.indexOf("function visibleRect("), html.indexOf("function reflow(")), c);
  vm.runInContext(html.slice(html.indexOf("function parseMessage("), html.indexOf("function centerOn(")), c);
  vm.runInContext(host.slice(host.indexOf("function syncBoard("), host.indexOf("async function captureCard(")), c);
  const sent = [];
  c.send = message => { sent.push(message); c.dispatch(message); };

  c.syncBoard(); // The local save callback can run before the board snapshot updates.
  assert.deepEqual(board.pan, { x: 0, y: 0 });
  items = [existing, created];
  c.syncBoard();
  // The host asks the board to reveal and place the card, rather than selecting
  // it: a far-off default position would otherwise pan the board out of view.
  // Messages crossing out of the vm realm compare by value, not by prototype.
  assert.deepEqual(JSON.parse(JSON.stringify(sent.filter((message) => message.type === "reveal"))), [{ type: "reveal", id: created.id }]);
  assert.equal(sent.some((message) => message.type === "select"), false);
  assert.equal(board.selectedId, created.id);
  // Placement moves the card onto the visible grid; nothing else is rearranged.
  const placed = board.notes.get(created.id);
  assert.ok(c.fullyVisible(placed), "the saved card is within the view");
  assert.equal(board.zoom, 1);
  assert.deepEqual([board.notes.get(existing.id).targetX, board.notes.get(existing.id).targetY], [existing.pos_x, existing.pos_y]);

  const pan = JSON.stringify(board.pan);
  c.syncBoard(); // A later sync must not move the card or the camera again.
  assert.equal(JSON.stringify(board.pan), pan);
  assert.equal(revealId, null);
});

test("a pan past the origin cannot propose an out-of-range placement", () => {
  // freeSlot starts from the camera; a negative pan used to produce negative
  // coordinates, which the model rejects (8..6000), stranding the new card.
  const board = { notes: new Map([["a", { id: "a", targetX: 96, targetY: 96, rotation: 0 }]]),
    pan: { x: -96, y: -326 }, zoom: 1, viewW: 800, viewH: 480 };
  const c = vm.createContext({ NOTE: 240, MARGIN: 24, TOP_MARGIN: 74, GAP: 24, CELL: 264, board,
    clamp: (v, lo, hi) => Math.min(hi, Math.max(lo, v)) });
  vm.runInContext(html.slice(html.indexOf("function visibleRect("), html.indexOf("function scrollIntoView(")), c);
  const slot = c.freeSlot("new");
  for (const value of [slot.x, slot.y]) {
    assert.ok(Number.isFinite(value) && value >= 8 && value <= 6000, `slot ${slot.x},${slot.y} is inside the board's valid range`);
  }
});

test("the nearest free slot is chosen, not the first gap from a corner", () => {
  // A view whose top row is full must place the card in the nearby gap rather
  // than jumping to an empty row far from where the user is looking.
  const notes = new Map();
  // Fill every visible row except one cell in the row nearest the centre.
  for (let row = 0; row < 3; row++) {
    for (let column = 0; column < 3; column++) {
      if (row === 1 && column === 1) continue;
      notes.set(`n-${row}-${column}`, { id: `n-${row}-${column}`, targetX: 24 + column * 264, targetY: 74 + row * 264, rotation: 0 });
    }
  }
  const board = { notes, pan: { x: 0, y: 0 }, zoom: 1, viewW: 800, viewH: 480 };
  const c = vm.createContext({ NOTE: 240, MARGIN: 24, TOP_MARGIN: 74, GAP: 24, CELL: 264, board,
    clamp: (v, lo, hi) => Math.min(hi, Math.max(lo, v)) });
  vm.runInContext(html.slice(html.indexOf("function visibleRect("), html.indexOf("function scrollIntoView(")), c);
  const slot = c.freeSlot("new");
  assert.deepEqual([slot.x, slot.y], [24 + 264, 74 + 264], "the gap nearest the view centre");
});

test("production shader settles flat at every edge and preserves ordinary peels", () => {
  execFileSync(process.execPath, [fileURLToPath(new URL("./board-geometry-check.mjs", import.meta.url))], {
    stdio: "pipe",
  });
});
const interaction = html.slice(html.indexOf("function noteLocalPoint"), html.indexOf('CANVAS.addEventListener("dblclick"'));

function harness(rotation = 0) {
  const handlers = new Map();
  const note = {
    id: "test", shortId: "test", x: 36, y: 36, targetX: 36, targetY: 36,
    rotation, peel: 0, peelTarget: 0, status: "open", dying: false,
  };
  const board = { notes: new Map([["test", note]]), order: ["test"], pan: { x: 0, y: 0 }, zoom: 1 };
  let completions = 0;
  const messages = [];
  const context = vm.createContext({
    NOTE: 240, board, pointer: {}, Math, document: { body: { style: {} } },
    window: { addEventListener() {} },
    CANVAS: {
      addEventListener(name, handler) { handlers.set(name, handler); },
      setPointerCapture() {}, releasePointerCapture() {},
    },
    toBoard: (x, y) => ({ x, y }), wake() {},
    post: (message) => messages.push(message),
    completeNote: () => { completions++; },
    clamp: (value, min, max) => Math.min(max, Math.max(min, value)),
  });
  vm.runInContext(interaction, context);
  function point(x, y) {
    const c = Math.cos(rotation), s = Math.sin(rotation);
    return { clientX: 156 + (x - 120) * c - (y - 120) * s,
      clientY: 156 + (x - 120) * s + (y - 120) * c, pointerId: 1 };
  }
  return { context, note, board, messages, point, handlers, completions: () => completions,
    send: (type, x, y, pointerId = 1) => handlers.get(type)({ ...point(x, y), pointerId, type }) };
}

test("only a released click opens details; moves, peels and cancelled gestures do not", () => {
  for (const edge of [false, true]) {
    const h = harness();
    const x = edge ? 238 : 120;
    h.send("pointerdown", x, 120);
    assert.equal(h.messages.length, 0, "pointer-down must not hide the native board");
    h.send("pointermove", x - 1, 120);
    h.send("pointerup", x - 1, 120);
    assert.equal(h.messages.filter(m => m.type === "select_note").length, 1);
  }
  for (const edge of [false, true]) {
    for (const end of ["pointerup", "pointercancel"]) {
      const h = harness();
      h.send("pointerdown", edge ? 238 : 120, 120);
      h.send("pointermove", 160, 140);
      h.send(end, 160, 140);
      assert.equal(h.messages.filter(m => m.type === "select_note").length, 0);
      assert.equal(h.messages.filter(m => m.type === "move_note").length, !edge && end === "pointerup" ? 1 : 0);
    }
  }
  const h = harness();
  h.send("pointerdown", 120, 120);
  h.send("pointerup", 180, 120);
  assert.equal(h.messages.length, 0, "a distant release without move events is not a click");
});

test("foreign pointers cannot replace, advance or release the owning peel", () => {
  const h = harness();
  h.send("pointerdown", 238, 120);
  const drag = h.board.drag;
  h.send("pointerdown", 120, 120, 2);
  assert.equal(h.board.drag, drag);
  h.send("pointermove", -190, 120, 2);
  assert.equal(h.note.peelTarget, 0);
  h.send("pointermove", -190, 120);
  h.send("pointerup", -190, 120, 2);
  assert.equal(h.board.drag, drag);
  assert.equal(h.completions(), 0);
  h.send("pointerup", -190, 120);
  assert.equal(h.completions(), 1);
});

test("failed capture safely declines the gesture", () => {
  const h = harness();
  h.context.CANVAS.setPointerCapture = () => { throw Error("capture refused"); };
  h.send("pointerdown", 238, 120);
  h.send("pointermove", -190, 120);
  assert.ok(!h.board.drag);
  assert.notEqual(h.context.pointer.down, true);
  assert.equal(h.completions(), 0);
});

test("a second touch cancels the owning canvas gesture before pinch without writes", () => {
  for (const edge of [false, true]) {
    const h = harness();
    h.send("pointerdown", edge ? 238 : 120, 120);
    h.send("pointermove", edge ? -190 : 160, 140);
    h.handlers.get("pointerdown")({ ...h.point(120,120),pointerId:2,isPrimary:false,pointerType:"touch",button:0 });
    assert.equal(h.board.drag,null);
    h.send("pointerup", -190,120);
    assert.equal(h.messages.length,0);
    assert.equal(h.completions(),0);
    assert.equal(h.note.x,36);
    assert.equal(h.note.y,36);
    assert.equal(h.note.peelTarget,0);
  }
});

test("canvas hover follows each event's pointer type on hybrid input", () => {
  const h = harness();
  h.handlers.get("pointermove")({ ...h.point(238,120),pointerType:"mouse" });
  assert.equal(h.board.hoverId,"test");
  h.handlers.get("pointermove")({ ...h.point(238,120),pointerType:"touch" });
  assert.equal(h.board.hoverId,null);
  h.handlers.get("pointermove")({ ...h.point(238,120),pointerType:"mouse" });
  assert.equal(h.board.hoverId,"test");
  assert.equal(h.messages.length,0);
});

test("authoritative removal cancels held moves and peels without orphan messages", () => {
  for (const [start, end] of [[[120, 120], [150, 150]], [[238, 120], [-190, 120]]]) {
    const h = harness();
    Object.assign(h.context, { syncOrder() {}, updateEmpty() {}, gl: { deleteTexture() {} } });
    vm.runInContext(html.slice(html.indexOf("function removeNote("),
      html.indexOf("/// Keep the DOM empty state")), h.context);
    h.send("pointerdown", ...start);
    h.send("pointermove", ...end);
    h.context.removeNote(h.note.id);
    assert.equal(h.board.drag, null);
    h.send("pointerup", ...end);
    assert.equal(h.completions(), 0);
    assert.equal(h.messages.filter(m => m.type === "move_note" || m.type === "peel_complete").length, 0);
  }
});

test("completion needs delivered transport; legacy delivery works and host echoes do not repost", () => {
  const h = harness();
  let celebrations = 0;
  Object.assign(h.context, { BOARD_ERROR: {}, burst() { celebrations++; }, ripple() {} });
  vm.runInContext(html.slice(html.indexOf("function completeNote("), html.indexOf("function clamp(")), h.context);
  vm.runInContext(html.slice(html.indexOf("function post("), html.indexOf("/* ------------------------------- loop")), h.context);
  h.context.window.ipc = { postMessage() { throw Error("transport failed"); } };
  h.send("pointerdown", 238, 120);
  h.send("pointermove", -190, 120);
  h.send("pointerup", -190, 120);
  assert.equal(h.note.status, "open");
  assert.notEqual(h.note.completed, true);
  assert.equal(h.note.dying, false);
  assert.equal(celebrations, 0);
  assert.equal(h.context.BOARD_ERROR.hidden, false);
  delete h.context.window.ipc;
  h.context.completeNote(h.note);
  assert.equal(h.note.status, "open", "a missing bridge is not delivery");
  const delivered = [];
  h.context.window.BoardHost = { receive: value => delivered.push(JSON.parse(value)) };
  h.context.completeNote(h.note);
  assert.equal(h.note.status, "done");
  assert.equal(celebrations, 1);
  assert.equal(delivered.length, 1);
  h.context.completeNote({ ...h.note, completed: false }, false);
  assert.equal(delivered.length, 1, "authoritative completion is not a new user request");
});

test("authoritative open sync reverses rejected completion before fade and remains actionable", () => {
  const h = harness();
  const item = { id: h.note.id, title: "Open rehearsal", pos_x: 36, pos_y: 36, status: "open", z_index: 1 };
  Object.assign(h.note, { item, opacity: 1, appear: 1, appearTarget: 1, hover: 0, selected: 0, peelVelocity: 0 });
  Object.assign(h.board, { time: 0, ripples: [], particles: [] });
  Object.assign(h.context, {
    REDUCED_MOTION: false, EMPTY: { classList: { toggle() {} } },
    textureKeyFor: note => note.title + note.status, ripple() {}, burst() {},
    updateEmpty() {}, reflowIfNeeded() {},
  });
  vm.runInContext(html.slice(html.indexOf("function upsert("), html.indexOf("/// Keep the DOM empty state")), h.context);
  vm.runInContext(html.slice(html.indexOf("function completeNote("), html.indexOf("function clamp(")), h.context);
  vm.runInContext(html.slice(html.indexOf("function parseMessage("), html.indexOf("function centerOn(")), h.context);
  vm.runInContext(html.slice(html.indexOf("function step(dt)"), html.indexOf("function draw()")), h.context);
  h.context.completeNote(h.note);
  assert.equal(h.note.dying, true);
  h.context.dispatch({ type: "sync", items: [item], selected_id: item.id });
  for (let i = 0; i < 60; i++) h.context.step(1 / 60);
  assert.equal(h.board.notes.get(item.id), h.note);
  assert.equal(h.note.dying, false);
  assert.equal(h.note.completed, false);
  assert.equal(h.note.opacity, 1);
  assert.equal(h.note.status, "open");
  h.send("pointerdown", 238, 120);
  h.send("pointermove", -190, 120);
  h.send("pointerup", -190, 120);
  assert.equal(h.note.dying, true, "restored note can be completed again");
});

test("shader, link and context failures expose a safe board API and visible guidance", () => {
  const scenarios = ["shader", "link", "context"]
    .flatMap(failure => ["⌘", "Ctrl+"].map(label => [failure, label]));
  for (const [failure, MOD_LABEL] of scenarios) {
    const fallback = { style: {} }, handlers = new Map();
    let cancelled = false;
    const context = vm.createContext({
      CANVAS: { style: {}, addEventListener: (name, fn) => handlers.set(name, fn) },
      EMPTY: { style: {} }, BOARD_ERROR: {}, document: { getElementById: () => fallback }, window: {}, MOD_LABEL,
      endPointer: event => { cancelled = event.type === "pointercancel"; },
      gl: {
        createShader() {}, shaderSource() {}, compileShader() {}, deleteShader() {},
        getShaderParameter: () => failure !== "shader", getShaderInfoLog: () => "injected",
        createProgram() {}, attachShader() {}, linkProgram() {},
        getProgramParameter: () => failure !== "link", getProgramInfoLog: () => "injected",
      },
    });
    vm.runInContext(html.slice(html.indexOf("function boardUnavailable("),
      html.indexOf('CLEAR_FILTER.addEventListener')), context);
    if (failure === "context") {
      vm.runInContext(html.slice(html.indexOf('CANVAS.addEventListener("webglcontextlost"'),
        html.indexOf("\nwindow.Board = {", html.indexOf('CANVAS.addEventListener("webglcontextlost"'))), context);
      let prevented = false;
      handlers.get("webglcontextlost")({ preventDefault() { prevented = true; } });
      assert.ok(prevented && cancelled);
    } else {
      vm.runInContext(html.slice(html.indexOf("function compile("), html.indexOf("function uniforms(")), context);
      assert.throws(() => context.program("", ""));
    }
    assert.equal(fallback.style.display, "grid");
    assert.match(fallback.textContent, /notes are safe/);
    assert.match(fallback.textContent, /restart Board/);
    assert.ok(fallback.textContent.includes(`Use ${MOD_LABEL}K`));
    assert.doesNotThrow(() => context.window.Board.dispatch({ type: "sync", items: [] }));
    assert.doesNotThrow(() => context.window.Board.focus());
  }
});

test("rotated die-cut boundary rejects transparent corners and interior peel grabs", () => {
  const h = harness(0.2);
  assert.equal(h.context.insideSticker({ x: 0, y: 0 }), false);
  assert.equal(h.context.edgeGrab({ x: 120, y: 120 }), null);
  h.send("pointerdown", 238, 120);
  assert.equal(h.board.drag.mode, "peel");
  assert.equal(h.note.grab.x, 240);
  h.send("pointercancel", 238, 120);
  h.send("pointerdown", 120, 120);
  assert.equal(h.board.drag.mode, "idle");
  h.send("pointermove", 130, 130);
  assert.equal(h.board.drag.mode, "move");
});

test("continuous inward drag advances the curl; reverse, release and cancellation reattach", () => {
  const h = harness();
  h.send("pointerdown", 238, 120);
  h.send("pointermove", 210, 120);
  const small = h.note.peelTarget;
  h.send("pointermove", 130, 120);
  assert.ok(h.note.peelTarget > small && small > 0);
  h.send("pointermove", 210, 120);
  assert.ok(Math.abs(h.note.peelTarget - small) < 0.001);
  h.send("pointerup", 210, 120);
  assert.equal(h.note.peelTarget, 0);
  assert.equal(h.completions(), 0);
  h.send("pointerdown", 238, 120);
  h.send("pointermove", 270, 120);
  assert.equal(h.note.peelTarget, 0, "outward dragging must not complete");
  h.send("pointermove", -190, 120);
  h.send("pointercancel", -190, 120);
  assert.equal(h.note.peelTarget, 0);
  assert.equal(h.completions(), 0);
});

test("only a near-complete inward peel completes on release, from any edge", () => {
  for (const [start, end] of [
    [[238, 120], [-190, 120]], [[2, 120], [430, 120]],
    [[120, 238], [120, -190]], [[120, 2], [120, 430]],
  ]) {
    const h = harness(-0.15);
    h.send("pointerdown", ...start);
    h.send("pointermove", ...end);
    assert.ok(h.note.peelTarget >= 0.92);
    assert.equal(h.completions(), 0, "holding is not release");
    h.send("pointerup", ...end);
    assert.equal(h.completions(), 1);
  }
});

test("pointer displacement and cylindrical projection agree across curl phases", () => {
  const { context: c } = harness();
  for (const distance of [0, 1, 8, 30, 80, 160, 260]) {
    const progress = c.curlForDistance(distance, 240);
    assert.ok(Math.abs(c.projectedPull(progress * 240) - distance) < 0.01);
  }
});
