//! OCR — Tesseract as an external process + tessdata pack manager.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Command;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrRequest {
    pub input_pdf: String,
    pub output_pdf: String,
    /// e.g. "eng", "deu", "eng+deu"
    pub languages: String,
    pub dpi: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TessdataStatus {
    pub data_dir: String,
    pub bundled_hint: Vec<String>,
    pub installed: Vec<String>,
    pub tesseract_bin: Option<String>,
}

#[derive(Debug, thiserror::Error)]
pub enum OcrError {
    #[error("tesseract binary not found on PATH")]
    MissingBinary,
    #[error("{0}")]
    Message(String),
}

pub fn tessdata_dir() -> PathBuf {
    if let Ok(xdg) = std::env::var("XDG_DATA_HOME") {
        return PathBuf::from(xdg).join("scriptura").join("tessdata");
    }
    if let Some(data) = dirs::data_local_dir() {
        return data.join("scriptura").join("tessdata");
    }
    PathBuf::from("tessdata")
}

fn system_tessdata_candidates() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Ok(prefix) = std::env::var("TESSDATA_PREFIX") {
        let p = PathBuf::from(prefix);
        // TESSDATA_PREFIX may be the tessdata dir itself or its parent.
        if p.ends_with("tessdata") {
            dirs.push(p);
        } else {
            dirs.push(p.join("tessdata"));
            dirs.push(p);
        }
    }
    dirs.extend([
        PathBuf::from("/app/share/tessdata"),
        PathBuf::from("/usr/share/tesseract-ocr/5/tessdata"),
        PathBuf::from("/usr/share/tesseract-ocr/4.00/tessdata"),
        PathBuf::from("/usr/share/tessdata"),
        PathBuf::from("/usr/local/share/tessdata"),
    ]);
    // Common Windows Tesseract (UB Mannheim) install layouts.
    if let Ok(pf) = std::env::var("ProgramFiles") {
        dirs.push(PathBuf::from(&pf).join("Tesseract-OCR").join("tessdata"));
    }
    if let Ok(pf86) = std::env::var("ProgramFiles(x86)") {
        dirs.push(PathBuf::from(&pf86).join("Tesseract-OCR").join("tessdata"));
    }
    dirs
}

fn list_traineddata(dir: &Path) -> Vec<String> {
    let mut langs = Vec::new();
    if let Ok(rd) = std::fs::read_dir(dir) {
        for entry in rd.flatten() {
            let name = entry.file_name();
            let name = name.to_string_lossy();
            if let Some(stem) = name.strip_suffix(".traineddata") {
                langs.push(stem.to_string());
            }
        }
    }
    langs.sort();
    langs
}

pub fn tessdata_status() -> TessdataStatus {
    let dir = tessdata_dir();
    let installed = if dir.is_dir() {
        list_traineddata(&dir)
    } else {
        Vec::new()
    };
    TessdataStatus {
        data_dir: dir.display().to_string(),
        bundled_hint: vec!["eng".into(), "deu".into()],
        installed,
        tesseract_bin: which_tesseract(),
    }
}

fn which_tesseract() -> Option<String> {
    Command::new("tesseract")
        .arg("--version")
        .output()
        .ok()
        .and_then(|o| {
            if o.status.success() {
                Some("tesseract".into())
            } else {
                None
            }
        })
}

/// Ensure eng + deu (+ pdf config) exist under app tessdata dir.
pub fn ensure_eng_deu() -> Result<TessdataStatus, OcrError> {
    let dir = tessdata_dir();
    std::fs::create_dir_all(&dir).map_err(|e| OcrError::Message(e.to_string()))?;
    for lang in ["eng", "deu"] {
        ensure_lang(&dir, lang)?;
    }
    ensure_pdf_config(&dir)?;
    Ok(tessdata_status())
}

fn ensure_pdf_config(dir: &Path) -> Result<(), OcrError> {
    let configs = dir.join("configs");
    std::fs::create_dir_all(&configs).map_err(|e| OcrError::Message(e.to_string()))?;
    let dest = configs.join("pdf");
    if dest.exists() {
        return Ok(());
    }
    for sys in system_tessdata_candidates() {
        let src = sys.join("configs/pdf");
        if src.exists() {
            std::fs::copy(&src, &dest).map_err(|e| OcrError::Message(e.to_string()))?;
            // pdf.ttf is often required alongside the pdf config
            let ttf_src = sys.join("pdf.ttf");
            let ttf_dest = dir.join("pdf.ttf");
            if ttf_src.exists() && !ttf_dest.exists() {
                let _ = std::fs::copy(&ttf_src, &ttf_dest);
            }
            return Ok(());
        }
    }
    // Minimal pdf config if system copy unavailable
    std::fs::write(&dest, "tessedit_create_pdf 1\n")
        .map_err(|e| OcrError::Message(e.to_string()))?;
    Ok(())
}

fn download_failed_recently(dir: &Path) -> bool {
    let marker = dir.join(".download-failed");
    let Ok(meta) = std::fs::metadata(&marker) else {
        return false;
    };
    let Ok(modified) = meta.modified() else {
        return true;
    };
    modified
        .elapsed()
        .map(|age| age.as_secs() < 60 * 60)
        .unwrap_or(true)
}

fn mark_download_failed(dir: &Path) {
    let _ = std::fs::write(dir.join(".download-failed"), b"failed\n");
}

