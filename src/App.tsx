import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import { availableLocales, detectLocale, t, type Locale } from "./i18n";
import {
  applyResolvedTheme,
  loadThemePreference,
  resolveTheme,
  saveThemePreference,
  type ThemePreference,
} from "./theme";
import "./App.css";

type AppInfo = {
  name: string;
  version: string;
  license: string;
  pdfEngine: boolean;
  engines: {
    pdf: string;
    ocr: string;
    scanLinux: string;
    scanWindows: string;
  };
};

type PageRender = {
  page: number;
  width: number;
  height: number;
  pngBase64: string;
};

type SearchHit = {
  page: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
};

type ScanDevice = {
  id: string;
  label: string;
  backend: string;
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
const RENDER_DPI = 144;
const PDF_SCALE = 72 / RENDER_DPI;

const OCR_LANG_OPTIONS = [
  { value: "eng", label: "eng" },
  { value: "deu", label: "deu" },
  { value: "eng+deu", label: "eng+deu" },
];

function App() {
  const [locale, setLocale] = useState<Locale>(detectLocale);
  const [themePref, setThemePref] = useState<ThemePreference>(loadThemePreference);
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [path, setPath] = useState("");
  const [page, setPage] = useState(0);
  const [pageCount, setPageCount] = useState(0);
  const [render, setRender] = useState<PageRender | null>(null);
  const [needle, setNeedle] = useState("literally what he thinks");
  const [replacement, setReplacement] = useState("exactly what he believes");
  const [findHits, setFindHits] = useState<SearchHit[]>([]);
  const [ocrLang, setOcrLang] = useState("eng");
  const [scanDevices, setScanDevices] = useState<ScanDevice[]>([]);
  const [scanDeviceId, setScanDeviceId] = useState("");
  const [scanPages, setScanPages] = useState(1);
  const [scanOcrAfter, setScanOcrAfter] = useState(false);
  const [drawMode, setDrawMode] = useState(false);
  const [placeMode, setPlaceMode] = useState<"none" | "text" | "image">("none");
  const [insertText, setInsertText] = useState("Hello");
  const [insertFontSize, setInsertFontSize] = useState(14);
  const [insertImagePath, setInsertImagePath] = useState("");
  const [stroke, setStroke] = useState<[number, number][]>([]);
  const [drawing, setDrawing] = useState(false);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const settingsRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    invoke<AppInfo>("app_info").then(setInfo).catch(console.error);
    refreshScanners().catch(() => undefined);
  }, []);

  useEffect(() => {
    applyResolvedTheme(resolveTheme(themePref));
    saveThemePreference(themePref);
    if (themePref !== "system") return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => applyResolvedTheme(resolveTheme("system"));
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [themePref]);

  useEffect(() => {
    if (!settingsOpen) return;
    const onDoc = (ev: MouseEvent) => {
      if (!settingsRef.current?.contains(ev.target as Node)) {
        setSettingsOpen(false);
      }
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") setSettingsOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [settingsOpen]);

  async function refreshScanners() {
    try {
      const devices = await invoke<ScanDevice[]>("scan_list_devices");
      setScanDevices(devices);
      setScanDeviceId((current) => {
        if (devices.some((d) => d.id === current)) return current;
        return devices[0]?.id ?? "";
      });
    } catch (e) {
      setScanDevices([]);
      setStatus(String(e));
    }
  }

  const refresh = useCallback(async (docPath: string, pageIndex: number) => {
    const count = await invoke<number>("pdf_page_count", { path: docPath });
    setPageCount(count);
    const safe = Math.min(pageIndex, Math.max(0, count - 1));
    setPage(safe);
    const img = await invoke<PageRender>("pdf_render_page", {
      path: docPath,
      page: safe,
      dpi: RENDER_DPI,
    });
    setRender(img);
    setFindHits([]);
    setStroke([]);
  }, []);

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

  async function openDialog() {
    const selected = await open({
      multiple: false,
      filters: [{ name: "PDF", extensions: ["pdf"] }],
    });
    if (typeof selected === "string" && selected) {
      await openPath(selected);
    }
  }

  async function saveAsDialog(defaultPath: string): Promise<string | null> {
    const selected = await save({
      defaultPath,
      filters: [{ name: "PDF", extensions: ["pdf"] }],
    });
    return selected ?? null;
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
    const out =
      (await saveAsDialog(`${WORK}/edited.pdf`)) ?? `${WORK}/edited.pdf`;
    await withWork("edit", async () => {
      await invoke("pdf_edit_text", {
        req: { path, page, needle, replacement, outPath: out },
      });
      setPath(out);
      await refresh(out, page);
    });
  }

  async function doFind() {
    if (!path || !needle.trim()) return;
    await withWork("find", async () => {
      const hits = await invoke<SearchHit[]>("pdf_search_page", {
        path,
        page,
        needle,
      });
      setFindHits(hits);
      setStatus(`${hits.length} ${t(locale, "hits")}`);
    });
  }

  async function doHighlight() {
    if (!path) return;
    const out =
      (await saveAsDialog(`${WORK}/highlight.pdf`)) ?? `${WORK}/highlight.pdf`;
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
    const out = (await saveAsDialog(`${WORK}/note.pdf`)) ?? `${WORK}/note.pdf`;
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

  function clientToPdf(clientX: number, clientY: number): [number, number] | null {
    const el = frameRef.current;
    if (!el || !render) return null;
    const rect = el.getBoundingClientRect();
    const xCss = clientX - rect.left;
    const yCss = clientY - rect.top;
    const scaleX = render.width / rect.width;
    const scaleY = render.height / rect.height;
    const xPx = xCss * scaleX;
    const yPx = yCss * scaleY;
    return [xPx * PDF_SCALE, yPx * PDF_SCALE];
  }

  async function placeAt(clientX: number, clientY: number) {
    if (!path || placeMode === "none") return;
    const pt = clientToPdf(clientX, clientY);
    if (!pt) return;
    const [x, y] = pt;
    if (placeMode === "text") {
      if (!insertText.trim()) {
        setStatus(t(locale, "insertTextContent"));
        return;
      }
      const out =
        (await saveAsDialog(`${WORK}/insert-text.pdf`)) ??
        `${WORK}/insert-text.pdf`;
      await withWork("insert-text", async () => {
        await invoke("pdf_insert_text", {
          req: {
            path,
            page,
            x,
            y,
            text: insertText,
            fontsize: insertFontSize,
            outPath: out,
          },
        });
        setPath(out);
        setPlaceMode("none");
        await refresh(out, page);
      });
      return;
    }
    if (placeMode === "image") {
      if (!insertImagePath) {
        setStatus(t(locale, "insertImagePick"));
        return;
      }
      const out =
        (await saveAsDialog(`${WORK}/insert-image.pdf`)) ??
        `${WORK}/insert-image.pdf`;
      await withWork("insert-image", async () => {
        await invoke("pdf_insert_image", {
          req: {
            path,
            page,
            imagePath: insertImagePath,
            x,
            y,
            width: null,
            height: null,
            outPath: out,
          },
        });
        setPath(out);
        setPlaceMode("none");
        await refresh(out, page);
      });
    }
  }

  function onPointerDown(e: React.PointerEvent) {
    if (placeMode !== "none") {
      e.preventDefault();
      placeAt(e.clientX, e.clientY).catch((err) => setStatus(String(err)));
      return;
    }
    if (!drawMode) return;
    const pt = clientToPdf(e.clientX, e.clientY);
    if (!pt) return;
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    setDrawing(true);
    setStroke([pt]);
  }

  function onPointerMove(e: React.PointerEvent) {
    if (!drawMode || !drawing || placeMode !== "none") return;
    const pt = clientToPdf(e.clientX, e.clientY);
    if (!pt) return;
    setStroke((s) => [...s, pt]);
  }

  function onPointerUp() {
    setDrawing(false);
  }

  async function pickInsertImage() {
    const selected = await open({
      multiple: false,
      filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp"] }],
    });
    if (typeof selected === "string" && selected) {
      setInsertImagePath(selected);
      setDrawMode(false);
      setPlaceMode("image");
      setStatus(t(locale, "placeHint"));
    }
  }

  async function doInsertBlankPage() {
    if (!path) return;
    const out =
      (await saveAsDialog(`${WORK}/blank-page.pdf`)) ?? `${WORK}/blank-page.pdf`;
    const at = Math.min(page + 1, pageCount);
    await withWork("blank-page", async () => {
      await invoke("pdf_insert_blank_page", {
        req: {
          path,
          atPage: at,
          width: null,
          height: null,
          outPath: out,
        },
      });
      setPath(out);
      await refresh(out, at);
    });
  }

  function enablePlaceText() {
    setDrawMode(false);
    setPlaceMode((m) => (m === "text" ? "none" : "text"));
    setStatus(t(locale, "placeHint"));
  }

  async function commitFreehand() {
    if (!path || stroke.length < 2) return;
    const out = (await saveAsDialog(`${WORK}/ink.pdf`)) ?? `${WORK}/ink.pdf`;
    await withWork("ink", async () => {
      await invoke("pdf_annotate_ink", {
        req: { path, page, strokes: [stroke], outPath: out },
      });
      setPath(out);
      setStroke([]);
      setDrawMode(false);
      await refresh(out, page);
    });
  }

  async function doRotate() {
    if (!path) return;
    const out =
      (await saveAsDialog(`${WORK}/rotated.pdf`)) ?? `${WORK}/rotated.pdf`;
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
    const out =
      (await saveAsDialog(`${WORK}/deleted.pdf`)) ?? `${WORK}/deleted.pdf`;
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

  async function ensureOcr() {
    await withWork("ocr-packs", async () => {
      await invoke("ocr_ensure_packs");
    });
  }

  async function doOcr() {
    if (!path) return;
    const out = (await saveAsDialog(`${WORK}/ocr.pdf`)) ?? `${WORK}/ocr.pdf`;
    await withWork("ocr", async () => {
      await invoke("ocr_ensure_packs");
      await invoke("ocr_make_searchable", {
        req: {
          inputPdf: path,
          outputPdf: out,
          languages: ocrLang,
          dpi: 200,
        },
      });
      setPath(out);
      await refresh(out, 0);
    });
  }

  async function doImagesToPdf() {
    const images = await open({
      multiple: true,
      filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp"] }],
    });
    const list = Array.isArray(images)
      ? images
      : typeof images === "string"
        ? [images]
        : [
            `${FIXTURE_ROOT}/07-page-ops/pseudo-scan-1.png`,
            `${FIXTURE_ROOT}/07-page-ops/pseudo-scan-2.jpg`,
          ];
    if (!list.length) return;
    const out =
      (await saveAsDialog(`${WORK}/from-images.pdf`)) ?? `${WORK}/from-images.pdf`;
    await withWork("images", async () => {
      await invoke("pdf_images_to_pdf", { images: list, outPath: out });
      setPath(out);
      await refresh(out, 0);
    });
  }

  async function doHardwareScan() {
    if (!scanDeviceId) {
      setStatus("No scanner selected");
      return;
    }
    const out =
      (await saveAsDialog(`${WORK}/scanned.pdf`)) ?? `${WORK}/scanned.pdf`;
    await withWork("scan", async () => {
      await invoke("scan_to_pdf", {
        job: {
          deviceId: scanDeviceId,
          settings: {
            dpi: 200,
            colorMode: "color",
            ocrAfter: scanOcrAfter,
            ocrLanguages: ocrLang,
          },
          appendTo: null,
          outputPdf: out,
          pageCount: scanPages,
        },
      });
      setPath(out);
      await refresh(out, 0);
    });
  }

  async function doMerge() {
    if (!path) return;
    const other = await open({
      multiple: false,
      filters: [{ name: "PDF", extensions: ["pdf"] }],
    });
    const second =
      typeof other === "string"
        ? other
        : `${FIXTURE_ROOT}/07-page-ops/pages-b.pdf`;
    const out =
      (await saveAsDialog(`${WORK}/merged.pdf`)) ?? `${WORK}/merged.pdf`;
    await withWork("merge", async () => {
      await invoke("pdf_merge", { inputs: [path, second], outPath: out });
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

  const strokePath = stroke.length
    ? stroke
        .map(([x, y], i) => {
          const px = x / PDF_SCALE;
          const py = y / PDF_SCALE;
          return `${i === 0 ? "M" : "L"}${px},${py}`;
        })
        .join(" ")
    : "";

  return (
    <div className="shell">
      <header className="topbar">
        <div className="brand-block">
          <p className="brand">{t(locale, "appName")}</p>
          <p className="tagline">{t(locale, "tagline")}</p>
        </div>

        <div className="topbar-file">
          <button type="button" disabled={busy} onClick={openDialog}>
            {t(locale, "open")}
          </button>
          <button
            type="button"
            disabled={busy || !path}
            onClick={() => path && openPath(path)}
          >
            {t(locale, "reload")}
          </button>
          <p className="path-hint" title={path}>
            {path || "—"}
          </p>
        </div>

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

        <div className="settings" ref={settingsRef}>
          <button
            type="button"
            className="settings-toggle"
            aria-expanded={settingsOpen}
            aria-haspopup="menu"
            onClick={() => setSettingsOpen((o) => !o)}
          >
            {t(locale, "settings")}
          </button>
          {settingsOpen ? (
            <div className="settings-menu" role="menu">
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
                {t(locale, "theme")}
                <select
                  value={themePref}
                  onChange={(e) =>
                    setThemePref(e.target.value as ThemePreference)
                  }
                >
                  <option value="light">{t(locale, "themeLight")}</option>
                  <option value="dark">{t(locale, "themeDark")}</option>
                  <option value="system">{t(locale, "themeSystem")}</option>
                </select>
              </label>
              <label className="field">
                {t(locale, "fixtures")}
                <select
                  defaultValue=""
                  disabled={busy}
                  onChange={(e) => {
                    if (e.target.value) {
                      openPath(e.target.value);
                      setSettingsOpen(false);
                    }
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
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  ensureOcr();
                  setSettingsOpen(false);
                }}
              >
                {t(locale, "ensureOcr")}
              </button>
              <p className="license">
                {info
                  ? `${info.name} ${info.version} · ${t(locale, "aboutLicense")}`
                  : t(locale, "aboutLicense")}
              </p>
            </div>
          ) : null}
        </div>
      </header>

      <div className="toolbar" role="toolbar" aria-label="tools">
        <div className="tool-group">
          <span className="tool-label">{t(locale, "findReplace")}</span>
          <input
            className="tool-input"
            value={needle}
            onChange={(e) => setNeedle(e.target.value)}
            placeholder={t(locale, "needle")}
            aria-label={t(locale, "needle")}
          />
          <input
            className="tool-input"
            value={replacement}
            onChange={(e) => setReplacement(e.target.value)}
            placeholder={t(locale, "replacement")}
            aria-label={t(locale, "replacement")}
          />
          <button type="button" disabled={busy || !path} onClick={doFind}>
            {t(locale, "find")}
          </button>
          <button type="button" disabled={busy || !path} onClick={applyEdit}>
            {t(locale, "applyEdit")}
          </button>
        </div>

        <div className="tool-group">
          <span className="tool-label">{t(locale, "insert")}</span>
          <input
            className="tool-input"
            value={insertText}
            onChange={(e) => setInsertText(e.target.value)}
            placeholder={t(locale, "insertTextContent")}
            aria-label={t(locale, "insertTextContent")}
          />
          <input
            className="tool-pages"
            type="number"
            min={4}
            max={144}
            value={insertFontSize}
            onChange={(e) => setInsertFontSize(Number(e.target.value) || 14)}
            aria-label={t(locale, "insertTextSize")}
            title={t(locale, "insertTextSize")}
          />
          <button
            type="button"
            disabled={busy || !path}
            aria-pressed={placeMode === "text"}
            onClick={enablePlaceText}
          >
            {t(locale, "insertTextMode")}
          </button>
          <button
            type="button"
            disabled={busy || !path}
            onClick={pickInsertImage}
          >
            {t(locale, "insertImagePick")}
          </button>
          <button
            type="button"
            disabled={busy || !path || !insertImagePath}
            aria-pressed={placeMode === "image"}
            onClick={() => {
              setDrawMode(false);
              setPlaceMode((m) => (m === "image" ? "none" : "image"));
              setStatus(t(locale, "placeHint"));
            }}
            title={insertImagePath || t(locale, "insertImage")}
          >
            {t(locale, "insertImageMode")}
          </button>
          <button
            type="button"
            disabled={busy || !path}
            onClick={doInsertBlankPage}
          >
            {t(locale, "insertBlankPage")}
          </button>
        </div>

        <div className="tool-group">
          <span className="tool-label">{t(locale, "editText")}</span>
          <button type="button" disabled={busy || !path} onClick={doHighlight}>
            {t(locale, "highlight")}
          </button>
          <button type="button" disabled={busy || !path} onClick={doNote}>
            {t(locale, "stickyNote")}
          </button>
          <label className="check tool-check">
            <input
              type="checkbox"
              checked={drawMode}
              onChange={(e) => {
                setDrawMode(e.target.checked);
                if (e.target.checked) setPlaceMode("none");
              }}
              disabled={!path}
            />
            {t(locale, "freehandMode")}
          </label>
          <button
            type="button"
            disabled={busy || stroke.length < 2}
            onClick={commitFreehand}
          >
            {t(locale, "freehandCommit")}
          </button>
          <button
            type="button"
            disabled={!stroke.length}
            onClick={() => setStroke([])}
          >
            {t(locale, "freehandClear")}
          </button>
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
          <button type="button" disabled={busy || !path} onClick={doMerge}>
            {t(locale, "merge")}
          </button>
        </div>

        <div className="tool-group">
          <span className="tool-label">{t(locale, "ocr")}</span>
          <select
            className="tool-select"
            value={ocrLang}
            onChange={(e) => setOcrLang(e.target.value)}
            aria-label={t(locale, "ocrLang")}
          >
            {OCR_LANG_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
          <button type="button" disabled={busy || !path} onClick={doOcr}>
            {t(locale, "ocr")}
          </button>
          <button type="button" disabled={busy} onClick={doImagesToPdf}>
            {t(locale, "scan")}
          </button>
        </div>

        <div className="tool-group">
          <span className="tool-label">{t(locale, "scanHardware")}</span>
          <select
            className="tool-select"
            value={scanDeviceId}
            onChange={(e) => setScanDeviceId(e.target.value)}
            aria-label={t(locale, "scanDevice")}
          >
            {scanDevices.length === 0 ? (
              <option value="">—</option>
            ) : (
              scanDevices.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.label}
                </option>
              ))
            )}
          </select>
          <input
            className="tool-pages"
            type="number"
            min={1}
            max={20}
            value={scanPages}
            onChange={(e) => setScanPages(Number(e.target.value) || 1)}
            aria-label={t(locale, "scanPages")}
            title={t(locale, "scanPages")}
          />
          <label className="check tool-check">
            <input
              type="checkbox"
              checked={scanOcrAfter}
              onChange={(e) => setScanOcrAfter(e.target.checked)}
            />
            {t(locale, "scanOcrAfter")}
          </label>
          <button type="button" disabled={busy} onClick={refreshScanners}>
            {t(locale, "scanRefresh")}
          </button>
          <button
            type="button"
            disabled={busy || !scanDeviceId}
            onClick={doHardwareScan}
          >
            {t(locale, "scanHardware")}
          </button>
        </div>
      </div>

      <p className="status" role="status">
        <strong>{t(locale, "status")}:</strong> {status || "—"}
      </p>

      <main className="canvas-pane">
        {render ? (
          <div
            className={`page-frame${drawMode || placeMode !== "none" ? " draw" : ""}`}
            ref={frameRef}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerLeave={onPointerUp}
          >
            <img
              className="page-image"
              alt={`Page ${page + 1}`}
              width={render.width}
              height={render.height}
              src={`data:image/png;base64,${render.pngBase64}`}
              draggable={false}
            />
            <svg
              className="overlay"
              viewBox={`0 0 ${render.width} ${render.height}`}
            >
              {findHits.map((h, i) => (
                <rect
                  key={i}
                  x={h.x0 / PDF_SCALE}
                  y={h.y0 / PDF_SCALE}
                  width={(h.x1 - h.x0) / PDF_SCALE}
                  height={(h.y1 - h.y0) / PDF_SCALE}
                  className="hit"
                />
              ))}
              {strokePath ? (
                <path d={strokePath} className="ink-preview" fill="none" />
              ) : null}
            </svg>
          </div>
        ) : (
          <p className="empty">{t(locale, "noDoc")}</p>
        )}
      </main>
    </div>
  );
}

export default App;
