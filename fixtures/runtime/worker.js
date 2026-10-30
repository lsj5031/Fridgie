// Isolated interoperability fixture. This public marker is NOT product auth.
const marker = "fridgie-isolated-fixture-only";
export default {
  fetch(request, env) {
    if (new URL(request.url).pathname === "/health") {
      return Response.json({ service: "fridgie-fixture", schema: 1 });
    }
    if (request.headers.get("Authorization") !== `Bearer ${marker}`) {
      return new Response("Unauthorized", { status: 401 });
    }
    const origin = request.headers.get("Origin");
    if (origin && origin !== new URL(request.url).origin) {
      return new Response("Forbidden", { status: 403 });
    }
    return env.BOARD.get(env.BOARD.idFromName("isolated")).fetch(request);
  },
};

export class FixtureBoard {
  constructor(ctx) {
    this.ctx = ctx;
    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS entries (id TEXT PRIMARY KEY, body TEXT NOT NULL)",
    );
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/ws" && request.headers.get("Upgrade") === "websocket") {
      const [client, server] = Object.values(new WebSocketPair());
      this.ctx.acceptWebSocket(server);
      return new Response(null, { status: 101, webSocket: client });
    }
    if (url.pathname !== "/entries") return new Response("Not found", { status: 404 });
    if (request.method === "GET") {
      return Response.json(this.ctx.storage.sql.exec("SELECT * FROM entries ORDER BY id").toArray());
    }
    if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
    let entry;
    try { entry = await request.json(); } catch { return new Response("Invalid JSON", { status: 400 }); }
    if (typeof entry?.id !== "string" || typeof entry?.body !== "string") {
      return new Response("Invalid entry", { status: 400 });
    }
    this.ctx.storage.sql.exec(
      "INSERT INTO entries(id, body) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET body=excluded.body",
      entry.id, entry.body,
    );
    const message = JSON.stringify({ type: "entry", ...entry });
    for (const socket of this.ctx.getWebSockets()) socket.send(message);
    return Response.json(entry);
  }

  webSocketMessage(socket, message) { socket.send(message); }
  webSocketClose(socket, code, reason) {
    socket.close(code === 1005 || code === 1006 ? 1000 : code, reason);
  }
}
