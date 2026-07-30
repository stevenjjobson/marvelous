//! Git integration, scoped to the open workspace folder. The defining
//! behavioural rule: the
//! repo is NEVER auto-initialized. Git features are available exactly when
//! the workspace folder (or an ancestor) already is a git repository;
//! otherwise every function returns AppError::NoRepo and the frontend hides
//! the git surfaces.

use std::fs;
use std::path::{Path, PathBuf};

use git2::{Repository, Signature, StatusOptions};

use crate::error::AppError;

fn git_err(e: git2::Error) -> AppError {
    AppError::Git(e.to_string())
}

/// Open the repository containing `path`, searching upward like the git CLI
/// does. Returns NoRepo when neither the folder nor any ancestor is a repo.
pub fn open_repo(path: &Path) -> Result<Repository, AppError> {
    Repository::discover(path).map_err(|_| AppError::NoRepo)
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct GitStatus {
    pub branch: String,
    pub is_clean: bool,
    pub uncommitted_count: usize,
    /// Absolute path of the repository root (workdir), which may be an
    /// ancestor of the opened workspace folder. For a linked worktree this
    /// is the worktree's own checkout dir — a stable per-worktree identity.
    pub repo_root: String,
    /// True when the repo is a linked `git worktree` checkout — saves land
    /// on that worktree's branch, and the UI surfaces this.
    pub is_worktree: bool,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct GitLogEntry {
    pub hash: String,
    pub short_hash: String,
    pub message: String,
    pub author: String,
    pub timestamp: String,
}

fn repo_root(repo: &Repository) -> Result<PathBuf, AppError> {
    repo.workdir()
        .map(|p| p.to_path_buf())
        .ok_or_else(|| AppError::Git("repository has no working directory".into()))
}

/// Convert an absolute file path to a repo-root-relative, forward-slash path.
fn make_relative(file_path: &str, root: &Path) -> String {
    let file = PathBuf::from(file_path);
    let rel = file.strip_prefix(root).unwrap_or(&file);
    rel.to_string_lossy().replace('\\', "/")
}

fn signature() -> Result<Signature<'static>, AppError> {
    let name = std::env::var("USERNAME")
        .or_else(|_| std::env::var("USER"))
        .unwrap_or_else(|_| "Marvelous".to_string());
    Signature::now(
        &name,
        &format!("{}@marvelous", name.to_lowercase().replace(' ', ".")),
    )
    .map_err(git_err)
}

/// Outcome of a versioned save. `Unchanged` is the empty-commit guard: the
/// file's filtered content already matches HEAD, so no commit was created.
/// The frontend renders the two honestly ("Version recorded" vs "no changes
/// to record") instead of treating both as success.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum CommitOutcome {
    Committed { short_hash: String },
    Unchanged { short_hash: String },
}

