/**
 * `Relay`: one Durable Object per phone-control channel. It forwards opaque
 * frames between the owner's desktop and that desktop's phones and never
 * reads them: they are sealed with a key only the two ends hold. It stores
 * one value, the owner (the account that registered the channel), so phones
 * can only reach a channel a signed-in desktop opened, and only the owner can
 * forget it. Sockets hibernate between frames.
 */
import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env";

/** Most phones connected to one channel at once. */
export const PHONES_MAX = 5;
/** Largest frame forwarded (a page of history fits easily). */
export const FRAME_MAX = 256 * 1024;
/** Close code for a channel that was forgotten: the phone must pair again. */
export const FORGOTTEN = 4003;

/** What each socket remembers across hibernation. */
type Tag = { who: "desktop"; exp: number } | { who: "phone" };

export class Relay extends DurableObject<Env> {
  /** Sockets of one kind. */
  private sockets(who: Tag["who"]) {
    return this.ctx.getWebSockets(who);
  }

  /** Sends `text` to every socket of `who`, skipping dead ones. */
  private tell(who: Tag["who"], text: string) {
    for (const ws of this.sockets(who)) {
      try {
        ws.send(text);
      } catch {
        // Gone already; its close handler cleans up.
      }
    }
  }

  /**
   * `GET /desktop` (the Worker passes the verified `x-sub` and `x-token-exp`),
   * `GET /phone`, and `POST /register` and `POST /forget` (with `x-sub`).
   */
  async fetch(req: Request): Promise<Response> {
    const path = new URL(req.url).pathname;
    const sub = req.headers.get("x-sub");
    const owner = await this.ctx.storage.get<string>("owner");
    if (path === "/forget" && req.method === "POST") {
      if (!sub || sub !== owner) return new Response("forbidden", { status: 403 });
      await this.ctx.storage.deleteAll();
      for (const ws of this.ctx.getWebSockets()) {
        try {
          ws.close(FORGOTTEN, "forgotten");
        } catch {
          // Already closed.
        }
      }
      return new Response(null, { status: 204 });
    }
    // The desktop claims the channel when phone control is turned on, so a
    // phone that scans before the desktop's socket is up isn't told to pair again.
    if (path === "/register" && req.method === "POST") {
      if (!sub) return new Response("unauthorized", { status: 401 });
      if (owner && owner !== sub) return new Response("forbidden", { status: 403 });
      if (!owner) await this.ctx.storage.put("owner", sub);
      return new Response(null, { status: 204 });
    }
    // Checked before the upgrade, so a phone's plain request learns its channel is gone.
    if (path === "/phone" && !owner) return new Response("unknown channel", { status: 404 });
    if (req.headers.get("Upgrade")?.toLowerCase() !== "websocket")
      return new Response("expected a WebSocket upgrade", { status: 426 });
    let tag: Tag;
    if (path === "/desktop") {
      if (!sub) return new Response("unauthorized", { status: 401 });
      if (owner && owner !== sub) return new Response("forbidden", { status: 403 });
      if (!owner) await this.ctx.storage.put("owner", sub);
      tag = { who: "desktop", exp: Number(req.headers.get("x-token-exp")) };
    } else if (path === "/phone") {
      if (this.sockets("phone").length >= PHONES_MAX)
        return new Response("too many phones", { status: 429 });
      tag = { who: "phone" };
    } else return new Response("not found", { status: 404 });
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server, [tag.who]);
    server.serializeAttachment(tag);
    if (tag.who === "desktop") this.tell("phone", "online");
    else server.send(this.sockets("desktop").length > 0 ? "online" : "offline");
    return new Response(null, { status: 101, webSocket: client });
  }

  /** Forwards a frame to the other side; a desktop past its token's expiry is closed (4001). */
  async webSocketMessage(ws: WebSocket, msg: string | ArrayBuffer) {
    const tag = ws.deserializeAttachment() as Tag;
    if (typeof msg !== "string" || msg.length > FRAME_MAX) {
      ws.close(1009, "frame too large");
      return;
    }
    if (tag.who === "desktop") {
      if (Date.now() / 1000 > tag.exp) {
        ws.close(4001, "token expired");
        return;
      }
      this.tell("phone", msg);
    } else this.tell("desktop", msg);
  }

  /** Completes the close; phones hear when the last desktop leaves. */
  async webSocketClose(ws: WebSocket) {
    const tag = ws.deserializeAttachment() as Tag;
    try {
      ws.close();
    } catch {
      // Already closed.
    }
    if (tag.who === "desktop" && this.sockets("desktop").every((s) => s === ws))
      this.tell("phone", "offline");
  }
}
