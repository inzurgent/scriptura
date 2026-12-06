//! Scanner API — SANE (Linux) / WIA (Windows). Hardware deferred; use images→PDF offline.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScanSettings {
    pub dpi: u32,
    pub color_mode: String,
    pub ocr_after: bool,
    pub ocr_languages: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScanJob {
    pub device_id: String,
    pub settings: ScanSettings,
    pub append_to: Option<String>,
    pub output_pdf: String,
}

#[derive(Debug, thiserror::Error)]
pub enum ScanError {
    #[error("no scanner backend available on this platform/build (use images→PDF)")]
    Unavailable,
    #[error("{0}")]
    Message(String),
}

pub fn list_devices() -> Result<Vec<String>, ScanError> {
    Err(ScanError::Unavailable)
}

pub fn scan_to_pdf(_job: &ScanJob) -> Result<(), ScanError> {
    Err(ScanError::Unavailable)
}
