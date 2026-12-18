/**
 * Device-bound writes: a device enrolls a secret by signing it with its own
 * key (the Ed25519 half of its hybrid key, from the stored trust list), and
 * every write must carry that device's id and secret. A removed device, or a
 * new sign-in that never joined, is refused.
 */
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { token } from "./helpers";

const BASE = env.BASE_URL;
const NIL = "00000000-0000-0000-0000-000000000000";
const A = "30000000-0000-0000-0000-00000000000a";
const B = "30000000-0000-0000-0000-00000000000b";

const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const hex = (b: ArrayBuffer) =>
  [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

/** A test signing key: hybrid wire forms with a zero ML-DSA half (the server checks Ed25519 only). */
async function keyPair() {
  const k = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const raw = new Uint8Array((await crypto.subtle.exportKey("raw", k.publicKey)) as ArrayBuffer);
  const pub = new Uint8Array(1952 + 32);
  pub.set(raw, 1952);
  return {
    sign: b64(pub),
    async signText(text: string) {
      const s = new Uint8Array(
        await crypto.subtle.sign("Ed25519", k.privateKey, new TextEncoder().encode(text)),
      );
      const out = new Uint8Array(3309 + 64);
      out.set(s, 3309);
      return b64(out);
    },
  };
}

type Key = Awaited<ReturnType<typeof keyPair>>;
const entry = (id: string, key: Key, state = "Active") => ({
  device: { id, kem: "aw==", sign: key.sign },
  added_by: key.sign,
  state,
  sig: "cw==",
});

/** POSTs /v1/<fn> as `sub`, with device credentials when given. */
async function v1(sub: string, fn: string, args: unknown, device?: [string, string]) {
  const r = await fetch(`${BASE}/v1/${fn}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${await token({ sub })}`,
      ...(device ? { "x-nexum-device": device[0], "x-nexum-device-key": device[1] } : {}),
    },
    body: JSON.stringify(args),
  });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : null };
}
const fetch = (...a: Parameters<typeof globalThis.fetch>) =>
  import("cloudflare:test").then(({ SELF }) => SELF.fetch(...a));

/** Enrolls `id` (signed by `key`) with a fresh secret; returns the credentials. */
async function enroll(sub: string, id: string, key: Key): Promise<[string, string]> {
  const secret = b64(crypto.getRandomValues(new Uint8Array(32)));
  const hash = hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret)));
  const sig = await key.signText(`nexum/v1/enroll:${id}:${hash}`);
  const r = await v1(sub, "device_enroll", { device: id, hash, sig });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return [id, secret];
}

const rec = {
  id: "40000000-0000-0000-0000-000000000001",
  epoch: 0,
  updated_at: 1,
  deleted: false,
  sealed: "AAEC",
};
const push = (sub: string, device?: [string, string]) =>
  v1(sub, "push", { generation: 0, records: [rec] }, device);

describe("device-bound writes", () => {
  it("a write without an enrolled device is refused; with one it runs", async () => {
    const ka = await keyPair();
    const list = { entries: [entry(A, ka)], version: 1 };
    // The first list needs no device: nothing is enrolled yet.
    expect((await v1("user-a", "trust_put", { expected_version: 0, list })).status).toBe(200);
    const none = await push("user-a");
    expect(none.status).toBe(403);
    expect(none.body.message).toBe("device not enrolled");
    const a = await enroll("user-a", A, ka);
    expect((await push("user-a", a)).status).toBe(200);
    expect((await push("user-a", [A, "d3Jvbmc="])).status).toBe(403);
    // Reads stay open: a joining device reads before it is enrolled.
    expect((await v1("user-a", "trust_get", {})).status).toBe(200);
  });

  it("enrolling needs the device's own key and an active trust-list entry", async () => {
    const ka = await keyPair();
    const kb = await keyPair();
    const list = { entries: [entry(A, ka)], version: 1 };
    expect((await v1("user-b", "trust_put", { expected_version: 0, list })).status).toBe(200);
    // Signed by another key: refused.
    const hash = "00".repeat(32);
    const forged = await v1("user-b", "device_enroll", {
      device: A,
      hash,
      sig: await kb.signText(`nexum/v1/enroll:${A}:${hash}`),
    });
    expect(forged.status).toBe(403);
    // Not in the trust list: refused.
    const stranger = await v1("user-b", "device_enroll", {
      device: B,
      hash,
      sig: await kb.signText(`nexum/v1/enroll:${B}:${hash}`),
    });
    expect(stranger.status).toBe(403);
  });

  it("a removed device can no longer write, wipe or change the trust list", async () => {
    const ka = await keyPair();
    const kb = await keyPair();
    const sub = "keep-1";
    const list = { entries: [entry(A, ka), entry(B, kb)], version: 2 };
    expect((await v1(sub, "trust_put", { expected_version: 0, list })).status).toBe(200);
    const a = await enroll(sub, A, ka);
    const b = await enroll(sub, B, kb);
    expect((await v1(sub, "device_remove", { device: B }, a)).status).toBe(200);
    expect((await push(sub, b)).status).toBe(403);
    expect((await v1(sub, "wipe", {}, b)).status).toBe(403);
    const grown = { entries: [...list.entries, entry(B, kb, "Removed")], version: 3 };
    expect((await v1(sub, "trust_put", { expected_version: 2, list: grown }, b)).status).toBe(403);
    // Re-enrolling is refused once the list says Removed.
    expect((await v1(sub, "trust_put", { expected_version: 2, list: grown }, a)).status).toBe(200);
    const hash = "11".repeat(32);
    const back = await v1(sub, "device_enroll", {
      device: B,
      hash,
      sig: await kb.signText(`nexum/v1/enroll:${B}:${hash}`),
    });
    expect(back.status).toBe(403);
  });

  it("a device joining with the recovery key may extend the list without being enrolled", async () => {
    const ka = await keyPair();
    const kr = await keyPair();
    const kb = await keyPair();
    const sub = "user-1";
    const list = { entries: [entry(NIL, kr), entry(A, ka)], version: 2 };
    expect((await v1(sub, "trust_put", { expected_version: 0, list })).status).toBe(200);
    const a = await enroll(sub, A, ka);
    expect(
      (await v1(sub, "recovery_put", { public_key: { id: NIL, kem: "aw==", sign: kr.sign } }, a))
        .status,
    ).toBe(200);
    const grown = { entries: [...list.entries, entry(B, kb)], version: 3 };
    const forged = await v1(sub, "trust_put", {
      expected_version: 2,
      list: grown,
      recovery_proof: await kb.signText("nexum/v1/recovery-join:2"),
    });
    expect(forged.status).toBe(403);
    const ok = await v1(sub, "trust_put", {
      expected_version: 2,
      list: grown,
      recovery_proof: await kr.signText("nexum/v1/recovery-join:2"),
    });
    expect(ok.status).toBe(200);
    const b = await enroll(sub, B, kb);
    expect((await push(sub, b)).status).toBe(200);
  });
});
