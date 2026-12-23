/**
 * Normalizes Eastern Arabic (٠-٩) and Extended Arabic-Indic/Persian (۰-۹) digits
 * to standard ASCII digits (0-9) for OTP inputs, search, and numeric fields.
 */
export function normalizeAsciiDigits(input: string): string {
  return input.replace(/[\u0660-\u0669\u06F0-\u06F9]/g, (ch) => {
    const code = ch.charCodeAt(0);
    if (code >= 0x0660 && code <= 0x0669) {
      return String(code - 0x0660);
    }
    return String(code - 0x06f0);
  });
}

/**
 * Formats timestamps using the active UI locale while keeping clear Western numerals (0-9).
 */
export function formatLocaleDate(
  ts: number,
  locale: "en" | "ar",
  options?: Intl.DateTimeFormatOptions,
): string {
  if (!ts || !Number.isFinite(ts)) return "";
  const tag = locale === "ar" ? "ar-EG-u-nu-latn" : "en-US";
  try {
    return new Intl.DateTimeFormat(tag, options).format(new Date(ts));
  } catch {
    return "";
  }
}
