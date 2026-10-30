import { createSignal, createMemo, createEffect, onSettled, untrack, For, Show } from "solid-js";
import { render } from "@solidjs/web";
import { marked } from "marked";
import DOMPurify from "dompurify";
import QRCode from "qrcode";
import { toPng } from "html-to-image";
import { titleSyntax, colors, parseTitle, matchesCard, type Card, type Operation } from "../shared/model.ts";
import { readLocal, visibleCards, enqueue, synchronize, connection, changeLocal, type LocalState } from "./sync.ts";
import { startReview, reviewStep, reconcileReview, gesturePhase, type Review } from "./review.ts";
import "./style.css";

// Never retain the sharing fragment in history, storage, API URLs or logs.
let incomingKey: string | null = new URLSearchParams(location.hash.slice(1)).get("key");
if (location.hash) history.replaceState(null, "", location.pathname + location.search);
type BridgeMessage = { type: string; id?: string; x?: number; y?: number; positions?: { id: string; x: number; y: number }[] };
const safeMarkdown = (text: string) => DOMPurify.sanitize(marked.parse(text, { async: false }), { FORBID_TAGS: ["img", "iframe"], FORBID_ATTR: ["style"] });
const boardName = import.meta.env.VITE_BOARD_NAME || "Fridgie";

function Editor(props: { card: Card | null; seed?: { title: string; body_md: string }; position?: { x: number; y: number }; onClose: () => void; onSave: (type: Operation["type"], id: string, value: Operation["value"], base: number) => Promise<void> }) {
  const initial = untrack(() => props.card);
  const [title, setTitle] = createSignal(initial ? titleSyntax(initial) : untrack(() => props.seed?.title) || "");
  const [body, setBody] = createSignal(initial?.body_md || untrack(() => props.seed?.body_md) || "");
  const [color, setColor] = createSignal(initial?.color || "cream");
  const [kind, setKind] = createSignal(initial?.kind || "todo");
  const [preview, setPreview] = createSignal(false);
  const [saving, setSaving] = createSignal(false);
  const [error, setError] = createSignal("");
  let titleField!: HTMLTextAreaElement;
  onSettled(() => { titleField.focus(); });
  async function save(event: Event) {
    event.preventDefault();
    if (saving()) return;
    setSaving(true);
    try {
      await props.onSave(initial ? "edit" : "create", initial?.id || crypto.randomUUID(), {
        title: title(), body_md: body(), color: color(), kind: kind(),
        ...(!initial && props.position ? { pos_x: props.position.x, pos_y: props.position.y } : {}),
      }, initial?.rev || 0);
      props.onClose();
    } catch (error) { setError(String(error)); }
    finally { setSaving(false); }
  }
  return <div class="scrim" onClick={(event) => { if (event.target === event.currentTarget) props.onClose(); }}>
    <section class="editor paper" role="dialog" aria-modal="true" aria-label={initial ? "Edit card" : "New card"} onKeyDown={(event) => {
      if (event.key === "Escape") props.onClose();
      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") void save(event);
      if (event.key === "Tab") {
        const focusable = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("input,textarea,button,select")).filter((el) => !el.hasAttribute("disabled"));
        if (event.shiftKey && document.activeElement === focusable[0]) { event.preventDefault(); focusable.at(-1)?.focus(); }
        if (!event.shiftKey && document.activeElement === focusable.at(-1)) { event.preventDefault(); focusable[0]?.focus(); }
      }
    }}>
      <form onSubmit={save}>
        <div class="card-head"><span>{initial ? `CARD / ${initial.short_id}` : "NEW CARD"}</span><button type="button" onClick={props.onClose} aria-label="Close editor">×</button></div>
        <label>Title<textarea ref={(el) => { titleField = el; }} name="title" rows="2" value={title()} onInput={(event) => setTitle(event.currentTarget.value)} required maxlength="2000" placeholder="(A) Get milk +home @shops" /></label>
        <div class="editor-options"><label>Paper<select value={color()} onChange={(event) => setColor(event.currentTarget.value as Card["color"])}><For each={colors}>{(stock) => <option value={stock}>{stock}</option>}</For></select></label>
          <label>Kind<select value={kind()} onChange={(event) => setKind(event.currentTarget.value as Card["kind"])}><option value="todo">Task</option><option value="note">Note</option></select></label>
          <button type="button" aria-pressed={preview() ? "true" : "false"} onClick={() => setPreview(!preview())}>Preview</button></div>
        <Show when={!preview()} fallback={<div class="markdown preview" innerHTML={safeMarkdown(body())} />}>
          <label>Notes<textarea name="body" value={body()} onInput={(event) => setBody(event.currentTarget.value)} placeholder="Markdown is welcome." /></label>
        </Show>
        <p class="hint">(A) priority · +project · @context · key:value</p>
        <Show when={error()}><p role="alert">{error()}</p></Show>
        <div class="editor-actions"><button type="button" onClick={props.onClose}>Cancel</button><button class="primary" disabled={saving()} type="submit">{saving() ? "Saving…" : "Save card"}</button></div>
      </form>
    </section>
  </div>;
}

