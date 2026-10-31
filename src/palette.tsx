import { createMemo, createSignal, onSettled, For } from "solid-js";
import { matchesPalette, type Card } from "../shared/model.ts";
import { modalFocus } from "./modal.ts";
export function Palette(props: { cards: Card[]; onSelect: (card: Card) => void; onClose: () => void }) {
  const [query, setQuery] = createSignal(""), [index, setIndex] = createSignal(0);
  const hits = createMemo(() => props.cards.filter((card) => !card.deleted_at && matchesPalette(card, query()))
    .sort((a, b) => Number(a.status !== "open") - Number(b.status !== "open") ||
      Number(!a.priority) - Number(!b.priority) ||
      Number(!a.title.toLowerCase().startsWith(query().toLowerCase())) - Number(!b.title.toLowerCase().startsWith(query().toLowerCase()))));
  let input!: HTMLInputElement;
  let surface!: HTMLElement;
  let composing = false;
  onSettled(() => modalFocus(surface, input));
  const accept = () => { const card = hits()[index()] || hits()[0]; if (card) props.onSelect(card); };
  return <div class="scrim" onClick={(event) => { if (event.target === event.currentTarget) props.onClose(); }}>
    <section ref={(el) => { surface = el; }} class="paper palette" role="dialog" aria-modal="true" aria-label="Find any card" onKeyDown={(event) => {
      if (event.isComposing || composing) return;
      if (event.key === "Escape" || ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k")) { event.preventDefault(); props.onClose(); }
      if (["ArrowDown", "ArrowUp"].includes(event.key)) {
        event.preventDefault();
        if (hits().length) setIndex((index() + (event.key === "ArrowDown" ? 1 : -1) + hits().length) % hits().length);
      }
      if (event.key === "Enter") { event.preventDefault(); accept(); }
    }}>
      <div class="card-head"><span>OPEN · DONE · ARCHIVED</span><button aria-label="Close search" onClick={props.onClose}>×</button></div>
      <label>Find any card<input ref={(element) => { input = element; }} name="palette" value={query()} placeholder="Title, notes, #short_id, +project, @context"
        onInput={(event) => { setQuery(event.currentTarget.value); setIndex(0); }}
        onCompositionStart={() => { composing = true; }} onCompositionEnd={() => { composing = false; }} /></label>
      <div class="palette-results" role="listbox" aria-label="Search results">
        <For each={hits()} fallback={<p>No cards match.</p>}>{(card, i) =>
          <button role="option" aria-selected={index() === i() ? "true" : "false"} onClick={() => props.onSelect(card)}>
            <span>{card.title}</span><small>#{card.short_id} · {card.status}</small>
          </button>}</For>
      </div><p class="hint">↑ ↓ choose · Enter opens · Escape returns. Trash is separate.</p>
    </section>
  </div>;
}
