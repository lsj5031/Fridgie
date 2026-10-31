import { createSignal, onSettled, Show } from "solid-js";
import type { Card } from "../shared/model.ts";
import { safeMarkdown } from "./editor.tsx";
import { modalFocus } from "./modal.ts";

export const cardAction = (card: Card) => card.deleted_at ? "Restore card" : card.status === "open" ? "Mark complete" : "Return to pending";

export function CardDetail(props: {
  card: Card; busy: boolean; focusEdit: boolean; onClose: () => void; onEdit: () => void; returnFocus: () => HTMLElement | null;
  feedback: string; onStatus: (value: Card["status"] | "delete" | "restore") => Promise<void>;
}) {
  let surface!: HTMLElement, close!: HTMLButtonElement, edit!: HTMLButtonElement;
  const [acted, setActed] = createSignal(false), [error, setError] = createSignal("");
  async function status(value: Card["status"] | "delete" | "restore") {
    if (props.busy) return;
    setActed(false); setError("");
    try { await props.onStatus(value); setActed(true); }
    catch { setError("Could not save on this device. Try again."); }
  }
  onSettled(() => modalFocus(surface, props.focusEdit && !props.card.deleted_at ? edit : close, props.returnFocus));
  return <div class="scrim" onClick={(event) => { if (event.target === event.currentTarget) props.onClose(); }}>
    <section class="card-detail paper" role="dialog" aria-modal="true" aria-label="Card details" ref={(el) => { surface = el; }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.isComposing) { event.preventDefault(); event.stopPropagation(); props.onClose(); }
      }}>
      <div class="detail-toolbar"><span>{props.card.deleted_at ? "Trash" : props.card.status === "open" ? "Pending" : props.card.status === "done" ? "Done" : "Archive"} · #{props.card.short_id}</span>
        <button ref={(el) => { close = el; }} aria-label="Close details" onClick={props.onClose}>Close</button></div>
      <h1>{props.card.title}</h1>
      <div class="markdown detail-reading" innerHTML={safeMarkdown(props.card.body_md)} />
      <p class="hint">{[...props.card.projects.map((tag) => `+${tag}`), ...props.card.contexts.map((tag) => `@${tag}`)].join(" ")}</p>
      <div class="detail-actions">
        <button class="primary" aria-disabled={props.busy ? "true" : undefined} onClick={() => void status(props.card.deleted_at ? "restore" : props.card.status === "open" ? "done" : "open")}>{cardAction(props.card)}</button>
        <Show when={!props.card.deleted_at}>
          <button ref={(el) => { edit = el; }} disabled={props.busy} onClick={props.onEdit}>Edit</button>
          <details class="card-more"><summary>More actions</summary><div>
            <Show when={props.card.status !== "archived"}><button aria-disabled={props.busy ? "true" : undefined} onClick={() => void status("archived")}>Archive</button></Show>
            <button aria-disabled={props.busy ? "true" : undefined} onClick={() => void status("delete")}>Move to Trash</button>
          </div></details>
        </Show>
      </div>
      <Show when={error()}><p role="alert">{error()}</p></Show>
      <Show when={acted() && props.feedback}><p role="status">{props.feedback}</p></Show>
    </section>
  </div>;
}
