/**
 * `UserSync`: one Durable Object per signed-in user, holding that user's
 * synced data in its own SQLite. It ports the rules of the old Postgres
 * functions (`sync_*`): epochs, last-writer-wins, final deletion, the
 * trust-list compare-and-swap and the pairing states. The server is dumb
 * storage: it never sees keys or plaintext, and clients verify everything
 * that matters for trust.
 *
 * A Durable Object runs one request at a time, and every method runs inside
 * one synchronous transaction, so one user's writes never interleave (the
 * job the Postgres advisory lock used to do).
 */
import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env";
import { HttpError, fromB64, int, invalid, obj, toB64, uuid } from "./errors";

/** Most records one push may carry. */
export const PUSH_MAX = 200;
/** Most records one pull page returns. */
export const PULL_MAX = 500;
/** Sealed bytes one user may store, so nobody fills the account's free 5 GB. */
export const QUOTA_BYTES = 100 * 1024 * 1024;
/** The recovery entry's device id. */
const NIL = "00000000-0000-0000-0000-000000000000";

/** Tables, created on first use (same shape as the Postgres ones minus `user_id`). */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  generation INTEGER NOT NULL DEFAULT 0,
  current_epoch INTEGER NOT NULL DEFAULT 0,
  seq INTEGER NOT NULL DEFAULT 0,
  bytes INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO state (id) VALUES (1);
