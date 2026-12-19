export interface CapturedElementTarget {
  nx: number;
  ny: number;
  nw: number;
  nh: number;
  label: string;
  area: number;
  depth: number;
  radiusPx: number;
}

const TARGET_SELECTOR = [
  '[role="dialog"]',
  '[role="menu"]',
  '[role="listbox"]',
  '[role="tablist"]',
  "aside",
  "header",
  "nav",
  "section",
  "form",
  "button",
  "input",
  "textarea",
  '[data-glass-region="true"]',
  ".ep-glass-sheet",
  ".ep-glass-capsule",
  ".ep-glass-submenu",
  ".ep-lobby-card",
  ".ep-liquid-popover",
  ".ep-liquid-card-soft",
  ".ep-social-toast-glass",
].join(",");

const CONTAINER_TAGS = new Set(["SECTION", "ASIDE", "HEADER", "NAV", "FORM"]);
const CONTAINER_ROLES = new Set(["dialog", "menu", "listbox", "tablist"]);

function truncateLabel(raw: string, maxLen: number): string {
  const clean = raw.replace(/\s+/g, " ").trim();
  if (!clean) return "";
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean;
}

function getElementDepth(el: Element): number {
  let depth = 0;
  let cur: Element | null = el;
  while (cur.parentElement) {
    depth += 1;
    cur = cur.parentElement;
  }
  return depth;
}

function deriveElementLabel(el: Element): string {
  const aria = el.getAttribute("aria-label");
  if (aria) {
    const label = truncateLabel(aria, 32);
    if (label) return label;
  }

  const title = el.getAttribute("title");
  if (title) {
    const label = truncateLabel(title, 32);
    if (label) return label;
  }

  const role = el.getAttribute("role") || "";
  const tag = el.tagName.toUpperCase();

  if (CONTAINER_TAGS.has(tag) || CONTAINER_ROLES.has(role)) {
    const heading = el.querySelector("h1, h2, h3");
    if (heading?.textContent) {
      const label = truncateLabel(heading.textContent, 32);
      if (label) return label;
    }
  }

  if (tag === "BUTTON" && el.textContent) {
    const label = truncateLabel(el.textContent, 28);
    if (label) return label;
  }

  if (tag === "INPUT" || tag === "TEXTAREA") {
    const placeholder = el.getAttribute("placeholder");
    if (placeholder) {
      const label = truncateLabel(placeholder, 28);
      if (label) return label;
    }
    return "Input";
  }

  if (role === "dialog") return "Dialog";
  if (role === "menu") return "Menu";
  if (role === "listbox") return "List";
  if (role === "tablist") return "Tabs";
  if (tag === "ASIDE") return "Panel";
  if (tag === "HEADER") return "Header";
  if (tag === "NAV") return "Navigation";
  if (tag === "SECTION") return "Section";
  if (tag === "FORM") return "Form";
  if (tag === "BUTTON") return "Button";
  if (el.classList.contains("ep-glass-sheet") || el.classList.contains("ep-liquid-popover")) {
    return "Popover";
  }
  if (el.classList.contains("ep-glass-submenu")) return "Menu";
  if (el.classList.contains("ep-lobby-card") || el.classList.contains("ep-liquid-card-soft")) {
    return "Card";
  }
  if (el.classList.contains("ep-social-toast-glass")) return "Notification";
  return "Element";
}

function isGenericLabel(label: string): boolean {
  return (
    label === "Element" ||
    label === "Panel" ||
    label === "Section" ||
    label === "Card" ||
    label === "Popover" ||
    label === "Dialog" ||
    label === "Menu" ||
    label === "Button" ||
    label === "Input"
  );
}

/**
 * Captures a lightweight normalized map (0..1) of visible UI elements in the live DOM
 * right before the bug report overlay opens, matching 1:1 with the window screenshot.
 */
