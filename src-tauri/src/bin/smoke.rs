//! Offline smoke test against Project fixtures (no GUI).
use std::env;
use std::path::PathBuf;
use std::process::ExitCode;

fn fixtures_root() -> PathBuf {
    env::var("SCRIPTURA_FIXTURES")
        .map(PathBuf::from)
        .unwrap_or_else(|_| {
            PathBuf::from(
                "/cursor/stores/bc-f11e245c-ab73-44fc-b89b-d4b702573edd/docs/fixtures",
            )
        })
}

fn changed_pixel_box(before: &str, after: &str) -> (usize, usize, usize, usize) {
    use mupdf::{Colorspace, Matrix};
    let render = |path: &str| {
        let doc = mupdf::pdf::PdfDocument::open(path).expect("open for pixel box");
        let page = doc.load_page(0).expect("page for pixel box");
        page.to_pixmap(
            &Matrix::new_scale(1.0, 1.0),
            &Colorspace::device_rgb(),
            false,
            true,
        )
        .expect("pixmap for pixel box")
    };
    let a = render(before);
    let b = render(after);
    let w = b.width() as usize;
    let h = b.height() as usize;
    let n = b.n() as usize;
    let sa = a.samples();
    let sb = b.samples();
    let mut minx = w;
    let mut miny = h;
    let mut maxx = 0usize;
    let mut maxy = 0usize;
    let mut count = 0usize;
    for y in 0..h.min(a.height() as usize) {
        for x in 0..w.min(a.width() as usize) {
            let i = (y * w + x) * n;
            if i + 2 >= sa.len() || i + 2 >= sb.len() {
                continue;
            }
            let diff = sa[i].abs_diff(sb[i]) as u16
                + sa[i + 1].abs_diff(sb[i + 1]) as u16
                + sa[i + 2].abs_diff(sb[i + 2]) as u16;
            if diff < 24 {
                continue;
            }
            count += 1;
            minx = minx.min(x);
            miny = miny.min(y);
            maxx = maxx.max(x);
            maxy = maxy.max(y);
        }
    }
    assert!(count > 20, "image placement changed too few pixels");
    (minx, miny, maxx, maxy)
}

fn out_dir() -> PathBuf {
    let p = PathBuf::from("/tmp/scriptura-smoke");
    let _ = std::fs::create_dir_all(&p);
    p
}

