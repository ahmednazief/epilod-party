import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useState, type CSSProperties } from "react";
import { useI18n } from "../../i18n";
import { AppCloseIcon } from "./AppIcons";
import { LogoMark } from "./LogoMark";
import { ProfileAvatar, resolveAvatarAccentRgb, resolvePeerAvatarId } from "./ProfileAvatar";

interface DesktopToastPayload {
  inviteId: string;
  title: string;
  body: string;
  avatarId?: string | null;
  kind?: "invite" | "dm" | "knock" | "friendRequest" | null;
  seq: number;
}

const AUTO_DISMISS_MS = 8500;

const DESKTOP_TOAST_BODY_AR: Record<string, string> = {
  "New direct message": "رسالة خاصة جديدة",
  "Encrypted message": "رسالة مشفّرة",
  "Sent a sticker": "أرسل ملصقاً",
  "Sent you a message": "أرسل لك رسالة",
  "Wants to join your Watch Party": "يريد الانضمام إلى جلسة المشاهدة",
  "Sent you a friend request": "أرسل لك طلب صداقة",
  "Invited you to Watch Party": "دعاك إلى جلسة مشاهدة",
  "Shared your watch time together": "شارك وقت مشاهدتكما معاً",
};

function localizeDesktopToast(
  title: string,
  body: string,
  isAr: boolean,
): { title: string; body: string } {
  if (!isAr) return { title, body };
  let nextTitle = title;
  if (title === "A friend") nextTitle = "صديق";
  else if (title === "Someone") nextTitle = "شخص ما";
  else if (title.endsWith(" invited you")) {
    const name = title.slice(0, -" invited you".length).trim();
    nextTitle = `${name} دعاك للمشاهدة`;
  }

  let nextBody = DESKTOP_TOAST_BODY_AR[body] ?? body;
  if (nextBody === body && body.startsWith("Room ")) {
    nextBody = `غرفة ${body.slice(5)}`;
  }
  return { title: nextTitle, body: nextBody };
}

export function DesktopToastWindow() {
  const { locale, dir } = useI18n();
  const isAr = locale === "ar";
  const [payload, setPayload] = useState<DesktopToastPayload | null>(null);
  const [hovered, setHovered] = useState(false);

  useEffect(() => {
    document.documentElement.style.background = "transparent";
    document.body.style.background = "transparent";

    if (import.meta.env.DEV && typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      if (params.get("devPreview") === "toastSample") {
        setPayload({
          inviteId: "preview-desktop-1",
          title: "Sara invited you",
          body: "Severance · S2 E18",
          avatarId: "maya",
          kind: "invite",
          seq: 1,
        });
        return;
      }
    }

    let unlisten: (() => void) | null = null;
    let active = true;

    void listen<DesktopToastPayload>("toast://show", (ev) => {
      if (!active || !ev.payload) return;
      setPayload(ev.payload);
    }).then((fn) => {
      if (!active) {
        fn();
        return;
      }
      unlisten = fn;
      void invoke("win_toast_ready").catch(() => undefined);
    });

    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    if (!payload) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        void invoke("win_toast_dismiss").catch(() => undefined);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [payload]);

  useEffect(() => {
    if (!payload || hovered) return;
    const id = window.setTimeout(() => {
      void invoke("win_toast_dismiss").catch(() => undefined);
    }, AUTO_DISMISS_MS);
    return () => window.clearTimeout(id);
  }, [payload, hovered]);

  if (!payload) return null;

  const inferredKind =
    payload.kind ??
    (payload.inviteId.startsWith("freq:")
      ? "friendRequest"
      : payload.inviteId.startsWith("dm:")
        ? "dm"
        : "invite");

  const resolvedAvatarId = payload.avatarId
    ? resolvePeerAvatarId(payload.title, undefined, undefined, undefined, payload.avatarId)
    : null;
  const accentRgb = resolvedAvatarId ? resolveAvatarAccentRgb(resolvedAvatarId) : "139, 92, 246";

  const statusDotClass =
    inferredKind === "friendRequest" || inferredKind === "dm"
      ? "bg-ok"
      : "bg-accent-bright";

  const actionLabel =
    inferredKind === "invite"
      ? isAr
        ? "انضمام"
        : "Join"
      : inferredKind === "dm"
        ? isAr
          ? "رد"
          : "Reply"
        : isAr
          ? "عرض"
          : "View";

  const localized = localizeDesktopToast(payload.title, payload.body, isAr);

  return (
    <div dir={dir} className="w-screen h-screen p-2 flex items-center justify-center select-none bg-transparent">
      <div
        role="button"
        tabIndex={0}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onClick={() =>
          void invoke("win_toast_click", { inviteId: payload.inviteId }).catch(() => undefined)
        }
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            void invoke("win_toast_click", { inviteId: payload.inviteId }).catch(() => undefined);
          } else if (e.key === "Escape") {
            e.preventDefault();
            void invoke("win_toast_dismiss").catch(() => undefined);
          }
        }}
        key={payload.seq}
        style={{ "--peek-accent-rgb": accentRgb } as CSSProperties}
        className="ep-desktop-toast-card w-full h-full rounded-[18px] px-3.5 py-2.5 flex items-center gap-3 cursor-pointer anim-pop-in"
      >
        <div className="relative shrink-0">
          {resolvedAvatarId ? (
            <ProfileAvatar avatarId={resolvedAvatarId} size={38} />
          ) : (
            <div className="h-[38px] w-[38px] rounded-xl bg-white/[0.06] flex items-center justify-center">
              <LogoMark size={22} />
            </div>
          )}
          <span
            aria-hidden="true"
            className={`absolute -bottom-0.5 -end-0.5 w-2.5 h-2.5 rounded-full ring-2 ring-[#10101a] ${statusDotClass}`}
          />
        </div>

        <div className="min-w-0 flex-1">
          <div dir="auto" className="text-[13px] font-semibold text-white truncate leading-snug rtl:text-right">
            {localized.title}
          </div>
          <p dir="auto" className="text-[12px] text-white/68 leading-snug line-clamp-2 mt-0.5 rtl:text-right">
            {localized.body}
          </p>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <span
            className={`h-7 px-3 rounded-full inline-flex items-center justify-center text-[11.5px] font-semibold text-white ${
              inferredKind === "invite" ? "ep-glass-primary-pill" : "ep-glass-pill"
            }`}
          >
            {actionLabel}
          </span>
          <button
            type="button"
            aria-label={isAr ? "إغلاق الإشعار" : "Dismiss notification"}
            onClick={(e) => {
              e.stopPropagation();
              void invoke("win_toast_dismiss").catch(() => undefined);
            }}
            className="ep-bar-icon-btn ep-press h-7 w-7 rounded-full inline-flex items-center justify-center text-white/42 hover:text-white cursor-pointer shrink-0"
          >
            <AppCloseIcon size={10.5} />
          </button>
        </div>
      </div>
    </div>
  );
}
