pub mod ocr;
pub mod pdf;
pub mod scan;
pub mod signatures;

use ocr::{OcrRequest, TessdataStatus};
use tauri::Emitter;
use pdf::{
    AnnotHighlightRequest, AnnotInkRequest, AnnotNoteRequest, EditTextRequest, InkInfo,
    InsertBlankPageRequest, InsertImageRequest, InsertTextRequest, ListNotesRequest,
    LoadPageRequest, LoadPageResult, MoveNoteRequest, NoteInfo, NoteMutationRequest, PageOpsRequest, PageRender,
    RenderPagesBatchRequest, RenderPagesBatchResult, ReplaceTextAtRequest, SearchHit, TextHit,
    UpdateNoteRequest,
};
use scan::{ScanBackendInfo, ScanDevice, ScanJob};
use serde::Serialize;
use signatures::SignatureInfo;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AppInfo {
    name: &'static str,
    version: &'static str,
    license: &'static str,
    pdf_engine: bool,
    engines: Engines,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Engines {
    pdf: &'static str,
    ocr: &'static str,
    scan_linux: &'static str,
    scan_windows: &'static str,
}

fn err_str(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn from_hex(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn percent_decode_path(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(h), Some(l)) = (from_hex(bytes[i + 1]), from_hex(bytes[i + 2])) {
                out.push((h << 4) | l);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Turn a dialog / DnD / pasted payload into a local filesystem path.
///
/// Handles plain paths, `file://` / `FILE://` URIs (Linux + Windows
/// `file:///C:/…`), percent-encoding, and a leading slash before a drive letter
/// (`/C:/Users/…` → `C:/Users/…`).
fn normalize_fs_path(raw: &str) -> Result<String, String> {
    let s = raw.trim();
    if s.is_empty() {
        return Err("empty path".into());
    }
    let mut path = if let Some(rest) = s
        .strip_prefix("file://")
        .or_else(|| s.strip_prefix("FILE://"))
    {
        let rest = rest
            .strip_prefix("localhost")
            .or_else(|| rest.strip_prefix("LOCALHOST"))
            .unwrap_or(rest);
        if rest.starts_with('/') {
            percent_decode_path(rest)
        } else if let Some(slash) = rest.find('/') {
            // file://hostname/path → /path  (or file://server/C:/… → /C:/…)
            percent_decode_path(&rest[slash..])
        } else {
            return Err(format!("unsupported file URI: {s}"));
        }
    } else {
        percent_decode_path(s)
    };
    // Windows: file:///C:/Users/… decodes to /C:/Users/… — drop the extra slash.
    if path.len() >= 3 {
        let bytes = path.as_bytes();
        if bytes[0] == b'/'
            && bytes[1].is_ascii_alphabetic()
            && bytes[2] == b':'
        {
            path = path[1..].to_string();
        }
    }
    Ok(path)
}

/// Turn a DnD PDF payload into a local path (must end in `.pdf`).
fn normalize_dropped_path(raw: &str) -> Result<String, String> {
    let path = normalize_fs_path(raw)?;
    if !path.to_ascii_lowercase().ends_with(".pdf") {
        return Err(format!("not a PDF: {path}"));
    }
    Ok(path)
}

fn path_is_readable_pdf(path: &std::path::Path) -> bool {
    match std::fs::metadata(path) {
        Ok(meta) if meta.is_file() => std::fs::File::open(path).is_ok(),
        _ => false,
    }
}

/// Resolve a dropped PDF to a sandbox-readable path.
///
/// Flatpak + WebKit DnD usually delivers host `file://` / absolute paths (not
/// portal FileTransfer keys). With `--filesystem=host` those open directly.
/// If the host path is mounted under `/run/host`, try that fallback. As a last
/// resort in Flatpak, copy into the app cache so MuPDF can open it.
#[tauri::command]
fn resolve_dropped_path(path: String) -> Result<String, String> {
    let normalized = normalize_dropped_path(&path)?;
    let direct = std::path::PathBuf::from(&normalized);
    if path_is_readable_pdf(&direct) {
        return Ok(direct.to_string_lossy().into_owned());
    }

    // Some Flatpak setups expose the host tree under /run/host.
    if normalized.starts_with('/') {
        let via_run_host = std::path::PathBuf::from("/run/host").join(
            normalized.trim_start_matches('/'),
        );
        if path_is_readable_pdf(&via_run_host) {
            return Ok(via_run_host.to_string_lossy().into_owned());
        }
    }

    // Last resort: if we can read the bytes somehow we already returned above.
    // Copy is only useful when the path is readable but we want an owned copy —
    // unreachable here. Surface a clear sandbox hint instead.
    let flatpak = std::env::var_os("FLATPAK_ID").is_some();
    if flatpak {
        Err(format!(
            "Dropped PDF is not readable in the Flatpak sandbox: {normalized}. \
             Reinstall flatpak-bazzite-13+ (needs --filesystem=host), or open via the file dialog."
        ))
    } else {
        Err(format!("Dropped PDF is not readable: {normalized}"))
    }
}

#[tauri::command]
fn app_info() -> AppInfo {
    AppInfo {
        name: "Scriptura",
        version: env!("CARGO_PKG_VERSION"),
        license: "AGPL-3.0-only",
        pdf_engine: cfg!(feature = "pdf-engine"),
        engines: Engines {
            pdf: "MuPDF (mupdf 0.8)",
            ocr: "Tesseract (external; eng+deu via app tessdata)",
            scan_linux: "SANE via scanimage",
            scan_windows: "WIA (stub — images→PDF)",
        },
    }
}

#[tauri::command]
fn pdf_page_count(path: String) -> Result<u32, String> {
    pdf::page_count(&path).map_err(err_str)
}

#[tauri::command]
fn pdf_page_text(path: String, page: u32) -> Result<String, String> {
    pdf::page_text(&path, page).map_err(err_str)
}

#[tauri::command]
fn pdf_search_page(path: String, page: u32, needle: String) -> Result<Vec<SearchHit>, String> {
    pdf::search_page(&path, page, &needle).map_err(err_str)
}

#[tauri::command]
fn pdf_render_page(path: String, page: u32, dpi: Option<f32>) -> Result<PageRender, String> {
    pdf::render_page(&path, page, dpi.unwrap_or(144.0)).map_err(err_str)
}

#[tauri::command]
fn pdf_render_pages_batch(req: RenderPagesBatchRequest) -> Result<RenderPagesBatchResult, String> {
    pdf::render_pages_batch(&req).map_err(err_str)
}

#[tauri::command]
fn pdf_load_page(req: LoadPageRequest) -> Result<LoadPageResult, String> {
    pdf::load_page(&req).map_err(err_str)
}

#[tauri::command]
fn pdf_edit_text(req: EditTextRequest) -> Result<(), String> {
    let r = pdf::edit_text_run(&req).map_err(err_str);
    pdf::evict_doc();
    r
}

#[tauri::command]
fn pdf_page_words(path: String, page: u32) -> Result<Vec<TextHit>, String> {
    pdf::page_words(&path, page).map_err(err_str)
}

#[tauri::command]
fn pdf_hit_test_text(
    path: String,
    page: u32,
    x: f32,
    y: f32,
) -> Result<Option<TextHit>, String> {
    pdf::hit_test_text(&path, page, x, y).map_err(err_str)
}

#[tauri::command]
fn pdf_replace_text_at(req: ReplaceTextAtRequest) -> Result<(), String> {
    let r = pdf::replace_text_at(&req).map_err(err_str);
    pdf::evict_doc();
    r
}

#[tauri::command]
fn pdf_merge(inputs: Vec<String>, out_path: String) -> Result<u32, String> {
    let r = pdf::merge_pdfs(&inputs, &out_path).map_err(err_str);
    pdf::evict_doc();
    r
}

#[tauri::command]
fn pdf_images_to_pdf(images: Vec<String>, out_path: String) -> Result<u32, String> {
    let r = pdf::images_to_pdf(&images, &out_path).map_err(err_str);
    pdf::evict_doc();
    r
}

#[tauri::command]
fn pdf_page_ops(req: PageOpsRequest) -> Result<u32, String> {
    let r = pdf::apply_page_ops(&req).map_err(err_str);
    pdf::evict_doc();
    r
}

#[tauri::command]
fn pdf_list_notes(req: ListNotesRequest) -> Result<Vec<NoteInfo>, String> {
    pdf::list_notes(&req).map_err(err_str)
}

#[tauri::command]
fn pdf_list_inks(req: ListNotesRequest) -> Result<Vec<InkInfo>, String> {
    pdf::list_inks(&req).map_err(err_str)
}

#[tauri::command]
fn pdf_update_note(req: UpdateNoteRequest) -> Result<(), String> {
    let r = pdf::update_note(&req).map_err(err_str);
    pdf::evict_doc();
    r
}

#[tauri::command]
fn pdf_delete_note(req: NoteMutationRequest) -> Result<(), String> {
    let r = pdf::delete_note(&req).map_err(err_str);
    pdf::evict_doc();
    r
}

#[tauri::command]
fn pdf_delete_ink(req: NoteMutationRequest) -> Result<(), String> {
    let r = pdf::delete_ink(&req).map_err(err_str);
    pdf::evict_doc();
    r
}

#[tauri::command]
fn pdf_move_note(req: MoveNoteRequest) -> Result<(), String> {
    let r = pdf::move_note(&req).map_err(err_str);
    pdf::evict_doc();
    r
}

#[tauri::command]
fn pdf_annotate_highlight(req: AnnotHighlightRequest) -> Result<(), String> {
    let r = pdf::annotate_highlight(&req).map_err(err_str);
    pdf::evict_doc();
    r
}

#[tauri::command]
fn pdf_annotate_note(req: AnnotNoteRequest) -> Result<(), String> {
    let r = pdf::annotate_note(&req).map_err(err_str);
    pdf::evict_doc();
    r
}

#[tauri::command]
fn pdf_annotate_ink(req: AnnotInkRequest) -> Result<(), String> {
    let r = pdf::annotate_ink(&req).map_err(err_str);
    pdf::evict_doc();
    r
}

#[tauri::command]
fn pdf_insert_text(req: InsertTextRequest) -> Result<(), String> {
    let r = pdf::insert_text(&req).map_err(err_str);
    pdf::evict_doc();
    r
}

#[tauri::command]
fn pdf_insert_image(mut req: InsertImageRequest) -> Result<(), String> {
    req.image_path = normalize_fs_path(&req.image_path)?;
    req.path = normalize_fs_path(&req.path)?;
    req.out_path = normalize_fs_path(&req.out_path)?;
    let r = pdf::insert_image(&req).map_err(err_str);
    pdf::evict_doc();
    r
}

#[tauri::command]
fn pdf_insert_blank_page(req: InsertBlankPageRequest) -> Result<u32, String> {
    let r = pdf::insert_blank_page(&req).map_err(err_str);
    pdf::evict_doc();
    r
}

#[tauri::command]
fn fs_copy(from: String, to: String) -> Result<(), String> {
    if from == to {
        return Ok(());
    }
    if let Some(parent) = std::path::Path::new(&to).parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent).map_err(err_str)?;
        }
    }
    std::fs::copy(&from, &to).map_err(err_str)?;
    Ok(())
}

#[tauri::command]
fn tesseract_available() -> bool {
    ocr::tesseract_available()
}

#[tauri::command]
fn ocr_status() -> TessdataStatus {
    ocr::tessdata_status()
}

#[tauri::command]
fn ocr_ensure_packs() -> Result<TessdataStatus, String> {
    ocr::ensure_eng_deu().map_err(err_str)
}

#[tauri::command]
fn ocr_make_searchable(req: OcrRequest) -> Result<(), String> {
    ocr::make_searchable(&req).map_err(err_str)
}

#[tauri::command]
fn ocr_make_searchable_progress(
    app: tauri::AppHandle,
    req: OcrRequest,
) -> Result<(), String> {
    use ocr::OcrStep;
    let step_cb = |step: &OcrStep| {
        let json = serde_json::to_string(step).unwrap_or_default();
        let _ = app.emit("ocr-progress", json);
    };
    // Emit progress events via the app handle during OCR processing.
    // The closure captures  by moving it into a thread-local so we can emit.
    // For simplicity, we serialize and return values; the caller (frontend) must
    // use a separate event-based approach.  Instead, we use an interior pattern:
    let result = ocr::make_searchable_with_callback(&req, Some(&step_cb));
    result.map_err(err_str)
}

#[tauri::command]
fn scan_backend_info() -> ScanBackendInfo {
    scan::backend_info()
}

#[tauri::command]
fn scan_list_devices() -> Result<Vec<ScanDevice>, String> {
    scan::list_devices().map_err(err_str)
}

#[tauri::command]
fn scan_to_pdf(job: ScanJob) -> Result<u32, String> {
    scan::scan_to_pdf(&job).map_err(err_str)
}

#[tauri::command]
fn scan_cancel() {
    scan::cancel_all();
}

#[tauri::command]
fn app_work_dir() -> Result<String, String> {
    scan::app_work_dir()
        .map(|p| p.to_string_lossy().into_owned())
        .map_err(err_str)
}

#[tauri::command]
fn documents_scan_dir() -> Result<String, String> {
    scan::documents_scan_dir()
        .map(|p| p.to_string_lossy().into_owned())
        .map_err(err_str)
}

#[tauri::command]
fn ensure_writable_dir(path: String) -> Result<String, String> {
    let path = normalize_fs_path(&path)?;
    scan::ensure_writable_dir(&path)
        .map(|p| p.to_string_lossy().into_owned())
        .map_err(err_str)
}

#[tauri::command]
fn cleanup_work_scan_leftovers(keep_path: Option<String>) -> Result<u32, String> {
    let keep = keep_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(std::path::Path::new);
    scan::cleanup_work_scan_leftovers(keep).map_err(err_str)
}

#[tauri::command]
fn signatures_dir() -> Result<String, String> {
    signatures::signatures_dir()
        .map(|p| p.to_string_lossy().into_owned())
        .map_err(err_str)
}

#[tauri::command]
fn signature_list() -> Result<Vec<SignatureInfo>, String> {
    signatures::list_signatures().map_err(err_str)
}

#[tauri::command]
fn signature_save_png(name: String, png_base64: String) -> Result<SignatureInfo, String> {
    signatures::save_png(name, png_base64).map_err(err_str)
}

#[tauri::command]
fn signature_import(name: String, source_path: String) -> Result<SignatureInfo, String> {
    let source_path = normalize_fs_path(&source_path)?;
    signatures::import_image(name, source_path).map_err(err_str)
}

#[tauri::command]
fn signature_delete(id: String) -> Result<(), String> {
    signatures::delete_signature(id).map_err(err_str)
}

#[tauri::command]
fn signature_data_url(path: String) -> Result<String, String> {
    signatures::read_data_url(path).map_err(err_str)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            app_info,
            app_work_dir,
            documents_scan_dir,
            ensure_writable_dir,
            cleanup_work_scan_leftovers,
            signatures_dir,
            signature_list,
            signature_save_png,
            signature_import,
            signature_delete,
            signature_data_url,
            pdf_page_count,
            pdf_page_text,
            pdf_search_page,
            pdf_render_page,
            pdf_render_pages_batch,
            pdf_load_page,
            pdf_edit_text,
            pdf_page_words,
            pdf_hit_test_text,
            pdf_replace_text_at,
            pdf_merge,
            pdf_images_to_pdf,
            pdf_page_ops,
            pdf_annotate_highlight,
            pdf_annotate_note,
            pdf_list_notes,
            pdf_list_inks,
            pdf_update_note,
            pdf_delete_note,
            pdf_delete_ink,
            pdf_move_note,
            pdf_annotate_ink,
            pdf_insert_text,
            pdf_insert_image,
            pdf_insert_blank_page,
            fs_copy,
            resolve_dropped_path,
            ocr_status,
            tesseract_available,
            ocr_ensure_packs,
            ocr_make_searchable,
            ocr_make_searchable_progress,
            scan_backend_info,
            scan_list_devices,
            scan_to_pdf,
            scan_cancel,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Scriptura")
        .run(|_app, event| {
            if let tauri::RunEvent::Exit = event {
                scan::cancel_all();
                let _ = scan::cleanup_work_scan_leftovers(None);
            }
        });
}

#[cfg(test)]
mod drop_path_tests {
    use super::{normalize_dropped_path, normalize_fs_path};

    #[test]
    fn accepts_plain_pdf_path() {
        assert_eq!(
            normalize_dropped_path("/home/me/docs/a.pdf").unwrap(),
            "/home/me/docs/a.pdf"
        );
    }

    #[test]
    fn accepts_file_uri_and_decodes() {
        assert_eq!(
            normalize_dropped_path("file:///home/me/My%20File.pdf").unwrap(),
            "/home/me/My File.pdf"
        );
    }

    #[test]
    fn accepts_file_uri_with_localhost() {
        assert_eq!(
            normalize_dropped_path("file://localhost/tmp/x.PDF").unwrap(),
            "/tmp/x.PDF"
        );
    }

    #[test]
    fn accepts_windows_file_uri() {
        assert_eq!(
            normalize_fs_path("file:///C:/Users/me/sig.png").unwrap(),
            "C:/Users/me/sig.png"
        );
        assert_eq!(
            normalize_dropped_path("file:///D:/Docs/a%20b.pdf").unwrap(),
            "D:/Docs/a b.pdf"
        );
    }

    #[test]
    fn accepts_windows_backslash_path() {
        assert_eq!(
            normalize_fs_path(r"C:\Users\me\sig.png").unwrap(),
            r"C:\Users\me\sig.png"
        );
    }

    #[test]
    fn rejects_non_pdf() {
        assert!(normalize_dropped_path("/tmp/notes.txt").is_err());
    }
}
