export interface ShortcutSpec {
  keys: string[];
  label: string;
  category: "Playback" | "Subtitles" | "Room & Window";
}

export const SHORTCUT_CATEGORIES: ShortcutSpec["category"][] = [
  "Playback",
  "Subtitles",
  "Room & Window",
];

const SHORTCUT_CATEGORY_LABELS_AR: Record<ShortcutSpec["category"], string> = {
  Playback: "التشغيل",
  Subtitles: "الترجمة",
  "Room & Window": "الغرفة والنافذة",
};

const SHORTCUT_LABELS_AR: Record<string, string> = {
  "Play / Pause": "تشغيل / إيقاف مؤقت",
  "Seek ±5 seconds": "تقديم / ترجيع 5 ثوانٍ",
  "Seek ±10 seconds": "تقديم / ترجيع 10 ثوانٍ",
  "Volume ±5%": "رفع / خفض الصوت \u2066±5%\u2069",
  "Mute / Unmute mic (in voice) or audio": "كتم / إلغاء كتم الميكروفون أو الصوت",
  "Mute / Unmute video audio": "كتم / إلغاء كتم صوت الفيديو",
  "Skip detected intro": "تخطي المقدمة",
  "Playback speed ±0.1× (or Party Speed in room)": "سرعة التشغيل (\u2066±0.1×\u2069 أو سرعة الغرفة)",
  "Audio delay −50ms / +50ms": "تأخير الصوت (\u2066-50ms\u2069 / \u2066+50ms\u2069)",
  "Toggle subtitle visibility": "إظهار / إخفاء الترجمة",
  "Cycle subtitle track": "تغيير مسار الترجمة",
  "Subtitle timing −0.1s (Shift + Z for +0.1s)": "توقيت الترجمة (\u2066-0.1s\u2069، و\u2066Shift + Z\u2069 للزيادة)",
  "Toggle fullscreen": "ملء الشاشة",
  "Exit fullscreen or close dialog": "الخروج من ملء الشاشة أو إغلاق النافذة",
  "Toggle Ready state in room": "تغيير حالة الجاهزية في الغرفة",
  "Toggle Party Lounge (in room)": "إظهار / إخفاء الدردشة",
  "Toggle live reaction bar (in party)": "إظهار / إخفاء شريط التفاعلات",
  "Ping spot on video (in party)": "الإشارة لموقع على الفيديو (في الغرفة)",
  "Quick reaction (❤️ 😂 😮 😱 😢 🔥 👏)": "تفاعل سريع (❤️ 😂 😮 😱 😢 🔥 👏)",
  "Rate 1–10 / Heart (in rating bar)": "تقييم \u20661–10\u2069 / إعجاب",
  "Open keyboard shortcuts": "فتح اختصارات لوحة المفاتيح",
  "Open Quick Switcher": "فتح التبديل السريع",
  "Open Friends drawer": "فتح قائمة الأصدقاء",
  "Report an issue": "الإبلاغ عن مشكلة",
};

export function getShortcutCategoryLabel(
  category: ShortcutSpec["category"],
  isAr: boolean,
): string {
  return isAr ? SHORTCUT_CATEGORY_LABELS_AR[category] ?? category : category;
}

export function getShortcutLabel(item: ShortcutSpec, isAr: boolean): string {
  return isAr ? SHORTCUT_LABELS_AR[item.label] ?? item.label : item.label;
}

