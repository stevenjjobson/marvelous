pub mod config_commands;
pub mod file_ops;
pub mod fs_commands;
pub mod git_commands;
pub mod outline_commands;
pub mod search_commands;
pub mod watch_commands;
pub mod workspace_commands;

use crate::error::AppError;

/// Run a slow read off the main thread. Directory listings and history lookups
/// are triggered by watchers and window focus as well as by clicks, so a slow
/// disk or a long history must not be able to freeze the window.
pub(crate) async fn off_main<T: Send + 'static>(
    job: impl FnOnce() -> T + Send + 'static,
) -> Result<T, AppError> {
    tauri::async_runtime::spawn_blocking(job)
        .await
        .map_err(|e| AppError::Config(format!("background task failed: {e}")))
}
