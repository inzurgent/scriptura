//! Scanner API — SANE via `scanimage` on Linux; WIA stub on Windows.
//!
//! Offline path without hardware: images→PDF (`pdf::images_to_pdf`).
//! Flatpak needs `--device=dri` / scanner access (see packaging/flatpak).

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Command;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanDevice {
    pub id: String,
    pub label: String,
    pub backend: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanSettings {
    pub dpi: u32,
    pub color_mode: String, // "color" | "gray" | "lineart"
    pub ocr_after: bool,
    pub ocr_languages: String,
    /// Paper size hint for SANE: "auto" | "a4" | "letter" | "legal" | "a5".
    #[serde(default = "default_page_size")]
    pub page_size: String,
}

fn default_page_size() -> String {
    "auto".into()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanJob {
    pub device_id: String,
    pub settings: ScanSettings,
    pub append_to: Option<String>,
    pub output_pdf: String,
    /// Number of pages to acquire in this job (ADF / multi-page).
    pub page_count: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanBackendInfo {
    pub platform: String,
    pub backend: String,
    pub scanimage: Option<String>,
    pub notes: String,
}

#[derive(Debug, thiserror::Error)]
pub enum ScanError {
    #[error("no scanner backend available on this platform/build (use images→PDF)")]
    Unavailable,
    #[error("{0}")]
    Message(String),
}

pub fn backend_info() -> ScanBackendInfo {
    #[cfg(target_os = "linux")]
    {
        ScanBackendInfo {
            platform: "linux".into(),
            backend: "sane".into(),
            scanimage: which_scanimage(),
            notes: "Uses scanimage(1). Flatpak needs scanner device permissions. No hardware → SANE test backend or images→PDF.".into(),
        }
    }
    #[cfg(target_os = "windows")]
    {
        ScanBackendInfo {
            platform: "windows".into(),
            backend: "wia-stub".into(),
            scanimage: None,
            notes: "WIA not wired yet — use images→PDF; WIA bridge planned.".into(),
        }
    }
    #[cfg(not(any(target_os = "linux", target_os = "windows")))]
    {
        ScanBackendInfo {
            platform: std::env::consts::OS.into(),
            backend: "none".into(),
            scanimage: None,
            notes: "Scanner unsupported on this OS; use images→PDF.".into(),
        }
    }
}

fn which_scanimage() -> Option<String> {
    Command::new("scanimage")
        .arg("--version")
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|_| "scanimage".into())
}

pub fn list_devices() -> Result<Vec<ScanDevice>, ScanError> {
    #[cfg(target_os = "linux")]
    {
        list_devices_sane()
    }
    #[cfg(target_os = "windows")]
    {
        // Soft empty list so the UI can show a clear “not available yet” dialog.
        Ok(Vec::new())
    }
    #[cfg(not(any(target_os = "linux", target_os = "windows")))]
    {
        Err(ScanError::Unavailable)
    }
}

#[cfg(target_os = "linux")]
fn list_devices_sane() -> Result<Vec<ScanDevice>, ScanError> {
    if which_scanimage().is_none() {
        return Err(ScanError::Message(
            "scanimage not found — install sane-utils / Flatpak SANE runtime".into(),
        ));
    }
    // Prefer machine-readable device names
    let out = Command::new("scanimage")
        .args(["-f", "%d|%v %m%n"])
        .output()
        .map_err(|e| ScanError::Message(format!("scanimage failed to start: {e}")))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        // Fall back to -L parse
        return list_devices_sane_l(&err);
    }
    let stdout = String::from_utf8_lossy(&out.stdout);
    let mut devices = Vec::new();
    for line in stdout.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let (id, label) = match line.split_once('|') {
            Some((id, rest)) => (id.trim().to_string(), rest.trim().to_string()),
            None => (line.to_string(), line.to_string()),
        };
        devices.push(ScanDevice {
            id: id.clone(),
            label: if label.is_empty() { id.clone() } else { label },
            backend: "sane".into(),
        });
    }
    if devices.is_empty() {
        list_devices_sane_l("no devices from scanimage -f")
    } else {
        Ok(devices)
    }
}

