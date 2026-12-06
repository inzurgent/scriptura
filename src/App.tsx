import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { availableLocales, detectLocale, t, type Locale } from "./i18n";
import "./App.css";

type AppInfo = {
  name: string;
  version: string;
  license: string;
  pdfEngine: boolean;
  engines: {
    pdf: string;
    ocr: string;
    scan_linux: string;
    scan_windows: string;
  };
};

type PageRender = {
  page: number;
  width: number;
  height: number;
  pngBase64: string;
};

const FIXTURE_ROOT =
  "/cursor/stores/bc-f11e245c-ab73-44fc-b89b-d4b702573edd/docs/fixtures";

const FIXTURES = [
  { label: "1 · EN letter", path: `${FIXTURE_ROOT}/01-simple-text-en/simple-letter-en.pdf` },
  { label: "2 · Two-column", path: `${FIXTURE_ROOT}/02-hard-layout/two-column-en.pdf` },
  { label: "3 · DE Faust", path: `${FIXTURE_ROOT}/03-text-de/brief-de-umlauts.pdf` },
  { label: "4 · Scan EN", path: `${FIXTURE_ROOT}/04-scan-image-only/scan-print-en-no-textlayer.pdf` },
  { label: "5 · Bilingual OCR", path: `${FIXTURE_ROOT}/05-ocr-bilingual/scan-eng-deu.pdf` },
  { label: "6 · Annotate", path: `${FIXTURE_ROOT}/06-annotate/annotate-base-en.pdf` },
  { label: "7 · Pages A", path: `${FIXTURE_ROOT}/07-page-ops/pages-a.pdf` },
];

const WORK = "/tmp/scriptura-ui-work";