export const PLAYER_SHORTCUTS: ShortcutSpec[] = [
  { keys: ["Space", "K"], label: "Play / Pause", category: "Playback" },
  { keys: ["←", "→"], label: "Seek ±5 seconds", category: "Playback" },
  { keys: ["J", "L"], label: "Seek ±10 seconds", category: "Playback" },
  { keys: ["↑", "↓"], label: "Volume ±5%", category: "Playback" },
  { keys: ["M"], label: "Mute / Unmute mic (in voice) or audio", category: "Playback" },
  { keys: ["Shift", "M"], label: "Mute / Unmute video audio", category: "Playback" },
  { keys: ["I"], label: "Skip detected intro", category: "Playback" },
  { keys: ["[", "]"], label: "Playback speed ±0.1× (or Party Speed in room)", category: "Playback" },
  { keys: ["Ctrl + [", "Ctrl + ]"], label: "Audio delay −50ms / +50ms", category: "Playback" },
  { keys: ["V"], label: "Toggle subtitle visibility", category: "Subtitles" },
  { keys: ["S"], label: "Cycle subtitle track", category: "Subtitles" },
  { keys: ["Z"], label: "Subtitle timing −0.1s (Shift + Z for +0.1s)", category: "Subtitles" },
  { keys: ["F", "Enter"], label: "Toggle fullscreen", category: "Room & Window" },
  { keys: ["Esc"], label: "Exit fullscreen or close dialog", category: "Room & Window" },
  { keys: ["R"], label: "Toggle Ready state in room", category: "Room & Window" },
  { keys: ["C", "P"], label: "Toggle Party Lounge (in room)", category: "Room & Window" },
  { keys: ["E"], label: "Toggle live reaction bar (in party)", category: "Room & Window" },
  { keys: ["Alt", "Click"], label: "Ping spot on video (in party)", category: "Room & Window" },
  { keys: ["1–7"], label: "Quick reaction (❤️ 😂 😮 😱 😢 🔥 👏)", category: "Room & Window" },
  { keys: ["1–9", "0", "H"], label: "Rate 1–10 / Heart (in rating bar)", category: "Room & Window" },
  { keys: ["?"], label: "Open keyboard shortcuts", category: "Room & Window" },
  { keys: ["Ctrl", "K"], label: "Open Quick Switcher", category: "Room & Window" },
  { keys: ["Alt", "F"], label: "Open Friends drawer", category: "Room & Window" },
  { keys: ["Ctrl", "Shift", "B"], label: "Report an issue", category: "Room & Window" },
];

export function isTextEntryElement(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") {
    return false;
  }
  const el = target as { tagName?: string; isContentEditable?: boolean; getAttribute?: (k: string) => string | null };
  if (el.isContentEditable) {
    return true;
  }
  const tag = (el.tagName || "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    return true;
  }
  const role = el.getAttribute?.("role");
  return role === "textbox" || role === "combobox";
}

const KEYBOARD_ACTIVATION_TAGS = new Set(["BUTTON", "A", "SUMMARY"]);
const KEYBOARD_ACTIVATION_ROLES = new Set([
  "button",
  "link",
  "tab",
  "switch",
  "checkbox",
  "radio",
  "menuitem",
  "option",
]);
const MENU_OR_DIALOG_ROLES = new Set(["menu", "listbox", "dialog", "alertdialog"]);

/**
 * Return true when pressing Enter should toggle fullscreen instead of
 * submitting text, selecting a menu option, or activating a keyboard-focused control.
 */
export function shouldEnterToggleFullscreen(
  target: EventTarget | null,
  focusMode?: string,
): boolean {
  if (isTextEntryElement(target)) {
    return false;
  }
  if (!target || typeof target !== "object") {
    return true;
  }
  const el = target as {
    tagName?: string;
    getAttribute?: (k: string) => string | null;
    closest?: (selector: string) => unknown;
  };
  const role = el.getAttribute?.("role")?.toLowerCase() ?? "";
  if (role === "menuitem" || role === "option" || MENU_OR_DIALOG_ROLES.has(role)) {
    return false;
  }
  if (el.closest?.('[role="menu"], [role="listbox"], [role="dialog"], [role="alertdialog"]')) {
    return false;
  }
  if (focusMode === "keyboard") {
    const tag = (el.tagName || "").toUpperCase();
    if (KEYBOARD_ACTIVATION_TAGS.has(tag) || KEYBOARD_ACTIVATION_ROLES.has(role)) {
      return false;
    }
  }
  return true;
}
