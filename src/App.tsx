import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ask, open, save } from "@tauri-apps/plugin-dialog";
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

type LoadPageResult = {
  pageCount: number;
  render: PageRender;
  words: TextHit[];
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

/** Sticky-note (Text) annotation as returned by pdf_list_notes. */
type NoteInfo = {
  xref: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  contents: string;
};

/** Freehand ink annotation as returned by pdf_list_inks. */
type InkInfo = {
  xref: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** Stroke polylines in PDF points. */
  strokes: [number, number][][];
};

/** Shortest distance from point P to segment AB (2D, PDF points). */
function distToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  const cx = ax + t * dx;
  const cy = ay + t * dy;
  return Math.hypot(px - cx, py - cy);
}

/** True when (px,py) lies within `pad` points of any stroke polyline. */
function hitsInkStrokes(
  px: number,
  py: number,
  strokes: [number, number][][],
  pad: number,
): boolean {
  for (const stroke of strokes) {
    if (stroke.length === 1) {
      if (Math.hypot(px - stroke[0][0], py - stroke[0][1]) <= pad) return true;
      continue;
    }
    for (let i = 0; i < stroke.length - 1; i++) {
      if (
        distToSegment(
          px,
          py,
          stroke[i][0],
          stroke[i][1],
          stroke[i + 1][0],
          stroke[i + 1][1],
        ) <= pad
      ) {
        return true;
      }
    }
  }
  return false;
}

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
const ZOOM_STEP = 0.1;

