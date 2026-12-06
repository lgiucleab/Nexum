//! Guard for rule 2 ("never read, copy, move or send credentials"): fails the
//! build if any source file mentions a known CLI credential file or keychain
//! API. A mention is not proof of reading, but no Nexum code has a reason to
//! name these, so any hit deserves a human look.

use std::fs;
use std::path::{Path, PathBuf};

/// Strings that only appear in code touching CLI credentials.
const FORBIDDEN: &[&str] = &[
    ".credentials.json",
    "auth.json",
    "oauth_creds.json",
    "Claude Code-credentials",
    "keychain",
    "keyring",
];

/// (file, word) pairs that are allowed: only Nexum's own database-key file
/// may use the OS secret store. CLI credential file names stay forbidden there.
const ALLOWED: &[(&str, &str)] = &[
    ("storage/key.rs", "keyring"),
    ("storage/key.rs", "keychain"),
];

/// Recursively collects source files under `dir`.
fn sources(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for e in entries.flatten() {
        let p = e.path();
        if p.is_dir() {
            sources(&p, out);
        } else if matches!(
            p.extension().and_then(|x| x.to_str()),
            Some("rs" | "ts" | "tsx" | "js" | "mjs")
        ) {
            out.push(p);
        }
    }
}

/// Every forbidden mention in the source files under `roots`.
fn hits(roots: &[PathBuf]) -> (usize, Vec<String>) {
    let mut files = Vec::new();
    for r in roots {
        sources(r, &mut files);
    }
    let mut hits = Vec::new();
    for f in &files {
        let path = f.to_string_lossy().replace('\\', "/");
        let text = fs::read_to_string(f).unwrap_or_default().to_lowercase();
        for word in FORBIDDEN {
            let allowed = ALLOWED
                .iter()
                .any(|(file, w)| w == word && path.ends_with(file));
            if !allowed && text.contains(&word.to_lowercase()) {
                hits.push(format!("{} mentions {word:?}", f.display()));
            }
        }
    }
    (files.len(), hits)
}

#[test]
fn no_credential_paths_in_source() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    let (count, hits) = hits(&[
        root.join("src"),
        root.join("..").join("src"),
        root.join("..").join("scripts"),
    ]);
    assert!(count > 0, "no source files found");
    assert!(
        hits.is_empty(),
        "credential references found:\n{}",
        hits.join("\n")
    );
}

#[test]
fn guard_allows_keyring_only_in_key_rs() {
    let d = tempfile::tempdir().unwrap();
    fs::create_dir_all(d.path().join("storage")).unwrap();
    fs::write(d.path().join("storage").join("key.rs"), "use keyring;").unwrap();
    fs::write(d.path().join("other.rs"), "use keyring;").unwrap();
    fs::write(d.path().join("storage").join("bad.rs"), "\"auth.json\"").unwrap();
    let (_, hits) = hits(&[d.path().to_path_buf()]);
    assert_eq!(hits.len(), 2, "{hits:?}");
    assert!(hits.iter().all(|h| !h.contains("key.rs")));
}
