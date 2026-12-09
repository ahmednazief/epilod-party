import { memo } from "react";
import { formatSignedOffset } from "../lib/sourceAlignment";
import { captureSceneAnchor, setSceneAlignMode } from "../lib/timelineActions";
import { usePlayerStore } from "../store/usePlayerStore";
import { useSyncStore } from "../store/useSyncStore";
import { formatClock } from "./TransportBar";
import { PartyAlignSceneIcon } from "./ui/PlayerIcons";

export const AlignModePill = memo(function AlignModePill({
  timelineScale,
}: {
  timelineScale: number;
}) {
  const positionSecs = usePlayerStore((s) => s.positionSecs);
  const liveRoomPositionSecs = useSyncStore((s) => s.liveRoomPositionSecs);

  return (
    <div
      data-glass-region="true"
      className="pointer-events-auto ep-glass-liquid-pill anim-pop-in px-3 py-1.5 rounded-full flex items-center gap-2.5 text-[11.5px]"
    >
      <span className="text-secondary whitespace-nowrap">
        Aligning locally · Friend{" "}
        <span className="num text-white font-medium">{formatClock(liveRoomPositionSecs)}</span>{" "}
        · Yours{" "}
        <span className="num text-accent-soft font-medium">{formatClock(positionSecs)}</span>
      </span>
      <button
        type="button"
        onClick={() => void captureSceneAnchor()}
        className="ep-glass-primary-pill ep-press h-6.5 px-2.5 rounded-full inline-flex items-center gap-1.5 text-[11px] font-medium text-white cursor-pointer whitespace-nowrap"
      >
        <PartyAlignSceneIcon size={12} />
        <span>
          Match Here ({formatSignedOffset(positionSecs - timelineScale * liveRoomPositionSecs)})
        </span>
      </button>
      <button
        type="button"
        onClick={() => void setSceneAlignMode(false)}
        className="ep-bar-icon-btn ep-press h-6.5 px-2 rounded-full text-[11px] text-secondary hover:text-white cursor-pointer"
      >
        Cancel
      </button>
    </div>
  );
});