export function captureDomElementTargets(): CapturedElementTarget[] {
  if (typeof window === "undefined" || typeof document === "undefined") return [];
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  if (vw <= 0 || vh <= 0) return [];
  const viewportArea = vw * vh;

  const nodes = document.querySelectorAll(TARGET_SELECTOR);
  const candidates: CapturedElementTarget[] = [];

  for (const el of nodes) {
    if (el.closest('[data-bug-report-overlay="true"]')) continue;
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
      continue;
    }
    const tag = el.tagName.toUpperCase();
    const role = el.getAttribute("role") || "";
    const isStructural =
      CONTAINER_TAGS.has(tag) ||
      CONTAINER_ROLES.has(role) ||
      el.classList.contains("ep-glass-sheet") ||
      el.classList.contains("ep-lobby-card");
    if (style.pointerEvents === "none" && !isStructural) continue;

    const r = el.getBoundingClientRect();
    const left = Math.max(0, r.left);
    const top = Math.max(0, r.top);
    const right = Math.min(vw, r.right);
    const bottom = Math.min(vh, r.bottom);
    const w = right - left;
    const h = bottom - top;
    if (w < 18 || h < 18) continue;

    const areaRatio = (w * h) / viewportArea;
    if (areaRatio > 0.92) continue;

    const rawRadius = parseFloat(style.borderTopLeftRadius || style.borderRadius || "10");
    const radiusPx = Number.isFinite(rawRadius)
      ? Math.max(6, Math.min(20, Math.round(rawRadius)))
      : 10;

    candidates.push({
      nx: left / vw,
      ny: top / vh,
      nw: w / vw,
      nh: h / vh,
      label: deriveElementLabel(el),
      area: areaRatio,
      depth: getElementDepth(el),
      radiusPx,
    });
  }

  // Deduplicate near-identical boxes, preferring richer labels then deeper nodes
  const deduped: CapturedElementTarget[] = [];
  for (const c of candidates) {
    const existingIdx = deduped.findIndex(
      (d) =>
        Math.abs(d.nx - c.nx) < 0.008 &&
        Math.abs(d.ny - c.ny) < 0.008 &&
        Math.abs(d.nw - c.nw) < 0.008 &&
        Math.abs(d.nh - c.nh) < 0.008,
    );
    if (existingIdx === -1) {
      deduped.push(c);
      continue;
    }
    const existing = deduped[existingIdx];
    const cRich = !isGenericLabel(c.label);
    const eRich = !isGenericLabel(existing.label);
    if ((cRich && !eRich) || (cRich === eRich && c.depth > existing.depth)) {
      deduped[existingIdx] = c;
    }
  }

  deduped.sort((a, b) => a.area - b.area || b.depth - a.depth);
  return deduped;
}

/**
 * Returns all captured targets containing normalized point (nx, ny),
 * ordered from smallest/most-specific to largest parent container.
 */
export function findElementTargetsAtPoint(
  targets: readonly CapturedElementTarget[],
  nx: number,
  ny: number,
): CapturedElementTarget[] {
  return targets.filter(
    (t) => nx >= t.nx && nx <= t.nx + t.nw && ny >= t.ny && ny <= t.ny + t.nh,
  );
}

/**
 * Expands a normalized rect by padPx pixels on each side (clamped to [0, 1]).
 */
export function padNormalizedRect(
  target: { nx: number; ny: number; nw: number; nh: number },
  padPx = 8,
  vw = typeof window !== "undefined" ? window.innerWidth : 1280,
  vh = typeof window !== "undefined" ? window.innerHeight : 720,
): { nx: number; ny: number; nw: number; nh: number } {
  const px = vw > 0 ? padPx / vw : 0;
  const py = vh > 0 ? padPx / vh : 0;
  const left = Math.max(0, target.nx - px);
  const top = Math.max(0, target.ny - py);
  const right = Math.min(1, target.nx + target.nw + px);
  const bottom = Math.min(1, target.ny + target.nh + py);
  return {
    nx: left,
    ny: top,
    nw: Math.max(0.005, right - left),
    nh: Math.max(0.005, bottom - top),
  };
}
