import { useEffect, useId, useState } from "react";
import { getLocale } from "../../lib/localeSafe";

interface AppIconProps {
  size?: number;
  className?: string;
  active?: boolean;
}

/**
 * Custom crystal meridian Globe glyph for language switching.
 */
export function AppGlobeIcon({ size = 14, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth="1.65" />
      <ellipse cx="12" cy="12" rx="3.7" ry="8.5" stroke="currentColor" strokeWidth="1.65" />
      <path d="M3.8 12H20.2" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" />
    </svg>
  );
}

/**
 * Custom beveled crystal Close cross.
 */
export function AppCloseIcon({ size = 14, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <path d="M6.5 6.5L17.5 17.5" stroke="currentColor" strokeWidth="1.95" strokeLinecap="round" />
      <path d="M17.5 6.5L6.5 17.5" stroke="currentColor" strokeOpacity="0.85" strokeWidth="1.95" strokeLinecap="round" />
    </svg>
  );
}

/**
 * Custom sleek window Minimize bar.
 */
export function AppMinimizeIcon({ size = 14, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <path d="M5.5 12H18.5" stroke="currentColor" strokeWidth="1.95" strokeLinecap="round" />
    </svg>
  );
}

/**
 * Custom luminous Checkmark glyph.
 */
export function AppCheckIcon({ size = 14, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <path
        d="M5.2 12.6L9.8 17.2L18.8 7.4"
        stroke="currentColor"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * Clean, softly-rounded 5-point cinema star for Ratings.
 */
export function AppRatingsStarIcon({
  size = 16,
  filled = true,
  className = "",
}: AppIconProps & { filled?: boolean }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={filled ? "currentColor" : "none"}
      aria-hidden="true"
      className={className}
    >
      <path
        d="M10.92 3.18a1.2 1.2 0 0 1 2.16 0l2.14 4.34a1.2 1.2 0 0 0 .9.66l4.79.7a1.2 1.2 0 0 1 .67 2.04l-3.47 3.38a1.2 1.2 0 0 0-.34 1.06l.82 4.77a1.2 1.2 0 0 1-1.74 1.27l-4.29-2.25a1.2 1.2 0 0 0-1.12 0l-4.29 2.25a1.2 1.2 0 0 1-1.74-1.27l.82-4.77a1.2 1.2 0 0 0-.34-1.06L2.42 10.92a1.2 1.2 0 0 1 .67-2.04l4.79-.7a1.2 1.2 0 0 0 .9-.66l2.14-4.34Z"
        stroke={filled ? undefined : "currentColor"}
        strokeWidth={filled ? undefined : "1.75"}
        strokeLinejoin={filled ? undefined : "round"}
      />
    </svg>
  );
}

/**
 * Crisp anti-aliased status circle dot for arbitrary Windows DPI scales.
 */
export function AppStatusCircleIcon({ size = 8, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 10 10" aria-hidden="true" className={`shrink-0 block ${className}`}>
      <circle cx="5" cy="5" r="4.5" fill="currentColor" />
    </svg>
  );
}

export function AppSortArrowsIcon({ size = 12, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <path d="M8 7L12 3L16 7M8 17L12 21L16 17" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function AppTinyStarIcon({ size = 11, color, className = "" }: { size?: number; color: string; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill={color} aria-hidden="true" className={`shrink-0 ${className}`}>
      <path d="M12 2.8L14.7 8.4L20.9 9.2L16.3 13.5L17.5 19.7L12 16.7L6.5 19.7L7.7 13.5L3.1 9.2L9.3 8.4L12 2.8Z" />
    </svg>
  );
}

export function AppTinyFilmIcon({ size = 11, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={`shrink-0 opacity-75 ${className}`}>
      <rect x="3" y="5" width="18" height="14" rx="3" stroke="currentColor" strokeWidth="1.9" />
      <path d="M8 5V19M16 5V19M3 10H8M16 10H21M3 14H8M16 14H21" stroke="currentColor" strokeWidth="1.6" />
    </svg>
  );
}

export function AppTinyLayersIcon({ size = 11, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={`shrink-0 opacity-75 ${className}`}>
      <path d="M4 9.5L12 5L20 9.5L12 14L4 9.5Z" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
      <path d="M4.5 14L12 18.2L19.5 14" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/**
 * Custom crystal directional chevron.
 */
export function AppChevronIcon({
  direction = "down",
  size = 14,
  className = "",
}: AppIconProps & { direction?: "left" | "right" | "down" | "up" }) {
  const path =
    direction === "left"
      ? "M14.8 6L8.8 12L14.8 18"
      : direction === "right"
        ? "M9.2 6L15.2 12L9.2 18"
        : direction === "up"
          ? "M6 14.8L12 8.8L18 14.8"
          : "M6 9.2L12 15.2L18 9.2";

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <path
        d={path}
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * Custom sleek directional arrow with lavender accent.
 */
export function AppArrowIcon({
  direction = "right",
  size = 14,
  className = "",
}: AppIconProps & { direction?: "left" | "right" }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      {direction === "left" ? (
        <>
          <path d="M18.5 12H6" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" />
          <path
            d="M11 6.8L5.6 12L11 17.2"
            stroke="#DDD6FE"
            strokeWidth="1.85"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      ) : (
        <>
          <path d="M5.5 12H18" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" />
          <path
            d="M13 6.8L18.4 12L13 17.2"
            stroke="#DDD6FE"
            strokeWidth="1.85"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      )}
    </svg>
  );
}

/**
 * Custom dual-tone crystal Plus emblem.
 */
export function AppPlusIcon({ size = 14, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <path d="M5.5 12H18.5" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" />
      <path d="M12 5.5V18.5" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" />
    </svg>
  );
}

/**
 * Carved frosted-crystal Folder icon matching StreamPanel's optical icon language.
 */
export function AppFolderIcon({ size = 14, className = "" }: AppIconProps) {
  const uid = useId().replace(/:/g, "");
  const washId = `ep-folder-wash-${uid}`;

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={washId} x1="3.5" y1="5" x2="20.5" y2="19.3" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.20" />
          <stop offset="100%" stopColor="#C4B5FD" stopOpacity="0.08" />
        </linearGradient>
      </defs>
      <path
        d="M3.5 7.5C3.5 6.12 4.62 5 6 5H9.6C10.35 5 11.06 5.34 11.54 5.92L12.7 7.3H18C19.38 7.3 20.5 8.42 20.5 9.8V16.8C20.5 18.18 19.38 19.3 18 19.3H6C4.62 19.3 3.5 18.18 3.5 16.8V7.5Z"
        fill={`url(#${washId})`}
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinejoin="round"
      />
      <path d="M7.5 11.5H16.5" stroke="currentColor" strokeOpacity="0.55" strokeWidth="1.45" strokeLinecap="round" />
    </svg>
  );
}

/**
 * Carved frosted-crystal Queue-Add icon matching StreamPanel's optical icon language.
 */
export function AppQueueAddIcon({ size = 14, className = "" }: AppIconProps) {
  const uid = useId().replace(/:/g, "");
  const washId = `ep-queue-wash-${uid}`;

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={washId} x1="4" y1="6" x2="20" y2="18" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.24" />
          <stop offset="100%" stopColor="#C4B5FD" stopOpacity="0.10" />
        </linearGradient>
      </defs>
      <rect x="3.5" y="5.5" width="12.5" height="2.4" rx="1.2" fill={`url(#${washId})`} stroke="currentColor" strokeOpacity="0.72" strokeWidth="1.2" />
      <rect x="3.5" y="10.8" width="9.5" height="2.4" rx="1.2" fill={`url(#${washId})`} stroke="currentColor" strokeOpacity="0.72" strokeWidth="1.2" />
      <rect x="3.5" y="16.1" width="7.2" height="2.4" rx="1.2" fill={`url(#${washId})`} stroke="currentColor" strokeOpacity="0.58" strokeWidth="1.2" />
      <path d="M17.2 12.2V18.8" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
      <path d="M13.9 15.5H20.5" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
    </svg>
  );
}

/**
 * Custom faceted dual-tone crystal Sparkle emblem.
 */
export function AppSparkleIcon({ size = 14, active = false, className = "" }: AppIconProps) {
  const uid = useId().replace(/:/g, "");
  const coreId = `ep-spark-core-${uid}`;
  const facetId = `ep-spark-facet-${uid}`;
  const clipId = `ep-spark-clip-${uid}`;
  const mainStar =
    "M10.8 2.8L12.65 8.15L18 10L12.65 11.85L10.8 17.2L8.95 11.85L3.6 10L8.95 8.15L10.8 2.8Z";

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={coreId} x1="4" y1="3" x2="18" y2="17" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="55%" stopColor={active ? "#EDE9FE" : "#E2E8F0"} />
          <stop offset="100%" stopColor={active ? "#C4B5FD" : "#94A3B8"} />
        </linearGradient>
        <linearGradient id={facetId} x1="10" y1="10" x2="18" y2="18" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#C4B5FD" stopOpacity="0.45" />
          <stop offset="100%" stopColor="#7C3AED" stopOpacity="0.4" />
        </linearGradient>
        <clipPath id={clipId}>
          <path d={mainStar} />
        </clipPath>
      </defs>
      <path d={mainStar} fill={`url(#${coreId})`} />
      <g clipPath={`url(#${clipId})`}>
        <path d="M10.8 2.4H19V18H10.8V2.4Z" fill={`url(#${facetId})`} />
      </g>
      <path d={mainStar} stroke="#FFFFFF" strokeOpacity={active ? "0.75" : "0.45"} strokeWidth="0.7" strokeLinejoin="round" />
      <path
        d="M18.4 14.8L19.25 17.25L21.7 18.1L19.25 18.95L18.4 21.4L17.55 18.95L15.1 18.1L17.55 17.25L18.4 14.8Z"
        fill="#DDD6FE"
      />
    </svg>
  );
}

/**
 * Custom twin crystal arc Repeat / Loop icon.
 */
export function AppRepeatIcon({ size = 14, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <path
        d="M4.5 11.2V9.8C4.5 7.7 6.2 6 8.3 6H18.5"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
      />
      <path d="M16 3.5L19 6L16 8.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
      <path
        d="M19.5 12.8V14.2C19.5 16.3 17.8 18 15.7 18H5.5"
        stroke="#C4B5FD"
        strokeWidth="1.7"
        strokeLinecap="round"
      />
      <path d="M8 15.5L5 18L8 20.5" stroke="#C4B5FD" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/**
 * Custom crystal Lock emblem.
 */
export function AppLockIcon({ size = 12, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <path
        d="M8.2 10.5V7.8C8.2 5.7 9.9 4 12 4C14.1 4 15.8 5.7 15.8 7.8V10.5"
        stroke="#DDD6FE"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
      <rect
        x="5.2"
        y="10.5"
        width="13.6"
        height="9.8"
        rx="3"
        fill="currentColor"
        fillOpacity="0.16"
        stroke="currentColor"
        strokeWidth="1.7"
      />
      <circle cx="12" cy="15.3" r="1.4" fill="currentColor" />
    </svg>
  );
}

/**
 * Custom sculpted frosted channel & crystal pill Sliders icon for server connection settings.
 */
export function AppSlidersIcon({ size = 14, active = false, className = "" }: AppIconProps) {
  const uid = useId().replace(/:/g, "");
  const plateId = `ep-sliders-plate-${uid}`;
  const knobId = `ep-sliders-knob-${uid}`;

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={plateId} x1="3" y1="4" x2="21" y2="20" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity={active ? "0.22" : "0.11"} />
          <stop offset="100%" stopColor="#FFFFFF" stopOpacity={active ? "0.08" : "0.03"} />
        </linearGradient>
        <linearGradient id={knobId} x1="6" y1="5" x2="18" y2="19" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="100%" stopColor={active ? "#E2E8F0" : "#CBD5E1"} />
        </linearGradient>
      </defs>
      <rect
        x="2.8"
        y="3.8"
        width="18.4"
        height="16.4"
        rx="5"
        fill={`url(#${plateId})`}
        stroke="#FFFFFF"
        strokeOpacity={active ? "0.38" : "0.18"}
        strokeWidth="1"
      />
      <rect x="6" y="7.6" width="12" height="2.4" rx="1.2" fill="#FFFFFF" fillOpacity="0.22" />
      <rect x="6" y="14" width="12" height="2.4" rx="1.2" fill="#FFFFFF" fillOpacity="0.22" />
      <rect x="7" y="6.4" width="5.2" height="4.8" rx="2.4" fill={`url(#${knobId})`} />
      <rect x="11.8" y="12.8" width="5.2" height="4.8" rx="2.4" fill={`url(#${knobId})`} />
      <circle cx="9.6" cy="8.8" r="0.9" fill="#FFFFFF" />
      <circle cx="14.4" cy="15.2" r="0.9" fill="#FFFFFF" />
    </svg>
  );
}

/**
 * Custom circular Reset / Refresh crystal arc icon.
 */
export function AppResetIcon({
  clockwise = false,
  size = 14,
  className = "",
}: AppIconProps & { clockwise?: boolean }) {
  const uid = useId().replace(/:/g, "");
  const washId = `ep-reset-wash-${uid}`;

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={washId} x1="5" y1="4" x2="19" y2="20" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.18" />
          <stop offset="100%" stopColor="#C4B5FD" stopOpacity="0.06" />
        </linearGradient>
      </defs>
      <circle cx="12" cy="12" r="7.4" fill={`url(#${washId})`} />
      {clockwise ? (
        <>
          <path
            d="M19.3 12.2A7.3 7.3 0 1 1 16.5 6.4"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
          />
          <path
            d="M16.1 3.6L20.1 6.75L15.65 8.85Z"
            fill="#DDD6FE"
          />
        </>
      ) : (
        <>
          <path
            d="M4.7 12.2A7.3 7.3 0 1 0 7.5 6.4"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
          />
          <path
            d="M7.9 3.6L3.9 6.75L8.35 8.85Z"
            fill="#DDD6FE"
          />
        </>
      )}
    </svg>
  );
}

/**
 * Bespoke sculpted cinema-frame recovery icon for restoring crashed/interrupted UI views.
 */
export function AppRecoverIcon({
  size = 14,
  className = "",
}: AppIconProps) {
  const uid = useId().replace(/:/g, "");
  const frameWashId = `ep-recover-wash-${uid}`;

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={frameWashId} x1="3.5" y1="5" x2="20.5" y2="19" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.24" />
          <stop offset="100%" stopColor="#C4B5FD" stopOpacity="0.08" />
        </linearGradient>
      </defs>
      <rect
        x="3.5"
        y="5.2"
        width="17"
        height="13.6"
        rx="4"
        fill={`url(#${frameWashId})`}
        stroke="currentColor"
        strokeWidth="1.55"
      />
      <path
        d="M9.6 13.4C9.95 11.15 11.65 9.7 13.85 9.85C14.75 9.9 15.55 10.25 16.15 10.8"
        stroke="#FFFFFF"
        strokeWidth="1.65"
        strokeLinecap="round"
      />
      <path
        d="M16.15 8.45V11.35H13.25"
        stroke="#EDE9FE"
        strokeWidth="1.65"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="8.6" cy="14.9" r="1.05" fill="#DDD6FE" />
    </svg>
  );
}

/**
 * Custom soft-beveled crystal Stop square.
 */
export function AppStopIcon({ size = 13, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <rect
        x="5.5"
        y="5.5"
        width="13"
        height="13"
        rx="3.2"
        fill="currentColor"
        fillOpacity="0.32"
        stroke="currentColor"
        strokeWidth="1.7"
      />
    </svg>
  );
}

/**
 * Custom beveled warning triangle or notice badge.
 */
export function AppAlertIcon({
  variant = "warn",
  size = 16,
  className = "",
}: AppIconProps & { variant?: "warn" | "info" | "error" }) {
  const uid = useId().replace(/:/g, "");
  const bodyId = `ep-alert-body-${uid}`;
  const sheenId = `ep-alert-sheen-${uid}`;

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={bodyId} x1="4" y1="3" x2="20" y2="21" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="currentColor" stopOpacity="0.28" />
          <stop offset="100%" stopColor="currentColor" stopOpacity="0.08" />
        </linearGradient>
        <linearGradient id={sheenId} x1="12" y1="3" x2="12" y2="12" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.34" />
          <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0" />
        </linearGradient>
      </defs>
      {variant === "error" ? (
        <>
          <path
            d="M8.6 3.5H15.4C16.1 3.5 16.75 3.78 17.25 4.28L19.72 6.75C20.22 7.25 20.5 7.9 20.5 8.6V15.4C20.5 16.1 20.22 16.75 19.72 17.25L17.25 19.72C16.75 20.22 16.1 20.5 15.4 20.5H8.6C7.9 20.5 7.25 20.22 6.75 19.72L4.28 17.25C3.78 16.75 3.5 16.1 3.5 15.4V8.6C3.5 7.9 3.78 7.25 4.28 6.75L6.75 4.28C7.25 3.78 7.9 3.5 8.6 3.5Z"
            fill={`url(#${bodyId})`}
            stroke="currentColor"
            strokeWidth="1.55"
            strokeLinejoin="round"
          />
          <path
            d="M7.3 5.1H16.7L18.8 7.2V10.1C14.7 11.45 9.3 11.45 5.2 10.1V7.2L7.3 5.1Z"
            fill={`url(#${sheenId})`}
          />
          <rect x="10.9" y="7.5" width="2.2" height="5.8" rx="1.1" fill="#FFFFFF" />
          <circle cx="12" cy="15.85" r="1.2" fill="#FFFFFF" />
        </>
      ) : variant === "warn" ? (
        <>
          <path
            d="M10.18 4.45C10.98 3.05 13.02 3.05 13.82 4.45L20.38 15.95C21.18 17.35 20.17 19.1 18.56 19.1H5.44C3.83 19.1 2.82 17.35 3.62 15.95L10.18 4.45Z"
            fill={`url(#${bodyId})`}
            stroke="currentColor"
            strokeWidth="1.55"
            strokeLinejoin="round"
          />
          <path
            d="M10.85 5.45C11.36 4.55 12.64 4.55 13.15 5.45L16.3 11C13.45 11.95 10.55 11.95 7.7 11L10.85 5.45Z"
            fill={`url(#${sheenId})`}
          />
          <rect x="11" y="8.6" width="2" height="4.5" rx="1" fill="currentColor" />
          <circle cx="12" cy="15.6" r="1.1" fill="currentColor" />
        </>
      ) : (
        <>
          <circle
            cx="12"
            cy="12"
            r="8.8"
            fill={`url(#${bodyId})`}
            stroke="currentColor"
            strokeWidth="1.55"
          />
          <path
            d="M5.4 9.7C6.8 6.4 9.25 4.8 12 4.8C14.75 4.8 17.2 6.4 18.6 9.7C14.4 11.05 9.6 11.05 5.4 9.7Z"
            fill={`url(#${sheenId})`}
          />
          <circle cx="12" cy="8.1" r="1.15" fill="currentColor" />
          <rect x="11" y="10.7" width="2" height="5.3" rx="1" fill="currentColor" />
        </>
      )}
    </svg>
  );
}

/**
 * Custom sculpted liquid-crystal Download drop shard & dock pill icon.
 */
