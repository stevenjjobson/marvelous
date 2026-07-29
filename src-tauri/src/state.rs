use std::path::PathBuf;
use std::sync::Mutex;

use crate::error::AppError;

#[derive(Default)]
pub struct AppState {
    pub workspace: Mutex<Option<PathBuf>>,
    /// Files handed to us by the OS (argv on first launch, single-instance
    /// forwarding after) waiting for the frontend to drain via
    /// `take_launch_files`. Queue survives until the webview is ready, so
    /// no open request is lost to startup races.
    pub pending_open: Mutex<Vec<PathBuf>>,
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