#[cfg(target_os = "linux")]
fn list_devices_sane_l(_hint: &str) -> Result<Vec<ScanDevice>, ScanError> {
    let out = Command::new("scanimage")
        .arg("-L")
        .output()
        .map_err(|e| ScanError::Message(format!("scanimage -L failed: {e}")))?;
    let text = format!(
        "{}\n{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    let mut devices = Vec::new();
    for line in text.lines() {
        // device `test:0' is a Noname frontend-tester virtual device
        if let Some(rest) = line.trim().strip_prefix("device `") {
            if let Some((id, desc)) = rest.split_once("'") {
                let label = desc
                    .trim()
                    .trim_start_matches("is a")
                    .trim()
                    .to_string();
                devices.push(ScanDevice {
                    id: id.to_string(),
                    label: if label.is_empty() {
                        id.to_string()
                    } else {
                        label
                    },
                    backend: "sane".into(),
                });
            }
        }
    }
    Ok(devices)
}

pub fn scan_to_pdf(job: &ScanJob) -> Result<u32, ScanError> {
    #[cfg(target_os = "linux")]
    {
        scan_to_pdf_sane(job)
    }
    #[cfg(target_os = "windows")]
    {
        let _ = job;
        Err(ScanError::Message(
            "WIA scan_to_pdf not implemented yet — use images→PDF".into(),
        ))
    }
    #[cfg(not(any(target_os = "linux", target_os = "windows")))]
    {
        let _ = job;
        Err(ScanError::Unavailable)
    }
}

#[cfg(target_os = "linux")]
fn scan_to_pdf_sane(job: &ScanJob) -> Result<u32, ScanError> {
    if which_scanimage().is_none() {
        return Err(ScanError::Message("scanimage not found".into()));
    }
    if job.device_id.trim().is_empty() {
        return Err(ScanError::Message("device_id required".into()));
    }
    let pages = job.page_count.unwrap_or(1).clamp(1, 50);
    let dpi = if job.settings.dpi == 0 {
        200
    } else {
        job.settings.dpi
    };
    let mode = match job.settings.color_mode.to_lowercase().as_str() {
        "gray" | "grey" | "grayscale" => "Gray",
        "lineart" | "bw" | "binary" => "Lineart",
        _ => "Color",
    };
    let area = page_size_mm(&job.settings.page_size);

    let tmp = tempfile_dir()?;
    let mut images: Vec<String> = Vec::new();
    for i in 0..pages {
        let png = tmp.join(format!("scan-{i}.png"));
        let mut cmd = Command::new("scanimage");
        cmd.args([
            "--device",
            &job.device_id,
            "--resolution",
            &dpi.to_string(),
            "--mode",
            mode,
            "--format=png",
        ]);
        if let Some((w, h)) = area {
            cmd.args(["-x", &w.to_string(), "-y", &h.to_string()]);
        }
        cmd.arg(format!("--output-file={}", png.display()));
        let status = cmd
            .status()
            .map_err(|e| ScanError::Message(format!("scanimage spawn: {e}")))?;
        if !status.success() {
            // test backend may not support all options — retry minimal
            let status2 = Command::new("scanimage")
                .args(["--device", &job.device_id, "--format=png"])
                .arg(format!("--output-file={}", png.display()))
                .status()
                .map_err(|e| ScanError::Message(format!("scanimage retry: {e}")))?;
            if !status2.success() || !png.exists() {
                return Err(ScanError::Message(format!(
                    "scanimage failed for device {} (page {})",
                    job.device_id, i
                )));
            }
        }
        images.push(png.display().to_string());
    }

    let scanned_pdf = tmp.join("scanned.pdf");
    crate::pdf::images_to_pdf(&images, scanned_pdf.to_str().unwrap())
        .map_err(|e| ScanError::Message(e.to_string()))?;

    let mut final_pdf = scanned_pdf.clone();
    if job.settings.ocr_after {
        let ocr_pdf = tmp.join("scanned-ocr.pdf");
        let langs = if job.settings.ocr_languages.is_empty() {
            "eng".to_string()
        } else {
            job.settings.ocr_languages.clone()
        };
        crate::ocr::make_searchable(&crate::ocr::OcrRequest {
            input_pdf: scanned_pdf.display().to_string(),
            output_pdf: ocr_pdf.display().to_string(),
            languages: langs,
            dpi,
        })
        .map_err(|e| ScanError::Message(e.to_string()))?;
        final_pdf = ocr_pdf;
    }

    if let Some(parent) = Path::new(&job.output_pdf).parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)
                .map_err(|e| ScanError::Message(e.to_string()))?;
        }
    }

    let page_count = if let Some(append) = &job.append_to {
        crate::pdf::merge_pdfs(
            &[append.clone(), final_pdf.display().to_string()],
            &job.output_pdf,
        )
        .map_err(|e| ScanError::Message(e.to_string()))?
    } else {
        std::fs::copy(&final_pdf, &job.output_pdf)
            .map_err(|e| ScanError::Message(e.to_string()))?;
        crate::pdf::page_count(&job.output_pdf).map_err(|e| ScanError::Message(e.to_string()))?
    };

    let _ = std::fs::remove_dir_all(&tmp);
    Ok(page_count)
}

/// Map a paper-size name to scanimage `-x`/`-y` extents in millimeters.
fn page_size_mm(name: &str) -> Option<(f32, f32)> {
    match name.trim().to_lowercase().as_str() {
        "a4" => Some((210.0, 297.0)),
        "a5" => Some((148.0, 210.0)),
        "letter" => Some((215.9, 279.4)),
        "legal" => Some((215.9, 355.6)),
        _ => None, // auto / unknown → let the device default
    }
}

fn tempfile_dir() -> Result<PathBuf, ScanError> {
    let dir = std::env::temp_dir().join(format!(
        "scriptura-scan-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0)
    ));
    std::fs::create_dir_all(&dir).map_err(|e| ScanError::Message(e.to_string()))?;
    Ok(dir)
}
