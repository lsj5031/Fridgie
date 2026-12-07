// Native <dialog> owns focus, Esc, inertness and the top layer.
// This only adds backdrop dismissal: press and release must both land outside
// the panel, so clicking the panel's own padding or dragging a text selection
// onto the backdrop does not dismiss it.
export function openDialog(dialog: HTMLDialogElement, dismiss: () => void) {
  dialog.showModal();
  dialog.tabIndex = -1;
  let pressed = false;
  const outside = (event: PointerEvent) => {
    const rect = dialog.getBoundingClientRect();
    return event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom;
  };
  const down = (event: PointerEvent) => { pressed = outside(event); };
  const up = (event: PointerEvent) => {
    const dismissNow = pressed && outside(event);
    pressed = false;
    if (dismissNow) dismiss();
  };
  // Chrome moves Tab past the last control out to browser UI. Keep the app's
  // existing wrap between the dialog's first and last control.
  const wrap = (event: KeyboardEvent) => {
    if (event.key !== "Tab" || event.defaultPrevented) return;
    const controls = [...dialog.querySelectorAll<HTMLElement>(
      "a[href],input,textarea,button,select,summary,[tabindex]",
    )].filter((node) => !node.hasAttribute("disabled") && node.tabIndex >= 0 && (node.checkVisibility?.() ?? Boolean(node.getClientRects().length)));
    const first = controls[0], last = controls.at(-1);
    if (!first || !last) {
      // Every control disabled: keep Tab from leaving the dialog.
      event.preventDefault(); dialog.focus();
      return;
    }
    const active = document.activeElement;
    if (event.shiftKey && (active === first || !dialog.contains(active))) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && (active === last || !dialog.contains(active))) { event.preventDefault(); first.focus(); }
  };
  window.addEventListener("keydown", wrap);
  dialog.addEventListener("pointerdown", down);
  dialog.addEventListener("pointerup", up);
  return () => {
    window.removeEventListener("keydown", wrap);
    dialog.removeEventListener("pointerdown", down);
    dialog.removeEventListener("pointerup", up);
  };
}
