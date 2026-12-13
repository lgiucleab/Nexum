//! Guard: the Browser panel's webview (label `browser`, a child of the `main`
//! window) shows any website, so no capability may reach it. A capability
//! reaches a webview through its own label (`webviews`) or through the label
//! of the window it sits in (`windows`), so neither may match.

use std::path::Path;

/// The Browser webview's label (`nexum_lib::browser::LABEL`) and its window's.
const WEBVIEW: &str = "browser";
const WINDOW: &str = "main";

/// Whether a Tauri capability pattern (`*` and `?` wildcards) matches `label`.
fn matches(pattern: &str, label: &str) -> bool {
    fn go(p: &[u8], s: &[u8]) -> bool {
        match (p.first(), s.first()) {
            (None, None) => true,
            (Some(b'*'), _) => go(&p[1..], s) || (!s.is_empty() && go(p, &s[1..])),
            (Some(b'?'), Some(_)) => go(&p[1..], &s[1..]),
            (Some(a), Some(b)) if a == b => go(&p[1..], &s[1..]),
            _ => false,
        }
    }
    go(pattern.as_bytes(), label.as_bytes())
}

/// The labels a capability file lists under `key`.
fn labels(cap: &serde_json::Value, key: &str) -> Vec<String> {
    cap[key]
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|v| v.as_str().map(String::from))
                .collect()
        })
        .unwrap_or_default()
}

#[test]
fn wildcard_matching_works() {
    assert!(matches("*", "browser"));
    assert!(matches("brow*", "browser"));
    assert!(matches("b?owser", "browser"));
    assert!(!matches("main", "browser"));
    assert!(!matches("browser-*", "browser"));
}

#[test]
fn no_capability_reaches_the_browser_webview() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("capabilities");
    let mut files = 0;
    for entry in std::fs::read_dir(&dir).unwrap() {
        let path = entry.unwrap().path();
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        files += 1;
        let cap: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        for w in labels(&cap, "windows") {
            assert!(
                !matches(&w, WINDOW) && !matches(&w, WEBVIEW),
                "{}: `windows` entry {w:?} would grant the browser webview (it lives in `main`); use `webviews`",
                path.display()
            );
        }
        for w in labels(&cap, "webviews") {
            assert!(
                !matches(&w, WEBVIEW),
                "{}: `webviews` entry {w:?} grants the browser webview",
                path.display()
            );
        }
    }
    assert!(files > 0, "no capability files found");
}