fn ensure_lang(dir: &Path, lang: &str) -> Result<(), OcrError> {
    let dest = dir.join(format!("{lang}.traineddata"));
    if dest.exists() {
        return Ok(());
    }
    for sys in system_tessdata_candidates() {
        let src = sys.join(format!("{lang}.traineddata"));
        if src.exists() {
            std::fs::copy(&src, &dest).map_err(|e| OcrError::Message(e.to_string()))?;
            return Ok(());
        }
    }
    if download_failed_recently(dir) {
        return Err(OcrError::Message(format!(
            "OCR language pack {lang} is not installed; download was skipped after a recent failure"
        )));
    }
    // Official tessdata_fast from GitHub (Apache-2.0 / upstream tessdata terms)
    let url = format!(
        "https://github.com/tesseract-ocr/tessdata_fast/raw/main/{lang}.traineddata"
    );
    if let Err(err) = download_file(&url, &dest) {
        mark_download_failed(dir);
        return Err(err);
    }
    let _ = std::fs::remove_file(dir.join(".download-failed"));
    Ok(())
}

fn download_file(url: &str, dest: &Path) -> Result<(), OcrError> {
    // Prefer curl for binary reliability without adding reqwest to the app yet.
    let status = Command::new("curl")
        .args([
            "--connect-timeout",
            "8",
            "--max-time",
            "25",
            "-fsSL",
            "-o",
        ])
        .arg(dest)
        .arg(url)
        .status()
        .map_err(|e| OcrError::Message(format!("curl failed to start: {e}")))?;
    if !status.success() {
        let _ = std::fs::remove_file(dest);
        return Err(OcrError::Message(format!(
            "failed to download {url} (curl exit {status})"
        )));
    }
    Ok(())
}

/// Rasterize via MuPDF (when available) is done by caller writing PNGs; this OCR path
/// shells to tesseract PDF output per page PNG, then merges with MuPDF if feature on.
pub fn make_searchable(req: &OcrRequest) -> Result<(), OcrError> {
    if which_tesseract().is_none() {
        return Err(OcrError::MissingBinary);
    }
    let _ = ensure_eng_deu()?;
    let tessdir = tessdata_dir();
    let dpi = if req.dpi == 0 { 200 } else { req.dpi };
    let tmp = tempfile_dir()?;
    let page_count = pdf_page_count(&req.input_pdf)?;
    if page_count == 0 {
        return Err(OcrError::Message("empty PDF".into()));
    }

    let mut part_pdfs = Vec::new();
    for i in 0..page_count {
        let png = tmp.join(format!("p{i}.png"));
        render_page_png(&req.input_pdf, i, dpi, &png)?;
        let base = tmp.join(format!("ocr{i}"));
        let mut cmd = Command::new("tesseract");
        cmd.arg(&png)
            .arg(&base)
            .args([
                "--tessdata-dir",
                tessdir.to_str().unwrap_or("."),
                "-l",
                &req.languages,
                "pdf",
            ]);
        let out = cmd
            .output()
            .map_err(|e| OcrError::Message(format!("tesseract spawn: {e}")))?;
        if !out.status.success() {
            return Err(OcrError::Message(format!(
                "tesseract failed: {}",
                String::from_utf8_lossy(&out.stderr)
            )));
        }
        part_pdfs.push(format!("{}.pdf", base.display()));
    }

    merge_ocr_parts(&part_pdfs, &req.output_pdf)?;
    let _ = std::fs::remove_dir_all(&tmp);
    Ok(())
}

fn tempfile_dir() -> Result<PathBuf, OcrError> {
    let dir = std::env::temp_dir().join(format!(
        "scriptura-ocr-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0)
    ));
    std::fs::create_dir_all(&dir).map_err(|e| OcrError::Message(e.to_string()))?;
    Ok(dir)
}

#[cfg(feature = "pdf-engine")]
fn pdf_page_count(path: &str) -> Result<u32, OcrError> {
    crate::pdf::page_count(path).map_err(|e| OcrError::Message(e.to_string()))
}

#[cfg(not(feature = "pdf-engine"))]
fn pdf_page_count(_path: &str) -> Result<u32, OcrError> {
    Err(OcrError::Message("pdf-engine required for OCR".into()))
}

#[cfg(feature = "pdf-engine")]
fn render_page_png(path: &str, page: u32, dpi: u32, out: &Path) -> Result<(), OcrError> {
    crate::pdf::render_page_to_png_file(path, page, dpi as f32, out)
        .map_err(|e| OcrError::Message(e.to_string()))
}

#[cfg(not(feature = "pdf-engine"))]
fn render_page_png(_: &str, _: u32, _: u32, _: &Path) -> Result<(), OcrError> {
    Err(OcrError::Message("pdf-engine required for OCR".into()))
}

#[cfg(feature = "pdf-engine")]
fn merge_ocr_parts(parts: &[String], out_path: &str) -> Result<(), OcrError> {
    crate::pdf::merge_pdfs(parts, out_path).map_err(|e| OcrError::Message(e.to_string()))?;
    Ok(())
}

#[cfg(not(feature = "pdf-engine"))]
fn merge_ocr_parts(_: &[String], _: &str) -> Result<(), OcrError> {
    Err(OcrError::Message("pdf-engine required for OCR".into()))
}
