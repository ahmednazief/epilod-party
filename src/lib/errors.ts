import { RuntimeUnavailableError } from "./bridge";
import { t, getLocale } from "../i18n";

function localizeKnownError(raw: string): string | null {
  if (getLocale() !== "ar") return null;
  const lower = raw.toLowerCase();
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
  if (lower.includes("timed out")) {
    return t("err.timeout");
  }
  if (
    lower.includes("failed to fetch") ||
    lower.includes("networkerror") ||
    lower.includes("network error")
  ) {
    return "تعذّر الاتصال بالإنترنت — تأكد من الشبكة وحاول مرة أخرى.";
  }
  if (
    lower.includes("websocket") ||
    lower.includes("connection refused") ||
    lower.includes("econnrefused") ||
    lower.includes("dns")
  ) {
    return "تعذّر الوصول إلى السيرفر — تأكد من اتصالك بالإنترنت.";
  }
  if (lower.includes("offline") || lower.includes("disconnected")) {
    return "انقطع الاتصال — جارٍ المحاولة مجدداً.";
  }
  if (lower.includes("permission denied") || lower.includes("notallowederror")) {
    return "تم رفض الصلاحية المطلوبة.";
  }
  if (lower.includes("file not found") || lower.includes("no such file")) {
    return "الملف غير موجود أو تم نقله من مكانه.";
  }
  if (lower.includes("room_full") || lower.includes("room is full")) {
    return "الغرفة ممتلئة حالياً.";
  }
  if (lower.includes("room code is already in use")) {
    return "كود الغرفة مستخدم بالفعل — جرّب كوداً آخر.";
  }
  if (lower.includes("cannot remove this participant")) {
    return "لا يمكنك إخراج هذا العضو.";
  }
  if (lower.includes("exceeds payload limit") || lower.includes("exceeds 4 kb limit")) {
    return "الرسالة أطول من الحد المسموح.";
  }
  if (lower.includes("invalid cloud endpoint")) {
    return "عنوان السيرفر غير صالح.";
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
    const clean = err.trim();
    return localizeKnownError(clean) || clean || safeFallback;
  }
  if (err instanceof Error) {
    const clean = err.message.trim();
    return localizeKnownError(clean) || clean || safeFallback;
  }
  if (
    err &&
    typeof err === "object" &&
    "message" in err &&
    typeof (err as { message?: unknown }).message === "string"
  ) {
    const clean = ((err as { message: string }).message || "").trim();
    return localizeKnownError(clean) || clean || safeFallback;
  }
  return safeFallback;
}
