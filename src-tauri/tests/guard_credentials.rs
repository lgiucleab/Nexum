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

#[test]
fn no_credential_paths_in_source() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    let mut files = Vec::new();
    sources(&root.join("src"), &mut files);
    sources(&root.join("..").join("src"), &mut files);
    sources(&root.join("..").join("scripts"), &mut files);
    assert!(!files.is_empty(), "no source files found");
    let mut hits = Vec::new();
    for f in files {
        let text = fs::read_to_string(&f).unwrap_or_default().to_lowercase();
        for word in FORBIDDEN {
            if text.contains(&word.to_lowercase()) {
                hits.push(format!("{} mentions {word:?}", f.display()));
            }
        }
    }
    assert!(
        hits.is_empty(),
        "credential references found:\n{}",
        hits.join("\n")
    );
}
