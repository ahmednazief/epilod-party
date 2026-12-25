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
      className={`ep-glass-liquid-pill px-3 py-1.5 rounded-full flex items-center gap-2.5 text-[11.5px] ${
        exiting ? "anim-pop-out pointer-events-none" : "anim-pop-in pointer-events-auto"
      }`}
    >
      <span className="text-secondary whitespace-nowrap">
        {isAr ? "مزامنة محلية · صديقك" : "Aligning locally · Friend"}{" "}
        <span dir="ltr" className="num text-white font-medium">{formatClock(liveRoomPositionSecs)}</span>{" "}
        {isAr ? "· لديك" : "· Yours"}{" "}
        <span dir="ltr" className="num text-accent-soft font-medium">{formatClock(positionSecs)}</span>
      </span>
      <button
        type="button"
        onClick={() => void captureSceneAnchor()}
        className="ep-glass-primary-pill ep-press h-6.5 px-2.5 rounded-full inline-flex items-center gap-1.5 text-[11px] font-medium text-white cursor-pointer whitespace-nowrap"
      >
        <PartyAlignSceneIcon size={12} />
        <span>
          {isAr ? "مطابقة هنا" : "Match Here"}{" "}
          <span dir="ltr">({formatSignedOffset(positionSecs - timelineScale * liveRoomPositionSecs)})</span>
        </span>
      </button>
      <button
        type="button"
        onClick={() => void setSceneAlignMode(false)}
        className="ep-bar-icon-btn ep-press h-6.5 px-2 rounded-full text-[11px] text-secondary hover:text-white cursor-pointer"
      >
        {isAr ? "إلغاء" : "Cancel"}
      </button>
    </div>
  );
});
