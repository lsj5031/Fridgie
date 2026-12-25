import { createSignal, untrack, onSettled, For, Show } from "solid-js";
import { marked } from "marked";
import DOMPurify from "dompurify";
import { colors, titleSyntax, parseTitle, type Card } from "../shared/model.ts";
import { changeLocal, enqueue, type EditorDraft } from "./sync.ts";
import { keyboardAction } from "./keyboard.ts";
import { openDialog } from "./modal.ts";

export const safeMarkdown = (text: string) => DOMPurify.sanitize(marked.parse(text, { async: false }), { FORBID_TAGS: ["img", "iframe"], FORBID_ATTR: ["style"] });
export function Editor(props: {
  card: Card | null; seed?: { title: string; body_md: string }; position?: { x: number; y: number };
  recovery?: EditorDraft; initialPreview?: boolean; onClose: (createdId?: string) => void; onAction: (action: string, cardId: string) => void;
  onPreviewChange?: (value: boolean) => void;
}) {
  const initial = untrack(() => props.card), recovered = untrack(() => props.recovery);
  const owner = crypto.randomUUID(), cardId = recovered?.cardId || initial?.id || crypto.randomUUID();
  let base = recovered?.base ?? initial?.rev ?? 0, after = recovered?.after;
  const initialType: EditorDraft["type"] = recovered?.type || (initial ? "edit" : "create");
  let type = initialType;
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
  const [leave, setLeave] = createSignal(false);
  const [discard, setDiscard] = createSignal(false);
  const [titleTouched, setTitleTouched] = createSignal(false);
  const invalidTitle = () => !parseTitle(title()).title;
  // A fresh card opens without a red warning; flag a missing title only after
  // the user has actually edited it.
  const titleProblem = () => titleTouched() && invalidTitle();
  let dialog!: HTMLDialogElement;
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
  function serial<T>(job: () => Promise<T>) {
    const result = writes.then(job);
    writes = result.then(() => {}, (error) => {
      setError(error instanceof RangeError ? error.message : "Could not save on this device. Keep this editor open, retry, or copy your text.");
      setMessage("");
    });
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
      await changeLocal((state) => {
        const editors = { ...state.editors,
          [owner]: { owner, cardId, base, after, type, generation: revision, value: captured },
        };
        if (recovered) delete editors[recovered.owner];
        return { ...state, editors };
      });
      if (generation === revision) setMessage("Draft kept on this device");
    }).catch(() => {});
    clearTimeout(timer);
    timer = setTimeout(() => void flush().catch(() => {}), 380);
  }
  async function flush() {
    clearTimeout(timer);
    const revision = generation, captured = value();
    return serial(async () => {
      if (revision <= saved) return true;
      if (!parseTitle(String(captured.title)).title) return false;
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
      return true;
    });
  }
  function closeDialog(createdId?: string) {
    if (dialog.open) dialog.close();
    props.onClose(createdId);
  }
  async function close() {
    setClosing(true);
    try {
      if (generation > saved && invalidTitle()) { setLeave(true); return; }
      do { if (!await flush()) { setLeave(true); return; } } while (saved < generation);
      closeDialog(initialType === "create" && saved > 0 ? cardId : undefined);
    } catch { /* Keep failed dirty owner editable. */ }
    finally { setClosing(false); }
  }
  async function keepDraft() {
    if (closing()) return;
    setClosing(true);
    clearTimeout(timer);
    try {
      await serial(async () => {
        await changeLocal((state) => ({ ...state, editors: { ...state.editors,
          [owner]: { owner, cardId, base, after, type, generation, value: value() },
        } }));
        if (recovered) await changeLocal((state) => {
          const editors = { ...state.editors }; delete editors[recovered.owner]; return { ...state, editors };
        });
      });
      closeDialog();
    } catch { /* Text remains mounted; never claim a failed write was kept. */ }
    finally { setClosing(false); }
  }
  async function discardDraft() {
    if (closing()) return;
    setClosing(true);
    clearTimeout(timer);
    try {
      await serial(async () => { await changeLocal((state) => {
        const editors = { ...state.editors };
        delete editors[owner];
        if (recovered) delete editors[recovered.owner];
        return { ...state, editors };
      }); });
      closeDialog();
    } catch { /* Keep the text if durable removal failed. */ }
    finally { setClosing(false); }
  }
  async function copyDraft() {
    try { await navigator.clipboard.writeText(`${title()}\n\n${body()}`); setMessage("Text copied. You can paste it somewhere safe."); }
    catch { setError("Copy was unavailable. Select the title and notes to copy them manually."); }
  }
  async function navigate(action: string) {
    setClosing(true);
    try {
      if (generation > saved && invalidTitle()) { setLeave(true); return; }
      do { if (!await flush()) { setLeave(true); return; } } while (saved < generation); closeDialog(); props.onAction(action, cardId);
    }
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
    const releaseFocus = openDialog(dialog, () => void close());
    titleField.focus();
    if (recovered || seed) changed();
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (generation > saved) { event.preventDefault(); event.returnValue = ""; }
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => { releaseFocus(); clearTimeout(timer); window.removeEventListener("beforeunload", beforeUnload); };
  });
  return <dialog ref={(el) => { dialog = el; }} class="modal editor paper" data-color={color()} aria-label={initial ? "Edit card" : "New card"}
    onCancel={(event) => { event.preventDefault(); void close(); }} onKeyDown={(event) => {
      if (event.isComposing) return;
      const action = keyboardAction(event);
      if (action) {
        event.preventDefault();
        event.stopPropagation();
        if (action === "preview") togglePreview();
        else void navigate(action);
      }
    }}>
      <form onSubmit={save} novalidate>
        <div class="card-head"><span>{initial ? `CARD / ${initial.short_id}` : "NEW CARD"}</span><button type="button" onClick={() => void close()} aria-label="Close editor">×</button></div>
        <label>Title<textarea ref={(el) => { titleField = el; }} name="title" rows="2" value={title()} aria-invalid={titleProblem() ? "true" : "false"} aria-describedby={titleProblem() ? "title-error" : undefined} onInput={(event) => { setTitle(event.currentTarget.value); setTitleTouched(true); changed({ title: event.currentTarget.value }); }} required maxlength="2000" placeholder="(A) Get milk +home @shops" /></label>
        <Show when={titleProblem()}><p id="title-error" class="field-error">Add a title, not just +projects or @contexts, to save a card.</p></Show>
        <div class="editor-options"><label>Paper<select value={color()} onChange={(event) => { setColor(event.currentTarget.value as Card["color"]); changed({ color: event.currentTarget.value }); }}><For each={colors}>{(stock) => <option value={stock}>{stock}</option>}</For></select></label>
          <label>Kind<select value={kind()} onChange={(event) => { setKind(event.currentTarget.value as Card["kind"]); changed({ kind: event.currentTarget.value }); }}><option value="todo">Task</option><option value="note">Note</option></select></label>
          <button type="button" aria-pressed={preview() ? "true" : "false"} onClick={togglePreview}>Preview</button></div>
        <Show when={!preview()} fallback={<div class="markdown preview" innerHTML={safeMarkdown(body())} />}>
          <label>Notes<textarea name="body" value={body()} onInput={(event) => { setBody(event.currentTarget.value); changed({ body_md: event.currentTarget.value }); }} placeholder="Markdown is welcome." /></label>
        </Show>
        <p class="hint">(A) priority · +project · @context · key:value</p>
        <p role="status" class="hint">{message()}</p>
        <Show when={error()}><p role="alert">{error()}</p></Show>
        <Show when={leave() || error()}>
          <div class="draft-exit"><p>Leave without saving a card?</p>
            <button type="button" disabled={closing()} onClick={() => void keepDraft()}>Keep draft & leave</button>
            <button type="button" onClick={() => void copyDraft()}>Copy text</button>
            <button type="button" disabled={closing()} onClick={() => setDiscard(true)}>Discard unsaved changes</button>
            <Show when={discard()}><p>Discard only this draft? Previously saved changes stay on the board.</p>
              <button type="button" disabled={closing()} onClick={() => void discardDraft()}>Confirm discard draft</button>
              <button type="button" onClick={() => setDiscard(false)}>Keep editing</button></Show>
          </div>
        </Show>
        <div class="editor-actions"><button type="button" onClick={() => void close()}>Close</button><button class="primary" disabled={closing()} type="submit">{closing() ? "Saving…" : "Save card"}</button></div>
      </form>
  </dialog>;
}
