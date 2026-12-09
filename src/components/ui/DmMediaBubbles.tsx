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
  AppPhotoExpiredIcon,
  AppSpoilerBlurIcon,
  AppVoiceNoteMicIcon,
} from "./AppIcons";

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
  const { dataUrl, expired, loading } = useResolvedDmMediaUrl(mediaMeta);
  const [revealed, setRevealed] = useState(!mediaMeta.spoiler);
  const [saving, setSaving] = useState(false);

  if (loading) {
    return (
      <div className="w-48 h-32 rounded-xl bg-white/[0.06] animate-pulse flex items-center justify-center text-[11px] text-muted">
        Loading photo...
      </div>
    );
  }

  if (expired || !dataUrl) {
    return (
      <div className="w-52 rounded-xl border border-white/[0.1] bg-white/[0.04] px-3 py-2.5 flex items-center gap-2 text-[11px] text-muted">
        <AppPhotoExpiredIcon size={15} className="shrink-0 opacity-75" />
        <span>Photo expired to save space</span>
      </div>
    );
  }

  const handleSave = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (saving) return;
    setSaving(true);
    try {
      await saveChatImageToDisk(dataUrl, mediaMeta.mime || "image/webp");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="relative group/img max-w-[240px] rounded-xl overflow-hidden border border-white/[0.12] bg-black/40">
      <img
        src={dataUrl}
        alt="Shared photo"
        loading="lazy"
        onClick={() => {
          if (!revealed) {
            setRevealed(true);
            return;
          }
          onOpenLightbox?.(dataUrl);
        }}
        className={`max-h-[240px] w-full object-cover cursor-pointer transition-all duration-300 ${
          !revealed ? "blur-xl scale-105 brightness-75" : "hover:brightness-105"
        }`}
      />
      {!revealed && (
        <button
          type="button"
          onClick={() => setRevealed(true)}
          className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-black/35 text-white text-[11px] font-medium cursor-pointer"
        >
          <AppSpoilerBlurIcon size={18} />
          <span>Spoiler · Click to reveal</span>
        </button>
      )}
      {revealed && (
        <button
          type="button"
          onClick={handleSave}
          disabled={saving}
          title="Save photo to PC"
          className="ep-press absolute bottom-1.5 right-1.5 h-6 px-2 rounded-lg bg-black/75 border border-white/15 text-[10px] font-medium text-white opacity-0 group-hover/img:opacity-100 transition-opacity cursor-pointer"
        >
          {saving ? "Saving..." : "Save"}
        </button>
      )}
    </div>
  );
}

export function DmVoiceNoteBubble({ mediaMeta }: { mediaMeta: DmMediaMeta }) {
  const { dataUrl, expired, loading } = useResolvedDmMediaUrl(mediaMeta);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);

  useEffect(() => {
    return () => {
      audioRef.current?.pause();
    };
  }, []);

  if (loading) {
    return (
      <div className="w-44 h-9 rounded-xl bg-white/[0.06] animate-pulse flex items-center px-3 text-[11px] text-muted">
        Loading voice...
      </div>
    );
  }

  if (expired || !dataUrl) {
    return (
      <div className="w-48 rounded-xl border border-white/[0.1] bg-white/[0.04] px-3 py-2 flex items-center gap-2 text-[11px] text-muted">
        <AppVoiceNoteMicIcon size={14} className="shrink-0 opacity-70" />
        <span>Voice note expired</span>
      </div>
    );
  }

  const togglePlay = () => {
    if (!audioRef.current) {
      const audio = new Audio(dataUrl);
      audioRef.current = audio;
      audio.ontimeupdate = () => {
        if (audio.duration > 0) {
          setProgress(Math.min(1, audio.currentTime / audio.duration));
        }
      };
      audio.onended = () => {
        setPlaying(false);
        setProgress(0);
      };
    }
    if (playing) {
      audioRef.current.pause();
      setPlaying(false);
    } else {
      void audioRef.current.play();
      setPlaying(true);
    }
  };

  const bars = mediaMeta.waveform && mediaMeta.waveform.length > 0
    ? mediaMeta.waveform
    : [22, 48, 72, 38, 86, 54, 66, 30, 74, 44, 62, 28];
  const sec = Math.max(1, Math.round((mediaMeta.durationMs || 3000) / 1000));

  return (
    <div className="flex items-center gap-2.5 min-w-[180px] max-w-[230px] py-0.5">
      <button
        type="button"
        onClick={togglePlay}
        aria-label={playing ? "Pause voice note" : "Play voice note"}
        className="ep-press h-7 w-7 rounded-full bg-white/[0.14] hover:bg-white/[0.22] flex items-center justify-center text-[11px] text-white shrink-0 cursor-pointer"
      >
        {playing ? "❚❚" : "▶"}
      </button>
      <div className="flex-1 flex items-center gap-[2px] h-6">
        {bars.map((v, i) => {
          const active = i / bars.length <= progress;
          return (
            <span
              key={i}
              style={{ height: `${Math.max(20, Math.min(100, v))}%` }}
              className={`w-[3px] rounded-full transition-colors ${
                active ? "bg-violet-300" : "bg-white/30"
              }`}
            />
          );
        })}
      </div>
      <span className="text-[10px] font-mono text-secondary shrink-0">0:{sec.toString().padStart(2, "0")}</span>
    </div>
  );
}

export function DmStickerBubble({ stickerId }: { stickerId: string }) {
  const sticker = findDmSticker(stickerId);
  if (!sticker) {
    return <span className="text-xs text-muted">[Sticker]</span>;
  }
  return (
    <div
      style={{ background: sticker.accent }}
      className="anim-pop-in rounded-2xl border border-white/[0.14] px-3.5 py-2.5 flex items-center gap-2.5 shadow-sm"
    >
      <span className="text-3xl leading-none select-none">{sticker.emoji}</span>
      <div className="min-w-0">
        <div className="text-xs font-semibold text-white">{sticker.label}</div>
        <div className="text-[10px] text-secondary">{sticker.caption}</div>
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
      className="mt-1.5 w-full max-w-[260px] text-left rounded-xl border border-white/[0.12] bg-black/25 hover:bg-black/35 p-2 flex items-center gap-2.5 transition-colors cursor-pointer"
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
