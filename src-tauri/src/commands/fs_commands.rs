use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use tauri::State;

use crate::error::AppError;
use crate::state::AppState;

#[tauri::command]
pub fn read_file(path: String) -> Result<String, AppError> {
    let path = PathBuf::from(&path);
    if !path.exists() {
        return Err(AppError::FileNotFound(path.to_string_lossy().to_string()));
    }
    Ok(fs::read_to_string(&path)?)
}

/// Distinguishes concurrent temp files: two saves in flight at once must not
/// share a scratch path, or one would rename the other's bytes into place.
static TMP_SEQ: AtomicU64 = AtomicU64::new(0);

/// Write a file so a concurrent READER never observes a partial one.
///
/// `fs::write` truncates the target and then fills it, so anything reading
/// this path mid-save — an AI agent working the same folder, most often —
/// sees an empty or half-written file. Writing a sibling scratch file and
/// renaming over the target closes that window: rename is atomic within a
/// volume, so a reader gets either the old bytes or the new ones, never a mix.
///
/// The scratch file is a SIBLING, not a system temp dir: rename across volumes
/// is not atomic (and on Windows fails outright). Its `.tmp` extension keeps
/// it out of the file tree, which lists FILE_EXTS only.
pub(crate) fn write_atomic(path: &Path, content: impl AsRef<[u8]>) -> Result<(), AppError> {
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "file".to_string());
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = parent.join(format!(".{}.marvelous-{}-{}.tmp", name, std::process::id(), seq));

    fs::write(&tmp, content)?;
    // A fresh file gets default permissions, which would drop an exec bit the
    // original carried — git.rs preserves filemode in the index, so losing it
    // on disk would show up as a spurious mode change.
    if let Ok(meta) = fs::metadata(path) {
        let _ = fs::set_permissions(&tmp, meta.permissions());
    }
    // Rename over an existing file can fail transiently on Windows when
    // something else holds a handle for a moment — OneDrive syncing, the
    // search indexer, an AV scanner. Retrying briefly turns an intermittent
    // save failure back into a save; a genuine error still surfaces after the
    // last attempt.
    let mut last = match fs::rename(&tmp, path) {
        Ok(()) => return Ok(()),
        Err(e) => e,
    };
    for backoff_ms in [20u64, 60, 150] {
        std::thread::sleep(Duration::from_millis(backoff_ms));
        match fs::rename(&tmp, path) {
            Ok(()) => return Ok(()),
            Err(e) => last = e,
        }
    }
    // Never leave scratch behind for the tree or git status to trip over.
    let _ = fs::remove_file(&tmp);
    Err(last.into())
}

/// Write a file exactly as the editor sends it and return the saved content.
#[tauri::command]
pub fn save_file(path: String, content: String) -> Result<String, AppError> {
    let path_buf = PathBuf::from(&path);
    // Deliberately NOT create_dir_all. A tab left on a stale path after its
    // folder was deleted or renamed would otherwise not fail here — it would
    // recreate the folder and write the file back into it, silently undoing a
    // recycle-bin delete. Failing is the correct outcome; the frontend closes
    // tabs under a deleted path, and this is the backstop for whatever slips
    // through. save_file_external keeps create_dir_all legitimately: its
    // target comes from a Save As dialog the user just filled in.
    match path_buf.parent() {
        Some(parent) if !parent.as_os_str().is_empty() && !parent.is_dir() => {
            return Err(AppError::Validation(format!(
                "The folder holding this file no longer exists: {}",
                parent.to_string_lossy()
            )));
        }
        _ => {}
    }
    write_atomic(&path_buf, &content)?;
    Ok(content)
}

/// Save As target outside the workspace — plain write, no git side effects.
#[tauri::command]
pub fn save_file_external(path: String, content: String) -> Result<(), AppError> {
    let path_buf = PathBuf::from(&path);
    if let Some(parent) = path_buf.parent() {
        fs::create_dir_all(parent)?;
    }
    write_atomic(&path_buf, &content)?;
    Ok(())
}

/// What a file is without reading it. None when there is no such file.
#[derive(Debug, serde::Serialize)]
pub struct FileFacts {
    pub size: u64,
    /// Milliseconds since 1970, which changes whenever its contents do.
    pub modified: u64,
}

#[tauri::command]
pub async fn file_facts(path: String) -> Option<FileFacts> {
    tauri::async_runtime::spawn_blocking(move || {
        let meta = fs::metadata(&path).ok().filter(|m| m.is_file())?;
        let modified = meta.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?;
        Some(FileFacts { size: meta.len(), modified: modified.as_millis() as u64 })
    })
    .await
    .ok()
    .flatten()
}

