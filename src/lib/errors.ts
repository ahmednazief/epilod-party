import { RuntimeUnavailableError } from "./bridge";
import { t, getLocale } from "../i18n";

function stripTechnicalPrefix(raw: string): string {
  return raw
    .replace(/^(?:TypeError|SyntaxError|ReferenceError|Invoke error|Uncaught Error|IPC error|Error):\s*/i, "")
    .trim();
}

function localizeKnownError(raw: string): string | null {
  const isAr = getLocale() === "ar";
  const cleaned = stripTechnicalPrefix(raw);
  const lower = cleaned.toLowerCase();

  if (lower.includes("incorrect room password") || lower.includes("bad_password")) {
    return t("err.badPassword");
  }
  if (lower.includes("currently locked") || lower.includes("room_locked")) {
    return t("err.roomLocked");
  }
  if (lower.includes("removed from this room") || lower.includes("kicked")) {
    return t("err.kicked");
  }
  if (lower.includes("too many") || lower.includes("rate limit")) {
    return t("err.rateLimited");
  }
  if (lower.includes("not connected to a watch party")) {
    return t("err.notConnected");
  }
  if (lower.includes("only the room host")) {
    return t("err.notHost");
  }
  if (lower.includes("requires epilod cloud")) {
    return t("err.cloudOnly");
  }
  if (lower.includes("timed out") || lower.includes("timeout")) {
    return isAr
      ? t("err.timeout")
      : "That took too long. Check your connection and try again.";
  }
  if (
    lower.includes("failed to fetch") ||
    lower.includes("networkerror") ||
    lower.includes("network error") ||
    lower.includes("econnreset") ||
    lower.includes("enotfound")
  ) {
    return isAr
      ? "تعذّر الاتصال بالإنترنت. تأكد من الشبكة وحاول مجدداً."
      : "Couldn't reach the server. Check your connection and try again.";
  }
  if (
    lower.includes("websocket") ||
    lower.includes("connection refused") ||
    lower.includes("econnrefused") ||
    lower.includes("dns")
  ) {
    return isAr
      ? "تعذّر الوصول إلى الخادم. تأكد من اتصالك بالإنترنت."
      : "Couldn't connect to the server. Check your internet connection.";
  }
  if (
    /\bhttp\s*5\d\d\b/.test(lower) ||
    lower.includes("bad gateway") ||
    lower.includes("service unavailable") ||
    lower.includes("internal server error")
  ) {
    return isAr
      ? "الخادم مشغول مؤقتاً. حاول مرة أخرى بعد لحظات."
      : "The server is temporarily unavailable. Try again in a moment.";
  }
  if (lower.includes("unexpected token") || lower.includes("invalid json")) {
    return isAr
      ? "وصل رد غير سليم من الخادم. حاول مرة أخرى."
      : "Received an invalid response from the server. Please try again.";
  }
  if (lower.includes("offline") || lower.includes("disconnected")) {
    return isAr
      ? "انقطع الاتصال، جارٍ إعادة الربط…"
      : "Connection lost. Reconnecting…";
  }
  if (
    lower.includes("permission denied") ||
    lower.includes("notallowederror") ||
    lower.includes("eacces")
  ) {
    return isAr
      ? "لم يتم منح الصلاحية المطلوبة."
      : "Permission denied. Allow access and try again.";
  }
  if (
    lower.includes("file not found") ||
    lower.includes("no such file") ||
    lower.includes("enoent")
  ) {
    return isAr
      ? "الملف غير موجود أو تم نقله من مكانه."
      : "The file couldn't be found or was moved.";
  }
  if (lower.includes("room_full") || lower.includes("room is full")) {
    return isAr ? "الغرفة ممتلئة حاليًا." : "This room is currently full.";
  }
  if (lower.includes("room code is already in use")) {
    return isAr
      ? "رمز الغرفة مستخدم بالفعل، جرّب رمزاً آخر."
      : "That room code is already in use. Try another one.";
  }
  if (lower.includes("cannot remove this participant")) {
    return isAr ? "لا يمكنك إخراج هذا العضو." : "You can't remove this participant.";
  }
  if (lower.includes("exceeds payload limit") || lower.includes("exceeds 4 kb limit")) {
    return isAr ? "الرسالة أطول من الحد المسموح." : "This message is too long to send.";
  }
  if (lower.includes("invalid cloud endpoint")) {
    return isAr ? "عنوان الخادم غير صالح." : "The server address is invalid.";
  }
  return null;
}

export function formatUserError(err: unknown, fallback?: string): string {
  const safeFallback = fallback || t("err.generic");
  if (err instanceof RuntimeUnavailableError) {
    return getLocale() === "ar"
      ? "هذه الميزة تتطلب تشغيل تطبيق Epilod Party على ويندوز."
      : err.message;
  }
  if (typeof err === "string") {
    const clean = stripTechnicalPrefix(err);
    return localizeKnownError(clean) || clean || safeFallback;
  }
  if (err instanceof Error) {
    const clean = stripTechnicalPrefix(err.message);
    return localizeKnownError(clean) || clean || safeFallback;
  }
  if (
    err &&
    typeof err === "object" &&
    "message" in err &&
    typeof (err as { message?: unknown }).message === "string"
  ) {
    const clean = stripTechnicalPrefix((err as { message: string }).message || "");
    return localizeKnownError(clean) || clean || safeFallback;
  }
  return safeFallback;
}
