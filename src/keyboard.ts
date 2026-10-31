export function keyboardAction(event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey" | "isComposing">): string | undefined {
  if (event.isComposing || !(event.metaKey || event.ctrlKey)) return;
  const key = event.key.toLowerCase();
  if (event.altKey) return ({
    arrowdown: "filter-next", arrowup: "filter-prev", arrowleft: "pan-left", arrowright: "pan-right",
    h: "pan-left", l: "pan-right", k: "pan-up", j: "pan-down",
    "=": "zoom-in", "+": "zoom-in", "-": "zoom-out", "0": "reset",
  } as Record<string, string>)[key];
  if (event.shiftKey && key === "p") return "preview";
  if (event.shiftKey && key === "f") return "filters";
  if ((event.shiftKey && key === "0") || key === ")") return "centre";
  return ({
    k: "palette", n: "new", enter: "complete", backspace: "delete", "1": "board", "2": "editor",
    r: "refresh",
  } as Record<string, string>)[key];
}