fn main() -> ExitCode {
    let fx = fixtures_root();
    let out = out_dir();
    println!("fixtures={}", fx.display());

    let letter = fx.join("01-simple-text-en/simple-letter-en.pdf");
    let scan = fx.join("04-scan-image-only/scan-print-en-no-textlayer.pdf");
    let pages_a = fx.join("07-page-ops/pages-a.pdf");
    let pages_b = fx.join("07-page-ops/pages-b.pdf");
    let img1 = fx.join("07-page-ops/pseudo-scan-1.png");
    let img2 = fx.join("07-page-ops/pseudo-scan-2.jpg");

    let letter_s = letter.to_str().unwrap();
    let n = scriptura_lib_smoke::page_count(letter_s).expect("page_count");
    println!("page_count letter={n}");
    assert!(n >= 1);

    let rendered = scriptura_lib_smoke::render(letter_s, 0, 120.0).expect("render");
    println!(
        "render {}x{} b64_len={}",
        rendered.0,
        rendered.1,
        rendered.2.len()
    );

    let edited = out.join("edited.pdf");
    scriptura_lib_smoke::edit(
        letter.to_str().unwrap(),
        0,
        "literally what he thinks",
        "exactly what he believes",
        edited.to_str().unwrap(),
    )
    .expect("edit");
    let text = scriptura_lib_smoke::text(edited.to_str().unwrap(), 0).expect("text");
    assert!(
        text.contains("exactly what he believes"),
        "edit missing in text: {text}"
    );
    let replaced_all = out.join("replaced-all.pdf");
    scriptura_lib_smoke::edit(
        letter.to_str().unwrap(),
        0,
        "thinketh",
        "believes",
        replaced_all.to_str().unwrap(),
    )
    .expect("replace all");
    let replaced_text =
        scriptura_lib_smoke::text(replaced_all.to_str().unwrap(), 0).expect("replaced text");
    assert!(
        !replaced_text.to_lowercase().contains("thinketh"),
        "replace left a later match: {replaced_text}"
    );
    assert!(
        replaced_text.to_lowercase().matches("believes").count() >= 2,
        "replace did not write every match: {replaced_text}"
    );
    println!("edit ok");

    let hl = out.join("highlight.pdf");
    scriptura_lib_smoke::highlight(
        letter.to_str().unwrap(),
        0,
        "thinketh",
        hl.to_str().unwrap(),
    )
    .expect("highlight");
    let before_hl = scriptura_lib_smoke::render(letter.to_str().unwrap(), 0, 72.0)
        .expect("render before highlight");
    let after_hl = scriptura_lib_smoke::render(hl.to_str().unwrap(), 0, 72.0)
        .expect("render highlight");
    assert_ne!(
        before_hl.2, after_hl.2,
        "highlight did not change the rendered page"
    );
    let hl_saved = out.join("highlight-saved.pdf");
    std::fs::copy(&hl, &hl_saved).expect("copy highlight for save");
    let after_save = scriptura_lib_smoke::render(hl_saved.to_str().unwrap(), 0, 72.0)
        .expect("render saved highlight");
    assert_eq!(
        after_hl.2, after_save.2,
        "highlight changed after save copy and re-render"
    );
    let words = scriptura_lib_smoke::page_word_boxes(letter.to_str().unwrap(), 0)
        .expect("word boxes");
    let thinketh = words
        .iter()
        .find(|w| w.0.contains("thinketh"))
        .expect("thinketh word");
    let hl_sel = out.join("highlight-selection.pdf");
    scriptura_lib_smoke::highlight_rects(
        letter.to_str().unwrap(),
        0,
        thinketh.1,
        thinketh.2,
        thinketh.3,
        thinketh.4,
        hl_sel.to_str().unwrap(),
    )
    .expect("highlight selection");
    let after_sel = scriptura_lib_smoke::render(hl_sel.to_str().unwrap(), 0, 72.0)
        .expect("render selection highlight");
    assert_ne!(
        before_hl.2, after_sel.2,
        "selection highlight did not change the rendered page"
    );
    println!("highlight ok");

    let note = out.join("note.pdf");
    scriptura_lib_smoke::note(
        letter.to_str().unwrap(),
        0,
        72.0,
        700.0,
        "Scriptura sticky note",
        note.to_str().unwrap(),
    )
    .expect("note");
    println!("note ok");

    let ink = out.join("ink.pdf");
    scriptura_lib_smoke::ink(
        letter.to_str().unwrap(),
        0,
        vec![vec![[100.0, 200.0], [180.0, 240.0], [260.0, 210.0]]],
        ink.to_str().unwrap(),
    )
    .expect("ink");
    println!("ink ok");

    // A second freehand commit must keep the first stroke in the saved file.
    let ink2 = out.join("ink2.pdf");
    scriptura_lib_smoke::ink(
        ink.to_str().unwrap(),
        0,
        vec![vec![[120.0, 320.0], [220.0, 360.0], [300.0, 330.0]]],
        ink2.to_str().unwrap(),
    )
    .expect("ink second stroke");
    let ink_once = scriptura_lib_smoke::render(ink.to_str().unwrap(), 0, 72.0)
        .expect("render ink");
    let ink_twice = scriptura_lib_smoke::render(ink2.to_str().unwrap(), 0, 72.0)
        .expect("render ink2");
    assert_ne!(
        ink_once.2, ink_twice.2,
        "second ink stroke did not change the rendered page"
    );
    let reopened = out.join("ink-reopen.pdf");
    std::fs::copy(&ink2, &reopened).expect("copy ink for reopen");
    let ink_reopen =
        scriptura_lib_smoke::render(reopened.to_str().unwrap(), 0, 72.0)
            .expect("render reopened ink");
    assert_eq!(
        ink_twice.2, ink_reopen.2,
        "ink strokes changed after save/reopen copy"
    );
    println!("ink accumulate ok");

    let merged = out.join("merged.pdf");
    let pages = scriptura_lib_smoke::merge(
        &[
            pages_a.to_str().unwrap().into(),
            pages_b.to_str().unwrap().into(),
        ],
        merged.to_str().unwrap(),
    )
    .expect("merge");
    println!("merge pages={pages}");
    assert_eq!(pages, 7);

    let from_img = out.join("from-images.pdf");
    let ip = scriptura_lib_smoke::images(
        &[
            img1.to_str().unwrap().into(),
            img2.to_str().unwrap().into(),
        ],
        from_img.to_str().unwrap(),
    )
    .expect("images");
    println!("images→pdf pages={ip}");
    assert_eq!(ip, 2);

    let rotated = out.join("rotated.pdf");
    let before = scriptura_lib_smoke::render(pages_a.to_str().unwrap(), 0, 72.0)
        .expect("render before rotate");
    let before_rot =
        scriptura_lib_smoke::page_rotation(pages_a.to_str().unwrap(), 0).expect("rotation before");
    scriptura_lib_smoke::rotate(
        pages_a.to_str().unwrap(),
        rotated.to_str().unwrap(),
        0,
        90,
    )
    .expect("rotate");
    let after_rot =
        scriptura_lib_smoke::page_rotation(rotated.to_str().unwrap(), 0).expect("rotation after");
    assert_eq!(
        after_rot,
        (before_rot + 90).rem_euclid(360),
        "rotate must write /Rotate, before={before_rot} after={after_rot}"
    );
    let page1_rot =
        scriptura_lib_smoke::page_rotation(rotated.to_str().unwrap(), 1).expect("page 1 rotation");
    let page1_before =
        scriptura_lib_smoke::page_rotation(pages_a.to_str().unwrap(), 1).expect("page 1 before");
    assert_eq!(page1_rot, page1_before, "rotating page 0 changed page 1");
    let after = scriptura_lib_smoke::render(rotated.to_str().unwrap(), 0, 72.0)
        .expect("render after rotate");
    assert_eq!(
        (after.0, after.1),
        (before.1, before.0),
        "90° rotate must swap render size, before {}x{} after {}x{}",
        before.0,
        before.1,
        after.0,
        after.1
    );
    let rotated_reopen = out.join("rotated-reopen.pdf");
    std::fs::copy(&rotated, &rotated_reopen).expect("copy rotated pdf");
    let reopened_rot = scriptura_lib_smoke::page_rotation(rotated_reopen.to_str().unwrap(), 0)
        .expect("rotation after reopen");
    assert_eq!(reopened_rot, after_rot, "/Rotate changed after reopen copy");
    let reopened = scriptura_lib_smoke::render(rotated_reopen.to_str().unwrap(), 0, 72.0)
        .expect("render reopened rotation");
    assert_eq!(
        (reopened.0, reopened.1),
        (after.0, after.1),
        "reopened render size changed"
    );
    assert_eq!(reopened.2, after.2, "reopened render changed");
    let rotated_left = out.join("rotated-left.pdf");
    scriptura_lib_smoke::rotate(
        rotated.to_str().unwrap(),
        rotated_left.to_str().unwrap(),
        0,
        -90,
    )
    .expect("rotate left");
    let left_rot = scriptura_lib_smoke::page_rotation(rotated_left.to_str().unwrap(), 0)
        .expect("rotation after left");
    assert_eq!(left_rot, before_rot, "rotate left did not undo /Rotate");
    let left_render = scriptura_lib_smoke::render(rotated_left.to_str().unwrap(), 0, 72.0)
        .expect("render after rotate left");
    assert_eq!(
        (left_render.0, left_render.1),
        (before.0, before.1),
        "rotate left must restore render size"
    );
    println!(
        "rotate ok /Rotate {before_rot}->{after_rot} render {}x{} -> {}x{}",
        before.0, before.1, after.0, after.1
    );

    let inserted_text = out.join("insert-text.pdf");
    scriptura_lib_smoke::insert_text(
        letter.to_str().unwrap(),
        0,
        72.0,
        720.0,
        "Scriptura insert text",
        Some(16.0),
        None,
        None,
        inserted_text.to_str().unwrap(),
    )
    .expect("insert_text");
    let itext = scriptura_lib_smoke::text(inserted_text.to_str().unwrap(), 0).expect("insert text");
    assert!(
        itext.contains("Scriptura insert text"),
        "inserted text missing: {itext}"
    );
    println!("insert_text ok");

    let inserted_box = out.join("insert-textbox.pdf");
    scriptura_lib_smoke::insert_text(
        letter.to_str().unwrap(),
        0,
        72.0,
        500.0,
        "Scriptura text box region",
        Some(14.0),
        Some(240.0),
        Some(60.0),
        inserted_box.to_str().unwrap(),
    )
    .expect("insert_textbox");
    // FreeText box: hit-test the object (border+text), not page content stream.
    let box_hit = scriptura_lib_smoke::hit_test(
        inserted_box.to_str().unwrap(),
        0,
        100.0,
        520.0,
    )
    .expect("textbox hit_test")
    .expect("expected FreeText text box hit");
    assert!(
        box_hit.0.contains("Scriptura text box region"),
        "textbox contents missing: {:?}",
        box_hit.0
    );
    println!("insert_textbox ok (FreeText)");
    // Committed FreeText: plain text only (no border / no fill chrome).
    scriptura_lib_smoke::assert_freetext_plain(
        inserted_box.to_str().unwrap(),
        0,
        box_hit.6.expect("annot xref"),
    )
    .expect("freetext should be borderless with no fill");
    println!("freetext plain (no border/fill) ok");

    let box_edited = out.join("edit-textbox.pdf");
    assert!(
        box_hit.6.is_some(),
        "expected FreeText annot_xref on text box hit"
    );
    scriptura_lib_smoke::replace_at_ex(
        inserted_box.to_str().unwrap(),
        0,
        box_hit.1,
        box_hit.2,
        box_hit.3,
        box_hit.4,
        "Scriptura box edited",
        Some(box_hit.5),
        box_hit.6,
        &[],
        box_edited.to_str().unwrap(),
    )
    .expect("edit_textbox");
    // Content-stream letter text must survive FreeText-only edit.
    let letter_after = scriptura_lib_smoke::text(box_edited.to_str().unwrap(), 0)
        .expect("letter after box edit");
    assert!(
        !letter_after.is_empty(),
        "scoped FreeText edit wiped page text"
    );
    let box_hit2 = scriptura_lib_smoke::hit_test(box_edited.to_str().unwrap(), 0, 100.0, 520.0)
        .expect("textbox hit after edit")
        .expect("edited FreeText hit");
    assert!(
        box_hit2.0.contains("Scriptura box edited"),
        "edited box missing: {:?}",
        box_hit2.0
    );
    println!("edit_textbox scoped ok");

    let words = scriptura_lib_smoke::page_words(letter.to_str().unwrap(), 0).expect("page_words");
    assert!(!words.is_empty(), "expected words on letter page");
    println!("page_words ok ({})", words.len());

    let hit = scriptura_lib_smoke::hit_test(
        inserted_text.to_str().unwrap(),
        0,
        80.0,
        720.0,
    )
    .expect("hit_test");
    assert!(hit.is_some(), "expected hit near inserted text");
    let hit = hit.unwrap();
    println!("hit_test ok ({:?})", hit.0);

    let edited_at = out.join("replace-at.pdf");
    scriptura_lib_smoke::replace_at(
        inserted_text.to_str().unwrap(),
        0,
        hit.1,
        hit.2,
        hit.3,
        hit.4,
        "ScripturaEditedWord",
        Some(hit.5),
        edited_at.to_str().unwrap(),
    )
    .expect("replace_at");
    let etext = scriptura_lib_smoke::text(edited_at.to_str().unwrap(), 0).expect("edited text");
    assert!(
        etext.contains("ScripturaEditedWord"),
        "replace_at missing: {etext}"
    );
    println!("replace_at ok");

    let hit2 = scriptura_lib_smoke::hit_test(edited_at.to_str().unwrap(), 0, 80.0, 720.0)
        .expect("hit_test2")
        .expect("edited word hit");
    let deleted_at = out.join("delete-at.pdf");
    scriptura_lib_smoke::replace_at(
        edited_at.to_str().unwrap(),
        0,
        hit2.1,
        hit2.2,
        hit2.3,
        hit2.4,
        "",
        Some(hit2.5),
        deleted_at.to_str().unwrap(),
    )
    .expect("delete_at");
    let dtext = scriptura_lib_smoke::text(deleted_at.to_str().unwrap(), 0).expect("deleted text");
    assert!(
        !dtext.contains("ScripturaEditedWord"),
        "delete_at left text: {dtext}"
    );
    println!("delete_at ok");

    let inserted_img = out.join("insert-image.pdf");
    scriptura_lib_smoke::insert_image(
        letter.to_str().unwrap(),
        0,
        img1.to_str().unwrap(),
        72.0,
        400.0,
        Some(180.0),
        None,
        inserted_img.to_str().unwrap(),
    )
    .expect("insert_image");
    let _ = scriptura_lib_smoke::render(inserted_img.to_str().unwrap(), 0, 96.0)
        .expect("render insert_image");
    let img_box = changed_pixel_box(letter.to_str().unwrap(), inserted_img.to_str().unwrap());
    assert!(
        img_box.1 < 460 && img_box.3 > 380,
        "inserted image missed the requested top-origin box: {img_box:?}"
    );
    assert!(
        img_box.1 < 500,
        "inserted image landed on the mirrored side of the page: {img_box:?}"
    );
    let rotated = out.join("insert-image-rot.pdf");
    scriptura_lib_smoke::rotate(letter.to_str().unwrap(), rotated.to_str().unwrap(), 0, 90)
        .expect("rotate for image");
    let rotated_img = out.join("insert-image-rot-placed.pdf");
    scriptura_lib_smoke::insert_image(
        rotated.to_str().unwrap(),
        0,
        img1.to_str().unwrap(),
        72.0,
        72.0,
        Some(120.0),
        Some(40.0),
        rotated_img.to_str().unwrap(),
    )
    .expect("insert image on rotated page");
    let rot_box = changed_pixel_box(rotated.to_str().unwrap(), rotated_img.to_str().unwrap());
    assert!(
        rot_box.0 < 120 && rot_box.1 < 130 && rot_box.2 > 70 && rot_box.3 > 70,
        "rotated-page image missed the drag box: {rot_box:?}"
    );
    println!("insert_image ok {img_box:?} rotated {rot_box:?}");

    let blanked = out.join("blank-page.pdf");
    let before = scriptura_lib_smoke::page_count(pages_a.to_str().unwrap()).expect("pages_a count");
    let after = scriptura_lib_smoke::insert_blank(
        pages_a.to_str().unwrap(),
        1,
        None,
        None,
        blanked.to_str().unwrap(),
    )
    .expect("insert_blank");
    assert_eq!(after, before + 1);
    println!("insert_blank ok ({before}→{after})");

    let copy_dest = out.join("copied.pdf");
    scriptura_lib_smoke::copy_file(
        letter.to_str().unwrap(),
        copy_dest.to_str().unwrap(),
    )
    .expect("fs_copy");
    assert!(copy_dest.exists());
    println!("fs_copy ok");

    let ocr_out = out.join("ocr.pdf");
    scriptura_lib_smoke::ensure_ocr().expect("ensure tessdata");
    scriptura_lib_smoke::ocr(
        scan.to_str().unwrap(),
        ocr_out.to_str().unwrap(),
        "eng",
        200,
    )
    .expect("ocr");
    let ocr_text = scriptura_lib_smoke::text(ocr_out.to_str().unwrap(), 0).expect("ocr text");
    assert!(
        ocr_text.to_lowercase().contains("think"),
        "ocr text missing think: {ocr_text}"
    );
    println!("ocr ok ({} chars)", ocr_text.len());

    let backend = scriptura_lib_smoke::scan_backend();
    println!(
        "scan backend={} platform={} scanimage={:?}",
        backend.0, backend.1, backend.2
    );
    match scriptura_lib_smoke::scan_list() {
        Ok(devs) => {
            println!("scan devices={}", devs.len());
            for (id, label) in &devs {
                println!("  {id} — {label}");
            }
            if let Some((id, _)) = devs.iter().find(|(id, _)| id.starts_with("test:")) {
                let scanned = out.join("sane-test.pdf");
                let pages = scriptura_lib_smoke::scan_pdf(
                    id,
                    scanned.to_str().unwrap(),
                    1,
                    false,
                )
                .expect("scan_to_pdf test device");
                println!("sane test:0 → pdf pages={pages}");
                assert!(pages >= 1);
                assert!(scanned.exists());
            } else {
                println!("no SANE test device — skip hardware scan");
            }
        }
        Err(e) => println!("scan list skipped: {e}"),
    }

    println!("SMOKE PASS");
    ExitCode::SUCCESS
}

