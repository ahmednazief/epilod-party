import { useCallback, useEffect, useState } from "react";
import {
  STREAM_REQUEST_AUTO_JOIN_MS,
  useStreamStore,
} from "../store/useStreamStore";

export interface StreamRequestUiState {
  requestPending: boolean;
  cooldownSecs: number;
  disabled: boolean;
  cancelPending: () => void;
}

/**
 * Shared client-side pending & cooldown state for all "Request Stream" buttons.
 * Runs zero timers when idle; ticks once per second only during the 30s cooldown.
 */
export function useStreamRequestState(): StreamRequestUiState {
  const autoJoinRequestedAtMs = useStreamStore((s) => s.autoJoinRequestedAtMs);
  const cooldownUntilMs = useStreamStore((s) => s.streamRequestCooldownUntilMs);
  const clearStreamRequestPending = useStreamStore((s) => s.clearStreamRequestPending);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (autoJoinRequestedAtMs === null) return;
    const remaining = STREAM_REQUEST_AUTO_JOIN_MS - (Date.now() - autoJoinRequestedAtMs);
    if (remaining <= 0) {
      clearStreamRequestPending();
      return;
    }
    const timer = window.setTimeout(() => clearStreamRequestPending(), remaining);
    return () => window.clearTimeout(timer);
  }, [autoJoinRequestedAtMs, clearStreamRequestPending]);

  useEffect(() => {
    if (cooldownUntilMs === null) return;
    const now = Date.now();
    setNowMs(now);
    if (cooldownUntilMs <= now) return;
    const interval = window.setInterval(() => {
      const cur = Date.now();
      setNowMs(cur);
      if (cur >= cooldownUntilMs) {
        window.clearInterval(interval);
      }
    }, 1000);
    return () => window.clearInterval(interval);
  }, [cooldownUntilMs]);

  const requestPending =
    autoJoinRequestedAtMs !== null &&
    nowMs - autoJoinRequestedAtMs < STREAM_REQUEST_AUTO_JOIN_MS;
  const cooldownSecs =
    cooldownUntilMs !== null && cooldownUntilMs > nowMs
      ? Math.max(1, Math.ceil((cooldownUntilMs - nowMs) / 1000))
      : 0;

  const cancelPending = useCallback(() => {
    clearStreamRequestPending();
  }, [clearStreamRequestPending]);

  return {
    requestPending,
    cooldownSecs,
    disabled: requestPending || cooldownSecs > 0,
    cancelPending,
  };
}
