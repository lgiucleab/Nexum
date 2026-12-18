//! Frames between the desktop and a paired phone. The pairing key `K` comes
//! from the QR link's fragment, so it never crosses the network; from it come
//! the relay channel id (the only thing the server learns) and the AES-256-GCM
//! key that seals every frame. Each frame carries the sender's clock (`t`);
//! frames older or newer than 5 minutes, or seen before, are refused, so the
//! relay can't replay a command. The same rules live in `mobile/relay.ts`.

use std::collections::HashMap;

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde_json::Value;

use crate::sync::crypto::{SymKey, hkdf_fill, open, seal};

/// How far a frame's clock may be from ours.
const MAX_SKEW_MS: i64 = 5 * 60 * 1000;
/// How long a seen nonce is remembered (the whole skew window, plus a margin so the edge stays covered).
const REMEMBER_MS: i64 = 2 * MAX_SKEW_MS + 60_000;
/// AES-GCM nonce length.
const NONCE_LEN: usize = 12;

/// Who a frame is for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Dir {
    ToPhone,
    ToDesktop,
}

impl Dir {
    /// The direction byte in the associated data.
    fn tag(self) -> &'static str {
        match self {
            Dir::ToPhone => "d",
            Dir::ToDesktop => "p",
        }
    }
}

/// The 32-byte pairing key shared by the desktop and its phones.
pub struct RelayKey(SymKey);

impl RelayKey {
    /// A fresh random key.
    pub fn generate() -> Self {
        Self(SymKey::generate())
    }

    /// Reads the base64url (no padding) form; `None` unless it is 32 bytes.
    pub fn from_b64(s: &str) -> Option<Self> {
        let bytes: [u8; 32] = URL_SAFE_NO_PAD.decode(s).ok()?.try_into().ok()?;
        Some(Self(SymKey(bytes)))
    }

    /// The base64url (no padding) form, as put in the QR link.
    pub fn to_b64(&self) -> String {
        URL_SAFE_NO_PAD.encode(self.0.0)
    }

    /// The relay channel id: 16 HKDF bytes as lowercase hex.
    pub fn channel(&self) -> String {
        let mut out = [0u8; 16];
        hkdf_fill(&self.0.0, b"nexum/v1/relay-channel", &mut out);
        out.iter().map(|b| format!("{b:02x}")).collect()
    }

    /// The frame key, separate from the channel derivation.
    fn aead(&self) -> SymKey {
        let mut k = SymKey([0; 32]);
        hkdf_fill(&self.0.0, b"nexum/v1/relay-key", &mut k.0);
        k
    }

    /// `"nexum/v1/relay" || channel || dir`.
    fn aad(&self, dir: Dir) -> Vec<u8> {
        format!("nexum/v1/relay{}{}", self.channel(), dir.tag()).into_bytes()
    }

    /// Seals `msg` (a JSON object) with `t = now_ms` for `dir`.
    pub fn seal(&self, dir: Dir, msg: &Value, now_ms: i64) -> String {
        let mut body = msg.clone();
        if let Some(o) = body.as_object_mut() {
            o.insert("t".into(), now_ms.into());
        }
        let plain = serde_json::to_vec(&body).expect("JSON values always serialize");
        URL_SAFE_NO_PAD.encode(seal(&self.aead(), &self.aad(dir), &plain))
    }
}

/// Remembers recent nonces so a frame opens only once.
#[derive(Default)]
pub struct Replay {
    seen: HashMap<[u8; NONCE_LEN], i64>,
    /// The newest `t` opened, saved so the next run can start after it.
    newest: i64,
    /// The previous run's `newest`: its frames are refused, since their
    /// nonces went with it. (Within a run the nonce map is enough, and
    /// frames may arrive a little out of order.)
    floor: i64,
}

impl Replay {
    /// A cache that refuses every frame sent at or before `newest` (the
    /// saved high-water mark of the previous run).
    pub fn after(newest: i64) -> Self {
        Self {
            newest,
            floor: newest,
            ..Self::default()
        }
    }

    /// The newest frame time opened so far, to save.
    pub fn newest(&self) -> i64 {
        self.newest
    }

