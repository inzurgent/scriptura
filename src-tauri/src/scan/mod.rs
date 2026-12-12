//! Scanner API — SANE via `scanimage` on Linux; WIA stub on Windows.
//!
//! Flatpak: prefer **host** SANE (`flatpak-spawn --host scanimage`) so Bazzite
//! vendor backends work. Bundled in-sandbox SANE often only exposes `test:`.
//!
//! Host airscan/eSCL can hang forever and wedge Plasma (Dolphin / logout).
//! Every scanimage invoke uses a process group, hard timeouts, and cancel
//! that SIGTERM→SIGKILL the group plus a host-side `pkill` for orphans.

use serde::{Deserialize, Serialize};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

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
    #[error("scan cancelled")]
    Cancelled,
    #[error("scanner busy — wait for the current scan to finish or cancel it")]
    Busy,
    #[error("scan timed out — host scanimage was killed to unblock the session")]
    TimedOut,
    #[error("{0}")]
    DiskFull(String),
    #[error("{0}")]
    Message(String),
}

fn disk_full_at(path: &Path, free: Option<u64>, needed: Option<u64>) -> ScanError {
    let free_s = free
        .map(|b| format!("{:.0} MiB free", b as f64 / 1_048_576.0))
        .unwrap_or_else(|| "free space unknown".into());
    let need_s = needed
        .map(|b| format!("{:.0} MiB needed", b as f64 / 1_048_576.0))
        .unwrap_or_else(|| "more space needed".into());
    ScanError::DiskFull(format!(
        "No space left writing under {} ({free_s}; {need_s}). Scriptura must write under ~/.cache/scriptura on /var/home — not sandbox /tmp or composefs /. Empty ~/.cache/scriptura or free space on that volume, then retry.",
        path.display()
    ))
}

fn map_diskish(path: &Path, err: impl std::fmt::Display) -> ScanError {
    let s = err.to_string();
    if s.contains("No space left")
        || s.contains("ENOSPC")
        || s.contains("cannot fwrite")
        || s.contains("Disk full")
        || s.contains("No space left on device")
    {
        disk_full_at(path, free_bytes_for(path), None)
    } else {
        ScanError::Message(s)
    }
}

/// Refuse to start a scan when free space is critically low (multi-page airscan
/// PDFs + MuPDF temps can fill the disk and wedge Plasma).
const MIN_FREE_BYTES: u64 = 400 * 1024 * 1024;
const PER_PAGE_BUDGET_BYTES: u64 = 25 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ScanimagePath {
    /// `flatpak-spawn --host … scanimage` (host SANE / vendor backends)
    Host,
    /// In-sandbox or native `scanimage`
    Local,
}

const LIST_TIMEOUT: Duration = Duration::from_secs(25);
const VERSION_TIMEOUT: Duration = Duration::from_secs(5);
const PAGE_TIMEOUT: Duration = Duration::from_secs(120);
const KILL_GRACE: Duration = Duration::from_secs(2);

/// Serialize all list/scan work so Continue cannot stack host scanimage processes.
static SCAN_LOCK: Mutex<()> = Mutex::new(());
static CANCEL_FLAG: AtomicBool = AtomicBool::new(false);
static ACTIVE_PID: Mutex<Option<u32>> = Mutex::new(None);
static ACTIVE_TMP: Mutex<Option<PathBuf>> = Mutex::new(None);

