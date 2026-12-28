import { useState } from "react";
import { useI18n } from "../../i18n";
import type { CinemaTicketMemory } from "../../lib/cinemaTickets";

export function CinemaTicketCard({ ticket }: { ticket: CinemaTicketMemory }) {
  const { locale, dir } = useI18n();
  const isAr = locale === "ar";
  const [copied, setCopied] = useState(false);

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

      ctx.fillStyle = "#c4b5fd";
      ctx.font = "bold 12px sans-serif";
      ctx.fillText("EPILOD CINEMA · ADMIT ONE", 28, 42);

      ctx.fillStyle = "#ffffff";
      ctx.font = "bold 20px sans-serif";
      const displayTitle =
        ticket.title.length > 28 ? `${ticket.title.slice(0, 27)}…` : ticket.title;
      ctx.fillText(displayTitle, 28, 86);

      ctx.fillStyle = "rgba(255,255,255,0.7)";
      ctx.font = "13px sans-serif";
      const peers = ticket.companions.length > 0 ? `With ${ticket.companions.join(", ")}` : "Solo Screening";
      const displayPeers = peers.length > 42 ? `${peers.slice(0, 41)}…` : peers;
      ctx.fillText(displayPeers, 28, 122);

      ctx.fillStyle = "rgba(255,255,255,0.45)";
      ctx.font = "12px monospace";
      ctx.fillText(new Date(ticket.watchedAtMs).toLocaleDateString(isAr ? "ar-EG-u-nu-latn" : undefined), 28, 168);

      ctx.fillStyle = "#fbbf24";
      ctx.font = "bold 28px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(`${ticket.rating.toFixed(1)}★`, 445, 106);
      if (ticket.hearted) {
        ctx.fillStyle = "#fb7185";
        ctx.font = "16px sans-serif";
        ctx.fillText("♥ Loved", 445, 142);
      }

      const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/png"));
      if (blob && navigator.clipboard?.write && typeof ClipboardItem !== "undefined") {
        await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1600);
      }
    } catch {
      // Ignore clipboard write restrictions
    }
  };

  return (
    <div dir={dir} className="relative flex items-stretch overflow-hidden rounded-2xl border border-white/14 bg-gradient-to-r rtl:bg-gradient-to-l from-white/[0.07] to-white/[0.03] text-start">
      <div className="flex-1 min-w-0 p-3">
        <div className="text-[9.5px] font-semibold uppercase tracking-[0.12em] text-accent-soft">
          {isAr
            ? `تذكرة دخول · ${new Date(ticket.watchedAtMs).toLocaleDateString("ar-EG-u-nu-latn")}`
            : `Admit One · ${new Date(ticket.watchedAtMs).toLocaleDateString()}`}
        </div>
        <div dir="auto" className="mt-0.5 text-xs font-semibold text-white truncate rtl:text-right">
          {ticket.title}
        </div>
        <div className="mt-1 text-[10.5px] text-white/55 truncate">
          {ticket.companions.length > 0
            ? isAr
              ? `مع ${ticket.companions.join("، ")}`
              : `With ${ticket.companions.join(", ")}`
            : isAr
              ? "مشاهدة فردية"
              : "Solo screening"}
        </div>
      </div>
      <div className="w-24 shrink-0 border-s border-dashed border-white/20 bg-black/25 p-2.5 flex flex-col items-center justify-center gap-1">
        <div dir="ltr" className="text-sm font-bold text-amber-300 num">
          {ticket.rating.toFixed(1)}★ {ticket.hearted ? "♥" : ""}
        </div>
        <button
          type="button"
          onClick={() => void handleCopyTicketPng()}
          className="ep-bar-pill ep-press rounded-full px-2 py-0.5 text-[9.5px] text-white/80 hover:text-white cursor-pointer whitespace-nowrap"
        >
          {copied ? (isAr ? "تم النسخ!" : "Copied!") : (isAr ? "نسخ الصورة" : "Copy PNG")}
        </button>
      </div>
    </div>
  );
}
