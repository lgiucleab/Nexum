//! The ponytail plugin's band for Nexum's chat view. Ponytail's hooks run under
//! `claude -p` too and write one row per task to their ledger
//! (`$XDG_CONFIG_HOME/ponytail/band/<project>.csv`, else `~/.config/…`), but its
//! band only draws on Claude Code's own screens. Nexum reads that row, read
//! only, and draws its own band. Nothing here touches credentials.

use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};

/// One task's numbers, as ponytail's ledger row has them.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Band {
    /// `off`, `lite`, `full` or `ultra`, from ponytail's flag file.
    pub level: Option<String>,
    pub cost_usd: f64,
    pub turns: u32,
    pub agent_minutes: f64,
    pub tokens_total: u64,
    /// Empty until reused + new reaches 3 (ponytail's own rule).
    pub reuse_pct: Option<u32>,
    pub reused: u32,
    pub created: u32,
    pub callers_open: u32,
    /// `12 passed`, `2 failed`, `stale` or `not run`.
    pub tests: String,
}

/// The folder ponytail keeps its ledger and `board.html` in.
pub fn ledger_dir(home: &Path) -> PathBuf {
    std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| home.join(".config"))
        .join("ponytail")
        .join("band")
}

/// Splits one CSV line, with `"…"` quoting and `""` for a quote.
// shortcut: a quoted field with a line break is not handled; ponytail only quotes chat names.
fn fields(line: &str) -> Vec<String> {
    let (mut out, mut cur, mut quoted) = (Vec::new(), String::new(), false);
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '"' if quoted && chars.peek() == Some(&'"') => {
                cur.push('"');
                chars.next();
            }
            '"' => quoted = !quoted,
            ',' if !quoted => out.push(std::mem::take(&mut cur)),
            _ => cur.push(c),
        }
    }
    out.push(cur);
    out
}

/// The newest row of `session` in one ledger file, with its start time. A row's
/// key is the session id's first 8 characters, `-`, and the task's start in ms
/// (a `/clear` starts a new task, so one session can have several rows).
pub fn find_row(csv: &str, session: &str) -> Option<(u64, Band)> {
    let mut lines = csv.lines();
    let head = fields(lines.next()?);
    let col = |name: &str| head.iter().position(|h| h == name);
    let prefix = format!("{}-", session.get(..8)?);
    lines
        .map(fields)
        .filter_map(|row| {
            let at = |name: &str| col(name).and_then(|i| row.get(i)).map(String::as_str);
            let started = at("key")?.strip_prefix(&prefix)?.parse::<u64>().ok()?;
            let num = |name: &str| at(name).and_then(|v| v.parse::<f64>().ok());
            let int = |name: &str| num(name).unwrap_or(0.0) as u32;
            Some((
                started,
                Band {
                    level: at("level").filter(|v| !v.is_empty()).map(str::to_owned),
                    cost_usd: num("cost_usd").unwrap_or(0.0),
                    turns: int("turns"),
                    agent_minutes: num("agent_minutes").unwrap_or(0.0),
                    tokens_total: num("tokens_total").unwrap_or(0.0) as u64,
                    reuse_pct: num("reuse_pct").map(|v| v as u32),
                    reused: int("reused"),
                    created: int("new"),
                    callers_open: int("callers_open"),
                    tests: at("tests").unwrap_or("").to_owned(),
                },
            ))
        })
        .max_by_key(|(started, _)| *started)
}

/// The band for a Claude session, or `None` when ponytail never wrote a row for
/// it or the owner hid the band (`/ponytail band off`). The level comes from the
/// account's flag file, which changes at once; the row only after a turn.
pub fn read(ledger: &Path, claude_dir: &Path, session: &str) -> Option<Band> {
    let flag = |name: &str| fs::read_to_string(claude_dir.join(name)).ok();
    if flag(".ponytail-band").is_some_and(|v| v.trim() == "off") {
        return None;
    }
    let (_, mut band) = fs::read_dir(ledger)
        .ok()?
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x == "csv"))
        .filter_map(|p| find_row(&fs::read_to_string(p).ok()?, session))
        .max_by_key(|(started, _)| *started)?;
    if let Some(level) = flag(".ponytail-active").map(|v| v.trim().to_owned()) {
        band.level = Some(if level.is_empty() {
            "off".into()
        } else {
            level
        });
    }
    Some(band)
}