pub fn backend_info() -> ScanBackendInfo {
    #[cfg(target_os = "linux")]
    {
        let path = resolve_scanimage_path();
        let (backend, scanimage, notes) = match path {
            Some(ScanimagePath::Host) => (
                "sane-host".into(),
                Some("flatpak-spawn --host scanimage".into()),
                "Flatpak: host scanimage via flatpak-spawn (timeouts + cancel kill process group). Needs --talk-name=org.freedesktop.Flatpak.".into(),
            ),
            Some(ScanimagePath::Local) => (
                "sane".into(),
                Some("scanimage".into()),
                if in_flatpak() {
                    "Flatpak: host scanimage unavailable — using bundled SANE (often only test: devices).".into()
                } else {
                    "Uses local scanimage(1) with timeouts + cancel.".into()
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
    #[cfg(target_os = "android")]
    {
        ScanBackendInfo {
            platform: "android".into(),
            backend: "none".into(),
            scanimage: None,
            notes: "Hardware SANE is unavailable on Android — use Images → PDF (gallery). Camera capture comes later.".into(),
        }
    }
    #[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "android")))]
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
    run_scanimage_raw(
        ScanimagePath::Host,
        &["--version"],
        VERSION_TIMEOUT,
        false,
    )
    .map(|o| o.status.success())
    .unwrap_or(false)
}

fn local_scanimage_works() -> bool {
    run_scanimage_raw(
        ScanimagePath::Local,
        &["--version"],
        VERSION_TIMEOUT,
        false,
    )
    .map(|o| o.status.success())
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
    None
}

fn try_scan_lock() -> Result<MutexGuard<'static, ()>, ScanError> {
    SCAN_LOCK.try_lock().map_err(|_| ScanError::Busy)
}

/// Abort any in-flight scanimage / flatpak-spawn and clean temp dirs.
/// Safe to call from UI Cancel, Done, or app exit.
pub fn cancel_all() {
    CANCEL_FLAG.store(true, Ordering::SeqCst);
    kill_active_scan_process();
    // Belt-and-suspenders: wipe host orphans that outlived flatpak-spawn.
    reap_host_scanimage_orphans();
    cleanup_active_tmp();
}

fn clear_cancel() {
    CANCEL_FLAG.store(false, Ordering::SeqCst);
}

fn cancelled() -> bool {
    CANCEL_FLAG.load(Ordering::SeqCst)
}

fn set_active_pid(pid: Option<u32>) {
    if let Ok(mut g) = ACTIVE_PID.lock() {
        *g = pid;
    }
}

fn set_active_tmp(path: Option<PathBuf>) {
    if let Ok(mut g) = ACTIVE_TMP.lock() {
        *g = path;
    }
}

fn cleanup_active_tmp() {
    if let Ok(mut g) = ACTIVE_TMP.lock() {
        if let Some(dir) = g.take() {
            let _ = std::fs::remove_dir_all(&dir);
        }
    }
}

fn kill_active_scan_process() {
    let pid = ACTIVE_PID.lock().ok().and_then(|g| *g);
    if let Some(pid) = pid {
        kill_process_group(pid);
        set_active_pid(None);
    }
}

#[cfg(unix)]
fn kill_process_group(pid: u32) {
    // Negative PID = process group (we start children with setsid).
    let pgid = pid as i32;
    unsafe {
        libc_kill(-pgid, 15); // SIGTERM
    }
    std::thread::sleep(KILL_GRACE);
    unsafe {
        libc_kill(-pgid, 9); // SIGKILL
    }
    // Also signal the leader pid directly in case setsid failed.
    let _ = Command::new("kill")
        .args(["-TERM", &pid.to_string()])
        .status();
    let _ = Command::new("kill")
        .args(["-KILL", &pid.to_string()])
        .status();
}

#[cfg(not(unix))]
fn kill_process_group(_pid: u32) {}

#[cfg(unix)]
fn libc_kill(pid: i32, sig: i32) -> i32 {
    extern "C" {
        fn kill(pid: i32, sig: i32) -> i32;
    }
    unsafe { kill(pid, sig) }
}

/// Kill leftover host `scanimage` processes that mention our temp marker.
fn reap_host_scanimage_orphans() {
    #[cfg(target_os = "linux")]
    {
        if in_flatpak() {
            let _ = Command::new("flatpak-spawn")
                .args([
                    "--host",
                    "pkill",
                    "-TERM",
                    "-f",
                    "scanimage.*scriptura-scan-",
                ])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
            std::thread::sleep(Duration::from_millis(400));
            let _ = Command::new("flatpak-spawn")
                .args([
                    "--host",
                    "pkill",
                    "-KILL",
                    "-f",
                    "scanimage.*scriptura-scan-",
                ])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
        } else {
            let _ = Command::new("pkill")
                .args(["-TERM", "-f", "scanimage.*scriptura-scan-"])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
            std::thread::sleep(Duration::from_millis(400));
            let _ = Command::new("pkill")
                .args(["-KILL", "-f", "scanimage.*scriptura-scan-"])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
        }
    }
}

/// Build a Command that runs scanimage (host or local) in a new session.
fn build_scanimage_cmd(path: ScanimagePath, args: &[&str]) -> Command {
    match path {
        ScanimagePath::Host => {
            // Host session: setsid so we can kill the whole host-side group via
            // flatpak-spawn death + pkill marker; argv stays identifiable.
            let mut c = Command::new("flatpak-spawn");
            c.arg("--host");
            c.arg("setsid");
            c.arg("--wait");
            c.arg("scanimage");
            c.args(args);
            c
        }
        ScanimagePath::Local => {
            let mut c = Command::new("setsid");
            c.arg("--wait");
            c.arg("scanimage");
            c.args(args);
            // If setsid is missing (unlikely), fall back below at spawn time.
            c
        }
    }
}

fn build_scanimage_cmd_fallback(path: ScanimagePath, args: &[&str]) -> Command {
    match path {
        ScanimagePath::Host => {
            let mut c = Command::new("flatpak-spawn");
            c.arg("--host").arg("scanimage");
            c.args(args);
            c
        }
        ScanimagePath::Local => {
            let mut c = Command::new("scanimage");
            c.args(args);
            c
        }
    }
}

fn run_scanimage_raw(
    path: ScanimagePath,
    args: &[&str],
    timeout: Duration,
    track: bool,
) -> Result<Output, ScanError> {
    if cancelled() {
        return Err(ScanError::Cancelled);
    }

    let mut cmd = build_scanimage_cmd(path, args);
    cmd.stdout(Stdio::piped()).stderr(Stdio::piped());

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(_) => build_scanimage_cmd_fallback(path, args)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| ScanError::Message(format!("scanimage failed to start: {e}")))?,
    };

    let pid = child.id();
    if track {
        set_active_pid(Some(pid));
    }

    let start = Instant::now();
    let mut timed_out = false;
    loop {
        if cancelled() {
            kill_process_group(pid);
            if track {
                set_active_pid(None);
            }
            let _ = child.wait();
            return Err(ScanError::Cancelled);
        }
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) => {
                if start.elapsed() >= timeout {
                    timed_out = true;
                    kill_process_group(pid);
                    // Host orphans (airscan) often survive flatpak-spawn kill.
                    reap_host_scanimage_orphans();
                    let _ = child.wait();
                    if track {
                        set_active_pid(None);
                    }
                    return Err(ScanError::TimedOut);
                }
                std::thread::sleep(Duration::from_millis(100));
            }
            Err(e) => {
                if track {
                    set_active_pid(None);
                }
                return Err(ScanError::Message(format!("scanimage wait failed: {e}")));
            }
        }
    }

    let mut stdout = Vec::new();
    let mut stderr = Vec::new();
    if let Some(mut out) = child.stdout.take() {
        let _ = out.read_to_end(&mut stdout);
    }
    if let Some(mut err) = child.stderr.take() {
        let _ = err.read_to_end(&mut stderr);
    }
    let status = child
        .wait()
        .map_err(|e| ScanError::Message(format!("scanimage wait: {e}")))?;

    if track {
        set_active_pid(None);
    }
    if timed_out {
        return Err(ScanError::TimedOut);
    }
    if cancelled() {
        return Err(ScanError::Cancelled);
    }

    Ok(Output {
        status,
        stdout,
        stderr,
    })
}

