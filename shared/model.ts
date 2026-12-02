// Title parsing, stocks and placement adapted from Board model.rs, Apache-2.0.
export const colors = ["cream", "sand", "sage", "terracotta", "slate"] as const;
export type Color = typeof colors[number];
export type Status = "open" | "done" | "archived";
export interface Card {
  id: string; short_id: string; kind: "todo" | "note"; status: Status;
  priority: string | null; title: string; body_md: string;
  projects: string[]; contexts: string[]; metadata: Record<string, string>;
  color: Color; pos_x: number; pos_y: number; rot_deg: number; z_index: number;
  created_at: string; updated_at: string; completed_at: string | null;
  deleted_at: string | null; rev: number;
  actor?: string;
}
export interface Operation {
  id: string; cardId: string; base: number;
  after?: string; actor?: string;
  type: "create" | "edit" | "status" | "move" | "delete" | "restore" | "purge";
  value: Record<string, unknown>;
}
export interface Purged { id: string; rev: number }
export interface ItemEvent {
  seq: number; item_id: string; short_id: string; action: string; actor: string;
  payload: Record<string, unknown>; created_at: string;
}
export interface Snapshot { schema: 1; seq: number; items: Card[]; purged?: Purged[]; eventSeq?: number; activity?: ItemEvent[] }
export interface Outcome { ok: boolean; item?: Card; purged?: Purged; error?: string; draft?: Operation }
export interface BoardExport { schema: 1; items: Card[] }
export const OPERATION_REQUEST_LIMIT = 150_000;
const actorPattern = /^[^\x00-\x1f\x7f]{1,64}$/;

export function parseExport(value: unknown): BoardExport {
  if (!value || typeof value !== "object") throw new Error("Invalid export");
  const data = value as Record<string, unknown>;
  if (data.schema !== 1 || !Array.isArray(data.items) || data.items.length > 10000) throw new Error("Unsupported export schema");
  const ids = new Set<string>();
  const shortIds = new Set<string>();
  const items: Card[] = [];
  for (const entry of data.items) {
    if (!entry || typeof entry !== "object") throw new Error("Invalid card");
    const card = entry as Record<string, unknown>;
    if (typeof card.id !== "string" || !identifier.test(card.id) || ids.has(card.id) ||
        typeof card.short_id !== "string" || !/^[a-z0-9]{4}$/.test(card.short_id) || shortIds.has(card.short_id) ||
        !["todo", "note"].includes(String(card.kind)) || !["open", "done", "archived"].includes(String(card.status)) ||
        !colors.includes(card.color as Color) || !Number.isSafeInteger(card.rev) || Number(card.rev) < 1 ||
        !(card.priority === null || typeof card.priority === "string" && /^[A-Z]$/.test(card.priority))) throw new Error("Invalid card fields");
    for (const key of ["title", "body_md"]) if (typeof card[key] !== "string" || card[key].length > (key === "title" ? 2000 : 100000)) throw new Error("Invalid text");
    if (card.actor !== undefined && (typeof card.actor !== "string" || !actorPattern.test(card.actor) || !card.actor.trim())) throw new Error("Invalid actor");
    for (const key of ["projects", "contexts"]) if (!Array.isArray(card[key]) || card[key].some((v: unknown) => typeof v !== "string")) throw new Error("Invalid tags");
    if (!card.metadata || typeof card.metadata !== "object" || Array.isArray(card.metadata) ||
        Object.values(card.metadata).some((v) => typeof v !== "string")) throw new Error("Invalid metadata");
    for (const key of ["pos_x", "pos_y", "rot_deg", "z_index"]) if (typeof card[key] !== "number" || !Number.isFinite(card[key])) throw new Error("Invalid position");
    for (const key of ["created_at", "updated_at", "completed_at", "deleted_at"]) {
      if (card[key] === null && ["completed_at", "deleted_at"].includes(key)) continue;
      if (typeof card[key] !== "string" || !Number.isFinite(Date.parse(card[key]))) throw new Error("Invalid timestamp");
    }
    ids.add(card.id);
    shortIds.add(card.short_id);
    // Explicit projection excludes accidental secrets/foreign fields from backups.
    items.push({
      id: card.id, short_id: card.short_id, kind: card.kind as Card["kind"], status: card.status as Status,
      priority: card.priority as string | null, title: card.title as string, body_md: card.body_md as string,
      projects: card.projects as string[], contexts: card.contexts as string[], metadata: card.metadata as Record<string, string>,
      color: card.color as Color, pos_x: card.pos_x as number, pos_y: card.pos_y as number,
      rot_deg: card.rot_deg as number, z_index: card.z_index as number, rev: card.rev as number,
      created_at: card.created_at as string, updated_at: card.updated_at as string,
      completed_at: card.completed_at as string | null, deleted_at: card.deleted_at as string | null,
      ...(typeof card.actor === "string" ? { actor: card.actor } : {}),
    });
  }
  return { schema: 1, items: items.sort((a, b) => a.id.localeCompare(b.id)) };
}

