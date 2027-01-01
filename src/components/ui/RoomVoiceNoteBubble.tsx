import { useEffect, useMemo, useRef, useState } from "react";
import {
  registerActiveVoiceNoteAudio,
  unregisterActiveVoiceNoteAudio,
} from "../../lib/voiceNoteUtils";
import { GlassHoverTip } from "./GlassHoverTip";
import { PlayerPauseIcon, PlayerPlayIcon } from "./PlayerIcons";
import { useI18n } from "../../i18n";

interface RoomVoiceNoteBubbleProps {
  durationMs: number;
  dataB64: string;
  waveform: number[];
  isSelf?: boolean;
}

export function RoomVoiceNoteBubble({
  durationMs,
  dataB64,
  waveform,
}: RoomVoiceNoteBubbleProps) {
  const { locale } = useI18n();
  const isAr = locale === "ar";
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const [currentSec, setCurrentSec] = useState(0);
  const [playErr, setPlayErr] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const urlRef = useRef<string | null>(null);

  const bars = useMemo(() => {
    if (waveform.length > 0) return waveform.slice(0, 28);
    return Array.from({ length: 18 }, (_, i) => 28 + ((i * 19) % 58));
  }, [waveform]);

  useEffect(() => {
    return () => {
      if (audioRef.current) {
        unregisterActiveVoiceNoteAudio(audioRef.current);
        audioRef.current.pause();
        audioRef.current = null;
      }
      if (urlRef.current) {
        URL.revokeObjectURL(urlRef.current);
        urlRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!playing) return;
    let rafId = 0;
    const fallbackDurSec = Math.max(0.5, (durationMs || 3000) / 1000);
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
  }, [playing, durationMs]);

  const ensureAudio = (): HTMLAudioElement | null => {
    if (audioRef.current) return audioRef.current;
    try {
      const bin = atob(dataB64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) {
        bytes[i] = bin.charCodeAt(i);
      }
      const blob = new Blob([bytes], { type: "audio/webm" });
      const url = URL.createObjectURL(blob);
      urlRef.current = url;
      const audio = new Audio(url);
      const fallbackDurSec = Math.max(0.5, (durationMs || 3000) / 1000);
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
      audio.ontimeupdate = () => {
        const dur =
          Number.isFinite(audio.duration) && audio.duration > 0
            ? audio.duration
            : fallbackDurSec;
        setProgress(Math.min(1, audio.currentTime / dur));
        setCurrentSec(audio.currentTime);
      };
      audioRef.current = audio;
      return audio;
    } catch {
      setPlayErr(true);
      return null;
    }
  };

  const togglePlay = () => {
    setPlayErr(false);
    const audio = ensureAudio();
    if (!audio) return;
    if (playing) {
      audio.pause();
      unregisterActiveVoiceNoteAudio(audio);
      setPlaying(false);
      return;
    }
    registerActiveVoiceNoteAudio(audio, () => setPlaying(false));
    setPlaying(true);
    void audio.play().catch(() => {
      unregisterActiveVoiceNoteAudio(audio);
      setPlaying(false);
      setPlayErr(true);
    });
  };

  const handleSeek = (e: React.MouseEvent<HTMLDivElement>) => {
    const audio = ensureAudio();
    if (!audio) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const dur =
      Number.isFinite(audio.duration) && audio.duration > 0
        ? audio.duration
        : Math.max(0.5, (durationMs || 3000) / 1000);
    try {
      audio.currentTime = ratio * dur;
      setProgress(ratio);
      setCurrentSec(ratio * dur);
    } catch {
      // Ignore seek errors on unbuffered streams
    }
  };

  const secs = Math.max(1, Math.round(durationMs / 1000));
  const durationLabel = `${Math.floor(secs / 60)}:${(secs % 60).toString().padStart(2, "0")}`;
  const elapsedSecs = Math.min(secs, Math.floor(currentSec));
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
        className="ep-press flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-white/18 text-white hover:bg-white/28 cursor-pointer"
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
          aria-label={isAr ? "تقديم أو ترجيع الرسالة الصوتية" : "Seek voice note"}
          aria-valuemin={0}
          aria-valuemax={secs}
          aria-valuenow={elapsedSecs}
          onClick={handleSeek}
          className="flex flex-1 items-center gap-[2px] h-6 cursor-pointer"
        >
          {playErr ? (
            <span className="text-[10.5px] text-rose-300">
              {isAr ? "فشل التشغيل" : "Playback failed"}
            </span>
          ) : (
            bars.map((v, idx) => {
              const active = progress > 0 && idx / bars.length < progress;
              return (
                <span
                  key={idx}
                  className={`w-[3px] rounded-full transition-colors ${
                    active ? "bg-white" : "bg-white/35"
                  }`}
                  style={{ height: `${Math.max(20, Math.min(100, v))}%` }}
                />
              );
            })
          )}
        </div>
      </GlassHoverTip>
      <span dir="ltr" className="num text-[10px] font-mono text-white/75 shrink-0">
        {shownTime}
      </span>
    </div>
  );
}
