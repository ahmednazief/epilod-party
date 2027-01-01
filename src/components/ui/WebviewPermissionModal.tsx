import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { isDesktop } from "../../lib/bridge";
import { usePresencePayload } from "../../lib/useAnimatedPresence";
import { useModalFocusTrap } from "../../lib/useModalFocusTrap";
import { useI18n } from "../../i18n";
import {
  AppBellStatusIcon,
  AppCloseIcon,
  AppE2eeShieldLockIcon,
  AppVoiceNoteMicIcon,
} from "./AppIcons";
import { GlassHoverTip } from "./GlassHoverTip";

export type WebviewPermissionKind =
  | "microphone"
  | "camera"
  | "geolocation"
  | "notifications"
  | "sensors"
  | "clipboard"
  | "downloads"
  | "files"
  | "autoplay"
  | "fonts"
  | "midi"
  | "windowManagement"
  | "other";

interface PermissionRequestItem {
  id: number;
  kind: WebviewPermissionKind;
}

const STORAGE_KEY = "ep.webviewPermissions.v1";

function readGrantedPermissions(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, boolean>)
      : {};
  } catch {
    return {};
  }
}

function saveGrantedPermission(kind: string): void {
  try {
    const prev = readGrantedPermissions();
    prev[kind] = true;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prev));
  } catch {
    // ignore storage errors
  }
}

export function getGrantedWebviewPermissionsCount(): number {
  return Object.values(readGrantedPermissions()).filter(Boolean).length;
}

