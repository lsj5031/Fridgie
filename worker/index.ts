import { applyOperation, parseOperation, parseExport, operationEvent, coalesceActivity, OPERATION_REQUEST_LIMIT, type ItemEvent, type Card, type Operation, type Outcome, type Purged } from "../shared/model.ts";

interface Env { BOARD: DurableObjectNamespace; ASSETS: Fetcher; BOARD_KEY?: string; BOARD_NAME?: string }
// Bound history growth while keeping far more receipts/events than a household
// board produces in normal use. Purge markers remain permanent either way.
const MAX_OPERATION_RECEIPTS = 10000;
const MAX_JOURNAL_EVENTS = 50000;
const json = (data: unknown, status = 200, headers = {}) =>
  Response.json(data, { status, headers: { "Cache-Control": "no-store", ...headers } });
function securityHeaders(url: URL, initial = new Headers()) {
  const headers = new Headers(initial);
  const https = url.protocol === "https:";
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "SAMEORIGIN");
  headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()");
  headers.set("Content-Security-Policy", [
    "default-src 'self'",
    // The board renderer is a bundled inline script/style document.
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    `connect-src 'self' ${https ? "wss" : "ws"}://${url.host}`,
    "frame-src 'self'",
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
    ...(https ? ["upgrade-insecure-requests"] : []),
  ].join("; "));
  if (https) headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  return headers;
}
function secureResponse(response: Response, url: URL) {
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers: securityHeaders(url, response.headers) });
}
const random = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, (n) => n.toString(16).padStart(2, "0")).join("");
};
async function digest(value: string) {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  return Array.from(bytes, (n) => n.toString(16).padStart(2, "0")).join("");
}
function equal(a: string, b: string) {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

export default {
  async fetch(request: Request, env: Env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      if (request.body) {
        const reader = request.body.getReader();
        const chunks: Uint8Array[] = [];
        let length = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          length += value.byteLength;
          if (length > (url.pathname === "/api/import" ? 5000000 : OPERATION_REQUEST_LIMIT)) {
            await reader.cancel();
            return secureResponse(json({ error: "too large" }, 413), url);
          }
          chunks.push(value);
        }
        const body = new Uint8Array(length);
        let offset = 0;
        for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength; }
        request = new Request(request, { body });
      }
      const response = await env.BOARD.get(env.BOARD.idFromName("board")).fetch(request);
      // A 101 Response carries the WebSocket pair on the object; wrapping it loses that.
      return request.headers.get("Upgrade")?.toLowerCase() === "websocket" ? response : secureResponse(response, url);
    }
    const asset = await env.ASSETS.fetch(request);
    return secureResponse(asset, url);
  },
} satisfies ExportedHandler<Env>;