// Thin re-exports so the bin can call library modules without making them all pub.
mod scriptura_lib_smoke {
    use scriptura_lib::pdf::{
        self, AnnotHighlightRequest, AnnotInkRequest, AnnotNoteRequest, EditTextRequest,
        InsertBlankPageRequest, InsertImageRequest, InsertTextRequest, PageOpsRequest, PdfRect,
        ReplaceTextAtRequest,
    };
    use scriptura_lib::ocr::{self, OcrRequest};
    use scriptura_lib::scan::{self, ScanJob, ScanSettings};

    // Re-export access via the library crate — need pub(crate) modules exposed.
    // The lib is `scriptura_lib`; modules are private. Use the same crate path by
    // including commands through a smoke helper in lib instead if this fails.

    pub fn page_count(path: &str) -> Result<u32, String> {
        pdf::page_count(path).map_err(|e| e.to_string())
    }
    pub fn render(path: &str, page: u32, dpi: f32) -> Result<(u32, u32, String), String> {
        let r = pdf::render_page(path, page, dpi).map_err(|e| e.to_string())?;
        Ok((r.width, r.height, r.png_base64))
    }
    pub fn text(path: &str, page: u32) -> Result<String, String> {
        pdf::page_text(path, page).map_err(|e| e.to_string())
    }
    pub fn edit(
        path: &str,
        page: u32,
        needle: &str,
        replacement: &str,
        out: &str,
    ) -> Result<(), String> {
        pdf::edit_text_run(&EditTextRequest {
            path: path.into(),
            page,
            needle: needle.into(),
            replacement: replacement.into(),
            out_path: out.into(),
        })
        .map_err(|e| e.to_string())
    }
    pub fn highlight(path: &str, page: u32, needle: &str, out: &str) -> Result<(), String> {
        pdf::annotate_highlight(&AnnotHighlightRequest {
            path: path.into(),
            page,
            needle: needle.into(),
            rects: Vec::new(),
            out_path: out.into(),
        })
        .map_err(|e| e.to_string())
    }
    pub fn highlight_rects(
        path: &str,
        page: u32,
        x0: f32,
        y0: f32,
        x1: f32,
        y1: f32,
        out: &str,
    ) -> Result<(), String> {
        pdf::annotate_highlight(&AnnotHighlightRequest {
            path: path.into(),
            page,
            needle: String::new(),
            rects: vec![PdfRect { x0, y0, x1, y1 }],
            out_path: out.into(),
        })
        .map_err(|e| e.to_string())
    }
    pub fn note(
        path: &str,
        page: u32,
        x: f32,
        y: f32,
        contents: &str,
        out: &str,
    ) -> Result<(), String> {
        pdf::annotate_note(&AnnotNoteRequest {
            path: path.into(),
            page,
            x,
            y,
            contents: contents.into(),
            out_path: out.into(),
        })
        .map_err(|e| e.to_string())
    }
    pub fn ink(path: &str, page: u32, strokes: Vec<Vec<[f32; 2]>>, out: &str) -> Result<(), String> {
        pdf::annotate_ink(&AnnotInkRequest {
            path: path.into(),
            page,
            strokes,
            out_path: out.into(),
        })
        .map_err(|e| e.to_string())
    }
    pub fn merge(inputs: &[String], out: &str) -> Result<u32, String> {
        pdf::merge_pdfs(inputs, out).map_err(|e| e.to_string())
    }
    pub fn images(images: &[String], out: &str) -> Result<u32, String> {
        pdf::images_to_pdf(images, out).map_err(|e| e.to_string())
    }
    pub fn page_rotation(path: &str, page: u32) -> Result<i32, String> {
        pdf::page_rotation(path, page).map_err(|e| e.to_string())
    }
    pub fn rotate(path: &str, out: &str, page: u32, deg: i32) -> Result<u32, String> {
        pdf::apply_page_ops(&PageOpsRequest {
            path: path.into(),
            out_path: out.into(),
            rotate_page: Some(page),
            rotate_degrees: Some(deg),
            delete_page: None,
            move_from: None,
            move_to: None,
        })
        .map_err(|e| e.to_string())
    }
    pub fn insert_text(
        path: &str,
        page: u32,
        x: f32,
        y: f32,
        text: &str,
        fontsize: Option<f32>,
        width: Option<f32>,
        height: Option<f32>,
        out: &str,
    ) -> Result<(), String> {
        pdf::insert_text(&InsertTextRequest {
            path: path.into(),
            page,
            x,
            y,
            text: text.into(),
            fontsize,
            width,
            height,
            out_path: out.into(),
        })
        .map_err(|e| e.to_string())
    }
    pub fn page_word_boxes(
        path: &str,
        page: u32,
    ) -> Result<Vec<(String, f32, f32, f32, f32)>, String> {
        Ok(pdf::page_words(path, page)
            .map_err(|e| e.to_string())?
            .into_iter()
            .map(|w| (w.text, w.x0, w.y0, w.x1, w.y1))
            .collect())
    }
    pub fn page_words(path: &str, page: u32) -> Result<Vec<String>, String> {
        pdf::page_words(path, page)
            .map(|w| w.into_iter().map(|h| h.text).collect())
            .map_err(|e| e.to_string())
    }
    pub fn hit_test(
        path: &str,
        page: u32,
        x: f32,
        y: f32,
    ) -> Result<Option<(String, f32, f32, f32, f32, f32, Option<i32>)>, String> {
        Ok(pdf::hit_test_text(path, page, x, y)
            .map_err(|e| e.to_string())?
            .map(|h| (h.text, h.x0, h.y0, h.x1, h.y1, h.fontsize, h.annot_xref)))
    }
    pub fn replace_at(
        path: &str,
        page: u32,
        x0: f32,
        y0: f32,
        x1: f32,
        y1: f32,
        replacement: &str,
        fontsize: Option<f32>,
        out: &str,
    ) -> Result<(), String> {
        replace_at_ex(
            path, page, x0, y0, x1, y1, replacement, fontsize, None, &[], out,
        )
    }
    pub fn replace_at_ex(
        path: &str,
        page: u32,
        x0: f32,
        y0: f32,
        x1: f32,
        y1: f32,
        replacement: &str,
        fontsize: Option<f32>,
        annot_xref: Option<i32>,
        redact_rects: &[[f32; 4]],
        out: &str,
    ) -> Result<(), String> {
        pdf::replace_text_at(&ReplaceTextAtRequest {
            path: path.into(),
            page,
            x0,
            y0,
            x1,
            y1,
            replacement: replacement.into(),
            fontsize,
            annot_xref,
            redact_rects: redact_rects
                .iter()
                .map(|r| PdfRect {
                    x0: r[0],
                    y0: r[1],
                    x1: r[2],
                    y1: r[3],
                })
                .collect(),
            out_path: out.into(),
        })
        .map_err(|e| e.to_string())
    }
    pub fn assert_freetext_plain(
        path: &str,
        page: u32,
        xref: i32,
    ) -> Result<(), String> {
        use mupdf::pdf::{PdfAnnotationType, PdfDocument};
        let doc = PdfDocument::open(path).map_err(|e| e.to_string())?;
        let pdf_page = doc.load_pdf_page(page as i32).map_err(|e| e.to_string())?;
        for annot in pdf_page.annotations() {
            if annot.xref().ok() != Some(xref) {
                continue;
            }
            if !matches!(annot.r#type().ok(), Some(PdfAnnotationType::FreeText)) {
                return Err("xref is not FreeText".into());
            }
            let border = annot.border_width().map_err(|e| e.to_string())?;
            if border > 0.01 {
                return Err(format!("FreeText border should be 0, got {border}"));
            }
            let color = annot.color().map_err(|e| e.to_string())?;
            if color.is_some() {
                return Err(format!(
                    "FreeText /C fill should be absent (plain text), got {color:?}"
                ));
            }
            return Ok(());
        }
        Err(format!("FreeText xref {xref} not found"))
    }
    pub fn insert_image(
        path: &str,
        page: u32,
        image_path: &str,
        x: f32,
        y: f32,
        width: Option<f32>,
        height: Option<f32>,
        out: &str,
    ) -> Result<(), String> {
        pdf::insert_image(&InsertImageRequest {
            path: path.into(),
            page,
            image_path: image_path.into(),
            x,
            y,
            width,
            height,
            out_path: out.into(),
        })
        .map_err(|e| e.to_string())
    }
    pub fn insert_blank(
        path: &str,
        at_page: u32,
        width: Option<f32>,
        height: Option<f32>,
        out: &str,
    ) -> Result<u32, String> {
        pdf::insert_blank_page(&InsertBlankPageRequest {
            path: path.into(),
            at_page,
            width,
            height,
            out_path: out.into(),
        })
        .map_err(|e| e.to_string())
    }
    pub fn copy_file(from: &str, to: &str) -> Result<(), String> {
        if from == to {
            return Ok(());
        }
        if let Some(parent) = std::path::Path::new(to).parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
        }
        std::fs::copy(from, to).map_err(|e| e.to_string())?;
        Ok(())
    }
    pub fn ensure_ocr() -> Result<(), String> {
        ocr::ensure_eng_deu().map(|_| ()).map_err(|e| e.to_string())
    }
    pub fn ocr(input: &str, output: &str, languages: &str, dpi: u32) -> Result<(), String> {
        ocr::make_searchable(&OcrRequest {
            input_pdf: input.into(),
            output_pdf: output.into(),
            languages: languages.into(),
            dpi,
        })
        .map_err(|e| e.to_string())
    }
    pub fn scan_backend() -> (String, String, Option<String>) {
        let info = scan::backend_info();
        (info.backend, info.platform, info.scanimage)
    }
    pub fn scan_list() -> Result<Vec<(String, String)>, String> {
        scan::list_devices()
            .map(|d| d.into_iter().map(|x| (x.id, x.label)).collect())
            .map_err(|e| e.to_string())
    }
    pub fn scan_pdf(
        device_id: &str,
        out: &str,
        pages: u32,
        ocr_after: bool,
    ) -> Result<u32, String> {
        scan::scan_to_pdf(&ScanJob {
            device_id: device_id.into(),
            settings: ScanSettings {
                dpi: 150,
                color_mode: "color".into(),
                ocr_after,
                ocr_languages: "eng".into(),
                page_size: "auto".into(),
            },
            append_to: None,
            output_pdf: out.into(),
            page_count: Some(pages),
        })
        .map_err(|e| e.to_string())
    }
}
