//! Contract for the sync server: one list of scenarios that runs against the
//! in-memory `FakeServer` on every `cargo test`, and against a running
//! Cloudflare Worker in `sync_contract_live` (`#[ignore]`, needs `NEXUM_SYNC_TEST_*`).
//! `worker/test/*.test.ts` checks the same rules inside the Worker. Every
//! scenario starts with `wipe`, and reads epochs and generations relative to
//! the state it finds, because a live server keeps both across wipes.

use nexum_lib::sync::SyncError;
use nexum_lib::sync::crypto::{DevicePublic, KemKeyPair, PairingNonce, SignKeyPair};
use nexum_lib::sync::fake_server::FakeServer;
use nexum_lib::sync::keys::{EntryState, Handout, TrustList};
use nexum_lib::sync::records::RemoteRecord;
use nexum_lib::sync::transport::{
    CloudflareTransport, PushResult, RequestState, SyncConfig, SyncTransport, TokenSource,
};
use uuid::Uuid;

/// A record header with a stand-in ciphertext.
fn rec(id: Uuid, epoch: u32, updated_at: i64, deleted: bool, sealed: &[u8]) -> RemoteRecord {
    RemoteRecord {
        id,
        epoch,
        updated_at,
        deleted,
        sealed: sealed.to_vec(),
    }
}

/// A well-formed (but not a real wrap) handout for `device` at `epoch`.
fn handout(device: Uuid, epoch: u32) -> Handout {
    let kp = SignKeyPair::generate();
    Handout {
        device,
        epoch,
        sealed: vec![epoch as u8; 4],
        signer: kp.public.clone(),
        sig: kp.sign(b"contract test"),
    }
}

/// A fresh random device identity.
fn device() -> DevicePublic {
    DevicePublic {
        id: Uuid::now_v7(),
        kem: KemKeyPair::generate().public,
        sign: SignKeyPair::generate().public,
    }
}

/// Pushes with the generation the server reports, as an up-to-date device would.
async fn push(t: &dyn SyncTransport, records: &[RemoteRecord]) -> Result<PushResult, SyncError> {
    let generation = t.state().await?.generation;
    t.push(generation, records).await
}

/// Wipes the user and starts the next epoch; returns that epoch.
async fn fresh(t: &dyn SyncTransport) -> u32 {
    t.wipe().await.unwrap();
    let e = t.state().await.unwrap().current_epoch + 1;
    t.rotate(e, &[], &handout(Uuid::nil(), e)).await.unwrap();
    e
}

/// A write under an epoch other than the current one (older or newer) is refused.
async fn old_epoch_write_refused(a: &dyn SyncTransport, _b: &dyn SyncTransport) {
    let e = fresh(a).await;
    a.rotate(e + 1, &[], &handout(Uuid::nil(), e + 1))
        .await
        .unwrap();
    let old = rec(Uuid::now_v7(), e, 10, false, b"old");
    let new = rec(Uuid::now_v7(), e + 1, 10, false, b"new");
    let future = rec(Uuid::now_v7(), e + 2, 10, false, b"future");
    let r = push(a, &[old, new.clone(), future]).await.unwrap();
    assert_eq!(r.accepted, vec![new.id]);
    assert_eq!(a.pull(0, 500).await.unwrap().records, vec![new]);
}

/// Once deleted, an id can't come back to life, even with a newer write.
async fn deleted_id_cannot_return(a: &dyn SyncTransport, _b: &dyn SyncTransport) {
    let e = fresh(a).await;
    let id = Uuid::now_v7();
    let marker = rec(id, e, 10, true, b"marker");
    assert_eq!(
        push(a, std::slice::from_ref(&marker))
            .await
            .unwrap()
            .accepted,
        vec![id]
    );
    let revived = rec(id, e, 20, false, b"revived");
    assert!(push(a, &[revived]).await.unwrap().accepted.is_empty());
    assert_eq!(a.pull(0, 500).await.unwrap().records, vec![marker]);
}

