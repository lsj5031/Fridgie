import { createSignal, createMemo, createEffect, onSettled, For, Show } from "solid-js";
import { render } from "@solidjs/web";
import { titleSyntax, matchesCard, matchesPalette, type Card, type Operation } from "../shared/model.ts";
import { readLocal, visibleCards, enqueue, synchronize, connection, changeLocal, type LocalState, type EditorDraft } from "./sync.ts";
import { Editor, safeMarkdown } from "./editor.tsx";
import { CardDetail, cardAction } from "./detail.tsx";
import { Sharing } from "./sharing.tsx";
import { keyboardAction } from "./keyboard.ts";
import { readPreferences, writePreferences, sortedCards, sortOptions, type CardSort } from "./preferences.ts";
import { startReview, reviewStep, reconcileReview, gesturePhase, type Review } from "./review.ts";
import "./style.css";

// Never retain the sharing fragment in history, storage, API URLs or logs.
let incomingKey: string | null = new URLSearchParams(location.hash.slice(1)).get("key");
if (location.hash) history.replaceState(null, "", location.pathname + location.search);
type BridgeMessage = { type: string; id?: string; x?: number; y?: number; positions?: { id: string; x: number; y: number }[] };
type UndoAction = { review: Review; label: string; buttonLabel: string } & (
  { kind: "later" } | { kind: "card"; card: Card; expected: number; after: string; inverse: "restore" | "delete" | "status" }
);
const boardName = import.meta.env.VITE_BOARD_NAME || "Fridgie";
const plainPreview = (text: string) => text
  .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
  .replace(/(\*\*|__|\*|_|`|~~)/g, "").replace(/^\s{0,3}(#{1,6}|[-*+])\s+/, "").split("\n", 1)[0].trim();

function App() {
  const preferences = readPreferences();
  const [local, setLocal] = createSignal<LocalState>({ snapshot: { schema: 1, seq: 0, items: [] }, outbox: [], drafts: [] });
  const [network, setNetwork] = createSignal(connection);
  const [hydrated, setHydrated] = createSignal(false);
  const [loadedRemote, setLoadedRemote] = createSignal(false);
  const [query, setQuery] = createSignal("");
  const [searchAll, setSearchAll] = createSignal(false);
  const [stack, setStack] = createSignal(false);
  const [sort, setSort] = createSignal(preferences.sort);
  const [filter, setFilter] = createSignal(preferences.filter);
  const [mobile, setMobile] = createSignal(matchMedia("(max-width: 700px)").matches);
  const [review, setReview] = createSignal<Review>(startReview([]));
  const [editing, setEditing] = createSignal<{ card: Card | null; seed?: { title: string; body_md: string }; position?: { x: number; y: number }; recovery?: EditorDraft; preview?: boolean } | null>(null);
  const [selected, setSelected] = createSignal<string | null>(preferences.selected);
  const [revealNewCard, setRevealNewCard] = createSignal<string | null>(null);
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
  const [detailId, setDetailId] = createSignal<string | null>(null);
  const [detailFocusEdit, setDetailFocusEdit] = createSignal(false);
  const [statusBusy, setStatusBusy] = createSignal<string | null>(null);
  const [draftsOpen, setDraftsOpen] = createSignal(false);
  const cards = createMemo(() => visibleCards(local()));
  const cardsById = createMemo(() => new Map(cards().map((card) => [card.id, card])));
  const detailCard = createMemo(() => cardsById().get(detailId() || ""));
  createEffect(() => detailId() && !detailCard(), (missing) => {
    if (missing) setDetailId(null);
  });
  const globalSearch = createMemo(() => searchAll() && Boolean(query().trim()));
  createEffect(() => ({ state: local(), request: undoRequest(), action: undo() }), ({ state, request, action }) => {
    if (!request) {
      if (action?.kind === "card" && state.drafts.some((draft) => draft.operation.id === action.after)) {
        setFeedback(`${action.label} could not be shared because this card changed elsewhere. Nothing was overwritten. Your change is kept in saved conflict drafts.`);
        setUndo(null);
      }
      return;
    }
    if (state.drafts.some((draft) => draft.operation.id === request.id)) {
      setFeedback("Undo could not be shared because this card changed elsewhere. Nothing was overwritten. Your change is kept in saved conflict drafts.");
      setUndoRequest(null);
    } else if (!state.outbox.some((operation) => operation.id === request.id)) {
      setFeedback(`Undone: ${request.label}`);
      setUndoRequest(null);
    }
  });
  const counts = createMemo(() => {
    const live = cards().filter((card) => !card.deleted_at);
    return Object.fromEntries(["open", "done", "notes", "archived", "trash", "all"].map((scope) => [scope,
      scope === "trash" ? cards().length - live.length : scope === "all" ? live.length :
      live.filter((card) => scope === "notes" ? card.status === "open" && (card.kind === "note" || Boolean(card.body_md.trim())) : card.status === scope).length]));
  });
  createEffect(() => ({ sort: sort(), filter: filter(), selected: selected(), preview: preview(), indexOpen: indexOpen(), activityOpen: activityOpen() }), writePreferences);
  const filtered = createMemo(() => {
    const q = query().toLowerCase();
    const items = cards().filter((card) => {
      const scope = filter();
      const included = scope === "trash" ? Boolean(card.deleted_at) : !card.deleted_at && (
        scope === "all" || card.status === scope ||
        scope === "notes" && card.status === "open" && (card.kind === "note" || Boolean(card.body_md.trim())) ||
        scope.startsWith("project:") && card.status === "open" && card.projects.includes(scope.slice(8)) ||
        scope.startsWith("context:") && card.status === "open" && card.contexts.includes(scope.slice(8)));
      return globalSearch() ? !card.deleted_at && matchesPalette(card, q) : included && matchesCard(card, q);
    });
    return mobile() ? sortedCards(items, sort()) : items;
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
  const isReview = createMemo(() => mobile() && stack() && filter() === "open" && !globalSearch());
  const viewTitle = () => globalSearch() ? "Search results" : filter() === "open" ? "Pending" : filter() === "done" ? "Done" : filter() === "trash" ? "Trash" : filter() === "notes" ? "Notes" : filter() === "archived" ? "Archive" : filter().startsWith("project:") ? `+${filter().slice(8)}` : filter().startsWith("context:") ? `@${filter().slice(8)}` : "All cards";
  function showList(scope: string) {
    cancelGesture(); setStack(false); setSearchAll(false); setQuery(""); setSelected(null); setFilter(scope);
    document.querySelectorAll<HTMLDetailsElement>(".more-filters,.app-more").forEach(menu => menu.open = false);
    window.scrollTo(0, 0);
  }
  const isList = createMemo(() => !isReview() && (mobile() || ["done", "trash"].includes(filter()) || globalSearch()));
  const ready = createMemo(() => hydrated() && (loadedRemote() || cards().length > 0 || network() !== "connecting" && network() !== "online"));
  createEffect(() => filter(), (scope) => { if (mobile() && scope !== "open") setIndexOpen(true); });
  let frame: HTMLIFrameElement | undefined;
  let cardElement: HTMLDivElement | undefined;
  let changingUndo = false;
  let ignoreClickUntil = 0;
  let captureVersion = 0;
  let gesture: { id: number; x: number; y: number; started: number; reading: boolean; cardId: string; axis: "horizontal" | "vertical" | null } | null = null;
  let springFrame = 0;
  let detailOrigin: { node: HTMLElement | null; cardId: string } | null = null;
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
    } else if (!isList()) {
      const items = filtered(), id = revealNewCard();
      send({ type: "sync", items, filter_label: filter() === "open" && !query() ? "Open" : query() ? "Search" : filter(), selected_id: selected() });
      // Place the new card in a free slot on screen rather than panning the
      // camera to wherever its default position happened to be, which would
      // hide the rest of the board the user was looking at.
      if (id && cardsById().has(id)) {
        setRevealNewCard(null);
        if (items.some((card) => card.id === id)) {
          setSelected(id);
          send({ type: "reveal", id });
        }
      }
    }
  }
  async function captureCard() {
    if (!cardElement || !top() || !isReview() || tearing()) return;
    const id = top()!.id, version = ++captureVersion;
    try {
      const { toPng } = await import("html-to-image");
      if (!cardElement || version !== captureVersion || id !== top()?.id || !isReview()) return;
      const dataURL = await toPng(cardElement, {
        pixelRatio: 2, skipFonts: true,
        style: { opacity: "1", boxShadow: "none", transform: "none" },
      });
      if (version === captureVersion && id === top()?.id) send({ type: "review_texture", id, dataURL });
    } catch { /* The original Board texture remains available if rasterization fails. */ }
  }
  createEffect(() => ({ ids: pending().map(card => card.id), reviewing: isReview() }), ({ ids, reviewing }) => {
    setReview(current => reviewing ? reconcileReview(current, ids) : startReview(ids));
  });
  createEffect(() => ({ items: filtered(), mode: isReview(), top: top()?.id, reveal: revealNewCard() }), () => syncBoard());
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
    if (statusBusy()) return;
    setStatusBusy(card.id);
    try {
    const previous = review();
    const after = await mutate(value === "delete" || value === "restore" ? value : "status", card.id, value === "delete" || value === "restore" ? {} : { status: value }, card.rev);
    const label = value === "done" ? `Completed “${card.title}”` : value === "open" ? `Returned “${card.title}” to pending` : value === "delete" ? `Moved “${card.title}” to Trash` : value === "restore" ? `Restored “${card.title}”` : `Archived “${card.title}”`;
    const buttonLabel = value === "done" ? "Undo complete" : value === "open" ? "Undo return to pending" : value === "delete" ? "Undo move to Trash" : value === "restore" ? "Undo restore" : "Undo archive";
    const action: UndoAction = { kind: "card", label, buttonLabel, card, expected: card.rev + 1, review: previous, after, inverse: value === "delete" ? "restore" : value === "restore" ? "delete" : "status" };
    setUndo(action);
    setUndoRequest(null);
    setFeedback(`${label} · saved on this device`);
    } finally { setStatusBusy(null); }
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
      setFeedback(action.kind === "later" ? "Next card undone · back in this pass" : `Undo saved on this device · ${action.label} · waiting to sync`);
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
    if (!card || tearing() || editing() || detailId()) return;
    cancelGesture();
    try {
      if (action === "complete") {
        setTearing(true);
        send({ type: "review_peel", id: card.id, progress: reduced() ? 0 : 1 });
        await new Promise((resolve) => setTimeout(resolve, reduced() ? 0 : 260));
        await status(card, "done");
      } else {
        const next = reviewStep(review(), "later");
        setUndo({ kind: "later", review: review(), label: `Next card: “${card.title}”`, buttonLabel: "Undo next card" });
        setUndoRequest(null);
        setFeedback(next.remainder.includes(card.id) ? "Left for another pass · still Pending. Nothing moved on your calendar." : "Moved to the back of this pass · still Pending");
        setReview(next);
      }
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
  function openEditor(card: Card | null, position?: { x: number; y: number }, returnToDetail = false) {
    cancelGesture();
    if (!returnToDetail) setDetailId(null);
    setSelected(card?.id || null);
    if (card && !isReview()) send({ type: "select", id: card.id });
    setEditing({ card, position });
  }
  function openDetail(card: Card) {
    cancelGesture();
    detailOrigin = { node: document.activeElement instanceof HTMLElement ? document.activeElement : null, cardId: card.id };
    setSelected(card.id);
    setDetailFocusEdit(false);
    setDetailId(card.id);
  }
  function returnDetailFocus() {
    if (detailOrigin?.node?.isConnected && detailOrigin.node.getClientRects().length) return detailOrigin.node;
    return detailOrigin ? document.querySelector<HTMLElement>(`.saved-card[data-id="${CSS.escape(detailOrigin.cardId)}"] .card-open`) : null;
  }
  function focusSearch() {
    setSearchAll(true);
    document.querySelector<HTMLInputElement>("input[name=search]")?.focus();
  }
  function moreAction(action: () => void) {
    const menu = document.querySelector<HTMLDetailsElement>(".app-more");
    if (menu) { menu.open = false; menu.querySelector<HTMLElement>("summary")?.focus(); }
    action();
  }
  async function action(name: string, owner?: string) {
    if (name === "palette") { focusSearch(); return; }
    const current = visibleCards(await readLocal());
    const card = current.find((card) => card.id === (owner || selected() || top()?.id));
    if (name === "new") openEditor(null);
    if (name === "complete" && card && !card.deleted_at) await status(card, card.status === "open" ? "done" : "open");
    if (name === "delete" && card && !card.deleted_at) await status(card, "delete");
    if ((name === "editor" || name === "preview") && card && !card.deleted_at) {
      openEditor(card);
      if (name === "preview") { setPreview(true); setEditing({ card, preview: true }); }
    }
    if (name === "board") {
      setEditing(null);
      setDetailId(null);
      if (searchAll()) { setSearchAll(false); setQuery(""); }
      if (["done", "archived", "trash", "all"].includes(filter())) setFilter("open");
      frame?.focus();
    }
    if (name === "filters") document.querySelector<HTMLButtonElement>(".destinations button")?.focus();
    if (name.startsWith("filter-")) {
      setStack(false);
      setSearchAll(false);
      const scopes = ["open", "done", "notes", ...tagFilters().map(([key]) => key)];
      const index = Math.max(0, scopes.indexOf(filter()));
      setFilter(scopes[(index + (name === "filter-next" ? 1 : -1) + scopes.length) % scopes.length]);
    }
    if (name.startsWith("pan-")) {
      const [dx, dy] = ({ "pan-left": [-96, 0], "pan-right": [96, 0], "pan-up": [0, -96], "pan-down": [0, 96] } as Record<string, number[]>)[name];
      send({ type: "camera", action: "pan", dx, dy });
    }
    if (name === "zoom-in" || name === "zoom-out") send({ type: "camera", action: name });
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
      if (data.type === "select_note" && card) openDetail(card);
      if (data.type === "create_note_at") openEditor(null, { x: Math.max(8, Math.min(6000, data.x || 96)), y: Math.max(8, Math.min(6000, data.y || 96)) });
      if (data.type === "move_note" && card) void mutate("move", card.id, { pos_x: data.x, pos_y: data.y }, card.rev).catch((error) => setError(String(error)));
      if (data.type === "peel_complete" && card) void status(card, "done").catch((error) => { setError(String(error)); syncBoard(); });
      if (data.type === "layout_notes") for (const position of data.positions || []) void mutate("move", position.id, { pos_x: position.x, pos_y: position.y }).catch((error) => setError(String(error)));
      if (data.type === "clear_filter") { setQuery(""); setFilter("open"); }
      if (data.type === "new_note") openEditor(null);
    };
    const keyboard = (event: KeyboardEvent) => {
      if (event.isComposing || editing() || detailId() || share()) return;
      const textFocus = event.target instanceof HTMLElement && event.target.closest("input,textarea,select,[contenteditable]:not([contenteditable=false])");
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "z") {
        if (!textFocus && undo()) { event.preventDefault(); void undoLast().catch((error) => setError(String(error))); }
        return;
      }
      const intent = keyboardAction(event);
      if (intent) { event.preventDefault(); void action(intent).catch((error) => setError(String(error))); return; }
      if (event.target instanceof HTMLInputElement && event.target.name === "search") {
        if (event.key === "Escape") { event.preventDefault(); if (searchAll()) setSearchAll(false); else setQuery(""); }
        if (globalSearch() && ["ArrowDown", "ArrowUp", "Enter"].includes(event.key)) {
          event.preventDefault();
          if (event.key === "Enter") { const card = filtered().find((card) => card.id === selected()) || filtered()[0]; if (card) openDetail(card); }
          else if (filtered().length) {
            const index = filtered().findIndex((card) => card.id === selected()), count = filtered().length;
            const next = index < 0 ? event.key === "ArrowDown" ? 0 : count - 1 : (index + (event.key === "ArrowDown" ? 1 : -1) + count) % count;
            setSelected(filtered()[next].id);
          }
        }
      }
      if (textFocus) return;
      if (isReview() && (event.key === "ArrowRight" || event.key === "ArrowLeft") && event.target instanceof Element && event.target.closest(".modes,.review-actions")) {
        event.preventDefault(); void decide(event.key === "ArrowRight" ? "complete" : "later"); return;
      }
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
        if (card) openDetail(card);
      }
      if (isReview() && event.key === "ArrowRight") { event.preventDefault(); void decide("complete"); }
      if (isReview() && event.key === "ArrowLeft") { event.preventDefault(); void decide("later"); }
      if (isReview() && event.key === "Enter" && top()) openDetail(top()!);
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
  function cardRow(id: string) {
    const initial = cardsById().get(id)!;
    // Keep the row, focus and open menu across optimistic writes and sync acks.
    const card = () => cardsById().get(id) || initial;
    const compact = () => mobile() && ["open", "done"].includes(filter()) && !globalSearch();
    return <article class="index-row saved-card paper" data-color={card().color} data-compact={compact() ? "true" : undefined} data-status={card().status} data-id={id} onClick={(event) => {
      if (!interactiveTarget(event.target) && !(event.target as Element).closest("details") && window.getSelection()?.isCollapsed) openDetail(card());
    }}>
      <Show when={mobile()}><div class="row-meta"><span>{card().priority ? `(${card().priority}) ` : ""}{card().kind === "note" ? "Note" : "Task"} {card().projects.map(p => `+${p}`).join(" ")}</span><span>{card().contexts.map(c => `@${c}`).join(" ") || `#${card().short_id}`}</span></div></Show>
      <button class="card-open" aria-current={selected() === id ? "true" : undefined} onClick={() => openDetail(card())}>{card().title}</button>
      <Show when={compact()} fallback={<div class="markdown card-excerpt" innerHTML={safeMarkdown(card().body_md)} />}>
        <Show when={card().body_md}><div class="row-preview">{plainPreview(card().body_md)}</div></Show>
      </Show>
      <div class="saved-card-actions">
        <button class="primary" aria-label={compact() ? cardAction(card()) : undefined} disabled={statusBusy() === id} onClick={() => void status(card(), card().deleted_at ? "restore" : card().status === "open" ? "done" : "open").catch((error) => setError(String(error)))}>{cardAction(card())}</button>
        <details class="card-more"><summary>More actions</summary><div>
          <Show when={!card().deleted_at} fallback={<>
            <button onClick={() => void purge(card()).catch((error) => setError(String(error)))}>{purgeConfirm() === id ? "Confirm delete forever" : "Delete forever"}</button>
            <Show when={purgeConfirm() === id}><button onClick={() => setPurgeConfirm(null)}>Keep in Trash</button></Show>
          </>}>
            <Show when={card().status !== "archived"}><button disabled={statusBusy() === id} onClick={() => void status(card(), "archived").catch((error) => setError(String(error)))}>Archive</button></Show>
            <button disabled={statusBusy() === id} onClick={() => void status(card(), "delete").catch((error) => setError(String(error)))}>Move to Trash</button>
          </Show>
        </div></details>
      </div>
    </article>;
  }
  function pickFilter(value: string) {
    setSearchAll(false); setFilter(value); setStack(false);
  }
  function moreFilterLabel() {
    if (mobile()) return "Filters";
    return ["notes", "archived", "all"].includes(filter()) || filter().includes(":") ? viewTitle() : "More views";
  }
  function viewMenu() {
    return <details class="more-filters"><summary aria-label={moreFilterLabel()}><Show when={mobile()} fallback={moreFilterLabel()}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7h4m4 0h10M3 17h10m4 0h4M7 4v6m10 4v6" /></svg></Show></summary><div class="filters"><For each={["notes", "archived", "all"]}>{(value) =>
      <button aria-pressed={!globalSearch() && filter() === value ? "true" : "false"} onClick={() => pickFilter(value)}>{value === "archived" ? "Archive" : value[0].toUpperCase() + value.slice(1)}<span class="filter-count" aria-hidden="true" data-count={counts()[value]} /></button>}</For></div>
      <select aria-label="Project or context filter" value={filter().startsWith("project:") || filter().startsWith("context:") ? filter() : ""} onChange={(event) => pickFilter(event.currentTarget.value || "open")}>
        <option value="" selected={!filter().startsWith("project:") && !filter().startsWith("context:")}>Projects / contexts</option><For each={tagFilters()}>{([tag, count]) => <option value={tag} selected={filter() === tag}>{tag.startsWith("project:") ? "+" + tag.slice(8) : "@" + tag.slice(8)} ({count})</option>}</For>
      </select>
    </details>;
  }
  function statusLine() {
    return <div class="status-slot"><Show when={feedback()}><div class="undo" role="status"><span>{feedback()}</span>
      <Show when={undo()} fallback={<Show when={mobile()}><button onClick={() => setFeedback("")}>Dismiss</button></Show>}><button aria-label={undo()?.buttonLabel} disabled={undoing()} onClick={() => void undoLast().catch((error) => setError(String(error)))}>{mobile() ? "Undo" : undo()?.buttonLabel}</button></Show>
    </div></Show></div>;
  }
  function destinations() {
    return <div class="filters destinations"><For each={["open", "done"]}>{(value) =>
      <button aria-pressed={!globalSearch() && filter() === value ? "true" : "false"} onClick={() => mobile() ? showList(value) : pickFilter(value)}>
        <Show when={mobile()}><svg aria-hidden="true" viewBox="0 0 24 24"><path d={value === "open" ? "M4 6h1M4 12h1M4 18h1M9 6h11M9 12h11M9 18h11" : "M4 12l5 5L20 6"} /></svg></Show>
        <span>{value === "open" ? "Pending" : "Done"}<span class="filter-count" aria-hidden="true" data-count={counts()[value]} /></span>
      </button>}</For></div>;
  }
  return <><div class="board-content">
    <header><a class="brand" href="/">{boardName}<span class="brand-dot">•</span></a><span class="tagline">A little room for what matters.</span>
      <button class="connection" data-state={network()} onClick={() => void synchronize(true)} title="Retry sync">{network()}<Show when={local().outbox.length}> · {local().outbox.length} saved locally</Show></button>
      <details class="app-more"><summary>More</summary><div class="app-more-content">
        <button aria-label="Share board" onClick={() => moreAction(() => setShare(true))}>Share board</button>
        <button aria-pressed={filter() === "trash" ? "true" : "false"} onClick={() => moreAction(() => pickFilter("trash"))}>Trash<span class="filter-count" aria-hidden="true" data-count={counts().trash} /></button>
        <details class="shortcuts"><summary>Keyboard help</summary>
          <p>Cmd/Ctrl-K searches all cards. Choose This view to filter the current view. Escape returns to this view.</p>
          <p>Cmd/Ctrl-N new · Enter complete/return · Backspace trash · Shift-P edit preview · 1 board · 2 editor · R sync · Z undo. Native text Undo stays native.</p>
          <p>Cmd/Ctrl + Alt: arrows/HJKL pan or change views · +/- board zoom · 0 reset view · Shift-0 center. Browser zoom keeps its usual shortcuts.</p>
          <p>Drag desktop paper to place it. Only Tidy board rearranges saved positions. On the phone, choose Stack, then swipe right to complete or left for later.</p>
        </details>
      </div></details>
      <Show when={!mobile()}><button class="primary" onClick={() => openEditor(null)}>+ New card</button></Show></header>
    <Show when={mobile()}><div class="mobile-heading">
        <div class="mobile-heading-title"><Show when={!isReview()} fallback={<strong>Daily stack</strong>}><h1>{viewTitle()}</h1></Show>
        <Show when={ready()}><span class="view-count">{isReview() ? `${review().queue.length} to review` : `${filtered().length} ${filtered().length === 1 ? "card" : "cards"}`}</span></Show>
      </div>
      <Show when={filter() === "open" && !globalSearch()}>
        <div class="modes" role="group" aria-label="Pending layout">
          <button aria-pressed={isReview() ? "false" : "true"} onClick={() => { cancelGesture(); setStack(false); }}><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M4 6h1M4 12h1M4 18h1M9 6h11M9 12h11M9 18h11" /></svg>List</button>
          <button aria-pressed={isReview() ? "true" : "false"} onClick={() => { setSearchAll(false); setStack(true); }}><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M4 8h12v12H4zM8 4h12v12" /></svg>Stack</button>
        </div>
      </Show>
    </div></Show>
    <nav aria-label="Board filters" class="board-filters">
      <Show when={!mobile()}>{destinations()}</Show>
      {viewMenu()}
      <input type="search" enterkeyhint="search" name="search" aria-label="Search cards" placeholder={searchAll() ? "Search all cards" : mobile() ? "Search cards…" : "Filter this view"} value={query()} onInput={(event) => { setSelected(null); setQuery(event.currentTarget.value); }} />
      <Show when={mobile() && !isReview()}><select class="sort-cards" aria-label="Sort cards" value={sort()} onChange={event => setSort(event.currentTarget.value as CardSort)}>
        <For each={Object.entries(sortOptions)}>{([value, label]) => <option value={value} selected={value === sort()}>{label}</option>}</For>
      </select></Show>
      <Show when={!mobile() || query() || searchAll()}><select class="search-scope" aria-label="Search scope" value={searchAll() ? "all" : "view"} onChange={(event) => setSearchAll(event.currentTarget.value === "all")}>
        <option value="view">This view</option><option value="all">All cards</option>
      </select></Show>
    </nav>
    <Show when={!mobile()}>{statusLine()}</Show>
    <Show when={error()}><div role="alert" class="banner">{error()} <button onClick={() => setError("")}>Dismiss</button></div></Show>
    <Show when={network() === "locked"}><section class="unlock paper">
      <form onSubmit={(event) => { event.preventDefault(); void login(key()).catch((error) => setError(String(error))); }}>
        <label>Board key<input name="board-key" aria-label="Board key" type="password" autocomplete="current-password" value={key()} onInput={(event) => setKey(event.currentTarget.value)} autocapitalize="none" autocorrect="off" enterkeyhint="done" required /></label>
        <button class="primary">Unlock board</button>
      </form><p class="hint">Saved local cards and unsent changes stay on this device.</p>
    </section></Show>
    <Show when={isReview()} fallback={<Show when={isList()} fallback={<main class="desktop" aria-busy={ready() ? "false" : "true"}>
      <iframe title="Free paper board" src="/board.html" ref={(el) => { frame = el; }} onLoad={syncBoard} />
      <h1 class="sr-only">{viewTitle()}</h1>
      <Show when={!ready()}><div class="board-state paper" role="status">Loading saved cards…</div></Show>
    </main>}>
      <main class="card-list" aria-label={globalSearch() ? "Search results" : `${filter() === "done" ? "Done" : filter() === "trash" ? "Trash" : "Saved"} cards`} aria-busy={ready() ? "false" : "true"}>
        <Show when={!mobile()}><h1>{viewTitle()}</h1></Show>
        <Show when={ready()} fallback={<p role="status">Loading saved cards…</p>}>
          <For each={filtered().map((card) => card.id)} fallback={<Show when={mobile() && filter() === "open" && !query()} fallback={<p>{query() ? "No cards match this search." : filter() === "done" ? "No completed cards. Completed cards will appear here." : filter() === "trash" ? "Trash is empty." : "No cards in this view."}</p>}>
            <section class="paper empty-list"><h2>{loadedRemote() ? "No pending cards." : "No pending cards saved here."}</h2><p>{loadedRemote() ? "Add a card below or reopen one from Done." : "Reconnect or unlock the board to check for shared cards."}</p></section>
          </Show>}>{cardRow}</For>
        </Show>
      </main>
    </Show>}>
      <main class="review" aria-label="Review pending cards" aria-busy={ready() ? "false" : "true"}>
        <Show when={ready()} fallback={<section class="pass-end paper" role="status"><p>Loading saved cards…</p></section>}>
        <Show when={top()} fallback={<section class="pass-end paper"><h1>{query() ? "No matching cards." : pending().length ? "Pass complete." : loadedRemote() ? "No pending cards." : "No pending cards saved here."}</h1>
          <p>{query() ? "Try another search or clear this view’s filter." : pending().length ? `${pending().length} pending ${pending().length === 1 ? "card remains" : "cards remain"} for another pass. Nothing moved on your calendar.` : loadedRemote() ? "Add a card, or reopen one from Done." : "Reconnect or unlock the board to check for shared cards."}</p>
          <Show when={query()}><button onClick={() => setQuery("")}>Clear search</button></Show>
          <Show when={pending().length}><button onClick={() => setReview(startReview(pending().map((card) => card.id)))}>{query() ? "Review remainder" : "Start another pass"}</button></Show>
        </section>}>
          {(card) => <div class="stack-wrap">
            <Show when={pending().length > 3}><div class="stack-edge edge-three" /></Show>
            <Show when={pending().length > 2}><div class="stack-edge edge-two" /></Show>
            <Show when={pending().length > 1}><div class="stack-edge edge-one" /></Show>
            <div class="review-surface" data-phase={tearing() ? "complete" : dragX() > 0 ? "tear" : dragX() < 0 ? "later" : "rest"}
              style={{ transform: dragX() < 0 && !reduced() ? `translateX(${dragX()}px) rotate(${dragX() / 40}deg)` : "none" }}>
              <iframe class="tear-renderer" title="Paper tear animation" tabindex="-1" aria-hidden="true" src="/board.html?review" ref={(el) => { frame = el; }} onLoad={syncBoard} />
              <div class="review-card paper" data-color={card().color}
                ref={(el) => { cardElement = el; }}
                style={{ opacity: !reduced() && (dragX() > 0 || tearing()) ? "0" : "1" }}
                onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerCancel={cancelGesture}
                onLostPointerCapture={(event) => { if (gesture?.id === event.pointerId && event.target === cardElement) cancelGesture(); }}
                onClick={(event) => { if (!interactiveTarget(event.target) && (event.target as HTMLElement).closest(".card-head,.card-foot") && window.getSelection()?.isCollapsed && performance.now() > ignoreClickUntil && !tearing()) openDetail(card()); }}>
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
        <Show when={top()}><div class="review-actions"><button onClick={() => void decide("later")}>Later</button>
          <button onClick={() => top() && openDetail(top()!)}>Details</button><button class="primary" onClick={() => void decide("complete")}>Done →</button></div>
          <p class="gesture-hint">Swipe right to finish, left for later.</p></Show>
      </main>
    </Show>
    <div class="utility-dock">
      <Show when={!isReview() && !isList()}><div class="board-controls" role="toolbar" aria-label="Board view"><button onClick={() => send({ type: "reflow" })}>Tidy board</button><button onClick={() => send({ type: "camera", action: "reset" })}>Reset view</button><button onClick={() => send({ type: "camera", action: "centre" })}>Center</button><button aria-label="Zoom out" onClick={() => send({ type: "camera", action: "zoom-out" })}>−</button><button aria-label="Zoom in" onClick={() => send({ type: "camera", action: "zoom-in" })}>+</button></div></Show>
      <Show when={!isReview() && !isList()}><details class="card-index" open={indexOpen()} onToggle={(event) => setIndexOpen(event.currentTarget.open)}><summary>Cards ({filtered().length})</summary>
        <For each={filtered().map((card) => card.id)}>{cardRow}</For>
      </details></Show>
    <details class="activity-feed" open={activityOpen()} onToggle={(event) => setActivityOpen(event.currentTarget.open)}>
      <summary>Activity ({local().snapshot.activity?.length || 0})</summary>
      <Show when={local().snapshot.activity?.length} fallback={<p>No recorded activity yet.</p>}>
        <ol><For each={local().snapshot.activity || []}>{(event) => {
          const current = () => cards().find((card) => card.id === event.item_id);
          return <li data-actor={event.actor} data-action={event.action} data-seq={event.seq}>
            <span class="activity-actor">{event.actor}</span> {event.action} <span class="activity-id">#{event.short_id}</span>
            <Show when={current()} fallback={<span class="activity-title">Removed card</span>}>
              {(card) => <button onClick={() => openDetail(card())}>{card().title}</button>}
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
    <Show when={mobile()}><div class="mobile-dock">{statusLine()}<nav class="mobile-tabs" aria-label="Card destinations">
      {destinations()}
      <button class="primary" aria-label="+ New card" onClick={() => openEditor(null)}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M12 5v14" /></svg>New card</button>
    </nav></div></Show>
    <footer><span>FRIDGIE / A SHARED HOUSEHOLD BOARD</span><span>Saved here. Shared when connected.</span></footer>
    </div>
    <Show when={!editing() && detailCard()}>{(card) => <CardDetail card={card()} busy={statusBusy() === card().id} focusEdit={detailFocusEdit()}
      returnFocus={returnDetailFocus} feedback={feedback()}
      onClose={() => setDetailId(null)} onEdit={() => { setDetailFocusEdit(true); openEditor(card(), undefined, true); }}
      onStatus={(value) => status(card(), value)} />}</Show>
    <Show when={editing()}>{(editor) => <Editor card={editor().card} seed={editor().seed} position={editor().position} recovery={editor().recovery} initialPreview={editor().preview ?? preview()} onPreviewChange={setPreview} onClose={(createdId) => {
      setEditing(null);
      if (createdId && mobile()) {
        showList("open");
        setSelected(createdId);
        requestAnimationFrame(() => document.querySelector('.saved-card .card-open[aria-current=true]')?.scrollIntoView({ block: "nearest" }));
      } else if (createdId && !isList()) setRevealNewCard(createdId);
    }} onAction={(name, id) => void action(name, id).catch((error) => setError(String(error)))} />}</Show>
    <Show when={share()}><Sharing onClose={() => setShare(false)} login={login} /></Show>
  </>;
}
render(() => <App />, document.getElementById("app")!);
