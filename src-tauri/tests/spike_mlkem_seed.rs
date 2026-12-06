//! Spike (phase 3 sync): can an ML-KEM-768 key pair be derived from a fixed
//! 64-byte seed, so the same recovery secret always rebuilds the same key?
//!
//! Finding: aws-lc-rs 1.19 only offers `DecapsulationKey::generate` (random),
//! no seeded generation, so the RustCrypto `ml-kem` crate is used instead.

use ml_kem::{DecapsulationKey, KeyExport, MlKem768};

/// Public key bytes derived from a 64-byte seed.
fn public_key(seed: [u8; 64]) -> Vec<u8> {
    let dk = DecapsulationKey::<MlKem768>::from_seed(seed.into());
    dk.encapsulation_key().to_bytes().to_vec()
}

/// The same seed gives the same public key; another seed gives another one.
#[test]
fn seeded_mlkem768_is_deterministic() {
    let seed: [u8; 64] = std::array::from_fn(|i| i as u8);
    let a = public_key(seed);
    let b = public_key(seed);
    assert_eq!(a.len(), 1184, "ML-KEM-768 public key size");
    assert_eq!(a, b);
    let mut other = seed;
    other[0] ^= 1;
    assert_ne!(a, public_key(other));
}