/// An older `updated_at` doesn't overwrite a newer row.
async fn older_updated_at_is_noop(a: &dyn SyncTransport, _b: &dyn SyncTransport) {
    let e = fresh(a).await;
    let id = Uuid::now_v7();
    let newer = rec(id, e, 20, false, b"newer");
    push(a, std::slice::from_ref(&newer)).await.unwrap();
    let older = rec(id, e, 10, false, b"older");
    assert!(push(a, &[older]).await.unwrap().accepted.is_empty());
    assert_eq!(a.pull(0, 500).await.unwrap().records, vec![newer]);
}

/// Pushing the same write twice is accepted twice but changes nothing (the
/// row keeps its change number, so nobody pulls it again).
async fn same_updated_at_is_idempotent(a: &dyn SyncTransport, _b: &dyn SyncTransport) {
    let e = fresh(a).await;
    let r = rec(Uuid::now_v7(), e, 20, false, b"same");
    assert_eq!(
        push(a, std::slice::from_ref(&r)).await.unwrap().accepted,
        vec![r.id]
    );
    let cursor = a.pull(0, 500).await.unwrap().cursor;
    assert_eq!(
        push(a, std::slice::from_ref(&r)).await.unwrap().accepted,
        vec![r.id]
    );
    let page = a.pull(cursor, 500).await.unwrap();
    assert!(page.records.is_empty());
    assert_eq!(page.cursor, cursor);
}

/// `rotate` only moves to exactly the next epoch, and stores its handouts.
async fn rotate_must_be_next_epoch(a: &dyn SyncTransport, _b: &dyn SyncTransport) {
    a.wipe().await.unwrap();
    let e = a.state().await.unwrap().current_epoch;
    let skip = a.rotate(e + 2, &[], &handout(Uuid::nil(), e + 2)).await;
    assert!(matches!(skip, Err(SyncError::Conflict(_))), "{skip:?}");
    let dev = Uuid::now_v7();
    a.rotate(e + 1, &[handout(dev, e + 1)], &handout(Uuid::nil(), e + 1))
        .await
        .unwrap();
    let again = a.rotate(e + 1, &[], &handout(Uuid::nil(), e + 1)).await;
    assert!(matches!(again, Err(SyncError::Conflict(_))), "{again:?}");
    assert_eq!(a.state().await.unwrap().current_epoch, e + 1);
    assert_eq!(a.handouts(dev).await.unwrap()[0].epoch, e + 1);
    assert_eq!(a.handouts(Uuid::nil()).await.unwrap()[0].epoch, e + 1);
}

/// `wipe` removes every row of the user and bumps the generation.
async fn wipe_bumps_generation(a: &dyn SyncTransport, _b: &dyn SyncTransport) {
    let e = fresh(a).await;
    let root = SignKeyPair::generate();
    let me = device();
    let list = TrustList::genesis(me.clone(), KemKeyPair::generate().public, &root);
    a.trust_put(0, &list).await.unwrap();
    push(a, &[rec(Uuid::now_v7(), e, 1, false, b"x")])
        .await
        .unwrap();
    a.recovery_put(&DevicePublic {
        id: Uuid::nil(),
        ..device()
    })
    .await
    .unwrap();
    a.request_device(&device(), &[1; 32]).await.unwrap();
    let g = a.state().await.unwrap().generation;

    a.wipe().await.unwrap();
    let s = a.state().await.unwrap();
    assert_eq!(s.generation, g + 1);
    assert_eq!(s.current_epoch, e, "the epoch counter survives a wipe");
    let page = a.pull(0, 500).await.unwrap();
    assert!(page.records.is_empty());
    assert_eq!(page.generation, g + 1);
    assert!(a.trust_get().await.unwrap().is_none());
    assert!(a.recovery_get().await.unwrap().is_none());
    assert!(a.devices().await.unwrap().is_empty());
    assert!(a.handouts(Uuid::nil()).await.unwrap().is_empty());
}