export class Board {
  constructor(private ctx: DurableObjectState, private env: Env) {
    ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK(id=1), key_hash TEXT NOT NULL, epoch INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, epoch INTEGER NOT NULL, expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS rates (ip TEXT PRIMARY KEY, window INTEGER NOT NULL, attempts INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS purged (id TEXT PRIMARY KEY, rev INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS operations (id TEXT PRIMARY KEY, payload TEXT NOT NULL, response TEXT NOT NULL, status INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, op_id TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS item_events (seq INTEGER PRIMARY KEY AUTOINCREMENT, item_id TEXT NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS activity (seq INTEGER PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS imports (digest TEXT PRIMARY KEY, count INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS schema_version (version INTEGER PRIMARY KEY);
      INSERT OR IGNORE INTO schema_version VALUES (3);
      DELETE FROM schema_version WHERE version<3;
    `);
    ctx.blockConcurrencyWhile(async () => {
      if (!this.rows("SELECT id FROM settings").length && env.BOARD_KEY && env.BOARD_KEY.length >= 32) {
        ctx.storage.sql.exec("INSERT INTO settings VALUES (1, ?, 1)", await digest(env.BOARD_KEY));
      }
    });
  }
  private rows<T extends Record<string, SqlStorageValue> = Record<string, SqlStorageValue>>(sql: string, ...args: SqlStorageValue[]): T[] {
    return this.ctx.storage.sql.exec<T>(sql, ...args).toArray();
  }
  private lastChangeSeq() {
    return Number(this.rows("SELECT COALESCE(MAX(seq), 0) AS seq FROM changes")[0].seq);
  }
  private snapshot() {
    return { schema: 1, seq: this.lastChangeSeq(),
      eventSeq: this.lastEventSeq(),
      activity: this.rows("SELECT seq, data FROM activity ORDER BY seq DESC LIMIT 24").map((row) => ({ ...JSON.parse(String(row.data)), seq: Number(row.seq) } as ItemEvent)),
      purged: this.rows("SELECT id, rev FROM purged").map((row) => ({ id: String(row.id), rev: Number(row.rev) })),
      items: this.rows("SELECT data FROM items ORDER BY id").map((r) => JSON.parse(String(r.data)) as Card) };
  }
  private lastEventSeq() {
    return Number(this.rows("SELECT COALESCE(MAX(seq), 0) AS seq FROM item_events")[0].seq);
  }
  private recordEvent(op: Operation, card: Card) {
    const event = { ...operationEvent(op, card), created_at: new Date().toISOString() }, data = JSON.stringify(event);
    const seq = Number(this.rows("INSERT INTO item_events(item_id, data) VALUES (?, ?) RETURNING seq", card.id, data)[0].seq);
    const latest = this.rows("SELECT seq, data FROM activity ORDER BY seq DESC LIMIT 1")[0];
    if (latest && coalesceActivity([{ ...JSON.parse(String(latest.data)), seq: Number(latest.seq) }, { ...event, seq }]).length === 1) {
      this.ctx.storage.sql.exec("DELETE FROM activity WHERE seq=?", latest.seq);
    }
    this.ctx.storage.sql.exec("INSERT INTO activity VALUES (?, ?)", seq, data);
    this.ctx.storage.sql.exec("DELETE FROM activity WHERE seq NOT IN (SELECT seq FROM activity ORDER BY seq DESC LIMIT 24)");
    return { ...event, seq } as ItemEvent;
  }
  private pruneHistory() {
    const operations = Number(this.rows("SELECT COUNT(*) AS n FROM operations")[0].n);
    if (operations > MAX_OPERATION_RECEIPTS) {
      this.ctx.storage.sql.exec("DELETE FROM operations WHERE rowid IN (SELECT rowid FROM operations ORDER BY rowid ASC LIMIT ?)", operations - MAX_OPERATION_RECEIPTS);
    }
    const events = Number(this.rows("SELECT COUNT(*) AS n FROM item_events")[0].n);
    if (events > MAX_JOURNAL_EVENTS) {
      this.ctx.storage.sql.exec("DELETE FROM item_events WHERE seq IN (SELECT seq FROM item_events ORDER BY seq ASC LIMIT ?)", events - MAX_JOURNAL_EVENTS);
    }
  }
  private broadcast(update: { item?: Card; purged?: Purged; event?: ItemEvent } | null = null) {
    const partial = update === null ? { full: true } : {
      ...(update.item ? { item: update.item } : {}),
      ...(update.purged ? { purged: update.purged } : {}),
      ...(update.event ? { event: update.event } : {}),
    };
    // A normal mutation carries its new card and activity event, so peers never
    // need to fetch the whole board. Imports and unexpected shapes request a
    // full refresh explicitly.
    const body = "full" in partial || "item" in partial || "purged" in partial ? partial : { ...partial, full: true };
    const message = JSON.stringify({ type: "changed", seq: this.lastChangeSeq(), ...body });
    for (const ws of this.ctx.getWebSockets()) {
      if (!this.validSocket(ws)) { ws.close(4001, "Session expired"); continue; }
      try { ws.send(message); } catch { ws.close(1011, "Reconnect"); }
    }
  }
  private validSocket(socket: WebSocket) {
    const attachment = socket.deserializeAttachment() as { hash?: string } | null;
    if (!attachment?.hash) return false;
    return this.rows("SELECT hash FROM sessions WHERE hash=? AND epoch=(SELECT epoch FROM settings WHERE id=1) AND expires>?", attachment.hash, Date.now()).length > 0;
  }
  async fetch(request: Request): Promise<Response> {
    // Drain the bounded forwarded body before an early rejection. Leaving it
    // streaming produces workerd "read after response" errors on rejected POSTs.
    const body = request.body ? await request.text() : "";
    const url = new URL(request.url);
    const origin = request.headers.get("Origin");
    const isBearer = request.headers.get("Authorization")?.startsWith("Bearer ");
    // Browser mutations require exact same-origin, CLI uses a Bearer credential.
    // Upgrade requests with browser cookies require Origin even though they are GET.
    const mutation = !["GET", "HEAD"].includes(request.method);
    const upgrade = request.headers.get("Upgrade")?.toLowerCase() === "websocket";
    if ((origin && origin !== url.origin) || (!isBearer && (mutation || upgrade) && origin !== url.origin)) return json({ error: "origin" }, 403);
    if (body.length > (url.pathname === "/api/import" ? 5000000 : OPERATION_REQUEST_LIMIT)) return json({ error: "too large" }, 413);
    const config = this.rows("SELECT key_hash, epoch FROM settings")[0];
    if (!config) return json({ error: "Board not initialized. Generate a local board key first." }, 503);
    if (url.pathname === "/api/session" && request.method === "POST") return this.exchange(request, body, config, Boolean(isBearer));
    const token = isBearer
      ? request.headers.get("Authorization")!.slice(7)
      : /(?:^|;\s*)fridgie=([a-f0-9]{64})(?:;|$)/.exec(request.headers.get("Cookie") || "")?.[1];
    if (!token || !/^[a-f0-9]{64}$/.test(token)) return json({ error: "unauthorized" }, 401);
    const hash = await digest(token);
    // Re-read the epoch after the asynchronous hash so rotation cannot race auth.
    const epoch = this.rows("SELECT epoch FROM settings")[0].epoch;
    if (!this.rows("SELECT hash FROM sessions WHERE hash=? AND epoch=? AND expires>?", hash, epoch, Date.now()).length) return json({ error: "unauthorized" }, 401);
    if (url.pathname === "/api/board" && request.method === "GET") return json({ ...this.snapshot(), name: this.env.BOARD_NAME || "Fridgie" });
    if (url.pathname === "/api/journal" && request.method === "GET") {
      const after = url.searchParams.get("after") || "0", limit = url.searchParams.get("limit") || "100";
      if (!/^\d+$/.test(after) || !Number.isSafeInteger(Number(after)) ||
          !/^\d+$/.test(limit) || Number(limit) < 1 || Number(limit) > 100) return json({ error: "Invalid cursor or limit (1–100)" }, 400);
      const events = this.rows("SELECT seq, data FROM item_events WHERE seq>? ORDER BY seq LIMIT ?", Number(after), Number(limit))
        .map((row) => ({ ...JSON.parse(String(row.data)), seq: Number(row.seq) }));
      return json({ events, lastSeq: this.lastEventSeq() });
    }
    if (url.pathname === "/api/export" && request.method === "GET") return json({ schema: 1, items: this.snapshot().items });
    if (url.pathname === "/api/import" && request.method === "POST") {
      let data;
      try { data = parseExport(JSON.parse(body)); }
      catch { return json({ error: "Invalid export" }, 400); }
      const fingerprint = await digest(JSON.stringify(data));
      if (this.rows("SELECT epoch FROM settings")[0].epoch !== epoch) return json({ error: "unauthorized" }, 401);
      const result = this.ctx.storage.transactionSync(() => {
        const previous = this.rows("SELECT count FROM imports WHERE digest=?", fingerprint)[0];
        if (previous) return { ok: true, duplicate: true, count: Number(previous.count) };
        // Additive imports never replace existing content or resurrect a tombstone.
        const existing = this.snapshot().items;
        if (data.items.some((item) => this.rows("SELECT id FROM purged WHERE id=?", item.id).length || existing.some((card) => card.id === item.id || card.short_id === item.short_id))) return { ok: false, error: "Existing or purged IDs: import into an empty board or a distinct deployment" };
        for (const item of data.items) {
          this.ctx.storage.sql.exec("INSERT INTO items VALUES (?, ?)", item.id, JSON.stringify(item));
          this.recordEvent({ id: "import", cardId: item.id, base: 0, type: "create", actor: "import", value: {} }, item);
        }
        this.ctx.storage.sql.exec("INSERT INTO imports VALUES (?, ?)", fingerprint, data.items.length);
        this.ctx.storage.sql.exec("INSERT INTO changes(op_id) VALUES (?)", `import:${fingerprint}`);
        this.pruneHistory();
        return { ok: true, duplicate: false, count: data.items.length };
      });
      if (result.ok && !("duplicate" in result && result.duplicate)) this.broadcast(null);
      return json(result, result.ok ? 200 : 409);
    }
    if (url.pathname === "/api/events" && upgrade) {
      const [client, server] = Object.values(new WebSocketPair());
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({ hash });
      return new Response(null, { status: 101, webSocket: client });
    }
    if (url.pathname === "/api/logout" && request.method === "POST") {
      this.ctx.storage.sql.exec("DELETE FROM sessions WHERE hash=?", hash);
      for (const socket of this.ctx.getWebSockets()) if (!this.validSocket(socket)) socket.close(4001, "Logged out");
      return json({ ok: true }, 200, { "Set-Cookie": "fridgie=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0" });
    }
    if (url.pathname === "/api/rotate" && request.method === "POST") {
      const key = random();
      const keyHash = await digest(key);
      // Reject if this request's session was invalidated during the digest.
      if (this.rows("SELECT epoch FROM settings")[0].epoch !== epoch) return json({ error: "unauthorized" }, 401);
      this.ctx.storage.transactionSync(() => {
        this.ctx.storage.sql.exec("UPDATE settings SET key_hash=?, epoch=epoch+1 WHERE id=1", keyHash);
        this.ctx.storage.sql.exec("DELETE FROM sessions");
      });
      for (const ws of this.ctx.getWebSockets()) ws.close(4001, "Key rotated");
      return json({ key }, 200, { "Set-Cookie": "fridgie=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0" });
    }
    if (url.pathname === "/api/operations" && request.method === "POST") {
      let op: Operation;
      try { op = parseOperation(JSON.parse(body)); }
      catch { return json({ error: "Invalid operation" }, 400); }
      // Body reading yields. Validate again against the current session epoch.
      if (this.rows("SELECT epoch FROM settings")[0].epoch !== epoch ||
          !this.rows("SELECT hash FROM sessions WHERE hash=?", hash).length) return json({ error: "unauthorized" }, 401);
      const payload = JSON.stringify(op);
      type OperationResult = { body: Outcome; status: number; changed: boolean; event?: ItemEvent };
      const result: OperationResult = this.ctx.storage.transactionSync((): OperationResult => {
        const duplicate = this.rows("SELECT payload, response, status FROM operations WHERE id=?", op.id)[0];
        if (duplicate) return duplicate.payload === payload
          ? { body: JSON.parse(String(duplicate.response)), status: Number(duplicate.status), changed: false }
          : { body: { ok: false, error: "operation-id-reuse" }, status: 409, changed: false };
        const purged = this.rows("SELECT id, rev FROM purged WHERE id=?", op.cardId)[0];
        if (purged) return { body: { ok: false, error: "purged", purged: { id: String(purged.id), rev: Number(purged.rev) } }, status: 409, changed: false };
        const record = this.rows("SELECT data FROM items WHERE id=?", op.cardId)[0];
        const predecessor = op.after ? this.rows("SELECT payload, response FROM operations WHERE id=?", op.after)[0] : undefined;
        const previous: Outcome | undefined = predecessor ? JSON.parse(String(predecessor.response)) : undefined;
        // A failed optimistic save must not let its later revisions overwrite an
        // unrelated writer that happens to reach the same revision number.
        const dependencyFailed = op.after && (!previous?.ok || previous.item?.id !== op.cardId ||
          previous.item.rev !== op.base || JSON.parse(String(predecessor!.payload)).cardId !== op.cardId);
        const index = op.type === "create" ? Number(this.rows("SELECT COUNT(*) AS n FROM items")[0].n) : 0;
        const outcome: Outcome = dependencyFailed
          ? { ok: false, error: "predecessor-failed", draft: op, ...(record ? { item: JSON.parse(String(record.data)) as Card } : {}) }
          : applyOperation(record ? JSON.parse(String(record.data)) : undefined, op, new Date().toISOString(), index);
        if (outcome.ok && outcome.item && op.type === "create") {
          const used = new Set(this.snapshot().items.map((item) => item.short_id));
          let candidate = parseInt(outcome.item.short_id, 36);
          if (used.size >= 36 ** 4) return { body: { ok: false, error: "Board capacity reached" }, status: 409, changed: false };
          while (used.has(candidate.toString(36).padStart(4, "0"))) candidate = (candidate + 1) % 36 ** 4;
          outcome.item.short_id = candidate.toString(36).padStart(4, "0");
        }
        const status = outcome.ok ? 200 : 409;
        if (outcome.ok && outcome.item) {
          this.ctx.storage.sql.exec("INSERT INTO items VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data=excluded.data", op.cardId, JSON.stringify(outcome.item));
          this.ctx.storage.sql.exec("INSERT INTO changes(op_id) VALUES (?)", op.id);
        }
        if (outcome.ok && outcome.purged) {
          this.ctx.storage.sql.exec("DELETE FROM items WHERE id=?", op.cardId);
          this.ctx.storage.sql.exec("INSERT INTO purged VALUES (?, ?)", op.cardId, outcome.purged.rev);
          // Receipts must not retain the permanently removed title/body. IDs
          // remain reserved; an old replay is rejected rather than resurrected.
          this.ctx.storage.sql.exec("UPDATE operations SET payload='{}', response=?, status=409 WHERE json_extract(payload, '$.cardId')=?",
            JSON.stringify({ ok: false, error: "purged", purged: outcome.purged }), op.cardId);
          this.ctx.storage.sql.exec("INSERT INTO changes(op_id) VALUES (?)", op.id);
        }
        let event: ItemEvent | undefined;
        if (outcome.ok) event = this.recordEvent(op, outcome.item || { ...JSON.parse(String(record!.data)), updated_at: new Date().toISOString() });
        this.ctx.storage.sql.exec("INSERT INTO operations VALUES (?, ?, ?, ?)", op.id, payload, JSON.stringify(outcome), status);
        this.pruneHistory();
        return { body: outcome, status, changed: outcome.ok, event };
      });
      if (result.changed) this.broadcast({ item: result.body.item, purged: result.body.purged, event: result.event });
      return json(result.body, result.status);
    }
    return json({ error: "not found" }, 404);
  }
  private async exchange(request: Request, body: string, config: Record<string, SqlStorageValue>, cli: boolean) {
    const ip = request.headers.get("CF-Connecting-IP") || "local";
    const window = Math.floor(Date.now() / 60000);
    this.ctx.storage.sql.exec("DELETE FROM rates WHERE window<?", window - 1);
    this.ctx.storage.sql.exec("INSERT INTO rates VALUES (?, ?, 1) ON CONFLICT(ip) DO UPDATE SET attempts=CASE WHEN window=excluded.window THEN attempts+1 ELSE 1 END, window=excluded.window", ip, window);
    if (Number(this.rows("SELECT attempts FROM rates WHERE ip=?", ip)[0].attempts) > 10) return json({ error: "rate limited" }, 429, { "Retry-After": "60" });
    let value: unknown;
    try {
      const text = body;
      if (text.length > 1000) return json({ error: "too large" }, 413);
      value = JSON.parse(text);
    } catch { return json({ error: "invalid JSON" }, 400); }
    const key = (value as { key?: unknown })?.key;
    const suppliedHash = await digest(typeof key === "string" ? key : "");
    const current = this.rows("SELECT key_hash, epoch FROM settings")[0];
    if (config.epoch !== current.epoch || !equal(suppliedHash, String(current.key_hash))) return json({ error: "unauthorized" }, 401);
    const token = random();
    const tokenHash = await digest(token);
    if (this.rows("SELECT epoch FROM settings")[0].epoch !== current.epoch) return json({ error: "unauthorized" }, 401);
    const maxAge = 60 * 60 * 24 * 30;
    this.ctx.storage.sql.exec("DELETE FROM sessions WHERE expires<=?", Date.now());
    this.ctx.storage.sql.exec("INSERT INTO sessions VALUES (?, ?, ?)", tokenHash, current.epoch, Date.now() + maxAge * 1000);
    const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
    // Plain HTTP is permitted only on loopback development.
    if (!secure && !["localhost", "127.0.0.1", "[::1]"].includes(new URL(request.url).hostname)) {
      this.ctx.storage.sql.exec("DELETE FROM sessions WHERE hash=?", tokenHash);
      return json({ error: "HTTPS required" }, 403);
    }
    return cli ? json({ token }) : json({ ok: true }, 200, {
      "Set-Cookie": `fridgie=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secure}`,
    });
  }
  webSocketMessage(socket: WebSocket, message: string | ArrayBuffer) {
    if (!this.validSocket(socket)) { socket.close(4001, "Session expired"); return; }
    if (message === "ping") socket.send("pong");
    else socket.close(1008, "Use authenticated HTTP operations");
  }
  webSocketClose(socket: WebSocket, code: number, reason: string) {
    socket.close(code === 1005 || code === 1006 ? 1000 : code, reason);
  }
}
