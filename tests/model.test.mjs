import { test } from "node:test";
import assert from "node:assert/strict";
import { applyOperation, parseTitle, parseOperation, matchesCard, matchesPalette, displayOrder, resolveCard, operationEvent, coalesceActivity } from "../shared/model.ts";
import { parsePreferences, sortedCards } from "../src/preferences.ts";
import { keyboardAction } from "../src/keyboard.ts";
import { startReview, reviewStep, reconcileReview, gesturePhase } from "../src/review.ts";

const operation = (type, base, value = {}) => ({ id: crypto.randomUUID(), cardId: "card-a", type, base, value });
const create = operation("create", 0, { title: "(A) Get milk +home @shops due:today", body_md: "**Oat** milk" });
const card = applyOperation(undefined, create, "2026-10-31T00:00:00.000Z").item;
test("display order and identity resolution use exact identities before positive open indexes", () => {
  const items = [
    { ...card, id: "first", short_id: "abcd", priority: null },
    { ...card, id: "intended", short_id: "0001", priority: "B" },
    { ...card, id: "high", short_id: "high", priority: "A" },
  ];
  assert.deepEqual(displayOrder(items).map((item) => item.id), ["high", "intended", "first"]);
  assert.equal(resolveCard(items, "1").id, "high");
  assert.equal(resolveCard(items, "0001").id, "intended");
  assert.equal(resolveCard(items, "#ABCD").id, "first");
  assert.throws(() => resolveCard(items, "0"), /positive/);
  assert.throws(() => resolveCard([...items, { ...items[0], id: "ambiguous" }], "abcd"), /Ambiguous/);
  items[1].deleted_at = "now";
  assert.throws(() => resolveCard(items, "0001"), /trash/);
  assert.equal(resolveCard(items, "0001", true, false).id, "intended");
  assert.equal(resolveCard(items, "1", true, false), undefined);
});
test("semantic journal excludes text, validates actors, and coalesces only consecutive matching activity", () => {
  const event = operationEvent({ ...create, actor: "agent" }, card);
  assert.deepEqual(event.payload, { kind: "todo", status: "open" });
  assert.equal(event.actor, "agent");
  assert.equal(applyOperation(card, { ...operation("status", 1, { status: "done" }), actor: "agent" }, "now").item.actor, "agent");
  assert.ok(!JSON.stringify(event).includes(card.body_md));
  assert.throws(() => parseOperation({ ...create, actor: "\n" }));
  assert.throws(() => parseOperation({ ...create, actor: "x".repeat(65) }));
  const events = Array.from({ length: 30 }, (_, index) => ({ ...event, seq: index + 1, item_id: `card-${index}` }));
  events.push({ ...events.at(-1), seq: 31 }, { ...events.at(-1), seq: 32, actor: "user" });
  const activity = coalesceActivity(events);
  assert.equal(activity.length, 24);
  assert.deepEqual(activity.slice(0, 3).map((entry) => entry.seq), [32, 31, 29]);
  assert.deepEqual(events.slice(-2).map((entry) => entry.seq), [31, 32]);
  const moved = applyOperation(card, parseOperation(operation("move", 1, { pos_x: 420, pos_y: 260, color: "sage" })), "now").item;
  assert.equal(moved.color, "sage");
  assert.equal(moved.body_md, card.body_md);
});
test("portable view preferences validate persisted data and exclude content or credentials", () => {
  assert.deepEqual(parsePreferences(null), { sort: "newest", filter: "open", selected: null, preview: false, indexOpen: false, activityOpen: false });
  assert.deepEqual(parsePreferences({ filter: "project:Home", selected: "known-id", preview: true, indexOpen: true, activityOpen: true, token: "private" }),
    { sort: "newest", filter: "project:Home", selected: "known-id", preview: true, indexOpen: true, activityOpen: true });
  assert.equal(parsePreferences({ filter: "invalid", selected: "<script>", preview: "true" }).filter, "open");
  assert.equal(parsePreferences({ selected: "<script>" }).selected, null);
});
test("mobile sorting uses creation time, preserves source order and validates saved choices", () => {
  const older = { ...card, title: "Apples", updated_at: "2027-01-01T00:00:00Z" };
  const newer = { ...card, title: "Milk", priority: null, created_at: "2026-11-01T00:00:00Z" };
  const latest = { ...newer, title: "Bread", priority: "B", z_index: 3 };
  const cards = [older, newer, latest];
  const order = sort => sortedCards(cards, parsePreferences({ sort }).sort).map(c => c.title);
  assert.deepEqual(order(), ["Bread", "Milk", "Apples"]);
  assert.deepEqual(order("constructor"), order());
  assert.deepEqual(order("oldest"), ["Apples", "Milk", "Bread"]);
  assert.deepEqual(order("priority"), ["Apples", "Bread", "Milk"]);
  assert.deepEqual(order("title"), ["Apples", "Bread", "Milk"]);
  assert.deepEqual(cards, [older, newer, latest]);
});
test("search matches every term across body, identity, project, context and metadata", () => {
  assert.equal(matchesCard(card, "MILK +home @shops Oat due:today"), true);
  assert.equal(matchesCard(card, "milk missing"), false);
  assert.equal(matchesCard(card, card.short_id), true);
});
test("Board title syntax retains URLs and deduplicates tags", () => {
  assert.deepEqual(parseTitle("(B) Fix http://example.com +home +home @desk due:today"), {
    priority: "B", title: "Fix http://example.com", projects: ["home"], contexts: ["desk"], metadata: { due: "today" },
  });
  assert.equal(Object.getPrototypeOf(parseTitle("Title __proto__:safe").metadata), Object.prototype);
});
test("body conflicts retain the entire draft and never overwrite", () => {
  const edit = operation("edit", 1, { title: "Changed", body_md: "remote" });
  const remote = applyOperation(card, edit, "2026-10-31T00:01:00Z").item;
  const stale = operation("edit", 1, { title: "My local", body_md: "draft survives" });
  const result = applyOperation(remote, stale, "2026-10-31T00:02:00Z");
  assert.equal(result.ok, false);
  assert.equal(result.error, "conflict");
  assert.deepEqual(result.draft, stale);
  assert.equal(result.item.body_md, "remote");
});
test("editing title retains stored metadata when a shortcut is omitted", () => {
  const edited = applyOperation(card, operation("edit", 1, { title: "Get milk" }), "now");
  assert.equal(edited.item.metadata.due, "today");
  assert.deepEqual(edited.item.projects, []);
});
test("tombstone rejects even matching-revision edits; explicit restore only", () => {
  const deleted = applyOperation(card, operation("delete", 1), "2026-10-31T00:01:00Z").item;
  assert.ok(deleted.deleted_at);
  assert.equal(applyOperation(deleted, operation("edit", 2, { title: "resurrect" }), "now").error, "deleted");
  assert.equal(applyOperation(deleted, operation("restore", 2), "now").item.deleted_at, null);
});
test("archive preserves completion timestamp and reopen clears it", () => {
  const completed = applyOperation(card, operation("status", 1, { status: "done" }), "completed").item;
  const archived = applyOperation(completed, operation("status", 2, { status: "archived" }), "archived").item;
  assert.equal(archived.completed_at, "completed");
  assert.equal(applyOperation(archived, operation("status", 3, { status: "open" }), "reopened").item.completed_at, null);
});
test("move is isolated from content and review never writes coordinates or metadata", () => {
  const moved = applyOperation(card, operation("move", 1, { pos_x: 600, pos_y: 400 }), "now").item;
  assert.equal(moved.body_md, card.body_md);
  assert.equal(moved.pos_x, 600);
  const before = structuredClone(moved);
  let review = startReview([moved.id]);
  review = reviewStep(review, "later");
  review = reviewStep(review, "later");
  assert.deepEqual(review.queue, []);
  assert.deepEqual(review.remainder, [moved.id]);
  assert.deepEqual(moved, before);
});
test("left postpones behind remaining cards once; pass is finite", () => {
  let review = startReview(["a", "b", "c"]);
  review = reviewStep(review, "later");
  assert.deepEqual(review.queue, ["b", "c", "a"]);
  for (let i = 0; i < 5; i++) review = reviewStep(review, "later");
  assert.deepEqual(review.queue, []);
  assert.deepEqual(review.remainder, ["a", "b", "c"]);
});
test("remote updates retain focused identity; deletions remove it", () => {
  const review = startReview(["b", "a"]);
  assert.deepEqual(reconcileReview(review, ["a", "b", "c"]).queue, ["b", "a", "c"]);
  assert.deepEqual(reconcileReview(review, ["a"]).queue, ["a"]);
});
test("gesture axis locks, thresholds, invalid input rejected", () => {
  assert.equal(gesturePhase(4, 2, null), null);
  assert.equal(gesturePhase(12, 30, null), "vertical");
  assert.equal(gesturePhase(100, 30, "vertical"), "vertical");
  assert.equal(gesturePhase(30, 12, null), "horizontal");
  for (const value of [{}, { ...create, base: -1 }, { ...create, value: { title: "a", admin: true } }, operation("move", 1, { pos_x: NaN, pos_y: 50 })]) {
    assert.throws(() => parseOperation(value));
  }
});
test("purge requires matching trashed revision and returns content-free permanent marker", () => {
  assert.equal(applyOperation(card, operation("purge", 1), "now").ok, false);
  const deleted = applyOperation(card, operation("delete", 1), "now").item;
  assert.equal(applyOperation(deleted, operation("purge", 1), "now").ok, false);
  assert.deepEqual(applyOperation(deleted, operation("purge", 2), "now"), { ok: true, purged: { id: card.id, rev: 3 } });
});
test("operation predecessors are bounded stable identifiers and cannot refer to themselves", () => {
  assert.throws(() => parseOperation({ ...create, after: create.id }));
  assert.throws(() => parseOperation({ ...create, after: {} }));
  assert.equal(parseOperation({ ...create, after: "previous-op" }).after, "previous-op");
});
test("palette accepts hash identity across statuses without changing card state", () => {
  assert.equal(matchesPalette(card, "#" + card.short_id), true);
  assert.equal(matchesPalette(card, "+home"), true);
  assert.equal(matchesPalette(card, "@shops"), true);
  assert.equal(matchesPalette({ ...card, status: "archived" }, "Oat"), true);
});
test("native modifier keymap covers camera, destinations, editing and composition safety", () => {
  const key = (key, extra = {}) => keyboardAction({ key, ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, isComposing: false, ...extra });
  for (const [input, expected] of Object.entries({ k: "palette", n: "new", Enter: "complete", Backspace: "delete", "1": "board", "2": "editor", ")": "centre", r: "refresh" })) assert.equal(key(input), expected);
  for (const [input, expected] of Object.entries({ ArrowDown: "filter-next", ArrowUp: "filter-prev", ArrowLeft: "pan-left", ArrowRight: "pan-right", h: "pan-left", l: "pan-right", k: "pan-up", j: "pan-down", "=": "zoom-in", "+": "zoom-in", "-": "zoom-out", "0": "reset" })) assert.equal(key(input, { altKey: true }), expected);
  for (const input of ["=", "+", "-", "0"]) {
    assert.equal(key(input), undefined); // Browser owns content zoom.
    assert.equal(key(input, { ctrlKey: false, metaKey: true }), undefined);
  }
  assert.equal(key("P", { shiftKey: true }), "preview");
  assert.equal(key("F", { shiftKey: true }), "filters");
  assert.equal(key("0", { shiftKey: true }), "centre");
  assert.equal(key("Enter", { isComposing: true }), undefined);
  assert.equal(key("q"), undefined); // Browser/OS owns Quit.
});
