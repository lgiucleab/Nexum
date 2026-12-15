//! Undo for a reply's file changes: reverses the hunks the CLI reported for
//! each edit (newest first). Every file is checked before any is written, so
//! a file the user changed since makes the whole undo refuse, touching nothing.

use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;

/// Why an undo refused.
#[derive(Debug, thiserror::Error, PartialEq)]
pub enum UndoError {
    /// The file no longer holds what the reply left there.
    #[error("{0} changed since the reply")]
    Changed(String),
    #[error("{0}: {1}")]
    Io(String, String),
}

/// One hunk: where it starts in the new text and its old and new lines.
struct Hunk {
    new_start: usize,
    new_len: usize,
    old: Vec<String>,
    new: Vec<String>,
}

/// The hunks of one unified diff, as `@@ -a,b +c,d @@` headers and ` `/`+`/`-` lines.
fn hunks(unified: &str) -> Vec<Hunk> {
    let mut out: Vec<Hunk> = Vec::new();
    for line in unified.lines() {
        if let Some(head) = line.strip_prefix("@@ ") {
            // "-a,b +c,d @@": the new start and length are what the current text has.
            let new = head.split_whitespace().nth(1).unwrap_or("+1,0");
            let mut n = new.trim_start_matches('+').split(',');
            let start = n.next().and_then(|v| v.parse().ok()).unwrap_or(1);
            let len = n.next().and_then(|v| v.parse().ok()).unwrap_or(1);
            out.push(Hunk {
                new_start: start,
                new_len: len,
                old: vec![],
                new: vec![],
            });
        } else if let Some(h) = out.last_mut() {
            let (tag, text) = line.split_at(line.len().min(1));
            match tag {
                " " => {
                    h.old.push(text.into());
                    h.new.push(text.into());
                }
                "-" => h.old.push(text.into()),
                "+" => h.new.push(text.into()),
                // "\ No newline at end of file" and anything else.
                _ => {}
            }
        }
    }
    out
}

/// A text as lines, its line ending and whether it ends with one.
fn split(text: &str) -> (Vec<String>, &'static str, bool) {
    let eol = if text.contains("\r\n") { "\r\n" } else { "\n" };
    let trailing = text.ends_with('\n');
    let body = text
        .strip_suffix(eol)
        .or(text.strip_suffix('\n'))
        .unwrap_or(text);
    let lines = if text.is_empty() {
        vec![]
    } else {
        body.split(eol).map(str::to_owned).collect()
    };
    (lines, eol, trailing)
}

/// The text before `diffs` (in the order they were made) were applied to
/// `current`; `None` when the first diff created the file (it goes away).
pub fn reverse(name: &str, current: &str, diffs: &[&str]) -> Result<Option<String>, UndoError> {
    let changed = || UndoError::Changed(name.to_owned());
    let (mut lines, eol, trailing) = split(current);
    for unified in diffs.iter().rev() {
        for h in hunks(unified).iter().rev() {
            // An empty new side starts after line `new_start`, not at it.
            let at = if h.new_len == 0 {
                h.new_start
            } else {
                h.new_start.saturating_sub(1)
            };
            let end = at + h.new.len();
            if end > lines.len() || lines[at..end] != h.new[..] {
                return Err(changed());
            }
            lines.splice(at..end, h.old.iter().cloned());
        }
    }
    if diffs.first().is_some_and(|d| d.starts_with("@@ -0,0 ")) {
        return if lines.is_empty() {
            Ok(None)
        } else {
            Err(changed())
        };
    }
    let mut text = lines.join(eol);
    if trailing && !lines.is_empty() {
        text.push_str(eol);
    }
    Ok(Some(text))
}

/// Reverses `diffs` (`(file, unified)` in the order they were made) on disk:
/// all files are checked first, then written or, for files the reply created,
/// removed. Paths must already be checked to be inside the project.
pub fn undo(diffs: &[(PathBuf, String)]) -> Result<(), UndoError> {
    let mut by_file: BTreeMap<&PathBuf, Vec<&str>> = BTreeMap::new();
    for (path, unified) in diffs {
        by_file.entry(path).or_default().push(unified);
    }
    let io = |p: &PathBuf, e: std::io::Error| UndoError::Io(p.display().to_string(), e.to_string());
    let mut plan = Vec::new();
    for (path, file_diffs) in by_file {
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        let current = fs::read_to_string(path).map_err(|e| io(path, e))?;
        plan.push((path, reverse(&name, &current, &file_diffs)?));
    }
    for (path, text) in plan {
        match text {
            Some(text) => fs::write(path, text).map_err(|e| io(path, e))?,
            None => fs::remove_file(path).map_err(|e| io(path, e))?,
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reverses_an_edit() {
        let diff = "@@ -2,2 +2,2 @@\n b\n-c\n+C\n";
        assert_eq!(
            reverse("f", "a\nb\nC\nd\n", &[diff]).unwrap().as_deref(),
            Some("a\nb\nc\nd\n")
        );
    }

    #[test]
    fn reverses_several_edits_newest_first_and_keeps_crlf() {
        let one = "@@ -1,1 +1,2 @@\n-a\n+a\n+x\n";
        let two = "@@ -3,1 +3,1 @@\n-b\n+B\n";
        let now = "a\r\nx\r\nB\r\n";
        assert_eq!(
            reverse("f", now, &[one, two]).unwrap().as_deref(),
            Some("a\r\nb\r\n")
        );
    }

    #[test]
    fn a_created_file_goes_away() {
        let create = "@@ -0,0 +1,2 @@\n+x\n+y\n";
        assert_eq!(reverse("f", "x\ny\n", &[create]).unwrap(), None);
    }

    #[test]
    fn refuses_when_the_file_changed_since() {
        let diff = "@@ -2,1 +2,1 @@\n-c\n+C\n";
        assert_eq!(
            reverse("f.rs", "a\nedited\n", &[diff]),
            Err(UndoError::Changed("f.rs".into()))
        );
        let create = "@@ -0,0 +1,1 @@\n+x\n";
        assert!(reverse("f", "x\nmore\n", &[create]).is_err());
    }

    #[test]
    fn pure_deletion_hunk_goes_back_after_its_line() {
        // Line 2 was deleted: the new side is empty and starts after line 1.
        let diff = "@@ -2,1 +1,0 @@\n-b\n";
        assert_eq!(
            reverse("f", "a\nc\n", &[diff]).unwrap().as_deref(),
            Some("a\nb\nc\n")
        );
    }

    #[test]
    fn undo_checks_every_file_before_writing_any() {
        let dir = std::env::temp_dir().join(format!("nexum-undo-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let (a, b) = (dir.join("a.txt"), dir.join("b.txt"));
        fs::write(&a, "A\n").unwrap();
        fs::write(&b, "edited\n").unwrap();
        let diffs = vec![
            (a.clone(), "@@ -1,1 +1,1 @@\n-a\n+A\n".to_owned()),
            (b.clone(), "@@ -1,1 +1,1 @@\n-b\n+B\n".to_owned()),
        ];
        assert!(undo(&diffs).is_err());
        assert_eq!(fs::read_to_string(&a).unwrap(), "A\n");
        fs::write(&b, "B\n").unwrap();
        undo(&diffs).unwrap();
        assert_eq!(fs::read_to_string(&a).unwrap(), "a\n");
        assert_eq!(fs::read_to_string(&b).unwrap(), "b\n");
        fs::remove_dir_all(&dir).unwrap();
    }
}
