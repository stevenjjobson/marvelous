use std::fs;
use std::path::PathBuf;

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

/// Write a file exactly as the editor sends it and return the saved content.
#[tauri::command]
pub fn save_file(path: String, content: String) -> Result<String, AppError> {
    let path_buf = PathBuf::from(&path);
    if let Some(parent) = path_buf.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(&path_buf, &content)?;
    Ok(content)
}

/// Save As target outside the workspace — plain write, no git side effects.
#[tauri::command]
pub fn save_file_external(path: String, content: String) -> Result<(), AppError> {
    let path_buf = PathBuf::from(&path);
    if let Some(parent) = path_buf.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(&path_buf, &content)?;
    Ok(())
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

/// Read a LOCAL image referenced by a markdown `![](src)` and return it as a
/// `data:` URL for inline rendering. Relative paths resolve against the
/// note's directory first, then the workspace root. Capped at 12 MB.
#[tauri::command]
pub fn read_image_data_url(
    state: State<AppState>,
    base_file: String,
    src: String,
) -> Result<String, AppError> {
    let src_path = PathBuf::from(&src);
    let resolved = if src_path.is_absolute() {
        src_path
    } else {
        let base_dir = PathBuf::from(&base_file)
            .parent()
            .map(|p| p.to_path_buf())
            .unwrap_or_default();
        let note_rel = base_dir.join(&src);
        if note_rel.exists() {
            note_rel
        } else {
            state.workspace_path()?.join(&src)
        }
    };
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

#[tauri::command]
pub fn reveal_in_explorer(path: String) -> Result<(), AppError> {
    let path_buf = PathBuf::from(&path);
    #[cfg(target_os = "windows")]
    {
        let native_path = path_buf.to_string_lossy().replace('/', "\\");
        std::process::Command::new("explorer")
            .args(["/select,", &native_path])
            .spawn()
            .ok();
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
