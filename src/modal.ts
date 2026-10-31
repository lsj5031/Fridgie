// Shared focus contract for the three existing modal surfaces.
export function modalFocus(surface: HTMLElement, initial: HTMLElement) {
  const opener = document.activeElement;
  const background = [...document.getElementById("app")!.children].filter(
    (node): node is HTMLElement => node instanceof HTMLElement && !node.contains(surface),
  );
  const inert = background.map((node) => node.inert);
  background.forEach((node) => { node.inert = true; });
  surface.tabIndex = -1;
  initial.focus();
  const contain = (event: KeyboardEvent) => {
    if (event.key !== "Tab") return;
    const controls = [...surface.querySelectorAll<HTMLElement>(
      "a[href],input,textarea,button,select,[tabindex]",
    )].filter((node) => !node.hasAttribute("disabled") && node.tabIndex >= 0 && node.getClientRects().length);
    const first = controls[0], last = controls.at(-1);
    if (!controls.length || !surface.contains(document.activeElement)) {
      event.preventDefault(); ((event.shiftKey ? last : first) || surface).focus();
    } else if (event.shiftKey && document.activeElement === first) {
      event.preventDefault(); (last || surface).focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault(); (first || surface).focus();
    }
  };
  window.addEventListener("keydown", contain);
  return () => {
    window.removeEventListener("keydown", contain);
    background.forEach((node, i) => { node.inert = inert[i]; });
    if (opener instanceof HTMLElement && opener.isConnected && !opener.closest("[inert]")) opener.focus();
    else document.querySelector<HTMLButtonElement>("header>.primary")?.focus();
  };
}
