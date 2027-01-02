import { useState } from "react";
import { useI18n } from "../../i18n";
import type { CinemaTicketMemory } from "../../lib/cinemaTickets";
import { useAppStore } from "../../store/useAppStore";
import { useNotificationStore } from "../../store/useNotificationStore";
import { GlassHoverTip } from "./GlassHoverTip";
import { PartyCopyIcon, PlayerRatingStarIcon, PlayerTinyHeartIcon } from "./PlayerIcons";

export function CinemaTicketCard({ ticket }: { ticket: CinemaTicketMemory }) {
  const { locale, dir } = useI18n();
  const isAr = locale === "ar";
  const hideParticipants = useAppStore((s) => s.hideParticipants);
  const pushNote = useNotificationStore((s) => s.push);
  const [copied, setCopied] = useState(false);

  const hasScore = ticket.rating >= 0.75;
  const scoreText = Number.isInteger(ticket.rating) ? String(ticket.rating) : ticket.rating.toFixed(1);
  const displayCompanions = hideParticipants
    ? ticket.companions.map((_, i) => (isAr ? `صديق ${i + 1}` : `Friend ${i + 1}`))
    : ticket.companions;

  const handleCopyTicketPng = async () => {
    try {
      const canvas = document.createElement("canvas");
      canvas.width = 520;
      canvas.height = 210;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      const grad = ctx.createLinearGradient(0, 0, 520, 210);
      grad.addColorStop(0, "#17112b");
      grad.addColorStop(1, "#0c0916");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 520, 210);

      ctx.strokeStyle = "rgba(167, 139, 250, 0.45)";
      ctx.lineWidth = 2;
      ctx.strokeRect(10, 10, 500, 190);

      ctx.setLineDash([6, 6]);
      ctx.beginPath();
      ctx.moveTo(370, 14);
      ctx.lineTo(370, 196);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.direction = isAr ? "rtl" : "ltr";
      ctx.textAlign = "left";

      ctx.fillStyle = "#c4b5fd";
      ctx.font = "bold 12px sans-serif";
      ctx.fillText(
        isAr ? "تذكرة إيبيلود · دخول فردي" : "EPILOD CINEMA · ADMIT ONE",
        28,
        42,
      );

      ctx.fillStyle = "#ffffff";
      ctx.font = "bold 20px sans-serif";
      const titleChars = Array.from(ticket.title);
      const displayTitle =
        titleChars.length > 28 ? `${titleChars.slice(0, 27).join("")}…` : ticket.title;
      ctx.fillText(displayTitle, 28, 86);

      ctx.fillStyle = "rgba(255,255,255,0.7)";
      ctx.font = "13px sans-serif";
      const peers =
        displayCompanions.length > 0
          ? isAr
            ? `مع ${displayCompanions.join("، ")}`
            : `With ${displayCompanions.join(", ")}`
          : isAr
            ? "مشاهدة فردية"
            : "Solo Screening";
      const peerChars = Array.from(peers);
      const displayPeers =
        peerChars.length > 42 ? `${peerChars.slice(0, 41).join("")}…` : peers;
      ctx.fillText(displayPeers, 28, 122);

      ctx.fillStyle = "rgba(255,255,255,0.45)";
      ctx.font = "12px monospace";
      ctx.fillText(
        new Date(ticket.watchedAtMs).toLocaleDateString(isAr ? "ar-EG-u-nu-latn" : undefined),
        28,
        168,
      );

      ctx.textAlign = "center";
      if (hasScore) {
        ctx.fillStyle = "#fbbf24";
        ctx.font = "bold 28px sans-serif";
        ctx.fillText(`${scoreText}★`, 445, 106);
        if (ticket.hearted) {
          ctx.fillStyle = "#fb7185";
          ctx.font = "16px sans-serif";
          ctx.fillText(isAr ? "♥ مفضّل" : "♥ Loved", 445, 142);
        }
      } else if (ticket.hearted) {
        ctx.fillStyle = "#fb7185";
        ctx.font = "bold 32px sans-serif";
        ctx.fillText("♥", 445, 108);
        ctx.font = "15px sans-serif";
        ctx.fillText(isAr ? "مفضّل" : "Loved", 445, 140);
      } else {
        ctx.fillStyle = "rgba(255,255,255,0.5)";
        ctx.font = "bold 26px sans-serif";
        ctx.fillText("—", 445, 110);
      }

      const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/png"));
      if (!blob || !navigator.clipboard?.write || typeof ClipboardItem === "undefined") {
        throw new Error("Clipboard image write unavailable");
      }
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      pushNote(
        "error",
        isAr ? "تعذّر نسخ صورة التذكرة للحافظة." : "Could not copy ticket image to clipboard.",
        3600,
        "cinema-ticket",
      );
    }
  };

  return (
    <div dir={dir} className="relative flex items-stretch overflow-hidden rounded-2xl border border-white/[0.07] ep-ticket-surface text-start">
      <div className="flex-1 min-w-0 px-3.5 py-3">
        <div className="text-[10.5px] font-medium text-accent-soft/80">
          {isAr
            ? `تذكرة دخول · ${new Date(ticket.watchedAtMs).toLocaleDateString("ar-EG-u-nu-latn")}`
            : `Admit One · ${new Date(ticket.watchedAtMs).toLocaleDateString()}`}
        </div>
        <div dir="auto" className="mt-0.5 text-[12.5px] font-semibold text-white truncate rtl:text-right">
          {ticket.title}
        </div>
        <div className="mt-1 text-[11px] text-white/50 truncate">
          {displayCompanions.length > 0
            ? isAr
              ? `مع ${displayCompanions.join("، ")}`
              : `With ${displayCompanions.join(", ")}`
            : isAr
              ? "مشاهدة فردية"
              : "Solo screening"}
        </div>
      </div>
      <div className="w-[88px] shrink-0 border-s border-dashed border-white/[0.10] bg-white/[0.025] px-2 py-2.5 flex flex-col items-center justify-center gap-1.5">
        <div dir="ltr" className="inline-flex items-center justify-center gap-1">
          {hasScore ? (
            <>
              <span className="text-[13.5px] font-semibold text-amber-300 num leading-none">
                {scoreText}
              </span>
              <PlayerRatingStarIcon size={13} active tone="gold" className="shrink-0" />
              {ticket.hearted && (
                <PlayerTinyHeartIcon size={11} className="text-rose-400 shrink-0" />
              )}
            </>
          ) : ticket.hearted ? (
            <PlayerTinyHeartIcon size={14} className="text-rose-400 shrink-0" />
          ) : (
            <span className="text-[13px] font-semibold text-white/40">—</span>
          )}
        </div>
        <GlassHoverTip label={isAr ? "نسخ التذكرة كصورة PNG" : "Copy ticket as PNG image"}>
          <button
            type="button"
            onClick={() => void handleCopyTicketPng()}
            className="ep-bar-icon-btn h-6 px-2 rounded-full inline-flex items-center justify-center gap-1 text-[10.5px] font-medium text-white/65 hover:text-white cursor-pointer whitespace-nowrap"
          >
            <PartyCopyIcon
              size={11}
              copied={copied}
              className={copied ? "text-ok shrink-0" : "shrink-0"}
            />
            <span>{copied ? (isAr ? "نُسخت" : "Copied") : (isAr ? "نسخ" : "Copy")}</span>
          </button>
        </GlassHoverTip>
      </div>
    </div>
  );
}
