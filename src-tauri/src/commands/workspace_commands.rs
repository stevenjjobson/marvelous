use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;

use tauri::State;

use crate::commands::off_main;
use crate::error::AppError;
use crate::git;
use crate::state::AppState;

/// Directories never worth walking for a markdown workspace. Read through
/// `is_skipped_name`, never directly.
const SKIP_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    "dist",
    ".venv",
    "venv",
    "__pycache__",
    ".next",
    "build",
];

/// Extensions surfaced in the file tree. Markdown is the product; the
/// structured-text + code set matches what the editor can display (code
/// parses via @codemirror/language-data, keep in sync with CODE_EXTS in
/// src/stores/editorStore.ts) and pdf/html/htm open as viewer tabs
/// (viewerKindForPath, same file).
/// Shared with the content scan (search_commands), which subtracts its own
/// SEARCH_SKIP_EXTS from this — the scan must never reach a file the tree
/// does not show.
pub(crate) const FILE_EXTS: &[&str] = &[
    "md", "markdown", "yaml", "yml", "json", "toml", "txt",
    "js", "jsx", "ts", "tsx", "py", "rs", "go", "java",
    "c", "cpp", "h", "cs", "sh", "ps1", "css", "sql", "xml",
    "pdf", "html", "htm",
];

/// Whether a file or folder of this name is outside the workspace as the app
/// presents it. One predicate for the tree walk, the markdown walk, the
/// content scan and the tree watcher, so all four see one workspace.
pub(crate) fn is_skipped_name(name: &str) -> bool {
    name.starts_with('.') || SKIP_DIRS.contains(&name)
}

/// Whether the tree shows files of this path's type.
pub(crate) fn has_shown_ext(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| FILE_EXTS.contains(&e.to_lowercase().as_str()))
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct FileNode {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub children: Vec<FileNode>,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct WorkspaceInfo {
    pub path: String,
    pub name: String,
    /// Present exactly when the folder sits inside a git repository —
    /// the frontend keys every git surface off this being non-null.
    pub git: Option<git::GitStatus>,
}

fn workspace_info(path: &Path) -> WorkspaceInfo {
    let git_status = git::open_repo(path)
        .ok()
        .and_then(|repo| git::repo_status(&repo).ok());
    WorkspaceInfo {
        path: path.to_string_lossy().to_string(),
        name: path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| path.to_string_lossy().to_string()),
        git: git_status,
    }
}

/// Open a folder as the active workspace. Never initializes git — repo
/// detection only.
#[tauri::command]
pub fn open_workspace(state: State<AppState>, path: String) -> Result<WorkspaceInfo, AppError> {
    let p = PathBuf::from(&path);
    if !p.is_dir() {
        return Err(AppError::FileNotFound(path));
    }
    *state.workspace.lock().unwrap() = Some(p.clone());
    Ok(workspace_info(&p))
}

/// Current workspace info (None when nothing is open yet).
#[tauri::command]
pub fn get_workspace(state: State<AppState>) -> Option<WorkspaceInfo> {
    state
        .workspace
        .lock()
        .unwrap()
        .as_ref()
        .map(|p| workspace_info(p))
}

fn walk(dir: &Path, depth: usize) -> Vec<FileNode> {
    if depth > 12 {
        return Vec::new();
    }
    let mut dirs: Vec<FileNode> = Vec::new();
    let mut files: Vec<FileNode> = Vec::new();

    let entries = match fs::read_dir(dir) {
        Ok(e) => e,
        Err(_) => return Vec::new(),
    };

    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if is_skipped_name(&name) {
            continue;
        }
        if path.is_dir() {
            let children = walk(&path, depth + 1);
            // Folders render whether or not they hold anything displayable.
            // Pruning the empty ones hid a folder the user had just created —
            // so the typo they wanted to fix was in a row that did not exist.
            // It also hid asset folders, which are worth being able to reach.
            dirs.push(FileNode {
                name,
                path: path.to_string_lossy().to_string(),
                is_dir: true,
                children,
            });
        } else {
            if has_shown_ext(&path) {
                files.push(FileNode {
                    name,
                    path: path.to_string_lossy().to_string(),
                    is_dir: false,
                    children: Vec::new(),
                });
            }
        }
    }

    dirs.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    files.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    dirs.extend(files);
    dirs
}

