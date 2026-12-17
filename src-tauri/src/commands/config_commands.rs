use std::fs;
use std::path::PathBuf;

use crate::error::AppError;

/// The app's own folder, where config.json and its other files live.
/// Each app has its own, so the viewer and the full app can be installed side
/// by side without sharing settings.
pub(crate) fn app_dir() -> Result<PathBuf, AppError> {
    let name = if cfg!(feature = "full") { "marvelous" } else { "marvelous-viewer" };
    let dir = dirs::config_dir()
        .ok_or_else(|| AppError::Config("no config directory".into()))?
        .join(name);
    fs::create_dir_all(&dir)?;
    Ok(dir)
}

fn config_path() -> Result<PathBuf, AppError> {
    Ok(app_dir()?.join("config.json"))
}

/// Opaque JSON config blob (theme, fonts, editor mode, last workspace).
/// The frontend owns the schema; the backend just persists it.
#[tauri::command]
pub fn load_config() -> Result<serde_json::Value, AppError> {
    let path = config_path()?;
    if !path.exists() {
        return Ok(serde_json::json!({}));
    }
    let raw = fs::read_to_string(&path)?;
    serde_json::from_str(&raw).map_err(|e| AppError::Config(e.to_string()))
}

#[tauri::command]
pub fn save_config(config: serde_json::Value) -> Result<(), AppError> {
    let path = config_path()?;
    fs::write(&path, serde_json::to_string_pretty(&config).unwrap())?;
    Ok(())
}
