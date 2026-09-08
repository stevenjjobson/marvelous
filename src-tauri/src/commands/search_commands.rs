//! Workspace content search — a stateless walk, deliberately NOT an index.
//!
//! ForgeNTT solves this with SQLite FTS5 and an explicit index lifecycle,
//! which is right there and wrong here: it indexes a bounded corpus the app
//! OWNS, while Marvelous points at arbitrary folders it never wrote. A stale
//! index would be silent and would survive restarts; a stale walk cannot
//! exist. CLAUDE.md names "search index" among the couplings never to
//! re-introduce when porting, so this is a standing ruling rather than a fresh
//! call — and it keeps an app with no database at all from growing one.
//!
//! Bounded rather than complete. Every cap below reports itself in the
//! response, so the UI can say the results were capped instead of quietly
//! implying it found everything.

use std::fs;
use std::path::Path;
use std::time::Instant;

use tauri::State;

use crate::commands::workspace_commands::{FILE_EXTS, SKIP_DIRS};
use crate::error::AppError;
use crate::state::AppState;

/// In FILE_EXTS because it RENDERS, not because it is text. `read_to_string`
/// would reject it anyway; naming it here skips the read, and keeps the reason
/// written down. Guarded against FILE_EXTS by check-ext-sync.
const SEARCH_SKIP_EXTS: &[&str] = &["pdf"];

const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;
const MAX_MATCHES_PER_FILE: usize = 20;
const MAX_MATCHES_TOTAL: usize = 500;
const MAX_LINE_CHARS: usize = 300;
/// Chars kept before the match when a long line is windowed.
const LEAD_CONTEXT_CHARS: usize = 40;
/// The same depth cap the tree walk uses — the two must see one workspace.
const MAX_DEPTH: usize = 12;

