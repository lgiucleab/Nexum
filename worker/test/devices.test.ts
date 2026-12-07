/**
 * Trust list, pairing, device removal, handouts and recovery in `UserSync`,
 * ported from the old pgTAP scenarios (same names). Dropped from that file
 * because they only checked Postgres itself: direct table writes, `anon`
 * calls, the internal `sync_lock`, a token without `sub` (the Worker routes
 * by `sub`, so there is no such call) and the Realtime publication.
 */
import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { QUOTA_BYTES } from "../src/user";
import { describe, expect, it } from "vitest";

const NIL = "00000000-0000-0000-0000-000000000000";
const DEV = "20000000-0000-0000-0000-000000000009";

/** Calls `fn` on user `name`'s object; returns status and parsed body. */
async function call(name: string, fn: string, args: unknown = {}) {
  const r = await env.USER.get(env.USER.idFromName(name)).call(fn, args);
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : null };
}

/** A device's public keys on the wire. */
const pub = (id: string) => ({ id, kem: "aw==", sign: "cw==" });

describe("trust list", () => {
  it("trust_put_is_compare_and_swap", async () => {
    expect(
      (await call("trust", "trust_put", { expected_version: 0, list: { entries: [], version: 2 } }))
        .status,
    ).toBe(200);
    const stale = await call("trust", "trust_put", {
      expected_version: 0,
      list: { entries: [], version: 2 },
    });
    expect(stale.status).toBe(409);
    expect(stale.body.message).toBe("trust list is at version 2");
    const same = await call("trust", "trust_put", {
      expected_version: 2,
      list: { entries: [], version: 2 },
    });
    expect(same.status).toBe(400);
    expect(same.body.message).toBe("trust list must grow");
    expect(
      (await call("trust", "trust_put", { expected_version: 2, list: { entries: [], version: 3 } }))
        .status,
    ).toBe(200);
    expect((await call("trust", "trust_get")).body.version).toBe(3);
  });

  it("trust_get is null before the first put", async () => {
    expect((await call("fresh", "trust_get")).body).toBeNull();
  });
});

describe("pairing", () => {
  it("device_pairing_flow", async () => {
    const req = (
      await call("pairing", "device_request", { device: pub(DEV), commitment: "Y29tbWl0" })
    ).body;
    expect((await call("pairing", "devices")).body[0].state).toBe("pending");
    const early = await call("pairing", "device_approve", {
      request: req,
      handouts: [{ device: DEV, epoch: 1 }],
    });
    expect(early.status).toBe(409);
    expect(
      (await call("pairing", "device_answer", { request: req, approver: "YXBw", nonce: "bjE=" }))
        .status,
    ).toBe(200);
    expect((await call("pairing", "device_reveal", { request: req, nonce: "bjI=" })).status).toBe(
      200,
    );
    const [shown] = (await call("pairing", "devices")).body;
    expect(typeof shown.created_at).toBe("number");
    delete shown.created_at;
    expect(shown).toEqual({
      id: req,
      device: pub(DEV),
      commitment: "Y29tbWl0",
      approver: "YXBw",
      approver_nonce: "bjE=",
      revealed_nonce: "bjI=",
      state: "revealed",
    });
    const wrong = await call("pairing", "device_approve", {
      request: req,
      handouts: [{ device: "20000000-0000-0000-0000-0000000000ff", epoch: 1 }],
    });
    expect(wrong.status).toBe(400);
    expect(
      (
        await call("pairing", "device_approve", {
          request: req,
          handouts: [{ device: DEV, epoch: 1 }],
        })
      ).status,
    ).toBe(200);
    // Approving again is a no-op.
    expect(
      (
        await call("pairing", "device_approve", {
          request: req,
          handouts: [{ device: DEV, epoch: 1 }],
        })
      ).status,
    ).toBe(200);
    expect((await call("pairing", "handouts", { device: DEV })).body).toHaveLength(1);
    expect((await call("pairing", "device_reject", { request: req })).status).toBe(409);
    expect((await call("pairing", "device_remove", { device: DEV })).status).toBe(200);
    expect((await call("pairing", "devices")).body).toEqual([]);
    expect((await call("pairing", "handouts", { device: DEV })).body).toEqual([]);
  });

  it("missing_request_is_conflict", async () => {
    const r = "40000000-0000-0000-0000-000000000001";
    expect(
      (await call("missing", "device_answer", { request: r, approver: "YQ==", nonce: "bg==" }))
        .status,
    ).toBe(409);
    expect((await call("missing", "device_reveal", { request: r, nonce: "bg==" })).status).toBe(
      409,
    );
    expect((await call("missing", "device_reject", { request: r })).status).toBe(409);
    expect((await call("missing", "device_approve", { request: r, handouts: [] })).status).toBe(
      409,
    );
  });

  it("duplicate_handouts_are_invalid (approve)", async () => {
    const dev = "20000000-0000-0000-0000-000000000010";
    const req = (await call("dupes2", "device_request", { device: pub(dev), commitment: "Yw==" }))
      .body;
    await call("dupes2", "device_answer", { request: req, approver: "YQ==", nonce: "bjE=" });
    await call("dupes2", "device_reveal", { request: req, nonce: "bjI=" });
    const r = await call("dupes2", "device_approve", {
      request: req,
      handouts: [
        { device: dev, epoch: 1 },
        { device: dev, epoch: 1 },
      ],
    });
    expect(r.status).toBe(400);
  });

  it("a pending request can be rejected", async () => {
    const req = (await call("reject", "device_request", { device: pub(DEV), commitment: "Yw==" }))
      .body;
    expect((await call("reject", "device_reject", { request: req })).status).toBe(200);
    expect((await call("reject", "devices")).body[0].state).toBe("rejected");
  });

  it("the recovery entry cannot be removed", async () => {
    const r = await call("norm", "device_remove", { device: NIL });
    expect(r.status).toBe(400);
    expect(r.body.message).toBe("the recovery entry cannot be removed");
  });

  it("a malformed device is 400", async () => {
    expect(
      (await call("bad", "device_request", { device: { id: "nope" }, commitment: "Yw==" })).status,
    ).toBe(400);
  });
});