/// Recursive tree of displayable files under the workspace.
#[tauri::command]
pub async fn list_workspace_files(state: State<'_, AppState>) -> Result<Vec<FileNode>, AppError> {
    let root = state.workspace_path()?;
    // Cleared BEFORE the walk: a change landing mid-walk must set it again and
    // announce itself, because this walk may already have passed that folder.
    state.tree_dirty.store(false, Ordering::SeqCst);
    off_main(move || walk(&root, 0)).await
}

/// One level of a directory, for the Explorer sidebar's lazy tree. Unlike
/// list_workspace_files (which walks the whole workspace up front), the
/// Explorer expands one directory per call — the user's home tree is far
/// too large to walk eagerly.
#[derive(Debug, Clone, serde::Serialize)]
pub struct DirEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
}

/// User home directory — the Explorer tree's root.
#[tauri::command]
pub fn get_home_dir() -> Result<String, AppError> {
    dirs::home_dir()
        .map(|p| p.to_string_lossy().to_string())
        .ok_or_else(|| AppError::Config("no home directory".into()))
}

/// List one directory level, Windows-Explorer-faithful: ALL subdirectories
/// (dot-prefixed and noise dirs included — expansion is lazy, so a huge
/// node_modules costs nothing until opened) plus displayable files,
/// dirs-first alphabetical. `path` defaults to home.
#[tauri::command]
pub async fn list_dir(path: Option<String>) -> Result<Vec<DirEntry>, AppError> {
    off_main(move || list_one_level(path)).await?
}

fn list_one_level(path: Option<String>) -> Result<Vec<DirEntry>, AppError> {
    let dir = match path {
        Some(p) => PathBuf::from(p),
        None => dirs::home_dir().ok_or_else(|| AppError::Config("no home directory".into()))?,
    };
    if !dir.is_dir() {
        return Err(AppError::FileNotFound(dir.to_string_lossy().to_string()));
    }

    let mut dirs_out: Vec<DirEntry> = Vec::new();
    let mut files_out: Vec<DirEntry> = Vec::new();
    for entry in fs::read_dir(&dir)?.flatten() {
        let p = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if p.is_dir() {
            dirs_out.push(DirEntry {
                name,
                path: p.to_string_lossy().to_string(),
                is_dir: true,
            });
        } else {
            if has_shown_ext(&p) {
                files_out.push(DirEntry {
                    name,
                    path: p.to_string_lossy().to_string(),
                    is_dir: false,
                });
            }
        }
    }
    dirs_out.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    files_out.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    dirs_out.extend(files_out);
    Ok(dirs_out)
}

/// Available drive roots, for the Explorer's "This PC" section. Windows:
/// probe A:..Z:. Elsewhere: the filesystem root.
/// True when this folder is an Obsidian vault. Identified the way Obsidian
/// itself identifies one — a .obsidian config directory at the folder root —
/// so it needs no heuristics and stays correct for a vault that has never
/// been opened here.
///
/// One stat, cheap enough to run per pin on every refresh sweep.
#[tauri::command]
pub fn is_obsidian_vault(path: String) -> Result<bool, AppError> {
    Ok(std::path::PathBuf::from(&path).join(".obsidian").is_dir())
}

