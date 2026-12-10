/**
 * The phone-control relay: one `Relay` object per channel forwards opaque
 * frames between the owner's desktop and up to five phones, tells phones
 * whether the desktop is online, and forgets everything on request.
 */
import { env } from "cloudflare:workers";
import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

const EXP = () => String(Math.floor(Date.now() / 1000) + 600);

/** Channel `name`'s object. */
const relay = (name: string) => env.RELAY.get(env.RELAY.idFromName(name));

/** A connected socket that records what it receives and its close code. */
async function open(name: string, who: "desktop" | "phone", sub = "u1") {
  const headers: Record<string, string> = { Upgrade: "websocket" };
  if (who === "desktop") Object.assign(headers, { "x-sub": sub, "x-token-exp": EXP() });
  const r = await relay(name).fetch(`http://do/${who}`, { headers });
  if (r.status !== 101) return { status: r.status } as const;
  const ws = r.webSocket!;
  const got: string[] = [];
  let closed: number | null = null;
  ws.addEventListener("message", (e) => got.push(String(e.data)));
  ws.addEventListener("close", (e) => (closed = e.code));
  ws.accept();
  return { status: 101, ws, got, closed: () => closed } as const;
}

/** Lets queued socket events arrive. */
const settle = () => new Promise((r) => setTimeout(r, 50));

/** Asserts `s` connected and returns it narrowed. */
function ok<T extends { status: number }>(s: T) {
  expect(s.status).toBe(101);
  return s as Extract<T, { ws: WebSocket }>;
}

describe("relay", () => {
  it("phone before any desktop is refused 404", async () => {
    expect((await open("r1", "phone")).status).toBe(404);
  });

  it("desktop frames reach phones and phone frames reach the desktop", async () => {
    const d = ok(await open("r2", "desktop"));
    const p = ok(await open("r2", "phone"));
    d.ws.send("to-phone");
    p.ws.send("to-desktop");
    await settle();
    expect(p.got).toEqual(["online", "to-phone"]);
    expect(d.got).toEqual(["to-desktop"]);
  });

  it("phones learn desktop presence", async () => {
    const d = ok(await open("r3", "desktop"));
    const p = ok(await open("r3", "phone"));
    d.ws.close(1000);
    await settle();
    expect(p.got).toEqual(["online", "offline"]);
    ok(await open("r3", "desktop"));
    await settle();
    expect(p.got).toEqual(["online", "offline", "online"]);
  });

  it("another account cannot take the channel", async () => {
    ok(await open("r4", "desktop", "u1"));
    expect((await open("r4", "desktop", "u2")).status).toBe(403);
  });

  it("forget closes everyone with 4003 and phones then get 404", async () => {
    const d = ok(await open("r5", "desktop"));
    const p = ok(await open("r5", "phone"));
    const no = await relay("r5").fetch("http://do/forget", {
      method: "POST",
      headers: { "x-sub": "u2" },
    });
    expect(no.status).toBe(403);
    const r = await relay("r5").fetch("http://do/forget", {
      method: "POST",
      headers: { "x-sub": "u1" },
    });
    expect(r.status).toBe(204);
    await settle();
    expect(d.closed()).toBe(4003);
    expect(p.closed()).toBe(4003);
    expect((await open("r5", "phone")).status).toBe(404);
  });

  it("registering claims the channel before any desktop socket", async () => {
    const reg = (sub: string) =>
      relay("r7").fetch("http://do/register", { method: "POST", headers: { "x-sub": sub } });
    expect((await reg("u1")).status).toBe(204);
    // Registering again is fine; another account can't take it.
    expect((await reg("u1")).status).toBe(204);
    expect((await reg("u2")).status).toBe(403);
    // A phone scanning right away finds the channel, the desktop just isn't there yet.
    const p = ok(await open("r7", "phone"));
    await settle();
    expect(p.got).toEqual(["offline"]);
  });

  it("a sixth phone is refused 429", async () => {
    ok(await open("r6", "desktop"));
    for (let i = 0; i < 5; i++) ok(await open("r6", "phone"));
    expect((await open("r6", "phone")).status).toBe(429);
  });

  it("routes check the channel id and the desktop's token", async () => {
    const BASE = "http://127.0.0.1:8787";
    const up = { headers: { Upgrade: "websocket" } };
    expect((await SELF.fetch(`${BASE}/v1/relay/phone?channel=nothex`, up)).status).toBe(400);
    const ch = "0123456789abcdef0123456789abcdef";
    expect((await SELF.fetch(`${BASE}/v1/relay/desktop?channel=${ch}`, up)).status).toBe(401);
    const post = { method: "POST" };
    expect((await SELF.fetch(`${BASE}/v1/relay/register?channel=${ch}`, post)).status).toBe(401);
    expect((await SELF.fetch(`${BASE}/v1/relay/phone?channel=${ch}`, up)).status).toBe(404);
    // A plain request tells a phone whether its channel still exists (browsers hide handshake errors).
    expect((await SELF.fetch(`${BASE}/v1/relay/phone?channel=${ch}`)).status).toBe(404);
    ok(await open(ch, "desktop"));
    expect((await SELF.fetch(`${BASE}/v1/relay/phone?channel=${ch}`)).status).toBe(426);
  });
});
