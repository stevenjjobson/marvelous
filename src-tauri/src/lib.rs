mod commands;
mod error;
#[cfg(feature = "full")]
mod full;
mod launch;
mod state;

use commands::{config_commands, fs_commands, outline_commands, watch_commands};

/// The commands both apps answer: reading, writing and watching documents,
/// the outline, settings and files handed over by Windows.
fn shared_handler() -> impl Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool + Send + Sync + 'static {
    tauri::generate_handler![
        fs_commands::read_file,
        fs_commands::save_file,
        fs_commands::save_file_external,
        fs_commands::file_facts,
        fs_commands::resolve_linked_file,
        fs_commands::read_image_data_url,
        fs_commands::reveal_in_explorer,
        fs_commands::open_path_default,
        fs_commands::open_in_shell,
        fs_commands::list_folder_markdown,
        outline_commands::markdown_headings,
        watch_commands::watch_files,
        config_commands::load_config,
        config_commands::save_config,
        launch::take_launch_files,
    ]
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[allow(unused_mut)] // reassigned only in the full app
    let mut builder = tauri::Builder::<tauri::Wry>::default();

    // The full app keeps one window: a second launch hands its file to the
    // first. The viewer opens every file in its own window, so a second launch
    // simply runs. Single-instance must be the FIRST registered plugin.
    #[cfg(all(desktop, feature = "full"))]
    {
        builder = full::single_instance(builder);
    }

    let shared = shared_handler();
    #[cfg(feature = "full")]
    let full_handler = full::handler();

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
        .invoke_handler(move |invoke| {
            #[cfg(feature = "full")]
            if full::COMMANDS.contains(&invoke.message.command()) {
                return full_handler(invoke);
            }
            shared(invoke)
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