function App() {
  const [locale, setLocale] = useState<Locale>(detectLocale);
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [path, setPath] = useState("");
  const [page, setPage] = useState(0);
  const [pageCount, setPageCount] = useState(0);
  const [render, setRender] = useState<PageRender | null>(null);
  const [needle, setNeedle] = useState("literally what he thinks");
  const [replacement, setReplacement] = useState("exactly what he believes");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    invoke<AppInfo>("app_info").then(setInfo).catch(console.error);
  }, []);

  const refresh = useCallback(
    async (docPath: string, pageIndex: number) => {
      const count = await invoke<number>("pdf_page_count", { path: docPath });
      setPageCount(count);
      const safe = Math.min(pageIndex, Math.max(0, count - 1));
      setPage(safe);
      const img = await invoke<PageRender>("pdf_render_page", {
        path: docPath,
        page: safe,
        dpi: 144,
      });
      setRender(img);
    },
    [],
  );

  async function openPath(docPath: string) {
    setBusy(true);
    setStatus(t(locale, "working"));
    try {
      await invoke("ocr_ensure_packs").catch(() => undefined);
      setPath(docPath);
      await refresh(docPath, 0);
      setStatus(`${t(locale, "done")}: ${docPath}`);
    } catch (e) {
      setStatus(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function withWork(label: string, fn: () => Promise<void>) {
    setBusy(true);
    setStatus(`${t(locale, "working")} ${label}`);
    try {
      await fn();
      setStatus(`${t(locale, "done")}: ${label}`);
    } catch (e) {
      setStatus(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function applyEdit() {
    if (!path) return;
    const out = `${WORK}/edited.pdf`;
    await withWork("edit", async () => {
      await invoke("pdf_edit_text", {
        req: {
          path,
          page,
          needle,
          replacement,
          outPath: out,
        },
      });
      setPath(out);
      await refresh(out, page);
    });
  }

  async function doHighlight() {
    if (!path) return;
    const out = `${WORK}/highlight.pdf`;
    await withWork("highlight", async () => {
      await invoke("pdf_annotate_highlight", {
        req: { path, page, needle, outPath: out },
      });
      setPath(out);
      await refresh(out, page);
    });
  }

  async function doNote() {
    if (!path) return;
    const out = `${WORK}/note.pdf`;
    await withWork("note", async () => {
      await invoke("pdf_annotate_note", {
        req: {
          path,
          page,
          x: 72,
          y: 72,
          contents: "Scriptura note",
          outPath: out,
        },
      });
      setPath(out);
      await refresh(out, page);
    });
  }

  async function doInk() {
    if (!path) return;
    const out = `${WORK}/ink.pdf`;
    await withWork("ink", async () => {
      await invoke("pdf_annotate_ink", {
        req: {
          path,
          page,
          strokes: [
            [
              [120, 200],
              [200, 260],
              [280, 220],
              [360, 280],
            ],
          ],
          outPath: out,
        },
      });
      setPath(out);
      await refresh(out, page);
    });
  }

  async function doRotate() {
    if (!path) return;
    const out = `${WORK}/rotated.pdf`;
    await withWork("rotate", async () => {
      await invoke("pdf_page_ops", {
        req: {
          path,
          outPath: out,
          rotatePage: page,
          rotateDegrees: 90,
          deletePage: null,
          moveFrom: null,
          moveTo: null,
        },
      });
      setPath(out);
      await refresh(out, page);
    });
  }

  async function doDelete() {
    if (!path || pageCount < 2) return;
    const out = `${WORK}/deleted.pdf`;
    await withWork("delete", async () => {
      await invoke("pdf_page_ops", {
        req: {
          path,
          outPath: out,
          rotatePage: null,
          rotateDegrees: null,
          deletePage: page,
          moveFrom: null,
          moveTo: null,
        },
      });
      setPath(out);
      await refresh(out, 0);
    });
  }

  async function doOcr() {
    if (!path) return;
    const out = `${WORK}/ocr.pdf`;
    await withWork("ocr", async () => {
      await invoke("ocr_ensure_packs");
      await invoke("ocr_make_searchable", {
        req: {
          inputPdf: path,
          outputPdf: out,
          languages: "eng",
          dpi: 200,
        },
      });
      setPath(out);
      await refresh(out, 0);
    });
  }

  async function doImagesToPdf() {
    const out = `${WORK}/from-images.pdf`;
    await withWork("images", async () => {
      await invoke("pdf_images_to_pdf", {
        images: [
          `${FIXTURE_ROOT}/07-page-ops/pseudo-scan-1.png`,
          `${FIXTURE_ROOT}/07-page-ops/pseudo-scan-2.jpg`,
        ],
        outPath: out,
      });
      setPath(out);
      await refresh(out, 0);
    });
  }

  async function doMerge() {
    if (!path) return;
    const out = `${WORK}/merged.pdf`;
    await withWork("merge", async () => {
      await invoke("pdf_merge", {
        inputs: [path, `${FIXTURE_ROOT}/07-page-ops/pages-b.pdf`],
        outPath: out,
      });
      setPath(out);
      await refresh(out, 0);
    });
  }

  async function goPage(next: number) {
    if (!path) return;
    setBusy(true);
    try {
      await refresh(path, next);
    } catch (e) {
      setStatus(String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="layout">
      <aside className="sidebar">
        <p className="brand">{t(locale, "appName")}</p>
        <p className="tagline">{t(locale, "tagline")}</p>
        <p className="license">
          {info
            ? `${info.name} ${info.version} · ${t(locale, "aboutLicense")}`
            : t(locale, "aboutLicense")}
        </p>

        <label className="field">
          {t(locale, "language")}
          <select
            value={locale}
            onChange={(e) => setLocale(e.target.value as Locale)}
          >
            {availableLocales().map((code) => (
              <option key={code} value={code}>
                {code}
              </option>
            ))}
          </select>
        </label>

        <label className="field">
          {t(locale, "fixtures")}
          <select
            defaultValue=""
            disabled={busy}
            onChange={(e) => {
              if (e.target.value) openPath(e.target.value);
            }}
          >
            <option value="" disabled>
              —
            </option>
            {FIXTURES.map((f) => (
              <option key={f.path} value={f.path}>
                {f.label}
              </option>
            ))}
          </select>
        </label>

        <label className="field">
          Path
          <input
            value={path}
            onChange={(e) => setPath(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && path) openPath(path);
            }}
            placeholder="/path/to/file.pdf"
          />
        </label>
        <button type="button" disabled={busy || !path} onClick={() => openPath(path)}>
          {t(locale, "open")}
        </button>

        <h2>{t(locale, "findReplace")}</h2>
        <label className="field">
          {t(locale, "needle")}
          <input value={needle} onChange={(e) => setNeedle(e.target.value)} />
        </label>
        <label className="field">
          {t(locale, "replacement")}
          <input
            value={replacement}
            onChange={(e) => setReplacement(e.target.value)}
          />
        </label>
        <div className="btn-row">
          <button type="button" disabled={busy || !path} onClick={applyEdit}>
            {t(locale, "applyEdit")}
          </button>
          <button type="button" disabled={busy || !path} onClick={doHighlight}>
            {t(locale, "highlight")}
          </button>
        </div>
        <div className="btn-row">
          <button type="button" disabled={busy || !path} onClick={doNote}>
            {t(locale, "stickyNote")}
          </button>
          <button type="button" disabled={busy || !path} onClick={doInk}>
            {t(locale, "freehand")}
          </button>
        </div>
        <div className="btn-row">
          <button type="button" disabled={busy || !path} onClick={doRotate}>
            {t(locale, "rotate")}
          </button>
          <button
            type="button"
            disabled={busy || !path || pageCount < 2}
            onClick={doDelete}
          >
            {t(locale, "deletePage")}
          </button>
        </div>
        <div className="btn-row">
          <button type="button" disabled={busy || !path} onClick={doOcr}>
            {t(locale, "ocr")}
          </button>
          <button type="button" disabled={busy} onClick={doImagesToPdf}>
            {t(locale, "scan")}
          </button>
        </div>
        <button type="button" disabled={busy || !path} onClick={doMerge}>
          {t(locale, "merge")}
        </button>

        <p className="status" role="status">
          <strong>{t(locale, "status")}:</strong> {status || "—"}
        </p>
      </aside>

      <main className="canvas-pane">
        <div className="pager">
          <button
            type="button"
            disabled={busy || !path || page <= 0}
            onClick={() => goPage(page - 1)}
          >
            {t(locale, "prev")}
          </button>
          <span>
            {t(locale, "page")} {pageCount ? page + 1 : 0} / {pageCount}
          </span>
          <button
            type="button"
            disabled={busy || !path || page + 1 >= pageCount}
            onClick={() => goPage(page + 1)}
          >
            {t(locale, "next")}
          </button>
        </div>
        {render ? (
          <div className="page-frame">
            <img
              className="page-image"
              alt={`Page ${page + 1}`}
              width={render.width}
              height={render.height}
              src={`data:image/png;base64,${render.pngBase64}`}
            />
          </div>
        ) : (
          <p className="empty">{t(locale, "noDoc")}</p>
        )}
      </main>
    </div>
  );
}

export default App;
