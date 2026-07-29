use std::path::{Path, PathBuf};

use crate::state::AppState;

/// First non-flag argv entry resolved to an absolute, canonical, existing
/// FILE. Relative paths join against `cwd` (the single-instance callback
/// supplies the second process's cwd). `dunce::canonicalize` avoids the
/// `\\?\` verbatim prefix std canonicalize produces on Windows, which would
/// break every downstream string comparison (workspace containment, Explorer
/// tree keys). Directories and missing paths yield None.
pub fn extract_file_arg<S: AsRef<Path>>(argv: &[S], cwd: Option<&str>) -> Option<PathBuf> {
    let raw = argv.iter().map(|a| a.as_ref()).find(|p| {
        !p.as_os_str().is_empty() && !p.to_string_lossy().starts_with('-')
    })?;
    let mut p = raw.to_path_buf();
    if p.is_relative() {
        p = match cwd {
            Some(c) => Path::new(c).join(p),
            None => std::env::current_dir().ok()?.join(p),
        };
    }
    let p = dunce::canonicalize(&p).ok()?;
    if p.is_file() {
        Some(p)
    } else {
        None
    }
}

/// Drain the pending OS-open queue. The frontend calls this once after
/// config hydration and again on every `marvelous://open-pending` nudge.
#[tauri::command]
pub fn take_launch_files(state: tauri::State<AppState>) -> Vec<String> {
    state
        .pending_open
        .lock()
        .unwrap()
        .drain(..)
        .map(|p| p.to_string_lossy().to_string())
        .collect()
}