describe("handouts and recovery", () => {
  it("rotate stores device and recovery handouts", async () => {
    const dev = "30000000-0000-0000-0000-000000000001";
    await call("hand", "rotate", {
      epoch: 1,
      handouts: [{ device: dev, epoch: 1 }],
      recovery: { device: NIL, epoch: 1 },
    });
    expect((await call("hand", "handouts", { device: dev })).body).toEqual([
      { device: dev, epoch: 1 },
    ]);
    expect((await call("hand", "handouts", { device: NIL })).body[0].epoch).toBe(1);
  });

  it("recovery put and get, id must be nil", async () => {
    expect((await call("rec", "recovery_get")).body).toBeNull();
    const bad = await call("rec", "recovery_put", { public_key: pub(DEV) });
    expect(bad.status).toBe(400);
    expect(bad.body.message).toBe("recovery id must be nil");
    expect((await call("rec", "recovery_put", { public_key: pub(NIL) })).status).toBe(200);
    expect((await call("rec", "recovery_get")).body).toEqual(pub(NIL));
  });

  it("wipe_bumps_generation (everything else)", async () => {
    await call("wipe2", "rotate", { epoch: 1, handouts: [], recovery: { device: NIL, epoch: 1 } });
    await call("wipe2", "trust_put", { expected_version: 0, list: { entries: [], version: 2 } });
    await call("wipe2", "recovery_put", { public_key: pub(NIL) });
    await call("wipe2", "device_request", {
      device: pub("20000000-0000-0000-0000-000000000006"),
      commitment: "Yw==",
    });
    await call("wipe2", "wipe");
    expect((await call("wipe2", "trust_get")).body).toBeNull();
    expect((await call("wipe2", "recovery_get")).body).toBeNull();
    expect((await call("wipe2", "devices")).body).toEqual([]);
    expect((await call("wipe2", "handouts", { device: NIL })).body).toEqual([]);
  });
});

describe("size limits outside the record quota", () => {
  const user = (name: string) => env.USER.get(env.USER.idFromName(name));

  it("an oversized argument is refused before anything is stored", async () => {
    const big = { ...pub(DEV), pad: "x".repeat(70 * 1024) };
    const r = await call("big", "device_request", { device: big, commitment: "Y29tbWl0" });
    expect(r.status).toBe(400);
    expect(r.body.message).toBe("arguments too large");
    expect((await call("big", "devices")).body).toHaveLength(0);
  });

  it("open pairing requests are capped", async () => {
    for (let i = 0; i < 20; i++)
      expect(
        (await call("many", "device_request", { device: pub(DEV), commitment: "Y29tbWl0" })).status,
      ).toBe(200);
    const r = await call("many", "device_request", { device: pub(DEV), commitment: "Y29tbWl0" });
    expect(r.status).toBe(400);
    expect(r.body.message).toBe("too many pairing requests");
  });

  it("trust lists, requests and recovery count against the storage quota", async () => {
    await runInDurableObject(user("full"), async (_o, state) => {
      state.storage.sql.exec("UPDATE state SET bytes = ?", QUOTA_BYTES - 10);
    });
    const r = await call("full", "trust_put", {
      expected_version: 0,
      list: { entries: [], version: 1 },
    });
    expect(r.status).toBe(400);
    expect(r.body.message).toBe("storage quota");
    expect((await call("full", "trust_get")).body).toBeNull();
  });
});
