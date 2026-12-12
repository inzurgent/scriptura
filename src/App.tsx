import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ask, open, save } from "@tauri-apps/plugin-dialog";
import {
  exportWorkingCopy,
  isUriPath,
  materializeForEdit,
  materializeImages,
  needsUriExport,
} from "./docIo";
import {
  availableLocales,
  localeNativeName,
  t,
  type Locale,
} from "./i18n";
import {
  applyResolvedTheme,
  loadThemePreference,
  resolveTheme,
  saveThemePreference,
  type ThemePreference,
} from "./theme";
import {
  applyAccentColor,
  loadUiPrefs,
  normalizeAccentInput,
  saveUiPrefs,
  type DefaultZoomMode,
  type ScanContinueMode,
  type UiPrefs,
} from "./prefs";
import {
  SignaturesModal,
  type SignatureInfo,
} from "./SignaturesModal";
import "./App.css";

type AppInfo = {
  name: string;
  version: string;
  license: string;
  pdfEngine: boolean;
  platform: string;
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
  pngPath?: string | null;
};

function pageImageSrc(img: PageRender): string {
  if (img.pngPath) {
    return convertFileSrc(img.pngPath);
  }
  return `data:image/png;base64,${img.pngBase64}`;
}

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

type ScanBackendInfo = {
  platform: string;
  backend: string;
  scanimage: string | null;
  notes: string;
};

const SCAN_PREFS_KEY = "scriptura.scanPrefs";

type ScanPrefs = {
  deviceId: string;
  dpi: number;
  colorMode: string;
  pageSize: string;
  pages: number;
  ocrAfter: boolean;
};

