pub mod ocr;
pub mod pdf;
pub mod scan;

use ocr::{OcrRequest, TessdataStatus};
use pdf::{
    AnnotHighlightRequest, AnnotInkRequest, AnnotNoteRequest, EditTextRequest,
    InsertBlankPageRequest, InsertImageRequest, InsertTextRequest, PageOpsRequest, PageRender,
    ReplaceTextAtRequest, SearchHit, TextHit,
};
use scan::{ScanBackendInfo, ScanDevice, ScanJob};
use serde::Serialize;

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
fn pdf_edit_text(req: EditTextRequest) -> Result<(), String> {
    pdf::edit_text_run(&req).map_err(err_str)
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
    pdf::replace_text_at(&req).map_err(err_str)
}

#[tauri::command]
fn pdf_merge(inputs: Vec<String>, out_path: String) -> Result<u32, String> {
    pdf::merge_pdfs(&inputs, &out_path).map_err(err_str)
}

#[tauri::command]
fn pdf_images_to_pdf(images: Vec<String>, out_path: String) -> Result<u32, String> {
    pdf::images_to_pdf(&images, &out_path).map_err(err_str)
}

#[tauri::command]
fn pdf_page_ops(req: PageOpsRequest) -> Result<u32, String> {
    pdf::apply_page_ops(&req).map_err(err_str)
}

#[tauri::command]
fn pdf_annotate_highlight(req: AnnotHighlightRequest) -> Result<(), String> {
    pdf::annotate_highlight(&req).map_err(err_str)
}

#[tauri::command]
fn pdf_annotate_note(req: AnnotNoteRequest) -> Result<(), String> {
    pdf::annotate_note(&req).map_err(err_str)
}

#[tauri::command]
fn pdf_annotate_ink(req: AnnotInkRequest) -> Result<(), String> {
    pdf::annotate_ink(&req).map_err(err_str)
}

#[tauri::command]
fn pdf_insert_text(req: InsertTextRequest) -> Result<(), String> {
    pdf::insert_text(&req).map_err(err_str)
}

#[tauri::command]
fn pdf_insert_image(req: InsertImageRequest) -> Result<(), String> {
    pdf::insert_image(&req).map_err(err_str)
}

#[tauri::command]
fn pdf_insert_blank_page(req: InsertBlankPageRequest) -> Result<u32, String> {
    pdf::insert_blank_page(&req).map_err(err_str)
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            app_info,
            pdf_page_count,
            pdf_page_text,
            pdf_search_page,
            pdf_render_page,
            pdf_edit_text,
            pdf_page_words,
            pdf_hit_test_text,
            pdf_replace_text_at,
            pdf_merge,
            pdf_images_to_pdf,
            pdf_page_ops,
            pdf_annotate_highlight,
            pdf_annotate_note,
            pdf_annotate_ink,
            pdf_insert_text,
            pdf_insert_image,
            pdf_insert_blank_page,
            fs_copy,
            ocr_status,
            ocr_ensure_packs,
            ocr_make_searchable,
            scan_backend_info,
            scan_list_devices,
            scan_to_pdf,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Scriptura");
}
