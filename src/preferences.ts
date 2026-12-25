import type { Card } from "../shared/model.ts";

export const sortOptions = { newest: "Newest", oldest: "Oldest", priority: "Priority", title: "A–Z" };
export type CardSort = keyof typeof sortOptions;
const titles = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });
export function sortedCards(cards: Card[], sort: CardSort) {
  return [...cards].sort((a, b) => {
    const byDate = Date.parse(b.created_at) - Date.parse(a.created_at) || b.z_index - a.z_index || b.id.localeCompare(a.id);
    if (sort === "oldest") return -byDate;
    if (sort === "title") return titles.compare(a.title, b.title) || byDate;
    if (sort === "priority") return (a.priority ?? "ZZ").localeCompare(b.priority ?? "ZZ") || byDate;
    return byDate;
  });
}

export interface ViewPreferences {
  sort: CardSort;
  filter: string; selected: string | null; preview: boolean; indexOpen: boolean; activityOpen: boolean;
}
export const defaultPreferences: ViewPreferences = { sort: "newest", filter: "open", selected: null, preview: false, indexOpen: false, activityOpen: false };
export function parsePreferences(value: unknown): ViewPreferences {
  const data = value && typeof value === "object" ? value as Record<string, unknown> : {};
  return {
    sort: typeof data.sort === "string" && Object.hasOwn(sortOptions, data.sort) ? data.sort as CardSort : "newest",
    filter: typeof data.filter === "string" && /^(open|done|notes|archived|trash|all|project:.{1,200}|context:.{1,200})$/.test(data.filter) ? data.filter : "open",
    selected: typeof data.selected === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(data.selected) ? data.selected : null,
    preview: data.preview === true, indexOpen: data.indexOpen === true, activityOpen: data.activityOpen === true,
  };
}
export function readPreferences(): ViewPreferences {
  try { return parsePreferences(JSON.parse(localStorage.getItem("fridgie-view") || "null")); }
  catch { return { ...defaultPreferences }; }
}
export function writePreferences(value: ViewPreferences) {
  try { localStorage.setItem("fridgie-view", JSON.stringify(value)); } catch { /* View preferences must not veto durable card edits. */ }
}
