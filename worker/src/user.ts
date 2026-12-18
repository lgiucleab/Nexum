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
import { HttpError, fromB64, int, invalid, obj, str, toB64, uuid } from "./errors";

/** Most records one push may carry. */
export const PUSH_MAX = 200;
/** Most records one pull page returns. */
export const PULL_MAX = 500;
/** Bytes one user may store (records, keys, lists, requests), so nobody fills the account's free 5 GB. */
export const QUOTA_BYTES = 100 * 1024 * 1024;
/** Largest JSON argument for anything but push (whose records the quota covers). */
const ARGS_MAX = 64 * 1024;
/** Most pairing requests that are neither approved nor rejected. */
const OPEN_REQUESTS_MAX = 20;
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
CREATE TABLE IF NOT EXISTS queue_claims (id TEXT PRIMARY KEY, device TEXT NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS tombstone (deleted_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS device_secrets (device_id TEXT PRIMARY KEY, hash TEXT NOT NULL);
`;

/** Message of the 401 a deleted account gets. */
const DELETED = "account deleted";
/** The refusal for a write from a device that isn't (or is no longer) enrolled. */
const NOT_ENROLLED = "device not enrolled";
/**
 * Calls that change synced state: they need an enrolled device, so a removed
 * device, or a sign-in that never joined, can't wipe, rotate or delete.
 * Reads and the pairing steps of a joining device stay open.
 */
const DEVICE_BOUND = new Set([
  "push",
  "rotate",
  "wipe",
  "trust_put",
  "device_answer",
  "device_approve",
  "device_reject",
  "device_remove",
  "recovery_put",
  "queue_claim",
]);
/** Hybrid key and signature sizes; the server checks only the Ed25519 tail. */
const SIGN_PUBLIC_LEN = 1952 + 32;
const SIGNATURE_LEN = 3309 + 64;

/** A device's credentials from the request headers. */
export type DeviceCred = { id: string; key: string };

/** Hex SHA-256 of `text`'s UTF-8 bytes. */
async function sha256Hex(text: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Whether `sig` (a hybrid signature, base64) signs `text` under `signPublic`
 * (a hybrid public key, base64), checking the Ed25519 halves only: the
 * Worker has no ML-DSA, and Ed25519 alone can't be forged today.
 */
async function edVerify(signPublic: unknown, sig: unknown, text: string): Promise<boolean> {
  try {
    if (typeof signPublic !== "string" || typeof sig !== "string") return false;
    const pk = fromB64(signPublic, "key");
    const s = fromB64(sig, "signature");
    if (pk.length !== SIGN_PUBLIC_LEN || s.length !== SIGNATURE_LEN) return false;
    const key = await crypto.subtle.importKey("raw", pk.slice(1952), { name: "Ed25519" }, false, [
      "verify",
    ]);
    return await crypto.subtle.verify(
      "Ed25519",
      key,
      s.slice(3309),
      new TextEncoder().encode(text),
    );
  } catch {
    return false;
  }
}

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
    // Heartbeats are answered by the runtime without waking the object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  /**
   * Accepts a ping socket. The Worker has already verified the token and
   * passes its expiry in `x-token-exp` (unix seconds).
   */
  async fetch(req: Request): Promise<Response> {
    if (this.deleted()) return Response.json({ message: DELETED }, { status: 401 });
    if (req.headers.get("Upgrade")?.toLowerCase() !== "websocket")
      return new Response("expected a WebSocket upgrade", { status: 426 });
    const exp = Number(req.headers.get("x-token-exp"));
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ exp });
    return new Response(null, { status: 101, webSocket: client });
  }

  /** Any message other than the auto-answered "ping" from an expired token closes it. */
  async webSocketMessage(ws: WebSocket) {
    closeIfExpired(ws);
  }

  /**
   * Sends "pull" to every socket; expired ones are closed instead. Runs after
   * the write committed, so a socket that died in the meantime must not turn
   * that success into a 500 (the client reconnects and pulls anyway).
   */
  ping() {
    for (const ws of this.ctx.getWebSockets()) {
      try {
        if (!closeIfExpired(ws)) ws.send("pull");
      } catch {
        // Dead socket: nothing to tell it.
      }
    }
  }

  /** Completes the close handshake when a client closes its socket. */
  async webSocketClose(ws: WebSocket) {
    try {
      ws.close();
    } catch {
      // Already closed.
    }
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
      this.refuseIfDeleted();
      const a = args === undefined || args === null ? {} : obj(args, "arguments");
      if (fn !== "push" && JSON.stringify(a).length > ARGS_MAX)
        throw invalid("arguments too large");
      const out = this.ctx.storage.transactionSync(() => method.call(this, a));
      if (
        WRITES.has(fn) &&
        !(fn === "push" && (out as { accepted: string[] }).accepted.length === 0)
      )
        this.ping();
      return out === undefined ? new Response(null, { status: 200 }) : Response.json(out);
    } catch (e) {
      if (e instanceof HttpError)
        return Response.json({ message: e.message }, { status: e.status });
      throw e;
    }
  }

  /**
   * `call` for a request from the Worker: writes need an enrolled device
   * (`device`), and `device_enroll` checks the device's own signature first.
   * `call` itself stays unchecked for the object's own tests.
   */
  async callAs(fn: string, args: unknown, device: DeviceCred | null): Promise<Response> {
    try {
      this.refuseIfDeleted();
      if (fn === "device_enroll") {
        await this.enroll(obj(args ?? {}, "arguments"));
        return new Response(null, { status: 200 });
      }
      if (DEVICE_BOUND.has(fn) && !(await this.mayWrite(fn, args, device)))
        throw new HttpError(403, NOT_ENROLLED);
    } catch (e) {
      if (e instanceof HttpError)
        return Response.json({ message: e.message }, { status: e.status });
      throw e;
    }
    return this.call(fn, args);
  }

  /** The stored trust list's entries, or null when there is none. */
  private trustEntries(): Record<string, unknown>[] | null {
    const row = this.sql.exec("SELECT list FROM trust").toArray()[0] as
      { list: string } | undefined;
    if (!row) return null;
    const entries = (JSON.parse(row.list) as { entries?: unknown }).entries;
    return Array.isArray(entries) ? (entries as Record<string, unknown>[]) : [];
  }

  /** Device `id`'s signing key if its last trust-list entry is Active, else null. */
  private activeKey(id: string): unknown {
    let key: unknown = null;
    for (const e of this.trustEntries() ?? []) {
      const d = e.device as { id?: unknown; sign?: unknown } | undefined;
      if (d?.id === id) key = e.state === "Active" ? d.sign : null;
    }
    return key;
  }

  /** Whether `fn` may run for this caller (see `DEVICE_BOUND`). */
  private async mayWrite(fn: string, args: unknown, device: DeviceCred | null): Promise<boolean> {
    if (device && this.activeKey(device.id) !== null) {
      const row = this.sql
        .exec("SELECT hash FROM device_secrets WHERE device_id = ?", device.id)
        .toArray()[0] as { hash: string } | undefined;
      if (row && row.hash === (await sha256Hex(device.key))) return true;
    }
    if (fn !== "trust_put") return false;
    // The account's first list: no device can be enrolled before it exists.
    if (this.trustEntries() === null) return true;
    // A device joining with the recovery key adds itself before it can enroll.
    const a = args as { expected_version?: unknown; recovery_proof?: unknown } | null;
    const rec = this.sql.exec("SELECT public_key FROM recovery").toArray()[0] as
      { public_key: string } | undefined;
    if (!rec || typeof a?.expected_version !== "number") return false;
    const sign = (JSON.parse(rec.public_key) as { sign?: unknown }).sign;
    return edVerify(sign, a.recovery_proof, `nexum/v1/recovery-join:${a.expected_version}`);
  }

  /**
   * Stores device `device`'s secret hash, signed with that device's own key
   * from an Active trust-list entry. Replacing it needs the same proof, so a
   * device that lost its secret can enroll again; a removed one can't.
   */
  private async enroll(a: Record<string, unknown>) {
    const device = uuid(a.device, "device");
    const hash = str(a.hash, "hash");
    if (!/^[0-9a-f]{64}$/.test(hash)) throw invalid("hash must be 64 hex digits");
    const key = this.activeKey(device);
    if (key === null || !(await edVerify(key, a.sig, `nexum/v1/enroll:${device}:${hash}`)))
      throw new HttpError(403, NOT_ENROLLED);
    this.sql.exec(
      "INSERT INTO device_secrets (device_id, hash) VALUES (?, ?) ON CONFLICT DO UPDATE SET hash = excluded.hash",
      device,
      hash,
    );
  }

  /** Whether the account was deleted (the tombstone row exists). */
  private deleted(): boolean {
    return this.sql.exec("SELECT 1 FROM tombstone").toArray().length > 0;
  }

  /** Throws the 401 every request to a deleted account gets. */
  private refuseIfDeleted() {
    if (this.deleted()) throw new HttpError(401, DELETED);
  }

  /**
   * Deletes everything this user stored, leaves a tombstone and closes live
   * sockets with 4401, so tokens that are still valid get 401 (not 410, which
   * means "wiped"). Idempotent: erasing again keeps the tombstone, so a retry
   * after a failed auth-row cleanup can finish the deletion.
   */
  async erase(): Promise<void> {
    this.ctx.storage.transactionSync(() => {
      for (const t of [
        "records",
        "trust",
        "devices",
        "device_keys",
        "recovery",
        "queue_claims",
        "state",
      ])
        this.sql.exec(`DELETE FROM ${t}`);
      if (!this.deleted())
        this.sql.exec("INSERT INTO tombstone (deleted_at) VALUES (?)", Date.now());
    });
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.close(4401, DELETED);
      } catch {
        // Already closed.
      }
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

/**
 * Counts `n` stored bytes of keys, lists or requests against the quota.
 * shortcut: replacing a row charges again without refunding the old one (a
 * slow over-count, reset by wipe); track sizes per row if users hit the cap.
 */
function charge(self: UserSync, n: number) {
  if (self.state().bytes + n > QUOTA_BYTES) throw invalid("storage quota");
  self.run("UPDATE state SET bytes = bytes + ?", n);
}

/** Closes `ws` with 4001 if its token has expired; returns whether it did. */
function closeIfExpired(ws: WebSocket): boolean {
  const { exp } = (ws.deserializeAttachment() ?? { exp: 0 }) as { exp: number };
  if (!(Date.now() / 1000 > exp)) return false;
  ws.close(4001, "token expired");
  return true;
}

/** Functions whose success other devices should hear about ("pull now"). */
const WRITES = new Set([
  "push",
  "rotate",
  "wipe",
  "trust_put",
  "device_request",
  "device_answer",
  "device_reveal",
  "device_approve",
  "device_reject",
  "device_remove",
  "recovery_put",
]);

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
  const all = [...list, { device: NIL, json: JSON.stringify(rec) }];
  charge(
    this,
    all.reduce((n, h) => n + h.json.length, 0),
  );
  for (const h of all)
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
  for (const t of ["records", "trust", "devices", "device_keys", "recovery", "device_secrets"])
    this.run(`DELETE FROM ${t}`);
  this.run("UPDATE state SET generation = generation + 1, bytes = 0");
}

/** The stored trust list, or null. */
function trust_get(this: UserSync) {
  const row = this.run("SELECT list FROM trust").toArray()[0] as { list: string } | undefined;
  return row ? JSON.parse(row.list) : null;
}

/**
 * Compare-and-swap: stores `list` only if the stored version (0 when none)
 * equals `expected_version` and the list grows. A lost race is 409.
 */
function trust_put(this: UserSync, a: Record<string, unknown>) {
  const expected = int(a.expected_version, "expected_version");
  const list = obj(a.list, "list");
  const row = this.run("SELECT version FROM trust").toArray()[0] as { version: number } | undefined;
  const cur = row?.version ?? 0;
  if (cur !== expected) throw new HttpError(409, `trust list is at version ${cur}`);
  if (typeof list.version !== "number" || list.version <= cur)
    throw invalid("trust list must grow");
  const json = JSON.stringify(list);
  charge(this, json.length);
  this.run(
    "INSERT INTO trust (id, version, list) VALUES (1, ?, ?) ON CONFLICT DO UPDATE SET version = excluded.version, list = excluded.list",
    list.version,
    json,
  );
}

/** Posts a pairing request (device = public keys, commitment base64); returns its id. */
function device_request(this: UserSync, a: Record<string, unknown>) {
  const device = obj(a.device, "device");
  const deviceId = uuid(device.id, "device.id");
  const open = this.run(
    "SELECT count(*) AS n FROM devices WHERE state NOT IN ('approved', 'rejected')",
  ).one() as { n: number };
  if (open.n >= OPEN_REQUESTS_MAX) throw invalid("too many pairing requests");
  const json = JSON.stringify(device);
  const commitment = str(a.commitment, "commitment");
  charge(this, json.length + commitment.length);
  const id = crypto.randomUUID();
  this.run(
    "INSERT INTO devices (id, device_id, device, commitment, created_at) VALUES (?, ?, ?, ?, ?)",
    id,
    deviceId,
    json,
    commitment,
    Date.now(),
  );
  return id;
}

/** Moves request `id` from state `from` to `to` with `set`, or 409 with `message`. */
function advance(
  self: UserSync,
  id: string,
  from: string,
  sets: Record<string, string>,
  message: string,
) {
  const cols = Object.keys(sets).map((k) => `${k} = ?`);
  const cur = self.run("SELECT state FROM devices WHERE id = ?", id).toArray()[0] as
    { state: string } | undefined;
  if (!cur || cur.state !== from) throw new HttpError(409, message);
  self.run(`UPDATE devices SET ${cols.join(", ")} WHERE id = ?`, ...Object.values(sets), id);
}

/** An existing device answers a pending request with its signing key and nonce. */
function device_answer(this: UserSync, a: Record<string, unknown>) {
  const sets = {
    approver: str(a.approver, "approver"),
    approver_nonce: str(a.nonce, "nonce"),
    state: "answered",
  };
  advance(
    this,
    uuid(a.request, "request"),
    "pending",
    sets,
    "pairing request is missing or not pending",
  );
}

/** The new device reveals its nonce on an answered request. */
function device_reveal(this: UserSync, a: Record<string, unknown>) {
  const sets = { revealed_nonce: str(a.nonce, "nonce"), state: "revealed" };
  advance(
    this,
    uuid(a.request, "request"),
    "answered",
    sets,
    "pairing request is missing or not answered",
  );
}

/**
 * Approves a revealed request and stores the new device's handouts (all for
 * that device, one per epoch). Approving an approved request is a no-op.
 */
function device_approve(this: UserSync, a: Record<string, unknown>) {
  const id = uuid(a.request, "request");
  const req = this.run("SELECT device_id, state FROM devices WHERE id = ?", id).toArray()[0] as
    { device_id: string; state: string } | undefined;
  if (!req) throw new HttpError(409, "no such pairing request");
  if (req.state === "approved") return;
  if (req.state !== "revealed") throw new HttpError(409, `pairing request is ${req.state}`);
  const bad = invalid("handouts must be for the requesting device, one per epoch");
  if (!Array.isArray(a.handouts)) throw bad;
  const epochs = new Set<number>();
  const rows = a.handouts.map((h) => {
    const o = obj(h, "handout");
    const epoch = int(o.epoch, "handout.epoch");
    if (uuid(o.device, "handout.device") !== req.device_id || epochs.has(epoch)) throw bad;
    epochs.add(epoch);
    return { epoch, json: JSON.stringify(h) };
  });
  charge(
    this,
    rows.reduce((n, r) => n + r.json.length, 0),
  );
  for (const r of rows)
    this.run(
      "INSERT INTO device_keys (device_id, epoch, handout) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET handout = excluded.handout",
      req.device_id,
      r.epoch,
      r.json,
    );
  this.run("UPDATE devices SET state = 'approved' WHERE id = ?", id);
}

/** Rejects a request that isn't approved. */
function device_reject(this: UserSync, a: Record<string, unknown>) {
  const id = uuid(a.request, "request");
  const n = this.run(
    "UPDATE devices SET state = 'rejected' WHERE id = ? AND state <> 'approved'",
    id,
  ).rowsWritten;
  if (n === 0) throw new HttpError(409, "pairing request is approved or missing");
}

/** Drops a device's requests and handouts (the signed trust list does the rest). */
function device_remove(this: UserSync, a: Record<string, unknown>) {
  const device = uuid(a.device, "device");
  if (device === NIL) throw invalid("the recovery entry cannot be removed");
  this.run("DELETE FROM devices WHERE device_id = ?", device);
  this.run("DELETE FROM device_keys WHERE device_id = ?", device);
  this.run("DELETE FROM device_secrets WHERE device_id = ?", device);
}

/** Every pairing request, oldest first. */
function devices(this: UserSync) {
  const rows = this.run(
    "SELECT id, device, commitment, approver, approver_nonce, revealed_nonce, state, created_at FROM devices ORDER BY created_at, id",
  ).toArray() as Record<string, string | number | null>[];
  return rows.map((r) => ({ ...r, device: JSON.parse(r.device as string) }));
}

/** Handouts for one device (nil = recovery), by epoch. */
function handouts(this: UserSync, a: Record<string, unknown>) {
  const device = uuid(a.device, "device");
  const rows = this.run(
    "SELECT handout FROM device_keys WHERE device_id = ? ORDER BY epoch",
    device,
  ).toArray() as {
    handout: string;
  }[];
  return rows.map((r) => JSON.parse(r.handout));
}

/** The recovery publics, or null. */
function recovery_get(this: UserSync) {
  const row = this.run("SELECT public_key FROM recovery").toArray()[0] as
    { public_key: string } | undefined;
  return row ? JSON.parse(row.public_key) : null;
}

/** Stores the recovery publics (their id must be the nil uuid). */
function recovery_put(this: UserSync, a: Record<string, unknown>) {
  const key = obj(a.public_key, "public_key");
  if (key.id !== NIL) throw invalid("recovery id must be nil");
  const json = JSON.stringify(key);
  charge(this, json.length);
  this.run(
    "INSERT INTO recovery (id, public_key) VALUES (1, ?) ON CONFLICT DO UPDATE SET public_key = excluded.public_key",
    json,
  );
}

/** How long a queue claim is kept (ms): long past any limit window. */
const CLAIM_TTL_MS = 30 * 86_400_000;

/**
 * Claims queued prompt `id` for `device` so only one device sends it. The
 * first claimer wins; the same device claiming again wins too (a retry after
 * a crash), any other device loses.
 */
function queue_claim(this: UserSync, a: Record<string, unknown>) {
  const id = uuid(a.id, "id");
  const device = uuid(a.device, "device");
  const now = Date.now();
  this.run("DELETE FROM queue_claims WHERE at < ?", now - CLAIM_TTL_MS);
  this.run("INSERT OR IGNORE INTO queue_claims (id, device, at) VALUES (?, ?, ?)", id, device, now);
  const owner = this.run("SELECT device FROM queue_claims WHERE id = ?", id).one().device;
  return { won: owner === device };
}

/** The server functions by wire name (the old `sync_` name without the prefix). */
const METHODS: Record<string, Method> = {
  push,
  pull,
  rotate,
  state,
  wipe,
  trust_get,
  trust_put,
  device_request,
  device_answer,
  device_reveal,
  device_approve,
  device_reject,
  device_remove,
  devices,
  handouts,
  recovery_get,
  recovery_put,
  queue_claim,
};
