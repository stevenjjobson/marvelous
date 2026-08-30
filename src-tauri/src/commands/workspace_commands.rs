use std::fs;
use std::path::{Path, PathBuf};

use tauri::State;

use crate::error::AppError;
use crate::git;
use crate::state::AppState;

/// Directories never worth walking for a markdown workspace.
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
const FILE_EXTS: &[&str] = &[
    "md", "markdown", "yaml", "yml", "json", "toml", "txt",
    "js", "jsx", "ts", "tsx", "py", "rs", "go", "java",
    "c", "cpp", "h", "cs", "sh", "ps1", "css", "sql", "xml",
    "pdf", "html", "htm",
];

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
        if name.starts_with('.') || SKIP_DIRS.contains(&name.as_str()) {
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
            let ext = path
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("")
                .to_lowercase();
            if FILE_EXTS.contains(&ext.as_str()) {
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
pub fn list_workspace_files(state: State<AppState>) -> Result<Vec<FileNode>, AppError> {
    let root = state.workspace_path()?;
    Ok(walk(&root, 0))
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
pub fn list_dir(path: Option<String>) -> Result<Vec<DirEntry>, AppError> {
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
            let ext = p
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("")
                .to_lowercase();
            if FILE_EXTS.contains(&ext.as_str()) {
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
        if name.starts_with('.') || SKIP_DIRS.contains(&name.as_str()) {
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
pub fn list_markdown_files(state: State<AppState>) -> Result<Vec<MarkdownFileEntry>, AppError> {
    let root = state.workspace_path()?;
    let mut out = Vec::new();
    collect_markdown(&root, 0, &mut out);
    out.sort_by(|a, b| a.title.to_lowercase().cmp(&b.title.to_lowercase()));
    Ok(out)
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct Backlink {
    pub path: String,
    pub title: String,
    /// The line of text around the first reference.
    pub context: String,
}

/// Scan workspace markdown for references to the given file: wikilinks to
/// its stem (`[[stem]]` / `[[stem|label]]` / `[[stem#heading]]`) or markdown
/// links whose target ends with its filename.
#[tauri::command]
pub fn get_backlinks(state: State<AppState>, path: String) -> Result<Vec<Backlink>, AppError> {
    let root = state.workspace_path()?;
    let target = PathBuf::from(&path);
    let stem = target
        .file_stem()
        .map(|s| s.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    let filename = target
        .file_name()
        .map(|s| s.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    if stem.is_empty() {
        return Ok(Vec::new());
    }

    let mut files = Vec::new();
    collect_markdown(&root, 0, &mut files);

    let mut out = Vec::new();
    for f in files {
        if f.path.eq_ignore_ascii_case(&path) {
            continue;
        }
        let Ok(content) = fs::read_to_string(&f.path) else {
            continue;
        };
        let lower = content.to_lowercase();
        let wikilink_hit = lower.contains(&format!("[[{}]]", stem))
            || lower.contains(&format!("[[{}|", stem))
            || lower.contains(&format!("[[{}#", stem));
        let mdlink_hit = lower.contains(&format!("{})", filename))
            || lower.contains(&format!("{}#", filename));
        if !(wikilink_hit || mdlink_hit) {
            continue;
        }
        let context = content
            .lines()
            .find(|l| {
                let ll = l.to_lowercase();
                ll.contains(&format!("[[{}", stem)) || ll.contains(&filename)
            })
            .unwrap_or("")
            .trim()
            .chars()
            .take(200)
            .collect();
        out.push(Backlink {
            title: f.title,
            path: f.path,
            context,
        });
    }
    Ok(out)
}