#[derive(Debug, Clone, serde::Serialize)]
pub struct ContentMatch {
    /// 0-based, the form the editor's line jump takes.
    pub line: usize,
    /// CHAR offset of the match within `text` — not bytes, because the
    /// frontend slices a JS string — and its length in chars.
    pub col: usize,
    pub len: usize,
    /// The matching line, windowed around the hit. `col` is relative to THIS
    /// string, so the frontend highlights without re-searching and the two
    /// sides cannot disagree about what matched.
    pub text: String,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct FileMatches {
    pub path: String,
    /// Filename WITH extension — the palette shows names the same way.
    pub title: String,
    /// The rows to show — one per matching line, capped. Deliberately NOT the
    /// whole story: `lines` and `occurrences` are complete, so the header can
    /// say what was found even when the list below it is trimmed.
    pub matches: Vec<ContentMatch>,
    /// Every line holding a match, counted past the row cap.
    pub lines: usize,
    /// Every occurrence, counted past the row cap — more than `lines` when a
    /// line holds the term twice.
    pub occurrences: usize,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResponse {
    pub files: Vec<FileMatches>,
    pub files_scanned: usize,
    pub total_matches: usize,
    /// The walk stopped early on MAX_MATCHES_TOTAL — the results are a prefix,
    /// not the whole answer.
    pub truncated: bool,
    pub elapsed_ms: u64,
}

/// Case folding for one char.
///
/// Takes the FIRST char of the lowercase mapping, which is exact for the 1:1
/// mappings (Latin, Greek, Cyrillic) and leaves the rare 1:N ones (German ß,
/// Turkish dotted I) effectively case-sensitive. The alternative — lowercasing
/// whole strings before matching — shifts every offset after such a char, and
/// an offset that lies is worse than a match that is missed.
fn folded(c: char, case_sensitive: bool) -> char {
    if case_sensitive {
        c
    } else {
        c.to_lowercase().next().unwrap_or(c)
    }
}

/// Where the first occurrence of an already-folded needle starts, and how many
/// there are on this line.
///
/// Non-overlapping, advancing by the needle's own length — the same walk
/// CodeMirror's search cursor makes, so the count the palette shows for a file
/// and the count the status bar shows once you open it are the same number
/// arrived at the same way.
fn occurrences_in(hay: &[char], needle: &[char], case_sensitive: bool) -> (Option<usize>, usize) {
    if needle.is_empty() || needle.len() > hay.len() {
        return (None, 0);
    }
    let (mut first, mut count, mut start) = (None, 0usize, 0usize);
    while start + needle.len() <= hay.len() {
        if (0..needle.len()).all(|i| folded(hay[start + i], case_sensitive) == needle[i]) {
            if first.is_none() {
                first = Some(start);
            }
            count += 1;
            start += needle.len();
        } else {
            start += 1;
        }
    }
    (first, count)
}

/// One ROW per matching line, at its first occurrence — the row's action is
/// "jump to this line", so a line naming the query three times is one place to
/// go, not three — plus how many times it actually occurs there, which is what
/// lets the file's header report matches and lines as one sentence instead of
/// one number whose units the reader has to know.
fn scan_line(
    line: &str,
    line_no: usize,
    needle: &[char],
    case_sensitive: bool,
) -> Option<(ContentMatch, usize)> {
    let chars: Vec<char> = line.chars().collect();
    let (first, occurrences) = occurrences_in(&chars, needle, case_sensitive);
    let at = first?;

    // Window around the hit. A 4000-char minified line with its match at 3800
    // must not come back as the first 300 chars plus an offset pointing off
    // the end of them.
    let indent = chars.iter().take_while(|c| c.is_whitespace()).count();
    let mut start = at.saturating_sub(LEAD_CONTEXT_CHARS);
    // Skip the indentation, unless the match is inside it.
    if at >= indent && start < indent {
        start = indent;
    }
    let end = chars.len().min(start + MAX_LINE_CHARS);

    let mut text: String = chars[start..end].iter().collect();
    let mut col = at - start;
    // A match running past the window edge is clipped, never over-reported.
    let len = needle.len().min(end.saturating_sub(at));

    // The ellipsis means "content was cut", so dropping indentation does not
    // earn one — only skipping past something worth reading does.
    if start > indent {
        text.insert(0, '…');
        col += 1;
    }
    if end < chars.len() {
        text.push('…');
    }

    Some((ContentMatch { line: line_no, col, len, text }, occurrences))
}

struct Scan<'a> {
    needle: &'a [char],
    case_sensitive: bool,
    files: Vec<FileMatches>,
    files_scanned: usize,
    total_matches: usize,
    truncated: bool,
}

impl Scan<'_> {
    /// Matches remaining before the global cap.
    fn budget(&self) -> usize {
        MAX_MATCHES_TOTAL.saturating_sub(self.total_matches)
    }

    fn scan_file(&mut self, path: &Path, title: String) {
        let Ok(content) = fs::read_to_string(path) else {
            // Not UTF-8, or gone since the walk saw it. Either way the scan
            // steps over it — a search that dies because one file is odd is
            // the same failure shape as a save dying for want of a git repo.
            return;
        };
        self.files_scanned += 1;

        let cap = MAX_MATCHES_PER_FILE.min(self.budget());
        let mut matches = Vec::new();
        let mut lines = 0usize;
        let mut occurrences = 0usize;
        // The whole file is walked even once the row cap is reached: the rows
        // are what you can click, but the counts are what the header claims,
        // and a claim that stopped counting at twenty would be a guess wearing
        // a number's clothes.
        for (i, line) in content.lines().enumerate() {
            let Some((m, n)) = scan_line(line, i, self.needle, self.case_sensitive) else {
                continue;
            };
            lines += 1;
            occurrences += n;
            if matches.len() < cap {
                matches.push(m);
            }
        }
        if matches.is_empty() {
            return;
        }
        self.total_matches += matches.len();
        if self.total_matches >= MAX_MATCHES_TOTAL {
            self.truncated = true;
        }
        self.files.push(FileMatches {
            path: path.to_string_lossy().to_string(),
            title,
            matches,
            lines,
            occurrences,
        });
    }