/// One user never sees, changes or wipes another user's rows.
async fn rows_are_per_user(a: &dyn SyncTransport, b: &dyn SyncTransport) {
    let ea = fresh(a).await;
    let eb = fresh(b).await;
    let mine = rec(Uuid::now_v7(), ea, 5, false, b"a's");
    push(a, std::slice::from_ref(&mine)).await.unwrap();
    let root = SignKeyPair::generate();
    let list = TrustList::genesis(device(), KemKeyPair::generate().public, &root);
    a.trust_put(0, &list).await.unwrap();

    assert!(b.pull(0, 500).await.unwrap().records.is_empty());
    assert!(b.trust_get().await.unwrap().is_none());
    // Same id from b is b's own row, not an overwrite of a's.
    let theirs = rec(mine.id, eb, 9, true, b"b's");
    assert_eq!(push(b, &[theirs]).await.unwrap().accepted, vec![mine.id]);
    b.wipe().await.unwrap();
    assert_eq!(a.pull(0, 500).await.unwrap().records, vec![mine]);
    assert_eq!(a.trust_get().await.unwrap(), Some(list));
}

/// The trust list is a compare-and-swap on its version, and only grows.
async fn trust_put_is_compare_and_swap(a: &dyn SyncTransport, _b: &dyn SyncTransport) {
    fresh(a).await;
    let root = SignKeyPair::generate();
    let mut list = TrustList::genesis(device(), KemKeyPair::generate().public, &root);
    a.trust_put(0, &list).await.unwrap();
    let stale = a.trust_put(0, &list).await;
    assert!(matches!(stale, Err(SyncError::Conflict(_))), "{stale:?}");
    let v = list.version;
    list.append(device(), EntryState::Active, &root);
    a.trust_put(v, &list).await.unwrap();
    assert_eq!(a.trust_get().await.unwrap(), Some(list));
}

/// Pairing goes pending → answered → revealed → approved, approving twice
/// is a no-op, and removing the device drops its request and handouts.
async fn device_pairing_flow(a: &dyn SyncTransport, _b: &dyn SyncTransport) {
    let e = fresh(a).await;
    let dev = device();
    let id = a.request_device(&dev, &[7; 32]).await.unwrap();
    let list = a.devices().await.unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].state, RequestState::Pending);
    assert_eq!(list[0].device, dev);
    assert_eq!(list[0].commitment, [7; 32]);

    let early = a.approve_device(id, &[handout(dev.id, e)]).await;
    assert!(matches!(early, Err(SyncError::Conflict(_))), "{early:?}");
    let approver = SignKeyPair::generate().public;
    let (n_old, n_new) = (PairingNonce::generate(), PairingNonce::generate());
    a.answer_device(id, &approver, &n_old).await.unwrap();
    a.reveal_device(id, &n_new).await.unwrap();
    let r = &a.devices().await.unwrap()[0];
    assert_eq!(r.state, RequestState::Revealed);
    assert_eq!(r.approver.as_ref(), Some(&approver));
    assert_eq!(r.approver_nonce.as_ref(), Some(&n_old));
    assert_eq!(r.revealed_nonce.as_ref(), Some(&n_new));

    let other = a.approve_device(id, &[handout(Uuid::now_v7(), e)]).await;
    assert!(other.is_err(), "handouts must be for the requesting device");
    a.approve_device(id, &[handout(dev.id, e)]).await.unwrap();
    a.approve_device(id, &[handout(dev.id, e)]).await.unwrap();
    assert_eq!(a.devices().await.unwrap()[0].state, RequestState::Approved);
    assert_eq!(a.handouts(dev.id).await.unwrap().len(), 1);
    let late = a.reject_device(id).await;
    assert!(matches!(late, Err(SyncError::Conflict(_))), "{late:?}");

    a.remove_device(dev.id).await.unwrap();
    assert!(a.handouts(dev.id).await.unwrap().is_empty());
    assert!(a.devices().await.unwrap().is_empty());
}