/// Commit one file with a descriptive message. A non-empty `note`
/// (user-supplied "save with note") replaces the derived message — same
/// ledger shape, articulate entry.
///
/// The commit tree is built in an IN-MEMORY index seeded from HEAD — the
/// shared `.git/index` is never used as the tree source, so a user's staged
/// work is never swept into an auto-commit and their staged content for the
/// saved path is never clobbered (the coder-persona contract). Blobs go in
/// via `blob_path`, which applies checkin filters (autocrlf/gitattributes),
/// keeping blobs byte-identical with history so the empty-commit guard
/// stays truthful on CRLF files.
pub fn auto_commit(
    repo: &Repository,
    file_path: &str,
    action: &str,
    note: Option<&str>,
) -> Result<CommitOutcome, AppError> {
    let root = repo_root(repo)?;
    let rel_path = make_relative(file_path, &root);
    let rel = Path::new(&rel_path);

    let message = match note.map(str::trim).filter(|n| !n.is_empty()) {
        Some(n) => n.to_string(),
        None => match action {
            "create" => format!("Create {}", rel_path),
            "delete" => format!("Delete {}", rel_path),
            "revert" => format!("Revert {}", rel_path),
            _ => format!("Update {}", rel_path),
        },
    };

    let sig = signature()?;
    let parent = repo.head().ok().and_then(|h| h.peel_to_commit().ok());
    let head_tree = match &parent {
        Some(c) => Some(c.tree().map_err(git_err)?),
        None => None,
    };
    let old_head_entry = head_tree.as_ref().and_then(|t| t.get_path(rel).ok());

    let mut index = git2::Index::new().map_err(git_err)?;
    if let Some(t) = &head_tree {
        index.read_tree(t).map_err(git_err)?;
    }

    if action == "delete" {
        index.remove_path(rel).map_err(git_err)?;
    } else {
        let blob = repo.blob_path(Path::new(file_path)).map_err(git_err)?;
        // Preserve an existing filemode (e.g. 100755); default new files.
        let mode = old_head_entry
            .as_ref()
            .map(|e| e.filemode() as u32)
            .unwrap_or(0o100_644);
        let entry = git2::IndexEntry {
            ctime: git2::IndexTime::new(0, 0),
            mtime: git2::IndexTime::new(0, 0),
            dev: 0,
            ino: 0,
            mode,
            uid: 0,
            gid: 0,
            file_size: 0,
            id: blob,
            flags: 0,
            flags_extended: 0,
            path: rel_path.clone().into_bytes(),
        };
        index.add(&entry).map_err(git_err)?;
    }

    let tree_id = index.write_tree_to(repo).map_err(git_err)?;

    if let Some(ref parent_commit) = parent {
        if parent_commit.tree_id() == tree_id {
            return Ok(CommitOutcome::Unchanged {
                short_hash: format!("{:.7}", parent_commit.id()),
            });
        }
    }

    let tree = repo.find_tree(tree_id).map_err(git_err)?;
    let oid = if let Some(ref parent_commit) = parent {
        repo.commit(Some("HEAD"), &sig, &sig, &message, &tree, &[parent_commit])
            .map_err(git_err)?
    } else {
        repo.commit(Some("HEAD"), &sig, &sig, &message, &tree, &[])
            .map_err(git_err)?
    };

    // Keep `git status` truthful for the saved path (without this, HEAD moves
    // but the stale shared-index entry shows the file staged+unstaged forever
    // and the repo badge never goes clean). Best-effort — never fails a save.
    let _ = sync_shared_index_entry(repo, rel, old_head_entry.map(|e| e.id()), action == "delete");

    Ok(CommitOutcome::Committed {
        short_hash: format!("{:.7}", oid),
    })
}

/// `git commit -- <file>` partial-commit semantics for the shared index:
/// refresh the saved path's entry ONLY when the user had NOT staged their
/// own content for it. "Staged" = the shared-index oid differs from the
/// pre-commit HEAD oid (including a staged new file or a staged deletion).
/// User-staged state for the path is always left untouched.
fn sync_shared_index_entry(
    repo: &Repository,
    rel: &Path,
    old_head_id: Option<git2::Oid>,
    deleted: bool,
) -> Result<(), git2::Error> {
    let mut shared = repo.index()?;
    let staged_id = shared.get_path(rel, 0).map(|e| e.id);
    let user_staged = match (staged_id, old_head_id) {
        (Some(s), Some(h)) => s != h,
        (Some(_), None) => true,  // user staged a brand-new file
        (None, Some(_)) => true,  // user staged a deletion
        (None, None) => false,    // brand-new file, nothing staged
    };
    if !user_staged {
        if deleted {
            shared.remove_path(rel)?;
        } else {
            shared.add_path(rel)?;
        }
        shared.write()?;
    }
    Ok(())
}

