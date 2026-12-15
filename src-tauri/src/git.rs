//! Git integration, scoped to the open workspace folder. The defining
//! behavioural rule: the
//! repo is NEVER auto-initialized. Git features are available exactly when
//! the workspace folder (or an ancestor) already is a git repository;
//! otherwise every function returns AppError::NoRepo and the frontend hides
//! the git surfaces.

use std::collections::HashMap;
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
    /// Hash of the current commit, None before the first one. The history
    /// views reload when it changes, whoever made the commit.
    pub head: Option<String>,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct GitLogEntry {
    pub hash: String,
    pub short_hash: String,
    pub message: String,
    pub author: String,
    pub timestamp: String,
    /// True when Marvelous worded the message itself ("Update notes.md"),
    /// false for a typed note or anyone else's commit. The history views show
    /// the message only when it says something.
    pub auto_message: bool,
    /// What the user called this version, newest name first (see `checkpoint`).
    pub names: Vec<String>,
    /// In one file's log: this version started from the text of the next older
    /// one in the list. False where two branches interleave, and there a
    /// combined change across the pair would show edits nobody made.
    pub continues_older: bool,
    /// In one file's log: the version that removed the file.
    pub deleted: bool,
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

/// Ends the email of every commit Marvelous makes.
const SIGNATURE_DOMAIN: &str = "@marvelous";

/// The message for a save nobody annotated. `is_auto_message` recognises what
/// this writes, so the two have to change together.
fn auto_message(action: &str, rel_path: &str) -> String {
    let verb = match action {
        "create" => "Create",
        "delete" => "Delete",
        "revert" => "Revert",
        _ => "Update",
    };
    format!("{verb} {rel_path}")
}

/// Whether `auto_message` wrote this commit's message. A typed note can start
/// with the same verb ("Update the intro"), so what follows must also be a path
/// in the commit, or in its parent for a deletion.
fn is_auto_message(commit: &git2::Commit) -> bool {
    if !commit.author().email().is_some_and(|e| e.ends_with(SIGNATURE_DOMAIN)) {
        return false;
    }
    let Some((verb, rel_path)) = commit.message().and_then(|m| m.split_once(' ')) else {
        return false;
    };
    let in_tree = |c: &git2::Commit| {
        c.tree().is_ok_and(|t| t.get_path(Path::new(rel_path)).is_ok())
    };
    matches!(verb, "Create" | "Delete" | "Revert" | "Update")
        && (in_tree(commit) || commit.parent(0).is_ok_and(|p| in_tree(&p)))
}

fn signature() -> Result<Signature<'static>, AppError> {
    let name = std::env::var("USERNAME")
        .or_else(|_| std::env::var("USER"))
        .unwrap_or_else(|_| "Marvelous".to_string());
    Signature::now(
        &name,
        &format!("{}{}", name.to_lowercase().replace(' ', "."), SIGNATURE_DOMAIN),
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
        None => auto_message(action, &rel_path),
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

/// Every name given by `checkpoint`, by the commit it was given to, newest
/// first. Sorted here because git lists packed tags apart from loose ones; the
/// tag names are timestamps.
fn checkpoint_names(repo: &Repository) -> HashMap<git2::Oid, Vec<String>> {
    let mut names: HashMap<git2::Oid, Vec<String>> = HashMap::new();
    let Ok(refs) = repo.references_glob("refs/tags/marvelous/checkpoint-*") else {
        return names;
    };
    let mut tags: Vec<git2::Reference> = refs.flatten().collect();
    tags.sort_by(|a, b| b.name_bytes().cmp(a.name_bytes()));
    for tag in tags {
        let Ok(commit) = tag.peel_to_commit() else { continue };
        let Ok(annotated) = tag.peel_to_tag() else { continue };
        let name = annotated.message().unwrap_or("").trim();
        if !name.is_empty() {
            names.entry(commit.id()).or_default().push(name.to_string());
        }
    }
    names
}

fn blob_at(commit: &git2::Commit, rel_path: &str) -> Option<git2::Oid> {
    commit.tree().ok()?.get_path(Path::new(rel_path)).ok().map(|e| e.id())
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

fn log_entry(commit: &git2::Commit, names: Vec<String>) -> GitLogEntry {
    GitLogEntry {
        hash: commit.id().to_string(),
        short_hash: format!("{:.7}", commit.id()),
        message: commit.message().unwrap_or("").trim().to_string(),
        author: commit.author().name().unwrap_or("Unknown").to_string(),
        timestamp: chrono::DateTime::from_timestamp(commit.time().seconds(), 0)
            .map(|dt| dt.format("%Y-%m-%dT%H:%M:%SZ").to_string())
            .unwrap_or_default(),
        auto_message: is_auto_message(commit),
        names,
        continues_older: true,
        deleted: false,
    }
}

/// Newest-first commit log, of one file when `rel_path` is given. Empty before
/// the first commit.
fn log(
    repo: &Repository,
    rel_path: Option<&str>,
    limit: usize,
) -> Result<Vec<GitLogEntry>, AppError> {
    if repo.head().is_err() {
        return Ok(Vec::new());
    }
    let mut revwalk = repo.revwalk().map_err(git_err)?;
    revwalk.push_head().map_err(git_err)?;
    // TOPOLOGICAL as well: by time alone, commits made in the same second (a
    // rename makes two) can come out child-after-parent, and a range taken
    // from that order would run backwards.
    revwalk
        .set_sorting(git2::Sort::TOPOLOGICAL | git2::Sort::TIME)
        .map_err(git_err)?;

    let mut names = checkpoint_names(repo);
    // A name is given to the whole folder, usually at a commit that did not
    // touch this file. What it names here is the content the file had then, so
    // it waits for the version that wrote that content.
    let mut waiting: Vec<(git2::Oid, String)> = Vec::new();
    // What the file held just before the last entry pushed.
    let mut started_from: Option<git2::Oid> = None;
    let mut entries: Vec<GitLogEntry> = Vec::new();
    for oid in revwalk {
        if entries.len() >= limit {
            break;
        }
        let commit = repo.find_commit(oid.map_err(git_err)?).map_err(git_err)?;
        let mut here = names.remove(&commit.id()).unwrap_or_default();
        let mut deleted = false;
        if let Some(rel_path) = rel_path {
            let blob = blob_at(&commit, rel_path);
            if !here.is_empty() {
                if let Some(blob) = blob {
                    waiting.extend(here.drain(..).map(|name| (blob, name)));
                }
                here.clear();
            }
            if !commit_touches_file(&commit, rel_path) {
                continue;
            }
            waiting.retain(|(wanted, name)| {
                let found = Some(*wanted) == blob;
                if found {
                    here.push(name.clone());
                }
                !found
            });
            if let Some(newer) = entries.last_mut() {
                newer.continues_older = started_from == blob;
            }
            // The first parent, because that is what a version's own change is
            // measured from (file_diff_range).
            started_from = commit.parent(0).ok().and_then(|p| blob_at(&p, rel_path));
            deleted = blob.is_none();
        }
        entries.push(GitLogEntry { deleted, ..log_entry(&commit, here) });
    }
    Ok(entries)
}

/// Commit log for one file.
pub fn file_log(repo: &Repository, file_path: &str, limit: usize) -> Result<Vec<GitLogEntry>, AppError> {
    log(repo, Some(&make_relative(file_path, &repo_root(repo)?)), limit)
}

/// Repo-wide commit log, for the repository history overlay.
pub fn repo_log(repo: &Repository, limit: usize) -> Result<Vec<GitLogEntry>, AppError> {
    log(repo, None, limit)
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
        // The "diff --git" and "index" header lines: nothing a reader needs.
        if line.origin() == 'F' {
            return true;
        }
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

/// What a run of versions changed in one file: from just before `oldest` to
/// `newest`. The same hash twice is a single version's own change. `oldest`
/// may be the repo's first commit, where there is nothing before it.
pub fn file_diff_range(
    repo: &Repository,
    file_path: &str,
    oldest: &str,
    newest: &str,
) -> Result<String, AppError> {
    let rel_path = make_relative(file_path, &repo_root(repo)?);
    let find = |hash: &str| {
        git2::Oid::from_str(hash).and_then(|oid| repo.find_commit(oid)).map_err(git_err)
    };
    let before = find(oldest)?.parent(0).ok().and_then(|p| p.tree().ok());
    let after = find(newest)?.tree().map_err(git_err)?;

    // Only this path: two distant commits can differ in thousands of files.
    let mut opts = git2::DiffOptions::new();
    opts.pathspec(&rel_path).disable_pathspec_match(true);
    let diff = repo
        .diff_tree_to_tree(before.as_ref(), Some(&after), Some(&mut opts))
        .map_err(git_err)?;
    print_file_diff(&diff, &rel_path)
}

/// Whether the file on disk holds text that no version in this branch's history
/// holds, which overwriting it would destroy. Written by "Just save", or by an
/// agent nobody has committed for yet.
pub fn has_unrecorded_text(repo: &Repository, file_path: &str) -> Result<bool, AppError> {
    let bytes = match fs::read(file_path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(e) => return Err(e.into()),
    };
    // Hashed in memory, as it is and as autocrlf would store it. Asking git to
    // filter the file would write an object into the repository.
    let hash = |b: &[u8]| git2::Oid::hash_object(git2::ObjectType::Blob, b).map_err(git_err);
    let mut unix = Vec::with_capacity(bytes.len());
    for (i, &b) in bytes.iter().enumerate() {
        if b != b'\r' || bytes.get(i + 1) != Some(&b'\n') {
            unix.push(b);
        }
    }
    let on_disk = [Some(hash(&bytes)?), Some(hash(&unix)?)];

    if repo.head().is_err() {
        return Ok(true);
    }
    let rel_path = make_relative(file_path, &repo_root(repo)?);
    let mut revwalk = repo.revwalk().map_err(git_err)?;
    revwalk.push_head().map_err(git_err)?;
    for oid in revwalk {
        let commit = repo.find_commit(oid.map_err(git_err)?).map_err(git_err)?;
        if on_disk.contains(&blob_at(&commit, &rel_path)) {
            return Ok(false);
        }
    }
    Ok(true)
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
        head: repo.head().ok().and_then(|h| h.target()).map(|oid| oid.to_string()),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TempRepo {
        dir: tempfile::TempDir,
        repo: Repository,
    }

    impl TempRepo {
        fn new() -> Self {
            let dir = tempfile::tempdir().unwrap();
            let repo = Repository::init(dir.path()).unwrap();
            Self { dir, repo }
        }

        fn path(&self, name: &str) -> String {
            // Through repo_root: the temp dir can be a symlink or a short name.
            repo_root(&self.repo).unwrap().join(name).to_string_lossy().to_string()
        }

        /// Write a file and record it the way a save does.
        fn save(&self, name: &str, text: &str, note: Option<&str>) {
            fs::write(self.dir.path().join(name), text).unwrap();
            auto_commit(&self.repo, &self.path(name), "update", note).unwrap();
        }
    }

    #[test]
    fn range_covers_every_version_in_it_and_no_other_file() {
        let r = TempRepo::new();
        r.save("a.md", "one\n", None);
        r.save("a.md", "one\ntwo\n", None);
        r.save("b.md", "elsewhere\n", None);
        r.save("a.md", "one\ntwo\nthree\n", None);
        let log = file_log(&r.repo, &r.path("a.md"), 10).unwrap();
        assert_eq!(log.len(), 3);

        let diff = file_diff_range(&r.repo, &r.path("a.md"), &log[1].hash, &log[0].hash).unwrap();
        assert!(diff.contains("+two") && diff.contains("+three"), "{diff}");
        assert!(!diff.contains("+one") && !diff.contains("elsewhere"), "{diff}");
        assert!(!diff.contains("diff --git") && !diff.contains("index "), "{diff}");

        let single = file_diff_range(&r.repo, &r.path("a.md"), &log[1].hash, &log[1].hash).unwrap();
        assert!(single.contains("+two") && !single.contains("+three"), "{single}");
    }

    #[test]
    fn range_reaches_back_to_the_first_commit() {
        let r = TempRepo::new();
        r.save("a.md", "one\n", None);
        r.save("a.md", "one\ntwo\n", None);
        let log = file_log(&r.repo, &r.path("a.md"), 10).unwrap();
        let diff = file_diff_range(&r.repo, &r.path("a.md"), &log[1].hash, &log[0].hash).unwrap();
        assert!(diff.contains("+one") && diff.contains("+two"), "{diff}");
    }

    #[test]
    fn path_is_taken_literally() {
        let r = TempRepo::new();
        r.save("a1.md", "other\n", None);
        r.save("a[1].md", "mine\n", None);
        let log = file_log(&r.repo, &r.path("a[1].md"), 10).unwrap();
        let diff = file_diff_range(&r.repo, &r.path("a[1].md"), &log[0].hash, &log[0].hash).unwrap();
        assert!(diff.contains("+mine"), "{diff}");
    }

    #[test]
    fn only_messages_we_worded_count_as_automatic() {
        let r = TempRepo::new();
        r.save("a.md", "1", None);
        r.save("a.md", "2", Some("Update the intro"));
        r.save("my notes.md", "3", None);
        fs::remove_file(r.dir.path().join("a.md")).unwrap();
        auto_commit(&r.repo, &r.path("a.md"), "delete", None).unwrap();

        // Someone else's commit, worded exactly as ours would be.
        fs::write(r.dir.path().join("c.md"), "4").unwrap();
        let mut index = r.repo.index().unwrap();
        index.add_path(Path::new("c.md")).unwrap();
        let tree = r.repo.find_tree(index.write_tree().unwrap()).unwrap();
        let them = Signature::now("Sam", "sam@example.com").unwrap();
        let parent = r.repo.head().unwrap().peel_to_commit().unwrap();
        r.repo.commit(Some("HEAD"), &them, &them, "Update c.md", &tree, &[&parent]).unwrap();

        let auto: Vec<bool> = repo_log(&r.repo, 10).unwrap().iter().map(|e| e.auto_message).collect();
        // Newest first: theirs, our delete, our save with a space, the note, our save.
        assert_eq!(auto, [false, true, true, false, true]);
    }

    #[test]
    fn a_name_lands_on_the_version_the_file_had_then() {
        let r = TempRepo::new();
        r.save("a.md", "1", None);
        r.save("a.md", "2", None);
        r.save("b.md", "x", None);
        checkpoint(&r.repo, "Draft one").unwrap();
        r.save("a.md", "3", None);
        r.save("new.md", "later", None);
        checkpoint(&r.repo, "Draft two").unwrap();
        checkpoint(&r.repo, "Sent to Sam").unwrap();
        // Somebody else's tag is not one of ours.
        let head = r.repo.head().unwrap().peel_to_commit().unwrap();
        r.repo.tag_lightweight("v1.0", head.as_object(), false).unwrap();

        let names = |f: &str| -> Vec<Vec<String>> {
            file_log(&r.repo, &r.path(f), 10).unwrap().into_iter().map(|e| e.names).collect()
        };
        let none: Vec<String> = vec![];
        assert_eq!(names("a.md"), [vec!["Sent to Sam".into(), "Draft two".into()], vec!["Draft one".to_string()], none.clone()]);
        // Did not exist when "Draft one" was given.
        assert_eq!(names("new.md"), [vec!["Sent to Sam".to_string(), "Draft two".into()]]);

        let repo: Vec<usize> = repo_log(&r.repo, 10).unwrap().iter().map(|e| e.names.len()).collect();
        assert_eq!(repo, [2, 0, 1, 0, 0]);
    }

    /// A commit on explicit parents, without touching HEAD or the disk.
    fn commit_on(repo: &Repository, files: &[(&str, &str)], parents: &[git2::Oid], secs: i64) -> git2::Oid {
        let mut builder = repo.treebuilder(None).unwrap();
        for (name, text) in files {
            builder.insert(name, repo.blob(text.as_bytes()).unwrap(), 0o100_644).unwrap();
        }
        let tree = repo.find_tree(builder.write().unwrap()).unwrap();
        let sig = Signature::new("Sam", "sam@example.com", &git2::Time::new(secs, 0)).unwrap();
        let parents: Vec<_> = parents.iter().map(|p| repo.find_commit(*p).unwrap()).collect();
        repo.commit(None, &sig, &sig, "edit", &tree, &parents.iter().collect::<Vec<_>>()).unwrap()
    }

    #[test]
    fn versions_on_interleaved_branches_do_not_claim_to_follow_each_other() {
        let r = TempRepo::new();
        let t = 1_700_000_000;
        let base = commit_on(&r.repo, &[("a.md", "base\n")], &[], t);
        let main1 = commit_on(&r.repo, &[("a.md", "base\nmain\n")], &[base], t + 60);
        let side1 = commit_on(&r.repo, &[("a.md", "side\nbase\n")], &[base], t + 120);
        let merge = commit_on(&r.repo, &[("a.md", "side\nbase\nmain\n")], &[main1, side1], t + 180);
        let after = commit_on(&r.repo, &[("a.md", "side\nbase\nmain\nend\n")], &[merge], t + 240);
        r.repo.reference("refs/heads/work", after, true, "test").unwrap();
        r.repo.set_head("refs/heads/work").unwrap();

        let log = file_log(&r.repo, &r.path("a.md"), 10).unwrap();
        assert_eq!(log.len(), 5);
        assert!(log[0].continues_older, "a plain edit after the merge follows it");
        // Wherever a pair claims to follow on, the range must be exactly the
        // two versions' own changes: nothing removed that neither removed.
        for pair in log.windows(2).filter(|p| p[0].continues_older) {
            let range = file_diff_range(&r.repo, &r.path("a.md"), &pair[1].hash, &pair[0].hash).unwrap();
            assert!(!range.lines().any(|l| l.starts_with('-')), "{range}");
        }
        let follows: Vec<bool> = log.iter().map(|e| e.continues_older).collect();
        assert!(follows[..4].contains(&false), "{follows:?}");
    }

    #[test]
    fn a_deletion_is_marked_and_a_straight_history_follows_on_through_it() {
        let r = TempRepo::new();
        r.save("a.md", "1", None);
        fs::remove_file(r.dir.path().join("a.md")).unwrap();
        auto_commit(&r.repo, &r.path("a.md"), "delete", None).unwrap();
        r.save("a.md", "2", None);
        let log = file_log(&r.repo, &r.path("a.md"), 10).unwrap();
        assert_eq!(log.iter().map(|e| e.deleted).collect::<Vec<_>>(), [false, true, false]);
        assert!(log.iter().all(|e| e.continues_older));
    }

    #[test]
    fn names_stay_newest_first_when_git_packs_the_older_tag() {
        let r = TempRepo::new();
        r.save("a.md", "1", None);
        let head = r.repo.head().unwrap().peel_to_commit().unwrap();
        let sig = signature().unwrap();
        let tag = |stamp: &str, name: &str| {
            let tag = format!("marvelous/checkpoint-{stamp}");
            r.repo.tag(&tag, head.as_object(), &sig, name, false).unwrap().to_string()
        };
        let old = tag("20260101-000000", "Older");
        tag("20260102-000000", "Newer");
        let git = r.repo.path();
        fs::write(git.join("packed-refs"), format!("# pack-refs with: peeled fully-peeled sorted \n{old} refs/tags/marvelous/checkpoint-20260101-000000\n^{}\n", head.id())).unwrap();
        fs::remove_file(git.join("refs/tags/marvelous/checkpoint-20260101-000000")).unwrap();
        let repo = Repository::open(git).unwrap();
        assert_eq!(repo_log(&repo, 1).unwrap()[0].names, ["Newer", "Older"]);
    }

    #[test]
    fn unrecorded_text_is_what_no_version_holds() {
        let r = TempRepo::new();
        let (path, file) = (r.path("a.md"), r.dir.path().join("a.md"));
        r.save("a.md", "one\ntwo\n", None);
        r.save("a.md", "three\n", None);
        assert!(!has_unrecorded_text(&r.repo, &path).unwrap());
        // Written by an agent, or with versions off.
        fs::write(&file, "never committed\n").unwrap();
        assert!(has_unrecorded_text(&r.repo, &path).unwrap());
        // An older version put back is safe, whatever its line endings.
        fs::write(&file, "one\r\ntwo\r\n").unwrap();
        assert!(!has_unrecorded_text(&r.repo, &path).unwrap());
        fs::remove_file(&file).unwrap();
        assert!(!has_unrecorded_text(&r.repo, &path).unwrap());
    }

    #[test]
    fn a_repo_with_no_commits_has_no_head_and_no_history() {
        let r = TempRepo::new();
        assert_eq!(repo_status(&r.repo).unwrap().head, None);
        assert!(repo_log(&r.repo, 10).unwrap().is_empty());
        assert!(file_log(&r.repo, &r.path("a.md"), 10).unwrap().is_empty());

        r.save("a.md", "1", None);
        let head = repo_status(&r.repo).unwrap().head;
        assert_eq!(head, Some(repo_log(&r.repo, 10).unwrap()[0].hash.clone()));
    }
}