function clampZoom(z: number): number {
  const clamped = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z));
  return Math.round(clamped * 100) / 100;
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
  const [dirty, setDirty] = useState(false);
  /** File-level undo/redo: stacks of snapshot paths in the work dir. */
  const [undoStack, setUndoStack] = useState<string[]>([]);
  const [redoStack, setRedoStack] = useState<string[]>([]);
  const undoStackRef = useRef<string[]>([]);
  const redoStackRef = useRef<string[]>([]);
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
  const [needle, setNeedle] = useState("literally what he thinks");
  const [replacement, setReplacement] = useState("exactly what he believes");
  const [findHits, setFindHits] = useState<SearchHit[]>([]);
  const [ocrLang, setOcrLang] = useState("eng");
  const [tesseractAvailable, setTesseractAvailable] = useState(false);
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
  const finishScanSessionRef = useRef<() => Promise<void>>(async () => {});
  pathRef.current = path;
  /** Sticky notes on the current page, cached for synchronous drag hit-tests. */
  const notesRef = useRef<NoteInfo[]>([]);
  /** Freehand ink annotations on the current page, cached for click hit-tests. */
  const inksRef = useRef<InkInfo[]>([]);
  /** Ink annotation selected for deletion (idle-mode click on a stroke). */
  const [selectedInk, setSelectedInk] = useState<InkInfo | null>(null);
  const [drawMode, setDrawMode] = useState(false);
  const [placeMode, setPlaceMode] = useState<
    "none" | "text" | "image" | "signature" | "note"
  >("none");
  const [noteDrag, setNoteDrag] = useState<{ x: number; y: number } | null>(null);
  /** Drag-to-move an existing sticky note (idle-mode press on a note icon). */
  const [noteMoveDrag, setNoteMoveDrag] = useState<{
    xref: number;
    /** Note's original top-left + size in PDF points. */
    ox: number;
    oy: number;
    w: number;
    h: number;
    /** Press point and current pointer, in PDF points. */
    startX: number;
    startY: number;
    x: number;
    y: number;
    moved: boolean;
    /** True when the pressed note's peek popup was already open (click toggles it closed). */
    peekWasOpen: boolean;
  } | null>(null);
  /** Read-only "peek" popup showing a note's contents (single click, no edit). */
  const [notePeek, setNotePeek] = useState<{
    xref: number;
    rect: { x0: number; y0: number; x1: number; y1: number };
    contents: string;
  } | null>(null);
  const notePeekRef = useRef<HTMLDivElement | null>(null);
  /** Which kind of annotation the open overlay box edits. */
  const [textBoxKind, setTextBoxKind] = useState<"text" | "note">("text");
  /** xref of the existing sticky note being edited (null = create new). */
  const [noteXref, setNoteXref] = useState<number | null>(null);
  /** Rect of the existing note being edited (kept when updating). */
  const [noteRect, setNoteRect] = useState<{
    x0: number;
    y0: number;
    x1: number;
    y1: number;
  } | null>(null);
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
  /** Undo/redo history for the overlay text box. */
  const [boxTextHistory, setBoxTextHistory] = useState<string[]>([""]);
  const [boxTextHistoryIndex, setBoxTextHistoryIndex] = useState(0);
  const [pageWords, setPageWords] = useState<TextHit[]>([]);
  const [selectDrag, setSelectDrag] = useState<{
    x0: number;
    y0: number;
    x1: number;
    y1: number;
  } | null>(null);
  const [selectedWords, setSelectedWords] = useState<TextHit[]>([]);
  const [stroke, setStroke] = useState<[number, number][]>([]);
  /** Latest in-progress stroke, mirrored for window-level draw listeners. */
  const strokeRef = useRef<[number, number][]>([]);
  /** Last point already appended this stroke — dedupes frame + window listeners. */
  const lastDrawPointRef = useRef<[number, number] | null>(null);
  /** Completed freehand strokes waiting to be saved (one entry per stroke). */
  const [strokes, setStrokes] = useState<[number, number][][]>([]);
  const [drawing, setDrawing] = useState(false);
  /** True while a freehand stroke is in progress (window listeners use this). */
  const drawingRef = useRef(false);
  const drawModeRef = useRef(false);
  drawModeRef.current = drawMode;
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
    undoStackRef.current = undoStack;
  }, [undoStack]);
  useEffect(() => {
    redoStackRef.current = redoStack;
  }, [redoStack]);

  useEffect(() => {
    localeRef.current = locale;
  }, [locale]);

  useEffect(() => {
    invoke<AppInfo>("app_info").then(setInfo).catch(console.error);
    invoke<boolean>("tesseract_available")
      .then((v) => setTesseractAvailable(v))
      .catch(() => setTesseractAvailable(false));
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

  // Listen for OCR progress events.
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    listen<Record<string, { page: number; total: number }>>("ocr-progress", (evt) => {
      const payload = evt.payload as Record<string, unknown>;
      const inner = Object.values(payload).find(
        (v): v is { page: number; total: number } =>
          typeof v === "object" && v !== null && "page" in v && "total" in v,
      );
      if (inner) setStatus(`OCR ${inner.page + 1}/${inner.total}`);
    }).then((u) => (unlisten = u));
    return () => unlisten?.();
  }, []);

  // Escape closes the note peek popup; so does entering any place/draw mode
  // or opening the note editor (double-click). Clicking anywhere outside the
  // popup (toolbar, panes) closes it too — clicks inside the popup stop
  // propagation before reaching this listener, so text selection still works.
  useEffect(() => {
    if (!notePeek) return;
    if (placeMode !== "none" || drawMode || textBox) {
      setNotePeek(null);
      return;
    }
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") setNotePeek(null);
    };
    // React's stopPropagation on the popup stops synthetic handlers (frame
    // drag), but the NATIVE event still bubbles to document — so check
    // containment here; clicks inside the popup must not close it.
    const onDocPointerDown = (ev: PointerEvent) => {
      if (notePeekRef.current?.contains(ev.target as Node)) return;
      setNotePeek(null);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDocPointerDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDocPointerDown);
    };
  }, [notePeek, placeMode, drawMode, textBox]);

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
    if (!textBox) return;
    const onKey = (ev: KeyboardEvent) => {
      const mod = ev.ctrlKey || ev.metaKey;
      if (!mod) return;
      if (ev.key === "z" && !ev.shiftKey) {
        ev.preventDefault();
        doUndo();
      } else if ((ev.key === "y" || (ev.key === "z" && ev.shiftKey))) {
        ev.preventDefault();
        doRedo();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [textBox, boxTextHistoryIndex, boxTextHistory]);

  // Global Ctrl+Z / Ctrl+Shift+Z for file-level undo/redo (when no text box is active).
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (textBox) return; // text box handler takes priority
      const mod = ev.ctrlKey || ev.metaKey;
      if (!mod) return;
      if (ev.key === "z" && !ev.shiftKey) {
        ev.preventDefault();
        doGlobalUndo();
      } else if ((ev.key === "y" || (ev.key === "z" && ev.shiftKey))) {
        ev.preventDefault();
        doGlobalRedo();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [textBox]);

  // Delete/Backspace removes the selected freehand ink; Esc deselects it.
  useEffect(() => {
    if (!selectedInk) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        setSelectedInk(null);
        return;
      }
      if (ev.key !== "Delete" && ev.key !== "Backspace") return;
      if (textBox) return;
      const el = ev.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable)) {
        return;
      }
      ev.preventDefault();
      deleteSelectedInk().catch((err) => setStatus(String(err)));
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [selectedInk, textBox]);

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
    setScanDialogOpen(true);
    await refreshScanners();
  }

  const refresh = useCallback(async (docPath: string, pageIndex: number) => {
    // Single IPC call: page count + render + words (was 3 separate calls).
    // Backend uses a document cache so the PDF is only parsed once.
    const result = await invoke<LoadPageResult>("pdf_load_page", {
      req: { path: docPath, page: pageIndex, dpi: RENDER_DPI },
    });
    setPageCount(result.pageCount);
    const safe = Math.min(pageIndex, Math.max(0, result.pageCount - 1));
    setPage(safe);
    setRender(result.render);
    setPageWords(result.words);
    setSelectedWords([]);
    setSelectDrag(null);
    setFindHits([]);
    setStroke([]);
    setStrokes([]);
    strokeRef.current = [];
    lastDrawPointRef.current = null;
    drawingRef.current = false;
    // Cache sticky notes for synchronous drag hit-testing (fast: doc is cached).
    invoke<NoteInfo[]>("pdf_list_notes", { req: { path: docPath, page: safe } })
      .then((ns) => {
        notesRef.current = ns;
      })
      .catch(() => {
        notesRef.current = [];
      });
    // Cache ink annotations for click-to-select hit-testing.
    invoke<InkInfo[]>("pdf_list_inks", { req: { path: docPath, page: safe } })
      .then((is) => {
        inksRef.current = is;
      })
      .catch(() => {
        inksRef.current = [];
      });
    setSelectedInk(null);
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
      await invoke("ocr_ensure_packs").catch(() => undefined);
      setPath(docPath);
      setSaveTarget(docPath);
      setDirty(false);
      clearUndoStacks();
      wantDefaultZoomRef.current = true;
      await refresh(docPath, 0);
      scheduleDefaultZoom();
      setStatus(`${t(locale, "done")}: ${docPath}`);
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
      // Flatpak: host file:// paths need resolve (URI decode + sandbox check).
      const resolved = await invoke<string>("resolve_dropped_path", { path: pdf });
      await openPathRef.current(resolved);
    } catch (e) {
      setStatus(String(e));
    } finally {
      setBusy(false);
    }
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

  const MAX_UNDO = 20;

  // Undo/redo are path-based: every mutation already writes to a NEW immutable
  // work file, so we just track the sequence of file paths and switch `path`
  // between them. No file copying — overwriting the file MuPDF has open would
  // corrupt the lazily-loaded page content (blank render).

  /** Global undo: switch back to the previous file in the history. */
  async function doGlobalUndo() {
    const stack = undoStackRef.current;
    if (stack.length === 0 || !path) return;
    const prev = stack[stack.length - 1];
    const newStack = stack.slice(0, -1);
    const redoEntry = path;
    setBusy(true);
    try {
      setUndoStack(newStack);
      undoStackRef.current = newStack;
      setRedoStack((r) => [...r, redoEntry]);
      redoStackRef.current = [...redoStackRef.current, redoEntry];
      setPath(prev);
      pathRef.current = prev;
      await refresh(prev, page);
      setStatus(t(locale, "done") + ": undo");
    } catch (e) {
      setStatus(String(e));
    } finally {
      setBusy(false);
    }
  }

  /** Global redo: switch forward to the next file in the history. */
  async function doGlobalRedo() {
    const stack = redoStackRef.current;
    if (stack.length === 0 || !path) return;
    const next = stack[stack.length - 1];
    const newStack = stack.slice(0, -1);
    const undoEntry = path;
    setBusy(true);
    try {
      setRedoStack(newStack);
      redoStackRef.current = newStack;
      setUndoStack((u) => [...u, undoEntry]);
      undoStackRef.current = [...undoStackRef.current, undoEntry];
      setPath(next);
      pathRef.current = next;
      await refresh(next, page);
      setStatus(t(locale, "done") + ": redo");
    } catch (e) {
      setStatus(String(e));
    } finally {
      setBusy(false);
    }
  }

  /** Clear undo/redo stacks (called on open/close document). */
  function clearUndoStacks() {
    setUndoStack([]);
    setRedoStack([]);
    undoStackRef.current = [];
    redoStackRef.current = [];
  }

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
      /** Skip undo snapshot (e.g. for scan merges that are already external). */
      skipUndo?: boolean;
    },
  ): Promise<string | undefined> {
    if (!path && !opts?.clearSaveTarget && !opts?.outPath && !opts?.bindSaveTarget) {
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
    // Record the current file path for undo. Each mutation writes to a NEW
    // immutable work file, so the pre-mutation path is already a valid restore
    // point — no file copy needed.
    if (!opts?.skipUndo && path) {
      setUndoStack((u) => {
        const next = u.length >= MAX_UNDO ? [...u.slice(1), path] : [...u, path];
        undoStackRef.current = next;
        return next;
      });
      // Any new mutation clears the redo stack.
      setRedoStack([]);
      redoStackRef.current = [];
    }
    const out = opts?.outPath ?? workOut(label);
    const ok = await withWork(label, async () => {
      await write(out);
      setPath(out);
      pathRef.current = out;
      if (opts?.bindSaveTarget) {
        setSaveTarget(out);
        setDirty(false);
      } else if (opts?.clearSaveTarget) {
        setSaveTarget(null);
        setDirty(true);
      } else {
        setDirty(true);
      }
      await refresh(out, pageAfter ?? page);
      if (wantDefaultZoomRef.current) {
        scheduleDefaultZoom();
      }
    });

    return ok ? out : undefined;
  }

  async function doSave() {
    if (!path) return;
    if (!saveTarget) {
      await doSaveAs();
      return;
    }
    await withWork("save", async () => {
      await invoke("fs_copy", { from: path, to: saveTarget });
      setPath(saveTarget);
      setDirty(false);
      await refresh(saveTarget, page);
      setStatus(t(locale, "savedStatus"));
    });
  }

  async function doSaveAs() {
    if (!path) return;
    const suggested =
      saveTarget ||
      (path.endsWith(".pdf") ? path : `${workRoot || "document"}/document.pdf`);
    const dest = await saveAsDialog(suggested);
    if (!dest) return;
    await withWork("save-as", async () => {
      await invoke("fs_copy", { from: path, to: dest });
      setSaveTarget(dest);
      setPath(dest);
      setDirty(false);
      await refresh(dest, page);
      setStatus(`${t(locale, "savedStatus")}: ${dest}`);
    });
  }

  async function reloadDoc() {
    if (!path) return;
    const target = saveTarget || path;
    if (!(await confirmDiscard())) return;
    setBusy(true);
    try {
      setPath(target);
      setSaveTarget(target);
      setDirty(false);
      await refresh(target, page);
      setStatus(`${t(locale, "done")}: ${target}`);
    } catch (e) {
      setStatus(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function applyEdit() {
    if (!path) return;
    await applyMutation("edit", async (out) => {
      await invoke("pdf_edit_text", {
        req: { path, page, needle, replacement, outPath: out },
      });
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
    await applyMutation("highlight", async (out) => {
      await invoke("pdf_annotate_highlight", {
        req: { path, page, needle, outPath: out },
      });
    });
  }

  function doNote() {
    if (!path) return;
    setDrawMode(false);
    setPlaceMode((m) => (m === "note" ? "none" : "note"));
    setNoteDrag(null);
    setStatus(t(locale, "notePlaceHint"));
  }

  /** Open the inline overlay editor for a sticky note (create or edit). */
  function beginNoteBoxEdit(
    x: number,
    y: number,
    existing:
      | {
          xref: number;
          rect: { x0: number; y0: number; x1: number; y1: number };
          contents: string;
        }
      | null,
  ) {
    setDrawMode(false);
    setPlaceMode("none");
    setTextDrag(null);
    setEditTarget(null);
    setNoteDrag(null);
    const w = existing ? Math.max(existing.rect.x1 - existing.rect.x0, 160) : 220;
    const h = existing ? Math.max(existing.rect.y1 - existing.rect.y0, 48) : 64;
    setTextBox({ x, y, w, h });
    setTextBoxKind("note");
    setNoteXref(existing ? existing.xref : null);
    setNoteRect(existing ? existing.rect : null);
    setBoxText(existing ? existing.contents : "");
    setBoxTextHistory([existing ? existing.contents : ""]);
    setBoxTextHistoryIndex(0);
    setStatus(t(locale, existing ? "noteEditHint" : "noteCreateHint"));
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
    applyZoom(zoomRef.current + ZOOM_STEP);
  }

  function zoomOut() {
    applyZoom(zoomRef.current - ZOOM_STEP);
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
    setTextBoxKind("text");
    setNoteXref(null);
    setNoteRect(null);
    setBoxText("");
    setBoxTextHistory([""]);
    setBoxTextHistoryIndex(0);
  }

  /** Undo one step in the overlay text box. */
  function doUndo() {
    if (boxTextHistoryIndex <= 0) return;
    const newIndex = boxTextHistoryIndex - 1;
    setBoxTextHistoryIndex(newIndex);
    setBoxText(boxTextHistory[newIndex]);
  }

  /** Redo one step in the overlay text box. */
  function doRedo() {
    if (boxTextHistoryIndex >= boxTextHistory.length - 1) return;
    const newIndex = boxTextHistoryIndex + 1;
    setBoxTextHistoryIndex(newIndex);
    setBoxText(boxTextHistory[newIndex]);
  }

  function beginTextBoxEdit(box: { x: number; y: number; w: number; h: number }) {
    setTextDrag(null);
    setEditTarget(null);
    setTextBox(box);
    setBoxText(insertText);
    setBoxTextHistory([insertText]);
    setBoxTextHistoryIndex(0);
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
    setBoxTextHistory([hit.text]);
    setBoxTextHistoryIndex(0);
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
    setBoxTextHistory([text]);
    setBoxTextHistoryIndex(0);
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
    if (textBoxKind === "note") {
      const content = boxText.trim();
      // Editing an existing note: empty text deletes it.
      if (noteXref != null && noteRect) {
        if (!content) {
          await applyMutation("note", async (out) => {
            await invoke("pdf_delete_note", {
              req: { path, page, xref: noteXref, outPath: out },
            });
          });
          clearTextBoxUi();
          setPlaceMode("none");
          return;
        }
        await applyMutation("note", async (out) => {
          await invoke("pdf_update_note", {
            req: { path, page, xref: noteXref, contents: content, outPath: out },
          });
        });
        clearTextBoxUi();
        setPlaceMode("none");
        return;
      }
      // Creating: text is required.
      if (!content) {
        setStatus(t(locale, "noteTextRequired"));
        boxInputRef.current?.focus();
        return;
      }
      const { x, y } = textBox;
      await applyMutation("note", async (out) => {
        await invoke("pdf_annotate_note", {
          req: { path, page, x, y, contents: content, outPath: out },
        });
      });
      clearTextBoxUi();
      setPlaceMode("none");
      return;
    }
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
            path,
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
          path,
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
    if (!path) return;
    if (textBoxKind === "note") {
      if (noteXref == null) {
        clearTextBoxUi();
        return;
      }
      await applyMutation("note", async (out) => {
        await invoke("pdf_delete_note", {
          req: { path, page, xref: noteXref, outPath: out },
        });
      });
      clearTextBoxUi();
      setPlaceMode("none");
      return;
    }
    if (!editTarget) return;
    const primary = editTarget.rects[0];
    const extra = editTarget.rects.slice(1);
    await applyMutation("delete-text", async (out) => {
      await invoke("pdf_replace_text_at", {
        req: {
          path,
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

  /** Delete the selected freehand ink annotation (goes through undo history). */
  async function deleteSelectedInk() {
    const ink = selectedInk;
    if (!ink || !path) return;
    setSelectedInk(null);
    await applyMutation("ink-delete", async (out) => {
      await invoke("pdf_delete_ink", {
        req: { path, page, xref: ink.xref, outPath: out },
      });
    });
    setStatus(t(locale, "inkDeleted"));
  }

  /** Move a sticky note to a new top-left position (goes through undo history). */
  async function moveNoteTo(xref: number, x: number, y: number) {
    const out = await applyMutation("move-note", async (out) => {
      await invoke("pdf_move_note", {
        req: { path, page, xref, x, y, outPath: out },
      });
    });
    // Resync the notes cache against the NEW file (applyMutation's refresh
    // fires asynchronously; await a fresh list so the next drag hit-test is exact).
    if (out) {
      try {
        const ns = await invoke<NoteInfo[]>("pdf_list_notes", {
          req: { path: out, page },
        });
        notesRef.current = ns;
      } catch {
        // Next refresh will resync.
      }
    }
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
          path,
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
    setSigDrag(null);
    setActiveSignature(null);
    setSigAspect(0);
    setStatus(t(locale, "signPlaceCancel"));
  }

  async function onPageDoubleClick(e: React.MouseEvent) {
    if (!path || busy || textDrag || sigDrag) return;
    if (textBox) return;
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
    // Sticky notes first: double-click a note icon to edit its text.
    try {
      const notes = await invoke<NoteInfo[]>("pdf_list_notes", {
        req: { path, page },
      });
      const hitNote = notes.find(
        (n) =>
          pt[0] >= n.x0 - 6 &&
          pt[0] <= n.x1 + 6 &&
          pt[1] >= n.y0 - 6 &&
          pt[1] <= n.y1 + 6,
      );
      if (hitNote) {
        beginNoteBoxEdit(hitNote.x0, hitNote.y0, {
          xref: hitNote.xref,
          rect: { x0: hitNote.x0, y0: hitNote.y0, x1: hitNote.x1, y1: hitNote.y1 },
          contents: hitNote.contents,
        });
        return;
      }
    } catch (err) {
      // Surface the real error instead of silently falling through.
      setStatus(`Note lookup failed: ${err}`);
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
      setPlaceMode("none");
    });
  }

  function onPointerDown(e: React.PointerEvent) {
    if (textBox) return;
    if (placeMode === "text") {
      e.preventDefault();
      const pt = clientToPdf(e.clientX, e.clientY);
      if (!pt) return;
      (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
      setTextDrag({ x0: pt[0], y0: pt[1], x1: pt[0], y1: pt[1] });
      return;
    }
    if (placeMode === "note") {
      e.preventDefault();
      const pt = clientToPdf(e.clientX, e.clientY);
      if (!pt) return;
      setNoteDrag({ x: pt[0], y: pt[1] });
      return;
    }
    if (placeMode === "signature") {
      e.preventDefault();
      const pt = clientToPdf(e.clientX, e.clientY);
      if (!pt) return;
      (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
      setSigDrag({ x0: pt[0], y0: pt[1], x1: pt[0], y1: pt[1] });
      return;
    }
    if (placeMode === "image") {
      e.preventDefault();
      placeImageAt(e.clientX, e.clientY).catch((err) => setStatus(String(err)));
      return;
    }
    if (drawMode) {
      const pt = clientToPdf(e.clientX, e.clientY);
      if (!pt) return;
      // Capture on the FRAME (currentTarget), not e.target: the target can be
      // an overlay child React re-renders mid-stroke; if that node is replaced
      // the implicit capture is lost and the stroke dies (seen on Windows
      // WebView2). Window-level listeners below finish the stroke regardless.
      (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
      drawingRef.current = true;
      setDrawing(true);
      lastDrawPointRef.current = pt;
      strokeRef.current = [pt];
      setStroke([pt]);
      return;
    }
    // Idle: if the press lands on a sticky note, drag-move it; else marquee-select text.
    const pt = clientToPdf(e.clientX, e.clientY);
    if (!pt) return;
    const noteHit = notesRef.current.find(
      (n) =>
        pt[0] >= n.x0 - 6 &&
        pt[0] <= n.x1 + 6 &&
        pt[1] >= n.y0 - 6 &&
        pt[1] <= n.y1 + 6,
    );
    if (noteHit) {
      (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
      setSelectDrag(null);
      setSelectedWords([]);
      // Clicking an already-peeked note again closes its popup (toggle).
      const peekWasOpen = notePeek?.xref === noteHit.xref;
      setNotePeek(null);
      setNoteMoveDrag({
        xref: noteHit.xref,
        ox: noteHit.x0,
        oy: noteHit.y0,
        w: noteHit.x1 - noteHit.x0,
        h: noteHit.y1 - noteHit.y0,
        startX: pt[0],
        startY: pt[1],
        x: pt[0],
        y: pt[1],
        moved: false,
        peekWasOpen,
      });
      return;
    }
    // Clicking anywhere else closes an open peek popup.
    setNotePeek(null);
    // Idle click on a freehand ink stroke selects it for deletion
    // (Delete key or the × button removes it). Stroke-precise hit-test.
    const inkHit = inksRef.current.find((ink) =>
      hitsInkStrokes(pt[0], pt[1], ink.strokes, 5),
    );
    if (inkHit) {
      setSelectedInk(inkHit);
      setStatus(t(locale, "inkSelectedHint"));
      return;
    }
    setSelectedInk(null);
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    setSelectDrag({ x0: pt[0], y0: pt[1], x1: pt[0], y1: pt[1] });
    setSelectedWords([]);
  }

  function onPointerMove(e: React.PointerEvent) {
    if (noteMoveDrag) {
      const pt = clientToPdf(e.clientX, e.clientY);
      if (!pt) return;
      setNoteMoveDrag((d) => {
        if (!d) return d;
        const moved =
          d.moved ||
          Math.abs(pt[0] - d.startX) > 3 ||
          Math.abs(pt[1] - d.startY) > 3;
        return { ...d, x: pt[0], y: pt[1], moved };
      });
      return;
    }
    if (textDrag) {
      const pt = clientToPdf(e.clientX, e.clientY);
      if (!pt) return;
      setTextDrag((d) => (d ? { ...d, x1: pt[0], y1: pt[1] } : d));
      return;
    }
    if (sigDrag) {
      const pt = clientToPdf(e.clientX, e.clientY);
      if (!pt) return;
      setSigDrag((d) => (d ? { ...d, x1: pt[0], y1: pt[1] } : d));
      return;
    }
    if (selectDrag) {
      const pt = clientToPdf(e.clientX, e.clientY);
      if (!pt) return;
      const next = { ...selectDrag, x1: pt[0], y1: pt[1] };
      setSelectDrag(next);
      setSelectedWords(wordsInRect(next));
      return;
    }
    if (!drawMode || !drawingRef.current || placeMode !== "none") return;
    const pt = clientToPdf(e.clientX, e.clientY);
    if (!pt) return;
    appendDrawPoint(pt);
  }

  /** Append a point to the in-progress stroke, skipping duplicates
   *  (frame + window listeners can both fire for the same physical move). */
  function appendDrawPoint(pt: [number, number]) {
    const last = lastDrawPointRef.current;
    if (last && last[0] === pt[0] && last[1] === pt[1]) return;
    lastDrawPointRef.current = pt;
    setStroke((s) => {
      const next = [...s, pt];
      strokeRef.current = next;
      return next;
    });
  }

  function onPointerUp() {
    if (noteMoveDrag) {
      const d = noteMoveDrag;
      setNoteMoveDrag(null);
      if (!d.moved) {
        // Plain click: peek at the note's contents (toggle). Double-click still edits.
        if (!d.peekWasOpen) {
          const note = notesRef.current.find((n) => n.xref === d.xref);
          if (note) {
            setNotePeek({
              xref: note.xref,
              rect: { x0: note.x0, y0: note.y0, x1: note.x1, y1: note.y1 },
              contents: note.contents,
            });
            setStatus(t(locale, "notePeekHint"));
          }
        }
        return;
      }
      const dx = d.x - d.startX;
      const dy = d.y - d.startY;
      moveNoteTo(d.xref, d.ox + dx, d.oy + dy).catch((err) =>
        setStatus(String(err)),
      );
      return;
    }
    if (textDrag) {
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
    if (noteDrag) {
      // Click placed the note anchor — open the inline editor there.
      const { x, y } = noteDrag;
      beginNoteBoxEdit(x, y, null);
      return;
    }
    if (sigDrag) {
      let box = normalizePdfRect(sigDrag.x0, sigDrag.y0, sigDrag.x1, sigDrag.y1);
      if (box.w < 24 || box.h < 12) {
        box = { x: sigDrag.x0, y: sigDrag.y0, w: 160, h: 48 };
      }
      setSigDrag(null);
      placeSignatureBox(box).catch((err) => setStatus(String(err)));
      return;
    }
    if (selectDrag) {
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
    if (drawModeRef.current && drawingRef.current) {
      // Finalize the in-progress stroke; earlier strokes live in `strokes`.
      const s = strokeRef.current;
      if (s.length >= 2) setStrokes((prev) => [...prev, s]);
      strokeRef.current = [];
      lastDrawPointRef.current = null;
      setStroke([]);
    }
    drawingRef.current = false;
    setDrawing(false);
  }

  // Window-level safety net for freehand drawing: if pointer capture is lost
  // mid-stroke (Windows WebView2 re-renders can drop it), the frame's
  // pointermove/pointerup never fire and the stroke dies. These listeners
  // keep appending points and finalize the stroke on release anywhere.
  useEffect(() => {
    if (!drawing) return;
    const onMove = (ev: PointerEvent) => {
      if (!drawingRef.current) return;
      const pt = clientToPdf(ev.clientX, ev.clientY);
      if (!pt) return;
      appendDrawPoint(pt);
    };
    const onUp = () => {
      if (!drawingRef.current) return;
      const s = strokeRef.current;
      if (s.length >= 2) setStrokes((prev) => [...prev, s]);
      strokeRef.current = [];
      lastDrawPointRef.current = null;
      setStroke([]);
      drawingRef.current = false;
      setDrawing(false);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawing]);

  async function pickInsertImage() {
    const selected = await open({
      multiple: false,
      filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp"] }],
    });
    const picked = normalizeDialogPath(selected);
    if (picked) {
      setInsertImagePath(picked);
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
            path,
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

  // Ctrl/Cmd + wheel zoom (non-passive so we can prevent browser page zoom).
  useEffect(() => {
    const pane = canvasPaneRef.current;
    if (!pane) return;
    const onWheel = (ev: WheelEvent) => {
      if (!(ev.ctrlKey || ev.metaKey)) return;
      ev.preventDefault();
      const factor = ev.deltaY < 0 ? 1.1 : 1 / 1.1;
      applyZoom(zoomRef.current * factor, ev.clientX, ev.clientY);
    };
    pane.addEventListener("wheel", onWheel, { passive: false });
    return () => pane.removeEventListener("wheel", onWheel);
  }, [render]);

  async function commitFreehand() {
    if (!path) return;
    // Save every completed stroke (plus the in-progress one) as a single ink
    // annotation — the backend takes a list of strokes.
    const pending = stroke.length >= 2 ? [...strokes, stroke] : strokes;
    if (pending.length === 0) return;
    await applyMutation("ink", async (out) => {
      await invoke("pdf_annotate_ink", {
        req: { path, page, strokes: pending, outPath: out },
      });
      setStrokes([]);
      setStroke([]);
      setDrawMode(false);
    });
    setStatus(t(locale, "freehandSaved"));
  }

  async function doRotate() {
    if (!path) return;
    await applyMutation("rotate", async (out) => {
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
    });
  }

  async function doDelete() {
    if (!path || pageCount < 2) return;
    await applyMutation(
      "delete",
      async (out) => {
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
    if (!tesseractAvailable) {
      setStatus("Tesseract not found on PATH — install tesseract-ocr first");
      return;
    }
    await applyMutation(
      "ocr",
      async (out) => {
        if (!tesseractAvailable) {
          setStatus("Tesseract not found on PATH — install tesseract-ocr first");
          return;
        }
        await invoke("ocr_ensure_packs");
        await invoke("ocr_make_searchable_progress", {
          req: {
            inputPdf: path,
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
          : [
              `${FIXTURE_ROOT}/07-page-ops/pseudo-scan-1.png`,
              `${FIXTURE_ROOT}/07-page-ops/pseudo-scan-2.jpg`,
            ]
    )
      .map((p) => normalizeDialogPath(p) ?? p)
      .filter(Boolean);
    if (!list.length) return;
    wantDefaultZoomRef.current = true;
    await applyMutation(
      "images",
      async (out) => {
        await invoke("pdf_images_to_pdf", { images: list, outPath: out });
      },
      0,
      { clearSaveTarget: true },
    );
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
        if (!tesseractAvailable) {
          setStatus("Tesseract not found on PATH — install tesseract-ocr first");
          return;
        }
        await applyMutation(
          "ocr",
          async (out) => {
            await invoke("ocr_ensure_packs");
            await invoke("ocr_make_searchable_progress", {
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
    if (scanBackend?.platform === "windows") {
      setStatus(t(locale, "scanUnavailableWindows"));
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
    const second =
      normalizeDialogPath(other) ??
      `${FIXTURE_ROOT}/07-page-ops/pages-b.pdf`;
    await applyMutation(
      "merge",
      async (out) => {
        await invoke("pdf_merge", { inputs: [path, second], outPath: out });
      },
      0,
      { clearSaveTarget: true },
    );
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

  async function loadFixture(fixturePath: string) {
    if (!fixturePath) return;
    await openPath(fixturePath);
    setSettingsOpen(false);
  }

  // All pending strokes (completed + in-progress) as one multi-subpath SVG path.
  const pendingStrokes = stroke.length ? [...strokes, stroke] : strokes;
  const strokePath = pendingStrokes
    .map((s) =>
      s
        .map(([x, y], i) => {
          const px = x / PDF_SCALE;
          const py = y / PDF_SCALE;
          return `${i === 0 ? "M" : "L"}${px},${py}`;
        })
        .join(" "),
    )
    .join(" ");

  /** Highlight overlay for the selected ink (same coords as the ink-preview). */
  const selectedInkPath = selectedInk
    ? selectedInk.strokes
        .map((s) =>
          s
            .map(([x, y], i) => {
              const px = x / PDF_SCALE;
              const py = y / PDF_SCALE;
              return `${i === 0 ? "M" : "L"}${px},${py}`;
            })
            .join(" "),
        )
        .join(" ")
    : "";
  /** × -button placement: top-right corner of the selected ink's bounding box. */
  const selectedInkDeleteCss = (() => {
    if (!selectedInk) return { left: 0, top: 0 };
    const r = pdfRectToCss({
      x: selectedInk.x0,
      y: selectedInk.y0,
      w: selectedInk.x1 - selectedInk.x0,
      h: selectedInk.y1 - selectedInk.y0,
    });
    return { left: r.left + r.width - 10, top: Math.max(0, r.top - 10) };
  })();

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
  /** Popup placement: right of the note icon, or below it near the right edge. */
  const notePeekCss = (() => {
    if (!notePeek) return { left: 0, top: 0, maxWidth: 260 };
    const r = pdfRectToCss({
      x: notePeek.rect.x0,
      y: notePeek.rect.y0,
      w: notePeek.rect.x1 - notePeek.rect.x0,
      h: notePeek.rect.y1 - notePeek.rect.y0,
    });
    const frameW = frameRef.current?.getBoundingClientRect().width ?? 600;
    const gap = 8;
    const rightSpace = frameW - r.left - r.width - gap * 2;
    if (rightSpace >= 140) {
      return { left: r.left + r.width + gap, top: r.top, maxWidth: Math.min(280, rightSpace) };
    }
    return {
      left: Math.max(4, r.left),
      top: r.top + r.height + gap,
      maxWidth: Math.min(280, frameW - 24),
    };
  })();
  const overlayFontCss = (() => {
    if (!render || !frameRef.current) return insertFontSize;
    const frame = frameRef.current.getBoundingClientRect();
    // PDF points → CSS px using the displayed page scale (not / PDF_SCALE alone).
    return insertFontSize * (frame.height / (render.height * PDF_SCALE));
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
          <button
            type="button"
            className="btn-secondary"
            disabled={busy || !path || undoStack.length === 0}
            onClick={doGlobalUndo}
            title={`${t(locale, "undo")} (Ctrl+Z)`}
            aria-label={t(locale, "undo")}
          >
            ↩
          </button>
          <button
            type="button"
            className="btn-secondary"
            disabled={busy || !path || redoStack.length === 0}
            onClick={doGlobalRedo}
            title={`${t(locale, "redo")} (Ctrl+Shift+Z)`}
            aria-label={t(locale, "redo")}
          >
            ↪
          </button>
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
              <p className="settings-hint">{t(locale, "prefScanContinueHint")}</p>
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
                      scanSaveDir: e.target.value.trim() ? e.target.value : null,
                    }))
                  }
                />
              </label>
              <p className="settings-hint">{t(locale, "prefScanSaveDirHint")}</p>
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
                  setStatus(t(locale, "freehandHint"));
                }
              }}
              disabled={!path}
            />
            {t(locale, "freehandMode")}
          </label>
          <button
            type="button"
            className="btn-secondary"
            disabled={busy || (strokes.length === 0 && stroke.length < 2)}
            onClick={commitFreehand}
          >
            {t(locale, "freehandCommit")}
          </button>
          <button
            type="button"
            className="btn-secondary"
            disabled={strokes.length === 0 && stroke.length === 0}
            onClick={() => {
              setStrokes([]);
              setStroke([]);
              setStatus(t(locale, "freehandCleared"));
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
            disabled={!textBox || boxTextHistoryIndex <= 0}
            onClick={doUndo}
            title={t(locale, "undo")}
            aria-label={t(locale, "undo")}
          >
            {t(locale, "undo")}
          </button>
          <button
            type="button"
            className="btn-secondary"
            disabled={!textBox || boxTextHistoryIndex >= boxTextHistory.length - 1}
            onClick={doRedo}
            title={t(locale, "redo")}
            aria-label={t(locale, "redo")}
          >
            {t(locale, "redo")}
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
            disabled={busy || !path}
            onClick={doRotate}
          >
            {t(locale, "rotate")}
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
            disabled={busy || !path || !tesseractAvailable}
            onClick={doOcr}
          >
            {t(locale, "ocr")}
          </button>
          <button
            type="button"
            className="btn-secondary"
            disabled={busy}
            onClick={doImagesToPdf}
          >
            {t(locale, "scan")}
          </button>
          <button type="button" disabled={busy} onClick={openScanDialog}>
            {t(locale, "scanHardware")}
          </button>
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

            {scanBackend?.platform === "windows" ? (
              <p className="modal-empty">{t(locale, "scanUnavailableWindows")}</p>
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

            {scanBackend?.platform !== "windows" ? (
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
                  scanBackend?.platform === "windows" ||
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
            onPointerUp={onPointerUp}
            onDoubleClick={onPageDoubleClick}
            onPointerLeave={() => {
              // Don't auto-commit text/signature box drags when the pointer
              // leaves the page (easy to do while sizing). Ink strokes still end.
              // Note-move drags use pointer capture, so they commit on release
              // even outside the page — don't fire early here.
              // Freehand strokes use pointer capture + window listeners, so
              // leaving the frame must NOT cut the stroke short.
              if (drawingRef.current) return;
              if (!textDrag && !sigDrag && !noteMoveDrag) onPointerUp();
            }}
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
              src={`data:image/png;base64,${render.pngBase64}`}
              draggable={false}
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
              {noteMoveDrag && noteMoveDrag.moved ? (
                <rect
                  x={(noteMoveDrag.ox + noteMoveDrag.x - noteMoveDrag.startX) / PDF_SCALE}
                  y={(noteMoveDrag.oy + noteMoveDrag.y - noteMoveDrag.startY) / PDF_SCALE}
                  width={noteMoveDrag.w / PDF_SCALE}
                  height={noteMoveDrag.h / PDF_SCALE}
                  className="note-drag-preview"
                />
              ) : null}
              {strokePath ? (
                <path d={strokePath} className="ink-preview" fill="none" />
              ) : null}
              {selectedInkPath ? (
                <path
                  d={selectedInkPath}
                  className="ink-selected"
                  fill="none"
                />
              ) : null}
              {overlayBox && overlayBox.w > 0 && overlayBox.h > 0 ? (
                <rect
                  x={overlayBox.x / PDF_SCALE}
                  y={overlayBox.y / PDF_SCALE}
                  width={overlayBox.w / PDF_SCALE}
                  height={overlayBox.h / PDF_SCALE}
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
            {selectedInk ? (
              <button
                type="button"
                className="ink-delete-btn"
                style={{
                  left: selectedInkDeleteCss.left,
                  top: selectedInkDeleteCss.top,
                }}
                aria-label={t(locale, "inkDelete")}
                title={t(locale, "inkDelete")}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() =>
                  deleteSelectedInk().catch((err) => setStatus(String(err)))
                }
              >
                ×
              </button>
            ) : null}
            {textBox && textBoxCss ? (
              <textarea
                ref={boxInputRef}
                className="text-box-input"
                rows={1}
                style={{
                  left: textBoxCss.left,
                  top: textBoxCss.top,
                  width: Math.max(textBoxCss.width, overlayFontCss * 4),
                  height: Math.max(textBoxCss.height, overlayFontCss * 1.35),
                  fontSize: `${overlayFontCss}px`,
                  lineHeight: "1.25",
                }}
                value={boxText}
                placeholder={t(
                  locale,
                  textBoxKind === "note" ? "noteTextPlaceholder" : "insertTextContent",
                )}
                aria-label={t(
                  locale,
                  textBoxKind === "note" ? "noteTextPlaceholder" : "insertTextContent",
                )}
                onChange={(e) => {
                  const val = e.target.value;
                  setBoxText(val);
                  // Push new state, truncating any redo history
                  setBoxTextHistory((prev) => {
                    const next = prev.slice(0, boxTextHistoryIndex + 1);
                    next.push(val);
                    return next;
                  });
                  setBoxTextHistoryIndex((prev) => prev + 1);
                }}
                onPointerDown={(e) => e.stopPropagation()}
              />
            ) : null}
            {notePeek ? (
              <div
                ref={notePeekRef}
                className="note-peek"
                style={{
                  left: notePeekCss.left,
                  top: notePeekCss.top,
                  maxWidth: notePeekCss.maxWidth,
                }}
                onPointerDown={(e) => e.stopPropagation()}
              >
                <div className="note-peek-text">{notePeek.contents}</div>
                <button
                  type="button"
                  className="note-peek-close"
                  aria-label={t(locale, "notePeekClose")}
                  onClick={() => setNotePeek(null)}
                >
                  ×
                </button>
              </div>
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
