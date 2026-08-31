// Create, rename, duplicate, move and trash — the file operations reachable
// from the two sidebar trees.
//
// SCOPE IS DELIBERATELY NARROW, and the narrowness is the safety argument
// rather than an unfinished edge. Folders can be created, and renamed only
// while empty; they cannot be moved or deleted here. Every operation that is
// refused is one click from the system file manager, which does it properly
// and offers an undo this app cannot.
//
// What that buys: no operation in this module changes the path of a file that
// already exists inside a folder. Every path change is a single path, so the
// frontend never has to re-key a prefix across its stores — the class of bug
// where one missed match silently strands state.

use std::fs;
use std::path::{Path, PathBuf};

use crate::commands::fs_commands::write_atomic;
use crate::error::AppError;

/// Refuse to write over something that already exists. A rename that silently
/// replaces a file is far worse than one that fails, and the check costs
/// nothing next to the recovery.
fn refuse_if_exists(path: &Path) -> Result<(), AppError> {
    if path.exists() {
        return Err(AppError::Validation(format!(
            "There is already something called {} here.",
            path.file_name().unwrap_or_default().to_string_lossy()
        )));
    }
    Ok(())
}

/// Empty means ZERO entries — not "nothing the tree displays". A folder
/// holding only images renders as absent from the workspace tree and is not
/// empty; a `.gitkeep` inside one makes it tracked. Re-checked here rather
/// than trusted from the menu, because an agent can write into the folder
/// between the right-click and the confirm.
fn refuse_if_not_empty(path: &Path) -> Result<(), AppError> {
    if path.is_dir() && fs::read_dir(path)?.next().is_some() {
        return Err(AppError::Validation(
            "This folder is not empty. Marvelous renames a folder only while it is empty — use the system file manager for anything more.".into(),
        ));
    }
    Ok(())
}

/// Reject names that cannot round-trip: a path separator would silently
/// relocate the file, and a leading dot produces something the workspace tree
/// never renders, since `walk` skips dot-prefixed entries.
fn validate_name(name: &str) -> Result<(), AppError> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err(AppError::Validation("Give it a name.".into()));
    }
    if trimmed.starts_with('.') {
        return Err(AppError::Validation(
            "Names starting with a dot are hidden, and would not appear in the tree.".into(),
        ));
    }
    if trimmed.contains('/') || trimmed.contains('\\') {
        return Err(AppError::Validation(
            "A name cannot contain a path separator.".into(),
        ));
    }
    const RESERVED: [char; 7] = [':', '*', '?', '"', '<', '>', '|'];
    if trimmed.contains(RESERVED) {
        return Err(AppError::Validation(
            "Windows does not allow these characters in a name: : * ? \" < > |".into(),
        ));
    }
    Ok(())
}

#[tauri::command]
pub fn fs_create_file(
    dir: String,
    name: String,
    content: Option<String>,
) -> Result<String, AppError> {
    validate_name(&name)?;
    let parent = PathBuf::from(&dir);
    if !parent.is_dir() {
        return Err(AppError::FileNotFound(dir));
    }
    let target = parent.join(name.trim());
    refuse_if_exists(&target)?;
    fs::write(&target, content.unwrap_or_default())?;
    Ok(target.to_string_lossy().to_string())
}

#[tauri::command]
pub fn fs_create_dir(dir: String, name: String) -> Result<String, AppError> {
    validate_name(&name)?;
    let parent = PathBuf::from(&dir);
    if !parent.is_dir() {
        return Err(AppError::FileNotFound(dir));
    }
    let target = parent.join(name.trim());
    refuse_if_exists(&target)?;
    // create_dir, not create_dir_all: the parent must already exist. Creating
    // a chain here would quietly resurrect a folder deleted moments ago.
    fs::create_dir(&target)?;
    Ok(target.to_string_lossy().to_string())
}

#[tauri::command]
pub fn fs_rename(path: String, name: String) -> Result<String, AppError> {
    validate_name(&name)?;
    let from = PathBuf::from(&path);
    if !from.exists() {
        return Err(AppError::FileNotFound(path));
    }
    refuse_if_not_empty(&from)?;
    let target = from
        .parent()
        .ok_or_else(|| AppError::Validation("That path has no parent folder.".into()))?
        .join(name.trim());
    // A case-only rename on Windows lands on the same file; skip the guard so
    // notes.md -> Notes.md is not rejected as already existing.
    if target != from {
        refuse_if_exists(&target)?;
    }
    fs::rename(&from, &target)?;
    Ok(target.to_string_lossy().to_string())
}

#[tauri::command]
pub fn fs_duplicate(path: String) -> Result<String, AppError> {
    let from = PathBuf::from(&path);
    if !from.is_file() {
        return Err(AppError::Validation("Only files can be duplicated.".into()));
    }
    let parent = from
        .parent()
        .ok_or_else(|| AppError::Validation("That path has no parent folder.".into()))?;
    let stem = from.file_stem().unwrap_or_default().to_string_lossy().to_string();
    let ext = from
        .extension()
        .map(|e| format!(".{}", e.to_string_lossy()))
        .unwrap_or_default();

    // "note (copy).md", then "note (copy 2).md" — bounded so a folder that
    // somehow holds every variant fails loudly instead of spinning.
    for n in 1..1000 {
        let suffix = if n == 1 {
            "(copy)".to_string()
        } else {
            format!("(copy {})", n)
        };
        let candidate = parent.join(format!("{} {}{}", stem, suffix, ext));
        if !candidate.exists() {
            fs::copy(&from, &candidate)?;
            return Ok(candidate.to_string_lossy().to_string());
        }
    }
    Err(AppError::Validation("There are already too many copies of that file.".into()))
}