/// A device that missed a wipe (old generation) can't write, not even a
/// deleted id back to life, and the push writes nothing.
async fn push_after_wipe_with_old_generation_is_refused(
    a: &dyn SyncTransport,
    _b: &dyn SyncTransport,
) {
    let e = fresh(a).await;
    let g = a.state().await.unwrap().generation;
    let id = Uuid::now_v7();
    push(a, &[rec(id, e, 1, true, b"marker")]).await.unwrap();
    a.wipe().await.unwrap();
    let stale = a.push(g, &[rec(id, e, 2, false, b"stale")]).await;
    assert!(matches!(stale, Err(SyncError::Wiped)), "{stale:?}");
    assert!(a.pull(0, 500).await.unwrap().records.is_empty());
    let ok = a.push(g + 1, &[rec(id, e, 3, false, b"fresh")]).await;
    assert_eq!(ok.unwrap().accepted, vec![id]);
}

/// Answering, revealing, rejecting or approving a request that doesn't exist
/// is a conflict.
async fn missing_request_is_conflict(a: &dyn SyncTransport, _b: &dyn SyncTransport) {
    fresh(a).await;
    let id = Uuid::now_v7();
    let n = PairingNonce::generate();
    let results = [
        a.answer_device(id, &SignKeyPair::generate().public, &n)
            .await,
        a.reveal_device(id, &n).await,
        a.reject_device(id).await,
        a.approve_device(id, &[]).await,
    ];
    for r in results {
        assert!(matches!(r, Err(SyncError::Conflict(_))), "{r:?}");
    }
}

/// Handouts that repeat a (device, epoch) pair are refused up front.
async fn duplicate_handouts_are_invalid(a: &dyn SyncTransport, _b: &dyn SyncTransport) {
    let e = fresh(a).await;
    let dev = Uuid::now_v7();
    let twice = [handout(dev, e + 1), handout(dev, e + 1)];
    let r = a.rotate(e + 1, &twice, &handout(Uuid::nil(), e + 1)).await;
    assert!(matches!(r, Err(SyncError::Invalid(_))), "{r:?}");
    assert_eq!(a.state().await.unwrap().current_epoch, e);

    let new = device();
    let id = a.request_device(&new, &[1; 32]).await.unwrap();
    a.answer_device(
        id,
        &SignKeyPair::generate().public,
        &PairingNonce::generate(),
    )
    .await
    .unwrap();
    a.reveal_device(id, &PairingNonce::generate())
        .await
        .unwrap();
    let r = a
        .approve_device(id, &[handout(new.id, e), handout(new.id, e)])
        .await;
    assert!(matches!(r, Err(SyncError::Invalid(_))), "{r:?}");
    assert_eq!(a.devices().await.unwrap()[0].state, RequestState::Revealed);
}

/// Pull pages follow the change number; pushes over 200 records are refused.
async fn pull_pages_by_seq(a: &dyn SyncTransport, _b: &dyn SyncTransport) {
    let e = fresh(a).await;
    let rs: Vec<_> = (0..3)
        .map(|i| rec(Uuid::now_v7(), e, i, false, &[i as u8]))
        .collect();
    let pushed = push(a, &rs).await.unwrap();
    assert!(pushed.now > 0);
    let p1 = a.pull(0, 2).await.unwrap();
    assert_eq!(p1.records, rs[..2]);
    let p2 = a.pull(p1.cursor, 2).await.unwrap();
    assert_eq!(p2.records, rs[2..]);
    let big: Vec<_> = (0..201)
        .map(|i| rec(Uuid::now_v7(), e, i, false, b"x"))
        .collect();
    let big = push(a, &big).await;
    assert!(matches!(big, Err(SyncError::Invalid(_))), "{big:?}");
}

/// A fixed token (the live test gets one per user from the environment).
struct Fixed(String);

#[async_trait::async_trait]
impl TokenSource for Fixed {
    /// Returns the fixed token.
    async fn token(&self) -> Result<String, SyncError> {
        Ok(self.0.clone())
    }
}

