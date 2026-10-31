// Fridgie adapter for the original Board rendering/interaction surface.
"use strict";
window.addEventListener("keydown", (event) => {
  if (event.target instanceof HTMLElement && event.target.closest("input,textarea,select,[contenteditable]:not([contenteditable=false])")) return;
  if (event.isComposing) return;
  // Browser content zoom is not the board camera.
  if (!event.altKey && (["=", "+", "-"].includes(event.key) || event.key === "0" && !event.shiftKey)) return;
  if (((event.metaKey || event.ctrlKey) && ["k", "n", "p", "f", "r", "h", "j", "l", "1", "2", "0", ")", "=", "+", "-", "enter", "backspace", "z", "arrowup", "arrowdown", "arrowleft", "arrowright"].includes(event.key.toLowerCase())) || ["n", "ArrowUp", "ArrowDown", "Enter"].includes(event.key)) {
    event.preventDefault();
    window.BoardHost.receive(JSON.stringify({
      type: "host_key", key: event.key, ctrlKey: event.ctrlKey,
      metaKey: event.metaKey, shiftKey: event.shiftKey, altKey: event.altKey,
    }));
  }
});
window.BoardHost = {
  receive(message) {
    window.parent.postMessage({ source: "fridgie-board", message: JSON.parse(message) }, location.origin);
  },
};
window.addEventListener("message", (event) => {
  if (event.origin !== location.origin || event.source !== window.parent || event.data?.source !== "fridgie-host") return;
  // Parent load/resize can arrive before the renderer has finished parsing.
  // Fallback renderers also intentionally have no GL state.
  if (!window.Board?.stats) return;
  if (event.data.message.type === "review_texture") {
    const { id, dataURL } = event.data.message;
    if (typeof dataURL !== "string" || !dataURL.startsWith("data:image/png;") || dataURL.length > 4000000) return;
    const note = board.notes.get(id);
    if (!note) return;
    const image = new Image();
    image.onload = () => {
      if (board.notes.get(id) !== note) return;
      if (!note.texture) note.texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, note.texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      note.textureDirty = false;
      wake();
      window.BoardHost.receive(JSON.stringify({ type: "review_texture_ready", id }));
    };
    image.src = dataURL;
  } else if (event.data.message.type === "review_peel") {
    // Uses the original mesh, curl shader, radius, particles and completion.
    const note = board.notes.get(event.data.message.id);
    if (!note) return;
    note.grab = { x: 0, y: 120 };
    note.fold = { x: -1, y: 0 };
    note.peel = note.peelTarget = Math.max(0, Math.min(1, event.data.message.progress));
    note.peelVelocity = 0;
    note.dragging = note.peel > 0;
    wake();
  } else {
    window.Board?.dispatch(event.data.message);
    if (board.review) {
      document.documentElement.style.background = "transparent";
      document.body.style.background = "transparent";
      document.getElementById("hud").hidden = true;
      document.getElementById("hud-scale").hidden = true;
    }
  }
});