#[tauri::command]
pub fn fs_move(path: String, to_dir: String) -> Result<String, AppError> {
    let from = PathBuf::from(&path);
    if !from.is_file() {
        return Err(AppError::Validation(
            "Only files can be moved from here. Use the system file manager to move a folder.".into(),
        ));
    }
    let dest_dir = PathBuf::from(&to_dir);
    if !dest_dir.is_dir() {
        return Err(AppError::FileNotFound(to_dir));
    }
    let target = dest_dir.join(from.file_name().unwrap_or_default());
    if target == from {
        return Ok(target.to_string_lossy().to_string());
    }
    refuse_if_exists(&target)?;

    // rename cannot cross volumes, and every drive is a first-class
    // destination in the Explorer sidebar — so a cross-drive move is an
    // ordinary action here, not an edge case. Copy-then-remove is the
    // fallback, and the copy has to succeed before the original goes anywhere.
    if fs::rename(&from, &target).is_err() {
        fs::copy(&from, &target)?;
        fs::remove_file(&from)?;
    }
    Ok(target.to_string_lossy().to_string())
}

/// One span to replace, with the text that was there when it was scanned.
#[derive(Debug, Clone, serde::Deserialize)]
pub struct SpanEdit {
    pub offset: usize,
    pub len: usize,
    /// What the scan saw at this span. The write refuses if it is not still
    /// there — the alternative is writing at an offset that has since moved,
    /// which corrupts the file rather than failing it.
    pub expect: String,
    pub replacement: String,
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileRewrite {
    pub path: String,
    /// Byte length of the file at scan time — the cheap whole-file guard that
    /// catches an edit elsewhere in the file having shifted every offset.
    pub expect_len: usize,
    pub spans: Vec<SpanEdit>,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct RewriteOutcome {
    pub path: String,
    pub written: bool,
    /// Why it was skipped, in prose, for a surface that has to explain itself.
    pub reason: Option<String>,
}

/// Replace byte spans across many files, atomically per file.
///
/// Never all-or-nothing across the SET: a file someone edited between the
/// scan and the confirm is skipped and reported while the rest are written.
/// The alternative — refusing the whole batch — turns one stale file into a
/// rename whose links all stayed broken, and the caller cannot tell which
/// file caused it.
#[tauri::command]
pub fn fs_rewrite_spans(edits: Vec<FileRewrite>) -> Result<Vec<RewriteOutcome>, AppError> {
    let mut out = Vec::new();
    for edit in edits {
        let target = PathBuf::from(&edit.path);
        let content = match fs::read_to_string(&target) {
            Ok(c) => c,
            Err(e) => {
                out.push(RewriteOutcome {
                    path: edit.path,
                    written: false,
                    reason: Some(format!("Could not read it: {}", e)),
                });
                continue;
            }
        };
        if content.len() != edit.expect_len {
            out.push(RewriteOutcome {
                path: edit.path,
                written: false,
                reason: Some("It changed on disk after the links were found.".into()),
            });
            continue;
        }

        // Descending, so applying one span cannot move the next one.
        let mut spans = edit.spans;
        spans.sort_by(|a, b| b.offset.cmp(&a.offset));
        let mut body = content;
        let mut stale = false;
        for span in &spans {
            let end = span.offset + span.len;
            if end > body.len() || !body.is_char_boundary(span.offset) || !body.is_char_boundary(end)
            {
                stale = true;
                break;
            }
            if body[span.offset..end] != span.expect {
                stale = true;
                break;
            }
            body.replace_range(span.offset..end, &span.replacement);
        }
        if stale {
            out.push(RewriteOutcome {
                path: edit.path,
                written: false,
                reason: Some("A link moved after it was found — nothing was written here.".into()),
            });
            continue;
        }

        match write_atomic(&target, &body) {
            Ok(()) => out.push(RewriteOutcome {
                path: edit.path,
                written: true,
                reason: None,
            }),
            Err(e) => out.push(RewriteOutcome {
                path: edit.path,
                written: false,
                reason: Some(format!("Could not write it: {}", e)),
            }),
        }
    }
    Ok(out)
}

/// To the OS recycle bin, never `unlink` — the undo has to live somewhere,
/// and the platform already provides it.
#[tauri::command]
pub fn fs_trash(path: String) -> Result<(), AppError> {
    let target = PathBuf::from(&path);
    if !target.exists() {
        return Err(AppError::FileNotFound(path));
    }
    if target.is_dir() {
        return Err(AppError::Validation(
            "Marvelous does not delete folders. Use the system file manager — it is one click away in this menu.".into(),
        ));
    }
    trash::delete(&target)
        .map_err(|e| AppError::Validation(format!("Could not move it to the recycle bin: {}", e)))
}