#[tauri::command]
pub fn list_drives() -> Vec<DirEntry> {
    #[cfg(target_os = "windows")]
    {
        (b'A'..=b'Z')
            .filter_map(|letter| {
                let root = format!("{}:\\", letter as char);
                if PathBuf::from(&root).is_dir() {
                    Some(DirEntry {
                        name: format!("{}:", letter as char),
                        path: root,
                        is_dir: true,
                    })
                } else {
                    None
                }
            })
            .collect()
    }
    #[cfg(not(target_os = "windows"))]
    {
        vec![DirEntry {
            name: "/".to_string(),
            path: "/".to_string(),
            is_dir: true,
        }]
    }
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct MarkdownFileEntry {
    /// Filename stem — the wikilink target form.
    pub title: String,
    pub path: String,
}

fn collect_markdown(dir: &Path, depth: usize, out: &mut Vec<MarkdownFileEntry>) {
    if depth > 12 {
        return;
    }
    let entries = match fs::read_dir(dir) {
        Ok(e) => e,
        Err(_) => return,
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if is_skipped_name(&name) {
            continue;
        }
        if path.is_dir() {
            collect_markdown(&path, depth + 1, out);
        } else if matches!(
            path.extension().and_then(|e| e.to_str()),
            Some("md") | Some("markdown")
        ) {
            out.push(MarkdownFileEntry {
                title: path
                    .file_stem()
                    .map(|s| s.to_string_lossy().to_string())
                    .unwrap_or_default(),
                path: path.to_string_lossy().to_string(),
            });
        }
    }
}

/// Flat list of every markdown file in the workspace — powers wikilink
/// autocomplete and wikilink click resolution.
#[tauri::command]
pub async fn list_markdown_files(
    state: State<'_, AppState>,
) -> Result<Vec<MarkdownFileEntry>, AppError> {
    let root = state.workspace_path()?;
    off_main(move || {
        let mut out = Vec::new();
        collect_markdown(&root, 0, &mut out);
        out.sort_by(|a, b| a.title.to_lowercase().cmp(&b.title.to_lowercase()));
        out
    })
    .await
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct Backlink {
    pub path: String,
    pub title: String,
    /// The line of text around the first reference.
    pub context: String,
}

/// Notes holding a markdown link, `[text](path/to/file.md)`, to the given file.
///
/// Wikilinks are not here: the pane takes those from the scan a rename uses
/// (get_wikilink_refs), so its count and the rename's are one number. Only real
/// links count. A filename merely mentioned in the text is not one, and most
/// folders hold many files called README.md.
#[tauri::command]
pub async fn get_markdown_backlinks(
    state: State<'_, AppState>,
    path: String,
) -> Result<Vec<Backlink>, AppError> {
    let root = state.workspace_path()?;
    off_main(move || markdown_backlinks(&root, Path::new(&path))).await
}

fn markdown_backlinks(root: &Path, target: &Path) -> Vec<Backlink> {
    let wanted = path_key(target);
    let mut files = Vec::new();
    collect_markdown(root, 0, &mut files);

    let mut out = Vec::new();
    for f in files {
        let from = Path::new(&f.path);
        if path_key(from) == wanted {
            continue;
        }
        let Ok(content) = fs::read_to_string(from) else {
            continue;
        };
        let hit = code_aware_lines(&content).into_iter().find(|l| {
            !l.fenced
                && markdown_targets(l.text)
                    .iter()
                    .any(|(at, t)| !l.is_code(*at) && link_points_at(t, from, root, &wanted))
        });
        if let Some(line) = hit {
            out.push(Backlink {
                title: f.title,
                context: line.text.trim().chars().take(200).collect(),
                path: f.path,
            });
        }
    }
    out
}

/// A path as something to compare: `.` and `..` folded, case ignored. Purely
/// textual, so it works for a target that does not exist.
fn path_key(path: &Path) -> String {
    let mut out = PathBuf::new();
    for part in path.components() {
        match part {
            std::path::Component::ParentDir => {
                out.pop();
            }
            std::path::Component::CurDir => {}
            other => out.push(other),
        }
    }
    out.to_string_lossy().replace('\\', "/").to_lowercase()
}

/// Every markdown link target on one line, with the byte offset of the link's
/// own punctuation: `](target)`, `](<target>)`, and `[id]: target`.
fn markdown_targets(line: &str) -> Vec<(usize, &str)> {
    let mut out = Vec::new();
    for (at, _) in line.match_indices("](") {
        if let Some(target) = link_destination(&line[at + 2..]) {
            out.push((at, target));
        }
    }
    // "[^1]: some text" is a footnote, and its first word is not a target.
    let t = line.trim_start();
    if t.starts_with('[') && !t.starts_with("[^") {
        if let Some(at) = line.find("]:") {
            // The first bracket pair on the line, or this is not a definition.
            if line.find(']') == Some(at) {
                if let Some(target) = link_destination(&line[at + 2..]) {
                    out.push((at, target));
                }
            }
        }
    }
    out
}

/// The destination at the start of `rest`: everything inside `<...>`, or up to
/// the first space or unbalanced `)`.
fn link_destination(rest: &str) -> Option<&str> {
    let rest = rest.trim_start();
    if let Some(inner) = rest.strip_prefix('<') {
        return inner.find('>').map(|end| &inner[..end]);
    }
    let mut depth = 0;
    let mut end = rest.len();
    for (i, c) in rest.char_indices() {
        match c {
            '(' => depth += 1,
            ')' if depth == 0 => {
                end = i;
                break;
            }
            ')' => depth -= 1,
            c if c.is_whitespace() => {
                end = i;
                break;
            }
            _ => {}
        }
    }
    (end > 0).then(|| &rest[..end])
}

/// Whether a link written in `from` opens the file `wanted` names.
///
/// Relative to the note first, as markdown defines it. A link that leads
/// nowhere from there is tried from the workspace root, which is how many docs
/// folders write theirs.
fn link_points_at(target: &str, from: &Path, root: &Path, wanted: &str) -> bool {
    let target = target.split(['#', '?']).next().unwrap_or("");
    // "https:", "mailto:". One letter before the colon is a drive, not a scheme.
    let has_scheme = target.split_once(':').is_some_and(|(scheme, _)| {
        scheme.len() > 1 && scheme.chars().all(|c| c.is_ascii_alphanumeric() || "+.-".contains(c))
    });
    if target.is_empty() || has_scheme {
        return false;
    }
    let target = percent_decode(target);
    let from_root = root.join(target.trim_start_matches(['/', '\\']));
    if target.starts_with(['/', '\\']) {
        return path_key(&from_root) == wanted;
    }
    let relative = from.parent().unwrap_or(root).join(&target);
    path_key(&relative) == wanted || (path_key(&from_root) == wanted && !relative.exists())
}

/// `my%20note.md` to `my note.md`. Anything that is not a valid escape is left
/// as written.
fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        let hex = |c: u8| (c as char).to_digit(16).map(|d| d as u8);
        match (b[i], b.get(i + 1).copied().and_then(hex), b.get(i + 2).copied().and_then(hex)) {
            (b'%', Some(hi), Some(lo)) => {
                out.push(hi * 16 + lo);
                i += 3;
            }
            (c, ..) => {
                out.push(c);
                i += 1;
            }
        }
    }
    String::from_utf8(out).unwrap_or_else(|_| s.to_string())
}

