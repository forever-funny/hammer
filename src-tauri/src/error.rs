use serde::Serialize;
use std::fmt;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppError {
    pub code: String,
    pub message: String,
    pub detail: Option<String>,
}

impl AppError {
    pub fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            detail: None,
        }
    }

    pub fn with_detail(
        code: impl Into<String>,
        message: impl Into<String>,
        detail: impl Into<String>,
    ) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            detail: Some(detail.into()),
        }
    }

    pub fn io(message: impl Into<String>, err: impl fmt::Display) -> Self {
        Self::with_detail("IO_ERROR", message, err.to_string())
    }

    pub fn git(message: impl Into<String>, detail: impl Into<String>) -> Self {
        Self::with_detail("GIT_ERROR", message, detail)
    }

    pub fn not_found(message: impl Into<String>) -> Self {
        Self::new("NOT_FOUND", message)
    }

    pub fn invalid_path(message: impl Into<String>) -> Self {
        Self::new("INVALID_PATH", message)
    }

    pub fn conflict(message: impl Into<String>, detail: impl Into<String>) -> Self {
        Self::with_detail("FILE_CONFLICT", message, detail)
    }

    pub fn encoding_loss(message: impl Into<String>) -> Self {
        Self::new("ENCODING_LOSS", message)
    }

    pub fn git_unavailable() -> Self {
        Self::new("GIT_UNAVAILABLE", "未检测到 Git，Git 相关功能不可用")
    }

    pub fn project_not_loaded(project_id: &str) -> Self {
        Self::new("PROJECT_NOT_LOADED", format!("项目尚未加载: {project_id}"))
    }

    pub fn forbidden(message: impl Into<String>) -> Self {
        Self::new("FORBIDDEN", message)
    }
}

impl fmt::Display for AppError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match &self.detail {
            Some(d) if !d.is_empty() => write!(f, "[{}] {}: {}", self.code, self.message, d),
            _ => write!(f, "[{}] {}", self.code, self.message),
        }
    }
}

impl std::error::Error for AppError {}

impl From<std::io::Error> for AppError {
    fn from(err: std::io::Error) -> Self {
        Self::io("文件系统操作失败", err)
    }
}

impl From<serde_json::Error> for AppError {
    fn from(err: serde_json::Error) -> Self {
        Self::with_detail("JSON_ERROR", "JSON 解析或序列化失败", err.to_string())
    }
}

impl From<anyhow::Error> for AppError {
    fn from(err: anyhow::Error) -> Self {
        Self::with_detail("INTERNAL_ERROR", err.to_string(), format!("{err:?}"))
    }
}

pub type AppResult<T> = Result<T, AppError>;