function loadScanPrefs(): Partial<ScanPrefs> {
  try {
    const raw = localStorage.getItem(SCAN_PREFS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Partial<ScanPrefs>;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function saveScanPrefs(prefs: ScanPrefs) {
  try {
    localStorage.setItem(SCAN_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore quota / private mode
  }
}

const SCAN_DPI_OPTIONS = [100, 150, 200, 300, 600];

type TextHit = {
  page: number;
  text: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  fontsize: number;
  /** FreeText text-box annotation (border + text = one object). */
  annotXref?: number | null;
};

function rectsOverlap(
  a: { x0: number; y0: number; x1: number; y1: number },
  b: { x0: number; y0: number; x1: number; y1: number },
): boolean {
  return !(a.x1 < b.x0 || a.x0 > b.x1 || a.y1 < b.y0 || a.y0 > b.y1);
}

/** Build a readable horizontal edit box from a PDF word/line hit. */
function fitTextOverlayBox(
  text: string,
  fontsize: number,
  bbox: { x0: number; y0: number; x1: number; y1: number },
): { x: number; y: number; w: number; h: number } {
  const fs = Math.max(6, fontsize || 12);
  const x = Math.min(bbox.x0, bbox.x1);
  const y = Math.min(bbox.y0, bbox.y1);
  let w = Math.abs(bbox.x1 - bbox.x0);
  let h = Math.abs(bbox.y1 - bbox.y0);

  // Estimate advance width (Helvetica-ish) so short glyph bboxes don't clip.
  const sample = text.trim() || "W";
  let measured = fs * sample.length * 0.62;
  try {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.font = `${fs}px Helvetica, Arial, sans-serif`;
      measured = ctx.measureText(sample).width;
    }
  } catch {
    // keep estimate
  }

  const minW = Math.max(measured + fs * 0.5, fs * 4, 36);
  const minH = Math.max(fs * 1.35, 14);

  // MuPDF sometimes yields a tall/narrow clip; force a horizontal reading box.
  if (w < minW || h > w * 1.6) {
    w = Math.max(w, minW);
    h = minH;
  } else {
    w = Math.max(w, minW);
    h = Math.max(h, minH);
  }

  return { x, y, w, h };
}

/**
 * Size the in-page editor to the current string so glyphs stay inside the box.
 * Width follows the longest line, with padding so a short measure cannot overflow.
 * Height follows the line count, including blank lines from Enter.
 */
function measureEditBoxCss(
  text: string,
  fontPx: number,
  minW: number,
  minH: number,
): { width: number; height: number } {
  const fs = Math.max(fontPx, 1);
  // padding 2px 6px plus 2px border on each side, plus caret and measure slack.
  const padX = 6 * 2 + 2 * 2 + Math.ceil(fs * 0.8);
  const padY = 2 * 2 + 2 * 2 + 2;
  const lineH = fs * 1.25;
  let ctx: CanvasRenderingContext2D | null = null;
  try {
    const canvas = document.createElement("canvas");
    ctx = canvas.getContext("2d");
    if (ctx) ctx.font = `${fs}px Helvetica, Arial, sans-serif`;
  } catch {
    ctx = null;
  }
  const measure = (s: string) =>
    ctx ? ctx.measureText(s).width : s.length * fs * 0.62;

  const paragraphs = text.split("\n");
  let longest = 0;
  for (const p of paragraphs) {
    longest = Math.max(longest, measure(p.length ? p : " "));
  }
  const width = Math.max(minW, Math.ceil(longest + padX));
  const lines = Math.max(1, paragraphs.length);
  const height = Math.max(minH, Math.ceil(lines * lineH + padY));
  return { width, height };
}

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

/** Replaced at startup via app_work_dir → cache/scriptura/work (XDG or %LOCALAPPDATA%). */
const WORK_FALLBACK = "";
const RENDER_DPI = 144;
const PDF_SCALE = 72 / RENDER_DPI;
/** Allow very small overview zoom (toolbar / Ctrl+wheel / Custom default). */
const ZOOM_MIN = 0.01;
const ZOOM_MAX = 4;
/** One percentage point per toolbar, keyboard, or wheel step. */
const ZOOM_STEP = 0.01;
/** Document states kept for Undo and Redo. Older copies are deleted. */
const HISTORY_LIMIT = 50;

type HistoryEntry = {
  file: string;
  page: number;
  dirty: boolean;
  saveTarget: string | null;
  /** True when this history created `file` and may delete it later. */
  owned: boolean;
};

function clampZoom(z: number): number {
  const clamped = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z));
  return Math.round(clamped * 100) / 100;
}

/** Move live zoom onto the next whole-percent neighbor. */
function nextZoomStep(current: number, direction: 1 | -1): number {
  const pct = Math.round(current * 100);
  const stepPct = Math.round(ZOOM_STEP * 100);
  return clampZoom((pct + direction * stepPct) / 100);
}

/** Join path segments with `\` on Windows drive/UNC roots, else `/`. */
function joinFsPath(...parts: string[]): string {
  const cleaned = parts
    .map((p, i) => {
      const s = String(p ?? "").trim();
      if (!s) return "";
      if (i === 0) return s.replace(/[/\\]+$/, "");
      return s.replace(/^[/\\]+|[/\\]+$/g, "");
    })
    .filter(Boolean);
  if (!cleaned.length) return "";
  const root = cleaned[0];
  const win =
    /^[A-Za-z]:[\\/]/.test(root) ||
    /^[A-Za-z]:$/.test(root) ||
    root.startsWith("\\\\");
  const sep = win ? "\\" : "/";
  return cleaned.join(sep);
}

/** Normalize dialog / DnD path: unwrap string|string[], strip file://, fix /C:/… */
function normalizeDialogPath(
  selected: string | string[] | null,
): string | null {
  const raw = Array.isArray(selected)
    ? selected.find((s) => typeof s === "string" && s.trim())
    : typeof selected === "string"
      ? selected
      : null;
  if (!raw) return null;
  let s = raw.trim();
  if (/^file:/i.test(s)) {
    try {
      // file:///C:/Users/… or file:///home/… or file://localhost/…
      s = decodeURIComponent(
        s
          .replace(/^file:\/\/\/?/i, "")
          .replace(/^localhost[/\\]?/i, ""),
      );
    } catch {
      s = s.replace(/^file:\/\/\/?/i, "");
    }
  }
  if (/^\/[A-Za-z]:[\\/]/.test(s)) s = s.slice(1);
  return s || null;
}

const OCR_LANG_OPTIONS = [
  { value: "eng", label: "eng" },
  { value: "deu", label: "deu" },
  { value: "eng+deu", label: "eng+deu" },
];

let workSeq = 0;
let workRoot = WORK_FALLBACK;
/** Default Documents/scan (or prefs override); used for scan PDF filenames. */
let scanSaveRoot = "";
function workOut(label: string): string {
  workSeq += 1;
  const root = workRoot || WORK_FALLBACK;
  if (!root) {
    throw new Error("Work directory not ready — reopen the app in a moment");
  }
  return joinFsPath(root, `${label}-${Date.now()}-${workSeq}.pdf`);
}

/** Same filename theme as workOut("scan"), but under Documents/scan. */
function scanFileOut(): string {
  workSeq += 1;
  const root = scanSaveRoot;
  if (!root) {
    throw new Error("Scan save directory not ready");
  }
  return joinFsPath(root, `scan-${Date.now()}-${workSeq}.pdf`);
}

async function ensureWorkRoot(): Promise<void> {
  // Reject empty / accidental /tmp fallback; Windows work roots are drive paths.
  if (workRoot && workRoot !== "/tmp" && !workRoot.startsWith("/tmp/")) return;
  workRoot = await invoke<string>("app_work_dir");
}

async function ensureScanSaveRoot(override: string | null): Promise<string> {
  if (override && override.trim()) {
    scanSaveRoot = await invoke<string>("ensure_writable_dir", {
      path: override.trim(),
    });
    return scanSaveRoot;
  }
  scanSaveRoot = await invoke<string>("documents_scan_dir");
  return scanSaveRoot;
}

function App() {
  const [themePref, setThemePref] = useState<ThemePreference>(loadThemePreference);
  const [uiPrefs, setUiPrefs] = useState<UiPrefs>(loadUiPrefs);
  const uiPrefsRef = useRef(uiPrefs);
  uiPrefsRef.current = uiPrefs;
  const locale = uiPrefs.locale;
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [path, setPath] = useState("");
  /** Canonical path Save overwrites; null means Save must prompt (Save As). */
  const [saveTarget, setSaveTarget] = useState<string | null>(null);
  const saveTargetRef = useRef<string | null>(null);
  saveTargetRef.current = saveTarget;
  const [dirty, setDirty] = useState(false);
  const [page, setPage] = useState(0);
  const [pageCount, setPageCount] = useState(0);
  const [render, setRender] = useState<PageRender | null>(null);
  const renderRef = useRef<PageRender | null>(null);
  renderRef.current = render;
  /** Display zoom relative to the rendered bitmap (1 = 100%). */
  const [zoom, setZoom] = useState(1);
  const zoomRef = useRef(1);
  /** Apply Settings default zoom after the next open/create refresh. */
  const wantDefaultZoomRef = useRef(false);
  const [needle, setNeedle] = useState("");
  const [replacement, setReplacement] = useState("");
  const [findHits, setFindHits] = useState<SearchHit[]>([]);
  const [ocrLang, setOcrLang] = useState("eng");
  const [scanDevices, setScanDevices] = useState<ScanDevice[]>([]);
  const [scanDeviceId, setScanDeviceId] = useState(
    () => loadScanPrefs().deviceId ?? "",
  );
  const [scanPages, setScanPages] = useState(
    () => loadScanPrefs().pages ?? 1,
  );
  const [scanOcrAfter, setScanOcrAfter] = useState(
    () => loadScanPrefs().ocrAfter ?? false,
  );
  const [scanDpi, setScanDpi] = useState(() => loadScanPrefs().dpi ?? 200);
  const [scanColorMode, setScanColorMode] = useState(
    () => loadScanPrefs().colorMode ?? "color",
  );
  const [scanPageSize, setScanPageSize] = useState(
    () => loadScanPrefs().pageSize ?? "auto",
  );
  const [scanDialogOpen, setScanDialogOpen] = useState(false);
  const [scanContinueOpen, setScanContinueOpen] = useState(false);
  const [scanPendingOcr, setScanPendingOcr] = useState(false);
  const [scanInFlight, setScanInFlight] = useState(false);
  const [scanListing, setScanListing] = useState(false);
  const [scanListError, setScanListError] = useState<string | null>(null);
  const [scanBackend, setScanBackend] = useState<ScanBackendInfo | null>(null);
  const scanDocPathRef = useRef<string | null>(null);
  const pathRef = useRef(path);
  const pageRef = useRef(page);
  const finishScanSessionRef = useRef<() => Promise<void>>(async () => {});
  pathRef.current = path;
  pageRef.current = page;
  const [drawMode, setDrawMode] = useState(false);
  const [placeMode, setPlaceMode] = useState<
    "none" | "text" | "image" | "signature"
  >("none");
  const [insertText, setInsertText] = useState("");
  const [insertFontSize, setInsertFontSize] = useState(14);
  const [insertImagePath, setInsertImagePath] = useState("");
  const [signModalOpen, setSignModalOpen] = useState(false);
  const [activeSignature, setActiveSignature] = useState<SignatureInfo | null>(
    null,
  );
  /** width/height of active signature image; 0 if unknown. */
  const [sigAspect, setSigAspect] = useState(0);
  const [sigDrag, setSigDrag] = useState<{
    x0: number;
    y0: number;
    x1: number;
    y1: number;
  } | null>(null);
  /** Live drag corners in PDF points while sizing a text region. */
  const [textDrag, setTextDrag] = useState<{
    x0: number;
    y0: number;
    x1: number;
    y1: number;
  } | null>(null);
  /** Finalized text box waiting for typed content (PDF points). */
  const [textBox, setTextBox] = useState<{
    x: number;
    y: number;
    w: number;
    h: number;
  } | null>(null);
  /** When set, Apply/Delete replace existing text at these rects instead of inserting. */
  const [editTarget, setEditTarget] = useState<{
    rects: { x0: number; y0: number; x1: number; y1: number }[];
    annotXref?: number | null;
  } | null>(null);
  const [boxText, setBoxText] = useState("");
  const [pageWords, setPageWords] = useState<TextHit[]>([]);
  const [selectDrag, setSelectDrag] = useState<{
    x0: number;
    y0: number;
    x1: number;
    y1: number;
  } | null>(null);
  const [selectedWords, setSelectedWords] = useState<TextHit[]>([]);
  const [stroke, setStroke] = useState<[number, number][]>([]);
  /** Finished freehand strokes not yet painted into the page bitmap. */
  const [keptStrokes, setKeptStrokes] = useState<
    { id: number; points: [number, number][] }[]
  >([]);
  const textDragRef = useRef<{
    x0: number;
    y0: number;
    x1: number;
    y1: number;
  } | null>(null);
  const sigDragRef = useRef<{
    x0: number;
    y0: number;
    x1: number;
    y1: number;
  } | null>(null);
  const selectDragRef = useRef<{
    x0: number;
    y0: number;
    x1: number;
    y1: number;
  } | null>(null);
  const gestureDoneRef = useRef(true);
  const pointerApiRef = useRef<{
    move: (x: number, y: number) => void;
    up: (x?: number, y?: number) => void;
  }>({
    move: () => undefined,
    up: () => undefined,
  });
  const strokeRef = useRef<[number, number][]>([]);
  const keptStrokesRef = useRef<{ id: number; points: [number, number][]; queued: boolean }[]>(
    [],
  );
  const drawingRef = useRef(false);
  /** Active touch pointers on the page, used for optional pinch zoom. */
  const pinchPointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchRef = useRef<{ dist: number; zoom: number } | null>(null);
  const pinchActiveRef = useRef(false);
  const inkStrokeSeq = useRef(0);
  const inkQueueRef = useRef<Promise<void>>(Promise.resolve());
  const mutationTailRef = useRef<Promise<void>>(Promise.resolve());
  const historyRef = useRef<HistoryEntry[]>([]);
  const historyCursorRef = useRef(0);
  const cleanEntryRef = useRef<HistoryEntry | null>(null);
  const historySeqRef = useRef(0);
  const historyGenRef = useRef(0);
  const restoringRef = useRef(false);
  const restoreGateRef = useRef<Promise<void>>(Promise.resolve());
  const releaseRestoreRef = useRef<() => void>(() => undefined);
  const [undoCount, setUndoCount] = useState(0);
  const [redoCount, setRedoCount] = useState(0);
  const undoRedoRef = useRef<{
    undo: () => Promise<void>;
    redo: () => Promise<void>;
  }>({
    undo: async () => undefined,
    redo: async () => undefined,
  });
  const boxInputRef = useRef<HTMLTextAreaElement | null>(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const canvasPaneRef = useRef<HTMLElement | null>(null);
  const settingsRef = useRef<HTMLDivElement | null>(null);
  zoomRef.current = zoom;
  const dirtyRef = useRef(false);
  const localeRef = useRef(locale);
  const openPathRef = useRef<(docPath: string) => Promise<void>>(async () => {});

  useEffect(() => {
    dirtyRef.current = dirty;
  }, [dirty]);

  useEffect(() => {
    localeRef.current = locale;
  }, [locale]);

  useEffect(() => {
    invoke<AppInfo>("app_info").then(setInfo).catch(console.error);
    invoke<ScanBackendInfo>("scan_backend_info")
      .then(setScanBackend)
      .catch(console.error);
    invoke<string>("app_work_dir")
      .then((dir) => {
        workRoot = dir;
      })
      .catch((err) => {
        setStatus(`Work directory unavailable: ${String(err)}`);
      });
    // Drop leftover work/scan-*.pdf and scan job dirs from prior sessions.
    invoke<number>("cleanup_work_scan_leftovers", { keepPath: null }).catch(
      () => undefined,
    );
  }, []);

  useEffect(() => {
    if (!scanDialogOpen && !scanContinueOpen && !signModalOpen) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape") return;
      if (signModalOpen) {
        setSignModalOpen(false);
        return;
      }
      if (scanContinueOpen) {
        finishScanSessionRef.current().catch((e) => setStatus(String(e)));
        return;
      }
      setScanDialogOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [scanDialogOpen, scanContinueOpen, signModalOpen]);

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
    saveUiPrefs(uiPrefs);
    applyAccentColor(uiPrefs.accentColor);
  }, [uiPrefs]);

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

  useEffect(() => {
    const display = saveTarget || path;
    const title = display
      ? `Scriptura — ${display.split("/").pop()}${dirty ? " *" : ""}`
      : "Scriptura";
    getCurrentWindow().setTitle(title).catch(() => undefined);
  }, [path, saveTarget, dirty]);

  useEffect(() => {
    const onBeforeUnload = (ev: BeforeUnloadEvent) => {
      if (!dirtyRef.current) return;
      ev.preventDefault();
      ev.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);

    let unlistenClose: (() => void) | undefined;
    let unlistenDrop: (() => void) | undefined;
    getCurrentWindow()
      .onCloseRequested(async (event) => {
        // Always tear down host scanimage so Plasma is not wedged on quit.
        invoke("scan_cancel").catch(() => undefined);
        if (!dirtyRef.current) return;
        event.preventDefault();
        const discard = await ask(t(localeRef.current, "unsavedMessage"), {
          title: t(localeRef.current, "unsavedTitle"),
          kind: "warning",
        });
        if (discard) {
          dirtyRef.current = false;
          setDirty(false);
          await getCurrentWindow().destroy();
        }
      })
      .then((fn) => {
        unlistenClose = fn;
      })
      .catch(console.error);

    getCurrentWebview()
      .onDragDropEvent((event) => {
        const kind = event.payload.type;
        if (kind === "enter" || kind === "over") {
          const paths = kind === "enter" ? event.payload.paths : null;
          if (paths && paths.length && !pickPdfFromPaths(paths)) {
            setDragOver(false);
            return;
          }
          setDragOver(true);
          return;
        }
        if (kind === "leave") {
          setDragOver(false);
          return;
        }
        if (kind === "drop") {
          setDragOver(false);
          openDroppedPaths(event.payload.paths).catch((err) =>
            setStatus(String(err)),
          );
        }
      })
      .then((fn) => {
        unlistenDrop = fn;
      })
      .catch(console.error);

    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      unlistenClose?.();
      unlistenDrop?.();
    };
  }, []);

  async function refreshScanners() {
    setScanListing(true);
    setScanListError(null);
    try {
      const info = await invoke<ScanBackendInfo>("scan_backend_info").catch(
        () => null,
      );
      if (info) setScanBackend(info);
      const devices = await invoke<ScanDevice[]>("scan_list_devices");
      setScanDevices(devices);
      setScanDeviceId((current) => {
        const remembered = loadScanPrefs().deviceId ?? current;
        if (devices.some((d) => d.id === remembered)) return remembered;
        if (devices.some((d) => d.id === current)) return current;
        return devices[0]?.id ?? "";
      });
    } catch (e) {
      setScanDevices([]);
      setScanDeviceId("");
      setScanListError(String(e));
    } finally {
      setScanListing(false);
    }
  }

  async function openScanDialog() {
    if (hardwareScanUnavailable()) {
      setStatus(
        isAndroid()
          ? t(locale, "scanUnavailableAndroid")
          : t(locale, "scanUnavailableWindows"),
      );
      return;
    }
    setScanDialogOpen(true);
    await refreshScanners();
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
      preview: true,
    });
    setRender(img);
    setSelectedWords([]);
    selectDragRef.current = null;
    setSelectDrag(null);
    const words = await invoke<TextHit[]>("pdf_page_words", {
      path: docPath,
      page: safe,
    }).catch(() => [] as TextHit[]);
    setPageWords(words);
    setFindHits([]);
  }, []);

  async function confirmDiscard(): Promise<boolean> {
    if (!dirtyRef.current) return true;
    return ask(t(locale, "unsavedMessage"), {
      title: t(locale, "unsavedTitle"),
      kind: "warning",
    });
  }

  /**
   * Apply Settings → default zoom using refs so we are not stuck on a stale
   * `render` closure after refresh. Returns false if fit modes need another try
   * (page bitmap / pane not ready yet).
   */
  function applyDefaultZoom(): boolean {
    const prefs = uiPrefsRef.current;
    const pane = canvasPaneRef.current;
    const pageBmp = renderRef.current;
    const pad = 40;
    switch (prefs.defaultZoomMode) {
      case "fitWidth": {
        if (!pane || !pageBmp || pageBmp.width <= 0 || pane.clientWidth <= pad) {
          return false;
        }
        applyZoom((pane.clientWidth - pad) / pageBmp.width);
        return true;
      }
      case "fitPage": {
        if (
          !pane ||
          !pageBmp ||
          pageBmp.width <= 0 ||
          pageBmp.height <= 0 ||
          pane.clientWidth <= pad ||
          pane.clientHeight <= pad
        ) {
          return false;
        }
        const zw = (pane.clientWidth - pad) / pageBmp.width;
        const zh = (pane.clientHeight - pad) / pageBmp.height;
        applyZoom(Math.min(zw, zh));
        return true;
      }
      case "custom":
        applyZoom(clampZoom(prefs.defaultZoomPercent / 100));
        return true;
      case "100":
      default:
        applyZoom(1);
        return true;
    }
  }

  function scheduleDefaultZoom() {
    if (!wantDefaultZoomRef.current) return;
    const tryApply = (attemptsLeft: number) => {
      if (!wantDefaultZoomRef.current) return;
      if (applyDefaultZoom() || attemptsLeft <= 0) {
        wantDefaultZoomRef.current = false;
        return;
      }
      requestAnimationFrame(() => tryApply(attemptsLeft - 1));
    };
    requestAnimationFrame(() => tryApply(24));
  }

  async function openPath(docPath: string) {
    if (!(await confirmDiscard())) return;
    setBusy(true);
    setStatus(t(locale, "working"));
    try {
      // Android SAF returns content:// — copy into app cache for MuPDF.
      const workPath = await materializeForEdit(docPath);
      if (info?.platform !== "android") {
        // Pack download can wait on the network. Do not hold document open for it.
        void invoke("ocr_ensure_packs").catch(() => undefined);
      }
      setPath(workPath);
      pathRef.current = workPath;
      // Keep original URI/path as Save target when it came from a picker/URI.
      const openSaveTarget = isUriPath(docPath) ? docPath : workPath;
      setSaveTarget(openSaveTarget);
      saveTargetRef.current = openSaveTarget;
      setDirty(false);
      dirtyRef.current = false;
      clearHistory();
      wantDefaultZoomRef.current = true;
      clearInkPreview();
      await refresh(workPath, 0);
      await seedHistory(workPath, 0);
      scheduleDefaultZoom();
      setStatus(`${t(locale, "done")}: ${workPath}`);
    } catch (e) {
      wantDefaultZoomRef.current = false;
      setStatus(String(e));
    } finally {
      setBusy(false);
    }
  }
  openPathRef.current = openPath;

  function pickPdfFromPaths(paths: string[]): string | null {
    const pdf = paths.find((p) => {
      const bare = p.replace(/^file:\/\/(localhost)?/i, "").split(/[?#]/)[0] ?? p;
      try {
        return /\.pdf$/i.test(decodeURIComponent(bare));
      } catch {
        return /\.pdf$/i.test(bare);
      }
    });
    return pdf ?? null;
  }

  async function openDroppedPaths(paths: string[]) {
    const pdf = pickPdfFromPaths(paths);
    if (!pdf) {
      setStatus(t(locale, "dropPdfInvalid"));
      return;
    }
    setBusy(true);
    setStatus(t(locale, "working"));
    try {
      if (isUriPath(pdf) || isAndroid()) {
        // Android / URI drops: materialize via SAF/fs plugin inside openPath.
        await openPathRef.current(pdf);
      } else {
        // Flatpak: host file:// paths need resolve (URI decode + sandbox check).
        const resolved = await invoke<string>("resolve_dropped_path", {
          path: pdf,
        });
        await openPathRef.current(resolved);
      }
    } catch (e) {
      setStatus(String(e));
    } finally {
      setBusy(false);
    }
  }

  function isAndroid(): boolean {
    return info?.platform === "android" || scanBackend?.platform === "android";
  }

  function hardwareScanUnavailable(): boolean {
    const p = scanBackend?.platform ?? info?.platform;
    return p === "windows" || p === "android" || scanBackend?.backend === "none";
  }

  async function openDialog() {
    if (!(await confirmDiscard())) return;
    // Temporarily clear dirty so the open dialog path doesn't double-prompt if
    // openPath runs after a successful pick (confirm already handled).
    const wasDirty = dirtyRef.current;
    dirtyRef.current = false;
    const selected = await open({
      multiple: false,
      filters: [{ name: "PDF", extensions: ["pdf"] }],
    });
    const picked = normalizeDialogPath(selected);
    if (picked) {
      setDirty(false);
      await openPath(picked);
      return;
    }
    dirtyRef.current = wasDirty;
    setDirty(wasDirty);
  }

  async function saveAsDialog(defaultPath: string): Promise<string | null> {
    const selected = await save({
      defaultPath,
      filters: [{ name: "PDF", extensions: ["pdf"] }],
    });
    return selected ?? null;
  }

  async function withWork(label: string, fn: () => Promise<void>): Promise<boolean> {
    setBusy(true);
    setStatus(`${t(locale, "working")} ${label}`);
    try {
      await fn();
      setStatus(`${t(locale, "done")}: ${label}`);
      return true;
    } catch (e) {
      setStatus(String(e));
      return false;
    } finally {
      setBusy(false);
    }
  }

  function publishHistory() {
    const cursor = historyCursorRef.current;
    const len = historyRef.current.length;
    const open = Boolean(pathRef.current);
    setUndoCount(open && cursor > 0 ? cursor : 0);
    setRedoCount(open && cursor < len - 1 ? len - 1 - cursor : 0);
  }

  function dropHistoryFile(file: string) {
    invoke("fs_remove_history", { path: file }).catch(() => undefined);
  }

  function dropOwnedEntry(entry: HistoryEntry) {
    if (!entry.owned) return;
    if (entry.file === pathRef.current) return;
    if (entry.saveTarget && entry.file === entry.saveTarget) return;
    dropHistoryFile(entry.file);
  }

  function clearHistory() {
    const all = historyRef.current;
    historyRef.current = [];
    historyCursorRef.current = 0;
    cleanEntryRef.current = null;
    publishHistory();
    for (const entry of all) dropOwnedEntry(entry);
  }

  function isStableWorkPath(file: string): boolean {
    const root = (workRoot || "").replace(/\\/g, "/").replace(/\/$/, "");
    if (!root) return false;
    const norm = file.replace(/\\/g, "/");
    if (!norm.startsWith(`${root}/`)) return false;
    const name = norm.split("/").pop() || "";
    if (!name.endsWith(".pdf")) return false;
    // scan-*.pdf can be removed by leftover cleanup.
    if (name.startsWith("scan-")) return false;
    return true;
  }

  async function snapshotState(
    src: string,
    pageIndex: number,
    dirtyFlag: boolean,
    target: string | null,
    mustCopy: boolean,
  ): Promise<HistoryEntry> {
    await ensureWorkRoot();
    if (!mustCopy && isStableWorkPath(src)) {
      return {
        file: src,
        page: pageIndex,
        dirty: dirtyFlag,
        saveTarget: target,
        owned: false,
      };
    }
    historySeqRef.current += 1;
    const file = joinFsPath(
      workRoot || WORK_FALLBACK,
      `hist-${Date.now()}-${historySeqRef.current}.pdf`,
    );
    await invoke("fs_copy", { from: src, to: file });
    return {
      file,
      page: pageIndex,
      dirty: dirtyFlag,
      saveTarget: target,
      owned: true,
    };
  }

  async function seedHistory(docPath: string, pageIndex: number) {
    try {
      const entry = await snapshotState(
        docPath,
        pageIndex,
        dirtyRef.current,
        saveTargetRef.current,
        true,
      );
      historyRef.current = [entry];
      historyCursorRef.current = 0;
      cleanEntryRef.current = dirtyRef.current ? null : entry;
      publishHistory();
    } catch (err) {
      historyRef.current = [];
      historyCursorRef.current = 0;
      cleanEntryRef.current = null;
      publishHistory();
      setStatus(String(err));
    }
  }

  async function recordMutation(
    beforePath: string,
    pageIndex: number,
    mustCopy: boolean,
  ) {
    try {
      if (historyRef.current.length === 0 && beforePath) {
        const seed = await snapshotState(
          beforePath,
          pageRef.current,
          false,
          saveTargetRef.current,
          true,
        );
        historyRef.current = [seed];
        historyCursorRef.current = 0;
      }
      const cursor = historyCursorRef.current;
      if (cursor < historyRef.current.length - 1) {
        const dropped = historyRef.current.slice(cursor + 1);
        historyRef.current = historyRef.current.slice(0, cursor + 1);
        for (const entry of dropped) dropOwnedEntry(entry);
      }
      const current = pathRef.current;
      if (!current) return;
      const entry = await snapshotState(
        current,
        pageIndex,
        dirtyRef.current,
        saveTargetRef.current,
        mustCopy,
      );
      historyRef.current = [...historyRef.current, entry];
      historyCursorRef.current = historyRef.current.length - 1;
      while (historyRef.current.length > HISTORY_LIMIT) {
        const dropped = historyRef.current.shift();
        historyCursorRef.current = Math.max(0, historyCursorRef.current - 1);
        if (dropped) {
          if (cleanEntryRef.current === dropped) cleanEntryRef.current = null;
          dropOwnedEntry(dropped);
        }
      }
      publishHistory();
    } catch (err) {
      setStatus(String(err));
    }
  }

  async function noteSaved() {
    const entry = historyRef.current[historyCursorRef.current];
    const current = pathRef.current;
    if (!entry || !current) return;
    try {
      const copy = await snapshotState(
        current,
        pageRef.current,
        false,
        saveTargetRef.current,
        true,
      );
      if (entry.owned && entry.file !== copy.file) dropOwnedEntry(entry);
      entry.file = copy.file;
      entry.owned = copy.owned;
      entry.page = pageRef.current;
      entry.dirty = false;
      entry.saveTarget = saveTargetRef.current;
      cleanEntryRef.current = entry;
      publishHistory();
    } catch (err) {
      setStatus(String(err));
    }
  }

  async function restoreHistoryEntry(entry: HistoryEntry) {
    await ensureWorkRoot();
    const restored = workOut("history-restore");
    await invoke("fs_copy", { from: entry.file, to: restored });
    setPath(restored);
    pathRef.current = restored;
    setSaveTarget(entry.saveTarget);
    saveTargetRef.current = entry.saveTarget;
    const dirtyNow = cleanEntryRef.current !== entry;
    setDirty(dirtyNow);
    dirtyRef.current = dirtyNow;
    clearInkPreview();
    await refresh(restored, entry.page);
  }

  async function withHistoryLock(fn: () => Promise<void>) {
    let releaseMutation: () => void = () => undefined;
    const previousMutation = mutationTailRef.current;
    mutationTailRef.current = new Promise<void>((resolve) => {
      releaseMutation = resolve;
    });
    await previousMutation;
    try {
      await fn();
    } finally {
      releaseMutation();
    }
  }

  function dropInProgressStroke() {
    if (!drawingRef.current && strokeRef.current.length === 0) return;
    drawingRef.current = false;
    strokeRef.current = [];
    setStroke([]);
  }

  async function drainInkQueue() {
    for (;;) {
      const pending = inkQueueRef.current;
      await pending;
      if (inkQueueRef.current === pending) return;
    }
  }

  function beginRestore() {
    restoringRef.current = true;
    restoreGateRef.current = new Promise<void>((resolve) => {
      releaseRestoreRef.current = resolve;
    });
  }

  function endRestore() {
    restoringRef.current = false;
    releaseRestoreRef.current();
    releaseRestoreRef.current = () => undefined;
  }

  async function doUndo() {
    dropInProgressStroke();
    beginRestore();
    try {
      await drainInkQueue();
      await withHistoryLock(async () => {
        if (historyCursorRef.current <= 0 || historyRef.current.length === 0) {
          publishHistory();
          return;
        }
        setBusy(true);
        setStatus(
          `${t(localeRef.current, "working")} ${t(localeRef.current, "undo")}`,
        );
        const previousCursor = historyCursorRef.current;
        try {
          historyGenRef.current += 1;
          historyCursorRef.current = previousCursor - 1;
          const entry = historyRef.current[historyCursorRef.current];
          await restoreHistoryEntry(entry);
          publishHistory();
          setStatus(t(localeRef.current, "undoneStatus"));
        } catch (e) {
          historyCursorRef.current = previousCursor;
          publishHistory();
          setStatus(String(e));
        } finally {
          setBusy(false);
        }
      });
    } finally {
      endRestore();
    }
  }

  async function doRedo() {
    dropInProgressStroke();
    beginRestore();
    try {
      await drainInkQueue();
      await withHistoryLock(async () => {
        if (historyCursorRef.current >= historyRef.current.length - 1) {
          publishHistory();
          return;
        }
        setBusy(true);
        setStatus(
          `${t(localeRef.current, "working")} ${t(localeRef.current, "redo")}`,
        );
        const previousCursor = historyCursorRef.current;
        try {
          historyGenRef.current += 1;
          historyCursorRef.current = previousCursor + 1;
          const entry = historyRef.current[historyCursorRef.current];
          await restoreHistoryEntry(entry);
          publishHistory();
          setStatus(t(localeRef.current, "redoneStatus"));
        } catch (e) {
          historyCursorRef.current = previousCursor;
          publishHistory();
          setStatus(String(e));
        } finally {
          setBusy(false);
        }
      });
    } finally {
      endRestore();
    }
  }
  undoRedoRef.current = { undo: doUndo, redo: doRedo };

  async function applyMutation(
    label: string,
    write: (out: string) => Promise<void>,
    pageAfter?: number,
    opts?: {
      clearSaveTarget?: boolean;
      /** Explicit output path (e.g. Documents/scan/scan-….pdf). */
      outPath?: string;
      /** After write, bind Save to outPath (scanned files land in Documents/scan). */
      bindSaveTarget?: boolean;
    },
  ): Promise<string | undefined> {
    let releaseMutation: () => void = () => {};
    const previousMutation = mutationTailRef.current;
    mutationTailRef.current = new Promise<void>((resolve) => {
      releaseMutation = resolve;
    });
    await previousMutation;
    try {
      return await applyMutationNow(label, write, pageAfter, opts);
    } finally {
      releaseMutation();
    }
  }

  async function applyMutationNow(
    label: string,
    write: (out: string) => Promise<void>,
    pageAfter?: number,
    opts?: {
      clearSaveTarget?: boolean;
      outPath?: string;
      bindSaveTarget?: boolean;
    },
  ): Promise<string | undefined> {
    if (
      !pathRef.current &&
      !path &&
      !opts?.clearSaveTarget &&
      !opts?.outPath &&
      !opts?.bindSaveTarget
    ) {
      return undefined;
    }
    // Windows: app_work_dir may have failed at startup (HOME unset); retry here.
    if (!opts?.outPath) {
      try {
        await ensureWorkRoot();
      } catch (err) {
        setStatus(String(err));
        return undefined;
      }
    }
    const out = opts?.outPath ?? workOut(label);
    const beforePath = pathRef.current || path;
    const pageRecorded = pageAfter ?? pageRef.current;
    const mustCopy = Boolean(opts?.outPath || opts?.bindSaveTarget);
    const ok = await withWork(label, async () => {
      await write(out);
      setPath(out);
      pathRef.current = out;
      if (opts?.bindSaveTarget) {
        setSaveTarget(out);
        saveTargetRef.current = out;
        setDirty(false);
        dirtyRef.current = false;
      } else if (opts?.clearSaveTarget) {
        setSaveTarget(null);
        saveTargetRef.current = null;
        setDirty(true);
        dirtyRef.current = true;
      } else {
        setDirty(true);
        dirtyRef.current = true;
      }
      await refresh(out, pageAfter ?? page);
      if (wantDefaultZoomRef.current) {
        scheduleDefaultZoom();
      }
    });
    if (ok) {
      await recordMutation(beforePath, pageRecorded, mustCopy);
      if (opts?.bindSaveTarget) {
        const entry = historyRef.current[historyCursorRef.current];
        if (entry) cleanEntryRef.current = entry;
        publishHistory();
      }
    }
    return ok ? out : undefined;
  }

  async function doSave() {
    if (!path) return;
    await drainInkQueue();
    await mutationTailRef.current;
    if (!saveTarget) {
      await doSaveAs();
      return;
    }
    if (needsUriExport(saveTarget)) {
      // content:// Save target: write the working copy back through SAF.
      await withWork("save", async () => {
        await drainInkQueue();
        const from = pathRef.current || path;
        await exportWorkingCopy(from, saveTarget);
        setDirty(false);
        dirtyRef.current = false;
        await refresh(from, page);
        await noteSaved();
        setStatus(t(locale, "savedStatus"));
      });
      return;
    }
    await withWork("save", async () => {
      await drainInkQueue();
      const from = pathRef.current || path;
      await invoke("fs_copy", { from, to: saveTarget });
      setPath(saveTarget);
      pathRef.current = saveTarget;
      setDirty(false);
      dirtyRef.current = false;
      await refresh(saveTarget, page);
      await noteSaved();
      setStatus(t(locale, "savedStatus"));
    });
  }

  async function doSaveAs() {
    if (!path) return;
    await drainInkQueue();
    await mutationTailRef.current;
    const suggested =
      saveTarget && !isUriPath(saveTarget)
        ? saveTarget
        : path.endsWith(".pdf") && !isUriPath(path)
          ? path
          : `${workRoot || "document"}/document.pdf`;
    const dest = await saveAsDialog(suggested);
    if (!dest) return;
    await withWork("save-as", async () => {
      await drainInkQueue();
      const from = pathRef.current || path;
      if (isUriPath(dest) || isUriPath(from)) {
        await exportWorkingCopy(from, dest);
      } else {
        await invoke("fs_copy", { from, to: dest });
      }
      setSaveTarget(dest);
      saveTargetRef.current = dest;
      if (!isUriPath(dest)) {
        setPath(dest);
        pathRef.current = dest;
        setDirty(false);
        dirtyRef.current = false;
        await refresh(dest, page);
      } else {
        // Stay on cache working copy; Save target is the SAF URI.
        setDirty(false);
        dirtyRef.current = false;
        await refresh(from, page);
      }
      await noteSaved();
      setStatus(`${t(locale, "savedStatus")}: ${dest}`);
    });
  }

  async function reloadDoc() {
    if (!path) return;
    const target = saveTarget || path;
    if (!(await confirmDiscard())) return;
    clearInkPreview();
    setBusy(true);
    try {
      // content:// cannot be opened by MuPDF — rematerialize into cache.
      const workPath = await materializeForEdit(target);
      setPath(workPath);
      pathRef.current = workPath;
      const reloadSaveTarget = isUriPath(target) ? target : workPath;
      setSaveTarget(reloadSaveTarget);
      saveTargetRef.current = reloadSaveTarget;
      setDirty(false);
      dirtyRef.current = false;
      clearHistory();
      await refresh(workPath, page);
      await seedHistory(workPath, pageRef.current);
      setStatus(`${t(locale, "done")}: ${workPath}`);
    } catch (e) {
      setStatus(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function findHitsFrom(src: string, start: number): Promise<{ page: number; hits: SearchHit[] } | null> {
    const q = needle.trim();
    if (!q) return null;
    const count = await invoke<number>("pdf_page_count", { path: src });
    if (count < 1) return null;
    for (let i = 0; i < count; i++) {
      const idx = (start + i) % count;
      const hits = await invoke<SearchHit[]>("pdf_search_page", {
        path: src,
        page: idx,
        needle: q,
      });
      if (hits.length) return { page: idx, hits };
    }
    return null;
  }

  async function applyEdit() {
    if (!path) return;
    const q = needle.trim();
    if (!q) {
      setStatus(t(locale, "findNeedQuery"));
      return;
    }
    const src = pathRef.current || path;
    let target = pageRef.current;
    try {
      const current = await invoke<SearchHit[]>("pdf_search_page", {
        path: src,
        page: target,
        needle: q,
      });
      if (!current.length) {
        const found = await findHitsFrom(src, target);
        if (!found) {
          setFindHits([]);
          setStatus(t(locale, "findNoText"));
          return;
        }
        target = found.page;
      }
    } catch (err) {
      setStatus(String(err));
      return;
    }
    await applyMutation(
      "edit",
      async (out) => {
        await invoke("pdf_edit_text", {
          req: {
            path: pathRef.current || path,
            page: target,
            needle: q,
            replacement,
            outPath: out,
          },
        });
      },
      target,
    );
  }

  async function doFind() {
    if (!path) return;
    const q = needle.trim();
    if (!q) {
      setFindHits([]);
      setStatus(t(locale, "findNeedQuery"));
      return;
    }
    await withWork("find", async () => {
      const src = pathRef.current || path;
      const found = await findHitsFrom(src, pageRef.current);
      if (!found) {
        setFindHits([]);
        setStatus(`0 ${t(locale, "hits")}`);
        return;
      }
      if (found.page !== pageRef.current) {
        await refresh(src, found.page);
      }
      setFindHits(found.hits);
      setStatus(
        `${found.hits.length} ${t(locale, "hits")} · ${t(locale, "page")} ${found.page + 1}`,
      );
    });
  }

  async function doHighlight() {
    if (!path) return;
    const rects = selectedWords.map((w) => ({
      x0: Math.min(w.x0, w.x1),
      y0: Math.min(w.y0, w.y1),
      x1: Math.max(w.x0, w.x1),
      y1: Math.max(w.y0, w.y1),
    }));
    if (!rects.length && !needle.trim()) {
      setStatus(t(locale, "highlightNeedTarget"));
      return;
    }
    await applyMutation("highlight", async (out) => {
      await invoke("pdf_annotate_highlight", {
        req: {
          path: pathRef.current || path,
          page: pageRef.current,
          needle: needle.trim(),
          rects,
          outPath: out,
        },
      });
    });
  }

  async function doNote() {
    if (!path) return;
    await applyMutation("note", async (out) => {
      await invoke("pdf_annotate_note", {
        req: {
          path: pathRef.current || path,
          page,
          x: 72,
          y: 72,
          contents: "Scriptura note",
          outPath: out,
        },
      });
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

  function pdfRectToCss(box: { x: number; y: number; w: number; h: number }) {
    if (!render || !frameRef.current) {
      return { left: 0, top: 0, width: 0, height: 0 };
    }
    const frame = frameRef.current.getBoundingClientRect();
    const sx = frame.width / render.width;
    const sy = frame.height / render.height;
    return {
      left: (box.x / PDF_SCALE) * sx,
      top: (box.y / PDF_SCALE) * sy,
      width: (box.w / PDF_SCALE) * sx,
      height: (box.h / PDF_SCALE) * sy,
    };
  }

  function applyZoom(nextZoom: number, clientX?: number, clientY?: number) {
    const pane = canvasPaneRef.current;
    const prev = zoomRef.current;
    const z = clampZoom(nextZoom);
    if (z === prev) return;
    if (
      pane &&
      clientX != null &&
      clientY != null &&
      Number.isFinite(clientX) &&
      Number.isFinite(clientY)
    ) {
      const paneRect = pane.getBoundingClientRect();
      const offsetX = clientX - paneRect.left;
      const offsetY = clientY - paneRect.top;
      const contentX = pane.scrollLeft + offsetX;
      const contentY = pane.scrollTop + offsetY;
      const ratio = z / prev;
      zoomRef.current = z;
      setZoom(z);
      requestAnimationFrame(() => {
        pane.scrollLeft = contentX * ratio - offsetX;
        pane.scrollTop = contentY * ratio - offsetY;
      });
      return;
    }
    zoomRef.current = z;
    setZoom(z);
  }

  function zoomIn() {
    applyZoom(nextZoomStep(zoomRef.current, 1));
  }

  function zoomOut() {
    applyZoom(nextZoomStep(zoomRef.current, -1));
  }

  function zoomReset() {
    applyZoom(1);
  }

  function zoomFitWidth() {
    const pane = canvasPaneRef.current;
    if (!pane || !render) return;
    const pad = 40;
    applyZoom((pane.clientWidth - pad) / render.width);
  }

  function zoomFitPage() {
    const pane = canvasPaneRef.current;
    if (!pane || !render) return;
    const pad = 40;
    const zw = (pane.clientWidth - pad) / render.width;
    const zh = (pane.clientHeight - pad) / render.height;
    applyZoom(Math.min(zw, zh));
  }

  function normalizePdfRect(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
  ): { x: number; y: number; w: number; h: number } {
    const x = Math.min(x0, x1);
    const y = Math.min(y0, y1);
    return { x, y, w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) };
  }

  function clearTextBoxUi() {
    setTextDrag(null);
    setTextBox(null);
    setEditTarget(null);
    setBoxText("");
  }

  function beginTextBoxEdit(box: { x: number; y: number; w: number; h: number }) {
    setTextDrag(null);
    setEditTarget(null);
    setTextBox(box);
    setBoxText(insertText);
    setStatus(t(locale, "insertTextDragHint"));
  }

  function unionHits(
    hits: { x0: number; y0: number; x1: number; y1: number }[],
  ): { x0: number; y0: number; x1: number; y1: number } {
    return hits.reduce(
      (acc, h) => ({
        x0: Math.min(acc.x0, h.x0, h.x1),
        y0: Math.min(acc.y0, h.y0, h.y1),
        x1: Math.max(acc.x1, h.x0, h.x1),
        y1: Math.max(acc.y1, h.y0, h.y1),
      }),
      {
        x0: Math.min(hits[0].x0, hits[0].x1),
        y0: Math.min(hits[0].y0, hits[0].y1),
        x1: Math.max(hits[0].x0, hits[0].x1),
        y1: Math.max(hits[0].y0, hits[0].y1),
      },
    );
  }

  /** Double-click / FreeText: edit only the hit-tested object. */
  function beginExistingTextEdit(hit: TextHit) {
    setDrawMode(false);
    setPlaceMode("none");
    setTextDrag(null);
    setSelectedWords([]);
    const fs = Math.round(hit.fontsize) || 12;
    const exact = {
      x0: Math.min(hit.x0, hit.x1),
      y0: Math.min(hit.y0, hit.y1),
      x1: Math.max(hit.x0, hit.x1),
      y1: Math.max(hit.y0, hit.y1),
    };
    // FreeText box: keep the annotation rect as the object bounds.
    const box = hit.annotXref
      ? {
          x: exact.x0,
          y: exact.y0,
          w: Math.max(exact.x1 - exact.x0, fs * 4),
          h: Math.max(exact.y1 - exact.y0, fs * 1.35),
        }
      : fitTextOverlayBox(hit.text, fs, exact);
    setEditTarget({
      rects: [exact],
      annotXref: hit.annotXref ?? null,
    });
    setTextBox(box);
    setBoxText(hit.text);
    setInsertFontSize(fs);
    setStatus(
      hit.annotXref
        ? t(locale, "editTextBoxHint")
        : t(locale, "editTextHint"),
    );
  }

  /** Drag-select: one edit field covering the whole selection. */
  function beginSelectionEdit(words: TextHit[]) {
    if (!words.length) return;
    setDrawMode(false);
    setPlaceMode("none");
    setTextDrag(null);
    const fs =
      Math.round(
        words.reduce((s, w) => s + (w.fontsize || 12), 0) / words.length,
      ) || 12;
    const rects = words.map((w) => ({
      x0: Math.min(w.x0, w.x1),
      y0: Math.min(w.y0, w.y1),
      x1: Math.max(w.x0, w.x1),
      y1: Math.max(w.y0, w.y1),
    }));
    const uni = unionHits(rects);
    const text = selectionText(words);
    const box = fitTextOverlayBox(text, fs, uni);
    setEditTarget({ rects, annotXref: null });
    setTextBox(box);
    setBoxText(text);
    setInsertFontSize(fs);
    setSelectedWords(words);
    setStatus(
      words.length > 1
        ? t(locale, "editSelectionHint")
        : t(locale, "editTextHint"),
    );
  }

  async function commitTextBox() {
    if (!path || !textBox) return;
    if (editTarget) {
      // Empty content while editing = delete the run(s) / FreeText.
      if (!boxText.trim()) {
        await deleteTextBox();
        return;
      }
      const primary = editTarget.rects[0];
      const extra = editTarget.rects.slice(1);
      await applyMutation("edit-text", async (out) => {
        await invoke("pdf_replace_text_at", {
          req: {
            path: pathRef.current || path,
            page,
            x0: primary.x0,
            y0: primary.y0,
            x1: primary.x1,
            y1: primary.y1,
            replacement: boxText,
            fontsize: insertFontSize,
            annotXref: editTarget.annotXref ?? null,
            redactRects: extra,
            outPath: out,
          },
        });
        clearTextBoxUi();
        setSelectedWords([]);
        setPlaceMode("none");
      });
      return;
    }
    const content = boxText.trim() ? boxText : insertText;
    if (!content.trim()) {
      setStatus(t(locale, "insertTextContent"));
      boxInputRef.current?.focus();
      return;
    }
    const { x, y, w, h } = textBox;
    await applyMutation("insert-text", async (out) => {
      await invoke("pdf_insert_text", {
        req: {
          path: pathRef.current || path,
          page,
          x,
          y,
          text: content,
          fontsize: insertFontSize,
          width: w,
          height: h,
          outPath: out,
        },
      });
      clearTextBoxUi();
      setPlaceMode("none");
    });
  }

  async function deleteTextBox() {
    if (!path || !editTarget) return;
    const primary = editTarget.rects[0];
    const extra = editTarget.rects.slice(1);
    await applyMutation("delete-text", async (out) => {
      await invoke("pdf_replace_text_at", {
        req: {
          path: pathRef.current || path,
          page,
          x0: primary.x0,
          y0: primary.y0,
          x1: primary.x1,
          y1: primary.y1,
          replacement: "",
          fontsize: insertFontSize,
          annotXref: editTarget.annotXref ?? null,
          redactRects: extra,
          outPath: out,
        },
      });
      clearTextBoxUi();
      setSelectedWords([]);
      setPlaceMode("none");
    });
  }

  function wordsInRect(rect: {
    x0: number;
    y0: number;
    x1: number;
    y1: number;
  }): TextHit[] {
    const norm = {
      x0: Math.min(rect.x0, rect.x1),
      y0: Math.min(rect.y0, rect.y1),
      x1: Math.max(rect.x0, rect.x1),
      y1: Math.max(rect.y0, rect.y1),
    };
    return pageWords.filter((w) =>
      rectsOverlap(norm, { x0: w.x0, y0: w.y0, x1: w.x1, y1: w.y1 }),
    );
  }

  function selectionText(words: TextHit[]): string {
    return words.map((w) => w.text).join(" ");
  }

  async function copySelection(words: TextHit[] = selectedWords) {
    const text = selectionText(words).trim();
    if (!text) {
      setStatus(t(locale, "selectionEmpty"));
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      setStatus(`${t(locale, "copiedStatus")}: ${text.slice(0, 80)}`);
    } catch (err) {
      setStatus(String(err));
    }
  }

  async function placeSignatureBox(box: {
    x: number;
    y: number;
    w: number;
    h: number;
  }) {
    if (!path || !activeSignature) return;
    let w = Math.max(box.w, 48);
    let h = Math.max(box.h, 18);
    // Fit inside the drag rect without stretching the ink (object-fit: contain).
    if (sigAspect > 0) {
      const boxAspect = w / h;
      if (boxAspect > sigAspect) {
        w = h * sigAspect;
      } else {
        h = w / sigAspect;
      }
      w = Math.max(w, 48);
      h = Math.max(h, 18);
    }
    await applyMutation("sign", async (out) => {
      await invoke("pdf_insert_image", {
        req: {
          path: pathRef.current || path,
          page,
          imagePath: activeSignature.path,
          x: box.x,
          y: box.y,
          width: w,
          height: h,
          outPath: out,
        },
      });
      setPlaceMode("none");
      setSigDrag(null);
      setStatus(t(locale, "done"));
    });
  }

  function cancelSignaturePlace() {
    setPlaceMode((m) => (m === "signature" ? "none" : m));
    sigDragRef.current = null;
    setSigDrag(null);
    setActiveSignature(null);
    setSigAspect(0);
    setStatus(t(locale, "signPlaceCancel"));
  }

  async function onPageDoubleClick(e: React.MouseEvent) {
    if (!path || busy || textDrag || sigDrag) return;
    if (
      placeMode === "text" ||
      placeMode === "image" ||
      placeMode === "signature" ||
      drawMode
    ) {
      return;
    }
    const pt = clientToPdf(e.clientX, e.clientY);
    if (!pt) return;
    setSelectDrag(null);
    // If a multi-run selection is active and the click is inside it, edit as one.
    if (selectedWords.length > 1) {
      const uni = unionHits(selectedWords);
      if (
        pt[0] >= uni.x0 &&
        pt[0] <= uni.x1 &&
        pt[1] >= uni.y0 &&
        pt[1] <= uni.y1
      ) {
        beginSelectionEdit(selectedWords);
        return;
      }
    }
    try {
      // Scoped: only the hit-tested FreeText box or content run.
      const hit = await invoke<TextHit | null>("pdf_hit_test_text", {
        path,
        page,
        x: pt[0],
        y: pt[1],
      });
      if (!hit) {
        setStatus(t(locale, "editTextNoHit"));
        return;
      }
      beginExistingTextEdit(hit);
    } catch (err) {
      setStatus(String(err));
    }
  }

  async function placeImageAt(clientX: number, clientY: number) {
    if (!path || placeMode !== "image") return;
    const pt = clientToPdf(clientX, clientY);
    if (!pt) return;
    const [x, y] = pt;
    if (!insertImagePath) {
      setStatus(t(locale, "insertImagePick"));
      return;
    }
    await applyMutation("insert-image", async (out) => {
      await invoke("pdf_insert_image", {
        req: {
          path: pathRef.current || path,
          page,
          imagePath: insertImagePath,
          x,
          y,
          width: null,
          height: null,
          outPath: out,
        },
      });
      setPlaceMode("none");
    });
  }

  function onPointerDown(e: React.PointerEvent) {
    if (pinchActiveRef.current) return;
    if (textBox) return;
    gestureDoneRef.current = false;
    if (placeMode === "text") {
      e.preventDefault();
      const pt = clientToPdf(e.clientX, e.clientY);
      if (!pt) return;
      try {
        (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
      } catch {
        /* capture is optional; window tracking continues the drag */
      }
      const next = { x0: pt[0], y0: pt[1], x1: pt[0], y1: pt[1] };
      textDragRef.current = next;
      setTextDrag(next);
      return;
    }
    if (placeMode === "signature") {
      e.preventDefault();
      const pt = clientToPdf(e.clientX, e.clientY);
      if (!pt) return;
      try {
        (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
      } catch {
        /* capture is optional */
      }
      const next = { x0: pt[0], y0: pt[1], x1: pt[0], y1: pt[1] };
      sigDragRef.current = next;
      setSigDrag(next);
      return;
    }
    if (placeMode === "image") {
      e.preventDefault();
      gestureDoneRef.current = true;
      placeImageAt(e.clientX, e.clientY).catch((err) => setStatus(String(err)));
      return;
    }
    if (drawMode) {
      const pt = clientToPdf(e.clientX, e.clientY);
      if (!pt) return;
      try {
        (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
      } catch {
        /* capture is optional */
      }
      drawingRef.current = true;
      strokeRef.current = [pt];
      setStroke([pt]);
      return;
    }
    // Idle: drag to select PDF text.
    const pt = clientToPdf(e.clientX, e.clientY);
    if (!pt) return;
    try {
      (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    } catch {
      /* capture is optional */
    }
    const next = { x0: pt[0], y0: pt[1], x1: pt[0], y1: pt[1] };
    selectDragRef.current = next;
    setSelectDrag(next);
    setSelectedWords([]);
  }

  function onPointerMoveAt(clientX: number, clientY: number) {
    if (pinchActiveRef.current) return;
    const textDragNow = textDragRef.current;
    if (textDragNow) {
      const pt = clientToPdf(clientX, clientY);
      if (!pt) return;
      const next = { ...textDragNow, x1: pt[0], y1: pt[1] };
      textDragRef.current = next;
      setTextDrag(next);
      return;
    }
    const sigDragNow = sigDragRef.current;
    if (sigDragNow) {
      const pt = clientToPdf(clientX, clientY);
      if (!pt) return;
      const next = { ...sigDragNow, x1: pt[0], y1: pt[1] };
      sigDragRef.current = next;
      setSigDrag(next);
      return;
    }
    const selectDragNow = selectDragRef.current;
    if (selectDragNow) {
      const pt = clientToPdf(clientX, clientY);
      if (!pt) return;
      const next = { ...selectDragNow, x1: pt[0], y1: pt[1] };
      selectDragRef.current = next;
      setSelectDrag(next);
      setSelectedWords(wordsInRect(next));
      return;
    }
    if (!drawMode || !drawingRef.current || placeMode !== "none") return;
    const pt = clientToPdf(clientX, clientY);
    if (!pt) return;
    const last = strokeRef.current[strokeRef.current.length - 1];
    if (last && last[0] === pt[0] && last[1] === pt[1]) return;
    strokeRef.current = [...strokeRef.current, pt];
    setStroke(strokeRef.current);
  }

  function onPointerMove(e: React.PointerEvent) {
    onPointerMoveAt(e.clientX, e.clientY);
  }

  function clearInkPreview() {
    drawingRef.current = false;
    strokeRef.current = [];
    setStroke([]);
    keptStrokesRef.current = [];
    setKeptStrokes([]);
  }

  function publishKeptStrokes() {
    setKeptStrokes(
      keptStrokesRef.current.map(({ id, points }) => ({ id, points })),
    );
  }

  function queueInkCommit(
    id: number,
    points: [number, number][],
    pageIndex: number,
  ) {
    keptStrokesRef.current = keptStrokesRef.current.map((s) =>
      s.id === id ? { ...s, queued: true } : s,
    );
    const startedGen = historyGenRef.current;
    const queuedDuringRestore = restoringRef.current;
    inkQueueRef.current = inkQueueRef.current
      .then(async () => {
        if (queuedDuringRestore) {
          await restoreGateRef.current;
        } else if (startedGen !== historyGenRef.current) {
          keptStrokesRef.current = keptStrokesRef.current.filter(
            (s) => s.id !== id,
          );
          publishKeptStrokes();
          return;
        }
        const src = pathRef.current;
        if (!src || points.length < 2) return;
        if (!queuedDuringRestore && startedGen !== historyGenRef.current) {
          keptStrokesRef.current = keptStrokesRef.current.filter(
            (s) => s.id !== id,
          );
          publishKeptStrokes();
          return;
        }
        const out = await applyMutation(
          "ink",
          async (dest) => {
            await invoke("pdf_annotate_ink", {
              req: {
                path: pathRef.current || src,
                page: pageIndex,
                strokes: [points],
                outPath: dest,
              },
            });
          },
          pageIndex,
        );
        if (out) {
          keptStrokesRef.current = keptStrokesRef.current.filter(
            (s) => s.id !== id,
          );
          publishKeptStrokes();
        } else {
          keptStrokesRef.current = keptStrokesRef.current.map((s) =>
            s.id === id ? { ...s, queued: false } : s,
          );
        }
      })
      .catch(() => {
        keptStrokesRef.current = keptStrokesRef.current.map((s) =>
          s.id === id ? { ...s, queued: false } : s,
        );
      });
  }

  function finishInkStroke(end?: [number, number]) {
    if (!drawingRef.current) return;
    drawingRef.current = false;
    let finished = strokeRef.current;
    if (end) {
      const last = finished[finished.length - 1];
      if (!last || last[0] !== end[0] || last[1] !== end[1]) {
        finished = [...finished, end];
      }
    }
    if (finished.length === 1) {
      finished = [
        finished[0],
        [finished[0][0] + 0.6, finished[0][1] + 0.6],
      ];
    }
    strokeRef.current = [];
    setStroke([]);
    if (finished.length < 2) return;
    inkStrokeSeq.current += 1;
    const id = inkStrokeSeq.current;
    keptStrokesRef.current = [
      ...keptStrokesRef.current,
      { id, points: finished, queued: false },
    ];
    publishKeptStrokes();
    queueInkCommit(id, finished, pageRef.current);
  }

  function onPointerUp(endX?: number, endY?: number) {
    if (pinchActiveRef.current) return;
    if (gestureDoneRef.current) return;
    gestureDoneRef.current = true;
    const textDrag = textDragRef.current;
    const sigDrag = sigDragRef.current;
    const selectDrag = selectDragRef.current;
    if (textDrag) {
      textDragRef.current = null;
      let box = normalizePdfRect(
        textDrag.x0,
        textDrag.y0,
        textDrag.x1,
        textDrag.y1,
      );
      // Click without a real drag → default-sized empty box.
      if (box.w < 12 || box.h < 12) {
        box = {
          x: textDrag.x0,
          y: textDrag.y0,
          w: Math.max(160, insertFontSize * 12),
          h: Math.max(insertFontSize * 2.4, 28),
        };
      }
      beginTextBoxEdit(box);
      return;
    }
    if (sigDrag) {
      let box = normalizePdfRect(sigDrag.x0, sigDrag.y0, sigDrag.x1, sigDrag.y1);
      if (box.w < 24 || box.h < 12) {
        box = { x: sigDrag.x0, y: sigDrag.y0, w: 160, h: 48 };
      }
      sigDragRef.current = null;
      setSigDrag(null);
      placeSignatureBox(box).catch((err) => setStatus(String(err)));
      return;
    }
    if (selectDrag) {
      selectDragRef.current = null;
      const box = normalizePdfRect(
        selectDrag.x0,
        selectDrag.y0,
        selectDrag.x1,
        selectDrag.y1,
      );
      setSelectDrag(null);
      if (box.w < 4 && box.h < 4) {
        // Treat as click — keep prior selection only if none; allow dblclick.
        return;
      }
      const words = wordsInRect({
        x0: box.x,
        y0: box.y,
        x1: box.x + box.w,
        y1: box.y + box.h,
      });
      setSelectedWords(words);
      if (words.length > 1) {
        // Multi-run highlight → one edit field for the whole selection.
        beginSelectionEdit(words);
      } else if (words.length === 1) {
        setStatus(
          `${words.length} · ${selectionText(words).slice(0, 60)}`,
        );
      }
      return;
    }
    if (drawMode) {
      const end =
        endX != null && endY != null ? clientToPdf(endX, endY) ?? undefined : undefined;
      finishInkStroke(end);
      return;
    }
    drawingRef.current = false;
  }

  async function pickInsertImage() {
    const selected = await open({
      multiple: false,
      filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp"] }],
    });
    const picked = normalizeDialogPath(selected);
    if (picked) {
      const [local] = await materializeImages([picked]);
      setInsertImagePath(local ?? picked);
      setDrawMode(false);
      setPlaceMode("image");
      clearTextBoxUi();
      setStatus(t(locale, "placeImageHint"));
    }
  }

  async function doInsertBlankPage() {
    if (!path) return;
    const at = Math.min(page + 1, pageCount);
    await applyMutation(
      "blank-page",
      async (out) => {
        await invoke("pdf_insert_blank_page", {
          req: {
            path: pathRef.current || path,
            atPage: at,
            width: null,
            height: null,
            outPath: out,
          },
        });
      },
      at,
    );
  }

  function enablePlaceText() {
    setDrawMode(false);
    setSelectedWords([]);
    setSelectDrag(null);
    setPlaceMode((m) => {
      if (m === "text") {
        clearTextBoxUi();
        return "none";
      }
      clearTextBoxUi();
      return "text";
    });
    setStatus(t(locale, "insertTextDragHint"));
  }

  useEffect(() => {
    if (!textBox) return;
    const id = window.setTimeout(() => boxInputRef.current?.focus(), 0);
    return () => window.clearTimeout(id);
  }, [textBox]);

  // After the overlay grows, a leftover scroll offset can shift every glyph
  // out of the clipped field. Reset once the new size is in place. When the
  // box already fits the string, the caret stays visible at scroll origin.
  useLayoutEffect(() => {
    const el = boxInputRef.current;
    if (!el || !textBox) return;
    el.scrollLeft = 0;
    el.scrollTop = 0;
  }, [textBox, boxText, zoom, insertFontSize]);

  useEffect(() => {
    if (!textBox) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        clearTextBoxUi();
        setStatus(t(locale, "insertTextDragHint"));
      } else if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) {
        ev.preventDefault();
        commitTextBox().catch((err) => setStatus(String(err)));
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [textBox, boxText, insertText, insertFontSize, path, page, locale]);

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (textBox || signModalOpen) return;
      const mod = ev.ctrlKey || ev.metaKey;
      if (mod && (ev.key.toLowerCase() === "z" || ev.key.toLowerCase() === "y")) {
        const target = ev.target as HTMLElement | null;
        const tag = target?.tagName;
        if (
          tag === "INPUT" ||
          tag === "TEXTAREA" ||
          tag === "SELECT" ||
          target?.isContentEditable
        ) {
          return;
        }
        ev.preventDefault();
        const redo =
          ev.key.toLowerCase() === "y" ||
          (ev.key.toLowerCase() === "z" && ev.shiftKey);
        const action = redo ? undoRedoRef.current.redo : undoRedoRef.current.undo;
        action().catch((err) => setStatus(String(err)));
        return;
      }
      if (mod && ev.key.toLowerCase() === "c") {
        if (!selectedWords.length) return;
        ev.preventDefault();
        copySelection().catch((err) => setStatus(String(err)));
      }
      if (mod && (ev.key === "=" || ev.key === "+")) {
        ev.preventDefault();
        zoomIn();
      }
      if (mod && ev.key === "-") {
        ev.preventDefault();
        zoomOut();
      }
      if (mod && ev.key === "0") {
        ev.preventDefault();
        zoomReset();
      }
      if (ev.key === "Escape") {
        if (placeMode === "signature" || sigDrag) {
          ev.preventDefault();
          cancelSignaturePlace();
          return;
        }
        if (placeMode === "image") {
          ev.preventDefault();
          setPlaceMode("none");
          return;
        }
        if (selectedWords.length) {
          setSelectedWords([]);
        }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [selectedWords, textBox, locale, placeMode, sigDrag, signModalOpen]);

  // Optional pinch zoom. Toolbar + / − stay the required 1% touch controls.
  useEffect(() => {
    const pane = canvasPaneRef.current;
    if (!pane) return;

    const distanceOf = () => {
      const pts = [...pinchPointersRef.current.values()];
      if (pts.length < 2) return 0;
      const dx = pts[0].x - pts[1].x;
      const dy = pts[0].y - pts[1].y;
      return Math.hypot(dx, dy);
    };
    const midpoint = () => {
      const pts = [...pinchPointersRef.current.values()];
      if (pts.length < 2) return null;
      return {
        x: (pts[0].x + pts[1].x) / 2,
        y: (pts[0].y + pts[1].y) / 2,
      };
    };
    const endPinchIfIdle = () => {
      if (pinchPointersRef.current.size >= 2) return;
      pinchRef.current = null;
      pinchActiveRef.current = false;
    };

    const onDown = (ev: PointerEvent) => {
      if (ev.pointerType !== "touch") return;
      pinchPointersRef.current.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      if (pinchPointersRef.current.size < 2) return;
      pinchActiveRef.current = true;
      drawingRef.current = false;
      strokeRef.current = [];
      setStroke([]);
      const dist = distanceOf();
      if (dist > 0) pinchRef.current = { dist, zoom: zoomRef.current };
    };
    const onMove = (ev: PointerEvent) => {
      if (!pinchPointersRef.current.has(ev.pointerId)) return;
      pinchPointersRef.current.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      const start = pinchRef.current;
      if (!pinchActiveRef.current || !start || start.dist <= 0) return;
      const dist = distanceOf();
      if (dist <= 0) return;
      ev.preventDefault();
      const mid = midpoint();
      applyZoom(start.zoom * (dist / start.dist), mid?.x, mid?.y);
    };
    const onUp = (ev: PointerEvent) => {
      pinchPointersRef.current.delete(ev.pointerId);
      endPinchIfIdle();
    };

    pane.addEventListener("pointerdown", onDown);
    pane.addEventListener("pointermove", onMove, { passive: false });
    pane.addEventListener("pointerup", onUp);
    pane.addEventListener("pointercancel", onUp);
    return () => {
      pane.removeEventListener("pointerdown", onDown);
      pane.removeEventListener("pointermove", onMove);
      pane.removeEventListener("pointerup", onUp);
      pane.removeEventListener("pointercancel", onUp);
    };
  }, [render]);

  // Ctrl/Cmd + wheel zoom (non-passive so we can prevent browser page zoom).
  useEffect(() => {
    const pane = canvasPaneRef.current;
    if (!pane) return;
    const onWheel = (ev: WheelEvent) => {
      if (!(ev.ctrlKey || ev.metaKey)) return;
      ev.preventDefault();
      const dir = ev.deltaY < 0 ? 1 : -1;
      applyZoom(nextZoomStep(zoomRef.current, dir < 0 ? -1 : 1), ev.clientX, ev.clientY);
    };
    pane.addEventListener("wheel", onWheel, { passive: false });
    return () => pane.removeEventListener("wheel", onWheel);
  }, [render]);

  pointerApiRef.current = {
    move: onPointerMoveAt,
    up: (x, y) => onPointerUp(x, y),
  };

  useEffect(() => {
    const onMove = (ev: PointerEvent) => {
      const frame = frameRef.current;
      if (frame && ev.target instanceof Node && frame.contains(ev.target)) return;
      if (
        !drawingRef.current &&
        !textDragRef.current &&
        !sigDragRef.current &&
        !selectDragRef.current
      ) {
        return;
      }
      pointerApiRef.current.move(ev.clientX, ev.clientY);
    };
    const onUp = (ev: PointerEvent) => {
      const frame = frameRef.current;
      if (frame && ev.target instanceof Node && frame.contains(ev.target)) return;
      pointerApiRef.current.up(ev.clientX, ev.clientY);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, []);

  async function commitFreehand() {
    if (!pathRef.current) return;
    if (drawingRef.current) finishInkStroke();
    const retry = keptStrokesRef.current.filter(
      (s) => !s.queued && s.points.length >= 2,
    );
    const live = strokeRef.current;
    if (live.length >= 2) {
      inkStrokeSeq.current += 1;
      const id = inkStrokeSeq.current;
      keptStrokesRef.current = [
        ...keptStrokesRef.current,
        { id, points: live, queued: false },
      ];
      strokeRef.current = [];
      setStroke([]);
      publishKeptStrokes();
      queueInkCommit(id, live, pageRef.current);
    }
    for (const item of retry) {
      queueInkCommit(item.id, item.points, pageRef.current);
    }
    await inkQueueRef.current;
  }

  async function doRotate(degrees: number) {
    if (!pathRef.current && !path) return;
    // Ink commits while the page is busy, and a rotate click in that window
    // used to be dropped or could rewrite the file from before the stroke.
    // Finish pending ink first, then rotate the latest work PDF.
    await commitFreehand();
    await inkQueueRef.current;
    const src = pathRef.current || path;
    if (!src) return;
    const pageIndex = pageRef.current;
    await applyMutation(
      "rotate",
      async (out) => {
        const latest = pathRef.current || src;
        await invoke("pdf_page_ops", {
          req: {
            path: latest,
            outPath: out,
            rotatePage: pageIndex,
            rotateDegrees: degrees,
            deletePage: null,
            moveFrom: null,
            moveTo: null,
          },
        });
      },
      pageIndex,
    );
  }

  async function doDelete() {
    if (!path || pageCount < 2) return;
    await applyMutation(
      "delete",
      async (out) => {
        await invoke("pdf_page_ops", {
          req: {
            path: pathRef.current || path,
            outPath: out,
            rotatePage: null,
            rotateDegrees: null,
            deletePage: page,
            moveFrom: null,
            moveTo: null,
          },
        });
      },
      0,
    );
  }

  async function ensureOcr() {
    await withWork("ocr-packs", async () => {
      await invoke("ocr_ensure_packs");
    });
  }

  async function doOcr() {
    if (!path) return;
    if (isAndroid()) {
      setStatus(t(locale, "ocrUnavailableAndroid"));
      return;
    }
    await applyMutation(
      "ocr",
      async (out) => {
        await invoke("ocr_ensure_packs");
        await invoke("ocr_make_searchable", {
          req: {
            inputPdf: pathRef.current || path,
            outputPdf: out,
            languages: ocrLang,
            dpi: 200,
          },
        });
      },
      0,
    );
  }

  async function doImagesToPdf() {
    if (!(await confirmDiscard())) return;
    const images = await open({
      multiple: true,
      filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp"] }],
    });
    const list = (
      Array.isArray(images)
        ? images
        : typeof images === "string"
          ? [images]
          : isAndroid()
            ? []
            : [
                `${FIXTURE_ROOT}/07-page-ops/pseudo-scan-1.png`,
                `${FIXTURE_ROOT}/07-page-ops/pseudo-scan-2.jpg`,
              ]
    )
      .map((p) => normalizeDialogPath(p) ?? p)
      .filter(Boolean);
    if (!list.length) return;
    wantDefaultZoomRef.current = true;
    const localImages = await materializeImages(list);
    const out = await applyMutation(
      "images",
      async (outPath) => {
        await invoke("pdf_images_to_pdf", {
          images: localImages,
          outPath,
        });
      },
      0,
      { clearSaveTarget: true },
    );
    if (out && isAndroid()) {
      setStatus(`${t(locale, "done")}: ${t(locale, "androidSaveAsHint")}`);
    }
  }

  async function cancelScan() {
    setStatus(t(locale, "scanCancelling"));
    try {
      await invoke("scan_cancel");
    } catch (e) {
      setStatus(String(e));
    }
  }

  async function runScanBatch(opts: {
    appendTo: string | null;
    pageCount: number;
    /**
     * One-PDF mode: reuse this path so Continue appends in place.
     * Separate mode / first page: omit to allocate Documents/scan/scan-*.pdf.
     */
    sessionPath?: string | null;
  }): Promise<string | undefined> {
    if (scanInFlight) {
      setStatus(t(locale, "scanBusy"));
      return undefined;
    }
    await ensureWorkRoot();
    const autosave = uiPrefsRef.current.autosave;
    if (autosave || opts.sessionPath) {
      await ensureScanSaveRoot(uiPrefsRef.current.scanSaveDir);
    }
    // Drop old cumulative trail left in cache/work from earlier builds.
    invoke<number>("cleanup_work_scan_leftovers", {
      keepPath: opts.sessionPath ?? pathRef.current ?? null,
    }).catch(() => undefined);
    setScanInFlight(true);
    try {
      // One-PDF Continue reuses sessionPath. New files: Documents/scan when
      // autosave is on; otherwise cache work/ and leave dirty for Save As.
      const outPath =
        opts.sessionPath && opts.sessionPath.trim()
          ? opts.sessionPath.trim()
          : autosave
            ? scanFileOut()
            : workOut("scan");
      // New scan document (not Continue append) → honor default zoom.
      if (!(opts.sessionPath && opts.sessionPath.trim())) {
        wantDefaultZoomRef.current = true;
      }
      return await applyMutation(
        "scan",
        async (out) => {
          await invoke("scan_to_pdf", {
            job: {
              deviceId: scanDeviceId,
              settings: {
                dpi: scanDpi,
                colorMode: scanColorMode,
                // OCR runs once when the user chooses Done (not per page).
                ocrAfter: false,
                ocrLanguages: ocrLang,
                pageSize: scanPageSize,
              },
              appendTo: opts.appendTo,
              outputPdf: out,
              pageCount: opts.pageCount,
            },
          });
        },
        // Show the last page of the (possibly appended) document.
        9999,
        autosave || opts.sessionPath
          ? { outPath, bindSaveTarget: autosave }
          : { outPath, clearSaveTarget: true },
      );
    } finally {
      setScanInFlight(false);
    }
  }

  async function finishScanSession() {
    setScanContinueOpen(false);
    invoke("scan_cancel").catch(() => undefined);
    const wantOcr = scanPendingOcr;
    setScanPendingOcr(false);
    const doc = scanDocPathRef.current || pathRef.current;
    try {
      if (wantOcr && doc) {
        await applyMutation(
          "ocr",
          async (out) => {
            await invoke("ocr_ensure_packs");
            await invoke("ocr_make_searchable", {
              req: {
                inputPdf: doc,
                outputPdf: out,
                languages: ocrLang,
                dpi: scanDpi || 200,
              },
            });
          },
          0,
        );
      }
    } finally {
      // Keep the open PDF when Autosave was off (still under work/scan-*.pdf).
      const keep = pathRef.current || scanDocPathRef.current || null;
      invoke<number>("cleanup_work_scan_leftovers", { keepPath: keep }).catch(
        () => undefined,
      );
    }
  }
  finishScanSessionRef.current = finishScanSession;

  async function continueScanSession() {
    if (scanInFlight || busy) {
      setStatus(t(locale, "scanBusy"));
      return;
    }
    setScanContinueOpen(false);
    const mode = uiPrefsRef.current.scanContinueMode;
    if (mode === "separatePdfs") {
      // New single-page PDF only (not cumulative). Confirm before replacing open doc.
      if (!(await confirmDiscard())) {
        setScanContinueOpen(true);
        return;
      }
      const out = await runScanBatch({
        appendTo: null,
        pageCount: 1,
      });
      if (!out) return;
      scanDocPathRef.current = out;
      setScanContinueOpen(true);
      return;
    }
    // One PDF: append in place to the same Documents/scan file.
    const session = scanDocPathRef.current || pathRef.current;
    if (!session) {
      setStatus(t(locale, "scanEmpty"));
      return;
    }
    const out = await runScanBatch({
      appendTo: session,
      pageCount: 1,
      sessionPath: session,
    });
    if (!out) return;
    scanDocPathRef.current = out;
    setScanContinueOpen(true);
  }

  async function doHardwareScan() {
    if (hardwareScanUnavailable()) {
      setStatus(
        isAndroid()
          ? t(locale, "scanUnavailableAndroid")
          : t(locale, "scanUnavailableWindows"),
      );
      return;
    }
    if (!scanDeviceId) {
      setStatus(t(locale, "scanEmpty"));
      return;
    }
    if (!(await confirmDiscard())) return;
    saveScanPrefs({
      deviceId: scanDeviceId,
      dpi: scanDpi,
      colorMode: scanColorMode,
      pageSize: scanPageSize,
      pages: scanPages,
      ocrAfter: scanOcrAfter,
    });
    setScanDialogOpen(false);
    setScanPendingOcr(scanOcrAfter);
    const out = await runScanBatch({
      appendTo: null,
      pageCount: scanPages,
    });
    if (!out) return;
    scanDocPathRef.current = out;
    setScanContinueOpen(true);
  }

  async function doMerge() {
    if (!path) return;
    const other = await open({
      multiple: false,
      filters: [{ name: "PDF", extensions: ["pdf"] }],
    });
    const pickedMerge = normalizeDialogPath(other);
    if (!pickedMerge && isAndroid()) return;
    const second = await materializeForEdit(
      pickedMerge ?? `${FIXTURE_ROOT}/07-page-ops/pages-b.pdf`,
    );
    await applyMutation(
      "merge",
      async (out) => {
        await invoke("pdf_merge", {
          inputs: [pathRef.current || path, second],
          outPath: out,
        });
      },
      0,
      { clearSaveTarget: true },
    );
  }

  async function goPage(next: number) {
    if (!pathRef.current && !path) return;
    setBusy(true);
    try {
      if (drawingRef.current) finishInkStroke();
      await drainInkQueue();
      clearInkPreview();
      await refresh(pathRef.current || path, next);
    } catch (e) {
      setStatus(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function loadFixture(fixturePath: string) {
    if (!fixturePath) return;
    await openPath(fixturePath);
    setSettingsOpen(false);
  }

  const strokeToPath = (points: [number, number][]) =>
    points
      .map(([x, y], i) => {
        const px = x / PDF_SCALE;
        const py = y / PDF_SCALE;
        return `${i === 0 ? "M" : "L"}${px},${py}`;
      })
      .join(" ");
  const strokePath = stroke.length ? strokeToPath(stroke) : "";

  const liveTextRect = textDrag
    ? normalizePdfRect(textDrag.x0, textDrag.y0, textDrag.x1, textDrag.y1)
    : textBox;
  const liveSigRect = sigDrag
    ? normalizePdfRect(sigDrag.x0, sigDrag.y0, sigDrag.x1, sigDrag.y1)
    : null;
  const overlayBox =
    textBox && editTarget
      ? fitTextOverlayBox(boxText || " ", insertFontSize, {
          x0: textBox.x,
          y0: textBox.y,
          x1: textBox.x + textBox.w,
          y1: textBox.y + textBox.h,
        })
      : textBox && liveTextRect
        ? fitTextOverlayBox(boxText || insertText || " ", insertFontSize, {
            x0: liveTextRect.x,
            y0: liveTextRect.y,
            x1: liveTextRect.x + liveTextRect.w,
            y1: liveTextRect.y + liveTextRect.h,
          })
        : liveTextRect;
  const textBoxCss = overlayBox ? pdfRectToCss(overlayBox) : null;
  const overlayFontCss = (() => {
    if (!render || !frameRef.current) return insertFontSize;
    const frame = frameRef.current.getBoundingClientRect();
    // PDF points → CSS px using the displayed page scale (not / PDF_SCALE alone).
    return insertFontSize * (frame.height / (render.height * PDF_SCALE));
  })();
  const editBoxLayout = (() => {
    if (!textBox || !textBoxCss) return null;
    const minW = Math.max(textBoxCss.width, overlayFontCss * 4);
    const minH = Math.max(textBoxCss.height, overlayFontCss * 1.35);
    return measureEditBoxCss(
      boxText.length ? boxText : " ",
      overlayFontCss,
      minW,
      minH,
    );
  })();
  const editFramePdf = (() => {
    if (!overlayBox || !editBoxLayout || !render || !frameRef.current) {
      return overlayBox;
    }
    const frame = frameRef.current.getBoundingClientRect();
    const sx = frame.width / Math.max(render.width, 1);
    const sy = frame.height / Math.max(render.height, 1);
    return {
      x: overlayBox.x,
      y: overlayBox.y,
      w: (editBoxLayout.width / Math.max(sx, 0.0001)) * PDF_SCALE,
      h: (editBoxLayout.height / Math.max(sy, 0.0001)) * PDF_SCALE,
    };
  })();

  const displayPath = saveTarget || path;
  const pathLabel = displayPath
    ? `${displayPath}${dirty ? ` ${t(locale, "dirtyMark")}` : ""}`
    : "—";

  return (
    <div
      className={`shell${dragOver ? " drag-over" : ""}`}
      onDragOver={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      onDrop={(e) => {
        // Keep the webview from navigating; Tauri onDragDropEvent carries paths.
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      {dragOver ? (
        <div className="drop-overlay" role="status" aria-live="polite">
          <p className="drop-overlay-title">{t(locale, "dropPdf")}</p>
          <p className="drop-overlay-hint">{t(locale, "dropPdfHint")}</p>
        </div>
      ) : null}
      <header className="topbar">
        <div className="brand-block">
          <p className="brand">{t(locale, "appName")}</p>
        </div>

        <div className="topbar-group topbar-file" role="group" aria-label={t(locale, "open")}>
          <button type="button" disabled={busy} onClick={openDialog}>
            {t(locale, "open")}
          </button>
          <button
            type="button"
            disabled={busy || !path || (!dirty && !!saveTarget)}
            onClick={doSave}
          >
            {t(locale, "save")}
          </button>
          <button
            type="button"
            className="btn-secondary"
            disabled={busy || !path}
            onClick={doSaveAs}
          >
            {t(locale, "saveAs")}
          </button>
          <button
            type="button"
            className="btn-secondary"
            disabled={busy || !path}
            onClick={reloadDoc}
          >
            {t(locale, "reload")}
          </button>
          <span className="topbar-history">
            <button
              type="button"
              className="btn-secondary"
              disabled={!path || undoCount === 0}
              onClick={() => {
                doUndo().catch((err) => setStatus(String(err)));
              }}
              title={t(locale, "undoTitle")}
            >
              {t(locale, "undo")}
            </button>
            <button
              type="button"
              className="btn-secondary"
              disabled={!path || redoCount === 0}
              onClick={() => {
                doRedo().catch((err) => setStatus(String(err)));
              }}
              title={t(locale, "redoTitle")}
            >
              {t(locale, "redo")}
            </button>
          </span>
        </div>

        <div className="topbar-group topbar-view">
          <div className="pager" role="group" aria-label={t(locale, "page")}>
            <button
              type="button"
              className="btn-secondary"
              disabled={busy || !path || page <= 0}
              onClick={() => goPage(page - 1)}
            >
              {t(locale, "prev")}
            </button>
            <span className="page-indicator">
              {pageCount ? page + 1 : 0} / {pageCount}
            </span>
            <button
              type="button"
              className="btn-secondary"
              disabled={busy || !path || page + 1 >= pageCount}
              onClick={() => goPage(page + 1)}
            >
              {t(locale, "next")}
            </button>
          </div>

          <div className="zoom-bar" role="group" aria-label={t(locale, "zoom")}>
            <button
              type="button"
              className="btn-icon"
              disabled={!render || zoom <= ZOOM_MIN}
              onClick={zoomOut}
              title={`${t(locale, "zoomOut")} (Ctrl+-)`}
            >
              {t(locale, "zoomOut")}
            </button>
            <span className="zoom-pct" title={t(locale, "zoomHint")}>
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              className="btn-icon"
              disabled={!render || zoom >= ZOOM_MAX}
              onClick={zoomIn}
              title={`${t(locale, "zoomIn")} (Ctrl+=)`}
            >
              {t(locale, "zoomIn")}
            </button>
            <button
              type="button"
              className="btn-secondary"
              disabled={!render}
              onClick={zoomFitWidth}
              title={t(locale, "zoomFitWidth")}
            >
              {t(locale, "zoomFitWidth")}
            </button>
            <button
              type="button"
              className="btn-secondary"
              disabled={!render}
              onClick={zoomFitPage}
              title={t(locale, "zoomFitPage")}
            >
              {t(locale, "zoomFitPage")}
            </button>
            <button
              type="button"
              className="btn-secondary"
              disabled={!render || zoom === 1}
              onClick={zoomReset}
              title={`${t(locale, "zoomReset")} (Ctrl+0)`}
            >
              {t(locale, "zoomReset")}
            </button>
          </div>
        </div>

        <div className="settings" ref={settingsRef}>
          <button
            type="button"
            className="settings-toggle btn-secondary"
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
                  onChange={(e) =>
                    setUiPrefs((p) => ({
                      ...p,
                      locale: e.target.value as Locale,
                    }))
                  }
                >
                  {availableLocales().map((code) => (
                    <option key={code} value={code}>
                      {localeNativeName(code)}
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
                {t(locale, "prefDefaultZoom")}
                <select
                  value={uiPrefs.defaultZoomMode}
                  onChange={(e) =>
                    setUiPrefs((p) => ({
                      ...p,
                      defaultZoomMode: e.target.value as DefaultZoomMode,
                    }))
                  }
                >
                  <option value="fitWidth">{t(locale, "zoomFitWidth")}</option>
                  <option value="fitPage">{t(locale, "zoomFitPage")}</option>
                  <option value="100">{t(locale, "zoomReset")}</option>
                  <option value="custom">{t(locale, "prefZoomCustom")}</option>
                </select>
              </label>
              {uiPrefs.defaultZoomMode === "custom" ? (
                <label className="field">
                  {t(locale, "prefZoomPercent")}
                  <input
                    type="number"
                    min={1}
                    max={400}
                    step={1}
                    value={uiPrefs.defaultZoomPercent}
                    onChange={(e) =>
                      setUiPrefs((p) => ({
                        ...p,
                        defaultZoomPercent: Math.min(
                          400,
                          Math.max(1, Number(e.target.value) || 100),
                        ),
                      }))
                    }
                  />
                </label>
              ) : null}
              <label className="field">
                {t(locale, "prefAccent")}
                <span className="accent-row">
                  <input
                    type="color"
                    aria-label={t(locale, "prefAccent")}
                    value={uiPrefs.accentColor ?? "#2c5f52"}
                    onChange={(e) => {
                      const hex = normalizeAccentInput(e.target.value);
                      setUiPrefs((p) => ({ ...p, accentColor: hex }));
                    }}
                  />
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() =>
                      setUiPrefs((p) => ({ ...p, accentColor: null }))
                    }
                  >
                    {t(locale, "prefAccentReset")}
                  </button>
                </span>
              </label>
              <label className="check field">
                <input
                  type="checkbox"
                  checked={uiPrefs.autosave}
                  onChange={(e) =>
                    setUiPrefs((p) => ({ ...p, autosave: e.target.checked }))
                  }
                />
                {t(locale, "prefAutosave")}
              </label>
              <p className="settings-hint">{t(locale, "prefAutosaveHint")}</p>
              {!isAndroid() ? (
                <>
                  <label className="field">
                    {t(locale, "prefScanContinue")}
                    <select
                      value={uiPrefs.scanContinueMode}
                      onChange={(e) =>
                        setUiPrefs((p) => ({
                          ...p,
                          scanContinueMode: e.target
                            .value as ScanContinueMode,
                        }))
                      }
                    >
                      <option value="onePdf">
                        {t(locale, "prefScanContinueOne")}
                      </option>
                      <option value="separatePdfs">
                        {t(locale, "prefScanContinueSeparate")}
                      </option>
                    </select>
                  </label>
                  <p className="settings-hint">
                    {t(locale, "prefScanContinueHint")}
                  </p>
                  <label className="field">
                    {t(locale, "prefScanSaveDir")}
                    <input
                      type="text"
                      spellCheck={false}
                      placeholder="Documents/scan"
                      value={uiPrefs.scanSaveDir ?? ""}
                      onChange={(e) =>
                        setUiPrefs((p) => ({
                          ...p,
                          scanSaveDir: e.target.value.trim()
                            ? e.target.value
                            : null,
                        }))
                      }
                    />
                  </label>
                  <p className="settings-hint">
                    {t(locale, "prefScanSaveDirHint")}
                  </p>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() =>
                      setUiPrefs((p) => ({ ...p, scanSaveDir: null }))
                    }
                  >
                    {t(locale, "prefScanSaveDirReset")}
                  </button>
                  <label className="field">
                    {t(locale, "fixtures")}
                    <select
                      defaultValue=""
                      disabled={busy}
                      onChange={(e) => {
                        if (e.target.value) {
                          loadFixture(e.target.value);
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
                </>
              ) : (
                <p className="settings-hint">
                  {t(locale, "androidSettingsHint")}
                </p>
              )}
              <p className="license">
                {info
                  ? `${info.name} ${info.version} · ${info.platform} · ${t(locale, "aboutLicense")}`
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
          <button
            type="button"
            className="btn-secondary"
            disabled={busy || !path}
            onClick={applyEdit}
          >
            {t(locale, "applyEdit")}
          </button>
          <button
            type="button"
            className="btn-secondary"
            disabled={busy || !selectedWords.length}
            onClick={() => copySelection().catch((err) => setStatus(String(err)))}
          >
            {t(locale, "copySelection")}
          </button>
        </div>

        <div className="tool-group">
          <span className="tool-label">{t(locale, "toolSign")}</span>
          <button
            type="button"
            disabled={busy}
            aria-pressed={signModalOpen || placeMode === "signature"}
            onClick={() => {
              setDrawMode(false);
              setSignModalOpen(true);
            }}
          >
            {t(locale, "signOpen")}
          </button>
        </div>

        <div className="tool-group">
          <span className="tool-label">{t(locale, "toolAnnotate")}</span>
          <button type="button" disabled={busy || !path} onClick={doHighlight}>
            {t(locale, "highlight")}
          </button>
          <button
            type="button"
            className="btn-secondary"
            disabled={busy || !path}
            onClick={doNote}
          >
            {t(locale, "stickyNote")}
          </button>
          <label className="check tool-check">
            <input
              type="checkbox"
              checked={drawMode}
              onChange={(e) => {
                setDrawMode(e.target.checked);
                if (e.target.checked) {
                  setPlaceMode("none");
                  setSigDrag(null);
                }
              }}
              disabled={!path}
            />
            {t(locale, "freehandMode")}
          </label>
          <button
            type="button"
            className="btn-secondary"
            disabled={
              busy ||
              (stroke.length < 2 &&
                !keptStrokes.some((s) => s.points.length >= 2))
            }
            onClick={commitFreehand}
          >
            {t(locale, "freehandCommit")}
          </button>
          <button
            type="button"
            className="btn-secondary"
            disabled={!stroke.length && !keptStrokes.length}
            onClick={() => {
              strokeRef.current = [];
              setStroke([]);
              keptStrokesRef.current = keptStrokesRef.current.filter(
                (s) => s.queued,
              );
              publishKeptStrokes();
            }}
          >
            {t(locale, "freehandClear")}
          </button>
        </div>

        <div className="tool-group">
          <span className="tool-label">{t(locale, "editText")}</span>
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
            className="btn-secondary"
            disabled={busy || !textBox}
            onClick={() => commitTextBox().catch((err) => setStatus(String(err)))}
          >
            {t(locale, "insertTextCommit")}
          </button>
          <button
            type="button"
            className="btn-secondary"
            disabled={busy || !editTarget}
            onClick={() => deleteTextBox().catch((err) => setStatus(String(err)))}
          >
            {t(locale, "insertTextDelete")}
          </button>
          <button
            type="button"
            className="btn-secondary"
            disabled={!textBox && !textDrag}
            onClick={() => {
              clearTextBoxUi();
              setStatus(
                placeMode === "text"
                  ? t(locale, "insertTextDragHint")
                  : t(locale, "editTextHint"),
              );
            }}
          >
            {t(locale, "insertTextCancel")}
          </button>
        </div>

        <div className="tool-group">
          <span className="tool-label">{t(locale, "toolPages")}</span>
          <button
            type="button"
            className="btn-secondary"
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
            className="btn-secondary"
            disabled={busy || !path}
            onClick={doInsertBlankPage}
          >
            {t(locale, "insertBlankPage")}
          </button>
          <button
            type="button"
            className="btn-secondary"
            disabled={!path}
            onClick={() => void doRotate(-90)}
          >
            {t(locale, "rotateLeft")}
          </button>
          <button
            type="button"
            className="btn-secondary"
            disabled={!path}
            onClick={() => void doRotate(90)}
          >
            {t(locale, "rotateRight")}
          </button>
          <button
            type="button"
            className="btn-secondary"
            disabled={busy || !path || pageCount < 2}
            onClick={doDelete}
          >
            {t(locale, "deletePage")}
          </button>
          <button
            type="button"
            className="btn-secondary"
            disabled={busy || !path}
            onClick={doMerge}
          >
            {t(locale, "merge")}
          </button>
        </div>

        <div className="tool-group">
          <span className="tool-label">{t(locale, "toolCapture")}</span>
          {!isAndroid() ? (
            <>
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
              <button
                type="button"
                className="btn-secondary"
                disabled={busy || !path}
                onClick={doOcr}
              >
                {t(locale, "ocr")}
              </button>
            </>
          ) : null}
          <button
            type="button"
            className="btn-secondary"
            disabled={busy}
            onClick={doImagesToPdf}
            title={isAndroid() ? t(locale, "scanUnavailableAndroid") : undefined}
          >
            {isAndroid() ? t(locale, "imagesToPdf") : t(locale, "scan")}
          </button>
          {!isAndroid() ? (
            <button type="button" disabled={busy} onClick={openScanDialog}>
              {t(locale, "scanHardware")}
            </button>
          ) : null}
        </div>
      </div>

      {scanInFlight ? (
        <div className="scan-progress" role="status" aria-live="polite">
          <span>{t(locale, "scanScanning")}</span>
          <button type="button" className="btn-secondary" onClick={cancelScan}>
            {t(locale, "scanCancelInFlight")}
          </button>
        </div>
      ) : null}

      {scanContinueOpen && !scanInFlight ? (
        <div
          className="modal-backdrop"
          role="presentation"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) {
              finishScanSession().catch((err) => setStatus(String(err)));
            }
          }}
        >
          <div
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="scan-continue-title"
          >
            <h2 id="scan-continue-title" className="modal-title">
              {t(locale, "scanContinueTitle")}
            </h2>
            <p className="modal-hint">
              {uiPrefs.scanContinueMode === "separatePdfs"
                ? t(locale, "scanContinueHintSeparate")
                : t(locale, "scanContinueHint")}
            </p>
            <label className="field">
              {t(locale, "prefScanContinue")}
              <select
                value={uiPrefs.scanContinueMode}
                onChange={(e) =>
                  setUiPrefs((p) => ({
                    ...p,
                    scanContinueMode: e.target.value as ScanContinueMode,
                  }))
                }
              >
                <option value="onePdf">
                  {t(locale, "prefScanContinueOne")}
                </option>
                <option value="separatePdfs">
                  {t(locale, "prefScanContinueSeparate")}
                </option>
              </select>
            </label>
            <div className="modal-actions">
              <button
                type="button"
                className="btn-secondary"
                disabled={busy}
                onClick={() =>
                  finishScanSession().catch((err) => setStatus(String(err)))
                }
              >
                {t(locale, "scanDone")}
              </button>
              <button
                type="button"
                disabled={busy || scanInFlight}
                onClick={() =>
                  continueScanSession().catch((err) => setStatus(String(err)))
                }
              >
                {t(locale, "scanContinue")}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {scanDialogOpen ? (
        <div
          className="modal-backdrop"
          role="presentation"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setScanDialogOpen(false);
          }}
        >
          <div
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="scan-dialog-title"
          >
            <h2 id="scan-dialog-title" className="modal-title">
              {t(locale, "scanDialogTitle")}
            </h2>
            <p className="modal-hint">{t(locale, "scanDialogHint")}</p>

            {hardwareScanUnavailable() ? (
              <p className="modal-empty">
                {isAndroid()
                  ? t(locale, "scanUnavailableAndroid")
                  : t(locale, "scanUnavailableWindows")}
              </p>
            ) : scanListing && scanDevices.length === 0 && !scanListError ? (
              <p className="modal-empty">{t(locale, "scanListing")}</p>
            ) : scanListError ? (
              <p className="modal-empty">
                {t(locale, "scanListError")}: {scanListError}
              </p>
            ) : scanDevices.length === 0 ? (
              <>
                <p className="modal-empty">{t(locale, "scanEmpty")}</p>
                <p className="modal-hint">{t(locale, "scanHostHint")}</p>
              </>
            ) : (
              <ul className="scan-device-list" role="listbox" aria-label={t(locale, "scanDevice")}>
                {scanDevices.map((d) => (
                  <li key={d.id}>
                    <label className="scan-device-option">
                      <input
                        type="radio"
                        name="scan-device"
                        value={d.id}
                        checked={scanDeviceId === d.id}
                        onChange={() => setScanDeviceId(d.id)}
                      />
                      <span className="scan-device-label">
                        <span className="scan-device-name">{d.label}</span>
                        <span className="scan-device-id">{d.id}</span>
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            )}

            {!hardwareScanUnavailable() ? (
              <div className="modal-options">
                <label className="field">
                  {t(locale, "scanColorMode")}
                  <select
                    value={scanColorMode}
                    onChange={(e) => setScanColorMode(e.target.value)}
                  >
                    <option value="color">{t(locale, "scanColorColor")}</option>
                    <option value="gray">{t(locale, "scanColorGray")}</option>
                    <option value="lineart">{t(locale, "scanColorLineart")}</option>
                  </select>
                </label>
                <label className="field">
                  {t(locale, "scanDpi")}
                  <select
                    value={scanDpi}
                    onChange={(e) => setScanDpi(Number(e.target.value) || 200)}
                  >
                    {SCAN_DPI_OPTIONS.map((dpi) => (
                      <option key={dpi} value={dpi}>
                        {dpi}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  {t(locale, "scanPageSize")}
                  <select
                    value={scanPageSize}
                    onChange={(e) => setScanPageSize(e.target.value)}
                  >
                    <option value="auto">{t(locale, "scanPageAuto")}</option>
                    <option value="a4">{t(locale, "scanPageA4")}</option>
                    <option value="letter">{t(locale, "scanPageLetter")}</option>
                    <option value="legal">{t(locale, "scanPageLegal")}</option>
                    <option value="a5">{t(locale, "scanPageA5")}</option>
                  </select>
                </label>
                <label className="field">
                  {t(locale, "scanPages")}
                  <input
                    type="number"
                    min={1}
                    max={20}
                    value={scanPages}
                    onChange={(e) => setScanPages(Number(e.target.value) || 1)}
                  />
                </label>
                <label className="check field-wide">
                  <input
                    type="checkbox"
                    checked={scanOcrAfter}
                    onChange={(e) => setScanOcrAfter(e.target.checked)}
                  />
                  {t(locale, "scanOcrAfter")}
                </label>
              </div>
            ) : null}

            <div className="modal-actions">
              <button
                type="button"
                className="btn-secondary"
                disabled={scanListing}
                onClick={() => refreshScanners()}
              >
                {t(locale, "scanRefresh")}
              </button>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setScanDialogOpen(false)}
              >
                {t(locale, "scanCancel")}
              </button>
              <button
                type="button"
                disabled={
                  busy ||
                  scanListing ||
                  hardwareScanUnavailable() ||
                  !scanDeviceId
                }
                onClick={doHardwareScan}
              >
                {t(locale, "scanStart")}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      <SignaturesModal
        locale={locale}
        open={signModalOpen}
        busy={busy}
        hasDoc={!!path}
        onClose={() => setSignModalOpen(false)}
        onStatus={setStatus}
        onPlace={(sig) => {
          setActiveSignature(sig);
          setSigAspect(0);
          setDrawMode(false);
          setPlaceMode("signature");
          setSigDrag(null);
          clearTextBoxUi();
          setStatus(t(locale, "signPlaceHint"));
          // Measure natural aspect so drag-box placement does not stretch ink.
          invoke<string>("signature_data_url", { path: sig.path })
            .then(
              (url) =>
                new Promise<number>((resolve) => {
                  const img = new Image();
                  img.onload = () =>
                    resolve(
                      img.naturalWidth / Math.max(img.naturalHeight, 1),
                    );
                  img.onerror = () => resolve(0);
                  img.src = url;
                }),
            )
            .then((aspect) => setSigAspect(aspect))
            .catch(() => setSigAspect(0));
        }}
      />

      <div className="status-bar" role="status">
        <p className="status">
          <strong>{t(locale, "status")}:</strong> {status || "—"}
        </p>
        <p className="path-hint" title={pathLabel}>
          {pathLabel}
        </p>
      </div>

      <main className="canvas-pane" ref={canvasPaneRef}>
        <div className="canvas-stage">
        {render ? (
          <div
            className={`page-frame${drawMode || placeMode !== "none" ? " draw" : ""}${textBox ? " typing" : ""}`}
            ref={frameRef}
            style={{
              width: render.width * zoom,
              height: render.height * zoom,
            }}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={(e) => onPointerUp(e.clientX, e.clientY)}
            onPointerCancel={(e) => onPointerUp(e.clientX, e.clientY)}
            onDoubleClick={onPageDoubleClick}
          >
            <img
              className="page-image"
              alt={`Page ${page + 1}`}
              width={render.width}
              height={render.height}
              style={{
                width: render.width * zoom,
                height: render.height * zoom,
                maxWidth: "none",
              }}
              src={pageImageSrc(render)}
              draggable={false}
              onError={() => {
                if (!render.pngPath || !pathRef.current) return;
                void invoke<PageRender>("pdf_render_page", {
                  path: pathRef.current,
                  page: pageRef.current,
                  dpi: RENDER_DPI,
                })
                  .then(setRender)
                  .catch(() => undefined);
              }}
            />
            <svg
              className="overlay"
              viewBox={`0 0 ${render.width} ${render.height}`}
            >
              {findHits.map((h, i) => (
                <rect
                  key={`f-${i}`}
                  x={h.x0 / PDF_SCALE}
                  y={h.y0 / PDF_SCALE}
                  width={(h.x1 - h.x0) / PDF_SCALE}
                  height={(h.y1 - h.y0) / PDF_SCALE}
                  className="hit"
                />
              ))}
              {selectedWords.map((w, i) => (
                <rect
                  key={`s-${i}`}
                  x={w.x0 / PDF_SCALE}
                  y={w.y0 / PDF_SCALE}
                  width={(w.x1 - w.x0) / PDF_SCALE}
                  height={(w.y1 - w.y0) / PDF_SCALE}
                  className="text-selection"
                />
              ))}
              {selectDrag ? (
                <rect
                  x={Math.min(selectDrag.x0, selectDrag.x1) / PDF_SCALE}
                  y={Math.min(selectDrag.y0, selectDrag.y1) / PDF_SCALE}
                  width={Math.abs(selectDrag.x1 - selectDrag.x0) / PDF_SCALE}
                  height={Math.abs(selectDrag.y1 - selectDrag.y0) / PDF_SCALE}
                  className="select-marquee"
                />
              ) : null}
              {keptStrokes.map((s) =>
                s.points.length ? (
                  <path
                    key={`ink-${s.id}`}
                    d={strokeToPath(s.points)}
                    className="ink-preview"
                    fill="none"
                  />
                ) : null,
              )}
              {strokePath ? (
                <path d={strokePath} className="ink-preview" fill="none" />
              ) : null}
              {(editFramePdf ?? overlayBox) &&
              (editFramePdf ?? overlayBox)!.w > 0 &&
              (editFramePdf ?? overlayBox)!.h > 0 ? (
                <rect
                  x={(editFramePdf ?? overlayBox)!.x / PDF_SCALE}
                  y={(editFramePdf ?? overlayBox)!.y / PDF_SCALE}
                  width={(editFramePdf ?? overlayBox)!.w / PDF_SCALE}
                  height={(editFramePdf ?? overlayBox)!.h / PDF_SCALE}
                  className="text-box-frame"
                />
              ) : null}
              {liveSigRect && liveSigRect.w > 0 && liveSigRect.h > 0 ? (
                <rect
                  x={liveSigRect.x / PDF_SCALE}
                  y={liveSigRect.y / PDF_SCALE}
                  width={liveSigRect.w / PDF_SCALE}
                  height={liveSigRect.h / PDF_SCALE}
                  className="select-marquee"
                />
              ) : null}
            </svg>
            {textBox && textBoxCss ? (
              <textarea
                ref={boxInputRef}
                className="text-box-input"
                rows={1}
                style={{
                  left: textBoxCss.left,
                  top: textBoxCss.top,
                  width: editBoxLayout?.width ?? Math.max(textBoxCss.width, overlayFontCss * 4),
                  height: editBoxLayout?.height ?? Math.max(textBoxCss.height, overlayFontCss * 1.35),
                  fontSize: `${overlayFontCss}px`,
                  lineHeight: "1.25",
                }}
                value={boxText}
                placeholder={t(locale, "insertTextContent")}
                aria-label={t(locale, "insertTextContent")}
                onChange={(e) => setBoxText(e.target.value)}
                onPointerDown={(e) => e.stopPropagation()}
              />
            ) : null}
          </div>
        ) : (
          <p className="empty">{t(locale, "noDoc")}</p>
        )}
        </div>
      </main>
    </div>
  );
}

export default App;
