export type AppLocale = "en" | "ar";

export interface PluralForms {
  zero?: string;
  one: string;
  two?: string;
  few?: string;
  many?: string;
  other: string;
}

const pluralRuleCache = new Map<AppLocale, Intl.PluralRules>();

function getPluralRules(locale: AppLocale): Intl.PluralRules {
  let pr = pluralRuleCache.get(locale);
  if (!pr) {
    pr = new Intl.PluralRules(locale === "ar" ? "ar" : "en");
    pluralRuleCache.set(locale, pr);
  }
  return pr;
}

/**
 * Resolves localized plural strings using CLDR rules (including all 6 Arabic categories).
 * Replaces `{count}` and any extra `{key}` placeholders.
 */
export function formatPlural(
  locale: AppLocale,
  count: number,
  forms: PluralForms,
  params?: Record<string, string | number>,
): string {
  const safeCount = Number.isFinite(count) ? count : 0;
  let template: string;
  if (safeCount === 0 && forms.zero) {
    template = forms.zero;
  } else {
    const category = getPluralRules(locale).select(safeCount);
    template =
      (category === "zero" && forms.zero) ||
      (category === "one" && forms.one) ||
      (category === "two" && forms.two) ||
      (category === "few" && forms.few) ||
      (category === "many" && forms.many) ||
      forms.other;
  }
  return template.replace(/\{(\w+)\}/g, (_match, key: string) => {
    if (key === "count") return String(safeCount);
    const val = params?.[key];
    return val !== undefined ? String(val) : `{${key}}`;
  });
}
