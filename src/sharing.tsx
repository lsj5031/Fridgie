import { createSignal, createEffect, onSettled, Show } from "solid-js";
import QRCode from "qrcode";
import { modalFocus } from "./modal.ts";

export function Sharing(props: { onClose: () => void; login: (key: string) => Promise<void> }) {
  const [key, setKey] = createSignal(""), [qr, setQr] = createSignal("");
  const [error, setError] = createSignal(""), [busy, setBusy] = createSignal(false);
  const [confirm, setConfirm] = createSignal(false);
  let surface!: HTMLElement, input!: HTMLInputElement, rotating = false, qrVersion = 0;
  onSettled(() => modalFocus(surface, input));
  createEffect(() => key(), (value) => {
    const version = ++qrVersion;
    setQr("");
    if (value) void QRCode.toDataURL(`${location.origin}/#key=${encodeURIComponent(value)}`, { margin: 1, width: 240 })
      .then((url) => { if (version === qrVersion) setQr(url); })
      .catch(() => { if (version === qrVersion) setError("Could not make the QR code. Try entering the key again."); });
  });
  async function rotate() {
    if (rotating) return;
    rotating = true; setBusy(true); setError(""); setQr(""); setKey("");
    try {
      const response = await fetch("/api/rotate", { method: "POST" });
      if (!response.ok) throw new Error();
      const result: { key: string } = await response.json();
      // Keep a successfully rotated key available even if session renewal fails.
      setKey(result.key);
      setConfirm(false);
      try { await props.login(result.key); }
      catch { setError("The key changed, but this device could not reconnect. Keep the new key here and retry unlocking."); }
    } catch { setError("Could not change the key. Check your connection before trying again."); }
    finally { rotating = false; setBusy(false); }
  }
  const close = () => { if (!rotating) props.onClose(); };
  return <div class="scrim" onClick={(event) => { if (event.target === event.currentTarget) close(); }}>
    <section ref={(el) => { surface = el; }} class="paper sharing" role="dialog" aria-modal="true" aria-label="Share board"
      onKeyDown={(event) => { if (!event.isComposing && event.key === "Escape") { event.preventDefault(); close(); } }}>
      <div class="card-head"><span>KEY HOLDERS CAN EDIT</span><button disabled={busy()} onClick={close} aria-label="Close sharing">×</button></div>
      <h2>Leave the key with someone.</h2><p>Anyone with this key can edit the board. The QR code keeps it out of the query string.</p>
      <label>Board key<input ref={(el) => { input = el; }} type="password" disabled={busy()} value={key()} autocomplete="off" autocapitalize="none" autocorrect="off" enterkeyhint="done" onInput={(event) => { setError(""); setKey(event.currentTarget.value); }} /></label>
      <Show when={qr()}><img class="qr" src={qr()} alt="Board access QR code" /></Show>
      <Show when={error()}><p role="alert">{error()}</p></Show>
      <Show when={busy()}><p role="status">Changing the key… Keep this window open.</p></Show>
      <Show when={confirm()} fallback={<button disabled={busy()} onClick={() => setConfirm(true)}>Change board key…</button>}>
        <p>This signs out every other device. They will need the new key to reconnect.</p>
        <button class="primary" disabled={busy()} onClick={() => void rotate()}>Change key & sign out other devices</button>
        <button disabled={busy()} onClick={() => setConfirm(false)}>Cancel key change</button>
      </Show>
    </section>
  </div>;
}
