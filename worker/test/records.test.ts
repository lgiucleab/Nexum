/**
 * Records core of `UserSync`: push, pull, rotate, state and wipe. Ported
 * from the pgTAP scenarios that used to test the Postgres functions (same
 * scenario names), plus the storage cap and concurrent pushes.
 */
import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { QUOTA_BYTES } from "../src/user";

const NIL = "00000000-0000-0000-0000-000000000000";

/** The Durable Object of user `name`. */
const user = (name: string) => env.USER.get(env.USER.idFromName(name));

/** Calls `fn` on `name`'s object; returns status and parsed body (null when empty). */
async function call(name: string, fn: string, args: unknown = {}) {
  const r = await user(name).call(fn, args);
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : null };
}

/** A record on the wire. */
const rec = (id: string, epoch: number, updated_at: number, deleted: boolean, sealed: string) => ({
  id,
  epoch,
  updated_at,
  deleted,
  sealed,
});

/** Rotates `name` to `epoch` with no device handouts. */
const rotate = (name: string, epoch: number) =>
  call(name, "rotate", { epoch, handouts: [], recovery: { device: NIL, epoch } });

const id = (n: number) => `10000000-0000-0000-0000-${String(n).padStart(12, "0")}`;

describe("records", () => {
  it("old_epoch_write_refused", async () => {
    expect((await rotate("old_epoch", 1)).status).toBe(200);
    expect((await rotate("old_epoch", 2)).status).toBe(200);
    const r = await call("old_epoch", "push", {
      generation: 0,
      records: [
        rec(id(1), 1, 10, false, "b2xk"),
        rec(id(2), 2, 10, false, "bmV3"),
        rec(id(12), 3, 10, false, "ZnV0"),
      ],
    });
    expect(r.body.accepted).toEqual([id(2)]);
    expect((await call("old_epoch", "pull", { after: 0, lim: 500 })).body.records).toHaveLength(1);
  });

  it("deleted_id_cannot_return", async () => {
    await rotate("deleted", 1);
    const a = await call("deleted", "push", {
      generation: 0,
      records: [rec(id(3), 1, 10, true, "bQ==")],
    });
    expect(a.body.accepted).toEqual([id(3)]);
    const b = await call("deleted", "push", {
      generation: 0,
      records: [rec(id(3), 1, 20, false, "cg==")],
    });
    expect(b.body.accepted).toEqual([]);
    const [row] = (await call("deleted", "pull", { after: 0, lim: 500 })).body.records;
    expect(row.deleted).toBe(true);
    expect(row.updated_at).toBe(10);
  });

  it("older_updated_at_is_noop", async () => {
    await rotate("older", 1);
    await call("older", "push", { generation: 0, records: [rec(id(4), 1, 20, false, "bmV3ZXI=")] });
    const r = await call("older", "push", {
      generation: 0,
      records: [rec(id(4), 1, 10, false, "b2xkZXI=")],
    });
    expect(r.body.accepted).toEqual([]);
    expect((await call("older", "pull", { after: 0, lim: 500 })).body.records[0].sealed).toBe(
      "bmV3ZXI=",
    );
  });

  it("same_updated_at_is_idempotent", async () => {
    await rotate("same", 1);
    const a = await call("same", "push", {
      generation: 0,
      records: [rec(id(5), 1, 20, false, "cw==")],
    });
    expect(a.body.accepted).toEqual([id(5)]);
    const before = (await call("same", "pull", { after: 0, lim: 500 })).body.cursor;
    const b = await call("same", "push", {
      generation: 0,
      records: [rec(id(5), 1, 20, false, "cw==")],
    });
    expect(b.body.accepted).toEqual([id(5)]);
    expect((await call("same", "pull", { after: 0, lim: 500 })).body.cursor).toBe(before);
  });

  it("rotate_must_be_next_epoch", async () => {
    expect((await rotate("rotate", 2)).status).toBe(409);
    const dev = "30000000-0000-0000-0000-000000000001";
    const ok = await call("rotate", "rotate", {
      epoch: 1,
      handouts: [{ device: dev, epoch: 1 }],
      recovery: { device: NIL, epoch: 1 },
    });
    expect(ok.status).toBe(200);
    expect((await rotate("rotate", 1)).status).toBe(409);
    const bad = await call("rotate", "rotate", {
      epoch: 2,
      handouts: [{ device: dev, epoch: 1 }],
      recovery: { device: NIL, epoch: 2 },
    });
    expect(bad.status).toBe(400);
    expect((await call("rotate", "state")).body.current_epoch).toBe(1);
  });

  it("duplicate_handouts_are_invalid (rotate)", async () => {
    const dev = "30000000-0000-0000-0000-000000000002";
    const r = await call("dupes", "rotate", {
      epoch: 1,
      handouts: [
        { device: dev, epoch: 1 },
        { device: dev, epoch: 1 },
      ],
      recovery: { device: NIL, epoch: 1 },
    });
    expect(r.status).toBe(400);
    expect((await call("dupes", "state")).body.current_epoch).toBe(0);
  });

  it("wipe_bumps_generation (records part)", async () => {
    await rotate("wipe", 1);
    await call("wipe", "push", { generation: 0, records: [rec(id(6), 1, 1, false, "eA==")] });
    expect((await call("wipe", "wipe")).status).toBe(200);
    expect((await call("wipe", "state")).body).toEqual({ generation: 1, current_epoch: 1 });
    expect((await call("wipe", "pull", { after: 0, lim: 500 })).body).toEqual({
      generation: 1,
      records: [],
      cursor: 0,
    });
  });

  it("rows_are_per_user", async () => {
    await rotate("user_a", 1);
    await call("user_a", "push", { generation: 0, records: [rec(id(7), 1, 5, false, "YQ==")] });
    expect((await call("user_b", "pull", { after: 0, lim: 500 })).body.records).toEqual([]);
    await rotate("user_b", 1);
    const b = await call("user_b", "push", {
      generation: 0,
      records: [rec(id(7), 1, 9, true, "Yg==")],
    });
    expect(b.body.accepted).toEqual([id(7)]);
    await call("user_b", "wipe");
    expect((await call("user_a", "pull", { after: 0, lim: 500 })).body.records[0].sealed).toBe(
      "YQ==",
    );
  });

  it("pull_pages_by_seq", async () => {
    await rotate("pages", 1);
    const long = btoa("x".repeat(100));
    await call("pages", "push", {
      generation: 0,
      records: [1, 2, 3].map((i) => rec(id(100 + i), 1, i, false, long)),
    });
    const p1 = (await call("pages", "pull", { after: 0, lim: 2 })).body;
    expect(p1.records).toHaveLength(2);
    expect((await call("pages", "pull", { after: p1.cursor, lim: 2 })).body.records).toHaveLength(
      1,
    );
    expect(p1.records[0].sealed).not.toContain("\n");
  });

  it("push over 200 records is 400", async () => {
    await rotate("many", 1);
    const records = Array.from({ length: 201 }, (_, i) => rec(id(1000 + i), 1, 1, false, "eA=="));
    expect((await call("many", "push", { generation: 0, records })).status).toBe(400);
  });

  it("push_after_wipe_with_old_generation_is_refused", async () => {
    await rotate("stale", 1);
    await call("stale", "push", { generation: 0, records: [rec(id(10), 1, 1, true, "bQ==")] });
    await call("stale", "wipe");
    const r = await call("stale", "push", {
      generation: 0,
      records: [rec(id(10), 1, 2, false, "cw==")],
    });
    expect(r.status).toBe(410);
    expect((await call("stale", "pull", { after: 0, lim: 500 })).body.records).toEqual([]);
    const ok = await call("stale", "push", {
      generation: 1,
      records: [rec(id(10), 1, 3, false, "Zg==")],
    });
    expect(ok.body.accepted).toEqual([id(10)]);
  });

  it("push past the storage cap is 400 storage quota and writes nothing", async () => {
    await rotate("quota", 1);
    await call("quota", "push", { generation: 0, records: [rec(id(20), 1, 1, false, "eA==")] });
    await runInDurableObject(user("quota"), (_o, state) => {
      state.storage.sql.exec("UPDATE state SET bytes = ?", QUOTA_BYTES - 1);
    });
    const r = await call("quota", "push", {
      generation: 0,
      records: [rec(id(21), 1, 1, false, "eA=="), rec(id(22), 1, 1, false, "eQ==")],
    });
    expect(r.status).toBe(400);
    expect(r.body.message).toBe("storage quota");
    expect((await call("quota", "pull", { after: 0, lim: 500 })).body.records).toHaveLength(1);
  });

  it("two concurrent pushes both land in seq order", async () => {
    await rotate("race", 1);
    const [a, b] = await Promise.all([
      call("race", "push", { generation: 0, records: [rec(id(30), 1, 1, false, "YQ==")] }),
      call("race", "push", { generation: 0, records: [rec(id(31), 1, 1, false, "Yg==")] }),
    ]);
    expect([...a.body.accepted, ...b.body.accepted].sort()).toEqual([id(30), id(31)]);
    const page = (await call("race", "pull", { after: 0, lim: 500 })).body;
    expect(page.records).toHaveLength(2);
    const first = (await call("race", "pull", { after: 0, lim: 1 })).body.cursor;
    expect(page.cursor).toBeGreaterThan(first);
  });

  it("unknown function is 404", async () => {
    expect((await call("nobody", "drop_tables")).status).toBe(404);
  });
});