/// Standard base64 (RFC 4648) encoder — inlined to avoid a crate for the
/// single image-data-URL use below.
fn base64_encode(data: &[u8]) -> String {
    const CHARS: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(CHARS[((n >> 18) & 63) as usize] as char);
        out.push(CHARS[((n >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 { CHARS[((n >> 6) & 63) as usize] as char } else { '=' });
        out.push(if chunk.len() > 2 { CHARS[(n & 63) as usize] as char } else { '=' });
    }
    out
}

/// An address on another computer (`\\host\share`, or the same with slashes).
/// Looking there at all tells that computer who is asking, so a document does
/// not get to name one.
fn names_another_computer(src: &str) -> bool {
    src.len() >= 2 && src.chars().take(2).all(|c| c == '/' || c == '\\')
}

/// The file a document means by `src`: beside the document, or else from the
/// top of the workspace.
fn linked_file(
    base_file: &str,
    src: &str,
    workspace: impl FnOnce() -> Result<PathBuf, AppError>,
) -> Result<PathBuf, AppError> {
    if names_another_computer(src) {
        return Err(AppError::Validation("This file is on another computer.".into()));
    }
    if Path::new(src).is_absolute() {
        return Ok(PathBuf::from(src));
    }
    let beside = Path::new(base_file).parent().unwrap_or(Path::new("")).join(src);
    Ok(if beside.exists() { beside } else { workspace()?.join(src) })
}

/// That file's full path, or None when there is none. Without any `..`, which
/// the asset protocol refuses.
#[tauri::command(async)]
pub fn resolve_linked_file(state: State<AppState>, base_file: String, src: String) -> Option<String> {
    let found = linked_file(&base_file, &src, || state.workspace_path()).ok()?;
    let full = std::path::absolute(found).ok().filter(|p| p.is_file())?;
    Some(full.to_string_lossy().into_owned())
}

/// Read a LOCAL image referenced by a markdown `![](src)` and return it as a
/// `data:` URL for inline rendering. Relative paths resolve against the
/// note's directory first, then the workspace root. Capped at 12 MB.
#[tauri::command]
pub fn read_image_data_url(
    state: State<AppState>,
    base_file: String,
    src: String,
) -> Result<String, AppError> {
    let resolved = linked_file(&base_file, &src, || state.workspace_path())?;
    if !resolved.exists() {
        return Err(AppError::FileNotFound(resolved.to_string_lossy().to_string()));
    }
    let meta = fs::metadata(&resolved)?;
    if meta.len() > 12 * 1024 * 1024 {
        return Err(AppError::Validation(format!(
            "image too large to inline ({} bytes)",
            meta.len()
        )));
    }
    let ext = resolved
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    let mime = match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "bmp" => "image/bmp",
        "avif" => "image/avif",
        "ico" => "image/x-icon",
        _ => "application/octet-stream",
    };
    let bytes = fs::read(&resolved)?;
    Ok(format!("data:{};base64,{}", mime, base64_encode(&bytes)))
}

/// Open a file with the OS default application (viewer-tab "Open
/// externally"). Rust-side spawn, mirroring reveal_in_explorer — the JS
/// shell plugin's open() scope only validates mailto/tel/http URLs, so
/// bare file paths must go through a command instead.
#[tauri::command]
pub fn open_path_default(path: String) -> Result<(), AppError> {
    let path_buf = PathBuf::from(&path);
    if !path_buf.exists() {
        return Err(AppError::FileNotFound(path));
    }
    #[cfg(target_os = "windows")]
    {
        // explorer.exe on a file ShellExecutes it with its default handler,
        // without flashing a console window.
        let native_path = path_buf.to_string_lossy().replace('/', "\\");
        std::process::Command::new("explorer").arg(&native_path).spawn().ok();
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open").arg(&path_buf).spawn().ok();
    }
    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open").arg(&path_buf).spawn().ok();
    }
    Ok(())
}

