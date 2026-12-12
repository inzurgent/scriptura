//! PDF engine — MuPDF (AGPL).

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageRender {
    pub page: u32,
    pub width: u32,
    pub height: u32,
    pub png_base64: String,
    /// Local PNG path when the preview is written to disk for the webview.
    #[serde(default)]
    pub png_path: Option<String>,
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
    /// Word or selection boxes in page display coordinates (origin top-left, y down).
    /// When present, these are highlighted instead of searching `needle`.
    #[serde(default)]
    pub rects: Vec<PdfRect>,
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
        AnnotationFlags, InsertImageOptions, InsertPdfOptions, PageImageSource, PdfAnnotationType,
        PdfDocument, PdfPage,
    };
    use mupdf::shape::{Shape, TextOptions};
    use mupdf::text_page::TextBlockContent;
    use mupdf::{
        Colorspace, Image, ImageFormat, Matrix, Point, Quad, Rect, Size, TextExtractOptions,
        TextPageFlags,
    };
    use std::path::Path;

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
        let doc = PdfDocument::open(path).map_err(map_err)?;
        let n = doc.page_count().map_err(map_err)?;
        Ok(n as u32)
    }

    pub fn page_text(path: &str, page: u32) -> Result<String, PdfError> {
        let doc = PdfDocument::open(path).map_err(map_err)?;
        let p = doc.load_page(page as i32).map_err(map_err)?;
        p.text(TextExtractOptions::default()).map_err(map_err)
    }

    pub fn search_page(path: &str, page: u32, needle: &str) -> Result<Vec<SearchHit>, PdfError> {
        if needle.is_empty() {
            return Ok(Vec::new());
        }
        let doc = PdfDocument::open(path).map_err(map_err)?;
        let p = doc.load_page(page as i32).map_err(map_err)?;
        let hits = p.search(needle, 256).map_err(map_err)?;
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
    }

    fn render_page_png(path: &str, page: u32, dpi: f32) -> Result<(u32, u32, Vec<u8>), PdfError> {
        let doc = PdfDocument::open(path).map_err(map_err)?;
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
        Ok((pixmap.width(), pixmap.height(), png))
    }

    pub fn render_page(path: &str, page: u32, dpi: f32) -> Result<PageRender, PdfError> {
        let (width, height, png) = render_page_png(path, page, dpi)?;
        Ok(PageRender {
            page,
            width,
            height,
            png_base64: B64.encode(png),
            png_path: None,
        })
    }

    /// Render a page and write the PNG to `out_png` so the UI can load it as a file.
    pub fn render_page_preview(
        path: &str,
        page: u32,
        dpi: f32,
        out_png: &Path,
    ) -> Result<PageRender, PdfError> {
        let (width, height, png) = render_page_png(path, page, dpi)?;
        if let Some(parent) = out_png.parent() {
            std::fs::create_dir_all(parent).map_err(map_err)?;
        }
        std::fs::write(out_png, &png).map_err(map_err)?;
        Ok(PageRender {
            page,
            width,
            height,
            png_base64: String::new(),
            png_path: Some(out_png.to_string_lossy().into_owned()),
        })
    }

    pub fn edit_text_run(req: &EditTextRequest) -> Result<(), PdfError> {
        let needle = req.needle.trim();
        if needle.is_empty() {
            return Err(PdfError::Message("needle must not be empty".into()));
        }
        let mut doc = PdfDocument::open(&req.path).map_err(map_err)?;
        let page = doc.load_page(req.page as i32).map_err(map_err)?;
        let hits = page.search(needle, 256).map_err(map_err)?;
        if hits.is_empty() {
            return Err(PdfError::Message(format!(
                "text not found on page {}: {:?}",
                req.page, needle
            )));
        }
        let rects: Vec<Rect> = hits.iter().map(|q| Rect::from(q.clone())).collect();
        let fontsize = ((rects[0].y1 - rects[0].y0).abs() * 0.85).clamp(6.0, 72.0);
        replace_matches_in_doc(
            &mut doc,
            req.page,
            &rects,
            &req.replacement,
            fontsize,
            &req.out_path,
        )
    }

    /// Replace every match on the page, inserting the replacement at each match.
    fn replace_matches_in_doc(
        doc: &mut PdfDocument,
        page: u32,
        rects: &[Rect],
        replacement: &str,
        fontsize: f32,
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
        cleaned.sort_by(|a, b| {
            a.y0
                .partial_cmp(&b.y0)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then(
                    a.x0
                        .partial_cmp(&b.x0)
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
            let opts = TextOptions {
                fontsize,
                ..Default::default()
            };
            for r in &cleaned {
                let insert_at = Point::new(r.x0, r.y1 - 1.0);
                shape
                    .insert_text(insert_at, replacement, &opts)
                    .map_err(map_err)?;
            }
            shape.commit(doc, true).map_err(map_err)?;
        }

        ensure_parent(out_path)?;
        doc.save(out_path).map_err(map_err)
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
        let doc = PdfDocument::open(path).map_err(map_err)?;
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
    }

    fn hit_freetext_at(
        path: &str,
        page: u32,
        x: f32,
        y: f32,
    ) -> Result<Option<TextHit>, PdfError> {
        let doc = PdfDocument::open(path).map_err(map_err)?;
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

    pub fn page_rotation(path: &str, page: u32) -> Result<i32, PdfError> {
        let doc = PdfDocument::open(path).map_err(map_err)?;
        let p = doc.load_pdf_page(page as i32).map_err(map_err)?;
        Ok(p.rotation().unwrap_or(0).rem_euclid(360))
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

    fn style_highlight(annot: &mut mupdf::pdf::PdfAnnotation) -> Result<(), PdfError> {
        annot
            .set_color(AnnotationColor::Rgb {
                red: 1.0,
                green: 0.92,
                blue: 0.23,
            })
            .map_err(map_err)?;
        annot.set_opacity(0.45).map_err(map_err)?;
        annot
            .set_flags(AnnotationFlags::IS_PRINT)
            .map_err(map_err)?;
        annot.update().map_err(map_err)?;
        Ok(())
    }

    fn highlight_quad(x0: f32, y0: f32, x1: f32, y1: f32) -> Quad {
        let x0 = x0.min(x1);
        let y0 = y0.min(y1);
        let x1 = x0.max(x1);
        let y1 = y0.max(y1);
        Quad::new(
            Point::new(x0, y0),
            Point::new(x1, y0),
            Point::new(x0, y1),
            Point::new(x1, y1),
        )
    }

    pub fn annotate_highlight(req: &AnnotHighlightRequest) -> Result<(), PdfError> {
        let doc = PdfDocument::open(&req.path).map_err(map_err)?;
        let page = doc.load_page(req.page as i32).map_err(map_err)?;
        let mut quads: Vec<Quad> = Vec::new();
        if !req.rects.is_empty() {
            for r in &req.rects {
                if (r.x1 - r.x0).abs() < 0.4 || (r.y1 - r.y0).abs() < 0.4 {
                    continue;
                }
                quads.push(highlight_quad(r.x0, r.y0, r.x1, r.y1));
            }
        } else {
            let needle = req.needle.trim();
            if needle.is_empty() {
                return Err(PdfError::Message(
                    "highlight needs selected text or a find query".into(),
                ));
            }
            let hits = page.search(needle, 256).map_err(map_err)?;
            quads.extend(hits.iter().cloned());
        }
        if quads.is_empty() {
            return Err(PdfError::Message(format!(
                "highlight target not found: {:?}",
                req.needle
            )));
        }
        let mut pdf_page = PdfPage::try_from(page).map_err(map_err)?;
        for quad in quads {
            let mut annot = pdf_page
                .add_highlight_annotation(vec![quad])
                .map_err(map_err)?;
            style_highlight(&mut annot)?;
        }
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
        // UI coordinates are display space: origin top-left, y down.
        // PDF content streams use user space, so map through the page transform
        // and keep the image upright on the displayed page, including /Rotate.
        let ctm = page.ctm().map_err(map_err)?;
        let inv = ctm.invert().ok_or_else(|| {
            PdfError::Message("page transform cannot place an image".into())
        })?;
        let bl = inv.transform_xy(req.x, req.y + h);
        let br = inv.transform_xy(req.x + w, req.y + h);
        let tl = inv.transform_xy(req.x, req.y);
        let a = br.0 - bl.0;
        let b = br.1 - bl.1;
        let c = tl.0 - bl.0;
        let d = tl.1 - bl.1;
        let seed = Rect::new(
            bl.0.min(br.0).min(tl.0),
            bl.1.min(br.1).min(tl.1),
            bl.0.max(br.0).max(tl.0) + 0.01,
            bl.1.max(br.1).max(tl.1) + 0.01,
        );
        let placement = page
            .insert_image(
                &mut doc,
                seed,
                PageImageSource::Image(&image),
                InsertImageOptions::default(),
            )
            .map_err(map_err)?;
        rewrite_inserted_image_matrix(&page, placement.contents_xref, a, b, c, d, bl.0, bl.1)?;
        ensure_parent(&req.out_path)?;
        doc.save(&req.out_path).map_err(map_err)
    }

    fn rewrite_inserted_image_matrix(
        page: &PdfPage,
        contents_xref: i32,
        a: f32,
        b: f32,
        c: f32,
        d: f32,
        e: f32,
        f: f32,
    ) -> Result<(), PdfError> {
        let Some(contents) = page.contents().map_err(map_err)? else {
            return Err(PdfError::Message("inserted image has no content stream".into()));
        };
        let mut stream = None;
        if contents.is_array().map_err(map_err)? {
            let len = contents.len().map_err(map_err)?;
            for i in 0..len {
                let Some(item) = contents.get_array(i as i32).map_err(map_err)? else {
                    continue;
                };
                if item.as_indirect().ok() == Some(contents_xref) {
                    stream = Some(item);
                }
            }
        } else if contents.as_indirect().ok() == Some(contents_xref) {
            stream = Some(contents);
        }
        let Some(mut stream) = stream else {
            return Err(PdfError::Message(
                "inserted image content stream was not found".into(),
            ));
        };
        let bytes = stream.read_stream().map_err(map_err)?;
        let text = String::from_utf8_lossy(&bytes).into_owned();
        let Some(cm_at) = text.find(" cm\n") else {
            return Err(PdfError::Message(
                "inserted image matrix was not found".into(),
            ));
        };
        let line_start = text[..cm_at].rfind('\n').map(|i| i + 1).unwrap_or(0);
        let replacement = format!(
            "{} {} {} {} {} {} cm\n",
            fmt_pdf(a),
            fmt_pdf(b),
            fmt_pdf(c),
            fmt_pdf(d),
            fmt_pdf(e),
            fmt_pdf(f)
        );
        let mut next = String::new();
        next.push_str(&text[..line_start]);
        next.push_str(&replacement);
        next.push_str(&text[cm_at + " cm\n".len()..]);
        stream.write_stream_string(&next).map_err(map_err)?;
        Ok(())
    }

    fn fmt_pdf(n: f32) -> String {
        let s = format!("{n:.4}");
        s.trim_end_matches('0').trim_end_matches('.').to_string()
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
        let (_, _, bytes) = render_page_png(path, page, dpi)?;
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
    pub fn render_page_preview(
        _: &str,
        _: u32,
        _: f32,
        _: &std::path::Path,
    ) -> Result<PageRender, PdfError> {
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
}

#[cfg(not(feature = "pdf-engine"))]
pub use stubs::*;