/// Annotated checkpoint tag at HEAD (`marvelous/checkpoint-<stamp>`) — the
/// write half of the meaning-above-the-ledger model: a user-supplied name
/// for the current version, added without touching commit history. Returns
/// the tag name, or None when HEAD is unborn (a commitless repo has no
/// version to name — never an error, closing must not fail over git state).
/// Same-second name collisions retry with a numeric suffix; an existing
/// checkpoint is never overwritten.
pub fn checkpoint(repo: &Repository, description: &str) -> Result<Option<String>, AppError> {
    let target = match repo.head().ok().and_then(|h| h.peel_to_commit().ok()) {
        Some(c) => c,
        None => return Ok(None),
    };
    let sig = signature()?;
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S").to_string();
    for attempt in 0..10u32 {
        let name = if attempt == 0 {
            format!("marvelous/checkpoint-{}", stamp)
        } else {
            format!("marvelous/checkpoint-{}-{}", stamp, attempt + 1)
        };
        match repo.tag(&name, target.as_object(), &sig, description, false) {
            Ok(_) => return Ok(Some(name)),
            Err(e) if e.code() == git2::ErrorCode::Exists => continue,
            Err(e) => return Err(git_err(e)),
        }
    }
    Err(AppError::Git("checkpoint tag name exhausted retries".into()))
}

fn commit_touches_file(commit: &git2::Commit, rel_path: &str) -> bool {
    let tree = match commit.tree() {
        Ok(t) => t,
        Err(_) => return false,
    };
    let current = tree.get_path(Path::new(rel_path)).ok().map(|e| e.id());

    if commit.parent_count() == 0 {
        return current.is_some();
    }

    for parent in commit.parents() {
        let parent_id = parent
            .tree()
            .ok()
            .and_then(|t| t.get_path(Path::new(rel_path)).ok().map(|e| e.id()));
        if parent_id != current {
            return true;
        }
    }
    false
}

/// Commit log for one file.
pub fn file_log(repo: &Repository, file_path: &str, limit: usize) -> Result<Vec<GitLogEntry>, AppError> {
    let root = repo_root(repo)?;
    let rel_path = make_relative(file_path, &root);
    let mut entries = Vec::new();

    let mut revwalk = repo.revwalk().map_err(git_err)?;
    revwalk.push_head().map_err(git_err)?;
    revwalk.set_sorting(git2::Sort::TIME).map_err(git_err)?;

    for oid_result in revwalk {
        if entries.len() >= limit {
            break;
        }
        let oid = oid_result.map_err(git_err)?;
        let commit = repo.find_commit(oid).map_err(git_err)?;

        if !commit_touches_file(&commit, &rel_path) {
            continue;
        }

        let time = commit.time();
        let timestamp = chrono::DateTime::from_timestamp(time.seconds(), 0)
            .map(|dt| dt.format("%Y-%m-%dT%H:%M:%SZ").to_string())
            .unwrap_or_default();

        entries.push(GitLogEntry {
            hash: oid.to_string(),
            short_hash: format!("{:.7}", oid),
            message: commit.message().unwrap_or("").to_string(),
            author: commit.author().name().unwrap_or("Unknown").to_string(),
            timestamp,
        });
    }

    Ok(entries)
}

/// Full content of a file at a specific commit.
pub fn file_content_at_commit(
    repo: &Repository,
    file_path: &str,
    commit_hash: &str,
) -> Result<String, AppError> {
    let root = repo_root(repo)?;
    let rel_path = make_relative(file_path, &root);
    // revparse accepts full/short hashes AND symbolic refs ("HEAD") — the
    // save panel's Compare uses HEAD as its last-version baseline.
    let commit = repo
        .revparse_single(commit_hash)
        .and_then(|obj| obj.peel_to_commit())
        .map_err(git_err)?;
    let tree = commit.tree().map_err(git_err)?;
    let entry = tree.get_path(Path::new(&rel_path)).map_err(|_| {
        AppError::Config(format!(
            "File not found at commit {}: {}",
            commit_hash, rel_path
        ))
    })?;
    let blob = repo.find_blob(entry.id()).map_err(git_err)?;
    String::from_utf8(blob.content().to_vec())
        .map_err(|_| AppError::Config("File content is not valid UTF-8".to_string()))
}

