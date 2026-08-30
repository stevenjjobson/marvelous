//! Git commands, all keyed to the open workspace. Every command that needs
//! a repo surfaces AppError::NoRepo when the workspace is not inside one —
//! except git_auto_commit, which silently no-ops (saving must never fail
//! because git is absent).

use tauri::State;

use crate::error::AppError;
use crate::git::{self, CommitDetails, CommitOutcome, GitLogEntry, GitStatus};
use crate::state::AppState;

/// Cheap "is this in a repository, and where does it start?" probe for an
/// ARBITRARY path — Explorer browses the whole filesystem, so most of what it
/// lists is outside the workspace's repo, and the menus have to know.
///
/// Deliberately NOT git_status_for_path, which runs a full working-tree scan
/// and would stall a context menu on a large repository. This walks up
/// looking for a .git and stops. Unlike the workspace-keyed commands it never
/// touches AppState, and a path outside any repo is None rather than an error.
#[tauri::command]
pub fn git_discover_root(path: String) -> Result<Option<String>, AppError> {
    let p = std::path::PathBuf::from(&path);
    if !p.exists() {
        return Ok(None);
    }
    match git::open_repo(&p) {
        Ok(repo) => Ok(repo.workdir().map(|w| w.to_string_lossy().to_string())),
        Err(_) => Ok(None),
    }
}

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

/// Commit a saved file. Returns the honest outcome (committed vs unchanged
/// no-op), or None when the workspace has no repo (deliberate — never
/// auto-init). `note` is the optional user-supplied "save with note" text;
/// when present it becomes the commit message in place of the derived one.
#[tauri::command]
pub fn git_auto_commit(
    state: State<AppState>,
    path: String,
    action: String,
    note: Option<String>,
) -> Result<Option<CommitOutcome>, AppError> {
    let ws = state.workspace_path()?;
    match git::open_repo(&ws) {
        Ok(repo) => Ok(Some(git::auto_commit(&repo, &path, &action, note.as_deref())?)),
        Err(_) => Ok(None),
    }
}

/// Name the current version: annotated checkpoint tag at HEAD (close-guard
/// "name this version"). None when the workspace has no repo or no commits
/// yet — the same silent no-op contract as git_auto_commit (closing must
/// never fail because git is absent).
#[tauri::command]
pub fn git_checkpoint(
    state: State<AppState>,
    description: String,
) -> Result<Option<String>, AppError> {
    let ws = state.workspace_path()?;
    match git::open_repo(&ws) {
        Ok(repo) => git::checkpoint(&repo, &description),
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

/// `commit: false` = manual recording mode — revert the bytes on disk
/// without writing a revert entry to history.
#[tauri::command]
pub fn git_revert_file(
    state: State<AppState>,
    path: String,
    commit_hash: String,
    commit: Option<bool>,
) -> Result<(), AppError> {
    let ws = state.workspace_path()?;
    let repo = git::open_repo(&ws)?;
    git::revert_file_to_commit(&repo, &path, &commit_hash, commit.unwrap_or(true))
}
