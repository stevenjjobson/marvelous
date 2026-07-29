//! Git commands, all keyed to the open workspace. Every command that needs
//! a repo surfaces AppError::NoRepo when the workspace is not inside one —
//! except git_auto_commit, which silently no-ops (saving must never fail
//! because git is absent).

use tauri::State;

use crate::error::AppError;
use crate::git::{self, CommitDetails, GitLogEntry, GitStatus};
use crate::state::AppState;

/// Option-shaped status: None = workspace is not a git repo. The frontend
/// keys the entire git surface (history panel, compare, revert) off this.
#[tauri::command]
pub fn git_repo_status(state: State<AppState>) -> Result<Option<GitStatus>, AppError> {
    let ws = state.workspace_path()?;
    match git::open_repo(&ws) {
        Ok(repo) => Ok(Some(git::repo_status(&repo)?)),
        Err(_) => Ok(None),
    }
}

/// Git status probe for an arbitrary folder (header repo-monitor pins).
/// Never reads or touches workspace state; None = not inside a repo.
#[tauri::command]
pub fn git_status_for_path(path: String) -> Result<Option<GitStatus>, AppError> {
    let p = std::path::PathBuf::from(&path);
    if !p.exists() {
        return Ok(None);
    }
    match git::open_repo(&p) {
        Ok(repo) => Ok(Some(git::repo_status(&repo)?)),
        Err(_) => Ok(None),
    }
}

/// Commit a saved file. Returns the short hash, or None when the workspace
/// has no repo (deliberate no-op — never auto-init).
#[tauri::command]
pub fn git_auto_commit(
    state: State<AppState>,
    path: String,
    action: String,
) -> Result<Option<String>, AppError> {
    let ws = state.workspace_path()?;
    match git::open_repo(&ws) {
        Ok(repo) => Ok(Some(git::auto_commit(&repo, &path, &action)?)),
        Err(_) => Ok(None),
    }
}

/// Repo-wide commit log for the header badge's history dropdown.
#[tauri::command]
pub fn git_repo_log(
    state: State<AppState>,
    limit: Option<usize>,
) -> Result<Vec<GitLogEntry>, AppError> {
    let ws = state.workspace_path()?;
    let repo = git::open_repo(&ws)?;
    git::repo_log(&repo, limit.unwrap_or(30))
}

/// Full details (subject, body, files with +/- stats) for one commit.
#[tauri::command]
pub fn git_commit_details(
    state: State<AppState>,
    commit_hash: String,
) -> Result<CommitDetails, AppError> {
    let ws = state.workspace_path()?;
    let repo = git::open_repo(&ws)?;
    git::commit_details(&repo, &commit_hash)
}

#[tauri::command]
pub fn git_file_history(
    state: State<AppState>,
    path: String,
    limit: Option<usize>,
) -> Result<Vec<GitLogEntry>, AppError> {
    let ws = state.workspace_path()?;
    let repo = git::open_repo(&ws)?;
    git::file_log(&repo, &path, limit.unwrap_or(50))
}

#[tauri::command]
pub fn git_file_at_commit(
    state: State<AppState>,
    path: String,
    commit_hash: String,
) -> Result<String, AppError> {
    let ws = state.workspace_path()?;
    let repo = git::open_repo(&ws)?;
    git::file_content_at_commit(&repo, &path, &commit_hash)
}

#[tauri::command]
pub fn git_file_diff(
    state: State<AppState>,
    path: String,
    commit_hash: String,
) -> Result<String, AppError> {
    let ws = state.workspace_path()?;
    let repo = git::open_repo(&ws)?;
    git::file_diff_at_commit(&repo, &path, &commit_hash)
}

#[tauri::command]
pub fn git_diff_between(
    state: State<AppState>,
    path: String,
    from_hash: String,
    to_hash: String,
) -> Result<String, AppError> {
    let ws = state.workspace_path()?;
    let repo = git::open_repo(&ws)?;
    git::file_diff_between_commits(&repo, &path, &from_hash, &to_hash)
}

#[tauri::command]
pub fn git_revert_file(
    state: State<AppState>,
    path: String,
    commit_hash: String,
) -> Result<(), AppError> {
    let ws = state.workspace_path()?;
    let repo = git::open_repo(&ws)?;
    git::revert_file_to_commit(&repo, &path, &commit_hash)
}