export function AppDownloadIcon({ size = 14, active = false, className = "" }: AppIconProps) {
  const uid = useId().replace(/:/g, "");
  const plateId = `ep-dl-plate-${uid}`;
  const shardId = `ep-dl-shard-${uid}`;

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={plateId} x1="4" y1="3" x2="20" y2="21" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity={active ? "0.24" : "0.11"} />
          <stop offset="100%" stopColor="#FFFFFF" stopOpacity={active ? "0.08" : "0.03"} />
        </linearGradient>
        <linearGradient id={shardId} x1="8" y1="5" x2="16" y2="17" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="100%" stopColor={active ? "#E2E8F0" : "#CBD5E1"} />
        </linearGradient>
      </defs>
      <rect
        x="3.2"
        y="3.2"
        width="17.6"
        height="17.6"
        rx="5.4"
        fill={`url(#${plateId})`}
        stroke="#FFFFFF"
        strokeOpacity={active ? "0.38" : "0.18"}
        strokeWidth="1"
      />
      <path
        d="M12 6.2C12.55 6.2 13 6.65 13 7.2V11.35L14.35 10C14.74 9.61 15.37 9.61 15.76 10C16.15 10.39 16.15 11.02 15.76 11.41L12.71 14.46C12.32 14.85 11.68 14.85 11.29 14.46L8.24 11.41C7.85 11.02 7.85 10.39 8.24 10C8.63 9.61 9.26 9.61 9.65 10L11 11.35V7.2C11 6.65 11.45 6.2 12 6.2Z"
        fill={`url(#${shardId})`}
      />
      <rect
        x="6.6"
        y="16.1"
        width="10.8"
        height="2.1"
        rx="1.05"
        fill={`url(#${shardId})`}
        fillOpacity={active ? "0.95" : "0.78"}
      />
    </svg>
  );
}

/**
 * Custom beveled Keyboard icon with highlighted Spacebar key.
 */
export function AppKeyboardIcon({ size = 14, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <rect
        x="3"
        y="5.5"
        width="18"
        height="13"
        rx="3.2"
        fill="currentColor"
        fillOpacity="0.08"
        stroke="currentColor"
        strokeWidth="1.65"
      />
      <circle cx="7.2" cy="9.5" r="0.95" fill="currentColor" />
      <circle cx="10.4" cy="9.5" r="0.95" fill="currentColor" />
      <circle cx="13.6" cy="9.5" r="0.95" fill="currentColor" />
      <circle cx="16.8" cy="9.5" r="0.95" fill="currentColor" />
      <path d="M7.5 14.5H16.5" stroke="#C4B5FD" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

/**
 * Custom crystal Room Key icon for password / room options.
 */
export function AppKeyIcon({ size = 13, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <circle
        cx="8.5"
        cy="14.5"
        r="4.2"
        fill="#A78BFA"
        fillOpacity="0.16"
        stroke="#C4B5FD"
        strokeWidth="1.7"
      />
      <path d="M11.6 11.4L18.8 4.2" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      <path d="M16.2 6.8L19 9.6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      <path d="M18.2 4.8L20.5 7.1" stroke="#C4B5FD" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

/**
 * Custom beveled profile Edit stylus icon.
 */
export function AppEditIcon({ size = 13, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <path
        d="M15.8 4.4L19.6 8.2L8.6 19.2L4.2 19.8L4.8 15.4L15.8 4.4Z"
        fill="#A78BFA"
        fillOpacity="0.16"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinejoin="round"
      />
      <path d="M13.2 7L17 10.8" stroke="#DDD6FE" strokeWidth="1.65" strokeLinecap="round" />
    </svg>
  );
}

/**
 * Custom interlaced crystal Shuffle ribbons.
 */
export function AppShuffleIcon({ size = 13, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <path
        d="M4 7.5H7.8C9.3 7.5 10.7 8.2 11.5 9.5L13.5 12.8C14.3 14.1 15.7 14.8 17.2 14.8H19.5"
        stroke="currentColor"
        strokeWidth="1.95"
        strokeLinecap="round"
      />
      <path
        d="M4 16.5H7.8C9.3 16.5 10.7 15.8 11.5 14.5L13.5 11.2C14.3 9.9 15.7 9.2 17.2 9.2H19.5"
        stroke="#C4B5FD"
        strokeWidth="1.95"
        strokeLinecap="round"
      />
      <path d="M17.2 6.8L19.8 9.2L17.2 11.6" stroke="#C4B5FD" strokeWidth="1.95" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M17.2 12.4L19.8 14.8L17.2 17.2" stroke="currentColor" strokeWidth="1.95" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/**
 * Custom sculpted artist palette icon for opening Character Studio.
 */
export function AppStudioIcon({ size = 13, className = "" }: AppIconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      shapeRendering="geometricPrecision"
      aria-hidden="true"
      className={className}
    >
      <path
        d="M12 3.2C6.9 3.2 3 7.1 3 12C3 16.9 6.9 20.8 12 20.8C13.6 20.8 14.9 19.6 14.9 18.1C14.9 17.4 14.6 16.8 14.2 16.3C13.8 15.8 13.6 15.3 13.8 14.7C14 14.1 14.6 13.8 15.3 13.8H17.2C19.6 13.8 21.2 12.1 21.2 9.8C21.2 6 17.1 3.2 12 3.2Z"
        fill="#A78BFA"
        fillOpacity="0.22"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinejoin="round"
      />
      <circle cx="7.8" cy="11.2" r="1.45" fill="#F9A8D4" />
      <circle cx="10.8" cy="7.6" r="1.45" fill="#DDD6FE" />
      <circle cx="15.4" cy="8.2" r="1.45" fill="#7DD3FC" />
      <circle cx="8.6" cy="15.6" r="1.3" fill="currentColor" opacity="0.88" />
    </svg>
  );
}

/** Custom crystal Skin Tone droplet icon. */
export function AppSkinIcon({ size = 15, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <path
        d="M12 3.8C12 3.8 6.2 10.2 6.2 14.4A5.8 5.8 0 0 0 17.8 14.4C17.8 10.2 12 3.8 12 3.8Z"
        fill="#A78BFA"
        fillOpacity="0.16"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinejoin="round"
      />
      <path d="M9.5 15.2A2.6 2.6 0 0 0 12.2 17.6" stroke="#DDD6FE" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

/** Custom crystal Hair & Hijab silhouette icon. */
export function AppHairIcon({ size = 15, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <path
        d="M5.5 14.5C5.5 8.5 8.5 5 12 5C15.5 5 18.5 8.5 18.5 14.5C18.5 17.5 17 19.2 15.5 19.8H8.5C7 19.2 5.5 17.5 5.5 14.5Z"
        fill="#A78BFA"
        fillOpacity="0.16"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinejoin="round"
      />
      <path
        d="M8.5 11.5C9.8 9.2 11.5 8.6 12.6 10.2C13.8 8.8 15.2 9.4 15.8 11.5"
        stroke="#DDD6FE"
        strokeWidth="1.65"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** Custom crystal Eye icon. */
export function AppEyeIcon({ size = 15, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <path
        d="M3.2 12C5.2 8.2 8.4 6.5 12 6.5C15.6 6.5 18.8 8.2 20.8 12C18.8 15.8 15.6 17.5 12 17.5C8.4 17.5 5.2 15.8 3.2 12Z"
        fill="#A78BFA"
        fillOpacity="0.14"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinejoin="round"
      />
      <circle cx="12" cy="12" r="2.7" stroke="#DDD6FE" strokeWidth="1.65" />
    </svg>
  );
}

/** Custom crystal Expression / Face icon. */
export function AppSmileIcon({ size = 15, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <circle
        cx="12"
        cy="12"
        r="8.2"
        fill="#A78BFA"
        fillOpacity="0.14"
        stroke="currentColor"
        strokeWidth="1.65"
      />
      <circle cx="9.2" cy="10.2" r="1" fill="#DDD6FE" />
      <circle cx="14.8" cy="10.2" r="1" fill="#DDD6FE" />
      <path d="M8.8 14.2Q12 16.8 15.2 14.2" stroke="#DDD6FE" strokeWidth="1.65" strokeLinecap="round" />
    </svg>
  );
}

/** Custom crystal Glasses icon. */
export function AppGlassesIcon({ size = 15, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <circle
        cx="7.4"
        cy="13"
        r="3.8"
        fill="#A78BFA"
        fillOpacity="0.16"
        stroke="currentColor"
        strokeWidth="1.65"
      />
      <circle
        cx="16.6"
        cy="13"
        r="3.8"
        fill="#A78BFA"
        fillOpacity="0.16"
        stroke="currentColor"
        strokeWidth="1.65"
      />
      <path d="M11.2 12.6H12.8" stroke="#DDD6FE" strokeWidth="1.7" strokeLinecap="round" />
      <path d="M3.8 12L5.5 7.5M20.2 12L18.5 7.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

/** Custom crystal Outfit / Hoodie icon. */
export function AppOutfitIcon({ size = 15, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <path
        d="M8.2 5.2L4.2 8.2L5.8 12.2L7.5 11.4V19H16.5V11.4L18.2 12.2L19.8 8.2L15.8 5.2C14.8 6.6 13.5 7.2 12 7.2C10.5 7.2 9.2 6.6 8.2 5.2Z"
        fill="#A78BFA"
        fillOpacity="0.15"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
      <path d="M9.6 6.8Q12 9.4 14.4 6.8" stroke="#DDD6FE" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

/** Custom crystal Headphones / Extras icon. */
export function AppExtrasIcon({ size = 15, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <path
        d="M4.8 13.5A7.2 7.2 0 0 1 19.2 13.5"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
      />
      <rect x="4" y="12.5" width="3.5" height="6" rx="1.6" fill="#A78BFA" fillOpacity="0.22" stroke="#DDD6FE" strokeWidth="1.5" />
      <rect x="16.5" y="12.5" width="3.5" height="6" rx="1.6" fill="#A78BFA" fillOpacity="0.22" stroke="#DDD6FE" strokeWidth="1.5" />
    </svg>
  );
}

/** Custom crystal Backdrop / Atmosphere orb icon. */
export function AppBackdropIcon({ size = 15, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <circle
        cx="12"
        cy="12"
        r="8.2"
        fill="#A78BFA"
        fillOpacity="0.16"
        stroke="currentColor"
        strokeWidth="1.6"
      />
      <path
        d="M15.4 7.8C13.3 8.1 11.7 9.9 11.7 12C11.7 14.1 13.3 15.9 15.4 16.2"
        stroke="#DDD6FE"
        strokeWidth="1.4"
        strokeLinecap="round"
        opacity="0.7"
      />
      <path
        d="M8.8 8.3L9.4 9.9L11 10.5L9.4 11.1L8.8 12.7L8.2 11.1L6.6 10.5L8.2 9.9L8.8 8.3Z"
        fill="#DDD6FE"
      />
    </svg>
  );
}

/** Custom layered portrait cards emblem for My Characters. */
export function AppCustomCharsIcon({ size = 13, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      {/* Back stacked portrait card */}
      <rect
        x="7.2"
        y="3.4"
        width="12.6"
        height="14.2"
        rx="3.4"
        fill="#A78BFA"
        fillOpacity="0.14"
        stroke="currentColor"
        strokeWidth="1.65"
        opacity="0.55"
      />
      {/* Front portrait card */}
      <rect
        x="4.2"
        y="6.4"
        width="12.8"
        height="14.2"
        rx="3.6"
        fill="#1E1833"
        stroke="currentColor"
        strokeWidth="1.85"
      />
      {/* Inner portrait silhouette */}
      <circle cx="10.6" cy="11.6" r="2.3" fill="#DDD6FE" />
      <path
        d="M6.8 18C7.3 15.8 8.8 14.9 10.6 14.9C12.4 14.9 13.9 15.8 14.4 18"
        fill="#A78BFA"
        fillOpacity="0.55"
      />
    </svg>
  );
}

/**
 * Custom sculpted crystal calibration Hex Dial icon for Advanced settings.
 */
export function AppWrenchIcon({ size = 13, active = false, className = "" }: AppIconProps) {
  const uid = useId().replace(/:/g, "");
  const dialId = `ep-adv-dial-${uid}`;

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={dialId} x1="4" y1="3" x2="20" y2="21" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity={active ? "0.95" : "0.75"} />
          <stop offset="100%" stopColor="#94A3B8" stopOpacity={active ? "0.85" : "0.6"} />
        </linearGradient>
      </defs>
      <path
        d="M10.45 3.65C11.4 3.1 12.6 3.1 13.55 3.65L18.1 6.28C19.05 6.83 19.65 7.85 19.65 8.95V15.05C19.65 16.15 19.05 17.17 18.1 17.72L13.55 20.35C12.6 20.9 11.4 20.9 10.45 20.35L5.9 17.72C4.95 17.17 4.35 16.15 4.35 15.05V8.95C4.35 7.85 4.95 6.83 5.9 6.28L10.45 3.65Z"
        fill="currentColor"
        fillOpacity="0.16"
        stroke={`url(#${dialId})`}
        strokeWidth="1.45"
      />
      <circle cx="12" cy="12" r="3.1" fill={`url(#${dialId})`} />
      <circle cx="12" cy="12" r="1.25" fill="#0F172A" fillOpacity="0.85" />
    </svg>
  );
}

/**
 * Custom rounded frosted Telemetry Console slab icon for Diagnostics.
 */
export function AppLogsIcon({ size = 14, active = false, className = "" }: AppIconProps) {
  const uid = useId().replace(/:/g, "");
  const plateId = `ep-logs-plate-${uid}`;
  const glyphId = `ep-logs-glyph-${uid}`;

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={plateId} x1="3" y1="4" x2="21" y2="20" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity={active ? "0.22" : "0.11"} />
          <stop offset="100%" stopColor="#FFFFFF" stopOpacity={active ? "0.08" : "0.03"} />
        </linearGradient>
        <linearGradient id={glyphId} x1="6" y1="8" x2="18" y2="16" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="100%" stopColor={active ? "#E2E8F0" : "#CBD5E1"} />
        </linearGradient>
      </defs>
      <rect
        x="2.8"
        y="3.8"
        width="18.4"
        height="16.4"
        rx="5"
        fill={`url(#${plateId})`}
        stroke="#FFFFFF"
        strokeOpacity={active ? "0.38" : "0.18"}
        strokeWidth="1"
      />
      <path
        d="M7.1 9.2L10.2 11.9L7.1 14.6"
        stroke={`url(#${glyphId})`}
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <rect x="12" y="13.5" width="4.8" height="2" rx="1" fill={`url(#${glyphId})`} />
      <rect x="13" y="9.1" width="3.8" height="1.7" rx="0.85" fill="#FFFFFF" fillOpacity="0.45" />
    </svg>
  );
}

/**
 * Custom beveled obsidian-crystal Maximize / Restore Window icon.
 */
export function AppMaximizeIcon({
  restored = false,
  size = 13,
  className = "",
}: AppIconProps & { restored?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      {restored ? (
        <>
          <path
            d="M8.5 7.4V6.2C8.5 4.98 9.48 4 10.7 4H17.8C19.02 4 20 4.98 20 6.2V13.3C20 14.52 19.02 15.5 17.8 15.5H16.6"
            stroke="#C4B5FD"
            strokeOpacity="0.82"
            strokeWidth="1.7"
            strokeLinecap="round"
          />
          <rect
            x="4"
            y="8.4"
            width="11.6"
            height="11.6"
            rx="3.1"
            fill="currentColor"
            fillOpacity="0.11"
            stroke="currentColor"
            strokeWidth="1.7"
          />
          <path d="M6.8 11.8H12.8" stroke="#DDD6FE" strokeWidth="1.45" strokeLinecap="round" />
        </>
      ) : (
        <>
          <rect
            x="4.4"
            y="4.4"
            width="15.2"
            height="15.2"
            rx="3.6"
            fill="currentColor"
            fillOpacity="0.09"
            stroke="currentColor"
            strokeWidth="1.7"
          />
          <path d="M7.6 8.3H16.4" stroke="#DDD6FE" strokeWidth="1.5" strokeLinecap="round" />
        </>
      )}
    </svg>
  );
}

/**
 * Minimal monochrome progress ring for the title bar updater pill.
 */
export function AppUpdateProgressIcon({
  progress,
  verifying = false,
  size = 16,
  className = "",
}: AppIconProps & { progress: number; verifying?: boolean }) {
  const clamped = Math.max(0, Math.min(1, progress));
  const circumference = 37.7;

  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" className={className}>
      <circle
        cx="8"
        cy="8"
        r="6"
        stroke="rgba(255,255,255,0.16)"
        strokeWidth="1.5"
      />
      <circle
        cx="8"
        cy="8"
        r="6"
        stroke="currentColor"
        strokeOpacity="0.92"
        strokeWidth="1.65"
        strokeLinecap="round"
        strokeDasharray={circumference}
        strokeDashoffset={circumference * (1 - (verifying ? 1 : clamped))}
        transform="rotate(-90 8 8)"
        className="transition-[stroke-dashoffset] duration-150 ease-out"
      />
      {verifying ? (
        <path
          d="M5.6 8.2L7.3 9.9L10.6 6.4"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : (
        <>
          <path
            d="M8 5.2V10.4"
            stroke="currentColor"
            strokeWidth="1.45"
            strokeLinecap="round"
          />
          <path
            d="M5.9 8.5L8 10.6L10.1 8.5"
            stroke="currentColor"
            strokeWidth="1.45"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      )}
    </svg>
  );
}

/**
 * Minimal open-stroke download arrow icon for the title bar updater pill.
 */
export function AppUpdateArrowIcon({ size = 14, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" className={className}>
      <path d="M8 2.6V10.2" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" />
      <path
        d="M5.2 7.6L8 10.4L10.8 7.6"
        stroke="currentColor"
        strokeWidth="1.55"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="M3.4 12.6H12.6" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" />
    </svg>
  );
}

/**
 * Custom faceted Smoked-Amethyst optical crystal Search lens icon.
 */
export function AppSearchIcon({ size = 14, className = "" }: AppIconProps) {
  const uid = useId().replace(/:/g, "");
  const lensId = `ep-search-lens-${uid}`;

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={lensId} x1="4" y1="4" x2="17" y2="17" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#EDE9FE" stopOpacity="0.24" />
          <stop offset="100%" stopColor="#8B5CF6" stopOpacity="0.10" />
        </linearGradient>
      </defs>
      <circle
        cx="10.6"
        cy="10.6"
        r="6.6"
        fill={`url(#${lensId})`}
        stroke="currentColor"
        strokeWidth="1.75"
      />
      <path
        d="M7.6 8.3A3.8 3.8 0 0 1 11.4 6.8"
        stroke="#FFFFFF"
        strokeOpacity="0.78"
        strokeWidth="1.35"
        strokeLinecap="round"
      />
      <path
        d="M15.6 15.6L20.2 20.2"
        stroke="#C4B5FD"
        strokeWidth="2.1"
        strokeLinecap="round"
      />
    </svg>
  );
}

/**
 * Custom stacked frosted crystal Season Folder icon distinguishing multi-episode queues.
 */
export function AppSeasonFolderIcon({ size = 14, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <path
        d="M5.5 5.2H18.5C19.6 5.2 20.5 6.1 20.5 7.2V8.2"
        stroke="#A78BFA"
        strokeOpacity="0.72"
        strokeWidth="1.55"
        strokeLinecap="round"
      />
      <path
        d="M3.5 8.6C3.5 7.38 4.48 6.4 5.7 6.4H9.2C9.9 6.4 10.56 6.72 11 7.26L12.05 8.5H18.3C19.52 8.5 20.5 9.48 20.5 10.7V17.2C20.5 18.42 19.52 19.4 18.3 19.4H5.7C4.48 19.4 3.5 18.42 3.5 17.2V8.6Z"
        fill="currentColor"
        fillOpacity="0.11"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinejoin="round"
      />
      <path d="M7.5 12.6H16.5" stroke="#DDD6FE" strokeOpacity="0.88" strokeWidth="1.45" strokeLinecap="round" />
      <path d="M7.5 15.4H13.2" stroke="#C4B5FD" strokeOpacity="0.75" strokeWidth="1.45" strokeLinecap="round" />
    </svg>
  );
}

/**
 * Custom sculpted crystal Portrait emblem for Profile preferences.
 */
export function AppProfileCategoryIcon({ size = 15, active = false, className = "" }: AppIconProps) {
  const uid = useId().replace(/:/g, "");
  const plateId = `ep-prof-plate-${uid}`;
  const bustId = `ep-prof-bust-${uid}`;

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={plateId} x1="3" y1="3" x2="21" y2="21" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity={active ? "0.24" : "0.11"} />
          <stop offset="100%" stopColor="#FFFFFF" stopOpacity={active ? "0.08" : "0.03"} />
        </linearGradient>
        <linearGradient id={bustId} x1="8" y1="6" x2="16" y2="19" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="100%" stopColor={active ? "#E2E8F0" : "#CBD5E1"} />
        </linearGradient>
      </defs>
      <rect
        x="3"
        y="3"
        width="18"
        height="18"
        rx="5.6"
        fill={`url(#${plateId})`}
        stroke="#FFFFFF"
        strokeOpacity={active ? "0.4" : "0.18"}
        strokeWidth="1"
      />
      <circle cx="12" cy="9.4" r="2.65" fill={`url(#${bustId})`} />
      <path
        d="M7.3 17.5C7.65 15.05 9.6 13.75 12 13.75C14.4 13.75 16.35 15.05 16.7 17.5C16.78 18.02 16.37 18.45 15.84 18.45H8.16C7.63 18.45 7.22 18.02 7.3 17.5Z"
        fill={`url(#${bustId})`}
        fillOpacity={active ? "0.96" : "0.82"}
      />
    </svg>
  );
}

/**
 * Custom sculpted Liquid Capsule viewport icon for Appearance & Motion preferences.
 */
export function AppAppearanceCategoryIcon({ size = 15, active = false, className = "" }: AppIconProps) {
  const uid = useId().replace(/:/g, "");
  const plateId = `ep-app-plate-${uid}`;
  const pillId = `ep-app-pill-${uid}`;

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={plateId} x1="3" y1="4" x2="21" y2="20" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity={active ? "0.24" : "0.11"} />
          <stop offset="100%" stopColor="#FFFFFF" stopOpacity={active ? "0.08" : "0.03"} />
        </linearGradient>
        <linearGradient id={pillId} x1="6" y1="14" x2="18" y2="18" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="100%" stopColor={active ? "#E2E8F0" : "#CBD5E1"} />
        </linearGradient>
      </defs>
      <rect
        x="2.8"
        y="3.8"
        width="18.4"
        height="16.4"
        rx="5.2"
        fill={`url(#${plateId})`}
        stroke="#FFFFFF"
        strokeOpacity={active ? "0.4" : "0.18"}
        strokeWidth="1"
      />
      <path
        d="M6.4 8.1H12.4"
        stroke="#FFFFFF"
        strokeOpacity={active ? "0.52" : "0.28"}
        strokeWidth="1.5"
        strokeLinecap="round"
      />
      <rect
        x="5.6"
        y="13.5"
        width="12.8"
        height="3.4"
        rx="1.7"
        fill={`url(#${pillId})`}
        fillOpacity={active ? "0.96" : "0.82"}
      />
      <circle cx="8" cy="15.2" r="0.85" fill="#0F172A" fillOpacity="0.65" />
    </svg>
  );
}

/**
 * Custom sculpted Cinema Prism & Caption bars icon for Playback & Subtitles preferences.
 */
export function AppPlaybackCategoryIcon({ size = 15, active = false, className = "" }: AppIconProps) {
  const uid = useId().replace(/:/g, "");
  const plateId = `ep-pb-plate-${uid}`;
  const playId = `ep-pb-play-${uid}`;

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={plateId} x1="3" y1="3" x2="21" y2="21" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity={active ? "0.24" : "0.11"} />
          <stop offset="100%" stopColor="#FFFFFF" stopOpacity={active ? "0.08" : "0.03"} />
        </linearGradient>
        <linearGradient id={playId} x1="9" y1="6" x2="16" y2="14" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="100%" stopColor={active ? "#E2E8F0" : "#CBD5E1"} />
        </linearGradient>
      </defs>
      <rect
        x="2.8"
        y="3.6"
        width="18.4"
        height="16.8"
        rx="5.2"
        fill={`url(#${plateId})`}
        stroke="#FFFFFF"
        strokeOpacity={active ? "0.4" : "0.18"}
        strokeWidth="1"
      />
      <path
        d="M9.7 7.6C9.7 6.95 10.42 6.56 10.97 6.9L14.95 9.38C15.48 9.7 15.48 10.47 14.95 10.8L10.97 13.28C10.42 13.62 9.7 13.22 9.7 12.57V7.6Z"
        fill={`url(#${playId})`}
      />
      <rect x="6.5" y="15.3" width="6.8" height="1.9" rx="0.95" fill={`url(#${playId})`} fillOpacity={active ? "0.95" : "0.78"} />
      <rect x="14.5" y="15.3" width="3" height="1.9" rx="0.95" fill="#FFFFFF" fillOpacity={active ? "0.58" : "0.36"} />
    </svg>
  );
}

/**
 * Custom sculpted crystal Crest emblem for Watch Party & Privacy preferences.
 */
export function AppPartyPrivacyCategoryIcon({ size = 15, active = false, className = "" }: AppIconProps) {
  const uid = useId().replace(/:/g, "");
  const shieldId = `ep-priv-shield-${uid}`;
  const jewelId = `ep-priv-jewel-${uid}`;

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={shieldId} x1="5" y1="3" x2="19" y2="21" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity={active ? "0.26" : "0.12"} />
          <stop offset="100%" stopColor="#FFFFFF" stopOpacity={active ? "0.08" : "0.03"} />
        </linearGradient>
        <linearGradient id={jewelId} x1="9" y1="8" x2="15" y2="15" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="100%" stopColor={active ? "#E2E8F0" : "#CBD5E1"} />
        </linearGradient>
      </defs>
      <path
        d="M12 3.1C14.9 4.35 17.55 4.85 19.1 5.18V11.35C19.1 15.6 16.15 19.2 12 20.85C7.85 19.2 4.9 15.6 4.9 11.35V5.18C6.45 4.85 9.1 4.35 12 3.1Z"
        fill={`url(#${shieldId})`}
        stroke="#FFFFFF"
        strokeOpacity={active ? "0.42" : "0.2"}
        strokeWidth="1.05"
        strokeLinejoin="round"
      />
      <circle cx="12" cy="11.2" r="2.75" fill={`url(#${jewelId})`} />
      <path
        d="M8.7 11.2C9.55 9.75 10.7 9.1 12 9.1"
        stroke="#FFFFFF"
        strokeOpacity={active ? "0.85" : "0.45"}
        strokeWidth="1.05"
        strokeLinecap="round"
      />
    </svg>
  );
}

let cachedPillRefractionUrl: string | null = null;

function buildPillRefractionMapDataUrl(): string {
  if (cachedPillRefractionUrl) return cachedPillRefractionUrl;
  if (typeof document === "undefined") return "";
  const w = 144;
  const h = 90;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";
  const img = ctx.createImageData(w, h);
  const d = img.data;
  const rx = w * 0.5;
  const ry = h * 0.5;
  const r = ry;
  const boxHalfX = rx - r;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = x + 0.5 - rx;
      const dy = y + 0.5 - ry;
      const qx = Math.abs(dx) - boxHalfX;
      const ex = qx > 0 ? qx : 0;
      const ey = Math.abs(dy);
      const dist = Math.hypot(ex, ey);
      const t = Math.min(1, dist / r);
      const invDist = dist > 1e-4 ? 1 / dist : 0;
      const nx = ex > 0 ? (dx >= 0 ? 1 : -1) * ex * invDist : 0;
      const ny = (dy >= 0 ? 1 : -1) * ey * invDist;
      // Continuous C1 convex dome + steeper peripheral meniscus refraction
      const mag = -0.28 * t + 0.92 * Math.pow(t, 4);
      const sx = Math.max(-1, Math.min(1, nx * mag));
      const sy = Math.max(-1, Math.min(1, ny * mag));
      const idx = (y * w + x) * 4;
      d[idx] = Math.round(128 + sx * 127);
      d[idx + 1] = Math.round(128 + sy * 127);
      d[idx + 2] = 128;
      d[idx + 3] = 255;
    }
  }

  ctx.putImageData(img, 0, 0);
  cachedPillRefractionUrl = canvas.toDataURL("image/png");
  return cachedPillRefractionUrl;
}

/**
 * Shared SVG refraction filter mounted once at the app root so dragged Liquid Glass
 * slider droplets optically magnify and bend the track and layers beneath them.
 */
export function AppLiquidGlassDefs() {
  const [mapHref, setMapHref] = useState<string>("");

  useEffect(() => {
    const url = buildPillRefractionMapDataUrl();
    if (url) setMapHref(url);
  }, []);

  if (!mapHref) return null;

  return (
    <svg
      width="0"
      height="0"
      aria-hidden="true"
      className="pointer-events-none fixed -top-[9999px] -left-[9999px] h-0 w-0"
    >
      <defs>
        <filter
          id="ep-scrubber-liquid-lens"
          x="-15%"
          y="-15%"
          width="130%"
          height="130%"
          colorInterpolationFilters="sRGB"
        >
          <feImage href={mapHref} result="map" preserveAspectRatio="none" />
          <feDisplacementMap
            in="SourceGraphic"
            in2="map"
            scale="20"
            xChannelSelector="R"
            yChannelSelector="G"
            result="refracted"
          />
          <feColorMatrix in="refracted" type="saturate" values="1.38" result="saturated" />
          <feGaussianBlur in="saturated" stdDeviation="0.22" result="smooth" />
          <feMerge>
            <feMergeNode in="smooth" />
          </feMerge>
        </filter>
      </defs>
    </svg>
  );
}

/**
 * Custom faceted crystal Voice / Audio category emblem.
 */
export function AppVoiceCategoryIcon({ size = 16, active = false, className = "" }: AppIconProps) {
  const uid = useId().replace(/:/g, "");
  const capId = `ep-vcat-cap-${uid}`;

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={capId} x1="9" y1="3" x2="15" y2="14" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor={active ? "#EDE9FE" : "#FFFFFF"} stopOpacity={active ? "0.42" : "0.18"} />
          <stop offset="100%" stopColor={active ? "#8B5CF6" : "#CBD5E1"} stopOpacity={active ? "0.38" : "0.08"} />
        </linearGradient>
      </defs>
      <rect
        x="8.8"
        y="3.3"
        width="6.4"
        height="10.4"
        rx="3.2"
        fill={`url(#${capId})`}
        stroke={active ? "#DDD6FE" : "currentColor"}
        strokeWidth="1.65"
      />
      <path d="M10.8 6.8H13.2M10.8 9.6H13.2" stroke={active ? "#FFFFFF" : "currentColor"} strokeOpacity="0.65" strokeWidth="1.2" strokeLinecap="round" />
      <path
        d="M5.4 11.2a6.6 6.6 0 0 0 13.2 0"
        stroke={active ? "#C4B5FD" : "currentColor"}
        strokeWidth="1.7"
        strokeLinecap="round"
      />
      <path d="M12 17.8v2.8M9 20.6h6" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    </svg>
  );
}

/**
 * Custom sculpted liquid-crystal Microphone glyph with speaking & muted states.
 */
export function AppMicIcon({
  muted = false,
  speaking = false,
  size = 14,
  className = "",
}: AppIconProps & { muted?: boolean; speaking?: boolean }) {
  const uid = useId().replace(/:/g, "");
  const capGradId = `ep-mic-cap-${uid}`;
  const maskId = `ep-mic-cut-${uid}`;
  const isSpeaking = speaking && !muted;
  const strokeMain = isSpeaking ? "#4ADE80" : "currentColor";

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={capGradId} x1="9" y1="2.5" x2="15" y2="13.5" gradientUnits="userSpaceOnUse">
          <stop
            offset="0%"
            stopColor={isSpeaking ? "#DCFCE7" : "#FFFFFF"}
            stopOpacity={muted ? "0.14" : isSpeaking ? "0.45" : "0.24"}
          />
          <stop
            offset="100%"
            stopColor={isSpeaking ? "#16A34A" : "#A78BFA"}
            stopOpacity={muted ? "0.06" : isSpeaking ? "0.35" : "0.14"}
          />
        </linearGradient>
        {muted && (
          <mask id={maskId}>
            <rect width="24" height="24" fill="white" />
            <path d="M3.5 3.5L20.5 20.5" stroke="black" strokeWidth="4.4" strokeLinecap="round" />
          </mask>
        )}
      </defs>

      <g mask={muted ? `url(#${maskId})` : undefined}>
        <rect
          x="9"
          y="2.5"
          width="6"
          height="11"
          rx="3"
          fill={`url(#${capGradId})`}
          stroke={strokeMain}
          strokeWidth="1.75"
          strokeOpacity={muted ? "0.72" : "1"}
        />
        <path
          d="M5.5 10.5a6.5 6.5 0 0 0 13 0"
          stroke={isSpeaking ? "#86EFAC" : "currentColor"}
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeOpacity={muted ? "0.72" : "0.95"}
        />
        <path
          d="M12 17v3.5M8.8 20.5h6.4"
          stroke={strokeMain}
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeOpacity={muted ? "0.72" : "0.92"}
        />
      </g>

      {muted && (
        <path
          d="M4.2 4.2L19.8 19.8"
          stroke="#FB7185"
          strokeWidth="2"
          strokeLinecap="round"
        />
      )}
    </svg>
  );
}

/**
 * Custom sculpted liquid-crystal Headphones glyph with deafened state.
 */
export function AppHeadphonesIcon({
  deafened = false,
  size = 14,
  className = "",
}: AppIconProps & { deafened?: boolean }) {
  const uid = useId().replace(/:/g, "");
  const cupGradId = `ep-hp-cup-${uid}`;

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={cupGradId} x1="4" y1="11.5" x2="8.5" y2="19.5" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity={deafened ? "0.14" : "0.40"} />
          <stop offset="100%" stopColor="#A78BFA" stopOpacity={deafened ? "0.08" : "0.34"} />
        </linearGradient>
      </defs>
      <path
        d="M4.2 13.6V11.8a7.8 7.8 0 0 1 15.6 0v1.8"
        stroke="currentColor"
        strokeWidth="1.95"
        strokeLinecap="round"
        strokeOpacity={deafened ? "0.42" : "0.96"}
      />
      <rect
        x="3.3"
        y="12"
        width="4.6"
        height="7.2"
        rx="2.3"
        fill={`url(#${cupGradId})`}
        stroke="currentColor"
        strokeWidth="1.75"
        strokeOpacity={deafened ? "0.42" : "1"}
      />
      <rect
        x="16.1"
        y="12"
        width="4.6"
        height="7.2"
        rx="2.3"
        fill={`url(#${cupGradId})`}
        stroke="currentColor"
        strokeWidth="1.75"
        strokeOpacity={deafened ? "0.42" : "1"}
      />
      <path
        d="M5.6 14.1V17.1M18.4 14.1V17.1"
        stroke="#DDD6FE"
        strokeOpacity={deafened ? "0.15" : "0.65"}
        strokeWidth="1.2"
        strokeLinecap="round"
      />
      {deafened && (
        <path
          d="M4.4 4.4L19.6 19.6"
          stroke="#FB7185"
          strokeWidth="2.1"
          strokeLinecap="round"
        />
      )}
    </svg>
  );
}

/**
 * Custom sculpted dual-tone crystal Voice Mixer / Audio Tune icon (box-free for pill docks).
 */
export function AppVoiceTuneIcon({
  active = false,
  size = 14,
  className = "",
}: AppIconProps) {
  const accentKnob = active ? "#DDD6FE" : "#C4B5FD";

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <path
        d="M6 4.5V19.5M12 4.5V19.5M18 4.5V19.5"
        stroke="currentColor"
        strokeOpacity="0.45"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
      <path
        d="M6 12.5V19.5M12 8.5V19.5M18 14.5V19.5"
        stroke={active ? "#FFFFFF" : "currentColor"}
        strokeOpacity="0.88"
        strokeWidth="1.9"
        strokeLinecap="round"
      />
      <circle cx="6" cy="11" r="2.3" fill={accentKnob} stroke="#FFFFFF" strokeOpacity="0.7" strokeWidth="1" />
      <circle cx="12" cy="7.5" r="2.3" fill="#FFFFFF" stroke={accentKnob} strokeWidth="1" />
      <circle cx="18" cy="14" r="2.3" fill={accentKnob} stroke="#FFFFFF" strokeOpacity="0.7" strokeWidth="1" />
    </svg>
  );
}

