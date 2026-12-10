/**
 * The phone's live link to its desktop through the relay: a WebSocket to
 * `/v1/relay/phone`, frames sealed and opened with `Relay`, a `hello` on
 * connect and a `ping` every 25 s (so the desktop shows the phone as
 * connected), and reconnects with backoff. The relay's own plaintext
 * `online` / `offline` messages say whether the desktop is there. A forgotten
 * channel (close 4003, or 404 on a plain request) means "pair again".
 */
import type { AgentEvent, ClientKind } from "../lib/api";
import { KEY_STORE, type Relay } from "./relay";

/** One session in the phone's list. */
export type SessionRow = {
  id: string;
  title: string;
  project: string;
  client: ClientKind;
  color: string | null;
  state: "waiting" | "working" | "idle";
  line: string;
  at: number;
};

/** What the desktop sends. */
export type DeskMsg =
  | { type: "sessions"; sessions: SessionRow[] }
  | { type: "history"; id: string; events: AgentEvent[] }
  | { type: "event"; id: string; event: AgentEvent }
  | { type: "error"; code: string };

/** The link's state: `online`/`offline` say whether the desktop is connected. */
export type LinkState = "connecting" | "online" | "offline" | "unpaired";

/** Callbacks the app gives the link. */
export type Handlers = { onMessage(m: DeskMsg): void; onState(s: LinkState): void };
/** An open link. */
export type Link = { send(msg: object): void; close(): void };
/** Opens a link (the real one, or a fake in tests). */
export type Connector = (h: Handlers) => Link;

/** How often the phone says it is still there. */
const PING_MS = 25_000;
/** Close code for a forgotten channel. */
const FORGOTTEN = 4003;

/** A random id for this phone, kept so the desktop lists it once. */
function phoneId(): string {
  const saved = localStorage.getItem("nexum.phone");
  if (saved) return saved;
  const id = crypto.randomUUID();
  localStorage.setItem("nexum.phone", id);
  return id;
}

/** "iPhone · Safari" from the user agent (product names, not translated). */
export function deviceName(ua: string): string {
  const device = /iPhone/.test(ua)
    ? "iPhone"
    : /iPad/.test(ua)
      ? "iPad"
      : /Android/.test(ua)
        ? "Android"
        : /Mac/.test(ua)
          ? "Mac"
          : /Windows/.test(ua)
            ? "Windows"
            : "Linux";
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /Firefox|FxiOS/.test(ua)
      ? "Firefox"
      : /Chrome|CriOS/.test(ua)
        ? "Chrome"
        : "Safari";
  return `${device} · ${browser}`;
}

/** The real connector for `relay`, served from `origin`. */
export function relayConnector(relay: Relay, origin = location.origin): Connector {
  return (h) => {
    const url = `${origin}/v1/relay/phone?channel=${relay.channel}`;
    const me = { phone: phoneId(), name: deviceName(navigator.userAgent) };
    let ws: WebSocket | null = null;
    let closed = false;
    let backoff = 1000;
    let ping: ReturnType<typeof setInterval> | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;

    const sendRaw = async (msg: object) => {
      if (ws?.readyState === WebSocket.OPEN) ws.send(await relay.seal(msg));
    };

    const unpaired = () => {
      closed = true;
      localStorage.removeItem(KEY_STORE);
      h.onState("unpaired");
    };

    const open = () => {
      if (closed) return;
      clearTimeout(retry);
      clearInterval(ping);
      h.onState("connecting");
      const sock = new WebSocket(url.replace(/^http/, "ws"));
      ws = sock;
      ws.onopen = () => {
        backoff = 1000;
        clearInterval(ping);
        void sendRaw({ type: "hello", ...me });
        ping = setInterval(() => void sendRaw({ type: "ping", phone: me.phone }), PING_MS);
      };
      ws.onmessage = async (e) => {
        const text = String(e.data);
        if (text === "online" || text === "offline") {
          h.onState(text);
          // The desktop may have restarted: say hello again so it lists this phone.
          if (text === "online") void sendRaw({ type: "hello", ...me });
          return;
        }
        const msg = await relay.open(text);
        if (msg) h.onMessage(msg as DeskMsg);
      };
      ws.onclose = async (e) => {
        if (closed || ws !== sock) return;
        clearInterval(ping);
        if (e.code === FORGOTTEN) return unpaired();
        // Browsers hide handshake errors; a plain request tells a forgotten channel apart.
        const probe = await fetch(url).catch(() => null);
        // A newer socket (the tab woke meanwhile) owns reconnecting now.
        if (closed || ws !== sock) return;
        if (probe?.status === 404) return unpaired();
        h.onState("connecting");
        retry = setTimeout(open, backoff);
        backoff = Math.min(backoff * 2, 30_000);
      };
    };
    open();
    // Coming back to the tab: reconnect at once instead of waiting out the backoff.
    const wake = () => {
      if (document.visibilityState === "visible" && ws?.readyState === WebSocket.CLOSED) {
        clearTimeout(retry);
        open();
      }
    };
    document.addEventListener("visibilitychange", wake);
    return {
      send: (m) => void sendRaw(m),
      close: () => {
        closed = true;
        clearInterval(ping);
        clearTimeout(retry);
        document.removeEventListener("visibilitychange", wake);
        ws?.close();
      },
    };
  };
}