/// One wikilink occurrence, located precisely enough to rewrite.
///
/// Reports every occurrence with the byte span of the name itself, which is what
/// a rewrite needs and more than the Backlinks pane does.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WikiRefSpan {
    /// 1-based, for display only.
    pub line: usize,
    /// Inside a fenced block or inline code — offered for update, but never
    /// pre-selected.
    pub in_code: bool,
    /// Byte offset of the STEM within the file — not of the `[[`. Rewriting
    /// this span alone leaves any `|alias` and `#heading` untouched by
    /// construction, rather than by taking them apart and putting them back.
    pub offset: usize,
    pub len: usize,
    /// The stem as actually written, which may differ in case and separators
    /// from the filename it resolves to.
    pub stem: String,
    pub context: String,
}

/// One referencing file and everything in it that points at the target.
///
/// Grouped rather than flat because both consumers want it that way: the
/// review lists files, and the writer guards per file on `byte_len` — the
/// length this scan saw, which a flat list would have to repeat per span.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WikiFileRefs {
    pub path: String,
    pub title: String,
    pub byte_len: usize,
    pub refs: Vec<WikiRefSpan>,
}

/// Mirror of `wikiNormalize` in src/lib/wikilink.ts. The two must agree: this
/// side casts the net, that side decides what is actually caught.
fn wiki_normalize(s: &str) -> String {
    let lower = s.to_lowercase();
    let base = lower.strip_suffix(".md").unwrap_or(&lower);
    let mut out = String::with_capacity(base.len());
    let mut pending_sep = false;
    for c in base.chars() {
        if c.is_whitespace() || c == '_' || c == '-' {
            pending_sep = !out.is_empty();
        } else {
            if pending_sep {
                out.push('-');
                pending_sep = false;
            }
            out.push(c);
        }
    }
    out
}

