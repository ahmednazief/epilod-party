import { memo } from "react";
import { formatSignedOffset } from "../lib/sourceAlignment";
import { captureSceneAnchor, setSceneAlignMode } from "../lib/timelineActions";
import { usePlayerStore } from "../store/usePlayerStore";
import { useSyncStore } from "../store/useSyncStore";
import { formatClock } from "./TransportBar";
import { PartyAlignSceneIcon } from "./ui/PlayerIcons";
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
      className={`ep-glass-liquid-pill h-10 ps-1 pe-2.5 rounded-full flex items-center gap-3 text-[12px] ${
        exiting ? "anim-pop-out pointer-events-none" : "anim-pop-in pointer-events-auto"
      }`}
    >
      <button
        type="button"
        onClick={() => void captureSceneAnchor()}
        className="ep-glass-primary-pill ep-press h-[30px] px-3.5 rounded-full inline-flex items-center justify-center gap-1.5 leading-none text-[11.5px] font-semibold text-white cursor-pointer whitespace-nowrap shrink-0"
      >
        <PartyAlignSceneIcon size={12} />
        <span>
          {isAr ? "مطابقة هنا" : "Match Here"}{" "}
          <span dir="ltr">({formatSignedOffset(positionSecs - timelineScale * liveRoomPositionSecs)})</span>
        </span>
      </button>
      <span className="text-secondary whitespace-nowrap">
        {isAr ? "مزامنة محلية · صديقك" : "Aligning locally · Friend"}{" "}
        <span dir="ltr" className="num text-white font-medium">{formatClock(liveRoomPositionSecs)}</span>{" "}
        {isAr ? "· لديك" : "· Yours"}{" "}
        <span dir="ltr" className="num text-accent-soft font-medium">{formatClock(positionSecs)}</span>
      </span>
      <button
        type="button"
        onClick={() => void setSceneAlignMode(false)}
        className="ep-bar-icon-btn ep-press h-7 px-2.5 rounded-full inline-flex items-center justify-center text-[11.5px] text-secondary hover:text-white cursor-pointer shrink-0"
      >
        {isAr ? "إلغاء" : "Cancel"}
      </button>
    </div>
  );
});