CREATE TABLE IF NOT EXISTS records (
  id TEXT PRIMARY KEY,
  epoch INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted INTEGER NOT NULL,
  sealed BLOB NOT NULL,
  seq INTEGER NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS trust (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL, list TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL,
  device TEXT NOT NULL,
  commitment TEXT NOT NULL,
  approver TEXT,
  approver_nonce TEXT,
  revealed_nonce TEXT,
  state TEXT NOT NULL DEFAULT 'pending',
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS device_keys (
  device_id TEXT NOT NULL,
  epoch INTEGER NOT NULL,
  handout TEXT NOT NULL,
  PRIMARY KEY (device_id, epoch)
);
CREATE TABLE IF NOT EXISTS recovery (id INTEGER PRIMARY KEY CHECK (id = 1), public_key TEXT NOT NULL);
`;

/** The counters row. */
type State = { generation: number; current_epoch: number; seq: number; bytes: number };

/** A server function: synchronous, run inside one transaction. */
type Method = (this: UserSync, args: Record<string, unknown>) => unknown;

/** The user's sync storage. */
export class UserSync extends DurableObject<Env> {
  /** This object's SQLite. */
  private readonly sql: SqlStorage;

  /** Creates the tables before the first request is served. */
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    ctx.blockConcurrencyWhile(async () => {
      this.sql.exec(SCHEMA);
    });
  }

  /**
   * Runs server function `fn` with `args` and answers like the old PostgREST
   * call did: 200 with the JSON result (empty body for none), or the
   * function's refusal status with `{message}`.
   */
  async call(fn: string, args: unknown): Promise<Response> {
    const method = Object.hasOwn(METHODS, fn) ? METHODS[fn] : undefined;
    if (!method) return Response.json({ message: "no such function" }, { status: 404 });
    try {
      const a = args === undefined || args === null ? {} : obj(args, "arguments");
      const out = this.ctx.storage.transactionSync(() => method.call(this, a));
      return out === undefined ? new Response(null, { status: 200 }) : Response.json(out);
    } catch (e) {
      if (e instanceof HttpError)
        return Response.json({ message: e.message }, { status: e.status });
      throw e;
    }
  }

  /** The counters row. */
  state(): State {
    return this.sql.exec<State>("SELECT generation, current_epoch, seq, bytes FROM state").one();
  }

  /** Runs `query` with `params` (a shorthand for `sql.exec`). */
  run(query: string, ...params: SqlStorageValue[]) {
    return this.sql.exec(query, ...params);
  }
}

/** Upserts up to 200 records; see the rules on each check below. */
function push(this: UserSync, a: Record<string, unknown>) {
  const records = a.records;
  if (!Array.isArray(records) || records.length > PUSH_MAX)
    throw invalid("push takes an array of at most 200 records");
  const st = this.state();
  // A wipe since the client last looked: nothing written, a stale device must never re-upload.
  if (int(a.generation, "generation") !== st.generation)
    throw new HttpError(410, `synced data was wiped (generation ${st.generation})`);
  const rows = records.map((r, i) => {
    const o = obj(r, `records[${i}]`);
    if (typeof o.deleted !== "boolean") throw invalid(`records[${i}].deleted must be a boolean`);
    return {
      id: uuid(o.id, `records[${i}].id`),
      epoch: int(o.epoch, `records[${i}].epoch`),
      updated_at: int(o.updated_at, `records[${i}].updated_at`),
      deleted: o.deleted,
      sealed: fromB64(o.sealed, `records[${i}].sealed`),
    };
  });
  const incoming = rows.reduce((n, r) => n + r.sealed.length, 0);
  if (st.bytes + incoming > QUOTA_BYTES) throw invalid("storage quota");
  let { seq, bytes } = st;
  const accepted: string[] = [];
  for (const r of rows) {
    // Only the current epoch may write: a removed device lacks the new key.
    if (r.epoch !== st.current_epoch) continue;
    const prev = this.run(
      "SELECT updated_at, deleted, length(sealed) AS size FROM records WHERE id = ?",
      r.id,
    ).toArray()[0] as { updated_at: number; deleted: number; size: number } | undefined;
    if (prev) {
      // Deletion is final, and an older write loses.
      if ((prev.deleted && !r.deleted) || r.updated_at < prev.updated_at) continue;
      // An equal updated_at is the same write repeated: accepted, nothing changes.
      if (r.updated_at > prev.updated_at) {
        seq += 1;
        bytes += r.sealed.length - prev.size;
        this.run(
          "UPDATE records SET epoch = ?, updated_at = ?, deleted = ?, sealed = ?, seq = ? WHERE id = ?",
          r.epoch,
          r.updated_at,
          r.deleted ? 1 : 0,
          r.sealed.buffer as ArrayBuffer,
          seq,
          r.id,
        );
      }
    } else {
      seq += 1;
      bytes += r.sealed.length;
      this.run(
        "INSERT INTO records (id, epoch, updated_at, deleted, sealed, seq) VALUES (?, ?, ?, ?, ?, ?)",
        r.id,
        r.epoch,
        r.updated_at,
        r.deleted ? 1 : 0,
        r.sealed.buffer as ArrayBuffer,
        seq,
      );
    }
    accepted.push(r.id);
  }
  this.run("UPDATE state SET seq = ?, bytes = ?", seq, bytes);
  return { now: Date.now(), accepted };
}

/** Records with seq > after, oldest first, at most min(lim, 500). */
function pull(this: UserSync, a: Record<string, unknown>) {
  const after = int(a.after, "after");
  const lim = Math.min(Math.max(int(a.lim, "lim"), 0), PULL_MAX);
  const rows = this.run(
    "SELECT id, epoch, updated_at, deleted, sealed, seq FROM records WHERE seq > ? ORDER BY seq LIMIT ?",
    after,
    lim,
  ).toArray() as {
    id: string;
    epoch: number;
    updated_at: number;
    deleted: number;
    sealed: ArrayBuffer;
    seq: number;
  }[];
  return {
    generation: this.state().generation,
    records: rows.map((r) => ({
      id: r.id,
      epoch: r.epoch,
      updated_at: r.updated_at,
      deleted: r.deleted === 1,
      sealed: toB64(r.sealed),
    })),
    cursor: rows.length ? rows[rows.length - 1].seq : after,
  };
}

/** Checks a handout list: objects carrying `epoch`, one per device. */
function handoutList(v: unknown, epoch: number): { device: string; json: string }[] {
  if (!Array.isArray(v)) throw invalid("handouts must match the epoch, one per device");
  const seen = new Set<string>();
  return v.map((h) => {
    const o = obj(h, "handout");
    const device = uuid(o.device, "handout.device");
    if (o.epoch !== epoch || device === NIL || seen.has(device))
      throw invalid("handouts must match the epoch, one per device");
    seen.add(device);
    return { device, json: JSON.stringify(h) };
  });
}

/** Starts `epoch` (must be current + 1) with its handouts and the recovery handout. */
function rotate(this: UserSync, a: Record<string, unknown>) {
  const epoch = int(a.epoch, "epoch");
  const cur = this.state().current_epoch;
  if (epoch !== cur + 1) throw new HttpError(409, `epoch ${epoch} is not ${cur} + 1`);
  const list = handoutList(a.handouts, epoch);
  const rec = obj(a.recovery, "recovery");
  if (rec.epoch !== epoch || uuid(rec.device, "recovery.device") !== NIL)
    throw invalid("handouts must match the epoch, one per device");
  for (const h of [...list, { device: NIL, json: JSON.stringify(rec) }])
    this.run(
      "INSERT INTO device_keys (device_id, epoch, handout) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET handout = excluded.handout",
      h.device,
      epoch,
      h.json,
    );
  this.run("UPDATE state SET current_epoch = ?", epoch);
}

/** `{generation, current_epoch}`; zeros before the first write. */
function state(this: UserSync) {
  const s = this.state();
  return { generation: s.generation, current_epoch: s.current_epoch };
}

/** Deletes everything of the user and bumps the generation (the epoch stays). */
function wipe(this: UserSync) {
  for (const t of ["records", "trust", "devices", "device_keys", "recovery"])
    this.run(`DELETE FROM ${t}`);
  this.run("UPDATE state SET generation = generation + 1, bytes = 0");
}

/** The server functions by wire name (the old `sync_` name without the prefix). */
const METHODS: Record<string, Method> = { push, pull, rotate, state, wipe };