    /// Opens `frame` sent towards `dir`; `None` if it is forged, for the other
    /// direction, outside the clock window or already seen. Strips `t`.
    pub fn open(&mut self, key: &RelayKey, dir: Dir, frame: &str, now_ms: i64) -> Option<Value> {
        let sealed = URL_SAFE_NO_PAD.decode(frame).ok()?;
        let nonce: [u8; NONCE_LEN] = sealed.get(..NONCE_LEN)?.try_into().ok()?;
        self.seen.retain(|_, at| now_ms - *at < REMEMBER_MS);
        if self.seen.contains_key(&nonce) {
            return None;
        }
        let plain = open(&key.aead(), &key.aad(dir), &sealed).ok()?;
        let mut v: Value = serde_json::from_slice(&plain).ok()?;
        let t = v.get("t")?.as_i64()?;
        if (now_ms - t).abs() > MAX_SKEW_MS || t <= self.floor {
            return None;
        }
        self.seen.insert(nonce, now_ms);
        self.newest = self.newest.max(t);
        v.as_object_mut()?.remove("t");
        Some(v)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const NOW: i64 = 1_800_000_000_000;

    /// A restart starts a new cache from the saved high-water mark, so a frame
    /// the relay recorded before the restart doesn't open a second time.
    #[test]
    fn a_frame_opened_before_a_restart_stays_refused() {
        let k = RelayKey::generate();
        let f = k.seal(Dir::ToDesktop, &json!({"type": "send"}), NOW);
        let mut before = Replay::default();
        assert!(before.open(&k, Dir::ToDesktop, &f, NOW + 10).is_some());
        let mut after = Replay::after(before.newest());
        assert_eq!(after.open(&k, Dir::ToDesktop, &f, NOW + 60_000), None);
        let next = k.seal(Dir::ToDesktop, &json!({"type": "send"}), NOW + 50_000);
        assert!(
            after
                .open(&k, Dir::ToDesktop, &next, NOW + 60_000)
                .is_some()
        );
        assert_eq!(after.newest(), NOW + 50_000);
    }

    #[test]
    fn round_trip_opens_once() {
        let k = RelayKey::generate();
        let f = k.seal(Dir::ToDesktop, &json!({"type": "sessions"}), NOW);
        let mut r = Replay::default();
        assert_eq!(
            r.open(&k, Dir::ToDesktop, &f, NOW + 10),
            Some(json!({"type": "sessions"}))
        );
        assert_eq!(r.open(&k, Dir::ToDesktop, &f, NOW + 20), None);
        let back = RelayKey::from_b64(&k.to_b64()).unwrap();
        assert_eq!(back.channel(), k.channel());
        assert_eq!(k.channel().len(), 32);
    }

    #[test]
    fn wrong_direction_or_key_fails() {
        let k = RelayKey::generate();
        let f = k.seal(Dir::ToPhone, &json!({"type": "x"}), NOW);
        assert_eq!(Replay::default().open(&k, Dir::ToDesktop, &f, NOW), None);
        assert_eq!(
            Replay::default().open(&RelayKey::generate(), Dir::ToPhone, &f, NOW),
            None
        );
        assert_eq!(
            Replay::default().open(&k, Dir::ToPhone, "not base64!", NOW),
            None
        );
    }

    #[test]
    fn stale_or_future_frames_fail() {
        let k = RelayKey::generate();
        let old = k.seal(Dir::ToDesktop, &json!({"type": "x"}), NOW - MAX_SKEW_MS - 1);
        let new = k.seal(Dir::ToDesktop, &json!({"type": "x"}), NOW + MAX_SKEW_MS + 1);
        assert_eq!(Replay::default().open(&k, Dir::ToDesktop, &old, NOW), None);
        assert_eq!(Replay::default().open(&k, Dir::ToDesktop, &new, NOW), None);
    }

    #[test]
    fn a_frame_never_opens_twice_even_at_the_window_edges() {
        let k = RelayKey::generate();
        let f = k.seal(Dir::ToDesktop, &json!({"type": "x"}), NOW);
        let mut r = Replay::default();
        // First seen as early as allowed, replayed as late as allowed.
        assert!(r.open(&k, Dir::ToDesktop, &f, NOW - MAX_SKEW_MS).is_some());
        assert_eq!(r.open(&k, Dir::ToDesktop, &f, NOW + MAX_SKEW_MS), None);
    }

    /// The same vector `mobile/relay.test.ts` opens, so both ends agree.
    #[test]
    fn fixture_vector_matches() {
        let v: Value =
            serde_json::from_str(include_str!("../../tests/fixtures/relay/vector.json")).unwrap();
        let k = RelayKey::from_b64(v["key"].as_str().unwrap()).unwrap();
        assert_eq!(k.channel(), v["channel"].as_str().unwrap());
        let got = Replay::default().open(
            &k,
            Dir::ToDesktop,
            v["frame"].as_str().unwrap(),
            v["now"].as_i64().unwrap(),
        );
        assert_eq!(got.as_ref(), Some(&v["message"]));
    }
}
