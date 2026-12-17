use serde::Serialize;

#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("file not found: {0}")]
    FileNotFound(String),
    #[cfg(feature = "full")]
    #[error("git error: {0}")]
    Git(String),
    #[cfg(feature = "full")]
    #[error("no git repository in the current workspace")]
    NoRepo,
    #[error("no workspace is open")]
    NoWorkspace,
    #[error("config error: {0}")]
    Config(String),
    #[error("validation error: {0}")]
    Validation(String),
}

impl Serialize for AppError {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_string())
    }
}