#[cfg(test)]
mod tests {
    use super::*;

    const HEAD: &str = "key,started,project,name,cost_usd,turns,agent_minutes,tokens_total,tokens_output,reuse_pct,reused,new,callers_open,tests,level,model";

    #[test]
    fn finds_the_newest_row_of_the_session() {
        let csv = format!(
            "{HEAD}\n\
             abcd1234-100,2026-12-15 10:00,Nexum,\"Fix, \"\"redirect\"\"\",1.50,3,2.5,4000,900,,1,1,0,not run,full,opus\n\
             abcd1234-200,2026-12-15 11:00,Nexum,Later,3.12,7,14.1,4100000,9000,71,5,2,2,12 passed,lite,opus\n\
             zzzz9999-300,2026-12-15 12:00,Nexum,Other,9.00,1,1,1,1,,0,0,0,not run,full,opus\n"
        );
        let (started, b) = find_row(&csv, "abcd1234-ffff-0000").unwrap();
        assert_eq!(started, 200);
        assert_eq!(b.cost_usd, 3.12);
        assert_eq!((b.turns, b.tokens_total), (7, 4_100_000));
        assert_eq!(b.reuse_pct, Some(71));
        assert_eq!((b.reused, b.created, b.callers_open), (5, 2, 2));
        assert_eq!(b.tests, "12 passed");
        assert_eq!(b.level.as_deref(), Some("lite"));
    }

    #[test]
    fn empty_reuse_stays_empty_and_quoted_names_keep_columns() {
        let csv = format!(
            "{HEAD}\nabcd1234-100,x,Nexum,\"Fix, \"\"it\"\"\",1.50,3,2.5,4000,900,,1,1,0,not run,full,opus\n"
        );
        let (_, b) = find_row(&csv, "abcd1234").unwrap();
        assert_eq!(b.reuse_pct, None);
        assert_eq!(b.cost_usd, 1.5);
        assert_eq!(b.tests, "not run");
    }

    #[test]
    fn no_row_for_another_or_short_session() {
        let csv = format!("{HEAD}\nabcd1234-100,x,P,N,1,1,1,1,1,,0,0,0,not run,full,m\n");
        assert!(find_row(&csv, "ffff0000-1").is_none());
        assert!(find_row(&csv, "abc").is_none());
        assert!(find_row("", "abcd1234").is_none());
    }

    #[test]
    fn read_takes_the_level_flag_and_hides_when_off() {
        let root = std::env::temp_dir().join(format!("nexum-ponytail-{}", std::process::id()));
        let (ledger, claude) = (root.join("band"), root.join("claude"));
        fs::create_dir_all(&ledger).unwrap();
        fs::create_dir_all(&claude).unwrap();
        fs::write(
            ledger.join("P.csv"),
            format!("{HEAD}\nabcd1234-100,x,P,N,1,1,1,1,1,,0,0,0,not run,full,m\n"),
        )
        .unwrap();
        fs::write(ledger.join("board.html"), "<html>").unwrap();
        fs::write(claude.join(".ponytail-active"), "ultra\n").unwrap();
        let b = read(&ledger, &claude, "abcd1234").unwrap();
        assert_eq!(b.level.as_deref(), Some("ultra"));
        assert!(read(&ledger, &claude, "ffff0000").is_none());
        fs::write(claude.join(".ponytail-band"), "off").unwrap();
        assert!(read(&ledger, &claude, "abcd1234").is_none());
        fs::remove_dir_all(&root).unwrap();
    }
}