/**
 * Custom sculpted crystal Voice Waveform bars. Idle/connected stays neutral;
 * only the live, animated state turns green so "speaking" is the one colored voice signal.
 */
export function AppVoiceWaveIcon({
  active = false,
  speaking = false,
  size = 14,
  className = "",
}: AppIconProps & { speaking?: boolean }) {
  const barSecondary = speaking ? "#4ADE80" : "currentColor";
  const barPrimary = speaking ? "#86EFAC" : "currentColor";

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={`${speaking ? "ep-voice-wave-speaking" : ""} ${className}`}
    >
      <rect
        className="ep-voice-wave-bar"
        x="3.6"
        y="9"
        width="2.4"
        height="6"
        rx="1.2"
        fill={barPrimary}
        fillOpacity={speaking || active ? "0.95" : "0.85"}
      />
      <rect
        className="ep-voice-wave-bar"
        x="8.2"
        y="5.5"
        width="2.4"
        height="13"
        rx="1.2"
        fill={barSecondary}
      />
      <rect
        className="ep-voice-wave-bar"
        x="13.4"
        y="3.8"
        width="2.4"
        height="16.4"
        rx="1.2"
        fill={barPrimary}
      />
      <rect
        className="ep-voice-wave-bar"
        x="18"
        y="7.6"
        width="2.4"
        height="8.8"
        rx="1.2"
        fill={barSecondary}
      />
    </svg>
  );
}

/**
 * Custom sculpted liquid-crystal Voice Lounge loudspeaker glyph (Windows 11 / Discord voice-channel silhouette).
 * Distinct from AppMicIcon (microphone mute) with a bespoke faceted horn chamber, inner acoustic seam, and dual sound arcs.
 */
