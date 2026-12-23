import { useCallback } from "react";
import * as ReactDOM from "react-dom";
import { ar } from "./ar";
import { en, type TranslationKey } from "./en";
import { formatPlural, type AppLocale, type PluralForms } from "./plural";
import { isDesktop, safeInvoke } from "../lib/bridge";
import { useAppStore } from "../store/useAppStore";

export type { AppLocale, TranslationKey, PluralForms };
export { normalizeAsciiDigits, formatLocaleDate } from "./digits";

const DICTS: Record<AppLocale, Record<TranslationKey, string>> = { en, ar };

export function detectInitialLocale(): AppLocale {
  try {
    if (typeof localStorage !== "undefined") {
      const saved = localStorage.getItem("ep.locale");
      if (saved === "ar" || saved === "en") return saved;
    }
  } catch {
    // Ignore storage read restrictions
  }
  try {
    if (typeof navigator !== "undefined" && typeof navigator.language === "string") {
      if (navigator.language.toLowerCase().startsWith("ar")) {
        return "ar";
      }
    }
  } catch {
    // Ignore navigator errors
  }
  return "en";
}

export function getLocaleDir(locale: AppLocale): "ltr" | "rtl" {
  return locale === "ar" ? "rtl" : "ltr";
}

export function getLocale(): AppLocale {
  return useAppStore.getState().locale;
}

export function getDir(): "ltr" | "rtl" {
  return getLocaleDir(getLocale());
}

export function translate(
  locale: AppLocale,
  key: TranslationKey,
  params?: Record<string, string | number>,
): string {
  const dict = DICTS[locale] ?? en;
  const raw = dict[key] ?? en[key] ?? key;
  if (!params) return raw;
  return raw.replace(/\{(\w+)\}/g, (_match, name: string) => {
    const val = params[name];
    return val !== undefined ? String(val) : `{${name}}`;
  });
}

export function t(key: TranslationKey, params?: Record<string, string | number>): string {
  return translate(getLocale(), key, params);
}

export function tPlural(
  count: number,
  forms: { en: PluralForms; ar: PluralForms },
  params?: Record<string, string | number>,
): string {
  const locale = getLocale();
  return formatPlural(locale, count, forms[locale], params);
}

export function syncDocumentLocale(locale: AppLocale): void {
  if (typeof document !== "undefined") {
    document.documentElement.lang = locale;
    document.documentElement.dataset.locale = locale;
  }
  if (isDesktop()) {
    void safeInvoke("tray_set_locale", {
      labels: {
        show: translate(locale, "tray.show"),
        playPause: translate(locale, "tray.playPause"),
        muteMic: translate(locale, "tray.muteMic"),
        quit: translate(locale, "tray.quit"),
      },
    }).catch(() => undefined);
  }
}

let localeSwitchTimer: number | null = null;
let localeTransitionSeq = 0;

/**
 * Smoothly switches between EN (LTR) and AR (RTL) using a crisp
 * Telegram-style Circular Reveal expanding from the clicked control
 * (zero blur, zero window scale).
 */
export function switchLocaleWithTransition(
  next: AppLocale,
  origin?: { x: number; y: number },
): void {
  const current = useAppStore.getState().locale;
  if (current === next) return;

  const apply = () => {
    useAppStore.getState().setLocale(next);
  };

  if (typeof document === "undefined") {
    apply();
    return;
  }

  const calmMotion = document.documentElement.dataset.reducedMotion === "true";
  const osReduced =
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  if (calmMotion) {
    apply();
    return;
  }

  const seq = ++localeTransitionSeq;
  const videoActive = document.documentElement.classList.contains("ep-video-active");
  const doc = document as Document & {
    startViewTransition?: (cb: () => void) => {
      ready?: Promise<void>;
      finished: Promise<void>;
    };
  };

  if (!osReduced && !videoActive && typeof doc.startViewTransition === "function") {
    const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
    const vh = typeof window !== "undefined" ? window.innerHeight : 720;
    let x = vw / 2;
    let y = vh / 2;

    if (origin && Number.isFinite(origin.x) && Number.isFinite(origin.y)) {
      x = origin.x;
      y = origin.y;
    } else if (
      document.activeElement instanceof HTMLElement &&
      document.activeElement !== document.body &&
      document.activeElement !== document.documentElement
    ) {
      const rect = document.activeElement.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        x = rect.left + rect.width / 2;
        y = rect.top + rect.height / 2;
      }
    }

    const endRadius = Math.ceil(Math.hypot(Math.max(x, vw - x), Math.max(y, vh - y)));
    const cx = Math.round(x);
    const cy = Math.round(y);
    const root = document.documentElement;
    root.dataset.localeSwitching = "true";

    const vt = doc.startViewTransition(() => {
      if (typeof ReactDOM.flushSync === "function") {
        ReactDOM.flushSync(apply);
      } else {
        apply();
      }
    });
    void vt.ready
      ?.then(() => {
        if (seq !== localeTransitionSeq) return;
        root.animate(
          {
            clipPath: [
              `circle(0px at ${cx}px ${cy}px)`,
              `circle(${endRadius}px at ${cx}px ${cy}px)`,
            ],
          },
          {
            duration: 440,
            easing: "cubic-bezier(0.22, 1, 0.36, 1)",
            pseudoElement: "::view-transition-new(root)",
            fill: "both",
          },
        );
      })
      .catch(() => undefined);
    void vt.finished.finally(() => {
      if (seq !== localeTransitionSeq) return;
      delete root.dataset.localeSwitching;
    });
    return;
  }

  // Fallback crossfade
  if (localeSwitchTimer !== null) {
    window.clearTimeout(localeSwitchTimer);
  }
  document.documentElement.classList.add("ep-locale-fade");
  localeSwitchTimer = window.setTimeout(() => {
    apply();
    window.requestAnimationFrame(() => {
      document.documentElement.classList.remove("ep-locale-fade");
      localeSwitchTimer = null;
    });
  }, 110);
}

export function useI18n() {
  const locale = useAppStore((s) => s.locale);
  const setLocale = useAppStore((s) => s.setLocale);
  const dir = getLocaleDir(locale);
  const isRtl = dir === "rtl";

  const tr = useCallback(
    (key: TranslationKey, params?: Record<string, string | number>) =>
      translate(locale, key, params),
    [locale],
  );

  const trPlural = useCallback(
    (
      count: number,
      forms: { en: PluralForms; ar: PluralForms },
      params?: Record<string, string | number>,
    ) => formatPlural(locale, count, forms[locale], params),
    [locale],
  );

  return {
    locale,
    setLocale,
    dir,
    isRtl,
    t: tr,
    tPlural: trPlural,
  };
}
