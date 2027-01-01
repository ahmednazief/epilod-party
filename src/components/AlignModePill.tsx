import { memo } from "react";
import { formatSignedOffset } from "../lib/sourceAlignment";
import { captureSceneAnchor, setSceneAlignMode } from "../lib/timelineActions";
import { usePlayerStore } from "../store/usePlayerStore";
import { useSyncStore } from "../store/useSyncStore";
import { formatClock } from "./TransportBar";
import { PartyAlignSceneIcon } from "./ui/PlayerIcons";
import { GlassHoverTip } from "./ui/GlassHoverTip";
import { useI18n } from "../i18n";

export const AlignModePill = memo(function AlignModePill({
  timelineScale,
  exiting = false,
}: {
  timelineScale: number;
  exiting?: boolean;
}) {
  const positionSecs = usePlayerStore((s) => s.positionSecs);
  const liveRoomPositionSecs = useSyncStore((s) => s.liveRoomPositionSecs);
  const { locale, dir } = useI18n();
  const isAr = locale === "ar";

  return (
    <div
      dir={dir}
      data-glass-region="true"
      className={`ep-glass-liquid-pill min-h-[38px] p-[5px] pe-2.5 rounded-[13px] flex items-center gap-2.5 text-[12px] ${
        exiting ? "anim-pop-out pointer-events-none" : "anim-pop-in pointer-events-auto"
      }`}
    >
      <GlassHoverTip label={isAr ? "تثبيت النقطة الحالية" : "Capture current moment"} detail="Enter">
        <button
          type="button"
          onClick={() => void captureSceneAnchor()}
          className="ep-notif-action ep-press cursor-pointer"
        >
          <PartyAlignSceneIcon size={12} />
          <span>
            {isAr ? "مطابقة هنا" : "Match Here"}{" "}
            <span dir="ltr">({formatSignedOffset(positionSecs - timelineScale * liveRoomPositionSecs)})</span>
          </span>
          <kbd className="ms-0.5 hidden sm:inline-flex items-center px-1 py-0.5 rounded bg-white/15 text-[9.5px] font-semibold leading-none text-white/85">
            Enter
          </kbd>
        </button>
      </GlassHoverTip>
      <span className="text-secondary whitespace-nowrap">
        {isAr ? "مزامنة محلية · صديقك" : "Aligning locally · Friend"}{" "}
        <span dir="ltr" className="num text-white font-medium">{formatClock(liveRoomPositionSecs)}</span>{" "}
        {isAr ? "· لديك" : "· Yours"}{" "}
        <span dir="ltr" className="num text-accent-soft font-medium">{formatClock(positionSecs)}</span>
      </span>
      <GlassHoverTip label={isAr ? "إلغاء المحاذاة" : "Exit alignment"} detail="Esc">
        <button
          type="button"
          onClick={() => void setSceneAlignMode(false)}
          className="ep-press h-6 px-2 rounded-[7px] inline-flex items-center justify-center gap-1 text-[11.5px] text-white/65 hover:text-white hover:bg-white/10 cursor-pointer shrink-0"
        >
          <span>{isAr ? "إلغاء" : "Cancel"}</span>
          <kbd className="hidden sm:inline-flex items-center px-1 py-0.5 rounded bg-white/10 text-[9.5px] font-medium leading-none text-white/60">
            Esc
          </kbd>
        </button>
      </GlassHoverTip>
    </div>
  );
});