export function AppVoiceIcon({
  active = false,
  connected = false,
  deafened = false,
  size = 14,
  className = "",
}: AppIconProps & { connected?: boolean; deafened?: boolean }) {
  const uid = useId().replace(/:/g, "");
  const hornId = `ep-voice-horn-${uid}`;
  const sheenId = `ep-voice-sheen-${uid}`;
  const clipId = `ep-voice-clip-${uid}`;

  const waveColor = deafened
    ? "#F87171"
    : connected
      ? "#4ADE80"
      : active
        ? "#DDD6FE"
        : "currentColor";
  const bodyColor = deafened
    ? "#FCA5A5"
    : connected
      ? "#86EFAC"
      : active
        ? "#FFFFFF"
        : "currentColor";

  const hornPath =
    "M3.35 10.3C3.35 9.47 4.02 8.8 4.85 8.8H7.3L11.48 5.18C12.14 4.61 13.15 5.08 13.15 5.95V18.05C13.15 18.92 12.14 19.39 11.48 18.82L7.3 15.2H4.85C4.02 15.2 3.35 14.53 3.35 13.7V10.3Z";

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={hornId} x1="3.35" y1="5" x2="13.15" y2="19" gradientUnits="userSpaceOnUse">
          <stop
            offset="0%"
            stopColor={deafened ? "#FECACA" : connected ? "#BBF7D0" : active ? "#EDE9FE" : "#FFFFFF"}
            stopOpacity={deafened ? "0.22" : connected ? "0.46" : active ? "0.42" : "0.24"}
          />
          <stop
            offset="100%"
            stopColor={deafened ? "#F87171" : connected ? "#22C55E" : active ? "#8B5CF6" : "#94A3B8"}
            stopOpacity={deafened ? "0.12" : connected ? "0.28" : active ? "0.26" : "0.10"}
          />
        </linearGradient>
        <linearGradient id={sheenId} x1="3.5" y1="5" x2="12.5" y2="12.5" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity={deafened ? "0.18" : "0.55"} />
          <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0" />
        </linearGradient>
        <clipPath id={clipId}>
          <path d={hornPath} />
        </clipPath>
      </defs>

      {/* Sculpted crystal loudspeaker horn */}
      <path
        d={hornPath}
        fill={`url(#${hornId})`}
        stroke={bodyColor}
        strokeWidth="1.65"
        strokeLinejoin="round"
        strokeOpacity={deafened ? "0.72" : "1"}
      />
      <g clipPath={`url(#${clipId})`}>
        <polygon points="3,4.6 13.5,4.6 13.5,11.4 3,13.1" fill={`url(#${sheenId})`} />
      </g>
      {/* Subtle acoustic chamber seam for custom hardware craft */}
      <path
        d="M7.35 9.35V14.65"
        stroke={bodyColor}
        strokeOpacity={deafened ? "0.28" : "0.42"}
        strokeWidth="1.2"
        strokeLinecap="round"
      />

      {/* Radiating voice lounge arcs or deafened cross */}
      {!deafened ? (
        <>
          <path
            d="M15.75 9.25a4.2 4.2 0 0 1 0 5.5"
            stroke={waveColor}
            strokeOpacity={connected || active ? "0.98" : "0.86"}
            strokeWidth="1.8"
            strokeLinecap="round"
          />
          <path
            d="M18.55 6.65a7.75 7.75 0 0 1 0 10.7"
            stroke={waveColor}
            strokeOpacity={connected || active ? "0.78" : "0.56"}
            strokeWidth="1.75"
            strokeLinecap="round"
          />
        </>
      ) : (
        <path
          d="M15.85 9.4L20.45 14.6M20.45 9.4L15.85 14.6"
          stroke="#F87171"
          strokeWidth="1.9"
          strokeLinecap="round"
        />
      )}
    </svg>
  );
}

/**
 * Custom sculpted crystal Speaker Volume glyph for per-peer voice mixing.
 */
export function AppSpeakerVolumeIcon({
  muted = false,
  size = 14,
  className = "",
}: AppIconProps & { muted?: boolean }) {
  const uid = useId().replace(/:/g, "");
  const coneId = `ep-spk-cone-${uid}`;

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={coneId} x1="4" y1="6" x2="14" y2="18" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity={muted ? "0.14" : "0.32"} />
          <stop offset="100%" stopColor="#C4B5FD" stopOpacity={muted ? "0.08" : "0.24"} />
        </linearGradient>
      </defs>
      <path
        d="M4.2 9.4H7.8L12.6 5.4V18.6L7.8 14.6H4.2C3.65 14.6 3.2 14.15 3.2 13.6V10.4C3.2 9.85 3.65 9.4 4.2 9.4Z"
        fill={`url(#${coneId})`}
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinejoin="round"
        strokeOpacity={muted ? "0.45" : "1"}
      />
      {muted ? (
        <path d="M16.2 9.4L20.8 14.6M20.8 9.4L16.2 14.6" stroke="#FB7185" strokeWidth="1.9" strokeLinecap="round" />
      ) : (
        <>
          <path d="M15.8 9.2a4.3 4.3 0 0 1 0 5.6" stroke="#C4B5FD" strokeWidth="1.7" strokeLinecap="round" />
          <path d="M18.6 6.8a7.6 7.6 0 0 1 0 10.4" stroke="currentColor" strokeOpacity="0.82" strokeWidth="1.65" strokeLinecap="round" />
        </>
      )}
    </svg>
  );
}

/**
 * Custom sculpted crystal Signal Quality Bars glyph for peer voice link quality.
 */
export function AppSignalBarsIcon({
  bars = 4,
  speaking = false,
  size = 12,
  className = "",
}: AppIconProps & { bars?: number; speaking?: boolean }) {
  const activeCount = Math.max(1, Math.min(4, Math.round(bars)));
  const activeColor = speaking ? "#4ADE80" : "#A7F3D0";
  const heights = [5, 8.5, 12, 15.5];
  const xs = [3.5, 8.2, 12.9, 17.6];

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      {heights.map((h, idx) => {
        const lit = idx < activeCount;
        return (
          <rect
            key={idx}
            x={xs[idx]}
            y={19.5 - h}
            width="2.7"
            height={h}
            rx="1.35"
            fill={lit ? activeColor : "currentColor"}
            fillOpacity={lit ? "0.95" : "0.24"}
          />
        );
      })}
    </svg>
  );
}

/**
 * Custom frosted crystal member-actions arrow trigger.
 */
export function AppMemberMenuArrowIcon({
  open = false,
  size = 14,
  className = "",
}: AppIconProps & { open?: boolean }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={`transition-transform duration-200 ease-[var(--spring-fluid)] ${open ? "rotate-180" : ""} ${className}`}
    >
      <circle
        cx="12"
        cy="12"
        r="9.2"
        fill="currentColor"
        fillOpacity={open ? "0.18" : "0.08"}
        stroke="currentColor"
        strokeOpacity={open ? "0.45" : "0.22"}
        strokeWidth="1.2"
      />
      <path
        d="M8.3 10.4L12 14.2L15.7 10.4"
        stroke={open ? "#FFFFFF" : "#DDD6FE"}
        strokeWidth="1.85"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * Custom sculpted crystal Storage Drive emblem for Data & Backup preferences.
 */
export function AppStorageCategoryIcon({
  size = 15,
  active = false,
  className = "",
}: AppIconProps) {
  const uid = useId().replace(/:/g, "");
  const plateId = `ep-stor-plate-${uid}`;
  const trayId = `ep-stor-tray-${uid}`;

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={plateId} x1="3" y1="4" x2="21" y2="20" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity={active ? "0.26" : "0.11"} />
          <stop offset="100%" stopColor="#A78BFA" stopOpacity={active ? "0.18" : "0.04"} />
        </linearGradient>
        <linearGradient id={trayId} x1="4" y1="13.5" x2="20" y2="20" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity={active ? "0.95" : "0.82"} />
          <stop offset="100%" stopColor={active ? "#DDD6FE" : "#CBD5E1"} />
        </linearGradient>
      </defs>
      <path
        d="M5.6 5.5C6.1 4.6 7.0 4.0 8.0 4.0H16.0C17.0 4.0 17.9 4.6 18.4 5.5L20.6 12.2C20.9 13.0 21.0 13.8 21.0 14.6V17.4C21.0 18.8 19.9 20.0 18.4 20.0H5.6C4.1 20.0 3.0 18.8 3.0 17.4V14.6C3.0 13.8 3.1 13.0 3.4 12.2L5.6 5.5Z"
        fill={`url(#${plateId})`}
        stroke={active ? "#FFFFFF" : "currentColor"}
        strokeOpacity={active ? "0.92" : "0.82"}
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <rect
        x="4.8"
        y="13.4"
        width="14.4"
        height="4.8"
        rx="1.8"
        fill={`url(#${trayId})`}
        fillOpacity={active ? "0.28" : "0.16"}
        stroke={active ? "#EDE9FE" : "currentColor"}
        strokeOpacity={active ? "0.88" : "0.52"}
        strokeWidth="1.2"
      />
      <circle cx="8.2" cy="15.8" r="1.05" fill={active ? "#4ADE80" : "#C4B5FD"} />
      <path
        d="M12.2 15.8H16.6"
        stroke={active ? "#FFFFFF" : "#DDD6FE"}
        strokeOpacity="0.88"
        strokeWidth="1.45"
        strokeLinecap="round"
      />
    </svg>
  );
}

/**
 * Custom crystal push-pin icon for Always-on-Top window control and Pinned Rooms.
 */
export function AppPinIcon({
  size = 13,
  pinned = false,
  className = "",
}: AppIconProps & { pinned?: boolean }) {
  const uid = useId().replace(/:/g, "");
  const gradId = `ep-pin-${uid}`;
  const sheenId = `ep-pin-s-${uid}`;

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" shapeRendering="geometricPrecision" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={gradId} x1="6" y1="3" x2="18" y2="18" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor={pinned ? "#F5F3FF" : "#FFFFFF"} stopOpacity={pinned ? "0.95" : "0.78"} />
          <stop offset="52%" stopColor={pinned ? "#A78BFA" : "#CBD5E1"} stopOpacity={pinned ? "0.62" : "0.34"} />
          <stop offset="100%" stopColor={pinned ? "#7C3AED" : "#94A3B8"} stopOpacity={pinned ? "0.52" : "0.18"} />
        </linearGradient>
        <linearGradient id={sheenId} x1="11" y1="4.5" x2="18" y2="11" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.92" />
          <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0" />
        </linearGradient>
      </defs>
      {/* Tapered crystal needle */}
      <path
        d="M9.6 14.4L4.7 19.3"
        stroke={pinned ? "#DDD6FE" : "currentColor"}
        strokeWidth="1.9"
        strokeLinecap="round"
        opacity={pinned ? 1 : 0.85}
      />
      {/* Sculpted rounded Liquid Glass tack head + waist */}
      <path
        d="M14.6 4.1C15.1 3.6 15.9 3.6 16.4 4.1L19.9 7.6C20.4 8.1 20.4 8.9 19.9 9.4L18.4 10.9C17.9 11.4 17.2 11.5 16.6 11.2L13.7 14.1C14.1 15 13.9 16.1 13.2 16.8L12.5 17.5C12.1 17.9 11.4 17.9 11 17.5L6.5 13C6.1 12.6 6.1 11.9 6.5 11.5L7.2 10.8C7.9 10.1 9 9.9 9.9 10.3L12.8 7.4C12.5 6.8 12.6 6.1 13.1 5.6L14.6 4.1Z"
        fill={`url(#${gradId})`}
        stroke={pinned ? "#EDE9FE" : "currentColor"}
        strokeWidth="1.45"
        strokeLinejoin="round"
      />
      {/* Top specular glass glint */}
      <path
        d="M15.1 5.5L18.4 8.8"
        stroke={`url(#${sheenId})`}
        strokeWidth="1.2"
        strokeLinecap="round"
      />
    </svg>
  );
}

/**
 * Custom crystal dual-layer room code copy icon paired with RoomPinIcon.
 */
export function RoomCodeCopyIcon({
  size = 14,
  copied = false,
  className = "",
}: AppIconProps & { copied?: boolean }) {
  const uid = useId().replace(/:/g, "");
  const gradId = `ep-room-copy-${uid}`;

  if (copied) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
        <defs>
          <linearGradient id={gradId} x1="4" y1="4" x2="20" y2="20" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#A7F3D0" />
            <stop offset="100%" stopColor="#34D399" />
          </linearGradient>
        </defs>
        <rect
          x="4.25"
          y="4.25"
          width="15.5"
          height="15.5"
          rx="5"
          fill={`url(#${gradId})`}
          fillOpacity="0.22"
          stroke={`url(#${gradId})`}
          strokeWidth="1.6"
        />
        <path
          d="M8.6 12.3L11 14.7L15.6 9.5"
          stroke="#A7F3D0"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={gradId} x1="8" y1="8" x2="20" y2="20" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.32" />
          <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0.06" />
        </linearGradient>
      </defs>
      <path
        d="M8.2 14.8H6.5C5.12 14.8 4 13.68 4 12.3V6.5C4 5.12 5.12 4 6.5 4H12.3C13.68 4 14.8 5.12 14.8 6.5V8.2"
        stroke="currentColor"
        strokeOpacity="0.45"
        strokeWidth="1.55"
        strokeLinecap="round"
      />
      <rect
        x="8.2"
        y="8.2"
        width="11.8"
        height="11.8"
        rx="3.6"
        fill={`url(#${gradId})`}
        stroke="currentColor"
        strokeWidth="1.55"
      />
      <path
        d="M11.6 12.4H16.6M11.6 15.8H14.5"
        stroke="currentColor"
        strokeOpacity="0.78"
        strokeWidth="1.45"
        strokeLinecap="round"
      />
    </svg>
  );
}

/**
 * Minimalist architectural push-pin icon optically centered for circular glass pills.
 */
export function RoomPinIcon({
  size = 14,
  pinned = false,
  className = "",
}: AppIconProps & { pinned?: boolean }) {
  const uid = useId().replace(/:/g, "");
  const fillGradId = `ep-rpin-fill-${uid}`;

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={fillGradId} x1="12" y1="3.5" x2="12" y2="14.2" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FEF3C7" stopOpacity="0.72" />
          <stop offset="100%" stopColor="#F59E0B" stopOpacity="0.34" />
        </linearGradient>
      </defs>
      <g transform="rotate(38 12 12)">
        <path
          d="M12 14.2V20.2"
          stroke={pinned ? "#FBBF24" : "currentColor"}
          strokeWidth="1.7"
          strokeLinecap="round"
        />
        <path
          d="M9.1 4.8C9.1 4.05 9.7 3.5 10.45 3.5H13.55C14.3 3.5 14.9 4.05 14.9 4.8C14.9 5.48 14.42 6.08 14.12 6.72C13.8 7.45 13.82 9.15 14.32 10.25C14.82 11.3 15.95 12.1 16.45 12.68C16.92 13.22 16.56 14.2 15.82 14.2H8.18C7.44 14.2 7.08 13.22 7.55 12.68C8.05 12.1 9.18 11.3 9.68 10.25C10.18 9.15 10.2 7.45 9.88 6.72C9.58 6.08 9.1 5.48 9.1 4.8Z"
          fill={pinned ? `url(#${fillGradId})` : "currentColor"}
          fillOpacity={pinned ? "1" : "0.14"}
          stroke={pinned ? "#FBBF24" : "currentColor"}
          strokeWidth="1.55"
          strokeLinejoin="round"
        />
      </g>
    </svg>
  );
}

/**
 * Bespoke emerald-mint live resonance wave emblem indicating active viewers in a room.
 */
export function RoomLiveWaveIcon({
  size = 15,
  className = "",
}: AppIconProps) {
  const uid = useId().replace(/:/g, "");
  const orbGradId = `ep-live-orb-${uid}`;

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <defs>
        <radialGradient id={orbGradId} cx="38%" cy="34%" r="68%">
          <stop offset="0%" stopColor="#ECFDF5" />
          <stop offset="42%" stopColor="#34D399" />
          <stop offset="100%" stopColor="#059669" />
        </radialGradient>
      </defs>
      <circle
        className="ep-live-wave-outer"
        cx="12"
        cy="12"
        r="9"
        fill="#34D399"
        fillOpacity="0.12"
      />
      <circle
        cx="12"
        cy="12"
        r="6.2"
        fill="#34D399"
        fillOpacity="0.16"
      />
      <circle cx="12" cy="12" r="3.9" fill={`url(#${orbGradId})`} />
      <circle cx="10.7" cy="10.4" r="1.1" fill="#FFFFFF" fillOpacity="0.82" />
    </svg>
  );
}

/**
 * Custom minimalist rounded bin icon optically paired with RoomCodeCopyIcon and RoomPinIcon.
 */
export function RoomDeleteIcon({
  size = 14,
  className = "",
}: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <path
        d="M4.8 7.2H19.2"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinecap="round"
      />
      <path
        d="M9.5 7.2V5.6C9.5 4.85 10.1 4.25 10.85 4.25H13.15C13.9 4.25 14.5 4.85 14.5 5.6V7.2"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M6.7 7.2L7.55 18.1C7.65 19.25 8.6 20.1 9.75 20.1H14.25C15.4 20.1 16.35 19.25 16.45 18.1L17.3 7.2"
        fill="currentColor"
        fillOpacity="0.08"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M10.2 11.1V16.1M13.8 11.1V16.1"
        stroke="currentColor"
        strokeOpacity="0.72"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

/**
 * Custom Picture-in-Picture / Mini Mode icon matching Epilod's glass player aesthetic.
 */
export function AppMiniPlayerIcon({
  size = 13,
  active = false,
  className = "",
}: AppIconProps) {
  const uid = useId().replace(/:/g, "");
  const pipId = `ep-pip-${uid}`;

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={pipId} x1="12" y1="11" x2="21" y2="19" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor={active ? "#DDD6FE" : "#C4B5FD"} />
          <stop offset="100%" stopColor="#7C3AED" />
        </linearGradient>
      </defs>
      <path
        d="M11.5 19H5.6C4.16 19 3 17.84 3 16.4V7.6C3 6.16 4.16 5 5.6 5H18.4C19.84 5 21 6.16 21 7.6V10.8"
        stroke="currentColor"
        strokeOpacity="0.88"
        strokeWidth="1.7"
        strokeLinecap="round"
      />
      <rect
        x="12.2"
        y="12.2"
        width="8.8"
        height="6.8"
        rx="2"
        fill={`url(#${pipId})`}
        fillOpacity={active ? "0.52" : "0.26"}
        stroke={active ? "#EDE9FE" : "currentColor"}
        strokeOpacity={active ? "0.95" : "0.86"}
        strokeWidth="1.5"
      />
    </svg>
  );
}

/**
 * Custom faceted amethyst crystal Magic Wand icon for secure password generation.
 */
export function AppMagicWandIcon({ size = 14, className = "" }: AppIconProps) {
  const uid = useId().replace(/:/g, "");
  const shaftId = `ep-wand-shaft-${uid}`;
  const tipId = `ep-wand-tip-${uid}`;
  const facetId = `ep-wand-facet-${uid}`;
  const clipId = `ep-wand-clip-${uid}`;
  const tipStar =
    "M16.2 3.2L17.55 6.45L20.8 7.8L17.55 9.15L16.2 12.4L14.85 9.15L11.6 7.8L14.85 6.45L16.2 3.2Z";

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={shaftId} x1="4" y1="20" x2="14" y2="10" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#94A3B8" />
          <stop offset="55%" stopColor="#E2E8F0" />
          <stop offset="100%" stopColor="#FFFFFF" />
        </linearGradient>
        <linearGradient id={tipId} x1="12" y1="3.5" x2="20.5" y2="12" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="52%" stopColor="#DDD6FE" />
          <stop offset="100%" stopColor="#8B5CF6" />
        </linearGradient>
        <linearGradient id={facetId} x1="16" y1="7.8" x2="20.8" y2="12.4" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#C4B5FD" stopOpacity="0.45" />
          <stop offset="100%" stopColor="#7C3AED" stopOpacity="0.55" />
        </linearGradient>
        <clipPath id={clipId}>
          <path d={tipStar} />
        </clipPath>
      </defs>
      <path
        d="M3.8 18.3L12.1 10L14 11.9L5.7 20.2C5.18 20.72 4.32 20.72 3.8 20.2C3.28 19.68 3.28 18.82 3.8 18.3Z"
        fill={`url(#${shaftId})`}
        stroke="#FFFFFF"
        strokeOpacity="0.45"
        strokeWidth="0.7"
        strokeLinejoin="round"
      />
      <path d="M10.4 11.7L12.3 13.6" stroke="#8B5CF6" strokeWidth="1.5" strokeLinecap="round" />
      <path d={tipStar} fill={`url(#${tipId})`} />
      <g clipPath={`url(#${clipId})`}>
        <path d="M16.2 3H21.5V13H16.2V3Z" fill={`url(#${facetId})`} />
      </g>
      <path d={tipStar} stroke="#FFFFFF" strokeOpacity="0.7" strokeWidth="0.65" strokeLinejoin="round" />
      <path
        d="M7.8 4.4L8.45 6.15L10.2 6.8L8.45 7.45L7.8 9.2L7.15 7.45L5.4 6.8L7.15 6.15L7.8 4.4Z"
        fill="#DDD6FE"
      />
      <path
        d="M19.2 14.4L19.75 15.85L21.2 16.4L19.75 16.95L19.2 18.4L18.65 16.95L17.2 16.4L18.65 15.85L19.2 14.4Z"
        fill="#C4B5FD"
      />
    </svg>
  );
}