function App() {
  const [local, setLocal] = createSignal<LocalState>({ snapshot: { schema: 1, seq: 0, items: [] }, outbox: [], drafts: [] });
  const [network, setNetwork] = createSignal(connection);
  const [query, setQuery] = createSignal("");
  const [filter, setFilter] = createSignal("open");
  const [mobile, setMobile] = createSignal(matchMedia("(max-width: 700px)").matches);
  const [review, setReview] = createSignal<Review>(startReview([]));
  const [editing, setEditing] = createSignal<{ card: Card | null; seed?: { title: string; body_md: string }; position?: { x: number; y: number } } | null>(null);
  const [selected, setSelected] = createSignal<string | null>(null);
  const [error, setError] = createSignal("");
  const [key, setKey] = createSignal("");
  const [share, setShare] = createSignal(false);
  const [shareKey, setShareKey] = createSignal("");
  const [qr, setQr] = createSignal("");
  const [dragX, setDragX] = createSignal(0);
  const [tearing, setTearing] = createSignal(false);
  const [undo, setUndo] = createSignal<{ card: Card; expected: number; review: Review } | null>(null);
  const [draftsOpen, setDraftsOpen] = createSignal(false);
  const cards = createMemo(() => visibleCards(local()));
  const filtered = createMemo(() => {
    const q = query().toLowerCase();
    return cards().filter((card) => (filter() === "trash" ? Boolean(card.deleted_at) : !card.deleted_at && (filter() === "all" || card.status === filter())) &&
      matchesCard(card, q));
  });
  const pending = createMemo(() => filtered().filter((card) => card.status === "open" && !card.deleted_at));
  const top = createMemo(() => cards().find((card) => card.id === review().queue[0]));
  const isReview = createMemo(() => mobile() && filter() === "open");
  let frame: HTMLIFrameElement | undefined;
  let cardElement: HTMLDivElement | undefined;
  let undoTimer: ReturnType<typeof setTimeout>;
  let lastFocus: HTMLElement | null = null;
  let ignoreClickUntil = 0;
  let captureVersion = 0;
  let gesture: { id: number; x: number; y: number; cardId: string; axis: "horizontal" | "vertical" | null } | null = null;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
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
    } else send({ type: "sync", items: filtered(), filter_label: filter(), selected_id: selected() });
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
  createEffect(() => shareKey(), (value) => {
    if (!value) { setQr(""); return; }
    void QRCode.toDataURL(`${location.origin}/#key=${encodeURIComponent(value)}`, { margin: 1, width: 240 }).then(setQr);
  });
  createEffect(() => editing(), (value) => {
    if (value) lastFocus = document.activeElement as HTMLElement;
    else lastFocus?.focus();
  });
  async function login(value: string) {
    const response = await fetch("/api/session", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: value }) });
    if (!response.ok) throw new Error(response.status === 429 ? "Too many attempts. Try in a minute." : "Could not unlock this board.");
    setKey("");
    await synchronize(true);
  }
  async function mutate(type: Operation["type"], id: string, value: Operation["value"], base?: number) {
    await enqueue(type, id, value, base);
    setLocal(await readLocal());
  }
  async function status(card: Card, value: Card["status"] | "delete" | "restore") {
    const previous = review();
    await mutate(value === "delete" || value === "restore" ? value : "status", card.id, value === "delete" || value === "restore" ? {} : { status: value }, card.rev);
    setUndo({ card, expected: card.rev + 1, review: previous });
    clearTimeout(undoTimer);
    undoTimer = setTimeout(() => setUndo(null), 8000);
  }
  async function undoLast() {
    const action = undo();
    if (!action) return;
    const current = cards().find((card) => card.id === action.card.id);
    await mutate(current?.deleted_at ? "restore" : "status", action.card.id, current?.deleted_at ? {} : { status: action.card.status }, action.expected);
    setReview(action.review);
    setUndo(null);
  }
  async function decide(action: "complete" | "later") {
    const card = top();
    if (!card || tearing() || editing()) return;
    const next = reviewStep(review(), action);
    try {
      if (action === "complete") {
        setTearing(true);
        send({ type: "review_peel", id: card.id, progress: 1 });
        await new Promise((resolve) => setTimeout(resolve, reduced ? 0 : 260));
        await status(card, "done");
      }
      setReview(next);
    } catch (error) { setError(String(error)); }
    finally { setDragX(0); setTearing(false); send({ type: "review_peel", id: card.id, progress: 0 }); }
  }
  function pointerDown(event: PointerEvent) {
    if (editing() || tearing() || gesture || event.button !== 0 || event.isPrimary === false || !top()) return;
    gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, cardId: top()!.id, axis: null };
    void captureCard();
  }
  function pointerMove(event: PointerEvent) {
    if (!gesture || event.pointerId !== gesture.id) return;
    if (gesture.cardId !== top()?.id) { cancelGesture(); return; }
    const dx = event.clientX - gesture.x, dy = event.clientY - gesture.y;
    gesture.axis = gesturePhase(dx, dy, gesture.axis);
    if (gesture.axis !== "horizontal") return;
    cardElement?.setPointerCapture(event.pointerId);
    event.preventDefault();
    setDragX(dx);
    send({ type: "review_peel", id: gesture.cardId, progress: reduced ? 0 : Math.min(1, Math.max(0, dx) / 160) });
  }
  function cancelGesture() {
    const id = gesture?.cardId;
    if (gesture?.axis) ignoreClickUntil = performance.now() + 400;
    gesture = null;
    setDragX(0);
    if (id) send({ type: "review_peel", id, progress: 0 });
  }
  function pointerUp(event: PointerEvent) {
    if (!gesture || gesture.id !== event.pointerId) return;
    const dx = event.clientX - gesture.x;
    const horizontal = gesture.axis === "horizontal";
    const sameCard = gesture.cardId === top()?.id;
    cancelGesture();
    if (horizontal && sameCard && Math.abs(dx) >= 96) {
      ignoreClickUntil = performance.now() + 400;
      void decide(dx > 0 ? "complete" : "later");
    }
  }
  function openEditor(card: Card | null, position?: { x: number; y: number }) {
    cancelGesture();
    setSelected(card?.id || null);
    if (card && !isReview()) send({ type: "select", id: card.id });
    setEditing({ card, position });
  }
  onSettled(() => {
    const media = matchMedia("(max-width: 700px)");
    const resize = () => { setMobile(media.matches); setTimeout(syncBoard, 0); };
    const localChange = () => { void readLocal().then(setLocal).catch((error) => setError(String(error))); };
    const connectionChange = () => setNetwork(connection);
    const message = (event: MessageEvent) => {
      if (event.origin !== location.origin || event.source !== frame?.contentWindow || event.data?.source !== "fridgie-board") return;
      const data = event.data.message as BridgeMessage;
      const card = cards().find((card) => card.id === data.id);
      if (data.type === "ready") syncBoard();
      if (data.type === "review_texture_ready" && cardElement) cardElement.dataset.textureReady = data.id;
      if (isReview()) return;
      if (data.type === "host_key") {
        const key = event.data.message;
        window.dispatchEvent(new KeyboardEvent("keydown", { key: key.key, ctrlKey: key.ctrlKey, metaKey: key.metaKey, shiftKey: key.shiftKey, altKey: key.altKey }));
      }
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
      if (event.target instanceof HTMLElement && event.target.closest("input,textarea,select,[role=dialog]")) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") { event.preventDefault(); document.querySelector<HTMLInputElement>("[name=search]")?.focus(); }
      if (event.key.toLowerCase() === "n") { event.preventDefault(); openEditor(null); }
      const active = cards().find((card) => card.id === selected());
      if ((event.ctrlKey || event.metaKey) && event.key === "2" && active) { event.preventDefault(); openEditor(active); }
      if ((event.ctrlKey || event.metaKey) && event.key === "Enter" && active) { event.preventDefault(); void status(active, active.status === "done" ? "open" : "done"); }
      if ((event.ctrlKey || event.metaKey) && event.key === "Backspace" && active) { event.preventDefault(); void status(active, "delete"); }
      if (isReview() && event.key === "ArrowRight") { event.preventDefault(); void decide("complete"); }
      if (isReview() && event.key === "ArrowLeft") { event.preventDefault(); void decide("later"); }
      if (isReview() && event.key === "Enter" && top()) openEditor(top()!);
      if ((event.ctrlKey || event.metaKey) && event.key === "z" && undo()) { event.preventDefault(); void undoLast().catch((error) => setError(String(error))); }
    };
    media.addEventListener("change", resize);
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
      clearTimeout(undoTimer);
      media.removeEventListener("change", resize);
      window.removeEventListener("resize", resize);
      window.removeEventListener("message", message);
      window.removeEventListener("keydown", keyboard);
      window.removeEventListener("fridgie-local", localChange);
      window.removeEventListener("fridgie-connection", connectionChange);
    };
  });
  return <>
    <header><a class="brand" href="/">{boardName}<span class="brand-dot">•</span></a><span class="tagline">A little room for what matters.</span>
      <button class="connection" onClick={() => void synchronize(true)} title="Retry sync">{network()}<Show when={local().outbox.length}> · {local().outbox.length} saved locally</Show></button>
      <button aria-label="Share board" onClick={() => setShare(true)}>Share</button>
      <button class="primary" onClick={() => openEditor(null)}>+ New card</button></header>
    <nav aria-label="Board filters"><div class="filters"><For each={["open", "done", "archived", "trash", "all"]}>{(value) =>
      <button aria-pressed={filter() === value ? "true" : "false"} onClick={() => setFilter(value)}>{value === "open" ? "Pending" : value === "archived" ? "Archive" : value[0].toUpperCase() + value.slice(1)}</button>}</For></div>
      <input name="search" aria-label="Search cards" placeholder="Search cards   ⌘K" value={query()} onInput={(event) => setQuery(event.currentTarget.value)} />
    </nav>
    <Show when={error()}><div role="alert" class="banner">{error()} <button onClick={() => setError("")}>Dismiss</button></div></Show>
    <Show when={network() === "locked"}><section class="unlock paper">
      <form onSubmit={(event) => { event.preventDefault(); void login(key()).catch((error) => setError(String(error))); }}>
        <label>Board key<input aria-label="Board key" type="password" value={key()} onInput={(event) => setKey(event.currentTarget.value)} autocomplete="off" /></label>
        <button class="primary">Unlock board</button>
      </form><p class="hint">Saved local cards and unsent changes stay on this device.</p>
    </section></Show>
    <Show when={isReview()} fallback={<main class="desktop">
      <iframe title="Free paper board" src="/board-board.html" ref={(el) => { frame = el; }} onLoad={syncBoard} />
      <details class="card-index"><summary>Cards & keyboard actions ({filtered().length})</summary>
        <div class="board-controls"><button onClick={() => send({ type: "reflow" })}>Tidy board</button><button onClick={() => send({ type: "camera", action: "centre" })}>Center</button><button aria-label="Zoom in" onClick={() => send({ type: "camera", action: "zoom", factor: 1.12 })}>+</button><button aria-label="Zoom out" onClick={() => send({ type: "camera", action: "zoom", factor: 1 / 1.12 })}>−</button></div>
        <For each={filtered()}>{(card) =>
        <div class="index-row"><button onClick={() => openEditor(card)}>{card.title}</button>
          <Show when={!card.deleted_at} fallback={<button onClick={() => void status(card, "restore")}>Restore</button>}>
            <button onClick={() => void status(card, card.status === "done" ? "open" : "done")}>{card.status === "done" ? "Reopen" : "Done"}</button>
            <button onClick={() => void status(card, "archived")}>Archive</button><button onClick={() => void status(card, "delete")}>Trash</button>
          </Show></div>}</For></details>
    </main>}>
      <main class="review" aria-label="Review pending cards">
        <div class="review-heading"><span>THE DAILY STACK</span><span>{review().queue.length} to review</span></div>
        <Show when={top()} fallback={<section class="pass-end paper"><span class="eyebrow">REVIEW COMPLETE</span><h1>{pending().length ? "Room to breathe." : "All clear."}</h1>
          <p>{pending().length ? `${pending().length} pending ${pending().length === 1 ? "card remains" : "cards remain"}. Nothing moved on your calendar.` : "A clear fridge, a quieter mind."}</p>
          <Show when={pending().length}><button onClick={() => setReview(startReview(pending().map((card) => card.id)))}>Review remainder</button></Show>
          <button class="primary" onClick={() => openEditor(null)}>New card</button></section>}>
          {(card) => <div class="stack-wrap">
            <Show when={pending().length > 3}><div class="stack-edge edge-three" /></Show>
            <Show when={pending().length > 2}><div class="stack-edge edge-two" /></Show>
            <Show when={pending().length > 1}><div class="stack-edge edge-one" /></Show>
            <div class="review-surface" data-phase={tearing() ? "complete" : dragX() > 0 ? "tear" : dragX() < 0 ? "later" : "rest"}
              style={{ transform: dragX() < 0 ? `translateX(${dragX()}px) rotate(${dragX() / 40}deg)` : "none" }}>
              <iframe class="tear-renderer" title="Paper tear animation" tabindex="-1" aria-hidden="true" src="/board-board.html?review" ref={(el) => { frame = el; }} onLoad={syncBoard} />
              <div class="review-card paper" data-color={card().color}
                ref={(el) => { cardElement = el; }}
                style={{ opacity: (dragX() > 0 && !reduced) || tearing() ? "0" : "1" }}
                onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerCancel={cancelGesture} onLostPointerCapture={cancelGesture}
                onClick={() => { if (performance.now() > ignoreClickUntil && !tearing()) openEditor(card()); }}>
                <div class="card-head"><span>{card().kind === "note" ? "NOTE" : "TO DO"} / {card().projects[0] || "HOUSEHOLD"}</span><span>{card().short_id}</span></div>
                <div class="card-reading"><h1>{card().title}</h1><div class="markdown" innerHTML={safeMarkdown(card().body_md)} /></div>
                <div class="card-foot"><span>{card().priority ? `PRIORITY ${card().priority}` : "ONE THING AT A TIME"}</span><span>{card().contexts.map((c) => `@${c}`).join(" ")}</span></div>
              </div>
            </div>
          </div>}
        </Show>
        <Show when={top()}><div class="review-actions"><button onClick={() => void decide("later")} aria-label="Later in this pass">← Later</button>
          <button onClick={() => top() && openEditor(top()!)}>Edit</button><button class="primary" onClick={() => void decide("complete")}>Done →</button></div>
          <p class="gesture-hint">Swipe right to tear off. Left to leave for later.</p></Show>
      </main>
    </Show>
    <Show when={undo()}><div class="undo" role="status">Card updated <button onClick={() => void undoLast().catch((error) => setError(String(error)))}>Undo</button></div></Show>
    <Show when={local().drafts.length}><button class="draft-alert" onClick={() => setDraftsOpen(!draftsOpen())}>{local().drafts.length} saved conflict drafts</button></Show>
    <Show when={draftsOpen()}><section class="drafts paper"><h2>Nothing was overwritten.</h2><For each={local().drafts}>{(draft) =>
      <article><p>{draft.error}</p><pre>{JSON.stringify(draft.operation.value, null, 2)}</pre>
        <button onClick={() => {
          const current = cards().find((card) => card.id === draft.operation.cardId);
          const title = String(draft.operation.value.title || current && titleSyntax(current) || "Recovered draft");
          const body_md = String(draft.operation.value.body_md ?? current?.body_md ?? "");
          if (current && !current.deleted_at) openEditor({ ...current, ...parseTitle(title), body_md });
          else setEditing({ card: null, seed: { title, body_md } });
        }}>Copy to editor</button>
        <button onClick={() => void changeLocal((state) => ({ ...state, drafts: state.drafts.filter((d) => d.operation.id !== draft.operation.id) }))}>Discard draft</button></article>}</For><button onClick={() => setDraftsOpen(false)}>Close drafts</button></section></Show>
    <Show when={editing()}>{(editor) => <Editor card={editor().card} seed={editor().seed} position={editor().position} onClose={() => setEditing(null)} onSave={mutate} />}</Show>
    <Show when={share()}><div class="scrim"><section class="paper sharing" role="dialog" aria-modal="true" aria-label="Share board">
      <div class="card-head"><span>KEY HOLDERS CAN EDIT</span><button onClick={() => { setShare(false); setShareKey(""); }} aria-label="Close sharing">×</button></div>
      <h2>Leave the key with someone.</h2><p>The key stays in the QR fragment, never in a query string.</p>
      <label>Board key<input type="password" value={shareKey()} autocomplete="off" onInput={(event) => setShareKey(event.currentTarget.value)} /></label>
      <Show when={qr()}><img class="qr" src={qr()} alt="Board access QR code" /></Show>
      <button onClick={() => void (async () => {
        const response = await fetch("/api/rotate", { method: "POST" });
        if (!response.ok) throw new Error("Could not rotate key");
        const result: { key: string } = await response.json();
        await login(result.key);
        setShareKey(result.key);
      })().catch((error) => setError(String(error)))}>Rotate key & revoke all other sessions</button>
    </section></div></Show>
    <footer><span>FRIDGIE / A SHARED HOUSEHOLD BOARD</span><span>Saved here. Shared when connected.</span></footer>
  </>;
}
render(() => <App />, document.getElementById("app")!);