/// A ``` or ~~~ fence marker on this line: the character and how many. A line
/// like "```code``` and text" is inline code, not a fence: after a backtick
/// marker, no more backticks may follow.
fn fence_marker(line: &str) -> Option<(char, usize)> {
    let t = line.trim_start();
    let c = t.chars().next()?;
    if c != '`' && c != '~' {
        return None;
    }
    let n = t.chars().take_while(|&x| x == c).count();
    if n < 3 || (c == '`' && t[n..].contains('`')) {
        None
    } else {
        Some((c, n))
    }
}

/// Byte ranges of inline code spans in one line. A run of N backticks opens a
/// span that the next run of exactly N closes; an unclosed run is not code.
fn inline_code_ranges(line: &str) -> Vec<(usize, usize)> {
    let b = line.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i < b.len() {
        if b[i] != b'`' {
            i += 1;
            continue;
        }
        let start = i;
        let mut open = 0;
        while i < b.len() && b[i] == b'`' {
            open += 1;
            i += 1;
        }
        let mut j = i;
        let mut closed = false;
        while j < b.len() {
            if b[j] != b'`' {
                j += 1;
                continue;
            }
            let mut run = 0;
            while j < b.len() && b[j] == b'`' {
                run += 1;
                j += 1;
            }
            if run == open {
                out.push((start, j));
                i = j;
                closed = true;
                break;
            }
        }
        if !closed {
            // Nothing closes this run, so no further span on the line can open.
            break;
        }
    }
    out
}

/// One line of a document and which parts of it are code.
struct CodeAwareLine<'a> {
    /// 1-based.
    number: usize,
    /// Byte offset of the line within the document.
    start: usize,
    /// Without its line ending.
    text: &'a str,
    /// Inside a fenced block, so all of it is code.
    fenced: bool,
    inline: Vec<(usize, usize)>,
}

impl CodeAwareLine<'_> {
    /// Whether the byte at `at` within this line is code.
    fn is_code(&self, at: usize) -> bool {
        self.fenced || self.inline.iter().any(|&(s, e)| at >= s && at < e)
    }
}

/// Every line except the fence markers themselves, which are never content.
fn code_aware_lines(content: &str) -> Vec<CodeAwareLine<'_>> {
    let mut out = Vec::new();
    let mut fence: Option<(char, usize)> = None;
    let mut next_start = 0usize;
    // split_inclusive keeps the terminator, so offsets accumulate identically
    // whether the file is LF or CRLF.
    for (idx, raw) in content.split_inclusive('\n').enumerate() {
        let text = raw.trim_end_matches(['\n', '\r']);
        let start = next_start;
        next_start += raw.len();

        let fenced = fence.is_some();
        match (fence, fence_marker(text)) {
            (Some((c, n)), Some((fc, fnum))) => {
                if fc == c && fnum >= n {
                    fence = None;
                }
                continue;
            }
            (None, Some(marker)) => {
                fence = Some(marker);
                continue;
            }
            _ => {}
        }
        let inline = if fenced { Vec::new() } else { inline_code_ranges(text) };
        out.push(CodeAwareLine { number: idx + 1, start, text, fenced, inline });
    }
    out
}