/// Open a terminal at this path. A file resolves to the folder holding it —
/// a shell can only be opened somewhere, and "where this file lives" is what
/// the user means by right-clicking one.
#[tauri::command]
pub fn open_in_shell(path: String) -> Result<(), AppError> {
    let path_buf = PathBuf::from(&path);
    if !path_buf.exists() {
        return Err(AppError::FileNotFound(path));
    }
    let dir = if path_buf.is_dir() {
        path_buf.clone()
    } else {
        path_buf.parent().map(|p| p.to_path_buf()).unwrap_or_else(|| path_buf.clone())
    };
    #[cfg(target_os = "windows")]
    {
        // Windows Terminal is the default console host on 11 and absent on
        // older installs, so a failed spawn is expected rather than an error.
        if std::process::Command::new("wt").arg("-d").arg(&dir).spawn().is_err() {
            std::process::Command::new("powershell")
                .current_dir(&dir)
                .arg("-NoExit")
                .spawn()
                .ok();
        }
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open").arg("-a").arg("Terminal").arg(&dir).spawn().ok();
    }
    #[cfg(target_os = "linux")]
    {
        // No single answer here — take the first that starts.
        for term in ["x-terminal-emulator", "gnome-terminal", "konsole", "xterm"] {
            if std::process::Command::new(term).current_dir(&dir).spawn().is_ok() {
                break;
            }
        }
    }
    Ok(())
}

#[tauri::command]
pub fn reveal_in_explorer(path: String) -> Result<(), AppError> {
    let path_buf = PathBuf::from(&path);
    #[cfg(target_os = "windows")]
    {
        let native_path = path_buf.to_string_lossy().replace('/', "\\");
        if path_buf.is_dir() {
            // /select, on a folder opens its PARENT with the folder
            // highlighted, which reads as having opened the wrong thing.
            // A folder is opened; only a file is revealed within its parent.
            std::process::Command::new("explorer").arg(&native_path).spawn().ok();
        } else {
            std::process::Command::new("explorer")
                .args(["/select,", &native_path])
                .spawn()
                .ok();
        }
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open").arg("-R").arg(&path_buf).spawn().ok();
    }
    #[cfg(target_os = "linux")]
    {
        let dir = if path_buf.is_file() {
            path_buf.parent().unwrap_or(&path_buf).to_path_buf()
        } else {
            path_buf
        };
        std::process::Command::new("xdg-open").arg(&dir).spawn().ok();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_document_cannot_send_the_app_to_another_computer() {
        let here = |src: &str| linked_file("C:/notes/n.md", src, || Ok(PathBuf::from("C:/notes")));
        for elsewhere in [r"\\host\share\a.png", "//host/share/a.png", r"/\host\a.png"] {
            assert!(here(elsewhere).is_err(), "{elsewhere}");
        }
        for fine in ["a.png", "/media/a.png", "../a.png", "C:/pictures/a.png"] {
            assert!(here(fine).is_ok(), "{fine}");
        }
    }
}

/// A markdown file a wikilink can name: its filename stem (the wikilink
/// target form) and its path. The full app's workspace walk returns the same
/// shape.
#[derive(Debug, Clone, serde::Serialize)]
pub struct LinkTarget {
    pub title: String,
    pub path: String,
}

/// The markdown files in one folder, not its subfolders: what a wikilink in a
/// document can reach when there is no workspace around it (the viewer).
/// An unreadable folder answers with nothing rather than an error, so a link
/// simply finds no match.
#[tauri::command]
pub async fn list_folder_markdown(folder: String) -> Vec<LinkTarget> {
    let Ok(entries) = std::fs::read_dir(&folder) else {
        return Vec::new();
    };
    let mut out: Vec<LinkTarget> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.is_file()
                && p.extension()
                    .and_then(|e| e.to_str())
                    .is_some_and(|e| e.eq_ignore_ascii_case("md") || e.eq_ignore_ascii_case("markdown"))
        })
        .map(|p| LinkTarget {
            title: p.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default(),
            path: p.to_string_lossy().to_string(),
        })
        .collect();
    out.sort_by(|a, b| a.title.to_lowercase().cmp(&b.title.to_lowercase()));
    out
}

#[cfg(test)]
mod link_target_tests {
    use super::list_folder_markdown;

    #[test]
    fn lists_only_markdown_beside_the_document() {
        let dir = std::env::temp_dir().join(format!("marvelous-links-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        for f in ["b.md", "A.MD", "c.markdown", "d.txt", "sub/e.md"] {
            std::fs::write(dir.join(f), "x").unwrap();
        }
        let got = tauri::async_runtime::block_on(list_folder_markdown(dir.to_string_lossy().to_string()));
        let titles: Vec<&str> = got.iter().map(|t| t.title.as_str()).collect();
        assert_eq!(titles, ["A", "b", "c"]);
        assert!(tauri::async_runtime::block_on(list_folder_markdown(dir.join("missing").to_string_lossy().to_string())).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