export function parseTitle(line: string) {
  let rest = line.trim();
  const priority = /^\(([A-Z])\)/.exec(rest);
  if (priority) rest = rest.slice(3).trimStart();
  const result = {
    priority: priority?.[1] || null, title: "", projects: [] as string[],
    contexts: [] as string[], metadata: {} as Record<string, string>,
  };
  const words: string[] = [];
  for (const word of rest.split(/\s+/).filter(Boolean)) {
    if (word.startsWith("+") && word.length > 1) {
      if (!result.projects.includes(word.slice(1))) result.projects.push(word.slice(1));
    } else if (word.startsWith("@") && word.length > 1) {
      if (!result.contexts.includes(word.slice(1))) result.contexts.push(word.slice(1));
    } else {
      const tag = /^([A-Za-z0-9_-]+):(.+)$/.exec(word);
      if (tag && !tag[2].includes("/")) {
        Object.defineProperty(result.metadata, tag[1], { value: tag[2], enumerable: true, writable: true, configurable: true });
      } else words.push(word);
    }
  }
  result.title = words.join(" ");
  return result;
}

export function titleSyntax(card: Card): string {
  return [
    card.priority ? `(${card.priority})` : "", card.title,
    ...card.projects.map((p) => `+${p}`), ...card.contexts.map((c) => `@${c}`),
    ...Object.entries(card.metadata).map(([k, v]) => `${k}:${v}`),
  ].filter(Boolean).join(" ");
}
export function matchesCard(card: Card, query: string) {
  const text = `${card.id} ${card.short_id} ${titleSyntax(card)} ${card.body_md}`.toLowerCase();
  return query.toLowerCase().split(/\s+/).filter(Boolean).every((term) => text.includes(term));
}
export function matchesPalette(card: Card, query: string) {
  const q = query.trim().toLowerCase();
  if (q.startsWith("#")) return card.short_id.includes(q.slice(1));
  return matchesCard(card, q);
}
export function boardSlot(index: number) {
  return { pos_x: 96 + index % 4 * 272, pos_y: 96 + Math.floor(index / 4) * 264 };
}
export function shortIdFor(id: string) {
  let hash = 2166136261;
  for (const c of id) hash = Math.imul(hash ^ c.charCodeAt(0), 16777619) >>> 0;
  return (hash % 36 ** 4).toString(36).padStart(4, "0");
}
export function rotation(id: string) {
  let hash = 2166136261;
  for (const c of id) hash = Math.imul(hash ^ c.charCodeAt(0), 16777619) >>> 0;
  return (hash % 21) * .25 - 2.5;
}
const identifier = /^[A-Za-z0-9_-]{1,100}$/;
export function parseOperation(value: unknown): Operation {
  if (!value || typeof value !== "object") throw new Error("Invalid operation");
  const op = value as Record<string, unknown>;
  if (typeof op.id !== "string" || !identifier.test(op.id) ||
      typeof op.cardId !== "string" || !identifier.test(op.cardId) ||
      !Number.isSafeInteger(op.base) || Number(op.base) < 0 ||
      !["create", "edit", "status", "move", "delete", "restore", "purge"].includes(String(op.type)) ||
      !op.value || typeof op.value !== "object" || Array.isArray(op.value)) throw new Error("Invalid operation");
  if (op.after !== undefined && (typeof op.after !== "string" || !identifier.test(op.after) || op.after === op.id)) throw new Error("Invalid predecessor");
  if (op.actor !== undefined && (typeof op.actor !== "string" || !actorPattern.test(op.actor) || !op.actor.trim())) throw new Error("Invalid actor");
  const fields = op.value as Record<string, unknown>;
  const allowed: Record<string, string[]> = {
    create: ["title", "body_md", "color", "kind", "pos_x", "pos_y"],
    edit: ["title", "body_md", "color", "kind"], status: ["status"],
    move: ["pos_x", "pos_y", "color"], delete: [], restore: [], purge: [],
  };
  if (Object.keys(fields).some((key) => !allowed[String(op.type)].includes(key))) throw new Error("Unknown field");
  for (const key of ["title", "body_md"]) {
    if (!(key in fields)) continue;
    const text = fields[key];
    if (typeof text !== "string") throw new Error(`Invalid ${key}`);
    if (key === "title" && text.length > 2000) throw new RangeError("Title must be 2,000 characters or fewer.");
    if (key === "body_md" && text.length > 100000) throw new RangeError("Notes must be 100,000 characters or fewer.");
  }
  if (["create", "edit"].includes(String(op.type)) && typeof fields.title !== "string") throw new Error("Title required");
  if ("color" in fields && !colors.includes(fields.color as Color)) throw new Error("Invalid color");
  if ("kind" in fields && !["todo", "note"].includes(String(fields.kind))) throw new Error("Invalid kind");
  if (op.type === "status" && !["open", "done", "archived"].includes(String(fields.status))) throw new Error("Invalid status");
  for (const key of ["pos_x", "pos_y"]) {
    if ((op.type === "move" || key in fields) &&
        (typeof fields[key] !== "number" || !Number.isFinite(fields[key]) || fields[key] < 8 || fields[key] > 6000)) throw new Error(`Invalid ${key}`);
  }
  return op as unknown as Operation;
}

