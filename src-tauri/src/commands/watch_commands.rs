//! Filesystem watching for the open documents: the detection half of the
//! externally-modified banner.
//!
//! Deliberately dumb: this layer reports "something touched this path" and
//! nothing else. Whether that constitutes a change the user should see is
//! decided in the frontend by a content comparison, because a watcher cannot
//! tell a real edit from a tool rewriting derived layers with the human body
//! unchanged — and on a daemon-managed folder the latter is most of the
//! traffic.

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;

use notify::{RecursiveMode, Watcher};
use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

use crate::error::AppError;
use crate::state::AppState;

#[derive(Clone, Serialize)]
struct FileChanged {
    path: String,
}

/// Replace the whole watch set with `paths` — one call per open-tab-set
/// change, idempotent.
///
/// **Never returns `Err`.** Watching is an auxiliary layer, so it fails at
/// per-path granularity: a file that cannot be canonicalized (already
/// deleted) or a directory that cannot be watched drops out of the set on its
/// own and every other path still installs. Aborting the whole command on one
/// bad path would leave the app with no watcher at all — the same failure
/// shape as a missing git repo breaking saves, which the project forbids.
/// The `Result` is here because Tauri requires async commands to return one.
///
/// `async` so Tauri runs it off the main thread: dropping the Windows watcher
/// joins its worker thread and building one issues a `ReadDirectoryChangesW`
/// per directory, which would hitch the UI on every tab open and close.
#[tauri::command]
pub async fn watch_files(
    app: AppHandle,
    state: State<'_, AppState>,
    paths: Vec<String>,
) -> Result<(), AppError> {
    let watched = state.watched.clone();

    let mut map: HashMap<String, String> = HashMap::new();
    let mut dirs: HashSet<PathBuf> = HashSet::new();
    for p in &paths {
        let canonical = dunce::canonicalize(p).unwrap_or_else(|_| PathBuf::from(p));
        if let Some(dir) = canonical.parent() {
            dirs.insert(dir.to_path_buf());
        }
        // Lowercased: Windows paths are case-insensitive, and the casing
        // notify reports need not match the casing the frontend opened with.
        map.insert(canonical.to_string_lossy().to_lowercase(), p.clone());
    }
    if let Ok(mut slot) = watched.lock() {
        *slot = map;
    }

    // No tabs worth watching — drop whatever was installed and stop.
    if dirs.is_empty() {
        let old = state.watcher.lock().ok().and_then(|mut s| s.take());
        drop(old);
        return Ok(());
    }

    let handler_app = app.clone();
    let handler_watched = watched.clone();
    let built = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
        let Ok(event) = res else { return };
        for path in event.paths {
            let key = path.to_string_lossy().to_lowercase();
            // Watching is per-directory, so sibling files land here too.
            let original = handler_watched
                .lock()
                .ok()
                .and_then(|m| m.get(&key).cloned());
            if let Some(original) = original {
                let _ = handler_app
                    .emit_to("main", "marvelous://file-changed", FileChanged { path: original });
            }
        }
    });

    let mut watcher = match built {
        Ok(w) => w,
        // Fail-soft: no watching this round, editing is unaffected.
        Err(_) => return Ok(()),
    };
    for dir in &dirs {
        let _ = watcher.watch(dir, RecursiveMode::NonRecursive);
    }

    // Build fully, THEN swap, so the window in which events are missed is the
    // pointer swap rather than the whole teardown-and-rebuild. The old watcher
    // drops after the mutex is released — its thread join must not happen
    // under the lock.
    let old = state
        .watcher
        .lock()
        .ok()
        .and_then(|mut slot| slot.replace(watcher));
    drop(old);

    Ok(())
}
