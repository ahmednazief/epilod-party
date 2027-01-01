/**
 * Zero-dependency locale reader safe for both browser/Tauri and pure Node ESM tests.
 * Reads `document.documentElement.dataset.locale` / `.lang` (synced by `syncDocumentLocale`)
 * and falls back to `localStorage.getItem("ep.locale")`.
 */
export function getLocale(): "en" | "ar" {
  try {
    if (typeof document !== "undefined" && document.documentElement) {
      const ds = document.documentElement.dataset?.locale;
      if (ds === "ar" || ds === "en") return ds;
      const lang = document.documentElement.lang?.toLowerCase();
      if (lang?.startsWith("ar")) return "ar";
      if (lang?.startsWith("en")) return "en";
    }
  } catch {
    // Ignore DOM access issues
  }
  try {
    if (typeof localStorage !== "undefined") {
      const saved = localStorage.getItem("ep.locale");
      if (saved === "ar" || saved === "en") return saved;
    }
  } catch {
    // Ignore storage restrictions
  }
  return "en";
}
