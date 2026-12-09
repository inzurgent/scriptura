//! Scanner API — SANE via `scanimage` on Linux; WIA stub on Windows.
//!
//! Flatpak: prefer **host** SANE (`flatpak-spawn --host scanimage`) so Bazzite
//! vendor backends work. Bundled in-sandbox SANE often only exposes `test:`.
//! Offline path without hardware: images→PDF (`pdf::images_to_pdf`).

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};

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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ScanimagePath {
    /// `flatpak-spawn --host scanimage …` (host SANE / vendor backends)
    Host,
    /// In-sandbox or native `scanimage`
    Local,
}

pub fn backend_info() -> ScanBackendInfo {
    #[cfg(target_os = "linux")]
    {
        let path = resolve_scanimage_path();
        let (backend, scanimage, notes) = match path {
            Some(ScanimagePath::Host) => (
                "sane-host".into(),
                Some("flatpak-spawn --host scanimage".into()),
                "Flatpak: using host scanimage via flatpak-spawn so vendor/USB/LAN backends work. Needs --talk-name=org.freedesktop.Flatpak.".into(),
            ),
            Some(ScanimagePath::Local) => (
                "sane".into(),
                Some("scanimage".into()),
                if in_flatpak() {
                    "Flatpak: host scanimage unavailable — using bundled SANE (often only test: devices). Install sane-backends on the host and grant Flatpak talk-name org.freedesktop.Flatpak.".into()
                } else {
                    "Uses local scanimage(1). No hardware → SANE test backend or images→PDF.".into()
                },
            ),
            None => (
                "sane-missing".into(),
                None,
                "scanimage not found. On Flatpak: need host sane-utils + flatpak-spawn; otherwise install sane-utils.".into(),
            ),
        };
        ScanBackendInfo {
            platform: "linux".into(),
            backend,
            scanimage,
            notes,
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

fn in_flatpak() -> bool {
    Path::new("/.flatpak-info").exists() || std::env::var_os("FLATPAK_ID").is_some()
}

fn host_scanimage_works() -> bool {
    Command::new("flatpak-spawn")
        .args(["--host", "scanimage", "--version"])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

fn local_scanimage_works() -> bool {
    Command::new("scanimage")
        .arg("--version")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

#[cfg(target_os = "linux")]
fn resolve_scanimage_path() -> Option<ScanimagePath> {
    if in_flatpak() && host_scanimage_works() {
        return Some(ScanimagePath::Host);
    }
    if local_scanimage_works() {
        return Some(ScanimagePath::Local);
    }
    // Outside Flatpak nothing else to try; inside Flatpak host failed → no local either
    None
}

fn which_scanimage() -> Option<String> {
    resolve_scanimage_path().map(|p| match p {
        ScanimagePath::Host => "flatpak-spawn --host scanimage".into(),
        ScanimagePath::Local => "scanimage".into(),
    })
}

/// Run scanimage with either host or local invoker.
fn scanimage_output(path: ScanimagePath, args: &[&str]) -> Result<Output, ScanError> {
    let mut cmd = match path {
        ScanimagePath::Host => {
            let mut c = Command::new("flatpak-spawn");
            c.arg("--host").arg("scanimage");
            c
        }
        ScanimagePath::Local => Command::new("scanimage"),
    };
    cmd.args(args);
    cmd.output()
        .map_err(|e| ScanError::Message(format!("scanimage failed to start: {e}")))
}

fn scanimage_status(path: ScanimagePath, args: &[&str]) -> Result<std::process::ExitStatus, ScanError> {
    let mut cmd = match path {
        ScanimagePath::Host => {
            let mut c = Command::new("flatpak-spawn");
            c.arg("--host").arg("scanimage");
            c
        }
        ScanimagePath::Local => Command::new("scanimage"),
    };
    cmd.args(args);
    cmd.status()
        .map_err(|e| ScanError::Message(format!("scanimage spawn: {e}")))
}

fn is_test_device(id: &str) -> bool {
    id.trim().starts_with("test:")
}

fn is_v4l_device(id: &str) -> bool {
    let id = id.trim();
    id.starts_with("v4l:") || id.starts_with("v4l2:")
}

/// Prefer document scanners (airscan/escl/usb/…). Hide `test:` and demote/hide
/// `v4l` webcams when a real scanner exists.
fn finalize_devices(mut devices: Vec<ScanDevice>, backend_tag: &str) -> Vec<ScanDevice> {
    let has_doc_scanner = devices
        .iter()
        .any(|d| !is_test_device(&d.id) && !is_v4l_device(&d.id));

    if has_doc_scanner {
        // Drop SANE fakes and webcam/v4l when a real scanner (e.g. airscan Epson) exists.
        devices.retain(|d| !is_test_device(&d.id) && !is_v4l_device(&d.id));
        for d in &mut devices {
            d.backend = backend_tag.into();
        }
        // Prefer network/eSCL/airscan devices first in the list.
        devices.sort_by_key(|d| {
            let id = d.id.to_lowercase();
            let rank = if id.starts_with("airscan:") || id.starts_with("escl:") {
                0
            } else if id.contains("usb") || id.starts_with("epson") || id.starts_with("hp") {
                1
            } else {
                2
            };
            (rank, d.label.to_lowercase())
        });
    } else {
        // No document scanner — keep what we have but label fakes/webcams clearly.
        for d in &mut devices {
            if is_test_device(&d.id) {
                let base = d.label.trim();
                d.label = if base.is_empty() || base == d.id {
                    format!("SANE test (not a real scanner) — {}", d.id)
                } else {
                    format!("SANE test (not a real scanner) — {base}")
                };
                d.backend = "sane-test".into();
            } else if is_v4l_device(&d.id) {
                let base = d.label.trim();
                d.label = if base.is_empty() || base == d.id {
                    format!("Webcam / V4L (not a document scanner) — {}", d.id)
                } else {
                    format!("Webcam / V4L (not a document scanner) — {base}")
                };
                d.backend = "sane-v4l".into();
            } else {
                d.backend = backend_tag.into();
            }
        }
    }
    devices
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
    let path = resolve_scanimage_path().ok_or_else(|| {
        ScanError::Message(
            "scanimage not found — install sane-utils on the host (Flatpak uses host SANE via flatpak-spawn)".into(),
        )
    })?;
    let backend_tag = match path {
        ScanimagePath::Host => "sane-host",
        ScanimagePath::Local => "sane",
    };

    // Prefer machine-readable device names
    let out = scanimage_output(path, &["-f", "%d|%v %m%n"])?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        return list_devices_sane_l(path, backend_tag, &err);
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
            backend: backend_tag.into(),
        });
    }
    if devices.is_empty() {
        list_devices_sane_l(path, backend_tag, "no devices from scanimage -f")
    } else {
        Ok(finalize_devices(devices, backend_tag))
    }
}

#[cfg(target_os = "linux")]
fn list_devices_sane_l(
    path: ScanimagePath,
    backend_tag: &str,
    _hint: &str,
) -> Result<Vec<ScanDevice>, ScanError> {
    let out = scanimage_output(path, &["-L"])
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
                    backend: backend_tag.into(),
                });
            }
        }
    }
    Ok(finalize_devices(devices, backend_tag))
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
    let path = resolve_scanimage_path().ok_or_else(|| ScanError::Message("scanimage not found".into()))?;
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

    // Host scanimage must write to a host-visible path (sandbox /tmp is private).
    let tmp = tempfile_dir(path == ScanimagePath::Host)?;
    let mut images: Vec<String> = Vec::new();
    let dpi_s = dpi.to_string();
    for i in 0..pages {
        let png = tmp.join(format!("scan-{i}.png"));
        let out_arg = format!("--output-file={}", png.display());
        let mut args: Vec<&str> = vec![
            "--device",
            job.device_id.as_str(),
            "--resolution",
            dpi_s.as_str(),
            "--mode",
            mode,
            "--format=png",
        ];
        let xw;
        let yh;
        if let Some((w, h)) = area {
            xw = w.to_string();
            yh = h.to_string();
            args.push("-x");
            args.push(xw.as_str());
            args.push("-y");
            args.push(yh.as_str());
        }
        args.push(out_arg.as_str());

        let status = scanimage_status(path, &args)?;
        if !status.success() {
            // test backend / picky drivers may not support all options — retry minimal
            let status2 = scanimage_status(
                path,
                &[
                    "--device",
                    job.device_id.as_str(),
                    "--format=png",
                    out_arg.as_str(),
                ],
            )?;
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

fn tempfile_dir(host_visible: bool) -> Result<PathBuf, ScanError> {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let base = if host_visible {
        // Host scanimage cannot write into the sandbox private /tmp.
        // HOME is host-visible with Flatpak --filesystem=host.
        let home = std::env::var_os("HOME")
            .map(PathBuf::from)
            .filter(|p| !p.as_os_str().is_empty())
            .ok_or_else(|| {
                ScanError::Message("HOME unset — cannot create host-visible scan temp dir".into())
            })?;
        home.join(".cache").join("scriptura").join("scan")
    } else {
        std::env::temp_dir()
    };
    let dir = base.join(format!("scriptura-scan-{stamp}"));
    std::fs::create_dir_all(&dir).map_err(|e| ScanError::Message(e.to_string()))?;
    Ok(dir)
}
