import { useEffect, useRef, useState } from "react";

interface RoomBackdropLayerProps {
  artworkUrls: string[];
  variant: "lobby" | "voice";
  reducedMotion?: boolean;
  onVisibilityChange?: (visible: boolean) => void;
}

const MIN_LANDSCAPE_RATIO = 1.15;
const CROSSFADE_MS = 600;

export function RoomBackdropLayer({
  artworkUrls,
  variant,
  reducedMotion = false,
  onVisibilityChange,
}: RoomBackdropLayerProps) {
  const artworkUrlsKey = artworkUrls.join("|");
  const [displayedUrl, setDisplayedUrl] = useState<string | null>(null);
  const [fadingOutUrl, setFadingOutUrl] = useState<string | null>(null);
  const [animateEntryUrl, setAnimateEntryUrl] = useState<string | null>(null);
  const [pendingIdx, setPendingIdx] = useState(0);
  const [pendingReady, setPendingReady] = useState(false);
  const fadeTimerRef = useRef<number | null>(null);
  const variantRef = useRef(variant);
  variantRef.current = variant;

  const clearFadeTimer = () => {
    if (fadeTimerRef.current !== null) {
      window.clearTimeout(fadeTimerRef.current);
      fadeTimerRef.current = null;
    }
  };

  useEffect(() => {
    if (variant === "voice") {
      setAnimateEntryUrl(null);
    }
  }, [variant]);

  useEffect(() => {
    return () => {
      clearFadeTimer();
    };
  }, []);

  useEffect(() => {
    setPendingIdx(0);
    setPendingReady(false);
    if (!artworkUrlsKey) {
      setAnimateEntryUrl(null);
      clearFadeTimer();
      setDisplayedUrl((prev) => {
        if (prev) {
          setFadingOutUrl(prev);
          fadeTimerRef.current = window.setTimeout(() => {
            fadeTimerRef.current = null;
            setFadingOutUrl(null);
          }, CROSSFADE_MS);
        }
        return null;
      });
    }
  }, [artworkUrlsKey]);

  const activeCandidateUrl = artworkUrls[pendingIdx] ?? null;
  const shouldLoadCandidate = Boolean(activeCandidateUrl && activeCandidateUrl !== displayedUrl);

  const hasVisibleImage = Boolean(displayedUrl || fadingOutUrl);
  useEffect(() => {
    onVisibilityChange?.(Boolean(displayedUrl));
  }, [displayedUrl, onVisibilityChange]);

  const promoteUrl = (url: string) => {
    setPendingReady(true);
    setAnimateEntryUrl(variantRef.current === "voice" ? null : url);
    clearFadeTimer();
    setDisplayedUrl((prev) => {
      if (prev && prev !== url) {
        setFadingOutUrl(prev);
        fadeTimerRef.current = window.setTimeout(() => {
          fadeTimerRef.current = null;
          setFadingOutUrl(null);
        }, CROSSFADE_MS);
      }
      return url;
    });
  };

  const advanceCandidate = () => {
    setPendingReady(false);
    setPendingIdx((prev) => prev + 1);
  };

  const isVoice = variant === "voice";
  const imageToneClass = isVoice
    ? "scale-[1.03] blur-[4px] brightness-[0.72]"
    : "scale-100 blur-0 brightness-100";

  return (
    <div
      className="pointer-events-none absolute inset-0 overflow-hidden z-0"
      aria-hidden="true"
    >
      {/* Underneath: fading-out previous image during crossfade or artwork clear */}
      {fadingOutUrl && (
        <img
          key={`out:${fadingOutUrl}`}
          src={fadingOutUrl}
          alt=""
          decoding="async"
          referrerPolicy="no-referrer"
          className={`absolute inset-0 h-full w-full object-cover object-center transition-[opacity,filter,transform] duration-[550ms] ease-out ${imageToneClass} ${
            displayedUrl ? "opacity-100" : !reducedMotion ? "ep-backdrop-liquid-out" : "opacity-0"
          }`}
        />
      )}

      {/* Active confirmed landscape backdrop */}
      {displayedUrl && (
        <img
          key={`active:${displayedUrl}`}
          src={displayedUrl}
          alt=""
          decoding="async"
          referrerPolicy="no-referrer"
          className={`absolute inset-0 h-full w-full object-cover object-center transition-[opacity,filter,transform] duration-[550ms] ease-out ${
            !reducedMotion && !isVoice && animateEntryUrl === displayedUrl ? "ep-backdrop-liquid-in" : ""
          } ${imageToneClass} opacity-100`}
        />
      )}

      {/* Preloading candidate image (hidden until verified landscape) */}
      {shouldLoadCandidate && activeCandidateUrl && (
        <img
          key={`cand:${activeCandidateUrl}`}
          src={activeCandidateUrl}
          alt=""
          decoding="async"
          fetchPriority="low"
          referrerPolicy="no-referrer"
          onLoad={(e) => {
            const img = e.currentTarget;
            if (img.naturalWidth >= img.naturalHeight * MIN_LANDSCAPE_RATIO) {
              promoteUrl(activeCandidateUrl);
            } else {
              advanceCandidate();
            }
          }}
          onError={advanceCandidate}
          className={`absolute inset-0 h-full w-full object-cover object-center transition-opacity duration-[600ms] ease-out ${imageToneClass} ${
            pendingReady ? "opacity-100" : "opacity-0"
          }`}
        />
      )}

      {/* Scrim overlay: fades smoothly when switching between lobby and voice stage */}
      <div
        className={`absolute inset-0 transition-opacity duration-500 ease-out ${
          hasVisibleImage ? "opacity-100" : "opacity-0"
        } ${isVoice ? "ep-room-backdrop-scrim-voice" : "ep-room-backdrop-scrim-lobby"}`}
      />
    </div>
  );
}