fn print_file_diff(diff: &git2::Diff, rel_path: &str) -> Result<String, AppError> {
    let mut output = String::new();
    diff.print(git2::DiffFormat::Patch, |delta, _hunk, line| {
        let path = delta.new_file().path().unwrap_or(Path::new(""));
        if path.to_string_lossy() == rel_path || rel_path.is_empty() {
            let prefix = match line.origin() {
                '+' => "+",
                '-' => "-",
                ' ' => " ",
                _ => "",
            };
            output.push_str(prefix);
            output.push_str(&String::from_utf8_lossy(line.content()));
        }
        true
    })
    .map_err(git_err)?;
    Ok(output)
}

/// Unified diff of a file at a commit vs its parent.
pub fn file_diff_at_commit(
    repo: &Repository,
    file_path: &str,
    commit_hash: &str,
) -> Result<String, AppError> {
    let root = repo_root(repo)?;
    let rel_path = make_relative(file_path, &root);
    let oid = git2::Oid::from_str(commit_hash).map_err(git_err)?;
    let commit = repo.find_commit(oid).map_err(git_err)?;
    let tree = commit.tree().map_err(git_err)?;

    let parent_tree = commit.parent(0).ok().and_then(|p| p.tree().ok());

    let diff = repo
        .diff_tree_to_tree(parent_tree.as_ref(), Some(&tree), None)
        .map_err(git_err)?;

    print_file_diff(&diff, &rel_path)
}

/// Diff a file between two arbitrary commits (version comparison).
pub fn file_diff_between_commits(
    repo: &Repository,
    file_path: &str,
    from_hash: &str,
    to_hash: &str,
) -> Result<String, AppError> {
    let root = repo_root(repo)?;
    let rel_path = make_relative(file_path, &root);
    let from_oid = git2::Oid::from_str(from_hash).map_err(git_err)?;
    let to_oid = git2::Oid::from_str(to_hash).map_err(git_err)?;
    let from_tree = repo.find_commit(from_oid).map_err(git_err)?.tree().map_err(git_err)?;
    let to_tree = repo.find_commit(to_oid).map_err(git_err)?.tree().map_err(git_err)?;

    let diff = repo
        .diff_tree_to_tree(Some(&from_tree), Some(&to_tree), None)
        .map_err(git_err)?;

    print_file_diff(&diff, &rel_path)
}

/// Revert a file to its state at a given commit (writes to disk; records a
/// revert commit only when `commit` — manual recording mode reverts the
/// bytes without writing history, per the per-repo recording contract).
pub fn revert_file_to_commit(
    repo: &Repository,
    file_path: &str,
    commit_hash: &str,
    commit: bool,
) -> Result<(), AppError> {
    let root = repo_root(repo)?;
    let rel_path = make_relative(file_path, &root);
    let oid = git2::Oid::from_str(commit_hash).map_err(git_err)?;
    let commit_obj = repo.find_commit(oid).map_err(git_err)?;
    let tree = commit_obj.tree().map_err(git_err)?;

    let entry = tree.get_path(Path::new(&rel_path)).map_err(git_err)?;
    let blob = repo.find_blob(entry.id()).map_err(git_err)?;

    let full_path = root.join(&rel_path);
    fs::write(&full_path, blob.content())?;

    if commit {
        auto_commit(repo, file_path, "revert", None)?;
    }
    Ok(())
}

