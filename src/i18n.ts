import en from "../locales/en/common.json";
import de from "../locales/de/common.json";

export type Locale = "en" | "de";
export type Messages = typeof en;

const catalogs: Record<Locale, Messages> = { en, de };

export function detectLocale(): Locale {
  const nav = typeof navigator !== "undefined" ? navigator.language : "en";
  return nav.toLowerCase().startsWith("de") ? "de" : "en";
}

export function t(locale: Locale, key: keyof Messages): string {
  return catalogs[locale][key] ?? catalogs.en[key] ?? String(key);
}

export function availableLocales(): Locale[] {
  return ["en", "de"];
}

/** Native language name for Settings (not translated). */
export function localeNativeName(code: Locale): string {
  switch (code) {
    case "de":
      return "Deutsch";
    default:
      return "English";
  }
}

export function isLocale(value: unknown): value is Locale {
  return value === "en" || value === "de";
}