/// The first device to claim a queued prompt wins, again on retry; another
/// device loses; claims are per user.
async fn queue_claim_is_first_device_wins(a: &dyn SyncTransport, b: &dyn SyncTransport) {
    let (item, one, two) = (Uuid::now_v7(), Uuid::now_v7(), Uuid::now_v7());
    assert!(a.queue_claim(item, one).await.unwrap());
    assert!(a.queue_claim(item, one).await.unwrap());
    assert!(!a.queue_claim(item, two).await.unwrap());
    assert!(b.queue_claim(item, two).await.unwrap());
}

/// Two live transports, one per test user, or `None` if the variables are missing.
fn live() -> Option<(CloudflareTransport, CloudflareTransport)> {
    let var = |k: &str| std::env::var(format!("NEXUM_SYNC_TEST_{k}")).ok();
    let cfg = SyncConfig {
        sync_url: var("URL")?,
        client_id: "nexum-desktop".into(),
    };
    let user = |k: &str| -> Option<CloudflareTransport> {
        CloudflareTransport::new(&cfg, Box::new(Fixed(var(k)?))).ok()
    };
    Some((user("TOKEN_A")?, user("TOKEN_B")?))
}

/// Generates one `fake::<name>` test per scenario and one live test running all.
macro_rules! scenarios {
    ($($name:ident),* $(,)?) => {
        mod fake {
            use nexum_lib::sync::fake_server::FakeServer;
            $(
                #[tokio::test]
                async fn $name() {
                    let s = FakeServer::new();
                    super::$name(&s.user("user_a"), &s.user("user_b")).await;
                }
            )*
        }

        /// The same scenarios against a running Worker. Needs
        /// NEXUM_SYNC_TEST_URL and access tokens of two different users in
        /// _TOKEN_A and _TOKEN_B (they live 10 minutes: mint them right before).
        #[tokio::test]
        #[ignore]
        async fn sync_contract_live() {
            let Some((a, b)) = live() else {
                eprintln!("skipping: set NEXUM_SYNC_TEST_URL, _TOKEN_A, _TOKEN_B");
                return;
            };
            $(
                eprintln!("scenario {}", stringify!($name));
                $name(&a, &b).await;
            )*
        }
    };
}

scenarios!(
    old_epoch_write_refused,
    deleted_id_cannot_return,
    older_updated_at_is_noop,
    same_updated_at_is_idempotent,
    rotate_must_be_next_epoch,
    wipe_bumps_generation,
    rows_are_per_user,
    trust_put_is_compare_and_swap,
    device_pairing_flow,
    pull_pages_by_seq,
    push_after_wipe_with_old_generation_is_refused,
    missing_request_is_conflict,
    duplicate_handouts_are_invalid,
    queue_claim_is_first_device_wins,
);

/// The fake counts calls, keeps a settable clock and exposes what it stores.
#[tokio::test]
async fn fake_counts_calls_clock_and_bytes() {
    let s = FakeServer::new();
    let a = s.user("user_a");
    let e = fresh(&a).await;
    let before = push(&a, &[]).await.unwrap().now;
    s.set_clock_offset(-3_600_000);
    let after = push(&a, &[rec(Uuid::now_v7(), e, 1, false, b"opaque-bytes")])
        .await
        .unwrap()
        .now;
    assert!(after < before - 3_000_000);
    assert_eq!(s.calls("push"), 2);
    assert_eq!(s.calls("wipe"), 1);
    let raw = s.stored_bytes();
    assert!(raw.windows(12).any(|w| w == b"opaque-bytes"));
}

/// Fake only (a live run would delete the test account): a deleted account
/// keeps a tombstone that refuses every call, deleting again is fine, and
/// other users are untouched.
#[tokio::test]
async fn fake_account_delete_leaves_a_tombstone() {
    let s = FakeServer::new();
    let (a, b) = (s.user("user_a"), s.user("user_b"));
    fresh(&a).await;
    fresh(&b).await;
    a.account_delete().await.unwrap();
    assert!(matches!(
        a.trust_get().await,
        Err(SyncError::AccountDeleted)
    ));
    assert!(matches!(
        push(&a, &[]).await,
        Err(SyncError::AccountDeleted)
    ));
    a.account_delete().await.unwrap();
    assert!(b.state().await.is_ok());
}
