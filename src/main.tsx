import { createSignal, createMemo, createEffect, onSettled, untrack, For, Show } from "solid-js";
import { render } from "@solidjs/web";
import { toPng } from "html-to-image";
import { titleSyntax, matchesCard, type Card, type Operation } from "../shared/model.ts";
import { readLocal, visibleCards, enqueue, synchronize, connection, changeLocal, type LocalState, type EditorDraft } from "./sync.ts";
import { Editor, safeMarkdown } from "./editor.tsx";
import { Palette } from "./palette.tsx";
import { Sharing } from "./sharing.tsx";
import { keyboardAction } from "./keyboard.ts";
import { readPreferences, writePreferences } from "./preferences.ts";
import { startReview, reviewStep, reconcileReview, gesturePhase, type Review } from "./review.ts";
import "./style.css";

// Never retain the sharing fragment in history, storage, API URLs or logs.
let incomingKey: string | null = new URLSearchParams(location.hash.slice(1)).get("key");
if (location.hash) history.replaceState(null, "", location.pathname + location.search);
type BridgeMessage = { type: string; id?: string; x?: number; y?: number; positions?: { id: string; x: number; y: number }[] };
type UndoAction = { review: Review; label: string } & (
  { kind: "later" } | { kind: "card"; card: Card; expected: number; after: string; inverse: "restore" | "delete" | "status" }
);
const boardName = import.meta.env.VITE_BOARD_NAME || "Fridgie";