fn scanimage_output(
    path: ScanimagePath,
    args: &[&str],
    timeout: Duration,
) -> Result<Output, ScanError> {
    run_scanimage_raw(path, args, timeout, true)
}

fn scanimage_status(
    path: ScanimagePath,
    args: &[&str],
    timeout: Duration,
) -> Result<std::process::ExitStatus, ScanError> {
    Ok(run_scanimage_raw(path, args, timeout, true)?.status)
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
        devices.retain(|d| !is_test_device(&d.id) && !is_v4l_device(&d.id));
        for d in &mut devices {
            d.backend = backend_tag.into();
        }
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
        let _guard = try_scan_lock()?;
        clear_cancel();
        list_devices_sane()
    }
    #[cfg(target_os = "windows")]
    {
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

    let out = scanimage_output(path, &["-f", "%d|%v %m%n"], LIST_TIMEOUT)?;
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
    let out = scanimage_output(path, &["-L"], LIST_TIMEOUT)?;
    let text = format!(
        "{}\n{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    let mut devices = Vec::new();
    for line in text.lines() {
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
        let _guard = try_scan_lock()?;
        clear_cancel();
        let result = scan_to_pdf_sane(job);
        if result.is_err() {
            kill_active_scan_process();
            reap_host_scanimage_orphans();
            cleanup_active_tmp();
        }
        result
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
    // Prefer JPEG for color/gray (much smaller PDF embeds); PNG for lineart.
    let prefer_jpeg = mode != "Lineart";

    let tmp = tempfile_dir()?;
    ensure_free_space(
        &tmp,
        MIN_FREE_BYTES.saturating_add(PER_PAGE_BUDGET_BYTES.saturating_mul(pages as u64)),
    )?;
    set_active_tmp(Some(tmp.clone()));
    let mut images: Vec<String> = Vec::new();
    let dpi_s = dpi.to_string();
    for i in 0..pages {
        if cancelled() {
            let _ = std::fs::remove_dir_all(&tmp);
            set_active_tmp(None);
            return Err(ScanError::Cancelled);
        }
        ensure_free_space(&tmp, MIN_FREE_BYTES)?;

        let (img_path, used_jpeg) =
            acquire_page(path, job, mode, prefer_jpeg, &dpi_s, area, &tmp, i)?;
        let _ = used_jpeg;
        images.push(img_path.display().to_string());
    }

    ensure_free_space(&tmp, MIN_FREE_BYTES)?;
    let scanned_pdf = tmp.join("scanned.pdf");
    crate::pdf::images_to_pdf(&images, scanned_pdf.to_str().unwrap())
        .map_err(|e| map_diskish(&scanned_pdf, e))?;
    // Drop rasters as soon as the PDF exists — avoids huge piles across Continue.
    for img in &images {
        let _ = std::fs::remove_file(img);
    }
    images.clear();

    let mut final_pdf = scanned_pdf.clone();
    if job.settings.ocr_after {
        ensure_free_space(&tmp, MIN_FREE_BYTES)?;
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
        .map_err(|e| map_diskish(&ocr_pdf, e))?;
        final_pdf = ocr_pdf;
    }

    let out_pdf = Path::new(&job.output_pdf);
    if let Some(parent) = out_pdf.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent).map_err(|e| map_diskish(parent, e))?;
        }
    }
    ensure_free_space(out_pdf, MIN_FREE_BYTES)?;

    let page_count = if let Some(append) = &job.append_to {
        // In-place append (same path): merge to a temp then replace so we never
        // leave a trail of cumulative PDFs.
        let same_path = Path::new(append) == out_pdf
            || std::fs::canonicalize(append).ok().as_ref() == out_pdf.canonicalize().ok().as_ref();
        let merge_target = if same_path {
            tmp.join("merged-append.pdf")
        } else {
            out_pdf.to_path_buf()
        };
        let merge_s = merge_target.display().to_string();
        let n = crate::pdf::merge_pdfs(
            &[append.clone(), final_pdf.display().to_string()],
            &merge_s,
        )
        .map_err(|e| map_diskish(&merge_target, e))?;
        if same_path {
            std::fs::copy(&merge_target, out_pdf).map_err(|e| map_diskish(out_pdf, e))?;
        }
        n
    } else {
        std::fs::copy(&final_pdf, &job.output_pdf).map_err(|e| map_diskish(out_pdf, e))?;
        crate::pdf::page_count(&job.output_pdf).map_err(|e| map_diskish(out_pdf, e))?
    };

    let _ = std::fs::remove_dir_all(&tmp);
    set_active_tmp(None);
    Ok(page_count)
}

