use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use crate::error::AppError;

#[derive(Default)]
pub struct AppState {
    pub workspace: Mutex<Option<PathBuf>>,
    /// Files handed to us by the OS (argv on first launch, single-instance
    /// forwarding after) waiting for the frontend to drain via
    /// `take_launch_files`. Queue survives until the webview is ready, so
    /// no open request is lost to startup races.
    pub pending_open: Mutex<Vec<PathBuf>>,
    /// Live filesystem watcher for the open-tab set. Replaced wholesale
    /// whenever that set changes; `None` until the first `watch_files`.
    pub watcher: Mutex<Option<notify::RecommendedWatcher>>,
    /// Lowercased canonical path -> the path string the frontend knows the
    /// file by. Shared with the watcher's event closure (hence the Arc), which
    /// uses it both to filter sibling-file events out and to report paths back
    /// in the form the tab store can match.
    pub watched: Arc<Mutex<HashMap<String, String>>>,
}

impl AppState {
    pub fn workspace_path(&self) -> Result<PathBuf, AppError> {
        self.workspace
            .lock()
            .unwrap()
            .clone()
            .ok_or(AppError::NoWorkspace)
    }
}