/// Repo-wide commit log (newest first), for the header badge's history
/// dropdown. Same shape as file_log but without the per-file filter.
pub fn repo_log(repo: &Repository, limit: usize) -> Result<Vec<GitLogEntry>, AppError> {
    let mut entries = Vec::new();
    let mut revwalk = repo.revwalk().map_err(git_err)?;
    revwalk.push_head().map_err(git_err)?;
    revwalk.set_sorting(git2::Sort::TIME).map_err(git_err)?;

    for oid_result in revwalk {
        if entries.len() >= limit {
            break;
        }
        let oid = oid_result.map_err(git_err)?;
        let commit = repo.find_commit(oid).map_err(git_err)?;

        let time = commit.time();
        let timestamp = chrono::DateTime::from_timestamp(time.seconds(), 0)
            .map(|dt| dt.format("%Y-%m-%dT%H:%M:%SZ").to_string())
            .unwrap_or_default();

        entries.push(GitLogEntry {
            hash: oid.to_string(),
            short_hash: format!("{:.7}", oid),
            message: commit.message().unwrap_or("").trim().to_string(),
            author: commit.author().name().unwrap_or("Unknown").to_string(),
            timestamp,
        });
    }

    Ok(entries)
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct CommitFileChange {
    pub path: String,
    pub insertions: u32,
    pub deletions: u32,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct CommitDetails {
    pub hash: String,
    pub short_hash: String,
    pub subject: String,
    pub body: String,
    pub author: String,
    pub timestamp: String,
    pub files: Vec<CommitFileChange>,
    pub total_insertions: u32,
    pub total_deletions: u32,
}

/// Full details for a single commit — subject/body split plus per-file
/// insertion/deletion stats (diff against the first parent; the empty tree
/// for a root commit).
pub fn commit_details(repo: &Repository, commit_hash: &str) -> Result<CommitDetails, AppError> {
    let oid = git2::Oid::from_str(commit_hash).map_err(git_err)?;
    let commit = repo.find_commit(oid).map_err(git_err)?;

    let time = commit.time();
    let timestamp = chrono::DateTime::from_timestamp(time.seconds(), 0)
        .map(|dt| dt.format("%Y-%m-%dT%H:%M:%SZ").to_string())
        .unwrap_or_default();

    let full_message = commit.message().unwrap_or("").to_string();
    let (subject, body) = match full_message.split_once("\n\n") {
        Some((s, b)) => (s.trim().to_string(), b.trim().to_string()),
        None => (full_message.trim().to_string(), String::new()),
    };

    let author_name = commit.author().name().unwrap_or("Unknown").to_string();

    let tree = commit.tree().map_err(git_err)?;
    let parent_tree = commit.parent(0).ok().and_then(|p| p.tree().ok());
    let diff = repo
        .diff_tree_to_tree(parent_tree.as_ref(), Some(&tree), None)
        .map_err(git_err)?;
    let stats = diff.stats().map_err(git_err)?;
    let total_insertions = stats.insertions() as u32;
    let total_deletions = stats.deletions() as u32;

    let mut files: Vec<CommitFileChange> = Vec::new();
    for delta_idx in 0..diff.deltas().len() {
        if let Some(patch) = git2::Patch::from_diff(&diff, delta_idx).ok().flatten() {
            let line_stats = patch.line_stats().map_err(git_err)?;
            let delta = patch.delta();
            let path = delta
                .new_file()
                .path()
                .or_else(|| delta.old_file().path())
                .map(|p| p.to_string_lossy().replace('\\', "/"))
                .unwrap_or_default();
            files.push(CommitFileChange {
                path,
                insertions: line_stats.1 as u32, // (context, insertions, deletions)
                deletions: line_stats.2 as u32,
            });
        }
    }

    Ok(CommitDetails {
        hash: oid.to_string(),
        short_hash: format!("{:.7}", oid),
        subject,
        body,
        author: author_name,
        timestamp,
        files,
        total_insertions,
        total_deletions,
    })
}

/// Repository status (branch, clean/dirty, uncommitted count, root).
pub fn repo_status(repo: &Repository) -> Result<GitStatus, AppError> {
    let branch = repo
        .head()
        .ok()
        .and_then(|h| h.shorthand().map(|s| s.to_string()))
        .unwrap_or_else(|| "HEAD".to_string());

    let mut opts = StatusOptions::new();
    opts.include_untracked(true);
    let statuses = repo.statuses(Some(&mut opts)).map_err(git_err)?;
    let uncommitted_count = statuses.len();

    Ok(GitStatus {
        branch,
        is_clean: uncommitted_count == 0,
        uncommitted_count,
        repo_root: repo_root(repo)?.to_string_lossy().to_string(),
        is_worktree: repo.is_worktree(),
    })
}
