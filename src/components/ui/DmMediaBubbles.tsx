import React, { useEffect, useRef, useState } from "react";
import {
  dmMediaCacheGet,
  extractPreviewableUrl,
  fetchSafeLinkPreview,
  saveChatImageToDisk,
  type DmLinkPreview,
} from "../../lib/chatImages";
import type { DmMediaMeta } from "../../lib/dmHistory";
import { findDmSticker } from "../../lib/dmStickers";
import {
  registerActiveVoiceNoteAudio,
  unregisterActiveVoiceNoteAudio,
} from "../../lib/voiceNoteUtils";
import {
  AppPhotoExpiredIcon,
  AppSpoilerBlurIcon,
  AppVoiceNoteMicIcon,
} from "./AppIcons";
import { GlassHoverTip } from "./GlassHoverTip";
import { PlayerPauseIcon, PlayerPlayIcon } from "./PlayerIcons";
import { useAnimatedPresence } from "../../lib/useAnimatedPresence";
import { useNotificationStore } from "../../store/useNotificationStore";
import { useI18n } from "../../i18n";

function useResolvedDmMediaUrl(mediaMeta: DmMediaMeta | null | undefined): {
  dataUrl: string | null;
  expired: boolean;
  loading: boolean;
} {
  const [dataUrl, setDataUrl] = useState<string | null>(mediaMeta?.dataUrl || null);
  const [expired, setExpired] = useState<boolean>(Boolean(mediaMeta?.expired));
  const [loading, setLoading] = useState<boolean>(!mediaMeta?.dataUrl && !mediaMeta?.expired);

  useEffect(() => {
    if (!mediaMeta) return;
    if (mediaMeta.dataUrl) {
      setDataUrl(mediaMeta.dataUrl);
      setExpired(false);
      setLoading(false);
      return;
    }
    if (mediaMeta.expired) {
      setDataUrl(null);
      setExpired(true);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    void dmMediaCacheGet(mediaMeta.mediaId).then((res) => {
      if (cancelled) return;
      if (res.found && res.dataUrl) {
        setDataUrl(res.dataUrl);
        setExpired(false);
      } else {
        setDataUrl(null);
        setExpired(true);
      }
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [mediaMeta]);

  return { dataUrl, expired, loading };
}

export function DmImageBubble({
  mediaMeta,
  onOpenLightbox,
}: {
  mediaMeta: DmMediaMeta;
  onOpenLightbox?: (url: string) => void;
}) {
  const { locale } = useI18n();
  const isAr = locale === "ar";
  const { dataUrl, expired, loading } = useResolvedDmMediaUrl(mediaMeta);
  const [revealed, setRevealed] = useState(!mediaMeta.spoiler);
  const spoilerOverlayPresence = useAnimatedPresence(!revealed, 220);
  const [saving, setSaving] = useState(false);

  if (loading) {
    return (
      <div className="ep-glass-shimmer w-48 h-32 rounded-xl bg-white/[0.06] flex items-center justify-center text-[11px] text-muted">
        {isAr ? "جارٍ تحميل الصورة…" : "Loading photo..."}
      </div>
    );
  }

  if (expired || !dataUrl) {
    return (
      <div className="w-52 rounded-xl border border-white/[0.1] bg-white/[0.04] px-3 py-2.5 flex items-center gap-2 text-[11px] text-muted">
        <AppPhotoExpiredIcon size={15} className="shrink-0 opacity-75" />
        <span>{isAr ? "انتهت صلاحية الصورة لتوفير المساحة" : "Photo expired to save space"}</span>
      </div>
    );
  }

  const handleSave = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (saving) return;
    setSaving(true);
    try {
      const saved = await saveChatImageToDisk(dataUrl, mediaMeta.mime || "image/webp");
      if (saved) {
        useNotificationStore
          .getState()
          .push("success", isAr ? "تم حفظ الصورة بنجاح" : "Photo saved to disk");
      }
    } catch {
      useNotificationStore
        .getState()
        .push("warn", isAr ? "تعذّر حفظ الصورة." : "Could not save photo.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="relative group/img max-w-[240px] rounded-xl overflow-hidden border border-white/[0.12] bg-black/40">
      <img
        src={dataUrl}
        alt={isAr ? "صورة مشتركة" : "Shared photo"}
        loading="lazy"
        onClick={() => {
          if (!revealed) {
            setRevealed(true);
            return;
          }
          onOpenLightbox?.(dataUrl);
        }}
        className={`max-h-[240px] w-full object-cover cursor-pointer transition-[filter,transform,opacity] duration-300 ease-out ${
          !revealed ? "blur-xl scale-105 brightness-75" : "hover:brightness-105"
        }`}
      />
      {spoilerOverlayPresence.mounted && (
        <button
          type="button"
          onClick={() => setRevealed(true)}
          className={`absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-black/35 text-white text-[11px] font-medium cursor-pointer transition-[opacity,transform] duration-200 ease-out ${
            spoilerOverlayPresence.exiting
              ? "opacity-0 scale-[0.97] pointer-events-none"
              : "opacity-100 scale-100"
          }`}
        >
          <AppSpoilerBlurIcon size={18} />
          <span>{isAr ? "حرق · اضغط للعرض" : "Spoiler · Click to reveal"}</span>
        </button>
      )}
      {revealed && (
        <GlassHoverTip
          label={isAr ? "حفظ الصورة على الجهاز" : "Save photo to PC"}
          className="absolute bottom-1.5 end-1.5 inline-flex"
        >
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="ep-press h-6 px-2 rounded-lg bg-black/75 border border-white/15 text-[10px] font-medium text-white opacity-0 group-hover/img:opacity-100 focus-visible:opacity-100 cursor-pointer"
          >
            {saving ? (isAr ? "جارٍ الحفظ…" : "Saving...") : (isAr ? "حفظ" : "Save")}
          </button>
        </GlassHoverTip>
      )}
    </div>
  );
}

export const VOICE_NOTE_TTL_MS = 30 * 60_000;

function dataUrlToBlobUrl(dataUrl: string): string | null {
  try {
    const comma = dataUrl.indexOf(",");
    if (comma < 0) return null;
    const header = dataUrl.slice(5, comma);
    const mime = header.split(";")[0] || "audio/webm";
    const bin = atob(dataUrl.slice(comma + 1));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      bytes[i] = bin.charCodeAt(i);
    }
    return URL.createObjectURL(new Blob([bytes], { type: mime }));
  } catch {
    return null;
  }
}

export function DmVoiceNoteBubble({
  mediaMeta,
  timestampMs,
}: {
  mediaMeta: DmMediaMeta;
  timestampMs?: number;
}) {
  const { locale } = useI18n();
  const isAr = locale === "ar";
  const { dataUrl, expired, loading } = useResolvedDmMediaUrl(mediaMeta);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const [currentSec, setCurrentSec] = useState(0);
  const [playErr, setPlayErr] = useState(false);
  const [ttlExpired, setTtlExpired] = useState(() =>
    Boolean(timestampMs && Date.now() - timestampMs >= VOICE_NOTE_TTL_MS),
  );

  useEffect(() => {
    if (!timestampMs) {
      setTtlExpired(false);
      return;
    }
    const remainingMs = timestampMs + VOICE_NOTE_TTL_MS - Date.now();
    if (remainingMs <= 0) {
      setTtlExpired(true);
      audioRef.current?.pause();
      setPlaying(false);
      return;
    }
    setTtlExpired(false);
    const timer = window.setTimeout(() => {
      setTtlExpired(true);
      audioRef.current?.pause();
      setPlaying(false);
    }, Math.min(remainingMs, 2_147_483_647));
    return () => window.clearTimeout(timer);
  }, [timestampMs]);

  useEffect(() => {
    audioRef.current?.pause();
    audioRef.current = null;
    setPlaying(false);
    setProgress(0);
    setCurrentSec(0);
    setPlayErr(false);
    if (!dataUrl || ttlExpired) {
      setBlobUrl(null);
      return;
    }
    const url = dataUrlToBlobUrl(dataUrl);
    setBlobUrl(url);
    return () => {
      if (audioRef.current) {
        unregisterActiveVoiceNoteAudio(audioRef.current);
        audioRef.current.pause();
        audioRef.current = null;
      }
      if (url) URL.revokeObjectURL(url);
    };
  }, [dataUrl, ttlExpired]);

  useEffect(() => {
    if (!playing) return;
    let rafId = 0;
    const fallbackDurSec = Math.max(0.5, (mediaMeta.durationMs || 3000) / 1000);
    const tick = () => {
      const audio = audioRef.current;
      if (audio) {
        const dur =
          Number.isFinite(audio.duration) && audio.duration > 0
            ? audio.duration
            : fallbackDurSec;
        setProgress(Math.min(1, audio.currentTime / dur));
        setCurrentSec(audio.currentTime);
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [playing, mediaMeta.durationMs]);

  if (loading && !ttlExpired) {
    return (
      <div className="ep-glass-shimmer w-44 h-9 rounded-xl bg-white/[0.06] flex items-center px-3 text-[11px] text-muted">
        {isAr ? "جارٍ تحميل الرسالة الصوتية…" : "Loading voice..."}
      </div>
    );
  }

  if (expired || ttlExpired || !dataUrl || !blobUrl) {
    return (
      <div className="w-48 rounded-xl border border-white/[0.1] bg-white/[0.04] px-3 py-2 flex items-center gap-2 text-[11px] text-muted">
        <AppVoiceNoteMicIcon size={14} className="shrink-0 opacity-70" />
        <span>{isAr ? "انتهت صلاحية الرسالة الصوتية" : "Voice note expired"}</span>
      </div>
    );
  }

  const ensureAudio = (): HTMLAudioElement => {
    if (!audioRef.current) {
      const audio = new Audio(blobUrl);
      audioRef.current = audio;
      const fallbackDurSec = Math.max(0.5, (mediaMeta.durationMs || 3000) / 1000);
      audio.ontimeupdate = () => {
        const dur =
          Number.isFinite(audio.duration) && audio.duration > 0
            ? audio.duration
            : fallbackDurSec;
        setProgress(Math.min(1, audio.currentTime / dur));
        setCurrentSec(audio.currentTime);
      };
      audio.onended = () => {
        unregisterActiveVoiceNoteAudio(audio);
        setPlaying(false);
        setProgress(0);
        setCurrentSec(0);
      };
      audio.onerror = () => {
        unregisterActiveVoiceNoteAudio(audio);
        setPlaying(false);
        setPlayErr(true);
      };
    }
    return audioRef.current;
  };

  const togglePlay = () => {
    setPlayErr(false);
    const audio = ensureAudio();
    if (playing) {
      audio.pause();
      unregisterActiveVoiceNoteAudio(audio);
      setPlaying(false);
    } else {
      registerActiveVoiceNoteAudio(audio, () => setPlaying(false));
      setPlaying(true);
      void audio.play().catch(() => {
        unregisterActiveVoiceNoteAudio(audio);
        setPlaying(false);
        setPlayErr(true);
      });
    }
  };

  const handleSeek = (e: React.MouseEvent<HTMLDivElement>) => {
    const audio = ensureAudio();
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const dur =
      Number.isFinite(audio.duration) && audio.duration > 0
        ? audio.duration
        : Math.max(0.5, (mediaMeta.durationMs || 3000) / 1000);
    try {
      audio.currentTime = ratio * dur;
      setProgress(ratio);
      setCurrentSec(ratio * dur);
    } catch {
      // Ignore seek errors
    }
  };

  const bars = mediaMeta.waveform && mediaMeta.waveform.length > 0
    ? mediaMeta.waveform
    : [22, 48, 72, 38, 86, 54, 66, 30, 74, 44, 62, 28];
  const sec = Math.max(1, Math.round((mediaMeta.durationMs || 3000) / 1000));
  const durationLabel = `${Math.floor(sec / 60)}:${(sec % 60).toString().padStart(2, "0")}`;
  const elapsedSecs = Math.min(sec, Math.floor(currentSec));
  const elapsedLabel = `${Math.floor(elapsedSecs / 60)}:${(elapsedSecs % 60).toString().padStart(2, "0")}`;
  const shownTime = playing || progress > 0 ? elapsedLabel : durationLabel;

  return (
    <div className="flex items-center gap-2.5 min-w-[180px] max-w-[230px] py-0.5">
      <button
        type="button"
        onClick={togglePlay}
        aria-label={
          playing
            ? isAr
              ? "إيقاف الرسالة الصوتية مؤقتاً"
              : "Pause voice note"
            : isAr
              ? "تشغيل الرسالة الصوتية"
              : "Play voice note"
        }
        className="ep-press h-7 w-7 rounded-full bg-white/[0.14] hover:bg-white/[0.22] flex items-center justify-center text-white shrink-0 cursor-pointer"
      >
        {playing ? <PlayerPauseIcon size={11} /> : <PlayerPlayIcon size={11} />}
      </button>
      <GlassHoverTip
        label={isAr ? "اضغط للتقديم أو الترجيع" : "Click to seek"}
        className="flex flex-1 min-w-0"
      >
        <div
          dir="ltr"
          role="slider"
          tabIndex={0}
          aria-label={isAr ? "تقديم أو ترجيع الرسالة الصوتية" : "Seek voice note"}
          aria-valuemin={0}
          aria-valuemax={sec}
          aria-valuenow={elapsedSecs}
          onClick={handleSeek}
          onKeyDown={(e) => {
            const audio = ensureAudio();
            const dur =
              Number.isFinite(audio.duration) && audio.duration > 0
                ? audio.duration
                : Math.max(0.5, (mediaMeta.durationMs || 3000) / 1000);
            let nextSec: number | null = null;
            if (e.key === "ArrowRight") nextSec = Math.min(dur, audio.currentTime + 2);
            else if (e.key === "ArrowLeft") nextSec = Math.max(0, audio.currentTime - 2);
            else if (e.key === "Home") nextSec = 0;
            else if (e.key === "End") nextSec = dur;
            if (nextSec === null) return;
            e.preventDefault();
            try {
              audio.currentTime = nextSec;
              setProgress(Math.min(1, nextSec / dur));
              setCurrentSec(nextSec);
            } catch {
              // Ignore seek errors
            }
          }}
          className="flex-1 flex items-center gap-[2px] h-6 cursor-pointer focus:outline-none focus-visible:ring-1 focus-visible:ring-accent-soft/60 rounded"
        >
          {playErr ? (
            <span className="text-[10.5px] text-bad">{isAr ? "فشل التشغيل" : "Playback failed"}</span>
          ) : (
            bars.map((v, i) => {
              const active = progress > 0 && i / bars.length < progress;
              return (
                <span
                  key={i}
                  style={{ height: `${Math.max(20, Math.min(100, v))}%` }}
                  className={`w-[3px] rounded-full transition-colors ${
                    active ? "bg-violet-300" : "bg-white/30"
                  }`}
                />
              );
            })
          )}
        </div>
      </GlassHoverTip>
      <span dir="ltr" className="num text-[10px] font-mono text-secondary shrink-0">{shownTime}</span>
    </div>
  );
}

export function DmStickerBubble({ stickerId }: { stickerId: string }) {
  const { locale } = useI18n();
  const isAr = locale === "ar";
  const sticker = findDmSticker(stickerId);
  if (!sticker) {
    return <span className="text-xs text-muted">{isAr ? "[ملصق]" : "[Sticker]"}</span>;
  }
  return (
    <div
      style={{ background: sticker.accent }}
      className="anim-pop-in rounded-2xl border border-white/[0.14] px-3.5 py-2.5 flex items-center gap-2.5 shadow-sm"
    >
      <span className="text-3xl leading-none select-none">{sticker.emoji}</span>
      <div className="min-w-0">
        <div className="text-xs font-semibold text-white">
          {isAr ? (sticker.labelAr ?? sticker.label) : sticker.label}
        </div>
        <div className="text-[10px] text-secondary">
          {isAr ? (sticker.captionAr ?? sticker.caption) : sticker.caption}
        </div>
      </div>
    </div>
  );
}

export function DmLinkPreviewCard({
  text,
  onOpenUrl,
}: {
  text: string;
  onOpenUrl: (url: string) => void;
}) {
  const url = extractPreviewableUrl(text);
  const [preview, setPreview] = useState<DmLinkPreview | null>(null);

  useEffect(() => {
    if (!url) {
      setPreview(null);
      return;
    }
    let cancelled = false;
    void fetchSafeLinkPreview(url).then((res) => {
      if (!cancelled) setPreview(res);
    });
    return () => {
      cancelled = true;
    };
  }, [url]);

  if (!url || !preview) return null;

  return (
    <button
      type="button"
      onClick={() => onOpenUrl(url)}
      className="mt-1.5 w-full max-w-[260px] text-start rounded-xl border border-white/[0.12] bg-black/25 hover:bg-black/35 p-2 flex items-center gap-2.5 transition-colors cursor-pointer"
    >
      {preview.imageUrl && (
        <img
          src={preview.imageUrl}
          alt=""
          loading="lazy"
          className="h-11 w-11 rounded-lg object-cover shrink-0 bg-white/5"
        />
      )}
      <div className="min-w-0 flex-1">
        <div className="text-[9px] uppercase tracking-wider text-violet-300/90 font-semibold truncate">
          {preview.siteName}
        </div>
        <div className="text-[11px] font-medium text-white truncate">{preview.title}</div>
        {preview.description && (
          <div className="text-[10px] text-secondary line-clamp-1">{preview.description}</div>
        )}
      </div>
    </button>
  );
}
