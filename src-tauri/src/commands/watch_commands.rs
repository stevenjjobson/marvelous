//! Filesystem watching: the open-tab set (the detection half of the
//! externally-modified banner) and the workspace tree (what the sidebar,
//! Ctrl+K and wikilinks list).
//!
//! Deliberately dumb: this layer reports "something touched this path" and
//! nothing else. Whether that constitutes a change the user should see is
//! decided in the frontend by a content comparison, because a watcher cannot
//! tell a real edit from a tool rewriting derived layers with the human body
//! unchanged — and on a daemon-managed folder the latter is most of the
//! traffic.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;

use notify::event::ModifyKind;
use notify::{Event, EventKind, RecursiveMode, Watcher};
use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

use crate::commands::workspace_commands::{has_shown_ext, is_skipped_name};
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

/// Whether this event could change what the workspace tree lists.
///
/// Names only: a content edit moves nothing in the tree, and on a
/// daemon-managed folder edits are most of the traffic. Erring towards `true`
/// is safe, because the walk that follows decides what is actually there.
fn affects_tree(root: &Path, event: &Event) -> bool {
    if event.need_rescan() {
        return true;
    }
    match event.kind {
        EventKind::Create(_) | EventKind::Remove(_) | EventKind::Modify(ModifyKind::Name(_)) => {}
        _ => return false,
    }
    event.paths.iter().any(|path| {
        let Ok(rel) = path.strip_prefix(root) else {
            return false;
        };
        if rel
            .components()
            .any(|c| is_skipped_name(&c.as_os_str().to_string_lossy()))
        {
            return false;
        }
        // Only a file that is still there can be ruled out by its type. A
        // deleted `v1.2` may have been a folder, and nothing can say any more.
        !path.is_file() || has_shown_ext(path)
    })
}

/// Watch the whole workspace root for files and folders appearing, vanishing
/// or being renamed, and emit `marvelous://tree-changed` when one might have.
///
/// Takes the root from state rather than an argument, so it cannot be armed on
/// a folder the app is not showing. **Never returns `Err`**, for the same
/// reason `watch_files` does not.
///
/// Not complete on its own: on Windows a burst that overflows notify's 16 KiB
/// buffer is dropped without any error or rescan event. The frontend also
/// refreshes on window focus, and that is what covers it.
#[tauri::command]
pub async fn watch_workspace(app: AppHandle, state: State<'_, AppState>) -> Result<(), AppError> {
    let Ok(root) = state.workspace_path() else {
        return Ok(());
    };
    let dirty = state.tree_dirty.clone();
    // A flag left set by the previous workspace would swallow the first event.
    dirty.store(false, Ordering::SeqCst);

    let handler_root = root.clone();
    let built = notify::recommended_watcher(move |res: notify::Result<Event>| {
        let Ok(event) = res else { return };
        // Flag first: while a refresh is already owed, skip the filter's stat.
        if dirty.load(Ordering::SeqCst) || !affects_tree(&handler_root, &event) {
            return;
        }
        if !dirty.swap(true, Ordering::SeqCst) {
            let _ = app.emit_to("main", "marvelous://tree-changed", ());
        }
    });
    let installed = built
        .ok()
        .and_then(|mut w| w.watch(&root, RecursiveMode::Recursive).ok().map(|_| w));

    // Build fully, then swap, and drop the old one outside the lock, as
    // `watch_files` does. On failure the slot is emptied: a watcher left on the
    // previous workspace would announce changes to a folder nobody is viewing.
    let old = {
        let Ok(mut slot) = state.tree_watcher.lock() else {
            return Ok(());
        };
        // The workspace moved on while this was building, and the call for the
        // new one owns the slot. Checked under the lock so a slow build cannot
        // overwrite a newer watcher.
        if state.workspace_path().ok().as_ref() != Some(&root) {
            return Ok(());
        }
        std::mem::replace(&mut *slot, installed)
    };
    drop(old);

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::affects_tree;
    use notify::event::{CreateKind, DataChange, ModifyKind, RemoveKind, RenameMode};
    use notify::{Event, EventKind};
    use std::fs;
    use std::path::{Path, PathBuf};

    /// A throwaway workspace on disk: the filter stats paths that still exist.
    struct Ws(PathBuf);

    impl Ws {
        fn new(tag: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("marvelous-{tag}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();
            Ws(dir)
        }

        fn file(&self, rel: &str) -> PathBuf {
            let p = self.0.join(rel);
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(&p, "x").unwrap();
            p
        }

        fn hit(&self, kind: EventKind, path: &Path) -> bool {
            affects_tree(&self.0, &Event::new(kind).add_path(path.to_path_buf()))
        }
    }

    impl Drop for Ws {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    const CREATE: EventKind = EventKind::Create(CreateKind::Any);
    const REMOVE: EventKind = EventKind::Remove(RemoveKind::Any);
    const RENAME_TO: EventKind = EventKind::Modify(ModifyKind::Name(RenameMode::To));

    #[test]
    fn sees_files_and_folders_appear() {
        let ws = Ws::new("appear");
        assert!(ws.hit(CREATE, &ws.file("a/b/note.md")));
        assert!(ws.hit(CREATE, &ws.file("SHOUTING.MD")));
        let dir = ws.0.join("new folder");
        fs::create_dir(&dir).unwrap();
        assert!(ws.hit(CREATE, &dir));
        // The atomic save: written under a temp name, then renamed into place.
        assert!(ws.hit(RENAME_TO, &ws.file("saved.md")));
    }

    #[test]
    fn sees_deletions_whatever_they_were() {
        let ws = Ws::new("deleted");
        assert!(ws.hit(REMOVE, &ws.0.join("gone.md")));
        // Looks like an unsupported file type, but was a folder.
        assert!(ws.hit(REMOVE, &ws.0.join("v1.2")));
    }

    #[test]
    fn ignores_edits_and_types_the_tree_does_not_show() {
        let ws = Ws::new("edits");
        let note = ws.file("note.md");
        let edit = EventKind::Modify(ModifyKind::Data(DataChange::Any));
        assert!(!ws.hit(edit, &note));
        assert!(!ws.hit(EventKind::Modify(ModifyKind::Any), &note));
        assert!(!ws.hit(CREATE, &ws.file("photo.png")));
    }

    #[test]
    fn ignores_folders_the_tree_skips() {
        let ws = Ws::new("skipped");
        assert!(!ws.hit(CREATE, &ws.file("node_modules/pkg/readme.md")));
        assert!(!ws.hit(CREATE, &ws.file("sub/.git/config.txt")));
        assert!(!ws.hit(REMOVE, &ws.0.join("target/debug/x")));
        // Outside the workspace altogether.
        assert!(!ws.hit(CREATE, &std::env::temp_dir().join("elsewhere.md")));
    }
}
