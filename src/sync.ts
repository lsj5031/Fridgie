import { applyOperation, parseOperation, validateOperationSize, operationRejection, coalesceActivity, type Card, type Operation, type Snapshot, type Outcome, type Purged, type ItemEvent } from "../shared/model.ts";
export interface Draft { operation: Operation; error: string }
export interface EditorDraft {
  owner: string; cardId: string; base: number; generation: number; after?: string;
  type: "create" | "edit"; value: Operation["value"];
}
export interface LocalState { snapshot: Snapshot; outbox: Operation[]; drafts: Draft[]; editors?: Record<string, EditorDraft> }
const empty = (): LocalState => ({ snapshot: { schema: 1, seq: 0, items: [] }, outbox: [], drafts: [] });
let database: Promise<IDBDatabase> | undefined;
function db() {
  return database ||= new Promise((resolve, reject) => {
    const request = indexedDB.open("fridgie-v1", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("state");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
export async function readLocal(): Promise<LocalState> {
  const database = await db();
  return new Promise((resolve, reject) => {
    const tx = database.transaction("state", "readonly");
    const request = tx.objectStore("state").get("board");
    request.onsuccess = () => resolve(request.result || empty());
    request.onerror = () => reject(request.error);
  });
}
export async function changeLocal(change: (state: LocalState) => LocalState) {
  const database = await db();
  await new Promise<void>((resolve, reject) => {
    const tx = database.transaction("state", "readwrite");
    const store = tx.objectStore("state");
    const request = store.get("board");
    request.onsuccess = () => {
      try { store.put(change(request.result || empty()), "board"); }
      catch (error) { tx.abort(); reject(error); }
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error("Local write failed"));
  });
  window.dispatchEvent(new Event("fridgie-local"));
  channel?.postMessage("changed");
}
export function visibleCards(state: LocalState): Card[] {
  const purged = new Set(state.snapshot.purged?.map((item) => item.id));
  const cards = new Map(state.snapshot.items.filter((item) => !purged.has(item.id)).map((item) => [item.id, item]));
  for (const op of state.outbox) {
    if (purged.has(op.cardId)) continue;
    const result = applyOperation(cards.get(op.cardId), op, new Date().toISOString(), cards.size);
    if (result.ok && result.item) cards.set(op.cardId, result.item);
    if (result.ok && result.purged) { cards.delete(op.cardId); purged.add(op.cardId); }
  }
  return [...cards.values()];
}
export async function enqueue(type: Operation["type"], cardId: string, value: Operation["value"], baseOverride?: number, after?: string, editor?: EditorDraft) {
  const id = crypto.randomUUID();
  await changeLocal((state) => {
    const current = visibleCards(state).find((item) => item.id === cardId);
    const predecessor = after || state.outbox.findLast((entry) => entry.cardId === cardId)?.id;
    const operation = parseOperation({ id, cardId, base: baseOverride ?? current?.rev ?? 0, type, value, ...(predecessor ? { after: predecessor } : {}) });
    validateOperationSize(operation);
    const result = applyOperation(current, operation, new Date().toISOString(), visibleCards(state).length);
    if (!result.ok && !["conflict", "deleted", "missing"].includes(result.error || "")) throw new Error(result.error);
    const editors = { ...state.editors };
    if (editor && editors[editor.owner]?.cardId === cardId && editors[editor.owner]?.generation === editor.generation) delete editors[editor.owner];
    return { ...state, editors, outbox: [...state.outbox, operation] };
  });
  void synchronize();
  return id;
}
function mergeItems(a: Card[], b: Card[]) {
  const items = new Map(a.map((item) => [item.id, item]));
  for (const item of b) if ((items.get(item.id)?.rev || 0) <= item.rev) items.set(item.id, item);
  return [...items.values()];
}
export let connection: "connecting" | "online" | "offline" | "locked" = "connecting";
function setConnection(value: typeof connection) {
  connection = value;
  window.dispatchEvent(new Event("fridgie-connection"));
}
let syncing = false;
let requested = false;
let retries = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let websocket: WebSocket | undefined;
const channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("fridgie-v1") : undefined;
if (channel) channel.onmessage = () => window.dispatchEvent(new Event("fridgie-local"));
type ChangeMessage = { type?: string; seq?: number; full?: boolean; item?: Card; purged?: Purged; event?: ItemEvent };
async function applyRemoteChange(message: ChangeMessage) {
  const seq = message.seq;
  if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 1 || message.full || (!message.item && !message.purged)) {
    void synchronize();
    return;
  }
  const current = await readLocal();
  if (seq <= current.snapshot.seq) return;
  // Missing an intermediate sequence means this is not a safe incremental apply.
  if (seq > current.snapshot.seq + 1 || (message.event && message.event.seq > (current.snapshot.eventSeq || 0) + 1)) {
    void synchronize();
    return;
  }
  let needsFull = false;
  await changeLocal((state) => {
    if (seq <= state.snapshot.seq) return state;
    if (seq > state.snapshot.seq + 1 || (message.event && message.event.seq > (state.snapshot.eventSeq || 0) + 1)) {
      needsFull = true;
      return state;
    }
    const snapshot = mergeSnapshot(state.snapshot, {
      schema: 1, seq, items: message.item ? [message.item] : [], purged: message.purged ? [message.purged] : [],
    });
    const event = message.event;
    if (!event || event.seq <= (snapshot.eventSeq || 0)) return { ...state, snapshot };
    return { ...state, snapshot: {
      ...snapshot,
      eventSeq: event.seq,
      activity: coalesceActivity([...(snapshot.activity || []), event]),
    } };
  });
  if (needsFull) void synchronize();
}
export async function synchronize(reset = false): Promise<void> {
  if (reset) retries = 0;
  if (syncing) { requested = true; return; }
  syncing = true;
  clearTimeout(timer);
  try {
    for (let sent = 0; sent < 20; sent++) {
      const op = (await readLocal()).outbox[0];
      if (!op) break;
      const response = await fetch("/api/operations", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(op),
      });
      if (response.status === 401) { setConnection("locked"); return; }
      const rejection = operationRejection(response.status);
      if (!rejection && ![200, 409].includes(response.status)) throw new Error(`Sync ${response.status}`);
      const outcome: Outcome = rejection ?? await response.json();
      await changeLocal((state) => ({
        ...state,
        snapshot: mergeSnapshot(state.snapshot, { schema: 1, seq: state.snapshot.seq, items: outcome.item ? [outcome.item] : [], purged: outcome.purged ? [outcome.purged] : [] }),
        outbox: state.outbox.filter((entry) => entry.id !== op.id),
        drafts: !outcome.ok && !state.drafts.some((draft) => draft.operation.id === op.id)
          ? [...state.drafts, { operation: op, error: outcome.error || "conflict" }] : state.drafts,
      }));
    }
    const response = await fetch("/api/board");
    if (response.status === 401) { setConnection("locked"); return; }
    if (!response.ok) throw new Error(`Read ${response.status}`);
    const remote: Snapshot = await response.json();
    await changeLocal((state) => ({
      ...state, snapshot: mergeSnapshot(state.snapshot, remote),
    }));
    setConnection("online");
    retries = 0;
    if (!websocket || websocket.readyState >= WebSocket.CLOSING) {
      websocket = new WebSocket(`${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/api/events`);
      websocket.onopen = () => void synchronize();
      websocket.onmessage = (event) => {
        let message: ChangeMessage;
        try { message = JSON.parse(String(event.data)); }
        catch { void synchronize(); return; }
        if (!message || message.type !== "changed") { void synchronize(); return; }
        void applyRemoteChange(message);
      };
      websocket.onclose = (event) => {
        websocket = undefined;
        if (event.code === 4001) setConnection("locked");
        else { setConnection("offline"); schedule(); }
      };
      websocket.onerror = () => websocket?.close();
    }
    if ((await readLocal()).outbox.length) timer = setTimeout(() => void synchronize(), 100);
  } catch {
    setConnection("offline");
    schedule();
  } finally {
    syncing = false;
    if (requested && connection !== "locked") {
      requested = false;
      clearTimeout(timer);
      timer = setTimeout(() => void synchronize(), 100);
    }
  }
}
function mergeSnapshot(local: Snapshot, remote: Snapshot): Snapshot {
  const purged = new Map([...(local.purged || []), ...(remote.purged || [])].map((entry) => [entry.id, entry]));
  return { schema: 1, seq: Math.max(local.seq, remote.seq), purged: [...purged.values()],
    eventSeq: Math.max(local.eventSeq || 0, remote.eventSeq || 0),
    activity: (remote.eventSeq ?? -1) >= (local.eventSeq ?? 0) ? remote.activity || local.activity : local.activity,
    items: mergeItems(local.items, remote.items).filter((item) => !purged.has(item.id)) };
}
function schedule() {
  if (retries >= 5) return;
  clearTimeout(timer);
  timer = setTimeout(() => void synchronize(), Math.min(30000, 1000 * 2 ** retries++));
}
window.addEventListener("online", () => void synchronize(true));