    fn walk(&mut self, dir: &Path, depth: usize) {
        if depth > MAX_DEPTH || self.budget() == 0 {
            return;
        }
        let Ok(entries) = fs::read_dir(dir) else {
            return;
        };
        // Sorted, so results arrive in a stable order rather than whatever the
        // filesystem happened to hand back.
        let mut sorted: Vec<_> = entries.flatten().collect();
        sorted.sort_by_key(|e| e.file_name().to_string_lossy().to_lowercase());

        for entry in sorted {
            if self.budget() == 0 {
                return;
            }
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            // The same exclusions the tree walk applies, so the scan can never
            // report a hit in a file the workspace does not show.
            if name.starts_with('.') || SKIP_DIRS.contains(&name.as_str()) {
                continue;
            }
            if path.is_dir() {
                self.walk(&path, depth + 1);
                continue;
            }
            let ext = path
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("")
                .to_lowercase();
            if !FILE_EXTS.contains(&ext.as_str()) || SEARCH_SKIP_EXTS.contains(&ext.as_str()) {
                continue;
            }
            if entry.metadata().map(|m| m.len()).unwrap_or(0) > MAX_FILE_BYTES {
                continue;
            }
            self.scan_file(&path, name);
        }
    }
}

/// Literal substring search across the workspace, case-insensitive by default.
///
/// `async` so Tauri runs it off the main thread, and the work itself goes to
/// `spawn_blocking` rather than occupying an async worker — this is a
/// filesystem walk that reads every file it does not skip, and on a large
/// vault that is seconds, not milliseconds.
#[tauri::command]
pub async fn search_workspace(
    state: State<'_, AppState>,
    query: String,
    case_sensitive: bool,
) -> Result<SearchResponse, AppError> {
    let root = state.workspace_path()?;
    let needle: Vec<char> = query.chars().map(|c| folded(c, case_sensitive)).collect();

    if needle.is_empty() {
        return Ok(SearchResponse {
            files: Vec::new(),
            files_scanned: 0,
            total_matches: 0,
            truncated: false,
            elapsed_ms: 0,
        });
    }

    tauri::async_runtime::spawn_blocking(move || {
        let started = Instant::now();
        let mut scan = Scan {
            needle: &needle,
            case_sensitive,
            files: Vec::new(),
            files_scanned: 0,
            total_matches: 0,
            truncated: false,
        };
        scan.walk(&root, 0);
        SearchResponse {
            files: scan.files,
            files_scanned: scan.files_scanned,
            total_matches: scan.total_matches,
            truncated: scan.truncated,
            elapsed_ms: started.elapsed().as_millis() as u64,
        }
    })
    .await
    .map_err(|e| AppError::Config(format!("search task failed: {e}")))
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct FileStat {
    pub path: String,
    pub lines: usize,
    pub chars: usize,
    pub words: usize,
}

/// Size counts for a set of files, taken where the bytes already are.
///
/// The palette wants three numbers per file, not the file — reading fifty
/// documents across IPC to count their lines would cost megabytes to learn
/// kilobytes. The token ESTIMATE is not computed here: that formula lives in
/// lib/tokens on the frontend, shared with the status bar, and a second copy
/// in Rust would eventually describe the same file with a different number.
///
/// Anything uncountable is silently omitted — too large, not UTF-8, or gone
/// since the tree saw it. A missing row renders as no column at all, which is
/// honest, rather than as a zero, which is a lie.
#[tauri::command]
pub async fn file_stats(paths: Vec<String>) -> Result<Vec<FileStat>, AppError> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut out = Vec::with_capacity(paths.len());
        for path in paths {
            let p = Path::new(&path);
            if fs::metadata(p).map(|m| m.len()).unwrap_or(u64::MAX) > MAX_FILE_BYTES {
                continue;
            }
            let Ok(content) = fs::read_to_string(p) else {
                continue;
            };
            // Matches the status bar's own word split exactly (space, newline,
            // tab, CR — not the whole Unicode whitespace class), so the two
            // surfaces cannot report different sizes for one file.
            let mut words = 0usize;
            let mut in_word = false;
            for c in content.chars() {
                if matches!(c, ' ' | '\n' | '\t' | '\r') {
                    in_word = false;
                } else if !in_word {
                    words += 1;
                    in_word = true;
                }
            }
            out.push(FileStat {
                path,
                // Newlines plus one, NOT `lines().count()`: the status bar
                // counts this way, and the two differ by one on every file
                // that ends with a newline — which is most of them.
                lines: content.bytes().filter(|b| *b == b'\n').count() + 1,
                chars: content.chars().count(),
                words,
            });
        }
        out
    })
    .await
    .map_err(|e| AppError::Config(format!("file stats task failed: {e}")))
}

