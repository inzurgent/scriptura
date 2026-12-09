/** Persisted UI prefs (localStorage — survives Flatpak relaunches). */

import { detectLocale, isLocale, type Locale } from "./i18n";

export type DefaultZoomMode = "fitWidth" | "fitPage" | "100" | "custom";
export type ScanContinueMode = "onePdf" | "separatePdfs";

export type UiPrefs = {
  /** UI language (en/de). */
  locale: Locale;
  defaultZoomMode: DefaultZoomMode;
  /** Used when defaultZoomMode === "custom" (25–400). */
  defaultZoomPercent: number;
  /** Hex accent for buttons; null/empty = theme default. */
  accentColor: string | null;
  scanContinueMode: ScanContinueMode;
  /**
   * Override directory for scanned PDFs. null = XDG Documents/scan.
   * Absolute path preferred; created on use when possible.
   */
  scanSaveDir: string | null;
  /** When true, scans land in Documents/scan without prompting (not dirty). */
  autosave: boolean;
};

const STORAGE_KEY = "scriptura.uiPrefs";

export const DEFAULT_ACCENT_LIGHT = "#2c5f52";
export const DEFAULT_ACCENT_DARK = "#5a9a88";

export const defaultUiPrefs: UiPrefs = {
  locale: "en",
  defaultZoomMode: "fitWidth",
  defaultZoomPercent: 100,
  accentColor: null,
  scanContinueMode: "onePdf",
  scanSaveDir: null,
  autosave: true,
};

function normalizeHex(raw: string): string | null {
  const s = raw.trim();
  const m = /^#?([0-9a-fA-F]{6})$/.exec(s);
  if (!m) return null;
  return `#${m[1].toLowerCase()}`;
}

export function loadUiPrefs(): UiPrefs {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return { ...defaultUiPrefs, locale: detectLocale() };
    }
    const parsed = JSON.parse(raw) as Partial<UiPrefs>;
    const mode = parsed.defaultZoomMode;
    const zoomOk =
      mode === "fitWidth" ||
      mode === "fitPage" ||
      mode === "100" ||
      mode === "custom";
    const pct = Number(parsed.defaultZoomPercent);
    const cont = parsed.scanContinueMode;
    const contOk = cont === "onePdf" || cont === "separatePdfs";
    const accent =
      typeof parsed.accentColor === "string" && parsed.accentColor
        ? normalizeHex(parsed.accentColor)
        : null;
    const saveDir =
      typeof parsed.scanSaveDir === "string" && parsed.scanSaveDir.trim()
        ? parsed.scanSaveDir.trim()
        : null;
    return {
      locale: isLocale(parsed.locale) ? parsed.locale : detectLocale(),
      defaultZoomMode: zoomOk ? mode : defaultUiPrefs.defaultZoomMode,
      defaultZoomPercent:
        Number.isFinite(pct) && pct >= 25 && pct <= 400
          ? Math.round(pct)
          : defaultUiPrefs.defaultZoomPercent,
      accentColor: accent,
      scanContinueMode: contOk ? cont : defaultUiPrefs.scanContinueMode,
      scanSaveDir: saveDir,
      autosave:
        typeof parsed.autosave === "boolean"
          ? parsed.autosave
          : defaultUiPrefs.autosave,
    };
  } catch {
    return { ...defaultUiPrefs, locale: detectLocale() };
  }
}

export function saveUiPrefs(prefs: UiPrefs): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    /* ignore */
  }
}

function srgbToLin(c: number): number {
  const x = c / 255;
  return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
}

/** Relative luminance 0–1 for #rrggbb. */
export function hexLuminance(hex: string): number {
  const n = normalizeHex(hex);
  if (!n) return 0;
  const r = parseInt(n.slice(1, 3), 16);
  const g = parseInt(n.slice(3, 5), 16);
  const b = parseInt(n.slice(5, 7), 16);
  return 0.2126 * srgbToLin(r) + 0.7152 * srgbToLin(g) + 0.0722 * srgbToLin(b);
}

/** Button label color with readable contrast on the accent fill. */
export function contrastButtonFg(accentHex: string): string {
  return hexLuminance(accentHex) > 0.45 ? "#0e1210" : "#f6faf8";
}

/** Apply or clear --accent / --btn-fg overrides on <html>. */
export function applyAccentColor(accent: string | null): void {
  const root = document.documentElement;
  const hex = accent ? normalizeHex(accent) : null;
  if (!hex) {
    root.style.removeProperty("--accent");
    root.style.removeProperty("--btn-fg");
    return;
  }
  root.style.setProperty("--accent", hex);
  root.style.setProperty("--btn-fg", contrastButtonFg(hex));
}

export function normalizeAccentInput(raw: string): string | null {
  return normalizeHex(raw);
}
