//! PDF engine — MuPDF (AGPL).

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageRender {
    pub page: u32,
    pub width: u32,
    pub height: u32,
    pub png_base64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub page: u32,
    pub x0: f32,
    pub y0: f32,
    pub x1: f32,
    pub y1: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditTextRequest {
    pub path: String,
    pub page: u32,
    pub needle: String,
    pub replacement: String,
    pub out_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextHit {
    pub page: u32,
    pub text: String,
    pub x0: f32,
    pub y0: f32,
    pub x1: f32,
    pub y1: f32,
    pub fontsize: f32,
    /// When set, this hit is a FreeText text-box annotation (border+text = one object).
    #[serde(default)]
    pub annot_xref: Option<i32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfRect {
    pub x0: f32,
    pub y0: f32,
    pub x1: f32,
    pub y1: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplaceTextAtRequest {
    pub path: String,
    pub page: u32,
    pub x0: f32,
    pub y0: f32,
    pub x1: f32,
    pub y1: f32,
    /// Empty string deletes (redact only / delete FreeText).
    pub replacement: String,
    pub fontsize: Option<f32>,
    /// When set, edit/delete only this FreeText annotation (not page content).
    #[serde(default)]
    pub annot_xref: Option<i32>,
    /// Extra content-stream runs to redact with the primary rect (multi-select edit).
    #[serde(default)]
    pub redact_rects: Vec<PdfRect>,
    pub out_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnnotHighlightRequest {
    pub path: String,
    pub page: u32,
    pub needle: String,
    pub out_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnnotNoteRequest {
    pub path: String,
    pub page: u32,
    pub x: f32,
    pub y: f32,
    pub contents: String,
    pub out_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListNotesRequest {
    pub path: String,
    pub page: u32,
}

/// One sticky-note (Text) annotation on a page, in display coords.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteInfo {
    pub xref: i32,
    pub x0: f32,
    pub y0: f32,
    pub x1: f32,
    pub y1: f32,
    pub contents: String,
}

/// One freehand ink annotation on a page, in display coords.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InkInfo {
    pub xref: i32,
    pub x0: f32,
    pub y0: f32,
    pub x1: f32,
    pub y1: f32,
    /// Stroke polylines in PDF points, flat: [[x,y], …] per stroke.
    pub strokes: Vec<Vec<[f32; 2]>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateNoteRequest {
    pub path: String,
    pub page: u32,
    pub xref: i32,
    pub contents: String,
    pub out_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteMutationRequest {
    pub path: String,
    pub page: u32,
    pub xref: i32,
    pub out_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveNoteRequest {
    pub path: String,
    pub page: u32,
    pub xref: i32,
    /// New top-left position in PDF points.
    pub x: f32,
    pub y: f32,
    pub out_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnnotInkRequest {
    pub path: String,
    pub page: u32,
    pub strokes: Vec<Vec<[f32; 2]>>,
    pub out_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageOpsRequest {
    pub path: String,
    pub out_path: String,
    pub rotate_page: Option<u32>,
    pub rotate_degrees: Option<i32>,
    pub delete_page: Option<u32>,
    pub move_from: Option<u32>,
    pub move_to: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InsertTextRequest {
    pub path: String,
    pub page: u32,
    pub x: f32,
    pub y: f32,
    pub text: String,
    pub fontsize: Option<f32>,
    /// When both width and height are set (>0), insert as a text box in that rect.
    pub width: Option<f32>,
    pub height: Option<f32>,
    pub out_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InsertImageRequest {
    pub path: String,
    pub page: u32,
    pub image_path: String,
    pub x: f32,
    pub y: f32,
    /// Destination width in PDF points. If omitted with height, preserve aspect from a default max edge.
    pub width: Option<f32>,
    /// Destination height in PDF points.
    pub height: Option<f32>,
    pub out_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InsertBlankPageRequest {
    pub path: String,
    /// Insert before this 0-based index. Use `page_count` to append.
    pub at_page: u32,
    pub width: Option<f32>,
    pub height: Option<f32>,
    pub out_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderPagesBatchRequest {
    pub path: String,
    pub pages: Vec<u32>,
    pub dpi: Option<f32>,
    pub out_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderPagesBatchResult {
    pub pages: Vec<PageRender>,
}

/// Combined request: load page count + render + words in one IPC round-trip.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadPageRequest {
    pub path: String,
    pub page: u32,
    pub dpi: Option<f32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadPageResult {
    pub page_count: u32,
    pub render: PageRender,
    pub words: Vec<TextHit>,
}

#[derive(Debug, thiserror::Error)]
pub enum PdfError {
    #[error("PDF engine feature not enabled")]
    EngineDisabled,
    #[error("{0}")]
    Message(String),
}

#[cfg(feature = "pdf-engine")]
mod engine {
    use super::*;
    use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
    use mupdf::color::AnnotationColor;
    use mupdf::pdf::{
        InsertImageOptions, InsertPdfOptions, PageImageSource, PdfAnnotation, PdfAnnotationType,
        PdfDocument, PdfPage,
    };
    use mupdf::shape::{Shape, TextOptions};
    use mupdf::text_page::TextBlockContent;
    use mupdf::{
        Colorspace, Image, ImageFormat, Matrix, Point, Rect, Size, TextExtractOptions,
        TextPageFlags,
    };
    use std::path::Path;


    // ── Document cache ──────────────────────────────────────────────────────
    // Keeps the most recently opened PDF document alive so repeated commands
    // (page_count → render → words) don't re-parse the file from disk each time.
    // Single-entry cache: evicts on path change or explicit close.
    //
    // PdfDocument contains raw FFI pointers (not Send), so we use thread_local!
    // + RefCell instead of Mutex. Tauri invokes commands on a thread pool, but
    // each command completes before the next one for the same doc, so a
    // thread-local cache is safe and avoids the Send/Sync requirement.

    use std::cell::RefCell;

    struct DocCache {
        path: String,
        doc: PdfDocument,
    }

    thread_local! {
        static DOC_CACHE: RefCell<Option<DocCache>> = RefCell::new(None);
    }

    /// Get or open a cached document. Runs `f` with a reference to the cached doc.
    fn with_doc<T>(
        path: &str,
        f: impl FnOnce(&PdfDocument) -> Result<T, PdfError>,
    ) -> Result<T, PdfError> {
        DOC_CACHE.with(|cache| {
            let mut cache = cache.borrow_mut();
            let needs_open = match cache.as_ref() {
                Some(c) => c.path != path,
                None => true,
            };
            if needs_open {
                let doc = PdfDocument::open(path).map_err(map_err)?;
                *cache = Some(DocCache {
                    path: path.to_string(),
                    doc,
                });
            }
            let entry = cache.as_ref().unwrap();
            f(&entry.doc)
        })
    }

    /// Evict the cached document (call after writes/saves).
    pub fn evict_doc() {
        DOC_CACHE.with(|cache| {
            *cache.borrow_mut() = None;
        });
    }

    fn map_err(e: impl std::fmt::Display) -> PdfError {
        let s = e.to_string();
        if s.contains("No space left")
            || s.contains("ENOSPC")
            || s.contains("cannot fwrite")
            || s.contains("No space left on device")
        {
            PdfError::Message(
                "No space left on the write volume. Scriptura writes under ~/.cache/scriptura on /var/home (not sandbox /tmp or composefs /). Empty that cache or free space there, then try again.".into(),
            )
        } else {
            PdfError::Message(s)
        }
    }

    fn ensure_parent(path: &str) -> Result<(), PdfError> {
        if let Some(parent) = Path::new(path).parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent).map_err(map_err)?;
            }
        }
        Ok(())
    }

    pub fn page_count(path: &str) -> Result<u32, PdfError> {
        with_doc(path, |doc| {
            let n = doc.page_count().map_err(map_err)?;
            Ok(n as u32)
        })
    }

    pub fn page_text(path: &str, page: u32) -> Result<String, PdfError> {
        with_doc(path, |doc| {
            let p = doc.load_page(page as i32).map_err(map_err)?;
            p.text(TextExtractOptions::default()).map_err(map_err)
        })
    }

    pub fn search_page(path: &str, page: u32, needle: &str) -> Result<Vec<SearchHit>, PdfError> {
        if needle.is_empty() {
            return Ok(Vec::new());
        }
        with_doc(path, |doc| {
            let p = doc.load_page(page as i32).map_err(map_err)?;
            let hits = p.search(needle, 64).map_err(map_err)?;
            Ok(hits
                .iter()
                .map(|q| {
                    let r = Rect::from(q.clone());
                    SearchHit {
                        page,
                        x0: r.x0,
                        y0: r.y0,
                        x1: r.x1,
                        y1: r.y1,
                    }
                })
                .collect())
        })
    }

    pub fn render_page(path: &str, page: u32, dpi: f32) -> Result<PageRender, PdfError> {
        with_doc(path, |doc| {
            let p = doc.load_page(page as i32).map_err(map_err)?;
            let scale = dpi / 72.0;
            let pixmap = p
                .to_pixmap(
                    &Matrix::new_scale(scale, scale),
                    &Colorspace::device_rgb(),
                    false,
                    true,
                )
                .map_err(map_err)?;
            let mut png = Vec::new();
            pixmap
                .write_to(&mut png, ImageFormat::PNG)
                .map_err(map_err)?;
            Ok(PageRender {
                page,
                width: pixmap.width(),
                height: pixmap.height(),
                png_base64: B64.encode(png),
            })
        })
    }

    /// Render multiple pages in a single document open.  Reduces parse overhead
    /// and avoids repeated I/O for overview thumbnails or batch previews.
    pub fn render_pages_batch(req: &RenderPagesBatchRequest) -> Result<RenderPagesBatchResult, PdfError> {
        with_doc(&req.path, |doc| {
            let dpi = req.dpi.unwrap_or(144.0);
            let scale = dpi / 72.0;
            let mut pages = Vec::with_capacity(req.pages.len());
            for &pg in &req.pages {
                let p = doc.load_page(pg as i32).map_err(map_err)?;
                let pixmap = p
                    .to_pixmap(
                        &Matrix::new_scale(scale, scale),
                        &Colorspace::device_rgb(),
                        false,
                        true,
                    )
                    .map_err(map_err)?;
                let mut png = Vec::new();
                pixmap
                    .write_to(&mut png, ImageFormat::PNG)
                    .map_err(map_err)?;
                pages.push(PageRender {
                    page: pg,
                    width: pixmap.width(),
                    height: pixmap.height(),
                    png_base64: B64.encode(png),
                });
            }
            Ok(RenderPagesBatchResult { pages })
        })
    }

    /// Combined load: page count + render + words in one document open.
    /// Reduces 3 IPC round-trips to 1 — the biggest latency win for page navigation.
    pub fn load_page(req: &LoadPageRequest) -> Result<LoadPageResult, PdfError> {
        let dpi = req.dpi.unwrap_or(144.0);
        with_doc(&req.path, |doc| {
            let page_count = doc.page_count().map_err(map_err)? as u32;
            let safe_page = req.page.min(page_count.saturating_sub(1));
            let p = doc.load_page(safe_page as i32).map_err(map_err)?;
            let scale = dpi / 72.0;
            let pixmap = p
                .to_pixmap(
                    &Matrix::new_scale(scale, scale),
                    &Colorspace::device_rgb(),
                    false,
                    true,
                )
                .map_err(map_err)?;
            let mut png = Vec::new();
            pixmap
                .write_to(&mut png, ImageFormat::PNG)
                .map_err(map_err)?;
            let render = PageRender {
                page: safe_page,
                width: pixmap.width(),
                height: pixmap.height(),
                png_base64: B64.encode(png),
            };
            // Extract words from the same page object (already loaded).
            let words = p
                .words(TextExtractOptions::default())
                .unwrap_or_default()
                .into_iter()
                .filter(|w| !w.text.trim().is_empty())
                .map(|w| {
                    let b = w.bounds;
                    TextHit {
                        page: safe_page,
                        text: w.text,
                        x0: b.x0,
                        y0: b.y0,
                        x1: b.x1,
                        y1: b.y1,
                        fontsize: b.height().abs().clamp(6.0, 72.0),
                        annot_xref: None,
                    }
                })
                .collect();
            Ok(LoadPageResult {
                page_count,
                render,
                words,
            })
        })
    }

    pub fn edit_text_run(req: &EditTextRequest) -> Result<(), PdfError> {
        if req.needle.is_empty() {
            return Err(PdfError::Message("needle must not be empty".into()));
        }
        let mut doc = PdfDocument::open(&req.path).map_err(map_err)?;
        let page = doc.load_page(req.page as i32).map_err(map_err)?;
        let hits = page.search(&req.needle, 32).map_err(map_err)?;
        if hits.is_empty() {
            return Err(PdfError::Message(format!(
                "text not found on page {}: {:?}",
                req.page, req.needle
            )));
        }
        let quad = hits[0].clone();
        let rect = Rect::from(quad);
        let fontsize = ((rect.y1 - rect.y0).abs() * 0.85).clamp(6.0, 72.0);
        replace_text_in_doc(
            &mut doc,
            req.page,
            &[rect],
            &req.replacement,
            Some(fontsize),
            &req.out_path,
        )
    }

    fn normalize_rect(r: Rect) -> Rect {
        Rect::new(
            r.x0.min(r.x1),
            r.y0.min(r.y1),
            r.x0.max(r.x1),
            r.y0.max(r.y1),
        )
    }

    fn replace_text_in_doc(
        doc: &mut PdfDocument,
        page: u32,
        rects: &[Rect],
        replacement: &str,
        fontsize: Option<f32>,
        out_path: &str,
    ) -> Result<(), PdfError> {
        let mut cleaned: Vec<Rect> = rects
            .iter()
            .map(|r| normalize_rect(*r))
            .filter(|r| (r.x1 - r.x0).abs() >= 0.5 && (r.y1 - r.y0).abs() >= 0.5)
            .collect();
        if cleaned.is_empty() {
            return Err(PdfError::Message("replace rect is empty".into()));
        }
        // Deduplicate near-identical rects from overlapping word hits.
        cleaned.sort_by(|a, b| {
            a.x0
                .partial_cmp(&b.x0)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then(
                    a.y0
                        .partial_cmp(&b.y0)
                        .unwrap_or(std::cmp::Ordering::Equal),
                )
        });

        let page_obj = doc.load_page(page as i32).map_err(map_err)?;
        let mut pdf_page = PdfPage::try_from(page_obj).map_err(map_err)?;
        for r in &cleaned {
            pdf_page.add_redact_annotation(*r).map_err(map_err)?;
        }
        pdf_page.apply_redactions().map_err(map_err)?;
        drop(pdf_page);

        if !replacement.is_empty() {
            let mut pdf_page = doc.load_pdf_page(page as i32).map_err(map_err)?;
            let mut shape = Shape::new(&mut pdf_page).map_err(map_err)?;
            let union = cleaned.iter().fold(cleaned[0], |acc, r| {
                Rect::new(
                    acc.x0.min(r.x0),
                    acc.y0.min(r.y0),
                    acc.x1.max(r.x1),
                    acc.y1.max(r.y1),
                )
            });
            let fs = fontsize
                .unwrap_or_else(|| ((union.y1 - union.y0).abs() * 0.85).clamp(6.0, 72.0));
            let opts = TextOptions {
                fontsize: fs,
                ..Default::default()
            };
            // One insert for the whole selection, baseline of the top-left run.
            let insert_at = Point::new(union.x0, union.y1 - 1.0);
            shape
                .insert_text(insert_at, replacement, &opts)
                .map_err(map_err)?;
            shape.commit(doc, true).map_err(map_err)?;
        }

        ensure_parent(out_path)?;
        doc.save(out_path).map_err(map_err)
    }

    pub fn page_words(path: &str, page: u32) -> Result<Vec<TextHit>, PdfError> {
        with_doc(path, |doc| {
            let p = doc.load_page(page as i32).map_err(map_err)?;
            let words = p.words(TextExtractOptions::default()).map_err(map_err)?;
            Ok(words
                .into_iter()
                .filter(|w| !w.text.trim().is_empty())
                .map(|w| {
                    let b = w.bounds;
                    TextHit {
                        page,
                        text: w.text,
                        x0: b.x0,
                        y0: b.y0,
                        x1: b.x1,
                        y1: b.y1,
                        fontsize: b.height().abs().clamp(6.0, 72.0),
                        annot_xref: None,
                    }
                })
                .collect())
        })
    }

    fn hit_freetext_at(
        path: &str,
        page: u32,
        x: f32,
        y: f32,
    ) -> Result<Option<TextHit>, PdfError> {
        with_doc(path, |doc| {
        let pdf_page = doc.load_pdf_page(page as i32).map_err(map_err)?;
        let mut best: Option<(f32, TextHit)> = None;
        for annot in pdf_page.annotations() {
            let Ok(PdfAnnotationType::FreeText) = annot.r#type() else {
                continue;
            };
            let Ok(rect) = annot.rect() else {
                continue;
            };
            if !rect.contains(x, y) {
                continue;
            }
            let area = (rect.x1 - rect.x0).abs() * (rect.y1 - rect.y0).abs();
            let text = annot
                .contents()
                .ok()
                .flatten()
                .unwrap_or_default()
                .to_string();
            let fontsize = annot
                .default_appearance()
                .ok()
                .flatten()
                .map(|da| da.size)
                .unwrap_or(12.0)
                .clamp(6.0, 72.0);
            let xref = annot.xref().ok();
            let hit = TextHit {
                page,
                text,
                x0: rect.x0,
                y0: rect.y0,
                x1: rect.x1,
                y1: rect.y1,
                fontsize,
                annot_xref: xref,
            };
            if best.as_ref().map(|(a, _)| area < *a).unwrap_or(true) {
                best = Some((area, hit));
            }
        }
        Ok(best.map(|(_, h)| h))
        }) // end with_doc
    }

    pub fn hit_test_text(
        path: &str,
        page: u32,
        x: f32,
        y: f32,
    ) -> Result<Option<TextHit>, PdfError> {
        // FreeText text boxes are one object (border + text) — prefer them over
        // content-stream words that may appear inside the appearance.
        if let Some(box_hit) = hit_freetext_at(path, page, x, y)? {
            return Ok(Some(box_hit));
        }

        let pad = 2.0_f32;
        let words = page_words(path, page)?;
        // Smallest containing word = the clicked run only (not a neighbor).
        let mut best_word: Option<(f32, TextHit)> = None;
        for w in &words {
            let expanded = Rect::new(w.x0 - pad, w.y0 - pad, w.x1 + pad, w.y1 + pad);
            if !expanded.contains(x, y) {
                continue;
            }
            let area = (w.x1 - w.x0).abs() * (w.y1 - w.y0).abs();
            if best_word
                .as_ref()
                .map(|(a, _)| area < *a)
                .unwrap_or(true)
            {
                best_word = Some((area, w.clone()));
            }
        }
        if let Some((_, hit)) = best_word {
            return Ok(Some(hit));
        }

        let doc = PdfDocument::open(path).map_err(map_err)?;
        let p = doc.load_page(page as i32).map_err(map_err)?;
        let tp = p
            .to_text_page(TextPageFlags::empty())
            .map_err(map_err)?;
        let mut best_line: Option<(f32, TextHit)> = None;
        for block in tp.structured().blocks {
            let TextBlockContent::Text { lines } = block.content else {
                continue;
            };
            for line in lines {
                if line.text.trim().is_empty() {
                    continue;
                }
                let b = line.bounds;
                let expanded = Rect::new(b.x0 - pad, b.y0 - pad, b.x1 + pad, b.y1 + pad);
                if !expanded.contains(x, y) {
                    continue;
                }
                let fontsize = line
                    .chars
                    .first()
                    .map(|c| c.size)
                    .unwrap_or_else(|| b.height().abs())
                    .clamp(6.0, 72.0);
                let area = (b.x1 - b.x0).abs() * (b.y1 - b.y0).abs();
                let hit = TextHit {
                    page,
                    text: line.text,
                    x0: b.x0,
                    y0: b.y0,
                    x1: b.x1,
                    y1: b.y1,
                    fontsize,
                    annot_xref: None,
                };
                if best_line
                    .as_ref()
                    .map(|(a, _)| area < *a)
                    .unwrap_or(true)
                {
                    best_line = Some((area, hit));
                }
            }
        }
        Ok(best_line.map(|(_, h)| h))
    }

    /// Style a committed FreeText as plain on-page text: black glyphs, no box chrome.
    ///
    /// MuPDF FreeText appearance uses `/C` as **fill** and DA color for **border stroke + text**.
    /// Guide rectangles stay in the UI while drawing/editing; after commit we drop border (`W=0`)
    /// and delete `/C` so the appearance has no fill — only the text remains, still editable.
    fn style_freetext_box(
        annot: &mut mupdf::pdf::PdfAnnotation,
        fontsize: f32,
    ) -> Result<(), PdfError> {
        let black = AnnotationColor::Rgb {
            red: 0.0,
            green: 0.0,
            blue: 0.0,
        };
        annot
            .set_default_appearance("Helv", fontsize, Some(black))
            .map_err(map_err)?;
        annot.set_border_width(0.0).map_err(map_err)?;
        // No fill: deleting `/C` makes pdf_write_fill_color_appearance a no-op.
        let mut obj = annot.object();
        let _ = obj.dict_delete("C");
        Ok(())
    }

    fn replace_freetext_annot(
        doc: &mut PdfDocument,
        page: u32,
        xref: i32,
        rect: Rect,
        replacement: &str,
        fontsize: Option<f32>,
        out_path: &str,
    ) -> Result<(), PdfError> {
        let mut pdf_page = doc.load_pdf_page(page as i32).map_err(map_err)?;
        let mut target = None;
        for annot in pdf_page.annotations() {
            if annot.xref().ok() == Some(xref) {
                target = Some(annot);
                break;
            }
        }
        let Some(mut annot) = target else {
            return Err(PdfError::Message(format!(
                "FreeText annotation xref {xref} not found"
            )));
        };
        if !matches!(annot.r#type().ok(), Some(PdfAnnotationType::FreeText)) {
            return Err(PdfError::Message(format!(
                "annotation xref {xref} is not FreeText"
            )));
        }

        if replacement.trim().is_empty() {
            pdf_page.delete_annotation(annot).map_err(map_err)?;
            ensure_parent(out_path)?;
            doc.save(out_path).map_err(map_err)?;
            return Ok(());
        }

        let fs = fontsize.unwrap_or(12.0).clamp(4.0, 144.0);
        annot.set_rect(rect).map_err(map_err)?;
        annot.set_contents(replacement).map_err(map_err)?;
        style_freetext_box(&mut annot, fs)?;
        annot.update().map_err(map_err)?;
        pdf_page.update().map_err(map_err)?;
        ensure_parent(out_path)?;
        doc.save(out_path).map_err(map_err)
    }

    pub fn replace_text_at(req: &ReplaceTextAtRequest) -> Result<(), PdfError> {
        let rect = Rect::new(
            req.x0.min(req.x1),
            req.y0.min(req.y1),
            req.x0.max(req.x1),
            req.y0.max(req.y1),
        );
        if (rect.x1 - rect.x0).abs() < 0.5 || (rect.y1 - rect.y0).abs() < 0.5 {
            return Err(PdfError::Message("replace rect is empty".into()));
        }
        let mut doc = PdfDocument::open(&req.path).map_err(map_err)?;
        if let Some(xref) = req.annot_xref {
            return replace_freetext_annot(
                &mut doc,
                req.page,
                xref,
                rect,
                &req.replacement,
                req.fontsize,
                &req.out_path,
            );
        }
        // Content-stream run(s) only: redact exact hit rects so neighbors stay.
        let mut rects = vec![rect];
        for r in &req.redact_rects {
            rects.push(Rect::new(r.x0, r.y0, r.x1, r.y1));
        }
        replace_text_in_doc(
            &mut doc,
            req.page,
            &rects,
            &req.replacement,
            req.fontsize,
            &req.out_path,
        )
    }

    pub fn merge_pdfs(inputs: &[String], out_path: &str) -> Result<u32, PdfError> {
        if inputs.is_empty() {
            return Err(PdfError::Message("no inputs".into()));
        }
        let mut out = PdfDocument::new();
        for path in inputs {
            let src = PdfDocument::open(path).map_err(map_err)?;
            out.insert_pdf(&src, InsertPdfOptions::default())
                .map_err(map_err)?;
        }
        let n = out.page_count().map_err(map_err)? as u32;
        ensure_parent(out_path)?;
        out.save(out_path).map_err(map_err)?;
        Ok(n)
    }

    /// Load an image via Rust `fs::read` + MuPDF `from_bytes`.
    /// Avoids MuPDF `from_file` / CString narrow paths (Windows `\` and non-ASCII).
    fn image_from_path(path: &str) -> Result<Image, PdfError> {
        let bytes = std::fs::read(path).map_err(|e| {
            PdfError::Message(format!("read image {path}: {e}"))
        })?;
        if bytes.is_empty() {
            return Err(PdfError::Message(format!("image file empty: {path}")));
        }
        Image::from_bytes(&bytes).map_err(map_err)
    }

    pub fn images_to_pdf(images: &[String], out_path: &str) -> Result<u32, PdfError> {
        if images.is_empty() {
            return Err(PdfError::Message("no images".into()));
        }
        let mut doc = PdfDocument::new();
        for path in images {
            let image = image_from_path(path)?;
            let w = image.width() as f32;
            let h = image.height() as f32;
            let size = Size::new(w, h);
            let mut page = doc.new_page(size).map_err(map_err)?;
            let rect = Rect::new(0.0, 0.0, w, h);
            page.insert_image(
                &mut doc,
                rect,
                PageImageSource::Image(&image),
                InsertImageOptions::default(),
            )
            .map_err(map_err)?;
        }
        let n = doc.page_count().map_err(map_err)? as u32;
        ensure_parent(out_path)?;
        doc.save(out_path).map_err(map_err)?;
        Ok(n)
    }

    pub fn apply_page_ops(req: &PageOpsRequest) -> Result<u32, PdfError> {
        let mut doc = PdfDocument::open(&req.path).map_err(map_err)?;
        if let (Some(page), Some(deg)) = (req.rotate_page, req.rotate_degrees) {
            let mut p = doc.load_pdf_page(page as i32).map_err(map_err)?;
            // MuPDF rotation is absolute page /Rotate; add to current for UX
            let current = p.rotation().unwrap_or(0);
            p.set_rotation((current + deg).rem_euclid(360))
                .map_err(map_err)?;
        }
        if let Some(page) = req.delete_page {
            doc.delete_page(page as i32).map_err(map_err)?;
        }
        if let (Some(from), Some(to)) = (req.move_from, req.move_to) {
            doc.move_page(from as usize, to as usize).map_err(map_err)?;
        }
        let n = doc.page_count().map_err(map_err)? as u32;
        ensure_parent(&req.out_path)?;
        doc.save(&req.out_path).map_err(map_err)?;
        Ok(n)
    }

    pub fn annotate_highlight(req: &AnnotHighlightRequest) -> Result<(), PdfError> {
        let doc = PdfDocument::open(&req.path).map_err(map_err)?;
        let page = doc.load_page(req.page as i32).map_err(map_err)?;
        let hits = page.search(&req.needle, 32).map_err(map_err)?;
        if hits.is_empty() {
            return Err(PdfError::Message(format!(
                "highlight target not found: {:?}",
                req.needle
            )));
        }
        let mut pdf_page = PdfPage::try_from(page).map_err(map_err)?;
        let quads: Vec<_> = hits.iter().cloned().collect();
        pdf_page
            .add_highlight_annotation(quads)
            .map_err(map_err)?;
        pdf_page.update().map_err(map_err)?;
        ensure_parent(&req.out_path)?;
        doc.save(&req.out_path).map_err(map_err)
    }

    pub fn annotate_note(req: &AnnotNoteRequest) -> Result<(), PdfError> {
        let doc = PdfDocument::open(&req.path).map_err(map_err)?;
        let mut page = doc.load_pdf_page(req.page as i32).map_err(map_err)?;
        let rect = Rect::new(req.x, req.y, req.x + 24.0, req.y + 24.0);
        page.add_text_annotation(rect, &req.contents)
            .map_err(map_err)?;
        page.update().map_err(map_err)?;
        ensure_parent(&req.out_path)?;
        doc.save(&req.out_path).map_err(map_err)
    }

    /// List sticky-note (Text) annotations on a page with contents + rect.
    pub fn list_notes(req: &ListNotesRequest) -> Result<Vec<NoteInfo>, PdfError> {
        let doc = PdfDocument::open(&req.path).map_err(map_err)?;
        let page = doc.load_pdf_page(req.page as i32).map_err(map_err)?;
        let mut out = Vec::new();
        for annot in page.annotations() {
            if annot.r#type().map_err(map_err)? != PdfAnnotationType::Text {
                continue;
            }
            let rect = annot.rect().map_err(map_err)?;
            out.push(NoteInfo {
                xref: annot.xref().map_err(map_err)?,
                x0: rect.x0,
                y0: rect.y0,
                x1: rect.x1,
                y1: rect.y1,
                contents: annot.contents().map_err(map_err)?.unwrap_or("").to_string(),
            });
        }
        Ok(out)
    }

    /// List freehand ink annotations on a page with rect + stroke points.
    pub fn list_inks(req: &ListNotesRequest) -> Result<Vec<InkInfo>, PdfError> {
        let doc = PdfDocument::open(&req.path).map_err(map_err)?;
        let page = doc.load_pdf_page(req.page as i32).map_err(map_err)?;
        let mut out = Vec::new();
        for annot in page.annotations() {
            if annot.r#type().map_err(map_err)? != PdfAnnotationType::Ink {
                continue;
            }
            let rect = annot.rect().map_err(map_err)?;
            let strokes = annot
                .ink_list()
                .map_err(map_err)?
                .into_iter()
                .map(|s| s.into_iter().map(|p| [p.x, p.y]).collect())
                .collect();
            out.push(InkInfo {
                xref: annot.xref().map_err(map_err)?,
                x0: rect.x0,
                y0: rect.y0,
                x1: rect.x1,
                y1: rect.y1,
                strokes,
            });
        }
        Ok(out)
    }

    fn find_note(page: &PdfPage, xref: i32) -> Result<PdfAnnotation, PdfError> {
        for annot in page.annotations() {
            if annot.xref().map_err(map_err)? == xref {
                return Ok(annot);
            }
        }
        Err(PdfError::Message(format!("note xref {xref} not found")))
    }

    /// Replace the contents of an existing sticky note (by xref).
    pub fn update_note(req: &UpdateNoteRequest) -> Result<(), PdfError> {
        let doc = PdfDocument::open(&req.path).map_err(map_err)?;
        let page = doc.load_pdf_page(req.page as i32).map_err(map_err)?;
        let mut annot = find_note(&page, req.xref)?;
        annot.set_contents(&req.contents).map_err(map_err)?;
        annot.update().map_err(map_err)?;
        ensure_parent(&req.out_path)?;
        doc.save(&req.out_path).map_err(map_err)
    }

    /// Delete a sticky note (by xref).
    pub fn delete_note(req: &NoteMutationRequest) -> Result<(), PdfError> {
        let doc = PdfDocument::open(&req.path).map_err(map_err)?;
        let mut page = doc.load_pdf_page(req.page as i32).map_err(map_err)?;
        let annot = find_note(&page, req.xref)?;
        page.delete_annotation(annot).map_err(map_err)?;
        ensure_parent(&req.out_path)?;
        doc.save(&req.out_path).map_err(map_err)
    }

    /// Delete a freehand ink annotation (by xref).
    pub fn delete_ink(req: &NoteMutationRequest) -> Result<(), PdfError> {
        let doc = PdfDocument::open(&req.path).map_err(map_err)?;
        let mut page = doc.load_pdf_page(req.page as i32).map_err(map_err)?;
        let mut found: Option<PdfAnnotation> = None;
        for annot in page.annotations() {
            if annot.r#type().map_err(map_err)? == PdfAnnotationType::Ink
                && annot.xref().map_err(map_err)? == req.xref
            {
                found = Some(annot);
                break;
            }
        }
        let annot = found.ok_or_else(|| {
            PdfError::Message(format!("ink xref {} not found", req.xref))
        })?;
        page.delete_annotation(annot).map_err(map_err)?;
        ensure_parent(&req.out_path)?;
        doc.save(&req.out_path).map_err(map_err)
    }

    /// Move a sticky note to a new position (by xref).
    pub fn move_note(req: &MoveNoteRequest) -> Result<(), PdfError> {
        let doc = PdfDocument::open(&req.path).map_err(map_err)?;
        let page = doc.load_pdf_page(req.page as i32).map_err(map_err)?;
        let mut annot = find_note(&page, req.xref)?;
        // Get current rect to preserve size
        let old_rect = annot.rect().map_err(map_err)?;
        let w = old_rect.x1 - old_rect.x0;
        let h = old_rect.y1 - old_rect.y0;
        // Create new rect at new position with same size
        let new_rect = Rect::new(req.x, req.y, req.x + w, req.y + h);
        annot.set_rect(new_rect).map_err(map_err)?;
        annot.update().map_err(map_err)?;
        ensure_parent(&req.out_path)?;
        doc.save(&req.out_path).map_err(map_err)
    }

    pub fn annotate_ink(req: &AnnotInkRequest) -> Result<(), PdfError> {
        if req.strokes.is_empty() {
            return Err(PdfError::Message("ink requires at least one stroke".into()));
        }
        let doc = PdfDocument::open(&req.path).map_err(map_err)?;
        let mut page = doc.load_pdf_page(req.page as i32).map_err(map_err)?;
        let strokes: Vec<Vec<Point>> = req
            .strokes
            .iter()
            .map(|s| s.iter().map(|p| Point::new(p[0], p[1])).collect())
            .collect();
        page.add_ink_annotation(strokes).map_err(map_err)?;
        page.update().map_err(map_err)?;
        ensure_parent(&req.out_path)?;
        doc.save(&req.out_path).map_err(map_err)
    }

    pub fn insert_text(req: &InsertTextRequest) -> Result<(), PdfError> {
        if req.text.trim().is_empty() {
            return Err(PdfError::Message("text must not be empty".into()));
        }
        let mut doc = PdfDocument::open(&req.path).map_err(map_err)?;
        let mut pdf_page = doc.load_pdf_page(req.page as i32).map_err(map_err)?;
        let fontsize = req.fontsize.unwrap_or(12.0).clamp(4.0, 144.0);
        match (req.width, req.height) {
            (Some(w), Some(h)) if w > 1.0 && h > 1.0 => {
                // FreeText annotation = one object (border + text) for select/edit/delete.
                let rect = Rect::new(req.x, req.y, req.x + w, req.y + h);
                let mut annot = pdf_page
                    .add_free_text_annotation(rect, &req.text)
                    .map_err(map_err)?;
                style_freetext_box(&mut annot, fontsize)?;
                annot.update().map_err(map_err)?;
                pdf_page.update().map_err(map_err)?;
            }
            _ => {
                let mut shape = Shape::new(&mut pdf_page).map_err(map_err)?;
                let opts = TextOptions {
                    fontsize,
                    ..Default::default()
                };
                shape
                    .insert_text(Point::new(req.x, req.y), &req.text, &opts)
                    .map_err(map_err)?;
                shape.commit(&mut doc, true).map_err(map_err)?;
            }
        }
        ensure_parent(&req.out_path)?;
        doc.save(&req.out_path).map_err(map_err)
    }

    pub fn insert_image(req: &InsertImageRequest) -> Result<(), PdfError> {
        let mut doc = PdfDocument::open(&req.path).map_err(map_err)?;
        let image = image_from_path(&req.image_path)?;
        let iw = image.width() as f32;
        let ih = image.height() as f32;
        if iw <= 0.0 || ih <= 0.0 {
            return Err(PdfError::Message("image has empty dimensions".into()));
        }
        let (w, h) = match (req.width, req.height) {
            (Some(w), Some(h)) if w > 0.0 && h > 0.0 => (w, h),
            (Some(w), None) if w > 0.0 => (w, w * ih / iw),
            (None, Some(h)) if h > 0.0 => (h * iw / ih, h),
            _ => {
                // Default: fit longest edge into 240pt while keeping aspect.
                let max_edge = 240.0_f32;
                if iw >= ih {
                    (max_edge, max_edge * ih / iw)
                } else {
                    (max_edge * iw / ih, max_edge)
                }
            }
        };
        let mut page = doc.load_pdf_page(req.page as i32).map_err(map_err)?;
        // The whole UI works in page space (top-left origin, y down). mupdf-rs
        // converts that for annotations and Shape via the inverse page CTM,
        // but insert_image writes raw content-stream coordinates (PDF user
        // space: bottom-left origin, y up). Without the same conversion the
        // image lands mirrored — the signature appears "in an entirely other
        // place".
        let page_rect = Rect::new(req.x, req.y, req.x + w, req.y + h);
        let rect = page_rect_to_user_space(&page, page_rect)?;
        page.insert_image(
            &mut doc,
            rect,
            PageImageSource::Image(&image),
            InsertImageOptions::default(),
        )
        .map_err(map_err)?;
        ensure_parent(&req.out_path)?;
        doc.save(&req.out_path).map_err(map_err)
    }

    /// Convert a page-space rect (top-left origin, y down — what the UI uses)
    /// to PDF user space (bottom-left origin, y up) exactly the way mupdf-rs
    /// does for annotations and Shape: multiply by the inverse page CTM.
    fn page_rect_to_user_space(page: &PdfPage, rect: Rect) -> Result<Rect, PdfError> {
        let ctm = page.ctm().map_err(map_err)?;
        let inv = ctm
            .invert()
            .ok_or(PdfError::Message("page transform is not invertible".into()))?;
        Ok(rect.transform(&inv))
    }

    pub fn insert_blank_page(req: &InsertBlankPageRequest) -> Result<u32, PdfError> {
        let mut doc = PdfDocument::open(&req.path).map_err(map_err)?;
        let count = doc.page_count().map_err(map_err)? as u32;
        let at = req.at_page.min(count);
        let (w, h) = match (req.width, req.height) {
            (Some(w), Some(h)) if w > 0.0 && h > 0.0 => (w, h),
            _ => {
                // Prefer size of the page we're inserting before; else last page; else US Letter.
                let ref_idx = if count == 0 {
                    None
                } else if at < count {
                    Some(at as i32)
                } else {
                    Some((count - 1) as i32)
                };
                if let Some(idx) = ref_idx {
                    let page = doc.load_pdf_page(idx).map_err(map_err)?;
                    let b = page.bounds().map_err(map_err)?;
                    ((b.x1 - b.x0).abs().max(1.0), (b.y1 - b.y0).abs().max(1.0))
                } else {
                    (612.0, 792.0)
                }
            }
        };
        let _ = doc
            .new_page_at(at as i32, Size::new(w, h))
            .map_err(map_err)?;
        let n = doc.page_count().map_err(map_err)? as u32;
        ensure_parent(&req.out_path)?;
        doc.save(&req.out_path).map_err(map_err)?;
        Ok(n)
    }

    pub fn render_page_to_png_file(path: &str, page: u32, dpi: f32, out_png: &Path) -> Result<(), PdfError> {
        let rendered = render_page(path, page, dpi)?;
        let bytes = B64
            .decode(rendered.png_base64.as_bytes())
            .map_err(|e| PdfError::Message(e.to_string()))?;
        std::fs::write(out_png, bytes).map_err(|e| PdfError::Message(e.to_string()))
    }

    #[allow(dead_code)]
    pub fn has_text(path: &str, page: u32) -> Result<bool, PdfError> {
        let t = page_text(path, page)?;
        Ok(!t.trim().is_empty())
    }

    pub fn _text_page_flags() -> TextPageFlags {
        TextPageFlags::empty()
    }
}

#[cfg(feature = "pdf-engine")]
pub use engine::*;

#[cfg(not(feature = "pdf-engine"))]
mod stubs {
    use super::*;
    pub fn page_count(_: &str) -> Result<u32, PdfError> {
        Err(PdfError::EngineDisabled)
    }
    pub fn page_text(_: &str, _: u32) -> Result<String, PdfError> {
        Err(PdfError::EngineDisabled)
    }
    pub fn search_page(_: &str, _: u32, _: &str) -> Result<Vec<SearchHit>, PdfError> {
        Err(PdfError::EngineDisabled)
    }
    pub fn render_page(_: &str, _: u32, _: f32) -> Result<PageRender, PdfError> {
        Err(PdfError::EngineDisabled)
    }
    pub fn render_pages_batch(_: &RenderPagesBatchRequest) -> Result<RenderPagesBatchResult, PdfError> {
        Err(PdfError::EngineDisabled)
    }
    pub fn edit_text_run(_: &EditTextRequest) -> Result<(), PdfError> {
        Err(PdfError::EngineDisabled)
    }
    pub fn page_words(_: &str, _: u32) -> Result<Vec<TextHit>, PdfError> {
        Err(PdfError::EngineDisabled)
    }
    pub fn hit_test_text(_: &str, _: u32, _: f32, _: f32) -> Result<Option<TextHit>, PdfError> {
        Err(PdfError::EngineDisabled)
    }
    pub fn replace_text_at(_: &ReplaceTextAtRequest) -> Result<(), PdfError> {
        Err(PdfError::EngineDisabled)
    }
    pub fn merge_pdfs(_: &[String], _: &str) -> Result<u32, PdfError> {
        Err(PdfError::EngineDisabled)
    }
    pub fn images_to_pdf(_: &[String], _: &str) -> Result<u32, PdfError> {
        Err(PdfError::EngineDisabled)
    }
    pub fn apply_page_ops(_: &PageOpsRequest) -> Result<u32, PdfError> {
        Err(PdfError::EngineDisabled)
    }
    pub fn annotate_highlight(_: &AnnotHighlightRequest) -> Result<(), PdfError> {
        Err(PdfError::EngineDisabled)
    }
    pub fn annotate_note(_: &AnnotNoteRequest) -> Result<(), PdfError> {
        Err(PdfError::EngineDisabled)
    }
    pub fn list_inks(_: &ListNotesRequest) -> Result<Vec<InkInfo>, PdfError> {
        Err(PdfError::EngineDisabled)
    }

    pub fn list_notes(_: &ListNotesRequest) -> Result<Vec<NoteInfo>, PdfError> {
        Err(PdfError::EngineDisabled)
    }
    pub fn update_note(_: &UpdateNoteRequest) -> Result<(), PdfError> {
        Err(PdfError::EngineDisabled)
    }
    pub fn delete_ink(_: &NoteMutationRequest) -> Result<(), PdfError> {
        Err(PdfError::Message("ink delete unavailable".into()))
    }

    pub fn delete_note(_: &NoteMutationRequest) -> Result<(), PdfError> {
        Err(PdfError::EngineDisabled)
    }
    pub fn move_note(_: &MoveNoteRequest) -> Result<(), PdfError> {
        Err(PdfError::EngineDisabled)
    }
    pub fn annotate_ink(_: &AnnotInkRequest) -> Result<(), PdfError> {
        Err(PdfError::EngineDisabled)
    }
    pub fn insert_text(_: &InsertTextRequest) -> Result<(), PdfError> {
        Err(PdfError::EngineDisabled)
    }
    pub fn insert_image(_: &InsertImageRequest) -> Result<(), PdfError> {
        Err(PdfError::EngineDisabled)
    }
    pub fn insert_blank_page(_: &InsertBlankPageRequest) -> Result<u32, PdfError> {
        Err(PdfError::EngineDisabled)
    }
    pub fn evict_doc() {}
    pub fn render_page_to_png_file(_: &str, _: u32, _: f32, _: &std::path::Path) -> Result<(), PdfError> {
        Err(PdfError::EngineDisabled)
    }
    pub fn has_text(_: &str, _: u32) -> Result<bool, PdfError> {
        Err(PdfError::EngineDisabled)
    }
    pub fn load_page(_: &LoadPageRequest) -> Result<LoadPageResult, PdfError> {
        Err(PdfError::EngineDisabled)
    }
}

#[cfg(not(feature = "pdf-engine"))]
pub use stubs::*;

#[cfg(all(test, feature = "pdf-engine"))]
mod tests {
    use super::engine::*;
    use mupdf::{Colorspace, ImageFormat, Matrix, Pixmap, Size};
    use mupdf::pdf::PdfDocument;

    /// The whole UI works in page space (top-left origin, y down) — the same
    /// coords every overlay (text, notes, highlight, ink) uses. insert_image
    /// must place the image where the user clicked, not mirrored toward the
    /// bottom of the page (raw PDF user-space coords). Regression test for
    /// the misplaced-signature bug.
    #[test]
    fn insert_image_places_at_page_space_position() {
        let dir = std::env::temp_dir()
            .join(format!("scriptura-insert-image-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let doc_path = dir.join("doc.pdf");
        let out_path = dir.join("out.pdf");
        let img_path = dir.join("red.png");

        // Solid red 8x8 PNG, built with MuPDF itself.
        {
            let cs = Colorspace::device_rgb();
            let mut pm = Pixmap::new(&cs, 0, 0, 8, 8, false).unwrap();
            let n = pm.n() as usize;
            let stride = pm.stride() as usize;
            let buf = pm.samples_mut();
            for row in 0..8usize {
                for col in 0..8usize {
                    let i = row * stride + col * n;
                    buf[i] = 255; // R
                    if n > 2 {
                        buf[i + 1] = 0; // G
                        buf[i + 2] = 0; // B
                    }
                }
            }
            pm.save_as(img_path.to_str().unwrap(), ImageFormat::PNG).unwrap();
        }

        // Blank US Letter page (612 x 792).
        {
            let mut doc = PdfDocument::new();
            let _page = doc.new_page(Size::new(612.0, 792.0)).unwrap();
            doc.save(doc_path.to_str().unwrap()).unwrap();
        }

        // Insert a 100x100 red block at page-space (50, 50) — near the TOP-left.
        insert_image(&super::InsertImageRequest {
            path: doc_path.to_str().unwrap().into(),
            page: 0,
            image_path: img_path.to_str().unwrap().into(),
            x: 50.0,
            y: 50.0,
            width: Some(100.0),
            height: Some(100.0),
            out_path: out_path.to_str().unwrap().into(),
        })
        .unwrap();

        // Render 1:1 and inspect pixels.
        let doc = PdfDocument::open(out_path.to_str().unwrap()).unwrap();
        let page = doc.load_page(0).unwrap();
        let pm = page
            .to_pixmap(
                &Matrix::new_scale(1.0, 1.0),
                &Colorspace::device_rgb(),
                false,
                true,
            )
            .unwrap();
        let h = pm.height() as i32;
        let stride = pm.stride() as usize;
        let n = pm.n() as usize;
        let samples = pm.samples();
        let px = |x: i32, y: i32| -> (u8, u8, u8) {
            let i = y as usize * stride + x as usize * n;
            (samples[i], samples[i + 1], samples[i + 2])
        };
        let is_red = |c: (u8, u8, u8)| c.0 > 200 && c.1 < 60 && c.2 < 60;

        // Inside the requested block (top-left area) must be red.
        assert!(
            is_red(px(100, 100)),
            "image not at page-space (50,50)-(150,150): pixel (100,100) = {:?}",
            px(100, 100)
        );
        // The mirrored position (same x, near the BOTTOM) must NOT be red.
        assert!(
            !is_red(px(100, h - 100)),
            "image mirrored toward the bottom: pixel (100,{}) = {:?}",
            h - 100,
            px(100, h - 100)
        );

        std::fs::remove_dir_all(&dir).ok();
    }
}