#[cfg(test)]
mod scan_tests {
    use super::{folded, scan_line};

    /// Everything the frontend draws comes from `text` + `col` + `len`, so a
    /// test that asserts on the highlighted SLICE tests what the reader sees.
    fn hit(line: &str, needle: &str, case_sensitive: bool) -> (String, String) {
        let folded_needle: Vec<char> = needle.chars().map(|c| folded(c, case_sensitive)).collect();
        let (m, _) = scan_line(line, 0, &folded_needle, case_sensitive).expect("expected a match");
        let chars: Vec<char> = m.text.chars().collect();
        (
            m.text.clone(),
            chars[m.col..m.col + m.len].iter().collect(),
        )
    }

    fn misses(line: &str, needle: &str, case_sensitive: bool) -> bool {
        let folded_needle: Vec<char> = needle.chars().map(|c| folded(c, case_sensitive)).collect();
        scan_line(line, 0, &folded_needle, case_sensitive).is_none()
    }

    #[test]
    fn highlights_the_query_itself() {
        let (_, marked) = hit("the quick brown fox", "quick", false);
        assert_eq!(marked, "quick");
    }

    #[test]
    fn folds_case_by_default_and_respects_it_when_asked() {
        assert_eq!(hit("The Quick Fox", "quick", false).1, "Quick");
        assert!(misses("The Quick Fox", "quick", true));
    }

    /// Offsets are CHAR indices, not bytes — a multi-byte char before the
    /// match must not shift the highlight.
    #[test]
    fn counts_chars_not_bytes() {
        let (_, marked) = hit("héllo wörld naïve", "naïve", false);
        assert_eq!(marked, "naïve");
    }

    /// Indentation is dropped from the row, and the offset has to follow it
    /// rather than keep pointing at the raw line.
    #[test]
    fn drops_indentation_without_stranding_the_offset() {
        let (text, marked) = hit("            let x = needle();", "needle", false);
        assert!(text.starts_with("let x"), "got {text:?}");
        assert_eq!(marked, "needle");
    }

    /// ...but not when the match IS the indentation, which would otherwise
    /// window the line past its own hit.
    #[test]
    fn keeps_indentation_when_the_match_is_inside_it() {
        let (_, marked) = hit("      indented", "   ", false);
        assert_eq!(marked, "   ");
    }

    /// A long line is windowed around the hit. Returning its first 300 chars
    /// with an offset of 3800 is the bug this guards.
    #[test]
    fn windows_a_long_line_around_the_match() {
        let mut line = "x".repeat(3800);
        line.push_str("needle");
        line.push_str(&"y".repeat(3800));
        let (text, marked) = hit(&line, "needle", false);
        assert_eq!(marked, "needle");
        assert!(text.starts_with('…'), "expected a leading ellipsis, got {:?}", &text[..8]);
        assert!(text.ends_with('…'));
        // The window itself stays bounded: 300 chars plus the two ellipses.
        assert!(text.chars().count() <= 302, "window was {} chars", text.chars().count());
    }

    /// A match that starts inside the window but runs past its edge is
    /// clipped, so col + len can never address past the end of `text`.
    #[test]
    fn clips_a_match_running_past_the_window_edge() {
        let needle = "z".repeat(400);
        let line = format!("prefix {needle}");
        let folded_needle: Vec<char> = needle.chars().collect();
        let (m, _) = scan_line(&line, 0, &folded_needle, true).expect("expected a match");
        assert!(m.col + m.len <= m.text.chars().count());
    }