export function validateOperationSize(op: Operation) {
  if (new TextEncoder().encode(JSON.stringify(op)).byteLength > OPERATION_REQUEST_LIMIT) {
    throw new RangeError("This card is too large to sync. Shorten the notes and try again.");
  }
}

export function operationRejection(status: number): Outcome | undefined {
  if (status === 400) return { ok: false, error: "Invalid operation" };
  if (status === 413) return { ok: false, error: "Operation exceeds upload size limit" };
}

// No I/O: the DO transaction and local optimistic view use the same reducer.
export function applyOperation(current: Card | undefined, op: Operation, now: string, index = 0): Outcome {
  if (op.type === "create") {
    if (current || op.base !== 0) return { ok: false, error: "exists", draft: op, item: current };
    const parsed = parseTitle(String(op.value.title));
    if (!parsed.title) return { ok: false, error: "Title required", draft: op };
    return { ok: true, item: {
      id: op.cardId, short_id: shortIdFor(op.cardId), kind: (op.value.kind || "todo") as Card["kind"],
      status: "open", ...parsed, body_md: String(op.value.body_md || ""), color: (op.value.color || "cream") as Color,
      ...boardSlot(index), ...(typeof op.value.pos_x === "number" ? { pos_x: op.value.pos_x } : {}),
      ...(typeof op.value.pos_y === "number" ? { pos_y: op.value.pos_y } : {}),
      rot_deg: rotation(op.cardId), z_index: index + 1, rev: 1,
      created_at: now, updated_at: now, completed_at: null, deleted_at: null,
      actor: op.actor || "user",
    } };
  }
  if (!current) return { ok: false, error: "missing", draft: op };
  if (current.rev !== op.base || (current.deleted_at && !["restore", "purge"].includes(op.type))) {
    return { ok: false, error: current.deleted_at ? "deleted" : "conflict", draft: op, item: current };
  }
  if (op.type === "purge") return current.deleted_at
    ? { ok: true, purged: { id: current.id, rev: current.rev + 1 } }
    : { ok: false, error: "Trash the card before permanent deletion", draft: op, item: current };
  const next = { ...current, rev: current.rev + 1, updated_at: now, actor: op.actor || "user" };
  if (op.type === "edit") {
    const parsed = parseTitle(String(op.value.title));
    if (!parsed.title) return { ok: false, error: "Title required", draft: op, item: current };
    Object.assign(next, parsed, { metadata: { ...current.metadata, ...parsed.metadata } });
    if ("body_md" in op.value) next.body_md = String(op.value.body_md);
    if ("color" in op.value) next.color = op.value.color as Color;
    if ("kind" in op.value) next.kind = op.value.kind as Card["kind"];
  }
  if (op.type === "move") {
    next.pos_x = Number(op.value.pos_x); next.pos_y = Number(op.value.pos_y);
    if ("color" in op.value) next.color = op.value.color as Color;
  }
  if (op.type === "status") {
    next.status = op.value.status as Status;
    next.completed_at = next.status === "done" ? now : next.status === "archived" ? current.completed_at || now : null;
  }
  if (op.type === "delete") next.deleted_at = now;
  if (op.type === "restore") next.deleted_at = null;
  return { ok: true, item: next };
}

