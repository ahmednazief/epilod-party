import { memo } from "react";

export interface EpisodeTitleCardState {
  id: number;
  eyebrow: string;
  title: string;
  exiting: boolean;
}

interface EpisodeTitleCardProps {
  card: EpisodeTitleCardState | null;
  belowTitleBar: boolean;
}

/**
 * Subtle cinematic title card shown briefly when a new episode or movie begins,
 * dissolving with Liquid Glass blur + fade instead of a technical "Loaded" toast.
 */
export const EpisodeTitleCard = memo(function EpisodeTitleCard({
  card,
  belowTitleBar,
}: EpisodeTitleCardProps) {
  if (!card) return null;

  return (
    <div
      aria-live="polite"
      className={`pointer-events-none fixed left-5 sm:left-7 z-[39] transition-[top] duration-300 ${
        belowTitleBar ? "top-14" : "top-6"
      }`}
    >
      <div
        key={card.id}
        className={`ep-liquid-card-soft px-3.5 py-2 rounded-2xl max-w-[300px] ${
          card.exiting ? "ep-title-card-out" : "ep-title-card-in"
        }`}
      >
        {card.eyebrow && (
          <div className="text-[10.5px] font-medium tracking-[0.04em] uppercase text-white/55 truncate leading-tight">
            {card.eyebrow}
          </div>
        )}
        <div
          dir="auto"
          className="text-[13px] font-semibold text-white/95 truncate leading-snug mt-0.5"
        >
          {card.title}
        </div>
      </div>
    </div>
  );
});