    #[test]
    fn reports_no_match_rather_than_an_empty_one() {
        assert!(misses("nothing to see", "absent", false));
    }
}

#[cfg(test)]
mod walk_tests {
    use super::{folded, Scan, MAX_FILE_BYTES, MAX_MATCHES_PER_FILE};
    use std::fs;
    use std::path::Path;

    /// Run a scan over a fixture tree and report which FILES it reached.
    fn hits(root: &Path, query: &str) -> Vec<String> {
        let needle: Vec<char> = query.chars().map(|c| folded(c, false)).collect();
        let mut scan = Scan {
            needle: &needle,
            case_sensitive: false,
            files: Vec::new(),
            files_scanned: 0,
            total_matches: 0,
            truncated: false,
        };
        scan.walk(root, 0);
        let mut names: Vec<String> = scan.files.into_iter().map(|f| f.title).collect();
        names.sort();
        names
    }

    /// The scan must see exactly what the tree sees — the same SKIP_DIRS, the
    /// same dotfile rule, the same FILE_EXTS — or it reports hits in files the
    /// workspace will not show, and no row can open them.
    #[test]
    fn honours_the_tree_exclusions() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::write(root.join("kept.md"), "needle here").unwrap();
        fs::write(root.join("kept.rs"), "needle here").unwrap();
        // Not in FILE_EXTS.
        fs::write(root.join("skipped.bin"), "needle here").unwrap();
        // In FILE_EXTS because it RENDERS, never because it is text.
        fs::write(root.join("skipped.pdf"), "needle here").unwrap();
        fs::create_dir(root.join("node_modules")).unwrap();
        fs::write(root.join("node_modules").join("dep.md"), "needle here").unwrap();
        fs::create_dir(root.join(".hidden")).unwrap();
        fs::write(root.join(".hidden").join("secret.md"), "needle here").unwrap();

        assert_eq!(hits(root, "needle"), vec!["kept.md", "kept.rs"]);
    }

    #[test]
    fn descends_into_nested_folders() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let deep = root.join("a").join("b");
        fs::create_dir_all(&deep).unwrap();
        fs::write(deep.join("buried.md"), "a needle in there").unwrap();

        assert_eq!(hits(root, "needle"), vec!["buried.md"]);
    }

    /// A file too large to be worth reading is stepped over rather than
    /// stalling the scan behind it.
    #[test]
    fn steps_over_a_file_past_the_size_cap() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let mut huge = String::from("needle\n");
        huge.push_str(&"x".repeat(MAX_FILE_BYTES as usize + 1));
        fs::write(root.join("huge.md"), huge).unwrap();
        fs::write(root.join("small.md"), "needle").unwrap();

        assert_eq!(hits(root, "needle"), vec!["small.md"]);
    }

    /// Per-file capping has to SAY it capped — a row count that silently
    /// stops at 20 reads as "that is all of them".
    #[test]
    fn flags_a_file_holding_more_matches_than_it_returns() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let body = "needle\n".repeat(MAX_MATCHES_PER_FILE + 5);
        fs::write(root.join("many.md"), body).unwrap();

        let needle: Vec<char> = "needle".chars().collect();
        let mut scan = Scan {
            needle: &needle,
            case_sensitive: false,
            files: Vec::new(),
            files_scanned: 0,
            total_matches: 0,
            truncated: false,
        };
        scan.walk(root, 0);

        assert_eq!(scan.files.len(), 1);
        assert_eq!(scan.files[0].matches.len(), MAX_MATCHES_PER_FILE);
        // The ROWS are capped; the counts are not.
        assert_eq!(scan.files[0].lines, MAX_MATCHES_PER_FILE + 5);
        assert_eq!(scan.files[0].occurrences, MAX_MATCHES_PER_FILE + 5);
    }
}
