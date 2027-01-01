import assert from "node:assert/strict";
import test from "node:test";
import { en } from "../src/i18n/en.ts";
import { ar } from "../src/i18n/ar.ts";
import { normalizeAsciiDigits } from "../src/i18n/digits.ts";
import { formatPlural } from "../src/i18n/plural.ts";

function extractPlaceholders(str: string): string[] {
  const found = Array.from(str.matchAll(/\{(\w+)\}/g), (m) => m[1]);
  return Array.from(new Set(found)).sort();
}

test("i18n parity: ar.ts matches every key and {placeholder} in en.ts with non-empty text", () => {
  const enKeys = Object.keys(en).sort();
  const arKeys = Object.keys(ar).sort();
  assert.deepEqual(arKeys, enKeys, "Arabic dictionary keys must match English keys 1:1");

  for (const key of enKeys as Array<keyof typeof en>) {
    assert.ok(en[key].trim().length > 0, `Empty en value for ${key}`);
    assert.ok(ar[key].trim().length > 0, `Empty ar value for ${key}`);
    assert.deepEqual(
      extractPlaceholders(ar[key]),
      extractPlaceholders(en[key]),
      `Placeholder mismatch for key: ${key}`,
    );
  }
});

test("i18n digits: normalizeAsciiDigits converts Eastern Arabic & Persian numerals to 0-9", () => {
  assert.equal(normalizeAsciiDigits("٠١٢٣٤٥٦٧٨٩"), "0123456789");
  assert.equal(normalizeAsciiDigits("۰۱۲۳۴۵۶۷۸۹"), "0123456789");
  assert.equal(normalizeAsciiDigits("48٢-9١0"), "482-910");
  assert.equal(normalizeAsciiDigits("abc-123"), "abc-123");
});

test("i18n plural: supports all 6 Arabic CLDR plural categories", () => {
  const forms = {
    zero: "لا توجد حلقات",
    one: "حلقة واحدة",
    two: "حلقتان",
    few: "{count} حلقات",
    many: "{count} حلقة",
    other: "{count} حلقة",
  };
  assert.equal(formatPlural("ar", 0, forms), "لا توجد حلقات");
  assert.equal(formatPlural("ar", 1, forms), "حلقة واحدة");
  assert.equal(formatPlural("ar", 2, forms), "حلقتان");
  assert.equal(formatPlural("ar", 5, forms), "5 حلقات");
  assert.equal(formatPlural("ar", 15, forms), "15 حلقة");
  assert.equal(formatPlural("ar", 102, forms), "102 حلقة");
});
