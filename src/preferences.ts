export interface ViewPreferences {
  filter: string; selected: string | null; preview: boolean; indexOpen: boolean; activityOpen: boolean;
}
export const defaultPreferences: ViewPreferences = { filter: "open", selected: null, preview: false, indexOpen: false, activityOpen: false };
export function parsePreferences(value: unknown): ViewPreferences {
  const data = value && typeof value === "object" ? value as Record<string, unknown> : {};
  return {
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
