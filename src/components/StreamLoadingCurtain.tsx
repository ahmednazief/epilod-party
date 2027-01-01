import { useEffect, useState } from "react";
import { useI18n } from "../i18n";
import { formatReadableMediaName } from "../lib/fileMismatch";
import { maskPeerDisplayName } from "../lib/syncController";
import { useAppStore } from "../store/useAppStore";

interface StreamLoadingCurtainProps {
  mediaName: string;
  hostUsername: string;
  artworkUrls: string[];
  exiting: boolean;
  clearanceBottom?: "none" | "bar" | "extended";
}

function stripRedundantEpisodeBadge(title: string, badge: string | null): string {
  if (!badge) return title;
  const escaped = badge.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return title
    .replace(new RegExp(`\\s*·\\s*${escaped}\\b`, "i"), "")
    .replace(new RegExp(`\\b${escaped}\\s*·\\s*`, "i"), "")
    .replace(/\s+/g, " ")
    .trim();
}

export function StreamLoadingCurtain({
  mediaName,
  hostUsername,
  artworkUrls,
  exiting,
  clearanceBottom = "bar",
}: StreamLoadingCurtainProps) {
  const { dir, locale, t } = useI18n();
  const isAr = locale === "ar";
  const hideParticipants = useAppStore((s) => s.hideParticipants);
  const displayHost = hostUsername
    ? maskPeerDisplayName(hostUsername, hideParticipants, isAr)
    : null;
  const artworkUrlsKey = artworkUrls.join("|");
  const [candidateIdx, setCandidateIdx] = useState(0);
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);

  useEffect(() => {
    setCandidateIdx(0);
    setLoadedUrl(null);
  }, [artworkUrlsKey]);

  const activeUrl = artworkUrls[candidateIdx] ?? null;
  const imageReady = Boolean(activeUrl && loadedUrl === activeUrl);
  const readable = formatReadableMediaName(mediaName);
  const rawDisplayTitle = readable.label || mediaName;
  const displayTitle = stripRedundantEpisodeBadge(rawDisplayTitle, readable.badge) || rawDisplayTitle;

  const advanceCandidate = () => {
    setLoadedUrl(null);
    setCandidateIdx((prev) => prev + 1);
  };

  const bottomPaddingStyle =
    clearanceBottom === "extended"
      ? { paddingBottom: "min(12.5rem, 26vh)" }
      : clearanceBottom === "bar"
        ? { paddingBottom: "var(--ep-playbar-clearance, 128px)" }
        : { paddingBottom: "40px" };

  return (
    <div
      dir={dir}
      data-stream-curtain="true"
      className={`ep-amethyst-canvas absolute inset-0 z-[15] overflow-hidden select-none pointer-events-none ${
        exiting ? "ep-stream-curtain-out" : "ep-stream-curtain-in"
      }`}
    >
      <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
        <div className="ep-ambient-orb-purple absolute left-[24%] top-[24%] h-72 w-72 rounded-full" />
        <div className="ep-ambient-orb-silver absolute right-[24%] top-[32%] h-72 w-72 rounded-full" />
      </div>

      {activeUrl && (
        <img
          key={activeUrl}
          src={activeUrl}
          alt=""
          decoding="async"
          fetchPriority="low"
          referrerPolicy="no-referrer"
          onLoad={(e) => {
            const img = e.currentTarget;
            if (img.naturalWidth >= img.naturalHeight * 1.15) {
              setLoadedUrl(activeUrl);
            } else {
              advanceCandidate();
            }
          }}
          onError={advanceCandidate}
          className={`ep-stream-curtain-img absolute inset-0 h-full w-full object-cover object-center transition-opacity duration-500 ease-out ${
            imageReady ? "opacity-100" : "opacity-0"
          }`}
        />
      )}

      <div className="ep-stream-curtain-scrim absolute inset-0" aria-hidden="true" />

      <div
        style={bottomPaddingStyle}
        className="relative z-10 flex h-full w-full flex-col justify-end px-8 sm:px-12 transition-[padding-bottom] duration-300"
      >
        <div className="flex items-end justify-between gap-6">
          <div className="ep-stream-curtain-meta min-w-0 max-w-2xl space-y-1.5">
            {readable.badge && (
              <span
                dir="ltr"
                className="inline-flex items-center rounded-md border border-white/15 bg-black/45 px-2 py-0.5 text-[11px] font-semibold tracking-[0.06em] text-white/90"
              >
                {readable.badge}
              </span>
            )}
            <h2
              dir="auto"
              className="ep-stream-curtain-title truncate text-2xl sm:text-3xl font-semibold tracking-tight text-white rtl:text-right"
            >
              {displayTitle}
            </h2>
            {displayHost && (
              <p className="ep-stream-curtain-sub truncate text-xs sm:text-[13px] text-white/70">
                {isAr ? (
                  <>
                    بث من{" "}
                    <span dir="ltr" className="inline-block [unicode-bidi:isolate] text-white/90">
                      {displayHost}
                    </span>
                  </>
                ) : (
                  <>
                    Streaming from{" "}
                    <span dir="ltr" className="inline-block [unicode-bidi:isolate] text-white/90">
                      {displayHost}
                    </span>
                  </>
                )}
              </p>
            )}
          </div>

          <div
            role="status"
            aria-live="polite"
            aria-label={t("stream.bufferingLabel")}
            className="ep-stream-curtain-status flex shrink-0 flex-col items-end gap-2"
          >
            <div className="ep-stream-wave-group flex items-center gap-[10px]">
              <span aria-hidden="true" className="ep-stream-wave-orb" />
              <span aria-hidden="true" className="ep-stream-wave-orb" />
              <span aria-hidden="true" className="ep-stream-wave-orb" />
            </div>
            <span className="ep-stream-seek-time text-[11.5px] font-medium tracking-[0.02em] text-white/78 whitespace-nowrap">
              {t("stream.bufferingLabel")}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
