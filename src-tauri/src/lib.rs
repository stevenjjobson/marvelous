mod commands;
mod error;
mod git;
mod launch;
mod state;

use commands::{
    config_commands, file_ops, fs_commands, git_commands, outline_commands, search_commands,
    watch_commands, workspace_commands,
};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default();

    // Single-instance must be the FIRST registered plugin. A second launch
    // (e.g. double-clicking an associated file) lands here: queue the file,
    // nudge the frontend, focus the existing window, and the new process exits.
    #[cfg(desktop)]
    {
        use tauri::{Emitter, Manager};
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            if let Some(path) = launch::extract_file_arg(&argv[1..], Some(&cwd)) {
                app.state::<state::AppState>()
                    .pending_open
                    .lock()
                    .unwrap()
                    .push(path);
                let _ = app.emit_to("main", "marvelous://open-pending", ());
            }
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.show();
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }));
    }

    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_shell::init())
        .manage(state::AppState::default())
        .setup(|app| {
            // First-launch argv (file association / "Open with"). Queued, not
            // emitted — the webview has no listener yet during setup.
            use tauri::Manager;
            let argv: Vec<std::ffi::OsString> = std::env::args_os().skip(1).collect();
            if let Some(path) = launch::extract_file_arg(&argv, None) {
                app.state::<state::AppState>()
                    .pending_open
                    .lock()
                    .unwrap()
                    .push(path);
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            workspace_commands::open_workspace,
            workspace_commands::get_workspace,
            workspace_commands::list_workspace_files,
            workspace_commands::list_markdown_files,
            workspace_commands::get_markdown_backlinks,
            workspace_commands::get_wikilink_refs,
            workspace_commands::rewrite_text_links,
            workspace_commands::get_home_dir,
            workspace_commands::list_dir,
            workspace_commands::list_drives,
            workspace_commands::is_obsidian_vault,
            fs_commands::read_file,
            fs_commands::save_file,
            fs_commands::save_file_external,
            fs_commands::read_image_data_url,
            fs_commands::reveal_in_explorer,
            fs_commands::open_path_default,
            fs_commands::open_in_shell,
            file_ops::fs_create_file,
            file_ops::fs_create_dir,
            file_ops::fs_rename,
            file_ops::fs_duplicate,
            file_ops::fs_move,
            file_ops::fs_trash,
            file_ops::fs_rewrite_spans,
            outline_commands::markdown_headings,
            search_commands::search_workspace,
            search_commands::file_stats,
            watch_commands::watch_files,
            watch_commands::watch_workspace,
            git_commands::git_discover_root,
            git_commands::git_repo_status,
            git_commands::git_status_for_path,
            git_commands::git_repo_log,
            git_commands::git_commit_details,
            git_commands::git_auto_commit,
            git_commands::git_checkpoint,
            git_commands::git_file_history,
            git_commands::git_file_at_commit,
            git_commands::git_file_diff_range,
            git_commands::git_has_unrecorded_text,
            git_commands::git_revert_file,
            config_commands::load_config,
            config_commands::save_config,
            launch::take_launch_files,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