/**
 * Custom faceted emerald crystal seal with white checkmark for copied confirmation.
 */
export function AppCopiedBadgeIcon({ size = 14, className = "" }: AppIconProps) {
  const uid = useId().replace(/:/g, "");
  const bgId = `ep-copied-bg-${uid}`;
  const rimId = `ep-copied-rim-${uid}`;

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={bgId} x1="4" y1="3" x2="20" y2="21" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#6EE7B7" />
          <stop offset="48%" stopColor="#34D399" />
          <stop offset="100%" stopColor="#059669" />
        </linearGradient>
        <linearGradient id={rimId} x1="4" y1="3" x2="18" y2="21" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#ECFDF5" stopOpacity="0.88" />
          <stop offset="100%" stopColor="#10B981" stopOpacity="0.35" />
        </linearGradient>
      </defs>
      <circle
        cx="12"
        cy="12"
        r="9.2"
        fill={`url(#${bgId})`}
        stroke={`url(#${rimId})`}
        strokeWidth="1.2"
      />
      <path
        d="M7.2 6.8A6.8 6.8 0 0 1 16.8 6.8"
        stroke="#FFFFFF"
        strokeOpacity="0.45"
        strokeWidth="1"
        strokeLinecap="round"
      />
      <path
        d="M8 12.4L10.8 15.2L16.4 9.2"
        stroke="#FFFFFF"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * Custom single-viewer crystal Solo badge glyph for Continue Watching.
 */
export function ContinueSoloBadgeIcon({ size = 12, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <circle cx="12" cy="8.2" r="3.3" fill="currentColor" fillOpacity="0.9" />
      <path
        d="M5.8 18.8C6.3 15.2 8.8 13.4 12 13.4C15.2 13.4 17.7 15.2 18.2 18.8"
        stroke="currentColor"
        strokeWidth="1.95"
        strokeLinecap="round"
      />
    </svg>
  );
}

/**
 * Custom stylized 2:3 cinema poster frame fallback icon when offline or poster unavailable.
 */
export function ContinuePosterPlaceholderIcon({ size = 18, className = "" }: AppIconProps) {
  const uid = useId().replace(/:/g, "");
  const frameId = `ep-poster-frame-${uid}`;
  const starId = `ep-poster-star-${uid}`;

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={frameId} x1="4" y1="2" x2="20" y2="22" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#DDD6FE" stopOpacity="0.28" />
          <stop offset="100%" stopColor="#7C3AED" stopOpacity="0.14" />
        </linearGradient>
        <linearGradient id={starId} x1="8" y1="6" x2="16" y2="16" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#F5F3FF" />
          <stop offset="100%" stopColor="#A78BFA" />
        </linearGradient>
      </defs>
      <rect
        x="4.5"
        y="2.5"
        width="15"
        height="19"
        rx="3.2"
        fill={`url(#${frameId})`}
        stroke="currentColor"
        strokeOpacity="0.55"
        strokeWidth="1.4"
      />
      <path
        d="M12 7.1L13.15 10.15L16.2 11.3L13.15 12.45L12 15.5L10.85 12.45L7.8 11.3L10.85 10.15L12 7.1Z"
        fill={`url(#${starId})`}
      />
      <path d="M8.2 18.2H15.8" stroke="#DDD6FE" strokeOpacity="0.6" strokeWidth="1.35" strokeLinecap="round" />
    </svg>
  );
}

/**
 * Custom Smoked-Amethyst Watchers Invite icon (person silhouette + crisp invite plus prism).
 */
export function AppInviteFriendsIcon({ size = 14, active = false, className = "" }: AppIconProps) {
  const uid = useId().replace(/:/g, "");
  const bodyId = `ep-inv-body-${uid}`;
  const accentId = `ep-inv-acc-${uid}`;

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={bodyId} x1="4" y1="5" x2="15" y2="20" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="100%" stopColor={active ? "#DDD6FE" : "#CBD5E1"} />
        </linearGradient>
        <linearGradient id={accentId} x1="15" y1="7" x2="21" y2="14" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#DDD6FE" />
          <stop offset="100%" stopColor="#8B5CF6" />
        </linearGradient>
      </defs>
      <circle
        cx="9.5"
        cy="8.2"
        r="3.2"
        fill="currentColor"
        fillOpacity={active ? "0.24" : "0.14"}
        stroke={`url(#${bodyId})`}
        strokeWidth="1.65"
      />
      <path
        d="M3.8 18.8C4.45 15.65 6.65 14.1 9.5 14.1C12.35 14.1 14.55 15.65 15.2 18.8"
        fill="currentColor"
        fillOpacity={active ? "0.18" : "0.10"}
        stroke={`url(#${bodyId})`}
        strokeWidth="1.65"
        strokeLinecap="round"
      />
      <path
        d="M18.4 7.8V13.4M15.6 10.6H21.2"
        stroke={`url(#${accentId})`}
        strokeWidth="1.95"
        strokeLinecap="round"
      />
    </svg>
  );
}

/**
 * Custom faceted amethyst paper-plane glyph for sending an instant room invite.
 */
export function AppPaperPlaneInviteIcon({ size = 13, className = "" }: AppIconProps) {
  const uid = useId().replace(/:/g, "");
  const wingId = `ep-plane-wing-${uid}`;

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={wingId} x1="4" y1="4" x2="20" y2="19" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#F5F3FF" />
          <stop offset="55%" stopColor="#C4B5FD" />
          <stop offset="100%" stopColor="#8B5CF6" />
        </linearGradient>
      </defs>
      <path
        d="M20.6 3.7L10.3 13.9L3.4 10.6C2.95 10.38 2.98 9.72 3.45 9.54L19.85 3.3C20.38 3.1 20.88 3.55 20.6 3.7Z"
        fill="currentColor"
        fillOpacity="0.16"
      />
      <path
        d="M20.4 3.6L3.7 9.9C3.2 10.09 3.22 10.8 3.73 10.97L10.35 13.15L13.15 19.75C13.34 20.2 13.98 20.19 14.16 19.73L20.68 4.18C20.84 3.78 20.78 3.45 20.4 3.6Z"
        fill={`url(#${wingId})`}
        fillOpacity="0.22"
        stroke={`url(#${wingId})`}
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
      <path
        d="M10.4 13.1L19.8 4.2"
        stroke="#EDE9FE"
        strokeOpacity="0.85"
        strokeWidth="1.35"
        strokeLinecap="round"
      />
    </svg>
  );
}

/**
 * Custom dual-silhouette Smoked-Amethyst Friends Hub icon for TitleBar & Drawer.
 */
export function AppFriendsHubIcon({ size = 15, active = false, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      {/* Secondary peer silhouette (soft depth layer behind) */}
      <circle
        cx="16.5"
        cy="8.6"
        r="2.6"
        fill="currentColor"
        fillOpacity={active ? "0.52" : "0.4"}
      />
      <path
        d="M14.7 13.6C14.7 13.6 15.6 13.1 16.7 13.1C19.3 13.1 21.2 14.8 21.4 17.5C21.45 18.05 21.0 18.5 20.45 18.5H16.2"
        fill="currentColor"
        fillOpacity={active ? "0.44" : "0.32"}
      />
      {/* Primary foreground silhouette (crisp filled crystal) */}
      <circle
        cx="9.3"
        cy="7.8"
        r="3.45"
        fill="currentColor"
        fillOpacity={active ? "0.96" : "0.86"}
      />
      <path
        d="M3.2 18.1C3.55 14.8 6.05 12.8 9.3 12.8C12.55 12.8 15.05 14.8 15.4 18.1C15.47 18.72 14.98 19.25 14.35 19.25H4.25C3.62 19.25 3.13 18.72 3.2 18.1Z"
        fill="currentColor"
        fillOpacity={active ? "0.92" : "0.8"}
      />
    </svg>
  );
}

/**
 * Custom faceted Add Friend prism badge glyph.
 */
export function AppUserAddIcon({ size = 14, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <circle cx="9.6" cy="8.2" r="3.1" fill="currentColor" fillOpacity="0.16" stroke="currentColor" strokeWidth="1.65" />
      <path
        d="M3.9 18.8C4.55 15.7 6.75 14.15 9.6 14.15C12.45 14.15 14.65 15.7 15.3 18.8"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinecap="round"
      />
      <path
        d="M18.6 8.1V13.3M16 10.7H21.2"
        stroke="#C4B5FD"
        strokeWidth="1.95"
        strokeLinecap="round"
      />
    </svg>
  );
}

/**
 * Custom user-minus glyph for removing a friend.
 */
export function AppUserRemoveIcon({ size = 14, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <circle cx="9.6" cy="8.2" r="3.1" fill="currentColor" fillOpacity="0.16" stroke="currentColor" strokeWidth="1.65" />
      <path
        d="M3.9 18.8C4.55 15.7 6.75 14.15 9.6 14.15C12.45 14.15 14.65 15.7 15.3 18.8"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinecap="round"
      />
      <path
        d="M16 11.2H21.2"
        stroke="currentColor"
        strokeWidth="1.95"
        strokeLinecap="round"
      />
    </svg>
  );
}

/**
 * Custom crystal shield glyph for blocking / security controls.
 */
export function AppShieldBlockIcon({ size = 14, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <path
        d="M12 3.2L19 6.1V11.6C19 16 15.95 19.65 12 20.8C8.05 19.65 5 16 5 11.6V6.1L12 3.2Z"
        fill="currentColor"
        fillOpacity="0.14"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
      <path
        d="M9.1 9.4L14.9 15.2M14.9 9.4L9.1 15.2"
        stroke="#FDA4AF"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
    </svg>
  );
}

/**
 * Custom Watch Party ticket / cinema frame icon for DM invites and room entry pills.
 */