#[cfg(target_os = "linux")]
fn acquire_page(
    path: ScanimagePath,
    job: &ScanJob,
    mode: &str,
    prefer_jpeg: bool,
    dpi_s: &str,
    area: Option<(f32, f32)>,
    tmp: &Path,
    index: u32,
) -> Result<(PathBuf, bool), ScanError> {
    let attempts: &[(&str, &str)] = if prefer_jpeg {
        &[("jpg", "--format=jpeg"), ("png", "--format=png")]
    } else {
        &[("png", "--format=png")]
    };

    let mut last_err = ScanError::Message(format!(
        "scanimage failed for device {} (page {})",
        job.device_id, index
    ));

    for (ext, format_flag) in attempts {
        if cancelled() {
            return Err(ScanError::Cancelled);
        }
        let img = tmp.join(format!("scan-{index}.{ext}"));
        let out_arg = format!("--output-file={}", img.display());
        let mut args: Vec<&str> = vec![
            "--device",
            job.device_id.as_str(),
            "--resolution",
            dpi_s,
            "--mode",
            mode,
            format_flag,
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

        match scanimage_status(path, &args, PAGE_TIMEOUT) {
            Ok(status) if status.success() && img.exists() => {
                return Ok((img, *ext == "jpg"));
            }
            Err(ScanError::Cancelled) => return Err(ScanError::Cancelled),
            Err(ScanError::TimedOut) => return Err(ScanError::TimedOut),
            Ok(_) => {
                last_err = ScanError::Message(format!(
                    "scanimage failed for device {} (page {})",
                    job.device_id, index
                ));
            }
            Err(e) => last_err = e,
        }

        if cancelled() {
            return Err(ScanError::Cancelled);
        }

        // Minimal retry (device quirks) with the same format.
        match scanimage_status(
            path,
            &[
                "--device",
                job.device_id.as_str(),
                format_flag,
                out_arg.as_str(),
            ],
            PAGE_TIMEOUT,
        ) {
            Ok(status) if status.success() && img.exists() => {
                return Ok((img, *ext == "jpg"));
            }
            Err(ScanError::Cancelled) => return Err(ScanError::Cancelled),
            Err(ScanError::TimedOut) => return Err(ScanError::TimedOut),
            Ok(_) => {
                last_err = ScanError::Message(format!(
                    "scanimage failed for device {} (page {})",
                    job.device_id, index
                ));
            }
            Err(e) => last_err = e,
        }
        let _ = std::fs::remove_file(&img);
    }

    Err(last_err)
}

fn page_size_mm(name: &str) -> Option<(f32, f32)> {
    match name.trim().to_lowercase().as_str() {
        "a4" => Some((210.0, 297.0)),
        "a5" => Some((148.0, 210.0)),
        "letter" => Some((215.9, 279.4)),
        "legal" => Some((215.9, 355.6)),
        _ => None,
    }
}

fn free_bytes_for(path: &Path) -> Option<u64> {
    let mut probe = path.to_path_buf();
    while !probe.exists() {
        if !probe.pop() {
            break;
        }
    }
    if !probe.exists() {
        probe = PathBuf::from("/");
    }
    let probe_s = probe.to_str()?;
    let out = Command::new("df")
        .args(["-Pk", probe_s])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let line = text.lines().nth(1)?;
    let avail_kb: u64 = line.split_whitespace().nth(3)?.parse().ok()?;
    Some(avail_kb.saturating_mul(1024))
}

fn ensure_free_space(path: &Path, needed: u64) -> Result<(), ScanError> {
    match free_bytes_for(path) {
        Some(free) if free < needed => Err(disk_full_at(path, Some(free), Some(needed))),
        _ => Ok(()),
    }
}

/// Resolve a home directory that lives on the real user volume (/var/home on
/// Bazzite), never the immutable composefs root.
///
/// Linux/Flatpak usually expose `HOME`. Windows NSIS launches typically do not —
/// fall back to `dirs::home_dir()` (`USERPROFILE`) so work/cache dirs resolve.
fn user_home_dir() -> Result<PathBuf, ScanError> {
    let raw = std::env::var_os("HOME")
        .filter(|p| !p.is_empty())
        .map(PathBuf::from)
        .or_else(dirs::home_dir)
        .ok_or_else(|| {
            ScanError::Message(
                "HOME/USERPROFILE unset — cannot resolve home for cache/work dirs".into(),
            )
        })?;
    // Prefer canonical path so Flatpak `/home/…` resolves to `/var/home/…`.
    let home = raw.canonicalize().unwrap_or(raw);
    let s = home.to_string_lossy();
    if s == "/" || s == "/tmp" || s.starts_with("/tmp/") {
        return Err(ScanError::Message(format!(
            "refusing scan cache under {s} — need a home path on /var/home"
        )));
    }
    Ok(home)
}

/// Prefer XDG cache / home on `/var/home`. Never sandbox `/tmp` or composefs `/`.
/// Host `scanimage` (--output-file) and MuPDF scratch must share this volume.
pub fn scan_cache_root() -> Result<PathBuf, ScanError> {
    if let Ok(base) = std::env::var("SCRIPTURA_CACHE_DIR") {
        if !base.is_empty() {
            return Ok(PathBuf::from(base).join("scan"));
        }
    }
    if let Some(xdg) = std::env::var_os("XDG_CACHE_HOME").filter(|p| !p.is_empty()) {
        let p = PathBuf::from(xdg);
        // Ignore XDG_CACHE_HOME if it points at /tmp (misconfigured sandbox).
        let s = p.to_string_lossy();
        if s != "/tmp" && !s.starts_with("/tmp/") && s != "/" {
            let root = p
                .canonicalize()
                .unwrap_or(p)
                .join("scriptura")
                .join("scan");
            return Ok(root);
        }
    }
    if let Some(cache) = dirs::cache_dir() {
        return Ok(cache.join("scriptura").join("scan"));
    }
    Ok(user_home_dir()?.join(".cache").join("scriptura").join("scan"))
}

/// Default folder for scanned (and similar new) PDFs: XDG Documents/`scan`.
/// Creates the directory when missing. Lives on `/var/home`, not composefs `/`.
pub fn documents_scan_dir() -> Result<PathBuf, ScanError> {
    // Android: keep exports under app cache (SAF Save As is the user-facing export).
    if let Ok(base) = std::env::var("SCRIPTURA_CACHE_DIR") {
        if !base.is_empty() {
            let dir = PathBuf::from(base).join("exports");
            std::fs::create_dir_all(&dir).map_err(|e| map_diskish(&dir, e))?;
            return Ok(dir);
        }
    }
    let docs = if let Some(xdg) = std::env::var_os("XDG_DOCUMENTS_DIR").filter(|p| !p.is_empty()) {
        PathBuf::from(xdg)
    } else if let Some(d) = dirs::document_dir() {
        d
    } else {
        user_home_dir()?.join("Documents")
    };
    ensure_writable_dir_path(docs.join("scan"))
}

/// Create (if needed) and return a canonical writable directory on the user volume.
pub fn ensure_writable_dir(path: &str) -> Result<PathBuf, ScanError> {
    let p = PathBuf::from(path.trim());
    if p.as_os_str().is_empty() {
        return Err(ScanError::Message("empty directory path".into()));
    }
    ensure_writable_dir_path(p)
}

fn ensure_writable_dir_path(dir: PathBuf) -> Result<PathBuf, ScanError> {
    std::fs::create_dir_all(&dir).map_err(|e| map_diskish(&dir, e))?;
    let dir = dir.canonicalize().unwrap_or(dir);
    #[cfg(not(target_os = "android"))]
    {
        let s = dir.to_string_lossy();
        if s == "/" || s == "/tmp" || s.starts_with("/tmp/") {
            return Err(ScanError::Message(format!(
                "refusing save directory under {s} — use a path on /var/home (e.g. Documents/scan)"
            )));
        }
        ensure_free_space(&dir, MIN_FREE_BYTES / 4)?;
    }
    Ok(dir)
}

/// Remove leftover scan scratch from the cache:
/// - `work/scan-*.pdf` (old Continue trail / autosave-off sessions)
/// - `scan/scriptura-scan-*` job dirs (host scanimage pages)
///
/// `keep` — absolute path to leave alone (e.g. the PDF still open after Done
/// with Autosave off). Compared by canonical path when possible.
pub fn cleanup_work_scan_leftovers(keep: Option<&Path>) -> Result<u32, ScanError> {
    let keep_canon = keep.and_then(|p| {
        let trimmed = p.to_string_lossy();
        let trimmed = trimmed.trim();
        if trimmed.is_empty() {
            return None;
        }
        let pb = PathBuf::from(trimmed);
        Some(pb.canonicalize().unwrap_or(pb))
    });
    let is_kept = |path: &Path| -> bool {
        let Some(ref keep) = keep_canon else {
            return false;
        };
        let cand = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
        &cand == keep
    };

    let mut removed = 0u32;

    if let Ok(work) = app_work_dir() {
        if let Ok(rd) = std::fs::read_dir(&work) {
            for ent in rd.flatten() {
                let name = ent.file_name();
                let name = name.to_string_lossy();
                let stale_scan = name.starts_with("scan-") && name.ends_with(".pdf");
                let stale_render = name.starts_with("render-") && name.ends_with(".png");
                if !stale_scan && !stale_render {
                    continue;
                }
                let path = ent.path();
                if is_kept(&path) {
                    continue;
                }
                if std::fs::remove_file(&path).is_ok() {
                    removed += 1;
                }
            }
        }
    }

    // Stale scanimage job folders (pages / cancelled runs). Skip if a live
    // process still holds the marker — cancel_all should run first on quit.
    if let Ok(base) = scan_cache_root() {
        if let Ok(rd) = std::fs::read_dir(&base) {
            for ent in rd.flatten() {
                let name = ent.file_name();
                let name = name.to_string_lossy();
                if !name.starts_with("scriptura-scan-") {
                    continue;
                }
                let path = ent.path();
                if path.is_dir() {
                    if std::fs::remove_dir_all(&path).is_ok() {
                        removed += 1;
                    }
                } else if std::fs::remove_file(&path).is_ok() {
                    removed += 1;
                }
            }
        }
    }

    Ok(removed)
}

/// Mutable work PDFs (edits / OCR scratch) — same volume as scan temps.
///
/// Prefer XDG_CACHE_HOME when sane; else `dirs::cache_dir()` (Windows:
/// `%LOCALAPPDATA%`, Linux: `~/.cache`) so place/insert mutations work without
/// a Unix `HOME` env var.
pub fn app_work_dir() -> Result<PathBuf, ScanError> {
    // Android: seeded from Tauri app_cache_dir at startup (see lib.rs).
    if let Ok(base) = std::env::var("SCRIPTURA_CACHE_DIR") {
        if !base.is_empty() {
            let dir = PathBuf::from(base).join("work");
            std::fs::create_dir_all(&dir).map_err(|e| map_diskish(&dir, e))?;
            return Ok(dir);
        }
    }
    let dir = if let Some(xdg) = std::env::var_os("XDG_CACHE_HOME").filter(|p| !p.is_empty()) {
        let p = PathBuf::from(xdg);
        let s = p.to_string_lossy();
        if s != "/tmp" && !s.starts_with("/tmp/") && s != "/" {
            p.join("scriptura").join("work")
        } else {
            platform_cache_work_dir()?
        }
    } else {
        platform_cache_work_dir()?
    };
    std::fs::create_dir_all(&dir).map_err(|e| map_diskish(&dir, e))?;
    #[cfg(not(target_os = "android"))]
    ensure_free_space(&dir, MIN_FREE_BYTES / 2)?;
    Ok(dir)
}

fn platform_cache_work_dir() -> Result<PathBuf, ScanError> {
    if let Some(cache) = dirs::cache_dir() {
        return Ok(cache.join("scriptura").join("work"));
    }
    Ok(user_home_dir()?.join(".cache").join("scriptura").join("work"))
}

fn redirect_process_tmpdir(cache_root: &Path) {
    // MuPDF / libc scratch must stay on /var/home with the scan pages.
    let tmp = cache_root.join("tmpdir");
    let _ = std::fs::create_dir_all(&tmp);
    if tmp.is_dir() {
        std::env::set_var("TMPDIR", &tmp);
        std::env::set_var("TMP", &tmp);
        std::env::set_var("TEMP", &tmp);
    }
}

fn tempfile_dir() -> Result<PathBuf, ScanError> {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let base = scan_cache_root()?;
    std::fs::create_dir_all(&base).map_err(|e| map_diskish(&base, e))?;
    // Absolute path for host flatpak-spawn --output-file=…
    let base = base.canonicalize().unwrap_or(base);
    redirect_process_tmpdir(&base);
    // Single controlled area: purge leftover jobs from crashed/cancelled scans.
    if let Ok(rd) = std::fs::read_dir(&base) {
        for ent in rd.flatten() {
            let name = ent.file_name();
            let name = name.to_string_lossy();
            if name.starts_with("scriptura-scan-") {
                let _ = std::fs::remove_dir_all(ent.path());
            }
        }
    }
    // Marker `scriptura-scan-` is used by pkill -f on cancel/timeout.
    let dir = base.join(format!("scriptura-scan-{stamp}"));
    std::fs::create_dir_all(&dir).map_err(|e| map_diskish(&dir, e))?;
    Ok(dir.canonicalize().unwrap_or(dir))
}
