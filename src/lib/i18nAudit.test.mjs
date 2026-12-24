import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const SRC_DIR = path.resolve("src");

function walk(dir, exts, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (["node_modules", "dist", "target", ".git"].includes(entry.name)) continue;
      walk(p, exts, out);
    } else if (
      exts.some((ext) => entry.name.endsWith(ext)) &&
      !entry.name.endsWith(".d.ts") &&
      !entry.name.endsWith(".test.mjs")
    ) {
      out.push(p);
    }
  }
  return out;
}

function extractFlatObjectKeys(filePath) {
  const sf = ts.createSourceFile(
    filePath,
    fs.readFileSync(filePath, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const map = new Map();
  function visit(node, prefix = "") {
    if (
      ts.isPropertyAssignment(node) &&
      (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name))
    ) {
      const key = prefix ? `${prefix}.${node.name.text}` : node.name.text;
      if (ts.isObjectLiteralExpression(node.initializer)) {
        node.initializer.properties.forEach((p) => visit(p, key));
      } else if (
        ts.isStringLiteral(node.initializer) ||
        ts.isNoSubstitutionTemplateLiteral(node.initializer)
      ) {
        map.set(key, node.initializer.text);
      } else {
        map.set(key, node.initializer.getText(sf));
      }
    } else {
      ts.forEachChild(node, (c) => visit(c, prefix));
    }
  }
  visit(sf);
  return map;
}

function isLocaleCondition(node) {
  let cur = node.parent;
  while (cur) {
    if (ts.isConditionalExpression(cur)) {
      const condText = cur.condition.getText();
      if (/\b(isAr|locale|dir|lang|arabic)\b/i.test(condText) || /getLocale\s*\(/.test(condText)) {
        return true;
      }
    }
    if (ts.isIfStatement(cur)) {
      const condText = cur.expression.getText();
      if (/\b(isAr|locale|dir|lang|arabic)\b/i.test(condText) || /getLocale\s*\(/.test(condText)) {
        return true;
      }
    }
    cur = cur.parent;
  }
  return false;
}

test("i18n parity: en.ts and ar.ts have matching keys and no untranslated Latin-only values", () => {
  const en = extractFlatObjectKeys(path.join(SRC_DIR, "i18n", "en.ts"));
  const ar = extractFlatObjectKeys(path.join(SRC_DIR, "i18n", "ar.ts"));

  const missingInAr = [...en.keys()].filter((k) => !ar.has(k));
  const extraInAr = [...ar.keys()].filter((k) => !en.has(k));
  assert.deepEqual(missingInAr, [], `Keys missing in ar.ts: ${missingInAr.join(", ")}`);
  assert.deepEqual(extraInAr, [], `Extra keys in ar.ts: ${extraInAr.join(", ")}`);

  const allowIdentical = new Set(["lang.switchToEnglish", "lang.english", "sub.magicSync"]);
  const untranslated = [...ar.entries()]
    .filter(([k, v]) => !allowIdentical.has(k) && !/[\u0600-\u06FF]/.test(v) && /[A-Za-z]{2,}/.test(v))
    .map(([k, v]) => `${k}: ${v}`);
  assert.deepEqual(untranslated, [], `Untranslated values in ar.ts: ${untranslated.join("; ")}`);
});

test("Arabic terminology: zero banned or awkward terms in src/", () => {
  const banned = /كاش|الكاش|الشات|الفويس|المايك|السيرفر|تصدير|استيراد|معايرة|موقوف|معتم|تأثيرات التمويه|عند التمرير|تثبيت بالأعلى|المتحكم|الترحيل|مُرحّل|مرحّل|عبارة الاسترداد|خزنة الاسترداد/;
  const hits = [];
  for (const file of walk(SRC_DIR, [".ts", ".tsx"])) {
    if (path.basename(file) === "emojiCatalog.ts") continue;
    const rel = path.relative(".", file).replace(/\\/g, "/");
    const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
    lines.forEach((line, idx) => {
      if (banned.test(line)) {
        hits.push(`${rel}:${idx + 1} ${line.trim()}`);
      }
    });
  }
  assert.deepEqual(hits, [], `Found banned Arabic terms:\n${hits.join("\n")}`);
});

test("JSX attributes: zero untranslated static English title/placeholder/aria-label/alt attributes", () => {
  const attrs = new Set(["title", "placeholder", "aria-label", "ariaLabel", "alt"]);
  const hits = [];

  for (const file of walk(SRC_DIR, [".tsx"])) {
    const rel = path.relative(".", file).replace(/\\/g, "/");
    const text = fs.readFileSync(file, "utf8");
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

    function visit(node) {
      if (ts.isJsxAttribute(node) && attrs.has(node.name.getText(sf)) && node.initializer) {
        let strVal = null;
        if (ts.isStringLiteral(node.initializer)) {
          strVal = node.initializer.text;
        } else if (
          ts.isJsxExpression(node.initializer) &&
          node.initializer.expression &&
          (ts.isStringLiteral(node.initializer.expression) ||
            ts.isNoSubstitutionTemplateLiteral(node.initializer.expression))
        ) {
          strVal = node.initializer.expression.text;
        }
        if (
          strVal !== null &&
          !isLocaleCondition(node) &&
          !/[\u0600-\u06FF]/.test(strVal) &&
          /[A-Za-z]{2,}/.test(strVal) &&
          !/^(Epilod|Epilod Party|Epilod Cloud|MPV|QR|URL|ID|RGB|HEX|HD|4K|OBS|VIP|OK|ms|dB|kbps|https?:\/\/|#|@|\u2066.*\u2069)/i.test(
            strVal.trim(),
          ) &&
          !/^[a-z0-9_.\-/:]+$/.test(strVal.trim())
        ) {
          const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
          hits.push(`${rel}:${line} ${node.name.getText(sf)}=${JSON.stringify(strVal)}`);
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(sf);
  }
  assert.deepEqual(hits, [], `Found untranslated JSX attributes:\n${hits.join("\n")}`);
});

test("Locale date/time formatting: Arabic branches never call bare toLocale*String()", () => {
  const hits = [];
  for (const file of walk(SRC_DIR, [".ts", ".tsx"])) {
    const rel = path.relative(".", file).replace(/\\/g, "/");
    const text = fs.readFileSync(file, "utf8");
    const sf = ts.createSourceFile(
      file,
      text,
      ts.ScriptTarget.Latest,
      true,
      file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );

    function visit(node) {
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        /^toLocale(Date|Time)?String$/.test(node.expression.name.text) &&
        node.arguments.length === 0
      ) {
        const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
        // Check if it's strictly inside the English branch of an isAr ternary
        let inEnglishBranch = false;
        let cur = node.parent;
        while (cur) {
          if (ts.isConditionalExpression(cur)) {
            const cond = cur.condition.getText(sf);
            if (/\b(isAr|locale\s*===\s*["']ar["']|getLocale\(\)\s*===\s*["']ar["'])\b/.test(cond)) {
              let pos = node;
              while (pos.parent && pos.parent !== cur) pos = pos.parent;
              if (pos === cur.whenFalse) inEnglishBranch = true;
              break;
            }
          }
          cur = cur.parent;
        }
        if (!inEnglishBranch) {
          hits.push(`${rel}:${line} ${node.getText(sf)}`);
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(sf);
  }
  assert.deepEqual(hits, [], `Found bare toLocale*String() calls:\n${hits.join("\n")}`);
});

test("Avatar Customizer: every label in customAvatarSchema.ts has an Arabic translation", () => {
  const schemaSrc = fs.readFileSync(
    path.join(SRC_DIR, "components", "ui", "avatar", "customAvatarSchema.ts"),
    "utf8",
  );
  const arMapSrc = fs.readFileSync(
    path.join(SRC_DIR, "components", "ui", "avatar", "customAvatarLabelsAr.ts"),
    "utf8",
  );
  const schemaLabels = [...new Set([...schemaSrc.matchAll(/label:\s*"([^"]+)"/g)].map((m) => m[1]))];
  const arKeys = new Set([...arMapSrc.matchAll(/^\s*"([^"]+)":\s*"/gm)].map((m) => m[1]));
  const missing = schemaLabels.filter((label) => !arKeys.has(label));
  assert.deepEqual(
    missing,
    [],
    `Missing Arabic translations in customAvatarLabelsAr.ts: ${missing.join(", ")}`,
  );
});