export function AppWatchInviteTicketIcon({ size = 14, className = "" }: AppIconProps) {
  const uid = useId().replace(/:/g, "");
  const gradId = `ep-watch-tkt-${uid}`;

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={gradId} x1="3" y1="5" x2="21" y2="19" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#F5F3FF" />
          <stop offset="100%" stopColor="#A78BFA" />
        </linearGradient>
      </defs>
      <rect
        x="3.2"
        y="5.2"
        width="17.6"
        height="13.6"
        rx="3.8"
        fill="currentColor"
        fillOpacity="0.14"
        stroke={`url(#${gradId})`}
        strokeWidth="1.65"
      />
      <path
        d="M10.4 9.5L15.2 12L10.4 14.5V9.5Z"
        fill="#DDD6FE"
        stroke="#F5F3FF"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * Custom Liquid-Glass notification bell glyph with optional muted strike.
 */
export function AppBellStatusIcon({
  muted = false,
  size = 14,
  className = "",
}: AppIconProps & { muted?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <path
        d="M12 4.2C8.9 4.2 6.8 6.4 6.8 9.6V13.2L5.1 15.6C4.7 16.2 5.1 17 5.8 17H18.2C18.9 17 19.3 16.2 18.9 15.6L17.2 13.2V9.6C17.2 6.4 15.1 4.2 12 4.2Z"
        fill="currentColor"
        fillOpacity={muted ? "0.08" : "0.18"}
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
      <path
        d="M9.8 19.2C10.35 20.15 11.15 20.6 12 20.6C12.85 20.6 13.65 20.15 14.2 19.2"
        stroke="#C4B5FD"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
      {muted && (
        <path
          d="M4.6 4.6L19.4 19.4"
          stroke="#FDA4AF"
          strokeWidth="1.8"
          strokeLinecap="round"
        />
      )}
    </svg>
  );
}

/**
 * Custom balanced 3-dot horizontal action trigger for quiet headers.
 */
export function AppMoreHorizontalIcon({ size = 14, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <circle cx="6.2" cy="12" r="1.6" fill="currentColor" />
      <circle cx="12" cy="12" r="1.6" fill="currentColor" />
      <circle cx="17.8" cy="12" r="1.6" fill="currentColor" />
    </svg>
  );
}

/**
 * Custom minimalist crystal trash glyph for message deletion.
 */
export function AppTrashIcon({ size = 14, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <path
        d="M5.5 7.2H18.5M9.5 7.2V5.4C9.5 4.74 10.04 4.2 10.7 4.2H13.3C13.96 4.2 14.5 4.74 14.5 5.4V7.2"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinecap="round"
      />
      <path
        d="M7.3 7.2L8.1 17.8C8.2 18.92 9.13 19.8 10.25 19.8H13.75C14.87 19.8 15.8 18.92 15.9 17.8L16.7 7.2"
        fill="currentColor"
        fillOpacity="0.12"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * Custom crystal hand-wave / door-knock glyph for "Ask to join".
 */
export function AppHandWaveKnockIcon({ size = 14, className = "" }: AppIconProps) {
  const uid = useId().replace(/:/g, "");
  const gradId = `ep-wave-${uid}`;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" shapeRendering="geometricPrecision" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={gradId} x1="5" y1="4" x2="18" y2="20" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.46" />
          <stop offset="55%" stopColor="#DDD6FE" stopOpacity="0.28" />
          <stop offset="100%" stopColor="#A78BFA" stopOpacity="0.16" />
        </linearGradient>
      </defs>
      {/* Sculpted frosted-crystal hand */}
      <path
        d="M7.8 13.1V7.6C7.8 6.72 8.48 6 9.32 6C10.16 6 10.84 6.72 10.84 7.6V10.9V5.2C10.84 4.32 11.5 3.6 12.32 3.6C13.14 3.6 13.8 4.32 13.8 5.2V10.8V6.5C13.8 5.65 14.46 4.95 15.26 4.95C16.06 4.95 16.72 5.65 16.72 6.5V13.9C16.72 17.35 13.95 20.1 10.52 20.1H10.18C7.72 20.1 5.62 18.32 5.18 15.92L4.65 13.1C4.48 12.22 5.08 11.4 5.95 11.32C6.88 11.24 7.8 11.98 7.8 13.1Z"
        fill={`url(#${gradId})`}
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {/* Inner specular glass highlight curve */}
      <path
        d="M8.6 16.2C9.2 17.5 10.4 18.2 11.9 18.1"
        stroke="#FFFFFF"
        strokeOpacity="0.62"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
      {/* Twin tapered kinetic ripple arcs */}
      <path
        d="M19.1 5.8C20 6.95 20.4 8.2 20.35 9.5"
        stroke="#EDE9FE"
        strokeWidth="1.55"
        strokeLinecap="round"
      />
      <path
        d="M21.2 4.6C22.25 6.05 22.7 7.65 22.65 9.3"
        stroke="#DDD6FE"
        strokeOpacity="0.5"
        strokeWidth="1.35"
        strokeLinecap="round"
      />
    </svg>
  );
}

/**
 * Custom crystal eye glyph reflecting Presence Privacy mode:
 * - public: open eye with bright iris
 * - private: half-shielded eye (hides room & media)
 * - invisible: veiled/crossed eye (appears offline)
 */
export function AppEyePrivacyIcon({
  size = 14,
  className = "",
  mode = "public",
}: AppIconProps & { mode?: "public" | "private" | "invisible" }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      {mode === "invisible" ? (
        <>
          <path
            d="M3.8 12.2C5.6 8.9 8.6 7.1 12 7.1C15.4 7.1 18.4 8.9 20.2 12.2C18.4 15.5 15.4 17.3 12 17.3C8.6 17.3 5.6 15.5 3.8 12.2Z"
            fill="currentColor"
            fillOpacity="0.08"
            stroke="currentColor"
            strokeWidth="1.55"
            strokeLinejoin="round"
          />
          <path
            d="M4.5 19.2L19.5 4.8"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
          />
        </>
      ) : (
        <>
          <path
            d="M3.4 12C5.35 8.45 8.45 6.6 12 6.6C15.55 6.6 18.65 8.45 20.6 12C18.65 15.55 15.55 17.4 12 17.4C8.45 17.4 5.35 15.55 3.4 12Z"
            fill="currentColor"
            fillOpacity="0.12"
            stroke="currentColor"
            strokeWidth="1.55"
            strokeLinejoin="round"
          />
          <circle
            cx="12"
            cy="12"
            r="2.65"
            fill={mode === "private" ? "none" : "currentColor"}
            fillOpacity={mode === "private" ? 0 : 0.88}
            stroke="currentColor"
            strokeWidth="1.5"
          />
          {mode === "private" && (
            <path
              d="M9.6 14.4L14.4 9.6"
              stroke="currentColor"
              strokeWidth="1.55"
              strokeLinecap="round"
            />
          )}
        </>
      )}
    </svg>
  );
}

/**
 * Custom crystal quick-reply glyph for toast inline reply & message replies.
 */
export function AppQuickReplyIcon({ size = 14, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <path
        d="M9.5 7.2L4.6 11.8L9.5 16.4"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M5.2 11.8H14.1C17.25 11.8 19.6 14.05 19.6 17.1V18.2"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
      />
    </svg>
  );
}


/**
 * Custom Discord Brand glyph (used in SettingsModal Rich Presence toggle).
 */
export function AppDiscordBrandIcon({ size = 16, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={className}>
      <path d="M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028c.462-.63.874-1.295 1.226-1.994.021-.041.001-.09-.041-.106a13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.028zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z" />
    </svg>
  );
}


/**
 * Custom Starred / Bookmark Star glyph.
 */
export function AppBookmarkStarIcon({ size = 14, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <path
        d="M12 3.2L14.65 8.55L20.55 9.42L16.28 13.58L17.28 19.45L12 16.68L6.72 19.45L7.72 13.58L3.45 9.42L9.35 8.55L12 3.2Z"
        fill="currentColor"
        fillOpacity="0.16"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * Custom External Link Safe glyph.
 */
export function AppExternalLinkSafeIcon({ size = 14, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <path
        d="M14.5 4.5H19.5V9.5M19.2 4.8L11.5 12.5"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M11 5.5H6.8C5.53 5.5 4.5 6.53 4.5 7.8V17.2C4.5 18.47 5.53 19.5 6.8 19.5H16.2C17.47 19.5 18.5 18.47 18.5 17.2V13"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
    </svg>
  );
}

/**
 * Custom Mark Unread envelope-dot glyph.
 */
export function AppMarkUnreadIcon({ size = 14, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <rect
        x="3.5"
        y="5.5"
        width="17"
        height="13"
        rx="3"
        fill="currentColor"
        fillOpacity="0.14"
        stroke="currentColor"
        strokeWidth="1.75"
      />
      <path d="M4.5 7.5L12 13L19.5 7.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="18.5" cy="6.5" r="2.6" fill="currentColor" />
    </svg>
  );
}

/**
 * Custom Mute Friend bell-slash glyph.
 */
export function AppMuteFriendIcon({ size = 14, className = "", muted = true }: AppIconProps & { muted?: boolean }) {
  const uid = useId().replace(/:/g, "");
  const gradId = `ep-bell-${uid}`;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" shapeRendering="geometricPrecision" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={gradId} x1="7" y1="4" x2="17" y2="17" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.44" />
          <stop offset="60%" stopColor="#DDD6FE" stopOpacity="0.24" />
          <stop offset="100%" stopColor="#A78BFA" stopOpacity="0.14" />
        </linearGradient>
      </defs>
      {/* Solid crystal clapper bead */}
      <path
        d="M9.7 18.2C10.25 19.3 11.08 19.95 12 19.95C12.92 19.95 13.75 19.3 14.3 18.2"
        fill="currentColor"
        fillOpacity="0.26"
        stroke="currentColor"
        strokeWidth="1.55"
        strokeLinecap="round"
      />
      {/* Sculpted frosted-crystal dome bell */}
      <path
        d="M12 4.2C12.6 4.2 13.05 4.6 13.15 5.15C15.65 5.65 17.3 7.9 17.3 10.9C17.3 13 17.75 14.35 18.55 15.35C18.88 15.76 18.6 16.38 18.08 16.38H5.92C5.4 16.38 5.12 15.76 5.45 15.35C6.25 14.35 6.7 13 6.7 10.9C6.7 7.9 8.35 5.65 10.85 5.15C10.95 4.6 11.4 4.2 12 4.2Z"
        fill={`url(#${gradId})`}
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinejoin="round"
      />
      {/* Curved top-left specular glass reflection inside the dome */}
      <path
        d="M9.35 9.8C9.55 8.15 10.55 6.95 12 6.65"
        stroke="#FFFFFF"
        strokeOpacity="0.68"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
      {muted && (
        <path
          d="M4.6 4.6L19.4 19.4"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
        />
      )}
    </svg>
  );
}

/**
 * Custom Crystal QR Code glyph.
 */
export function AppQrCodeCrystalIcon({ size = 14, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <rect x="4" y="4" width="6.5" height="6.5" rx="1.4" fill="currentColor" fillOpacity="0.18" stroke="currentColor" strokeWidth="1.7" />
      <rect x="13.5" y="4" width="6.5" height="6.5" rx="1.4" fill="currentColor" fillOpacity="0.18" stroke="currentColor" strokeWidth="1.7" />
      <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.4" fill="currentColor" fillOpacity="0.18" stroke="currentColor" strokeWidth="1.7" />
      <path d="M14 14H16.5V16.5H14V14ZM17.5 17.5H20V20H17.5V17.5ZM14 19.5H16M19.5 14V16" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    </svg>
  );
}

/**
 * Custom Queued Clock glyph.
 */
export function AppQueuedClockIcon({ size = 14, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <circle cx="12" cy="12" r="8.2" fill="currentColor" fillOpacity="0.14" stroke="currentColor" strokeWidth="1.75" />
      <path d="M12 7.8V12.2L15 14" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/**
 * Custom Circular Retry glyph.
 */
export function AppRetryCircularIcon({ size = 14, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <path
        d="M19 12A7 7 0 1 1 16.95 7.05M19 4.5V8.5H15"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * Custom Spoiler Blur eye-shield glyph.
 */
export function AppSpoilerBlurIcon({ size = 14, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <path
        d="M3.2 12C5.2 8.2 8.4 6.5 12 6.5C15.6 6.5 18.8 8.2 20.8 12C18.8 15.8 15.6 17.5 12 17.5C8.4 17.5 5.2 15.8 3.2 12Z"
        fill="currentColor"
        fillOpacity="0.14"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinejoin="round"
      />
      <circle cx="12" cy="12" r="2.6" stroke="currentColor" strokeWidth="1.65" />
      <path d="M5 19L19 5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    </svg>
  );
}

/**
 * Custom Watch Squad Group glyph.
 */
export function AppSquadGroupIcon({ size = 14, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <circle cx="9.5" cy="8.5" r="3" fill="currentColor" fillOpacity="0.18" stroke="currentColor" strokeWidth="1.7" />
      <path d="M4.2 18.5C4.6 15.5 6.8 14 9.5 14C12.2 14 14.4 15.5 14.8 18.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
      <circle cx="16" cy="9.5" r="2.3" stroke="currentColor" strokeWidth="1.65" />
      <path d="M16.5 14.2C18.5 14.6 19.8 16 20.2 18.2" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" />
    </svg>
  );
}

/**
 * Custom Peel-Corner Sticker glyph for Movie Stickers.
 */
export function AppStickerSparkIcon({ size = 14, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <path
        d="M6.8 4.2H17.2C18.64 4.2 19.8 5.36 19.8 6.8V13.8L13.8 19.8H6.8C5.36 19.8 4.2 18.64 4.2 17.2V6.8C4.2 5.36 5.36 4.2 6.8 4.2Z"
        fill="currentColor"
        fillOpacity="0.14"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinejoin="round"
      />
      <path
        d="M13.8 19.8V15.5C13.8 14.56 14.56 13.8 15.5 13.8H19.8L13.8 19.8Z"
        fill="currentColor"
        fillOpacity="0.30"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinejoin="round"
      />
      <circle cx="9.3" cy="10.1" r="1" fill="currentColor" />
      <circle cx="14.1" cy="10.1" r="1" fill="currentColor" />
      <path
        d="M9.4 13.1C10.3 14.1 11.9 14.1 12.8 13.1"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

/**
 * Custom Watch Together icon (clean watch-time ring with centered play glyph).
 */
export function AppWatchTogetherIcon({ size = 15, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <path
        d="M19.4 12A7.4 7.4 0 1 1 16.1 5.85"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
      <circle cx="18.2" cy="7.6" r="1.2" fill="currentColor" />
      <path
        d="M10.3 9.25C10.3 8.85 10.74 8.6 11.09 8.81L15.1 11.2C15.44 11.4 15.44 11.9 15.1 12.1L11.09 14.49C10.74 14.7 10.3 14.45 10.3 14.05V9.25Z"
        fill="currentColor"
        fillOpacity="0.22"
        stroke="currentColor"
        strokeWidth="1.55"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * Custom Undo Arrow glyph.
 */
export function AppUndoArrowIcon({ size = 14, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <path
        d="M9 7L4.5 11.2L9 15.4M5 11.2H14.5C17.26 11.2 19.5 13.44 19.5 16.2C19.5 17.5 18.9 18.6 18 19.4"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * Custom Voice Note Microphone glyph.
 */
export function AppVoiceNoteMicIcon({ size = 14, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <rect x="9" y="3.8" width="6" height="10.2" rx="3" fill="currentColor" fillOpacity="0.18" stroke="currentColor" strokeWidth="1.75" />
      <path d="M6.2 11.2C6.2 14.4 8.8 17 12 17C15.2 17 17.8 14.4 17.8 11.2M12 17V20.2M9 20.2H15" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
    </svg>
  );
}

/**
 * Custom Linked Devices glyph.
 */
export function AppLinkedDevicesIcon({ size = 14, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <rect x="3.5" y="5" width="13" height="10" rx="2" fill="currentColor" fillOpacity="0.14" stroke="currentColor" strokeWidth="1.7" />
      <path d="M7.5 18.5H12.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
      <rect x="14.5" y="10" width="6" height="9.5" rx="1.5" fill="currentColor" fillOpacity="0.2" stroke="currentColor" strokeWidth="1.7" />
    </svg>
  );
}

/**
 * Custom Photo Expired frame-slash glyph.
 */
export function AppPhotoExpiredIcon({ size = 14, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <rect x="4" y="5" width="16" height="14" rx="2.5" fill="currentColor" fillOpacity="0.12" stroke="currentColor" strokeWidth="1.7" />
      <path d="M6.5 15.5L10 12L13 14.8L15.8 12.2L18 15.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M4.5 19.5L19.5 4.5" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
    </svg>
  );
}

/**
 * Custom Close Friend Star badge glyph.
 */
export function AppCloseFriendStarIcon({
  size = 13,
  tone = "self",
  className = "",
}: AppIconProps & { tone?: "mutual" | "peer" | "self" | "outline" }) {
  const gradId = useId();
  const starPath =
    "M12 5.9C12.34 5.9 12.64 6.1 12.78 6.41L14.08 9.21L17.13 9.57C17.47 9.61 17.75 9.85 17.84 10.18C17.93 10.51 17.82 10.86 17.56 11.08L15.27 13.09L15.88 16.09C15.95 16.43 15.81 16.78 15.53 16.98C15.25 17.18 14.88 17.2 14.58 17.02L12 15.51L9.42 17.02C9.12 17.2 8.75 17.18 8.47 16.98C8.19 16.78 8.05 16.43 8.12 16.09L8.73 13.09L6.44 11.08C6.18 10.86 6.07 10.51 6.16 10.18C6.25 9.85 6.53 9.61 6.87 9.57L9.92 9.21L11.22 6.41C11.36 6.1 11.66 5.9 12 5.9Z";

  if (tone === "outline") {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" shapeRendering="geometricPrecision" aria-hidden="true" className={className}>
        <defs>
          <linearGradient id={gradId} x1="6" y1="3" x2="18" y2="21" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.46" />
            <stop offset="55%" stopColor="#DDD6FE" stopOpacity="0.22" />
            <stop offset="100%" stopColor="#A78BFA" stopOpacity="0.12" />
          </linearGradient>
        </defs>
        <path
          d={starPath}
          transform="translate(12 12) scale(1.36) translate(-12 -11.6)"
          fill={`url(#${gradId})`}
          stroke="currentColor"
          strokeWidth="1.45"
          strokeLinejoin="round"
        />
        {/* Delicate inner crystal glint facet */}
        <path
          d="M12 8.7L12.65 11.15L15.1 11.8L12.65 12.45L12 14.9L11.35 12.45L8.9 11.8L11.35 11.15Z"
          fill="#FFFFFF"
          fillOpacity="0.52"
        />
      </svg>
    );
  }

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <defs>
        {tone === "mutual" ? (
          <linearGradient id={gradId} x1="3" y1="2" x2="21" y2="22" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#A7F3D0" />
            <stop offset="48%" stopColor="#10B981" />
            <stop offset="100%" stopColor="#047857" />
          </linearGradient>
        ) : tone === "peer" ? (
          <linearGradient id={gradId} x1="3" y1="2" x2="21" y2="22" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#6EE7B7" />
            <stop offset="48%" stopColor="#10B981" />
            <stop offset="100%" stopColor="#059669" />
          </linearGradient>
        ) : (
          <linearGradient id={gradId} x1="3" y1="2" x2="21" y2="22" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#FDE68A" />
            <stop offset="50%" stopColor="#F59E0B" />
            <stop offset="100%" stopColor="#D97706" />
          </linearGradient>
        )}
      </defs>
      <circle cx="12" cy="12" r="10" fill={`url(#${gradId})`} />
      <circle cx="12" cy="12" r="9.5" stroke="rgba(255,255,255,0.28)" strokeWidth="0.75" />
      <path d={starPath} fill="#FFFFFF" />
    </svg>
  );
}

/**
 * Custom E2EE Shield Lock glyph.
 */
export function AppE2eeShieldLockIcon({ size = 14, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <path
        d="M12 3.2L18.8 5.9V11.3C18.8 15.7 15.9 19.2 12 20.8C8.1 19.2 5.2 15.7 5.2 11.3V5.9L12 3.2Z"
        fill="currentColor"
        fillOpacity="0.15"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinejoin="round"
      />
      <rect x="9.5" y="11" width="5" height="4.2" rx="1" stroke="currentColor" strokeWidth="1.5" />
      <path d="M10.4 11V9.7C10.4 8.8 11.1 8.1 12 8.1C12.9 8.1 13.6 8.8 13.6 9.7V11" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

/**
 * Custom Friend Link chain glyph.
 */
export function AppFriendLinkIcon({ size = 14, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <path
        d="M10.2 13.8L13.8 10.2M8.8 16.5L7.4 17.9C5.9 19.4 3.5 19.4 2.1 17.9C0.7 16.5 0.7 14.1 2.1 12.6L4.6 10.1C6.1 8.6 8.5 8.6 9.9 10.1M15.2 7.5L16.6 6.1C18.1 4.6 20.5 4.6 21.9 6.1C23.3 7.5 23.3 9.9 21.9 11.4L19.4 13.9C17.9 15.4 15.5 15.4 14.1 13.9"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
    </svg>
  );
}

/**
 * Custom Safety Number Fingerprint glyph.
 */
export function AppSafetyFingerprintIcon({ size = 14, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <path d="M12 12V15.5M8.8 10.8C8.8 8.9 10.2 7.4 12 7.4C13.8 7.4 15.2 8.9 15.2 10.8V13.8" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" />
      <path d="M5.8 12.2C5.8 7.8 8.5 4.5 12 4.5C15.5 4.5 18.2 7.8 18.2 12.2V14.5M7.4 17.2C8.8 18.6 10.3 19.5 12 19.5C14.2 19.5 16 18.4 17.3 16.8" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" />
    </svg>
  );
}

/**
 * Custom Shared Watchlist Film glyph.
 */
export function AppWatchlistFilmIcon({ size = 14, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <rect x="4" y="5.5" width="16" height="13" rx="2.2" fill="currentColor" fillOpacity="0.14" stroke="currentColor" strokeWidth="1.7" />
      <path d="M8.2 5.5V18.5M15.8 5.5V18.5M4 9.5H8.2M4 14.5H8.2M15.8 9.5H20M15.8 14.5H20" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}


/**
 * Custom luminous amethyst arc spinner glyph (used by EpilodSpinner).
 */
export function AppSpinnerGlyph({ size = 13, className = "" }: AppIconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      className={`ep-orbit-spinner shrink-0 ${className}`}
    >
      <circle
        cx="10"
        cy="10"
        r="7.25"
        stroke="currentColor"
        strokeOpacity="0.18"
        strokeWidth="2.2"
      />
      <path
        d="M10 2.75A7.25 7.25 0 0 1 17.25 10"
        stroke="url(#ep-spinner-grad)"
        strokeWidth="2.2"
        strokeLinecap="round"
      />
      <circle cx="17.25" cy="10" r="1.4" fill="#ddd6fe" />
      <defs>
        <linearGradient id="ep-spinner-grad" x1="10" y1="2.75" x2="17.25" y2="10" gradientUnits="userSpaceOnUse">
          <stop stopColor="#8b5cf6" stopOpacity="0.2" />
          <stop offset="1" stopColor="#ddd6fe" />
        </linearGradient>
      </defs>
    </svg>
  );
}


/**
 * Custom verification seal (used by VerifiedBadge).
 * "official": 10-petal scalloped rosette in violet/indigo.
 * "og_beta": rounded-hexagon crest in warm champagne-gold/amber.
 */
export function AppVerifiedSealIcon({
  size = 15,
  gradId,
  variant = "official",
  className = "",
}: AppIconProps & { gradId: string; variant?: "official" | "og_beta" }) {
  const isOgBeta = variant === "og_beta";
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <defs>
        {isOgBeta ? (
          <linearGradient id={gradId} x1="3" y1="2" x2="21" y2="22" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#FDE68A" />
            <stop offset="50%" stopColor="#F59E0B" />
            <stop offset="100%" stopColor="#B45309" />
          </linearGradient>
        ) : (
          <linearGradient id={gradId} x1="3" y1="2" x2="21" y2="22" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#C4B5FD" />
            <stop offset="48%" stopColor="#8B5CF6" />
            <stop offset="100%" stopColor="#6366F1" />
          </linearGradient>
        )}
      </defs>
      {isOgBeta ? (
        <path
          d="M10.4 2.6C11.39 2.03 12.61 2.03 13.6 2.6L18.9 5.66C19.89 6.23 20.5 7.29 20.5 8.43V15.57C20.5 16.71 19.89 17.77 18.9 18.34L13.6 21.4C12.61 21.97 11.39 21.97 10.4 21.4L5.1 18.34C4.11 17.77 3.5 16.71 3.5 15.57V8.43C3.5 7.29 4.11 6.23 5.1 5.66L10.4 2.6Z"
          fill={`url(#${gradId})`}
        />
      ) : (
        <path
          d="M12 1.65L14.12 3.31L16.78 2.86L17.83 5.34L20.38 6.18L20.13 8.87L21.95 10.85L20.52 13.13L21.22 15.73L18.87 17.02L18.27 19.65L15.58 19.65L13.78 21.65L12 20.43L10.22 21.65L8.42 19.65L5.73 19.65L5.13 17.02L2.78 15.73L3.48 13.13L2.05 10.85L3.87 8.87L3.62 6.18L6.17 5.34L7.22 2.86L9.88 3.31L12 1.65Z"
          fill={`url(#${gradId})`}
        />
      )}
      <path
        d="M8.65 12.25L10.95 14.55L15.65 9.55"
        stroke="#FFFFFF"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * Custom 4-point celebration sparkle star glyph (used by WatchTogetherCard).
 */
export function AppCelebrationStarIcon({ size = 12, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" className={className}>
      <path d="M8 1L9.7 6.3L15 8L9.7 9.7L8 15L6.3 9.7L1 8L6.3 6.3Z" fill="currentColor" />
    </svg>
  );
}

/**
 * Custom Duo high-five hand glyph (used by WatchTogetherCard).
 */
export function AppDuoHandIcon({ size = 18, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <path
        d="M8.5 13.5V6.2a1.4 1.4 0 1 1 2.8 0v4.3m0-4.3V4.4a1.4 1.4 0 1 1 2.8 0v6.1m0-4.8a1.4 1.4 0 1 1 2.8 0v6.3m0-3.5a1.35 1.35 0 1 1 2.7 0v6.2c0 3.5-2.7 6.3-6.2 6.3-2.6 0-4.7-1.4-5.7-3.6l-1.9-3.9a1.4 1.4 0 0 1 2.3-1.5l1.4 1.4z"
        fill="#FDE68A"
        stroke="#F59E0B"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * Custom Duo high-five spark glyph (used by WatchTogetherCard).
 */
export function AppDuoSparkIcon({ size = 22, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <path
        d="M12 2.5L13.9 8.2L19.5 6.8L15.4 11.1L20.5 14.4L14.6 14.9L15.8 20.8L12 16.2L8.2 20.8L9.4 14.9L3.5 14.4L8.6 11.1L4.5 6.8L10.1 8.2L12 2.5Z"
        fill="url(#epDuoSparkGrad)"
      />
      <defs>
        <linearGradient id="epDuoSparkGrad" x1="4" y1="3" x2="20" y2="20">
          <stop stopColor="#FDE68A" />
          <stop offset="0.55" stopColor="#F472B6" />
          <stop offset="1" stopColor="#A78BFA" />
        </linearGradient>
      </defs>
    </svg>
  );
}


/**
 * Custom sculpted crown icon for winning poll options.
 */
export function AppCrownIcon({ size = 12, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <path
        d="M4.2 17.2L3.2 8.4C3.1 7.6 4.0 7.2 4.6 7.7L8.6 11.1L11.3 6.4C11.6 5.9 12.4 5.9 12.7 6.4L15.4 11.1L19.4 7.7C20.0 7.2 20.9 7.6 20.8 8.4L19.8 17.2C19.7 17.8 19.2 18.2 18.6 18.2H5.4C4.8 18.2 4.3 17.8 4.2 17.2Z"
        fill="currentColor"
        fillOpacity="0.28"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function AppQrMatrixSvg({
  matrix,
  sizePx = 152,
}: {
  matrix: boolean[][];
  sizePx?: number;
}) {
  const size = matrix.length;
  return (
    <svg
      width={sizePx}
      height={sizePx}
      viewBox={`0 0 ${size} ${size}`}
      shapeRendering="crispEdges"
      aria-label={getLocale() === "ar" ? "رمز QR للصديق" : "Scannable Friend QR Code"}
    >
      <rect width={size} height={size} fill="#ffffff" />
      {matrix.map((row: boolean[], r: number) =>
        row.map((dark: boolean, c: number) =>
          dark ? <rect key={`${r}-${c}`} x={c} y={r} width={1} height={1} fill="#0c0a14" /> : null,
        ),
      )}
    </svg>
  );
}

export function AppPollCountdownRing({
  progress,
  expired,
}: {
  progress: number;
  expired: boolean;
}) {
  const circumference = 2 * Math.PI * 8.5;
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" className="-rotate-90" aria-hidden="true">
      <circle
        cx="12"
        cy="12"
        r="8.5"
        fill="none"
        stroke="rgba(255,255,255,0.12)"
        strokeWidth="2"
      />
      <circle
        cx="12"
        cy="12"
        r="8.5"
        fill="none"
        stroke={expired ? "rgba(255,255,255,0.28)" : "var(--color-accent-soft)"}
        strokeWidth="2"
        strokeDasharray={circumference}
        strokeDashoffset={circumference * (1 - progress)}
        strokeLinecap="round"
      />
    </svg>
  );
}

/**
 * Custom beveled crystal viewfinder icon with lavender focus spark for Bug Report / Snip.
 */
export function AppBugReportIcon({ size = 14, active = false, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <path
        d="M4.5 9V6.8C4.5 5.53 5.53 4.5 6.8 4.5H9"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M15 4.5H17.2C18.47 4.5 19.5 5.53 19.5 6.8V9"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M19.5 15V17.2C19.5 18.47 18.47 19.5 17.2 19.5H15"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M9 19.5H6.8C5.53 19.5 4.5 18.47 4.5 17.2V15"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle
        cx="12"
        cy="12"
        r="2.4"
        fill={active ? "#DDD6FE" : "none"}
        stroke="#DDD6FE"
        strokeWidth="1.65"
      />
    </svg>
  );
}

/**
 * Custom heart icon for ratings archive.
 */
export function AppHeartIcon({
  filled = false,
  size = 13,
  className = "",
}: {
  filled?: boolean;
  size?: number;
  className?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={filled ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <path d="M12 20.4c-.3 0-.6-.1-.8-.3-3.9-3.3-7.7-6.6-7.7-10.5 0-2.7 2-4.7 4.6-4.7 1.5 0 2.9.7 3.9 1.9 1-1.2 2.4-1.9 3.9-1.9 2.6 0 4.6 2 4.6 4.7 0 3.9-3.8 7.2-7.7 10.5-.2.2-.5.3-.8.3Z" />
    </svg>
  );
}

/**
 * Bespoke Epilod custom-made member badge emblems
 * (verified / og_beta / founder / vip / early_supporter / staff).
 */
export function AppDynamicBadgeIcon({
  tier,
  size = 15,
  gradId,
  className = "",
}: {
  tier: "verified" | "og_beta" | "founder" | "vip" | "early_supporter" | "staff";
  size?: number;
  gradId: string;
  className?: string;
}) {
  if (tier === "verified" || tier === "og_beta") {
    return (
      <AppVerifiedSealIcon
        size={size}
        gradId={gradId}
        variant={tier === "og_beta" ? "og_beta" : "official"}
        className={className}
      />
    );
  }
  if (tier === "founder") {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
        className={className}
      >
        <defs>
          <linearGradient id={gradId} x1="3" y1="3" x2="21" y2="21" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#FEF08A" />
            <stop offset="48%" stopColor="#F97316" />
            <stop offset="100%" stopColor="#E11D48" />
          </linearGradient>
        </defs>
        <path
          d="M4.3 17.1L2.95 8.65C2.82 7.85 3.74 7.34 4.37 7.84L8.25 10.95L11.2 4.75C11.53 4.06 12.47 4.06 12.8 4.75L15.75 10.95L19.63 7.84C20.26 7.34 21.18 7.85 21.05 8.65L19.7 17.1C19.55 18.02 18.76 18.7 17.82 18.7H6.18C5.24 18.7 4.45 18.02 4.3 17.1Z"
          fill={`url(#${gradId})`}
        />
        <rect x="5.1" y="19.6" width="13.8" height="2.1" rx="1.05" fill={`url(#${gradId})`} />
        <path d="M12 5.4L13.4 9.1L12 8.4L10.6 9.1L12 5.4Z" fill="#FFFFFF" opacity="0.32" />
        <path d="M12 10.2L13.7 12.6L12 15L10.3 12.6L12 10.2Z" fill="#FFFBEB" opacity="0.95" />
      </svg>
    );
  }
  if (tier === "vip") {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
        className={className}
      >
        <defs>
          <linearGradient id={gradId} x1="3" y1="2" x2="21" y2="22" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#F5D0FE" />
            <stop offset="46%" stopColor="#E879F9" />
            <stop offset="100%" stopColor="#9333EA" />
          </linearGradient>
        </defs>
        <path
          d="M7.2 3.4H16.8C17.4 3.4 17.95 3.72 18.25 4.24L21.35 9.3C21.66 9.81 21.6 10.46 21.2 10.91L12.92 20.42C12.43 20.98 11.57 20.98 11.08 20.42L2.8 10.91C2.4 10.46 2.34 9.81 2.65 9.3L5.75 4.24C6.05 3.72 6.6 3.4 7.2 3.4Z"
          fill={`url(#${gradId})`}
        />
        <path d="M7.6 4.4H16.4L14.5 9.8H9.5L7.6 4.4Z" fill="#FFFFFF" opacity="0.28" />
        <path d="M3.8 10.2H9.4L11.7 19.3L3.8 10.2Z" fill="#FFFFFF" opacity="0.14" />
        <path d="M14.6 10.2H20.2L12.3 19.3L14.6 10.2Z" fill="#4C1D95" opacity="0.24" />
        <path
          d="M12 6.1L12.75 8.15L14.8 8.9L12.75 9.65L12 11.7L11.25 9.65L9.2 8.9L11.25 8.15L12 6.1Z"
          fill="#FFFFFF"
        />
      </svg>
    );
  }
  if (tier === "early_supporter") {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
        className={className}
      >
        <defs>
          <linearGradient id={gradId} x1="3" y1="2" x2="21" y2="22" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#A7F3D0" />
            <stop offset="48%" stopColor="#10B981" />
            <stop offset="100%" stopColor="#047857" />
          </linearGradient>
        </defs>
        <path
          d="M12 2.1C13.15 2.1 14.2 2.75 14.75 3.75L15.4 4.95C15.85 5.75 16.55 6.4 17.38 6.8L18.6 7.38C19.65 7.88 20.32 8.95 20.32 10.12V13.88C20.32 15.05 19.65 16.12 18.6 16.62L17.38 17.2C16.55 17.6 15.85 18.25 15.4 19.05L14.75 20.25C14.2 21.25 13.15 21.9 12 21.9C10.85 21.9 9.8 21.25 9.25 20.25L8.6 19.05C8.15 18.25 7.45 17.6 6.62 17.2L5.4 16.62C4.35 16.12 3.68 15.05 3.68 13.88V10.12C3.68 8.95 4.35 7.88 5.4 7.38L6.62 6.8C7.45 6.4 8.15 5.75 8.6 4.95L9.25 3.75C9.8 2.75 10.85 2.1 12 2.1Z"
          fill={`url(#${gradId})`}
        />
        <path
          d="M8.2 6.4C9.4 5.2 10.7 4.6 12 4.6C13.3 4.6 14.6 5.2 15.8 6.4"
          stroke="#FFFFFF"
          strokeOpacity="0.28"
          strokeWidth="1.2"
          strokeLinecap="round"
        />
        <path
          d="M12 6.7L13.45 10.55L17.3 12L13.45 13.45L12 17.3L10.55 13.45L6.7 12L10.55 10.55L12 6.7Z"
          fill="#FFFFFF"
        />
      </svg>
    );
  }
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <defs>
        <linearGradient id={gradId} x1="3" y1="2" x2="21" y2="22" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#BAE6FD" />
          <stop offset="46%" stopColor="#0EA5E9" />
          <stop offset="100%" stopColor="#2563EB" />
        </linearGradient>
      </defs>
      <path
        d="M11.22 2.32C11.72 2.08 12.28 2.08 12.78 2.32L19.12 5.3C19.86 5.65 20.32 6.4 20.32 7.22V11.85C20.32 16.65 17.02 20.22 12.56 21.74C12.2 21.86 11.8 21.86 11.44 21.74C6.98 20.22 3.68 16.65 3.68 11.85V7.22C3.68 6.4 4.14 5.65 4.88 5.3L11.22 2.32Z"
        fill={`url(#${gradId})`}
      />
      <path
        d="M12 2.45L5.2 5.65C4.68 5.9 4.35 6.43 4.35 7.01V11.85C4.35 16.12 7.26 19.38 11.75 20.92L12 21V2.45Z"
        fill="#FFFFFF"
        opacity="0.16"
      />
      <path
        d="M8.6 10.6L12 7.8L15.4 10.6"
        stroke="#FFFFFF"
        strokeWidth="2.05"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M8.6 14.4L12 11.6L15.4 14.4"
        stroke="#FFFFFF"
        strokeWidth="2.05"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * Custom faceted crystal diamond prism for stream sharpening (CAS/FSR).
 */
export function AppStreamSharpenIcon({ size = 14, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <path
        d="M12 3.2L19.6 12L12 20.8L4.4 12Z"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M12 7.2L15.8 12L12 16.8L8.2 12Z"
        stroke="currentColor"
        strokeOpacity="0.55"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * Custom sculpted celestial sparkle pair for Anime4K enhancement.
 */
export function AppStreamAnimeIcon({ size = 14, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <path
        d="M11 3.2C11.4 8 13 9.6 17.8 10C13 10.4 11.4 12 11 16.8C10.6 12 9 10.4 4.2 10C9 9.6 10.6 8 11 3.2Z"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M18.2 14.2L18.9 16.3L21 17L18.9 17.7L18.2 19.8L17.5 17.7L15.4 17L17.5 16.3Z"
        fill="currentColor"
        fillOpacity="0.85"
      />
    </svg>
  );
}

/**
 * Custom waveform + caption lines glyph for Audio & Subtitles Only mode.
 */
export function AppStreamAudioSubIcon({ size = 14, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <path d="M4.5 9.2V12.8M7.8 6.8V15.2M11.1 8.4V13.6" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
      <path d="M14.5 10.2H19.5M14.5 13.8H18" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
      <path d="M5.5 18.4H18.5" stroke="currentColor" strokeOpacity="0.72" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

/**
 * Signature Epilod Live Stream icon: sculpted crystal play gem with twin emerald cinema waves.
 */
export function AppStreamBroadcastIcon({
  size = 14,
  className = "",
  open,
}: AppIconProps & { open?: boolean }) {
  const uid = useId().replace(/:/g, "");
  const gemGradId = `ep-stream-gem-${uid}`;
  const waveInnerId = `ep-stream-wave-in-${uid}`;
  const waveOuterId = `ep-stream-wave-out-${uid}`;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      data-open={open === undefined ? undefined : open ? "true" : "false"}
      className={`ep-stream-broadcast-svg ${className}`.trim()}
    >
      <defs>
        <linearGradient id={gemGradId} x1="4.6" y1="6.8" x2="13.6" y2="17.2" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.98" />
          <stop offset="100%" stopColor="#D1FAE5" stopOpacity="0.92" />
        </linearGradient>
        <linearGradient id={waveInnerId} x1="14.7" y1="8.3" x2="14.7" y2="15.7" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#A7F3D0" stopOpacity="1" />
          <stop offset="100%" stopColor="#34D399" stopOpacity="0.92" />
        </linearGradient>
        <linearGradient id={waveOuterId} x1="17.2" y1="5.7" x2="17.2" y2="18.3" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#D1FAE5" stopOpacity="0.78" />
          <stop offset="100%" stopColor="#10B981" stopOpacity="0.55" />
        </linearGradient>
      </defs>
      <path
        className="ep-stream-broadcast-gem"
        d="M4.6 8.55C4.6 7.35 5.9 6.62 6.94 7.24L12.66 10.68C13.66 11.28 13.66 12.72 12.66 13.32L6.94 16.76C5.9 17.38 4.6 16.65 4.6 15.45V8.55Z"
        fill={`url(#${gemGradId})`}
        stroke="#FFFFFF"
        strokeOpacity="0.32"
        strokeWidth="0.6"
      />
      <path
        className="ep-stream-broadcast-wave-in"
        d="M14.7 8.3A5.6 5.6 0 0 1 14.7 15.7"
        stroke={`url(#${waveInnerId})`}
        strokeWidth="1.85"
        strokeLinecap="round"
      />
      <path
        className="ep-stream-broadcast-wave-out"
        d="M17.2 5.7A9.2 9.2 0 0 1 17.2 18.3"
        stroke={`url(#${waveOuterId})`}
        strokeWidth="1.85"
        strokeLinecap="round"
      />
    </svg>
  );
}

/**
 * Custom beveled crystal cinema frame with a 4-point clarity star for stream quality.
 */
export function AppStreamQualityIcon({ size = 13, className = "" }: AppIconProps) {
  const uid = useId().replace(/:/g, "");
  const frameGradId = `ep-stream-q-frame-${uid}`;

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={frameGradId} x1="3" y1="4.8" x2="21" y2="19.2" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.24" />
          <stop offset="100%" stopColor="#6EE7B7" stopOpacity="0.08" />
        </linearGradient>
      </defs>
      <rect
        x="3"
        y="4.8"
        width="18"
        height="14.4"
        rx="3.4"
        fill={`url(#${frameGradId})`}
        stroke="currentColor"
        strokeWidth="1.65"
      />
      <path
        d="M12 8.2L13.1 10.9L15.8 12L13.1 13.1L12 15.8L10.9 13.1L8.2 12L10.9 10.9Z"
        fill="#D1FAE5"
        fillOpacity="0.9"
      />
    </svg>
  );
}

/**
 * Custom adaptive optical-diamond icon for Auto stream quality.
 */
export function AppStreamAutoOpticalIcon({ size = 13, className = "" }: AppIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <path
        d="M12 4.2L14.2 9.8L19.8 12L14.2 14.2L12 19.8L9.8 14.2L4.2 12L9.8 9.8Z"
        fill="currentColor"
        fillOpacity="0.22"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <path
        d="M18.6 5.4A8.6 8.6 0 0 0 12 2.9"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeOpacity="0.72"
      />
      <path
        d="M5.4 18.6A8.6 8.6 0 0 0 12 21.1"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeOpacity="0.72"
      />
    </svg>
  );
}

/**
 * Custom P2P mesh/data-sharing crystal icon with three connected glass nodes.
 */
export function AppStreamSwarmIcon({ size = 13, className = "" }: AppIconProps) {
  const uid = useId().replace(/:/g, "");
  const nodeGradId = `ep-stream-swarm-node-${uid}`;

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={nodeGradId} x1="4" y1="3.5" x2="20" y2="20" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.32" />
          <stop offset="100%" stopColor="#6EE7B7" stopOpacity="0.14" />
        </linearGradient>
      </defs>
      <path
        d="M10.4 7.3Q7.5 11.1 6.7 15M13.6 7.3Q16.5 11.1 17.3 15M8.3 17.2H15.7"
        stroke="currentColor"
        strokeOpacity="0.72"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
      <circle cx="12" cy="5.5" r="2.3" fill={`url(#${nodeGradId})`} stroke="currentColor" strokeWidth="1.55" />
      <circle cx="6" cy="17.2" r="2.3" fill={`url(#${nodeGradId})`} stroke="currentColor" strokeWidth="1.55" />
      <circle cx="18" cy="17.2" r="2.3" fill={`url(#${nodeGradId})`} stroke="currentColor" strokeWidth="1.55" />
    </svg>
  );
}

/**
 * Custom ascending crystal signal bars for live stream bitrate.
 */
export function AppStreamBitrateIcon({ size = 13, className = "" }: AppIconProps) {
  const uid = useId().replace(/:/g, "");
  const barGradId = `ep-stream-br-bar-${uid}`;

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={barGradId} x1="5" y1="4" x2="19" y2="20" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#ECFDF5" stopOpacity="0.95" />
          <stop offset="100%" stopColor="#6EE7B7" stopOpacity="0.68" />
        </linearGradient>
      </defs>
      <rect x="5.2" y="13.6" width="3" height="6.2" rx="1.5" fill={`url(#${barGradId})`} />
      <rect x="10.5" y="9.2" width="3" height="10.6" rx="1.5" fill={`url(#${barGradId})`} />
      <rect x="15.8" y="4.8" width="3" height="15" rx="1.5" fill={`url(#${barGradId})`} />
    </svg>
  );
}

/**
 * Custom beveled crystal stop squircle glyph for Stop / Leave Stream actions.
 */
export function AppStreamStopIcon({ size = 14, className = "" }: AppIconProps) {
  const uid = useId().replace(/:/g, "");
  const plateGradId = `ep-stream-stop-plate-${uid}`;

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={plateGradId} x1="4.5" y1="4.5" x2="19.5" y2="19.5" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#F87171" stopOpacity="0.22" />
          <stop offset="100%" stopColor="#EF4444" stopOpacity="0.08" />
        </linearGradient>
      </defs>
      <rect
        x="4.5"
        y="4.5"
        width="15"
        height="15"
        rx="4.2"
        fill={`url(#${plateGradId})`}
        stroke="currentColor"
        strokeWidth="1.65"
      />
      <rect x="9.1" y="9.1" width="5.8" height="5.8" rx="1.5" fill="currentColor" />
    </svg>
  );
}

/**
 * Bespoke crystal orb flanked by symmetrical glass arcs for Balanced network mode.
 */
export function AppStreamModeBalancedIcon({ size = 16, className = "" }: AppIconProps) {
  const uid = useId().replace(/:/g, "");
  const orbGradId = `ep-stream-bal-orb-${uid}`;

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={orbGradId} x1="9.4" y1="9.4" x2="14.6" y2="14.6" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.46" />
          <stop offset="100%" stopColor="#6EE7B7" stopOpacity="0.16" />
        </linearGradient>
      </defs>
      <path
        d="M6.8 8.2A6.5 6.5 0 0 0 6.8 15.8M17.2 8.2A6.5 6.5 0 0 1 17.2 15.8"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
      />
      <circle
        cx="12"
        cy="12"
        r="2.6"
        fill={`url(#${orbGradId})`}
        stroke="currentColor"
        strokeWidth="1.6"
      />
    </svg>
  );
}

/**
 * Sculpted crystal eco-droplet icon for Data Saver network mode.
 */
export function AppStreamModeSaverIcon({ size = 16, className = "" }: AppIconProps) {
  const uid = useId().replace(/:/g, "");
  const dropGradId = `ep-stream-save-drop-${uid}`;

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={dropGradId} x1="6.5" y1="4.2" x2="17.5" y2="19.6" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.30" />
          <stop offset="100%" stopColor="#6EE7B7" stopOpacity="0.10" />
        </linearGradient>
      </defs>
      <path
        d="M12 4.2C12 4.2 6.5 9.8 6.5 14.1C6.5 17.2 8.95 19.6 12 19.6C15.05 19.6 17.5 17.2 17.5 14.1C17.5 9.8 12 4.2 12 4.2Z"
        fill={`url(#${dropGradId})`}
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinejoin="round"
      />
      <path
        d="M12 10.5V16.2"
        stroke="currentColor"
        strokeOpacity="0.7"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

/**
 * Twin ascending crystal surge chevrons for Full Relay network mode.
 */
export function AppStreamModeFullIcon({ size = 16, className = "" }: AppIconProps) {
  const uid = useId().replace(/:/g, "");
  const glowGradId = `ep-stream-full-glow-${uid}`;

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={glowGradId} x1="12" y1="7.1" x2="12" y2="18.2" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.24" />
          <stop offset="100%" stopColor="#6EE7B7" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path
        d="M6.2 16.4L12 10.8L17.8 16.4V18.2H6.2V16.4Z"
        fill={`url(#${glowGradId})`}
      />
      <path
        d="M6.2 16.4L12 10.8L17.8 16.4"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M7.6 11.4L12 7.1L16.4 11.4"
        stroke="currentColor"
        strokeOpacity="0.88"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * Custom faceted smoked-lavender cinema viewport icon for revealing the player surface.
 */
export function AppRevealPlayerIcon({ size = 16, className = "" }: AppIconProps) {
  const uid = useId().replace(/:/g, "");
  const frameGradId = `ep-rpl-frame-${uid}`;
  const sheenGradId = `ep-rpl-sheen-${uid}`;

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={frameGradId} x1="2.75" y1="4.5" x2="21.25" y2="19.5" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="100%" stopColor="#DDD6FE" />
        </linearGradient>
        <linearGradient id={sheenGradId} x1="3" y1="4.5" x2="21" y2="19.5" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#F5F3FF" stopOpacity="0.22" />
          <stop offset="100%" stopColor="#A78BFA" stopOpacity="0.07" />
        </linearGradient>
      </defs>
      <rect
        x="2.75"
        y="4.5"
        width="18.5"
        height="15"
        rx="3.4"
        fill={`url(#${sheenGradId})`}
        stroke={`url(#${frameGradId})`}
        strokeWidth="1.65"
      />
      <path
        d="M10.4 9.1Q10.4 8.35 11.05 8.75L14.2 10.65Q14.85 11.05 14.2 11.45L11.05 13.35Q10.4 13.75 10.4 13V9.1Z"
        fill="#F5F3FF"
        fillOpacity="0.94"
      />
      <line
        x1="6"
        y1="16.2"
        x2="18"
        y2="16.2"
        stroke="#DDD6FE"
        strokeOpacity="0.38"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
      <line
        x1="6"
        y1="16.2"
        x2="11.2"
        y2="16.2"
        stroke="#C4B5FD"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
      <circle cx="11.2" cy="16.2" r="1.15" fill="#FFFFFF" />
    </svg>
  );
}

/**
 * Custom faceted straight-spine cinema prism play icon for the Pre-Play Lounge CTA.
 */
export function AppCinemaPlayIcon({ size = 15, className = "" }: AppIconProps) {
  const uid = useId().replace(/:/g, "");
  const clipId = `ep-cplay-clip-${uid}`;
  const sheenId = `ep-cplay-sheen-${uid}`;
  const prismPath =
    "M5.6 6.05C5.6 4.92 6.82 4.24 7.78 4.83L17.65 10.78C18.55 11.33 18.55 12.67 17.65 13.22L7.78 19.17C6.82 19.76 5.6 19.08 5.6 17.95V6.05Z";

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <defs>
        <clipPath id={clipId}>
          <path d={prismPath} />
        </clipPath>
        <linearGradient id={sheenId} x1="5.6" y1="4.8" x2="18.4" y2="19.2" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.24" />
          <stop offset="52%" stopColor="#EDE9FE" stopOpacity="0.06" />
          <stop offset="100%" stopColor="#7C3AED" stopOpacity="0.22" />
        </linearGradient>
      </defs>
      <path d={prismPath} fill="#FFFFFF" />
      <g clipPath={`url(#${clipId})`}>
        <path d="M5.6 12H18.8L5.6 19.8Z" fill="#DDD6FE" fillOpacity="0.55" />
        <path d={prismPath} fill={`url(#${sheenId})`} />
        <path
          d="M7.5 5.55L16.85 11.2"
          stroke="#FFFFFF"
          strokeOpacity="0.9"
          strokeWidth="0.85"
          strokeLinecap="round"
        />
      </g>
    </svg>
  );
}

/**
 * Bespoke multi-stop gradient icons for the Discord Account Recovery guide.
 */
export function AppRecoveryFriendsIcon({ size = 28, className = "" }: AppIconProps) {
  const uid = useId().replace(/:/g, "");
  const bgId = `ep-rec-fr-bg-${uid}`;
  const sheenId = `ep-rec-fr-sheen-${uid}`;

  return (
    <svg width={size} height={size} viewBox="0 0 28 28" fill="none" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={bgId} x1="2" y1="2" x2="26" y2="26" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#C4B5FD" />
          <stop offset="48%" stopColor="#8B5CF6" />
          <stop offset="100%" stopColor="#6366F1" />
        </linearGradient>
        <linearGradient id={sheenId} x1="14" y1="1" x2="14" y2="14" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.38" />
          <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0" />
        </linearGradient>
      </defs>
      <rect width="28" height="28" rx="7" fill={`url(#${bgId})`} />
      <rect x="0.75" y="0.75" width="26.5" height="26.5" rx="6.25" stroke={`url(#${sheenId})`} strokeWidth="1" />
      <path d="M2 8.5C2 4.9 4.9 2 8.5 2H19.5C23.1 2 26 4.9 26 8.5V10.2C20.5 12.2 7.5 12.2 2 10.2V8.5Z" fill={`url(#${sheenId})`} />
      <circle cx="17.2" cy="11.2" r="2.6" fill="#FFFFFF" fillOpacity="0.72" />
      <path d="M13.5 18.8C13.8 16.4 15.3 15 17.4 15C19.5 15 21 16.4 21.3 18.8C21.35 19.3 20.95 19.7 20.45 19.7H14.35C13.85 19.7 13.45 19.3 13.5 18.8Z" fill="#FFFFFF" fillOpacity="0.72" />
      <circle cx="11.3" cy="10.4" r="3.1" fill="#FFFFFF" />
      <path d="M6.4 19.6C6.8 16.6 8.7 14.8 11.3 14.8C13.9 14.8 15.8 16.6 16.2 19.6C16.28 20.15 15.85 20.6 15.3 20.6H7.3C6.75 20.6 6.32 20.15 6.4 19.6Z" fill="#FFFFFF" />
    </svg>
  );
}

export function AppRecoveryRatingsIcon({ size = 28, className = "" }: AppIconProps) {
  const uid = useId().replace(/:/g, "");
  const bgId = `ep-rec-rt-bg-${uid}`;
  const sheenId = `ep-rec-rt-sheen-${uid}`;

  return (
    <svg width={size} height={size} viewBox="0 0 28 28" fill="none" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={bgId} x1="2" y1="2" x2="26" y2="26" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FDE68A" />
          <stop offset="48%" stopColor="#F59E0B" />
          <stop offset="100%" stopColor="#D97706" />
        </linearGradient>
        <linearGradient id={sheenId} x1="14" y1="1" x2="14" y2="14" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.42" />
          <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0" />
        </linearGradient>
      </defs>
      <rect width="28" height="28" rx="7" fill={`url(#${bgId})`} />
      <rect x="0.75" y="0.75" width="26.5" height="26.5" rx="6.25" stroke={`url(#${sheenId})`} strokeWidth="1" />
      <path d="M2 8.5C2 4.9 4.9 2 8.5 2H19.5C23.1 2 26 4.9 26 8.5V10.2C20.5 12.2 7.5 12.2 2 10.2V8.5Z" fill={`url(#${sheenId})`} />
      <path
        d="M14 6.6L16.18 11.02L21.06 11.73L17.53 15.17L18.36 20.03L14 17.73L9.64 20.03L10.47 15.17L6.94 11.73L11.82 11.02L14 6.6Z"
        fill="#FFFFFF"
        stroke="#FFFFFF"
        strokeWidth="0.9"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function AppRecoveryProgressIcon({ size = 28, className = "" }: AppIconProps) {
  const uid = useId().replace(/:/g, "");
  const bgId = `ep-rec-pr-bg-${uid}`;
  const sheenId = `ep-rec-pr-sheen-${uid}`;

  return (
    <svg width={size} height={size} viewBox="0 0 28 28" fill="none" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={bgId} x1="2" y1="2" x2="26" y2="26" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#A7F3D0" />
          <stop offset="48%" stopColor="#10B981" />
          <stop offset="100%" stopColor="#059669" />
        </linearGradient>
        <linearGradient id={sheenId} x1="14" y1="1" x2="14" y2="14" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.4" />
          <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0" />
        </linearGradient>
      </defs>
      <rect width="28" height="28" rx="7" fill={`url(#${bgId})`} />
      <rect x="0.75" y="0.75" width="26.5" height="26.5" rx="6.25" stroke={`url(#${sheenId})`} strokeWidth="1" />
      <path d="M2 8.5C2 4.9 4.9 2 8.5 2H19.5C23.1 2 26 4.9 26 8.5V10.2C20.5 12.2 7.5 12.2 2 10.2V8.5Z" fill={`url(#${sheenId})`} />
      <path
        d="M11.2 7.8C11.2 7.05 12.02 6.59 12.66 6.99L18.45 10.6C19.05 10.97 19.05 11.83 18.45 12.2L12.66 15.81C12.02 16.21 11.2 15.75 11.2 15V7.8Z"
        fill="#FFFFFF"
      />
      <rect x="6.8" y="18.6" width="14.4" height="2.4" rx="1.2" fill="#FFFFFF" fillOpacity="0.34" />
      <rect x="6.8" y="18.6" width="9.2" height="2.4" rx="1.2" fill="#FFFFFF" />
      <circle cx="15.8" cy="19.8" r="2.05" fill="#FFFFFF" />
    </svg>
  );
}

export function AppRecoveryCloudRestoreIcon({ size = 52, className = "" }: AppIconProps) {
  const uid = useId().replace(/:/g, "");
  const cloudId = `ep-rec-cr-cloud-${uid}`;
  const sheenId = `ep-rec-cr-sheen-${uid}`;

  return (
    <svg width={size} height={size} viewBox="0 0 48 48" fill="none" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={cloudId} x1="6" y1="8" x2="42" y2="38" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#A5B4FC" />
          <stop offset="50%" stopColor="#5865F2" />
          <stop offset="100%" stopColor="#7C3AED" />
        </linearGradient>
        <linearGradient id={sheenId} x1="24" y1="10" x2="24" y2="26" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.45" />
          <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path
        d="M14.2 37H35.6C40.2 37 44 33.4 44 28.9C44 24.8 40.9 21.4 36.9 20.9C35.8 14.9 30.6 10.4 24.3 10.4C19 10.4 14.4 13.6 12.4 18.2C11.6 17.9 10.7 17.7 9.8 17.7C5.8 17.7 2.5 20.9 2.5 24.9C2.5 25.3 2.5 25.6 2.6 26C0.9 27.2 0 29.1 0 31.2C0 34.4 6.2 37 14.2 37Z"
        transform="translate(2 0) scale(0.92)"
        fill={`url(#${cloudId})`}
      />
      <path
        d="M14.8 18.4C16.7 14.3 20.4 11.8 24.5 11.8C29.3 11.8 33.4 15.1 34.4 19.7"
        stroke={`url(#${sheenId})`}
        strokeWidth="1.6"
        strokeLinecap="round"
      />
      <path
        d="M28.9 23.4A5.4 5.4 0 1 1 20.2 21.6"
        stroke="#FFFFFF"
        strokeWidth="2.1"
        strokeLinecap="round"
      />
      <path
        d="M18.4 24.2L20.1 21L23.2 22.8"
        stroke="#FFFFFF"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M24 23.4L25.4 24.8L24 26.2L22.6 24.8Z"
        fill="#FFFFFF"
      />
    </svg>
  );
}

/**
 * Bespoke multi-stop gradient notification status icons for NotificationStrip.
 * Each state has a distinct silhouette so meaning never depends on color alone.
 */
export function AppNotifErrorIcon({ size = 18, className = "" }: AppIconProps) {
  const uid = useId().replace(/:/g, "");
  const bgId = `ep-nerr-bg-${uid}`;
  const sheenId = `ep-nerr-sheen-${uid}`;

  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={bgId} x1="2" y1="2" x2="18" y2="18" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FB7185" />
          <stop offset="52%" stopColor="#F43F5E" />
          <stop offset="100%" stopColor="#E11D48" />
        </linearGradient>
        <linearGradient id={sheenId} x1="10" y1="1" x2="10" y2="10" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.42" />
          <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0" />
        </linearGradient>
      </defs>
      <rect width="20" height="20" rx="6" fill={`url(#${bgId})`} />
      <rect x="0.6" y="0.6" width="18.8" height="18.8" rx="5.4" stroke={`url(#${sheenId})`} strokeWidth="0.9" />
      <path d="M1.4 6C1.4 3.45 3.45 1.4 6 1.4H14C16.55 1.4 18.6 3.45 18.6 6V7.5C14.6 9 5.4 9 1.4 7.5V6Z" fill={`url(#${sheenId})`} />
      <path d="M7.15 7.15L12.85 12.85M12.85 7.15L7.15 12.85" stroke="#FFFFFF" strokeWidth="1.9" strokeLinecap="round" />
    </svg>
  );
}

export function AppNotifWarnIcon({ size = 18, className = "" }: AppIconProps) {
  const uid = useId().replace(/:/g, "");
  const bgId = `ep-nwarn-bg-${uid}`;
  const sheenId = `ep-nwarn-sheen-${uid}`;

  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={bgId} x1="3" y1="2" x2="17" y2="18" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FDE68A" />
          <stop offset="50%" stopColor="#F59E0B" />
          <stop offset="100%" stopColor="#D97706" />
        </linearGradient>
        <linearGradient id={sheenId} x1="10" y1="2" x2="10" y2="11" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.48" />
          <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path
        d="M8.15 3.25C8.97 1.83 11.03 1.83 11.85 3.25L18.12 14.08C18.94 15.5 17.91 17.28 16.27 17.28H3.73C2.09 17.28 1.06 15.5 1.88 14.08L8.15 3.25Z"
        fill={`url(#${bgId})`}
      />
      <path
        d="M8.68 3.85C9.26 2.84 10.74 2.84 11.32 3.85L14.2 8.85C11.4 9.7 8.6 9.7 5.8 8.85L8.68 3.85Z"
        fill={`url(#${sheenId})`}
      />
      <path d="M10 7.1V11.3" stroke="#FFFFFF" strokeWidth="1.9" strokeLinecap="round" />
      <circle cx="10" cy="14" r="1.05" fill="#FFFFFF" />
    </svg>
  );
}

/**
 * Custom offline / reconnecting signal glyph with a warm amber breathing core.
 */
export function AppOfflineSignalIcon({ size = 15, className = "" }: AppIconProps) {
  const uid = useId().replace(/:/g, "");
  const coreGradId = `ep-offline-core-${uid}`;

  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={coreGradId} x1="7.5" y1="11.5" x2="12.5" y2="16.5" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FDE68A" />
          <stop offset="100%" stopColor="#F59E0B" />
        </linearGradient>
      </defs>
      <path
        d="M3.2 7.9A10.2 10.2 0 0 1 16.8 7.9"
        stroke="#FFFFFF"
        strokeOpacity="0.28"
        strokeWidth="1.55"
        strokeLinecap="round"
      />
      <path
        d="M6.1 11.1A6.2 6.2 0 0 1 13.9 11.1"
        stroke="#FFFFFF"
        strokeOpacity="0.48"
        strokeWidth="1.55"
        strokeLinecap="round"
      />
      <circle
        cx="10"
        cy="14.2"
        r="2.15"
        fill={`url(#${coreGradId})`}
        className="ep-offline-signal-core"
      />
      <path
        d="M4.2 16.1L15.8 4.5"
        stroke="rgba(255,255,255,0.72)"
        strokeWidth="1.55"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function AppNotifSuccessIcon({ size = 18, className = "" }: AppIconProps) {
  const uid = useId().replace(/:/g, "");
  const bgId = `ep-nok-bg-${uid}`;
  const sheenId = `ep-nok-sheen-${uid}`;

  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={bgId} x1="2" y1="2" x2="18" y2="18" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#6EE7B7" />
          <stop offset="52%" stopColor="#10B981" />
          <stop offset="100%" stopColor="#059669" />
        </linearGradient>
        <linearGradient id={sheenId} x1="10" y1="1" x2="10" y2="10" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.42" />
          <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0" />
        </linearGradient>
      </defs>
      <rect width="20" height="20" rx="6" fill={`url(#${bgId})`} />
      <rect x="0.6" y="0.6" width="18.8" height="18.8" rx="5.4" stroke={`url(#${sheenId})`} strokeWidth="0.9" />
      <path d="M1.4 6C1.4 3.45 3.45 1.4 6 1.4H14C16.55 1.4 18.6 3.45 18.6 6V7.5C14.6 9 5.4 9 1.4 7.5V6Z" fill={`url(#${sheenId})`} />
      <path
        d="M6.2 10.2L8.75 12.75L13.9 7.35"
        stroke="#FFFFFF"
        strokeWidth="1.95"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function AppNotifInfoIcon({ size = 18, className = "" }: AppIconProps) {
  const uid = useId().replace(/:/g, "");
  const bgId = `ep-ninfo-bg-${uid}`;
  const sheenId = `ep-ninfo-sheen-${uid}`;

  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={bgId} x1="2" y1="2" x2="18" y2="18" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#C4B5FD" />
          <stop offset="52%" stopColor="#8B5CF6" />
          <stop offset="100%" stopColor="#6D28D9" />
        </linearGradient>
        <linearGradient id={sheenId} x1="10" y1="1" x2="10" y2="10" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.42" />
          <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0" />
        </linearGradient>
      </defs>
      <rect width="20" height="20" rx="6" fill={`url(#${bgId})`} />
      <rect x="0.6" y="0.6" width="18.8" height="18.8" rx="5.4" stroke={`url(#${sheenId})`} strokeWidth="0.9" />
      <path d="M1.4 6C1.4 3.45 3.45 1.4 6 1.4H14C16.55 1.4 18.6 3.45 18.6 6V7.5C14.6 9 5.4 9 1.4 7.5V6Z" fill={`url(#${sheenId})`} />
      <circle cx="10" cy="6.45" r="1.15" fill="#FFFFFF" />
      <path d="M10 9.45V13.85" stroke="#FFFFFF" strokeWidth="1.9" strokeLinecap="round" />
    </svg>
  );
}

export function AppQuestionIcon({ size = 12, className = "" }: AppIconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <path
        d="M6.05 5.4a2.05 2.05 0 0 1 3.95.82c0 1.25-1.95 1.55-1.95 2.78"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="8.05" cy="11.75" r="0.95" fill="currentColor" />
    </svg>
  );
}