/// One hit inside one file. Pure text in, positions out — the half of the
/// scan with no filesystem in it, and so the half that can be tested.
struct ScanHit {
    line: usize,
    offset: usize,
    len: usize,
    stem: String,
    context: String,
    /// Inside a fenced block or an inline code span. Reported rather than
    /// dropped — see `scan_content`.
    in_code: bool,
}

/// Every wikilink in `content` whose stem normalizes to `wanted`.
///
/// Links inside a fenced block or an inline code span are FLAGGED, not
/// dropped. Rewriting a `[[note]]` someone quoted as an example is usually a
/// corruption rather than an update — but "usually" is the operator's call to
/// make, and silently declining to update something is the same failure as
/// silently updating it: the app decided alone and did not say so. The review
/// surfaces them unticked (operator ruling 2026-08-31).
fn scan_content(content: &str, wanted: &str) -> Vec<ScanHit> {
    let mut hits = Vec::new();
    for l in code_aware_lines(content) {
        let line = l.text;
        let mut k = 0usize;
        while let Some(open_rel) = line[k..].find("[[") {
            let open = k + open_rel;
            let Some(close_rel) = line[open + 2..].find("]]") else {
                break;
            };
            let close = open + 2 + close_rel;
            k = close + 2;
            let inner = &line[open + 2..close];
            // The TS pattern excludes ']' from both halves; a stray one means
            // this is not a wikilink.
            if inner.contains(']') {
                continue;
            }
            let target = inner.split('|').next().unwrap_or("");
            let before_hash = target.split('#').next().unwrap_or("");
            let lead = before_hash.len() - before_hash.trim_start().len();
            let stem = before_hash.trim();
            if stem.is_empty() || wiki_normalize(stem) != wanted {
                continue;
            }
            hits.push(ScanHit {
                line: l.number,
                offset: l.start + open + 2 + lead,
                len: stem.len(),
                stem: stem.to_string(),
                context: line.trim().chars().take(200).collect(),
                in_code: l.is_code(open),
            });
        }
    }
    hits
}

/// Every wikilink in the workspace whose stem could name `path`.
///
/// A PRE-FILTER, deliberately: it matches on the normalized stem and stops
/// there. Resolution — deciding which file a target actually points at when
/// two folders each hold a `notes.md` — stays in TS as the one rule shared
/// with click-to-open, rather than becoming a second implementation here that
/// could disagree with it. Normalized equality is a superset of what that rule
/// can resolve, which is what makes the narrowing on the other side safe.
///
/// Skips the target file itself: its own path is changing, so a self-reference
/// recorded here would carry a stale path by the time anything applied it.
#[tauri::command]
pub async fn get_wikilink_refs(
    state: State<'_, AppState>,
    path: String,
) -> Result<Vec<WikiFileRefs>, AppError> {
    let root = state.workspace_path()?;
    off_main(move || wikilink_refs(&root, &path)).await
}