export function displayOrder(items: Card[]): Card[] {
  return [...items].sort((a, b) => Number(b.status === "open") - Number(a.status === "open") ||
    Number(a.priority === null) - Number(b.priority === null) || (a.priority || "").localeCompare(b.priority || "") ||
    a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
}
export function resolveCard(items: Card[], address: string, includeTrash = false, allowIndex = true): Card | undefined {
  const token = address.trim().replace(/^#/, "");
  const exact = items.filter((item) => item.id === token || item.short_id === token.toLowerCase());
  if (exact.length > 1) throw new Error("Ambiguous card identity");
  if (exact.length) {
    if (exact[0].deleted_at && !includeTrash) throw new Error("Card is in trash; restore it before using this command");
    return exact[0];
  }
  if (allowIndex && /^\d+$/.test(token)) {
    const index = Number(token);
    if (!Number.isSafeInteger(index) || index < 1) throw new Error("Display index must be positive");
    return displayOrder(items.filter((item) => !item.deleted_at && item.status === "open"))[index - 1];
  }
}
export function operationEvent(op: Operation, card: Card): Omit<ItemEvent, "seq"> {
  const action = op.type === "create" ? "created" : op.type === "move" ? "moved" :
    op.type === "delete" ? "deleted" : op.type === "restore" ? "restored" : op.type === "purge" ? "purged" :
    op.type === "status" && op.value.status === "done" ? "completed" : "updated";
  // The journal records semantic changes, not private title/body copies.
  const payload = op.type === "create" ? { kind: card.kind, status: card.status } :
    op.type === "move" ? { x: card.pos_x, y: card.pos_y, color: card.color } :
    op.type === "delete" ? { trashed: true } : op.type === "purge" ? { permanent: true } :
    op.type === "status" ? { status: card.status } : op.type === "edit" ? { fields: Object.keys(op.value) } : {};
  return { item_id: card.id, short_id: card.short_id, action, actor: op.actor || "user", payload, created_at: card.updated_at };
}
export function coalesceActivity(events: ItemEvent[]): ItemEvent[] {
  const result: ItemEvent[] = [];
  for (const event of [...events].sort((a, b) => b.seq - a.seq)) {
    const previous = result.at(-1);
    if (previous && previous.actor === event.actor && previous.item_id === event.item_id && previous.action === event.action) continue;
    result.push(event);
    if (result.length === 24) break;
  }
  return result;
}