export function clearGrantedWebviewPermissions(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

const PERMISSION_COPY: Record<
  WebviewPermissionKind,
  { title: string; description: string }
> = {
  microphone: {
    title: "Microphone Access",
    description: "Allow Epilod Party to use your microphone to record voice notes.",
  },
  camera: {
    title: "Camera Access",
    description: "Allow Epilod Party to access your camera.",
  },
  notifications: {
    title: "Notifications",
    description: "Allow Epilod Party to show desktop notifications.",
  },
  clipboard: {
    title: "Clipboard Access",
    description: "Allow Epilod Party to read from your clipboard.",
  },
  geolocation: {
    title: "Location Access",
    description: "Allow Epilod Party to access your location.",
  },
  files: {
    title: "File Access",
    description: "Allow Epilod Party to read and write selected files.",
  },
  downloads: {
    title: "Multiple Downloads",
    description: "Allow Epilod Party to download multiple files.",
  },
  fonts: {
    title: "Local Fonts",
    description: "Allow Epilod Party to access installed system fonts.",
  },
  midi: {
    title: "MIDI Devices",
    description: "Allow Epilod Party to access MIDI devices.",
  },
  sensors: {
    title: "Device Sensors",
    description: "Allow Epilod Party to access device sensors.",
  },
  windowManagement: {
    title: "Window Management",
    description: "Allow Epilod Party to manage window placement across displays.",
  },
  autoplay: {
    title: "Media Autoplay",
    description: "Allow Epilod Party to play media automatically.",
  },
  other: {
    title: "Permission Request",
    description: "Allow Epilod Party to use the requested system capability.",
  },
};

function PermissionIcon({ kind }: { kind: WebviewPermissionKind }) {
  if (kind === "microphone") return <AppVoiceNoteMicIcon size={18} />;
  if (kind === "notifications") return <AppBellStatusIcon size={18} />;
  return <AppE2eeShieldLockIcon size={18} />;
}

const PERMISSION_COPY_AR: Record<
  WebviewPermissionKind,
  { title: string; description: string }
> = {
  microphone: {
    title: "صلاحية الميكروفون",
    description: "السماح لـ Epilod Party باستخدام الميكروفون لتسجيل الرسائل الصوتية.",
  },
  camera: {
    title: "صلاحية الكاميرا",
    description: "السماح لـ Epilod Party بالوصول إلى الكاميرا.",
  },
  notifications: {
    title: "الإشعارات",
    description: "السماح لـ Epilod Party بعرض إشعارات سطح المكتب.",
  },
  clipboard: {
    title: "صلاحية الحافظة",
    description: "السماح لـ Epilod Party بقراءة المحتوى المنسوخ.",
  },
  geolocation: {
    title: "صلاحية الموقع",
    description: "السماح لـ Epilod Party بالوصول إلى موقعك.",
  },
  files: {
    title: "صلاحية الملفات",
    description: "السماح لـ Epilod Party بقراءة وكتابة الملفات المختارة.",
  },
  downloads: {
    title: "التنزيلات المتعددة",
    description: "السماح لـ Epilod Party بتنزيل عدة ملفات.",
  },
  fonts: {
    title: "الخطوط المثبتة",
    description: "السماح لـ Epilod Party باستخدام خطوط النظام المثبتة.",
  },
  midi: {
    title: "أجهزة MIDI",
    description: "السماح لـ Epilod Party بالوصول إلى أجهزة MIDI.",
  },
  sensors: {
    title: "حساسات الجهاز",
    description: "السماح لـ Epilod Party بالوصول إلى حساسات الجهاز.",
  },
  windowManagement: {
    title: "إدارة النوافذ",
    description: "السماح لـ Epilod Party بترتيب النوافذ على الشاشات.",
  },
  autoplay: {
    title: "التشغيل التلقائي",
    description: "السماح لـ Epilod Party بتشغيل الوسائط تلقائياً.",
  },
  other: {
    title: "طلب صلاحية",
    description: "السماح لـ Epilod Party باستخدام هذه الميزة.",
  },
};

export function WebviewPermissionModal() {
  const { dir, locale } = useI18n();
  const isAr = locale === "ar";
  const [queue, setQueue] = useState<PermissionRequestItem[]>([]);

  const resolveRequest = useCallback(
    (item: PermissionRequestItem, allow: boolean) => {
      if (allow) {
        saveGrantedPermission(item.kind);
      }
      setQueue((prev) => prev.filter((q) => q.id !== item.id));
      void invoke("resolve_webview_permission", { id: item.id, allow }).catch(() => {});
    },
    [],
  );

  useEffect(() => {
    if (!isDesktop()) return;
    let active = true;
    let unlisten: (() => void) | null = null;
    void listen<{ id: number; kind: WebviewPermissionKind }>(
      "webview://permission-requested",
      (ev) => {
        if (!active || !ev.payload) return;
        const { id, kind } = ev.payload;
        const granted = readGrantedPermissions();
        if (granted[kind] === true) {
          void invoke("resolve_webview_permission", { id, allow: true }).catch(() => {});
          return;
        }
        setQueue((prev) => [...prev, { id, kind }]);
      },
    ).then((fn) => {
      if (active) unlisten = fn;
      else fn();
    });
    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  const current = queue[0] ?? null;
  const presence = usePresencePayload(current, 200);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useModalFocusTrap(Boolean(current && !presence.exiting), dialogRef);

  useEffect(() => {
    if (!current) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        resolveRequest(current, false);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [current, resolveRequest]);

  if (!presence.mounted || !presence.value) return null;

  const activeItem = presence.value;
  const copy = isAr
    ? (PERMISSION_COPY_AR[activeItem.kind] ?? PERMISSION_COPY_AR.other)
    : (PERMISSION_COPY[activeItem.kind] ?? PERMISSION_COPY.other);

  return (
    <div
      className={`fixed inset-0 z-[130] flex items-center justify-center p-4 ${
        presence.exiting ? "pointer-events-none" : ""
      }`}
      role="dialog"
      aria-modal="true"
      aria-label={copy.title}
    >
      <div
        aria-hidden="true"
        onClick={() => resolveRequest(activeItem, false)}
        className={`ep-modal-backdrop fixed inset-0 ${
          presence.exiting ? "anim-backdrop-out" : "anim-backdrop-in"
        }`}
      />
      <div
        ref={dialogRef}
        dir={dir}
        className={`ep-glass-sheet relative z-10 w-full max-w-sm rounded-[24px] p-5 shadow-2xl ${
          presence.exiting ? "anim-modal-out" : "anim-modal-in"
        }`}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-10 w-10 rounded-2xl bg-accent/18 text-accent-bright flex items-center justify-center shrink-0">
              <PermissionIcon kind={activeItem.kind} />
            </div>
            <div className="min-w-0">
              <h2 className="text-[14px] font-semibold tracking-tight text-white">
                {copy.title}
              </h2>
              <p className="text-[11px] text-muted mt-0.5">Epilod Party</p>
            </div>
          </div>
          <GlassHoverTip label={isAr ? "رفض وإغلاق" : "Block & close"}>
            <button
              type="button"
              onClick={() => resolveRequest(activeItem, false)}
              aria-label={isAr ? "رفض الصلاحية" : "Deny permission"}
              className="ep-bar-icon-btn ep-press h-7 w-7 rounded-full flex items-center justify-center text-muted hover:text-white cursor-pointer shrink-0"
            >
              <AppCloseIcon size={15} />
            </button>
          </GlassHoverTip>
        </div>

        <p className="mt-3.5 text-[12.5px] leading-relaxed text-secondary">
          {copy.description}
        </p>

        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => resolveRequest(activeItem, false)}
            className="ep-glass-pill ep-press h-8 px-4 rounded-full text-[12px] font-medium text-secondary hover:text-white cursor-pointer"
          >
            {isAr ? "حظر" : "Block"}
          </button>
          <button
            type="button"
            onClick={() => resolveRequest(activeItem, true)}
            className="ep-press h-8 px-4 rounded-full text-[12px] font-semibold bg-accent text-white hover:bg-accent-bright cursor-pointer shadow-sm"
          >
            {isAr ? "سماح" : "Allow"}
          </button>
        </div>
      </div>
    </div>
  );
}