function App() {
  const preferences = readPreferences();
  const [local, setLocal] = createSignal<LocalState>({ snapshot: { schema: 1, seq: 0, items: [] }, outbox: [], drafts: [] });
  const [network, setNetwork] = createSignal(connection);
  const [hydrated, setHydrated] = createSignal(false);
  const [loadedRemote, setLoadedRemote] = createSignal(false);
  const [query, setQuery] = createSignal("");
  const [filter, setFilter] = createSignal(preferences.filter);
  const [mobile, setMobile] = createSignal(matchMedia("(max-width: 700px)").matches);
  const [review, setReview] = createSignal<Review>(startReview([]));
  const [editing, setEditing] = createSignal<{ card: Card | null; seed?: { title: string; body_md: string }; position?: { x: number; y: number }; recovery?: EditorDraft; preview?: boolean } | null>(null);
  const [selected, setSelected] = createSignal<string | null>(preferences.selected);
  const [preview, setPreview] = createSignal(preferences.preview);
  const [indexOpen, setIndexOpen] = createSignal(preferences.indexOpen);
  const [activityOpen, setActivityOpen] = createSignal(preferences.activityOpen);
  const [error, setError] = createSignal("");
  const [key, setKey] = createSignal("");
  const [share, setShare] = createSignal(false);
  const [dragX, setDragX] = createSignal(0);
  const [tearing, setTearing] = createSignal(false);
  const [undo, setUndo] = createSignal<UndoAction | null>(null);
  const [feedback, setFeedback] = createSignal("");
  const [undoing, setUndoing] = createSignal(false);
  const [undoRequest, setUndoRequest] = createSignal<{ id: string; label: string } | null>(null);
  const [purgeConfirm, setPurgeConfirm] = createSignal<string | null>(null);
  const [palette, setPalette] = createSignal(false);
  const [draftsOpen, setDraftsOpen] = createSignal(false);
  const cards = createMemo(() => visibleCards(local()));
  createEffect(() => ({ state: local(), request: undoRequest() }), ({ state, request }) => {
    if (!request) return;
    if (state.drafts.some((draft) => draft.operation.id === request.id)) {
      setFeedback("Undo could not be shared because this card changed elsewhere. Nothing was overwritten. Your change is kept in saved conflict drafts.");
      setUndoRequest(null);
    } else if (!state.outbox.some((operation) => operation.id === request.id)) {
      setFeedback(`${request.label} undone`);
      setUndoRequest(null);
    }
  });
  const counts = createMemo(() => {
    const live = cards().filter((card) => !card.deleted_at);
    return Object.fromEntries(["open", "done", "notes", "archived", "trash", "all"].map((scope) => [scope,
      scope === "trash" ? cards().length - live.length : scope === "all" ? live.length :
      live.filter((card) => scope === "notes" ? card.status === "open" && (card.kind === "note" || Boolean(card.body_md.trim())) : card.status === scope).length]));
  });
  createEffect(() => ({ filter: filter(), selected: selected(), preview: preview(), indexOpen: indexOpen(), activityOpen: activityOpen() }), writePreferences);
  const filtered = createMemo(() => {
    const q = query().toLowerCase();
    return cards().filter((card) => {
      const scope = filter();
      const included = scope === "trash" ? Boolean(card.deleted_at) : !card.deleted_at && (
        scope === "all" || card.status === scope ||
        scope === "notes" && card.status === "open" && (card.kind === "note" || Boolean(card.body_md.trim())) ||
        scope.startsWith("project:") && card.status === "open" && card.projects.includes(scope.slice(8)) ||
        scope.startsWith("context:") && card.status === "open" && card.contexts.includes(scope.slice(8)));
      return included && matchesCard(card, q);
    });
  });
  const tagFilters = createMemo(() => {
    const counts = new Map<string, number>();
    for (const card of cards().filter((card) => !card.deleted_at && card.status === "open")) {
      for (const tag of card.projects) counts.set(`project:${tag}`, (counts.get(`project:${tag}`) || 0) + 1);
      for (const tag of card.contexts) counts.set(`context:${tag}`, (counts.get(`context:${tag}`) || 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  });
  const pending = createMemo(() => filtered().filter((card) => card.status === "open" && !card.deleted_at));
  const top = createMemo(() => cards().find((card) => card.id === review().queue[0]));
  const isReview = createMemo(() => mobile() && filter() === "open");
  const ready = createMemo(() => hydrated() && (loadedRemote() || cards().length > 0 || network() !== "connecting" && network() !== "online"));
  createEffect(() => filter(), (scope) => { if (mobile() && scope !== "open") setIndexOpen(true); });
  let frame: HTMLIFrameElement | undefined;
  let cardElement: HTMLDivElement | undefined;
  let changingUndo = false;
  let ignoreClickUntil = 0;
  let captureVersion = 0;
  let gesture: { id: number; x: number; y: number; started: number; reading: boolean; cardId: string; axis: "horizontal" | "vertical" | null } | null = null;
  let springFrame = 0;
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const [reduced, setReduced] = createSignal(motion.matches);
  const interactiveTarget = (target: EventTarget | null) => target instanceof Element && target.closest("a,button,input,textarea,select,summary,[role=button],[contenteditable]:not([contenteditable=false])");
  function send(message: Record<string, unknown>) {
    frame?.contentWindow?.postMessage({ source: "fridgie-host", message }, location.origin);
  }
  function syncBoard() {
    if (!frame) return;
    if (isReview()) {
      const card = top();
      send({ type: "sync", items: card ? [{ ...card, pos_x: 0, pos_y: 0, rot_deg: 0 }] : [], filter_label: "Review" });
      send({ type: "viewport", pan_x: -12, pan_y: -12, zoom: frame.clientWidth / 264 });
      setTimeout(() => void captureCard(), 0);
    } else send({ type: "sync", items: filtered(), filter_label: filter() === "open" && !query() ? "Open" : query() ? "Search" : filter(), selected_id: selected() });
  }
  async function captureCard() {
    if (!cardElement || !top() || !isReview() || tearing()) return;
    const id = top()!.id, version = ++captureVersion;
    try {
      const dataURL = await toPng(cardElement, {
        pixelRatio: 2, skipFonts: true,
        style: { opacity: "1", boxShadow: "none", transform: "none" },
      });
      if (version === captureVersion && id === top()?.id) send({ type: "review_texture", id, dataURL });
    } catch { /* The original Board texture remains available if rasterization fails. */ }
  }
  createEffect(() => pending().map((card) => card.id).join(","), () => {
    const ids = untrack(() => pending().map((card) => card.id));
    setReview((current) => reconcileReview(current, ids));
  });
  createEffect(() => ({ items: filtered(), mode: isReview(), top: top()?.id }), () => syncBoard());
  async function login(value: string) {
    const response = await fetch("/api/session", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: value }) });
    if (!response.ok) throw new Error(response.status === 429 ? "Too many attempts. Try in a minute." : "Could not unlock this board.");
    setKey("");
    await synchronize(true);
  }
  async function mutate(type: Operation["type"], id: string, value: Operation["value"], base?: number, after?: string) {
    const operationId = await enqueue(type, id, value, base, after);
    setLocal(await readLocal());
    return operationId;
  }
  async function status(card: Card, value: Card["status"] | "delete" | "restore") {
    const previous = review();
    const after = await mutate(value === "delete" || value === "restore" ? value : "status", card.id, value === "delete" || value === "restore" ? {} : { status: value }, card.rev);
    const label = value === "done" ? "Completed card" : value === "open" ? "Reopened card" : value === "delete" ? "Moved card to Trash" : value === "restore" ? "Restored card" : "Archived card";
    const action: UndoAction = { kind: "card", label, card, expected: card.rev + 1, review: previous, after, inverse: value === "delete" ? "restore" : value === "restore" ? "delete" : "status" };
    setUndo(action);
    setUndoRequest(null);
    setFeedback(`${label} · saved on this device`);
  }
  async function undoAction(action: UndoAction | null) {
    if (!action || changingUndo) return;
    changingUndo = true; setUndoing(true);
    try {
      if (action.kind === "card") {
        const current = visibleCards(await readLocal()).find((card) => card.id === action.card.id);
        if (!current || current.rev !== action.expected) {
          setFeedback("This card changed since that action. Nothing was overwritten. Use Done or Trash to recover it.");
          setUndo(null);
          return;
        }
        const id = await mutate(action.inverse, action.card.id, action.inverse === "status" ? { status: action.card.status } : {}, action.expected, action.after);
        setUndoRequest({ id, label: action.label });
      }
      setReview(reconcileReview(action.review, pending().map((card) => card.id)));
      setFeedback(action.kind === "later" ? "Later undone · back in this pass" : "Undo saved on this device · waiting to sync");
      if (undo() === action) setUndo(null);
    } finally { changingUndo = false; setUndoing(false); }
  }
  const undoLast = () => undoAction(undo());
  async function purge(card: Card) {
    if (purgeConfirm() !== card.id) { setPurgeConfirm(card.id); return; }
    await mutate("purge", card.id, {}, card.rev);
    const last = undo();
    if (last?.kind === "card" && last.card.id === card.id) setUndo(null);
    setFeedback("Permanently deleted card");
    setUndoRequest(null);
    setPurgeConfirm(null);
  }
  async function decide(action: "complete" | "later") {
    const card = top();
    if (!card || tearing() || editing()) return;
    cancelGesture();
    const next = reviewStep(review(), action);
    try {
      if (action === "complete") {
        setTearing(true);
        send({ type: "review_peel", id: card.id, progress: reduced() ? 0 : 1 });
        await new Promise((resolve) => setTimeout(resolve, reduced() ? 0 : 260));
        await status(card, "done");
      } else {
        setUndo({ kind: "later", review: review(), label: "Later" });
        setUndoRequest(null);
        setFeedback(next.remainder.includes(card.id) ? "Left for another pass · still Pending. Nothing moved on your calendar." : "Moved to the back of this pass · still Pending");
      }
      setReview(next);
    } catch (error) { setError(String(error)); }
    finally { setDragX(0); setTearing(false); send({ type: "review_peel", id: card.id, progress: 0 }); }
  }
  function pointerDown(event: PointerEvent) {
    if (event.isPrimary === false) { cancelGesture(); return; }
    const reading = event.target instanceof Element && Boolean(event.target.closest(".card-reading"));
    if (editing() || tearing() || gesture || event.button !== 0 || !top() || interactiveTarget(event.target) ||
        (reading && event.pointerType !== "touch" && event.pointerType !== "pen") || !window.getSelection()?.isCollapsed) return;
    cancelGesture();
    gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, started: performance.now(), reading, cardId: top()!.id, axis: null };
    void captureCard();
  }
  function pointerMove(event: PointerEvent) {
    if (!gesture || event.pointerId !== gesture.id) return;
    // A stationary hold belongs to native text selection, not a delayed swipe.
    if (gesture.cardId !== top()?.id || (!window.getSelection()?.isCollapsed && gesture.axis !== "horizontal") ||
        (gesture.reading && !gesture.axis && performance.now() - gesture.started > 350)) { cancelGesture(); return; }
    const dx = event.clientX - gesture.x, dy = event.clientY - gesture.y;
    gesture.axis = gesturePhase(dx, dy, gesture.axis);
    if (gesture.axis !== "horizontal") return;
    if (!cardElement?.hasPointerCapture(event.pointerId)) cardElement?.setPointerCapture(event.pointerId);
    event.preventDefault();
    setDragX(dx);
    send({ type: "review_peel", id: gesture.cardId, progress: reduced() ? 0 : Math.min(1, Math.max(0, dx) / 160) });
  }
  function cancelGesture() {
    const id = gesture?.cardId ?? (springFrame ? top()?.id : undefined), pointerId = gesture?.id;
    cancelAnimationFrame(springFrame);
    springFrame = 0;
    if (gesture?.axis) ignoreClickUntil = performance.now() + 400;
    gesture = null;
    if (pointerId !== undefined && cardElement?.hasPointerCapture(pointerId)) cardElement.releasePointerCapture(pointerId);
    setDragX(0);
    if (id) send({ type: "review_peel", id, progress: 0 });
  }
  function springBack(from: number, cardId: string) {
    if (reduced() || !from) return;
    const start = performance.now();
    const tick = (now: number) => {
      if (cardId !== top()?.id) { cancelGesture(); return; }
      const remaining = Math.max(0, 1 - (now - start) / 180);
      const dx = from * remaining ** 3;
      setDragX(dx);
      send({ type: "review_peel", id: cardId, progress: Math.max(0, dx) / 160 });
      springFrame = remaining ? requestAnimationFrame(tick) : 0;
    };
    setDragX(from);
    springFrame = requestAnimationFrame(tick);
  }
  function pointerUp(event: PointerEvent) {
    if (!gesture || gesture.id !== event.pointerId) return;
    const dx = event.clientX - gesture.x;
    const horizontal = gesture.axis === "horizontal";
    const sameCard = gesture.cardId === top()?.id;
    const from = dragX(), cardId = gesture.cardId;
    cancelGesture();
    if (horizontal && sameCard && Math.abs(dx) >= 96) {
      ignoreClickUntil = performance.now() + 400;
      void decide(dx > 0 ? "complete" : "later");
    } else if (horizontal && sameCard) springBack(from, cardId);
  }
  function openEditor(card: Card | null, position?: { x: number; y: number }) {
    cancelGesture();
    setSelected(card?.id || null);
    if (card && !isReview()) send({ type: "select", id: card.id });
    setEditing({ card, position });
  }
  function showPalette(value: boolean) {
    setPalette(value);
  }
  async function action(name: string, owner?: string) {
    const current = visibleCards(await readLocal());
    const card = current.find((card) => card.id === (owner || selected() || top()?.id));
    if (name === "palette") showPalette(!palette());
    if (name === "new") openEditor(null);
    if (name === "complete" && card && !card.deleted_at) await status(card, card.status === "open" ? "done" : "open");
    if (name === "delete" && card && !card.deleted_at) await status(card, "delete");
    if ((name === "editor" || name === "preview") && card && !card.deleted_at) {
      openEditor(card);
      if (name === "preview") { setPreview(true); setEditing({ card, preview: true }); }
    }
    if (name === "board") {
      setEditing(null);
      if (["done", "archived", "trash", "all"].includes(filter())) setFilter("open");
      frame?.focus();
    }
    if (name === "filters") document.querySelector<HTMLButtonElement>("nav button")?.focus();
    if (name.startsWith("filter-")) {
      const scopes = ["open", "done", "notes", ...tagFilters().map(([key]) => key)];
      const index = Math.max(0, scopes.indexOf(filter()));
      setFilter(scopes[(index + (name === "filter-next" ? 1 : -1) + scopes.length) % scopes.length]);
    }
    if (name.startsWith("pan-")) {
      const [dx, dy] = ({ "pan-left": [-96, 0], "pan-right": [96, 0], "pan-up": [0, -96], "pan-down": [0, 96] } as Record<string, number[]>)[name];
      send({ type: "camera", action: "pan", dx, dy });
    }
    if (name === "zoom-in" || name === "zoom-out") send({ type: "camera", action: "zoom", factor: name === "zoom-in" ? 1.12 : 1 / 1.12 });
    if (name === "reset" || name === "centre") send({ type: "camera", action: name });
    if (name === "refresh") await synchronize(true);
  }
  onSettled(() => {
    const media = matchMedia("(max-width: 700px)");
    const resize = () => { cancelGesture(); setMobile(media.matches); setTimeout(syncBoard, 0); };
    const motionChange = () => { setReduced(motion.matches); cancelGesture(); };
    const extraPointer = (event: PointerEvent) => { if (gesture && event.pointerId !== gesture.id) cancelGesture(); };
    const selectionChange = () => {
      if (!gesture || window.getSelection()?.isCollapsed) return;
      // A confirmed horizontal drag owns the input, including queued pen selection.
      if (gesture.axis === "horizontal") window.getSelection()?.removeAllRanges();
      else cancelGesture();
    };
    // Pen compatibility mouse events can start selection after pointer intent locks.
    const selectionStart = (event: Event) => { if (gesture?.axis === "horizontal") event.preventDefault(); };
    const localChange = () => { void readLocal().then((state) => { setLocal(state); setHydrated(true); }).catch(() => setError("Could not read saved cards on this device. Retry sync before making changes.")); };
    const connectionChange = () => { setNetwork(connection); if (connection === "online") setLoadedRemote(true); };
    const message = (event: MessageEvent) => {
      if (event.origin !== location.origin || event.source !== frame?.contentWindow || event.data?.source !== "fridgie-board") return;
      const data = event.data.message as BridgeMessage;
      const card = cards().find((card) => card.id === data.id);
      if (data.type === "ready") syncBoard();
      if (data.type === "review_texture_ready" && cardElement) cardElement.dataset.textureReady = data.id;
      if (data.type === "host_key") {
        const key = event.data.message;
        window.dispatchEvent(new KeyboardEvent("keydown", { key: key.key, ctrlKey: key.ctrlKey, metaKey: key.metaKey, shiftKey: key.shiftKey, altKey: key.altKey }));
      }
      if (isReview()) return;
      if (data.type === "ready") {
        try {
          const viewport = JSON.parse(localStorage.getItem("fridgie-viewport") || "null");
          if (viewport) send({ type: "viewport", ...viewport });
        } catch { /* An invalid local camera must not affect saved card positions. */ }
      }
      if (data.type === "camera_changed") {
        const { pan_x, pan_y, zoom } = event.data.message;
        try { localStorage.setItem("fridgie-viewport", JSON.stringify({ pan_x, pan_y, zoom })); } catch {}
      }
      if (data.type === "select_note" && card) openEditor(card);
      if (data.type === "create_note_at") openEditor(null, { x: Math.max(8, Math.min(6000, data.x || 96)), y: Math.max(8, Math.min(6000, data.y || 96)) });
      if (data.type === "move_note" && card) void mutate("move", card.id, { pos_x: data.x, pos_y: data.y }, card.rev).catch((error) => setError(String(error)));
      if (data.type === "peel_complete" && card) void status(card, "done").catch((error) => { setError(String(error)); syncBoard(); });
      if (data.type === "layout_notes") for (const position of data.positions || []) void mutate("move", position.id, { pos_x: position.x, pos_y: position.y }).catch((error) => setError(String(error)));
      if (data.type === "clear_filter") { setQuery(""); setFilter("open"); }
      if (data.type === "new_note") openEditor(null);
    };
    const keyboard = (event: KeyboardEvent) => {
      if (event.isComposing || editing() || palette() || share()) return;
      const textFocus = event.target instanceof HTMLElement && event.target.closest("input,textarea,select,[contenteditable]:not([contenteditable=false])");
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "z") {
        if (!textFocus && undo()) { event.preventDefault(); void undoLast().catch((error) => setError(String(error))); }
        return;
      }
      const intent = keyboardAction(event);
      if (intent) { event.preventDefault(); void action(intent).catch((error) => setError(String(error))); return; }
      if (textFocus) return;
      if (event.target instanceof Element && event.target.closest("a,button,summary,[role=button]")) return;
      if (event.key.toLowerCase() === "n") { event.preventDefault(); openEditor(null); }
      if (!isReview() && ["ArrowDown", "ArrowUp"].includes(event.key) && filtered().length) {
        event.preventDefault();
        const index = filtered().findIndex((card) => card.id === selected());
        const next = filtered()[(Math.max(index, 0) + (event.key === "ArrowDown" ? 1 : -1) + filtered().length) % filtered().length];
        setSelected(next.id); send({ type: "select", id: next.id });
      }
      if (!isReview() && event.key === "Enter") {
        const card = cards().find((card) => card.id === selected());
        if (card) openEditor(card);
      }
      if (isReview() && event.key === "ArrowRight") { event.preventDefault(); void decide("complete"); }
      if (isReview() && event.key === "ArrowLeft") { event.preventDefault(); void decide("later"); }
      if (isReview() && event.key === "Enter" && top()) openEditor(top()!);
    };
    media.addEventListener("change", resize);
    motion.addEventListener("change", motionChange);
    window.addEventListener("pointerdown", extraPointer, true);
    document.addEventListener("selectionchange", selectionChange);
    document.addEventListener("selectstart", selectionStart);
    window.addEventListener("blur", cancelGesture);
    window.addEventListener("resize", resize);
    window.addEventListener("message", message);
    window.addEventListener("keydown", keyboard);
    window.addEventListener("fridgie-local", localChange);
    window.addEventListener("fridgie-connection", connectionChange);
    localChange();
    if (incomingKey) {
      const value = incomingKey;
      incomingKey = null;
      void login(value).catch((error) => setError(String(error)));
    } else void synchronize(true);
    if ("serviceWorker" in navigator && import.meta.env.PROD) void navigator.serviceWorker.register("/sw.js").catch(() => setError("Offline shell unavailable; saved cards remain in this browser."));
    return () => {
      media.removeEventListener("change", resize);
      motion.removeEventListener("change", motionChange);
      window.removeEventListener("pointerdown", extraPointer, true);
      document.removeEventListener("selectionchange", selectionChange);
      document.removeEventListener("selectstart", selectionStart);
      cancelGesture();
      window.removeEventListener("blur", cancelGesture);
      window.removeEventListener("resize", resize);
      window.removeEventListener("message", message);
      window.removeEventListener("keydown", keyboard);
      window.removeEventListener("fridgie-local", localChange);
      window.removeEventListener("fridgie-connection", connectionChange);
    };
  });
  return <><div class="board-content">
    <header><a class="brand" href="/">{boardName}<span class="brand-dot">•</span></a><span class="tagline">A little room for what matters.</span>
      <button class="connection" onClick={() => void synchronize(true)} title="Retry sync">{network()}<Show when={local().outbox.length}> · {local().outbox.length} saved locally</Show></button>
      <button aria-label="Share board" onClick={() => setShare(true)}>Share</button>
      <button class="primary" onClick={() => openEditor(null)}>+ New card</button></header>
    <nav aria-label="Board filters"><div class="filters"><For each={["open", "done", "trash"]}>{(value) =>
      <button aria-pressed={filter() === value ? "true" : "false"} onClick={() => setFilter(value)}>{value === "open" ? "Pending" : value === "archived" ? "Archive" : value[0].toUpperCase() + value.slice(1)}<span class="filter-count" aria-hidden="true" data-count={counts()[value]} /></button>}</For></div>
      <details class="more-filters"><summary>{filter().startsWith("project:") ? "+" + filter().slice(8) : filter().startsWith("context:") ? "@" + filter().slice(8) : filter() === "notes" ? "Notes" : filter() === "archived" ? "Archive" : filter() === "all" ? "All cards" : "More views"}</summary><div class="filters"><For each={["notes", "archived", "all"]}>{(value) =>
        <button aria-pressed={filter() === value ? "true" : "false"} onClick={() => setFilter(value)}>{value === "archived" ? "Archive" : value[0].toUpperCase() + value.slice(1)}<span class="filter-count" aria-hidden="true" data-count={counts()[value]} /></button>}</For></div>
      <select aria-label="Project or context filter" value={filter().startsWith("project:") || filter().startsWith("context:") ? filter() : ""} onChange={(event) => setFilter(event.currentTarget.value || "open")}>
        <option value="" selected={!filter().startsWith("project:") && !filter().startsWith("context:")}>Projects / contexts</option><For each={tagFilters()}>{([tag, count]) => <option value={tag} selected={filter() === tag}>{tag.startsWith("project:") ? "+" + tag.slice(8) : "@" + tag.slice(8)} ({count})</option>}</For>
      </select>
      </details>
      <input type="search" enterkeyhint="search" name="search" aria-label="Search cards" placeholder="Filter this view" value={query()} onInput={(event) => setQuery(event.currentTarget.value)} />
      <button class="find-any" onClick={() => showPalette(true)}>Find any card</button>
    </nav>
    <Show when={feedback()}><div class="undo" role="status"><span>{feedback()}</span>
      <Show when={undo()}><button disabled={undoing()} onClick={() => void undoLast().catch((error) => setError(String(error)))}>{undo()?.kind === "later" ? "Undo Later" : "Undo"}</button></Show>
    </div></Show>
    <Show when={error()}><div role="alert" class="banner">{error()} <button onClick={() => setError("")}>Dismiss</button></div></Show>
    <Show when={network() === "locked"}><section class="unlock paper">
      <form onSubmit={(event) => { event.preventDefault(); void login(key()).catch((error) => setError(String(error))); }}>
        <label>Board key<input aria-label="Board key" type="password" value={key()} onInput={(event) => setKey(event.currentTarget.value)} autocomplete="off" autocapitalize="none" autocorrect="off" enterkeyhint="done" /></label>
        <button class="primary">Unlock board</button>
      </form><p class="hint">Saved local cards and unsent changes stay on this device.</p>
    </section></Show>
    <Show when={isReview()} fallback={<main class="desktop" aria-busy={ready() ? "false" : "true"}>
      <iframe title="Free paper board" src="/board-board.html" ref={(el) => { frame = el; }} onLoad={syncBoard} />
      <Show when={!ready()}><div class="board-state paper" role="status">Loading saved cards…</div></Show>
    </main>}>
      <main class="review" aria-label="Review pending cards" aria-busy={ready() ? "false" : "true"}>
        <div class="review-heading"><span>THE DAILY STACK</span><span>{review().queue.length} to review</span></div>
        <Show when={ready()} fallback={<section class="pass-end paper" role="status"><p>Loading saved cards…</p></section>}>
        <Show when={top()} fallback={<section class="pass-end paper"><h1>{query() ? "No matching cards." : pending().length ? "Pass complete." : loadedRemote() ? "No pending cards." : "No pending cards saved here."}</h1>
          <p>{query() ? "Try another search or clear this view’s filter." : pending().length ? `${pending().length} pending ${pending().length === 1 ? "card remains" : "cards remain"} for another pass. Nothing moved on your calendar.` : loadedRemote() ? "Add a card, or reopen one from Done." : "Reconnect or unlock the board to check for shared cards."}</p>
          <Show when={query()}><button onClick={() => setQuery("")}>Clear search</button></Show>
          <Show when={pending().length}><button onClick={() => setReview(startReview(pending().map((card) => card.id)))}>Review remainder</button></Show>
          <button class="primary" onClick={() => openEditor(null)}>New card</button></section>}>
          {(card) => <div class="stack-wrap">
            <Show when={pending().length > 3}><div class="stack-edge edge-three" /></Show>
            <Show when={pending().length > 2}><div class="stack-edge edge-two" /></Show>
            <Show when={pending().length > 1}><div class="stack-edge edge-one" /></Show>
            <div class="review-surface" data-phase={tearing() ? "complete" : dragX() > 0 ? "tear" : dragX() < 0 ? "later" : "rest"}
              style={{ transform: dragX() < 0 && !reduced() ? `translateX(${dragX()}px) rotate(${dragX() / 40}deg)` : "none" }}>
              <iframe class="tear-renderer" title="Paper tear animation" tabindex="-1" aria-hidden="true" src="/board-board.html?review" ref={(el) => { frame = el; }} onLoad={syncBoard} />
              <div class="review-card paper" data-color={card().color}
                ref={(el) => { cardElement = el; }}
                style={{ opacity: !reduced() && (dragX() > 0 || tearing()) ? "0" : "1" }}
                onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerCancel={cancelGesture}
                onLostPointerCapture={(event) => { if (gesture?.id === event.pointerId && event.target === cardElement) cancelGesture(); }}
                onClick={(event) => { if (!interactiveTarget(event.target) && (event.target as HTMLElement).closest(".card-head,.card-foot") && window.getSelection()?.isCollapsed && performance.now() > ignoreClickUntil && !tearing()) openEditor(card()); }}>
                <div class="card-head"><span>{card().kind === "note" ? "NOTE" : "TO DO"} / {card().projects[0] || "HOUSEHOLD"}</span><span>{card().short_id}</span></div>
                <div class="card-reading"><h1>{card().title}</h1><div class="markdown" innerHTML={safeMarkdown(card().body_md)} /></div>
                <div class="card-foot"><span>{card().priority ? `PRIORITY ${card().priority}` : "ONE THING AT A TIME"}</span><span>{card().contexts.map((c) => `@${c}`).join(" ")}</span></div>
              </div>
            </div>
            <Show when={dragX() !== 0 && !tearing()}><div class="swipe-feedback" aria-hidden="true">
              <span>{dragX() > 0 ? "Complete" : "Next card"} · {Math.abs(dragX()) >= 96 ? "Release" : "Keep swiping"}</span>
              <progress max="96" value={Math.min(96, Math.abs(dragX()))} />
            </div></Show>
          </div>}
        </Show>
        </Show>
        <Show when={top()}><div class="review-actions"><button onClick={() => void decide("later")} aria-label="Later in this pass">← Later</button>
          <button onClick={() => top() && openEditor(top()!)}>Edit</button><button class="primary" onClick={() => void decide("complete")}>Done →</button></div>
          <p class="gesture-hint">Swipe the card: right to complete, left for next. Scroll to read.</p></Show>
      </main>
    </Show>
    <div class="utility-dock">
      <Show when={!isReview()}><details class="card-index" open={indexOpen()} onToggle={(event) => setIndexOpen(event.currentTarget.open)}><summary>Cards & keyboard actions ({filtered().length})</summary>
        <div class="board-controls"><button onClick={() => send({ type: "reflow" })}>Tidy board</button><button onClick={() => send({ type: "camera", action: "centre" })}>Center</button><button aria-label="Zoom in" onClick={() => send({ type: "camera", action: "zoom", factor: 1.12 })}>+</button><button aria-label="Zoom out" onClick={() => send({ type: "camera", action: "zoom", factor: 1 / 1.12 })}>−</button></div>
        <details class="shortcuts"><summary>Keyboard & paper controls</summary><p>Drag a card to move it. Pull an edge inward to tear it off. Only Tidy board rearranges saved positions.</p>
          <p>Cmd/Ctrl-Z undoes the last board action, not text edits. Done / Reopen and Trash / Restore remain available after reload.</p>
          <p>Cmd/Ctrl: K find · N new · Enter complete/reopen · Backspace trash · Shift-P preview · 1 board · 2 editor · Shift-F filters · R sync.</p>
          <p>Cmd/Ctrl + Alt: ↑↓ filters · ←→ or HJKL pan. Cmd/Ctrl + Alt: +/- board zoom · 0 reset. Shift-0 center. Browser zoom keeps its usual shortcuts. Arrows choose · Enter edits · Escape closes or offers to keep an unfinished draft.</p></details>
        <For each={filtered()}>{(card) =>
          <div class="index-row"><button onClick={() => openEditor(card)}>{card.title}</button>
            <Show when={!card.deleted_at} fallback={<><button onClick={() => void status(card, "restore").catch((error) => setError(String(error)))}>Restore</button>
              <button onClick={() => void purge(card).catch((error) => setError(String(error)))}>{purgeConfirm() === card.id ? "Confirm delete forever" : "Delete forever"}</button>
              <Show when={purgeConfirm() === card.id}><button onClick={() => setPurgeConfirm(null)}>Keep in Trash</button></Show></>}>
              <button onClick={() => void status(card, card.status === "done" ? "open" : "done").catch((error) => setError(String(error)))}>{card.status === "done" ? "Reopen" : "Done"}</button>
              <button onClick={() => void status(card, "archived").catch((error) => setError(String(error)))}>Archive</button><button onClick={() => void status(card, "delete").catch((error) => setError(String(error)))}>Trash</button>
            </Show></div>}</For>
      </details></Show>
    <details class="activity-feed" open={activityOpen()} onToggle={(event) => setActivityOpen(event.currentTarget.open)}>
      <summary>Activity ({local().snapshot.activity?.length || 0})</summary>
      <Show when={local().snapshot.activity?.length} fallback={<p>No recorded activity yet.</p>}>
        <ol><For each={local().snapshot.activity || []}>{(event) => {
          const current = () => cards().find((card) => card.id === event.item_id);
          return <li data-actor={event.actor} data-action={event.action} data-seq={event.seq}>
            <span class="activity-actor">{event.actor}</span> {event.action} <span class="activity-id">#{event.short_id}</span>
            <Show when={current()} fallback={<span class="activity-title">Removed card</span>}>
              {(card) => <button onClick={() => { setFilter(card().deleted_at ? "trash" : card().status); openEditor(card()); }}>{card().title}</button>}
            </Show>
            <time datetime={event.created_at}>{new Date(event.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</time>
          </li>;
        }}</For></ol>
      </Show>
    </details>
    </div>
    <Show when={local().drafts.length}><button class="draft-alert" onClick={() => setDraftsOpen(!draftsOpen())}>{local().drafts.length} saved conflict drafts</button></Show>
    <Show when={Object.keys(local().editors || {}).length && !editing()}><section class="drafts paper" aria-label="Unsaved editor drafts"><h2>Unsaved editor drafts</h2>
      <For each={Object.values(local().editors || {})}>{(draft) => <article><pre>{String(draft.value.title)}{"\n"}{String(draft.value.body_md || "")}</pre>
        <button onClick={() => setEditing({ card: cards().find((card) => card.id === draft.cardId) || null, recovery: draft })}>Recover in editor</button>
        <button onClick={() => void changeLocal((state) => { const editors = { ...state.editors }; delete editors[draft.owner]; return { ...state, editors }; })}>Discard unsaved draft</button>
      </article>}</For></section></Show>
    <Show when={draftsOpen()}><section class="drafts paper"><h2>Nothing was overwritten.</h2><For each={local().drafts}>{(draft) =>
      <article><p>{draft.error === "conflict" || draft.error === "predecessor-failed" ? "This card changed elsewhere. Your version is kept here; nothing was overwritten." : "This change could not be applied. Your version is kept here."}</p>
        <h3>{String(draft.operation.value.title || cards().find((card) => card.id === draft.operation.cardId)?.title || "Card change")}</h3>
        <p class="draft-body">{String(draft.operation.value.body_md || (draft.operation.type === "status" ? `Requested state: ${draft.operation.value.status}` : draft.operation.type))}</p>
        <p>Copy your version to the editor with autosave. This saved draft stays here until you discard it.</p>
        <details><summary>Technical details</summary><pre>{draft.error}{"\n"}{JSON.stringify(draft.operation.value, null, 2)}</pre></details>
        <button onClick={() => {
          const current = cards().find((card) => card.id === draft.operation.cardId);
          const title = String(draft.operation.value.title || current && titleSyntax(current) || "Recovered draft");
          const body_md = String(draft.operation.value.body_md ?? current?.body_md ?? "");
          if (current && !current.deleted_at) setEditing({ card: current, seed: { title, body_md } });
          else setEditing({ card: null, seed: { title, body_md } });
        }}>Copy to editor</button>
        <button onClick={() => void changeLocal((state) => ({ ...state, drafts: state.drafts.filter((d) => d.operation.id !== draft.operation.id) }))}>Discard draft</button></article>}</For><button onClick={() => setDraftsOpen(false)}>Close drafts</button></section></Show>
    <footer><span>FRIDGIE / A SHARED HOUSEHOLD BOARD</span><span>Saved here. Shared when connected.</span></footer>
    </div>
    <Show when={editing()}>{(editor) => <Editor card={editor().card} seed={editor().seed} position={editor().position} recovery={editor().recovery} initialPreview={editor().preview ?? preview()} onPreviewChange={setPreview} onClose={() => setEditing(null)} onAction={(name, id) => void action(name, id).catch((error) => setError(String(error)))} />}</Show>
    <Show when={palette()}><Palette cards={cards()} onClose={() => showPalette(false)} onSelect={(card) => { showPalette(false); setFilter(card.status); setQuery(""); openEditor(card); }} /></Show>
    <Show when={share()}><Sharing onClose={() => setShare(false)} login={login} /></Show>
  </>;
}
render(() => <App />, document.getElementById("app")!);