fn wikilink_refs(root: &Path, path: &str) -> Vec<WikiFileRefs> {
    let wanted = wiki_normalize(
        &Path::new(path)
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_default(),
    );
    if wanted.is_empty() {
        return Vec::new();
    }

    let mut files = Vec::new();
    collect_markdown(root, 0, &mut files);

    let mut out = Vec::new();
    for f in files {
        if f.path.eq_ignore_ascii_case(path) {
            continue;
        }
        let Ok(content) = fs::read_to_string(&f.path) else {
            continue;
        };
        let refs: Vec<WikiRefSpan> = scan_content(&content, &wanted)
            .into_iter()
            .map(|hit| WikiRefSpan {
                line: hit.line,
                in_code: hit.in_code,
                offset: hit.offset,
                len: hit.len,
                stem: hit.stem,
                context: hit.context,
            })
            .collect();
        if refs.is_empty() {
            continue;
        }
        out.push(WikiFileRefs {
            path: f.path,
            title: f.title,
            byte_len: content.len(),
            refs,
        });
    }
    out
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct TextRewrite {
    pub text: String,
    pub replaced: usize,
}

/// Rewrite links in TEXT rather than in a file — the unsaved-buffer path.
///
/// Runs the SAME scanner `get_wikilink_refs` does, so a buffer and a file can
/// never disagree about what counts as a link or about what sits inside a code
/// fence. The alternative was a second fence implementation in TS, which is the
/// drift this whole arc exists to remove.
///
/// `stems` carries the exact spellings the caller resolved to the renamed file,
/// because resolution is per-stem: `[[notes]]` and `[[Notes]]` normalize alike
/// but can point at different files when one of them matches a filename
/// exactly. Matching on the normalized form alone would rewrite both.
#[tauri::command]
pub fn rewrite_text_links(
    content: String,
    old_stem: String,
    stems: Vec<String>,
    new_stem: String,
    include_body: bool,
    include_code: bool,
) -> Result<TextRewrite, AppError> {
    let wanted = wiki_normalize(&old_stem);
    if wanted.is_empty() || (!include_body && !include_code) {
        return Ok(TextRewrite {
            text: content,
            replaced: 0,
        });
    }
    let mut hits: Vec<ScanHit> = scan_content(&content, &wanted)
        .into_iter()
        .filter(|h| {
            stems.iter().any(|s| s == &h.stem)
                && if h.in_code { include_code } else { include_body }
        })
        .collect();
    // Descending, so replacing one span cannot move the next.
    hits.sort_by(|a, b| b.offset.cmp(&a.offset));
    let replaced = hits.len();
    let mut text = content;
    for h in hits {
        text.replace_range(h.offset..h.offset + h.len, &new_stem);
    }
    Ok(TextRewrite { text, replaced })
}

#[cfg(test)]
mod wikilink_tests {
    use super::*;

    /// The offset must land on the stem itself, not on the brackets — that is
    /// what lets a rewrite leave an alias and a heading alone.
    fn spans<'a>(src: &'a str, wanted: &str) -> Vec<&'a str> {
        scan_content(src, wanted)
            .iter()
            .map(|h| &src[h.offset..h.offset + h.len])
            .collect()
    }

    /// Titles of the notes whose markdown links reach `target`.
    fn linking_to(files: &[(&str, &str)], target: &str) -> Vec<String> {
        let dir = tempfile::tempdir().unwrap();
        for (name, text) in files {
            let path = dir.path().join(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        }
        let mut out: Vec<String> = markdown_backlinks(dir.path(), &dir.path().join(target))
            .into_iter()
            .map(|b| path_key(Path::new(&b.path).strip_prefix(dir.path()).unwrap()))
            .collect();
        out.sort();
        out
    }

    #[test]
    fn a_mention_is_not_a_link() {
        let files = [
            ("readme.md", "# Target"),
            ("a.md", "Start here (see README.md) or readme.md#setup."),
            ("b.md", "[guide](guide-readme.md)"),
            ("c.md", "`[x](readme.md)` is how you write one\n```\n[x](readme.md)\n```\n"),
            ("d.md", "[web](https://example.com/readme.md) [mail](mailto:a@readme.md)"),
            ("readme/self.md", "[[readme]]"),
            ("e.md", "Text[^1]\n\n[^1]: readme.md explains this\n"),
        ];
        assert!(linking_to(&files, "readme.md").is_empty());
    }

    #[test]
    fn finds_every_way_of_writing_a_markdown_link() {
        let files = [
            ("docs/my note (1).md", "# Target"),
            ("docs/same.md", "[x](my%20note%20(1).md)"),
            ("docs/angle.md", "[x](<my note (1).md> \"a title\")"),
            ("docs/heading.md", "[x](./my%20note%20(1).md#part)"),
            ("docs/ref.md", "[x][n]\n\n[n]: my%20note%20(1).md\n"),
            ("up/one.md", "[x](../docs/MY%20note%20(1).md)"),
            ("up/root.md", "[x](docs/my%20note%20(1).md)"),
            ("up/slash.md", "[x](/docs/my%20note%20(1).md)"),
            ("up/wrong.md", "[x](my%20note%20(1).md)"),
        ];
        assert_eq!(
            linking_to(&files, "docs/my note (1).md"),
            ["docs/angle.md", "docs/heading.md", "docs/ref.md", "docs/same.md", "up/one.md", "up/root.md", "up/slash.md"]
        );
    }

    #[test]
    fn a_link_belongs_to_the_file_it_opens_not_its_namesake() {
        let files = [
            ("notes.md", "# Root"),
            ("sub/notes.md", "# Sub"),
            ("sub/a.md", "[x](notes.md)"),
            ("b.md", "[x](notes.md)"),
        ];
        assert_eq!(linking_to(&files, "notes.md"), ["b.md"]);
        assert_eq!(linking_to(&files, "sub/notes.md"), ["sub/a.md"]);
    }

    #[test]
    fn normalizes_spaces_underscores_and_hyphens_alike() {
        assert_eq!(wiki_normalize("Some Note"), "some-note");
        assert_eq!(wiki_normalize("some_note"), "some-note");
        assert_eq!(wiki_normalize("Some--Note.md"), "some-note");
        assert_eq!(wiki_normalize("  spaced  out  "), "spaced-out");
    }

    #[test]
    fn offset_covers_the_stem_only() {
        let src = "see [[note]] and [[note|the alias]] and [[note#heading]]\n";
        assert_eq!(spans(src, "note"), vec!["note", "note", "note"]);
    }

    #[test]
    fn tolerates_padding_inside_the_brackets() {
        let src = "a [[ note ]] b\n";
        assert_eq!(spans(src, "note"), vec!["note"]);
    }

    /// Fenced links are FLAGGED, not dropped — the review offers them
    /// unticked rather than deciding for the operator.
    #[test]
    fn flags_fenced_blocks_without_dropping_them() {
        let src = "[[note]]\n```\n[[note]]\n```\n[[note]]\n";
        let hits = scan_content(src, "note");
        assert_eq!(hits.len(), 3);
        assert_eq!(
            hits.iter().map(|h| h.in_code).collect::<Vec<_>>(),
            vec![false, true, false]
        );
    }

    #[test]
    fn flags_inline_code() {
        let src = "real [[note]] but `[[note]]` is an example\n";
        let hits = scan_content(src, "note");
        assert_eq!(hits.len(), 2);
        assert_eq!(hits[0].offset, 7);
        assert!(!hits[0].in_code);
        assert!(hits[1].in_code);
    }

    /// The fence markers themselves are delimiters, never content — so a
    /// closing marker must not be scanned as an ordinary line.
    #[test]
    fn fence_markers_are_not_scanned() {
        let src = "```\n[[note]]\n```\n";
        let hits = scan_content(src, "note");
        assert_eq!(hits.len(), 1);
        assert!(hits[0].in_code);
    }

    /// Three backticks can open inline code too, and then nothing below it is
    /// in a block.
    #[test]
    fn inline_triple_backticks_do_not_open_a_fence() {
        let src = "```code``` then [[note]]\n[[note]]\n```rust\n[[note]]\n```\n[[note]]\n";
        let flags: Vec<bool> = scan_content(src, "note").iter().map(|h| h.in_code).collect();
        assert_eq!(flags, [false, false, true, false]);
        let files = [("t.md", ""), ("a.md", "```code``` here\n[x](t.md)\n")];
        assert_eq!(linking_to(&files, "t.md"), ["a.md"]);
    }

    #[test]
    fn offsets_survive_crlf() {
        let src = "first line\r\nthen [[note]]\r\n";
        assert_eq!(spans(src, "note"), vec!["note"]);
    }

    #[test]
    fn matches_across_separator_spellings() {
        let src = "[[Some Note]] [[some-note]] [[SOME_NOTE]]\n";
        assert_eq!(scan_content(src, "some-note").len(), 3);
    }

    #[test]
    fn skips_other_targets() {
        let src = "[[note]] [[other]]\n";
        assert_eq!(spans(src, "note"), vec!["note"]);
    }
}
