import { createSignal, untrack, onSettled, For, Show } from "solid-js";
import { marked } from "marked";
import DOMPurify from "dompurify";
import { colors, titleSyntax, parseTitle, type Card } from "../shared/model.ts";
import { changeLocal, enqueue, type EditorDraft } from "./sync.ts";
import { keyboardAction } from "./keyboard.ts";

export const safeMarkdown = (text: string) => DOMPurify.sanitize(marked.parse(text, { async: false }), { FORBID_TAGS: ["img", "iframe"], FORBID_ATTR: ["style"] });
export function Editor(props: {
  card: Card | null; seed?: { title: string; body_md: string }; position?: { x: number; y: number };
  recovery?: EditorDraft; initialPreview?: boolean; onClose: () => void; onAction: (action: string, cardId: string) => void;
  onPreviewChange?: (value: boolean) => void;
}) {
  const initial = untrack(() => props.card), recovered = untrack(() => props.recovery);
  const owner = crypto.randomUUID(), cardId = recovered?.cardId || initial?.id || crypto.randomUUID();
  let base = recovered?.base ?? initial?.rev ?? 0, after = recovered?.after;
  let type: EditorDraft["type"] = recovered?.type || (initial ? "edit" : "create");
  let generation = 0, saved = 0, writes: Promise<void> = Promise.resolve();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const seed = untrack(() => props.seed);
  const [title, setTitle] = createSignal(String(recovered?.value.title ?? seed?.title ?? (initial ? titleSyntax(initial) : "")));
  const [body, setBody] = createSignal(String(recovered?.value.body_md ?? seed?.body_md ?? initial?.body_md ?? ""));
  const [color, setColor] = createSignal<Card["color"]>((recovered?.value.color as Card["color"]) || initial?.color || "cream");
  const [kind, setKind] = createSignal<Card["kind"]>((recovered?.value.kind as Card["kind"]) || initial?.kind || "todo");
  const [preview, setPreview] = createSignal(untrack(() => props.initialPreview) || false);
  const [message, setMessage] = createSignal("");
  const [error, setError] = createSignal("");
  const [closing, setClosing] = createSignal(false);
  function togglePreview() {
    const next = !preview();
    setPreview(next);
    props.onPreviewChange?.(next);
  }
  let titleField!: HTMLTextAreaElement;
  const value = () => ({
    title: title(), body_md: body(), color: color(), kind: kind(),
    ...(type === "create" && props.position ? { pos_x: props.position.x, pos_y: props.position.y } : {}),
  });
  function serial(job: () => Promise<void>) {
    const result = writes.then(job);
    writes = result.catch((error) => { setError(String(error)); setMessage("Draft not yet saved. Keep this editor open."); });
    return result;
  }
  function changed(patch: EditorDraft["value"] = {}) {
    generation++;
    // Solid 2 stages signal updates. Use the event's boundary value here,
    // rather than persisting the previous render's keystroke.
    const revision = generation, captured = { ...value(), ...patch };
    setError("");
    setMessage("Keeping draft…");
    // Each editor owns a separate record; an old save can never clear a
    // different owner's record or a newer typing generation.
    void serial(async () => {
      await changeLocal((state) => ({ ...state, editors: { ...state.editors,
        [owner]: { owner, cardId, base, after, type, generation: revision, value: captured },
      } }));
      if (generation === revision) setMessage("Draft kept on this device");
    }).catch(() => {});
    clearTimeout(timer);
    timer = setTimeout(() => void flush().catch(() => {}), 380);
  }
  async function flush() {
    clearTimeout(timer);
    const revision = generation, captured = value();
    return serial(async () => {
      if (revision <= saved) return;
      if (!parseTitle(String(captured.title)).title) throw new Error("A title is needed to save. Your draft is kept on this device.");
      // A queued create may have committed since this flush was captured.
      // Desktop placement belongs only to create, never to its later edit.
      const { pos_x: _x, pos_y: _y, ...content } = captured;
      const fields = type === "create" ? captured : content;
      const draft: EditorDraft = { owner, cardId, base, after, type, generation: revision, value: fields };
      const id = await enqueue(type, cardId, fields, base, after, draft);
      base++;
      after = id;
      type = "edit";
      saved = revision;
      if (generation === revision) setMessage("Saved locally · sync status above");
    });
  }
  async function close() {
    setClosing(true);
    try {
      do { await flush(); } while (saved < generation);
      props.onClose();
    } catch { /* Keep failed dirty owner editable. */ }
    finally { setClosing(false); }
  }
  async function navigate(action: string) {
    setClosing(true);
    try { do { await flush(); } while (saved < generation); props.onClose(); props.onAction(action, cardId); }
    catch { /* The dirty owner must stay mounted after a failed local save. */ }
    finally { setClosing(false); }
  }
  function save(event: Event) {
    event.preventDefault();
    // Explicit Save also creates an untouched seeded draft.
    if (!generation && !initial) changed();
    void close();
  }
  onSettled(() => {
    titleField.focus();
    if (recovered || seed) changed();
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (generation > saved) { event.preventDefault(); event.returnValue = ""; }
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => { clearTimeout(timer); window.removeEventListener("beforeunload", beforeUnload); };
  });
  return <div class="scrim" onClick={(event) => { if (event.target === event.currentTarget) void close(); }}>
    <section class="editor paper" role="dialog" aria-modal="true" aria-label={initial ? "Edit card" : "New card"} onKeyDown={(event) => {
      if (event.isComposing) return;
      if (event.key === "Escape") { event.preventDefault(); void close(); }
      const action = keyboardAction(event);
      if (action) {
        event.preventDefault();
        event.stopPropagation();
        if (action === "preview") togglePreview();
        else void navigate(action);
      }
      if (event.key === "Tab") {
        const focusable = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("input,textarea,button,select")).filter((el) => !el.hasAttribute("disabled"));
        if (event.shiftKey && document.activeElement === focusable[0]) { event.preventDefault(); focusable.at(-1)?.focus(); }
        if (!event.shiftKey && document.activeElement === focusable.at(-1)) { event.preventDefault(); focusable[0]?.focus(); }
      }
    }}>
      <form onSubmit={save}>
        <div class="card-head"><span>{initial ? `CARD / ${initial.short_id}` : "NEW CARD"}</span><button type="button" onClick={() => void close()} aria-label="Close editor">×</button></div>
        <label>Title<textarea ref={(el) => { titleField = el; }} name="title" rows="2" value={title()} onInput={(event) => { setTitle(event.currentTarget.value); changed({ title: event.currentTarget.value }); }} required maxlength="2000" placeholder="(A) Get milk +home @shops" /></label>
        <div class="editor-options"><label>Paper<select value={color()} onChange={(event) => { setColor(event.currentTarget.value as Card["color"]); changed({ color: event.currentTarget.value }); }}><For each={colors}>{(stock) => <option value={stock}>{stock}</option>}</For></select></label>
          <label>Kind<select value={kind()} onChange={(event) => { setKind(event.currentTarget.value as Card["kind"]); changed({ kind: event.currentTarget.value }); }}><option value="todo">Task</option><option value="note">Note</option></select></label>
          <button type="button" aria-pressed={preview() ? "true" : "false"} onClick={togglePreview}>Preview</button></div>
        <Show when={!preview()} fallback={<div class="markdown preview" innerHTML={safeMarkdown(body())} />}>
          <label>Notes<textarea name="body" value={body()} onInput={(event) => { setBody(event.currentTarget.value); changed({ body_md: event.currentTarget.value }); }} placeholder="Markdown is welcome." /></label>
        </Show>
        <p class="hint">(A) priority · +project · @context · key:value</p>
        <p role="status" class="hint">{message()}</p>
        <Show when={error()}><p role="alert">{error()}</p></Show>
        <div class="editor-actions"><button type="button" onClick={() => void close()}>Close</button><button class="primary" disabled={closing()} type="submit">{closing() ? "Saving…" : "Save card"}</button></div>
      </form>
    </section>
  </div>;
}
