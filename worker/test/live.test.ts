/**
 * Live "pull now" pings: hibernated WebSockets on the user's Durable Object.
 * Writes send "pull" to every socket, reads send nothing, "ping" is answered
 * "pong" without waking the object, and sockets whose token expired are
 * closed (4001) instead of pinged.
 */
import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import type { UserSync } from "../src/user";
import { describe, expect, it } from "vitest";

const NIL = "00000000-0000-0000-0000-000000000000";

/** User `name`'s object. */
const user = (name: string) => env.USER.get(env.USER.idFromName(name));

/** Opens a socket to `name`'s object with token expiry `exp` (unix s). */
async function connect(name: string, exp = Math.floor(Date.now() / 1000) + 600) {
  const r = await user(name).fetch("http://do/live", {
    headers: { Upgrade: "websocket", "x-token-exp": String(exp) },
  });
  expect(r.status).toBe(101);
  const ws = r.webSocket!;
  const got: string[] = [];
  let closed: number | null = null;
  ws.addEventListener("message", (e) => got.push(String(e.data)));
  ws.addEventListener("close", (e) => (closed = e.code));
  ws.accept();
  return { ws, got, closed: () => closed };
}

/** Lets queued socket events arrive. */
const settle = () => new Promise((r) => setTimeout(r, 50));

describe("live pings", () => {
  it("a write pings every connected socket", async () => {
    const a = await connect("live1");
    const b = await connect("live1");
    await user("live1").call("trust_put", {
      expected_version: 0,
      list: { entries: [], version: 2 },
    });
    await settle();
    expect(a.got).toEqual(["pull"]);
    expect(b.got).toEqual(["pull"]);
  });

  it("a read sends nothing", async () => {
    const a = await connect("live2");
    await user("live2").call("pull", { after: 0, lim: 10 });
    await user("live2").call("devices", {});
    await settle();
    expect(a.got).toEqual([]);
  });

  it("a push that changes nothing sends nothing", async () => {
    const a = await connect("live3");
    // Epoch 0, record at epoch 1: refused, nothing written.
    const rec = {
      id: "10000000-0000-0000-0000-000000000001",
      epoch: 1,
      updated_at: 1,
      deleted: false,
      sealed: "eA==",
    };
    await user("live3").call("push", { generation: 0, records: [rec] });
    await settle();
    expect(a.got).toEqual([]);
    await user("live3").call("rotate", {
      epoch: 1,
      handouts: [],
      recovery: { device: NIL, epoch: 1 },
    });
    await settle();
    expect(a.got).toEqual(["pull"]);
  });

  it("ping gets pong", async () => {
    const a = await connect("live4");
    a.ws.send("ping");
    await settle();
    expect(a.got).toEqual(["pong"]);
  });

  it("an expired socket is closed with 4001 instead of pinged", async () => {
    const old = await connect("live5", Math.floor(Date.now() / 1000) - 1);
    const fresh = await connect("live5");
    await user("live5").call("wipe", {});
    await settle();
    expect(old.got).toEqual([]);
    expect(old.closed()).toBe(4001);
    expect(fresh.got).toEqual(["pull"]);
  });

  it("a write still succeeds when a socket throws on send", async () => {
    const stub = user("live7");
    const r = await runInDurableObject(stub, async (inst: UserSync, state) => {
      const dead = {
        deserializeAttachment: () => ({ exp: Math.floor(Date.now() / 1000) + 600 }),
        send() {
          throw new Error("socket closed");
        },
      } as unknown as WebSocket;
      state.getWebSockets = () => [dead];
      return inst.call("wipe", {});
    });
    expect(r.status).toBe(200);
  });

  it("a request that isn't a WebSocket upgrade is 426", async () => {
    expect((await user("live6").fetch("http://do/live")).status).toBe(426);
  });
});
