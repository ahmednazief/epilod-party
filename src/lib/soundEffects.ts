import { resolveEffectiveUsername } from "./syncController";
import type { Participant, SyncStatusPayload } from "./syncplay";
import { shouldPlaySoundCueWithPrefs } from "./notificationPrefs";
import { useAppStore } from "../store/useAppStore";
import { useNotificationPrefsStore } from "../store/useNotificationPrefsStore";

export type SoundCue =
  | "roomConnected"
  | "peerJoined"
  | "peerLeft"
  | "peerReady"
  | "allReady"
  | "codeCopied"
  | "reactionPop"
  | "loungeOpen"
  | "loungeClose"
  | "chatMessage"
  | "voiceJoined"
  | "voiceLeft"
  | "peerVoiceJoined"
  | "peerVoiceLeft"
  | "micMuted"
  | "micUnmuted"
  | "voiceDeafened"
  | "voiceUndeafened"
  | "resyncSnap"
  | "ratingSubmitted"
  | "episodeChanged"
  | "inviteReceived"
  | "inviteSent"
  | "inviteAccepted"
  | "dmReceived"
  | "dmInThreadSoftPop"
  | "dmSent"
  | "dmReactionPop"
  | "dmEditConfirm"
  | "dmDeleteUndo"
  | "dmImageSnap"
  | "dmVoiceRecStart"
  | "dmVoiceRecStop"
  | "knockReceived"
  | "friendAccepted"
  | "friendRequest"
  | "friendRequestSent"
  | "friendDeclined"
  | "friendOnlineChime"
  | "pillHoverTick"
  | "tabSlide"
  | "callRingIncoming"
  | "callConnect"
  | "callEnd"
  | "watchTogetherSend"
  | "duoHighFive"
  | "errorTone"
  | "roomLocked"
  | "roomUnlocked"
  | "subSyncPushed"
  | "miniModeSnap"
  | "streamStarted"
  | "streamStopped"
  | "streamReadyLock"
  | "streamRequestNudge"
  | "streamSeekLanded"
  | "notifyWarn"
  | "notifySuccess"
  | "notifyPrompt";

export interface PlaySoundOptions {
  /** Quiets and softens cues automatically when video is actively playing. */
  moviePlaying?: boolean;
  /** Preview toggle feedback even before React re-renders. */
  forcePreview?: boolean;
}

interface CueNote {
  freqHz: number;
  startFreqHz?: number;
  wave?: OscillatorType;
  harmonicFreqHz?: number;
  harmonicRatio?: number;
  detuneCents?: number;
  pan?: number;
  transientHz?: number;
  transientGain?: number;
  delayMs: number;
  durationMs: number;
  gain: number;
}

interface CueRecipe {
  cutoffHz: number;
  ambienceWet?: number;
  notes: readonly CueNote[];
}

const CUE_RECIPES: Record<SoundCue, CueRecipe> = {
  // Warm velvet theater ascending fifth (D4 -> A4) with D3 body & lush stereo shimmer
  roomConnected: {
    cutoffHz: 1320,
    ambienceWet: 0.2,
    notes: [
      {
        startFreqHz: 277.18,
        freqHz: 293.66,
        harmonicFreqHz: 146.83,
        harmonicRatio: 0.34,
        detuneCents: 6,
        pan: -0.14,
        delayMs: 0,
        durationMs: 190,
        gain: 0.056,
      },
      {
        startFreqHz: 415.3,
        freqHz: 440.0,
        harmonicFreqHz: 659.25,
        harmonicRatio: 0.16,
        detuneCents: 7,
        pan: 0.14,
        delayMs: 72,
        durationMs: 265,
        gain: 0.06,
      },
    ],
  },
  // Airy liquid-glass droplet dyad (E4 -> B4 + F#5 glisten)
  peerJoined: {
    cutoffHz: 1450,
    ambienceWet: 0.18,
    notes: [
      {
        startFreqHz: 311.13,
        freqHz: 329.63,
        harmonicFreqHz: 659.25,
        harmonicRatio: 0.16,
        detuneCents: 5,
        pan: -0.12,
        delayMs: 0,
        durationMs: 145,
        gain: 0.054,
      },
      {
        startFreqHz: 466.16,
        freqHz: 493.88,
        harmonicFreqHz: 739.99,
        harmonicRatio: 0.2,
        detuneCents: 7,
        pan: 0.14,
        delayMs: 64,
        durationMs: 235,
        gain: 0.06,
      },
    ],
  },
  // Muted warm descending breath (A4 -> E4)
  peerLeft: {
    cutoffHz: 860,
    ambienceWet: 0.12,
    notes: [
      {
        startFreqHz: 452.0,
        freqHz: 440.0,
        pan: 0.08,
        delayMs: 0,
        durationMs: 125,
        gain: 0.038,
      },
      {
        startFreqHz: 349.23,
        freqHz: 329.63,
        detuneCents: 4,
        pan: -0.08,
        delayMs: 58,
        durationMs: 185,
        gain: 0.036,
      },
    ],
  },
  // Micro crystal tactile tick (F#4 -> A4)
  peerReady: {
    cutoffHz: 1320,
    notes: [
      {
        freqHz: 369.99,
        transientHz: 1150,
        transientGain: 0.016,
        delayMs: 0,
        durationMs: 75,
        gain: 0.04,
      },
      {
        startFreqHz: 415.3,
        freqHz: 440.0,
        harmonicFreqHz: 880.0,
        harmonicRatio: 0.1,
        delayMs: 36,
        durationMs: 120,
        gain: 0.045,
      },
    ],
  },
  // Lush theater-lights-dimming major add9 shimmer (D4 - F#4 - A4 - E5)
  allReady: {
    cutoffHz: 1550,
    ambienceWet: 0.24,
    notes: [
      { freqHz: 293.66, detuneCents: 5, pan: -0.2, delayMs: 0, durationMs: 250, gain: 0.044 },
      { freqHz: 369.99, detuneCents: 6, pan: -0.07, delayMs: 42, durationMs: 250, gain: 0.046 },
      { freqHz: 440.0, detuneCents: 6, pan: 0.07, delayMs: 84, durationMs: 260, gain: 0.048 },
      {
        startFreqHz: 622.25,
        freqHz: 659.25,
        harmonicFreqHz: 1318.5,
        harmonicRatio: 0.12,
        detuneCents: 8,
        pan: 0.2,
        delayMs: 126,
        durationMs: 290,
        gain: 0.044,
      },
    ],
  },
  // Subtle glass tap (G4 -> D5) with crisp micro-click for code copy / OTP verify
  codeCopied: {
    cutoffHz: 1350,
    notes: [
      {
        freqHz: 392.0,
        transientHz: 1400,
        transientGain: 0.018,
        delayMs: 0,
        durationMs: 58,
        gain: 0.036,
      },
      {
        startFreqHz: 554.37,
        freqHz: 587.33,
        harmonicFreqHz: 1174.66,
        harmonicRatio: 0.1,
        delayMs: 28,
        durationMs: 100,
        gain: 0.04,
      },
    ],
  },
  // Delicate liquid-glass droplet pop (A4 + soft E5 shimmer)
  reactionPop: {
    cutoffHz: 1260,
    notes: [
      {
        startFreqHz: 369.99,
        freqHz: 440.0,
        harmonicFreqHz: 659.25,
        harmonicRatio: 0.14,
        delayMs: 0,
        durationMs: 74,
        gain: 0.028,
      },
    ],
  },
  // Whisper-soft ascending glass slide for opening Party Lounge
  loungeOpen: {
    cutoffHz: 1120,
    ambienceWet: 0.12,
    notes: [
      {
        startFreqHz: 311.13,
        freqHz: 329.63,
        pan: 0.14,
        delayMs: 0,
        durationMs: 75,
        gain: 0.02,
      },
      {
        startFreqHz: 440.0,
        freqHz: 493.88,
        harmonicFreqHz: 739.99,
        harmonicRatio: 0.1,
        pan: 0.22,
        delayMs: 34,
        durationMs: 110,
        gain: 0.022,
      },
    ],
  },
  // Whisper-soft descending glass slide for closing Party Lounge
  loungeClose: {
    cutoffHz: 940,
    ambienceWet: 0.1,
    notes: [
      {
        startFreqHz: 493.88,
        freqHz: 440.0,
        pan: 0.2,
        delayMs: 0,
        durationMs: 70,
        gain: 0.018,
      },
      {
        startFreqHz: 349.23,
        freqHz: 329.63,
        pan: 0.12,
        delayMs: 30,
        durationMs: 100,
        gain: 0.016,
      },
    ],
  },
  // Whisper-soft crystalline droplet (E4 -> B4) for incoming room chat when panel is closed
  chatMessage: {
    cutoffHz: 1180,
    ambienceWet: 0.15,
    notes: [
      {
        startFreqHz: 311.13,
        freqHz: 329.63,
        harmonicFreqHz: 493.88,
        harmonicRatio: 0.14,
        pan: 0.18,
        delayMs: 0,
        durationMs: 95,
        gain: 0.03,
      },
      {
        startFreqHz: 466.16,
        freqHz: 493.88,
        detuneCents: 5,
        pan: 0.22,
        delayMs: 42,
        durationMs: 140,
        gain: 0.026,
      },
    ],
  },
  // Signature Epilod upward voice chime (E4 -> A4 -> E5) with warm stereo bloom
  voiceJoined: {
    cutoffHz: 1500,
    ambienceWet: 0.2,
    notes: [
      {
        startFreqHz: 311.13,
        freqHz: 329.63,
        transientHz: 950,
        transientGain: 0.014,
        pan: -0.14,
        delayMs: 0,
        durationMs: 100,
        gain: 0.04,
      },
      {
        freqHz: 440.0,
        detuneCents: 6,
        pan: 0.0,
        delayMs: 46,
        durationMs: 125,
        gain: 0.044,
      },
      {
        startFreqHz: 622.25,
        freqHz: 659.25,
        harmonicFreqHz: 987.77,
        harmonicRatio: 0.16,
        detuneCents: 7,
        pan: 0.16,
        delayMs: 94,
        durationMs: 185,
        gain: 0.042,
      },
    ],
  },
  // Soft descending glass chime (C5 -> G4) on leaving voice
  voiceLeft: {
    cutoffHz: 980,
    ambienceWet: 0.14,
    notes: [
      {
        startFreqHz: 554.37,
        freqHz: 523.25,
        pan: 0.1,
        delayMs: 0,
        durationMs: 95,
        gain: 0.036,
      },
      {
        startFreqHz: 415.3,
        freqHz: 392.0,
        detuneCents: 5,
        pan: -0.1,
        delayMs: 48,
        durationMs: 150,
        gain: 0.032,
      },
    ],
  },
  // Gentle whisper chime when a friend joins voice
  peerVoiceJoined: {
    cutoffHz: 1280,
    ambienceWet: 0.14,
    notes: [
      { startFreqHz: 369.99, freqHz: 392.0, pan: -0.12, delayMs: 0, durationMs: 85, gain: 0.028 },
      {
        startFreqHz: 493.88,
        freqHz: 523.25,
        harmonicFreqHz: 783.99,
        harmonicRatio: 0.12,
        pan: 0.12,
        delayMs: 42,
        durationMs: 140,
        gain: 0.03,
      },
    ],
  },
  // Soft low droplet when a friend leaves voice
  peerVoiceLeft: {
    cutoffHz: 860,
    notes: [
      { startFreqHz: 466.16, freqHz: 440.0, delayMs: 0, durationMs: 75, gain: 0.024 },
      { startFreqHz: 349.23, freqHz: 329.63, delayMs: 38, durationMs: 120, gain: 0.022 },
    ],
  },
  // Crisp tactile mic-mute switch (D#4 -> A3 + damped click)
  micMuted: {
    cutoffHz: 920,
    notes: [
      {
        startFreqHz: 311.13,
        freqHz: 293.66,
        transientHz: 880,
        transientGain: 0.018,
        delayMs: 0,
        durationMs: 62,
        gain: 0.032,
      },
      {
        startFreqHz: 246.94,
        freqHz: 220.0,
        delayMs: 30,
        durationMs: 88,
        gain: 0.03,
      },
    ],
  },
  // Crisp tactile mic-unmute switch (B3 -> E4 + bright micro-click)
  micUnmuted: {
    cutoffHz: 1250,
    notes: [
      {
        startFreqHz: 233.08,
        freqHz: 246.94,
        transientHz: 1220,
        transientGain: 0.018,
        delayMs: 0,
        durationMs: 58,
        gain: 0.03,
      },
      {
        startFreqHz: 311.13,
        freqHz: 329.63,
        harmonicFreqHz: 659.25,
        harmonicRatio: 0.1,
        delayMs: 28,
        durationMs: 95,
        gain: 0.034,
      },
    ],
  },
  // Distinct low-pass "ears-closed" deafen signature (E4 -> E3)
  voiceDeafened: {
    cutoffHz: 620,
    notes: [
      {
        startFreqHz: 329.63,
        freqHz: 261.63,
        transientHz: 480,
        transientGain: 0.02,
        delayMs: 0,
        durationMs: 78,
        gain: 0.036,
      },
      {
        startFreqHz: 220.0,
        freqHz: 164.81,
        wave: "triangle",
        delayMs: 38,
        durationMs: 115,
        gain: 0.034,
      },
    ],
  },
  // Bright "ears-open" undeafen bloom (A3 -> E4 -> A4)
  voiceUndeafened: {
    cutoffHz: 1450,
    ambienceWet: 0.12,
    notes: [
      {
        startFreqHz: 207.65,
        freqHz: 220.0,
        transientHz: 1100,
        transientGain: 0.015,
        delayMs: 0,
        durationMs: 65,
        gain: 0.03,
      },
      {
        startFreqHz: 311.13,
        freqHz: 329.63,
        delayMs: 32,
        durationMs: 85,
        gain: 0.034,
      },
      {
        startFreqHz: 415.3,
        freqHz: 440.0,
        harmonicFreqHz: 880.0,
        harmonicRatio: 0.12,
        delayMs: 64,
        durationMs: 130,
        gain: 0.036,
      },
    ],
  },
  // Magnetic sync lock-in snap (G4 -> D5)
  resyncSnap: {
    cutoffHz: 1420,
    notes: [
      {
        startFreqHz: 349.23,
        freqHz: 392.0,
        transientHz: 1450,
        transientGain: 0.02,
        delayMs: 0,
        durationMs: 52,
        gain: 0.036,
      },
      {
        startFreqHz: 523.25,
        freqHz: 587.33,
        harmonicFreqHz: 1174.66,
        harmonicRatio: 0.12,
        delayMs: 26,
        durationMs: 105,
        gain: 0.04,
      },
    ],
  },
  // Warm rewarding shimmer on submitting episode rating (A4 -> E5)
  ratingSubmitted: {
    cutoffHz: 1480,
    ambienceWet: 0.2,
    notes: [
      {
        startFreqHz: 415.3,
        freqHz: 440.0,
        detuneCents: 5,
        pan: -0.1,
        delayMs: 0,
        durationMs: 110,
        gain: 0.036,
      },
      {
        startFreqHz: 622.25,
        freqHz: 659.25,
        harmonicFreqHz: 987.77,
        harmonicRatio: 0.15,
        detuneCents: 7,
        pan: 0.12,
        delayMs: 52,
        durationMs: 195,
        gain: 0.04,
      },
    ],
  },
  // Subtle theater chapter tap when switching episodes (A3 -> D4)
  episodeChanged: {
    cutoffHz: 1120,
    notes: [
      {
        freqHz: 220.0,
        transientHz: 760,
        transientGain: 0.016,
        delayMs: 0,
        durationMs: 60,
        gain: 0.03,
      },
      {
        startFreqHz: 277.18,
        freqHz: 293.66,
        harmonicFreqHz: 587.33,
        harmonicRatio: 0.08,
        delayMs: 30,
        durationMs: 100,
        gain: 0.034,
      },
    ],
  },
  // Warm 3-note crystal flourish when sharing Watch Together milestone card
  watchTogetherSend: {
    cutoffHz: 1750,
    ambienceWet: 0.24,
    notes: [
      {
        freqHz: 523.25,
        detuneCents: 4,
        pan: -0.14,
        delayMs: 0,
        durationMs: 95,
        gain: 0.034,
      },
      {
        freqHz: 659.25,
        detuneCents: 5,
        pan: 0.06,
        delayMs: 55,
        durationMs: 110,
        gain: 0.036,
      },
      {
        startFreqHz: 783.99,
        freqHz: 987.77,
        harmonicFreqHz: 1567.98,
        harmonicRatio: 0.14,
        detuneCents: 6,
        pan: 0.16,
        delayMs: 112,
        durationMs: 220,
        gain: 0.04,
      },
    ],
  },
  // Light playful spark tap for duo high-five animation
  duoHighFive: {
    cutoffHz: 1850,
    ambienceWet: 0.18,
    notes: [
      {
        startFreqHz: 440,
        freqHz: 587.33,
        transientHz: 1180,
        transientGain: 0.02,
        pan: -0.08,
        delayMs: 0,
        durationMs: 80,
        gain: 0.036,
      },
      {
        freqHz: 880,
        harmonicFreqHz: 1318.51,
        harmonicRatio: 0.12,
        pan: 0.1,
        delayMs: 42,
        durationMs: 150,
        gain: 0.038,
      },
    ],
  },
  // Warm crystalline invitation doorbell (F#4 -> A4 -> D5)
  inviteReceived: {
    cutoffHz: 1580,
    ambienceWet: 0.24,
    notes: [
      {
        startFreqHz: 349.23,
        freqHz: 369.99,
        harmonicFreqHz: 739.99,
        harmonicRatio: 0.14,
        pan: -0.14,
        delayMs: 0,
        durationMs: 115,
        gain: 0.044,
      },
      {
        startFreqHz: 415.3,
        freqHz: 440.0,
        detuneCents: 5,
        pan: 0.08,
        delayMs: 65,
        durationMs: 135,
        gain: 0.046,
      },
      {
        startFreqHz: 554.37,
        freqHz: 587.33,
        harmonicFreqHz: 1174.66,
        harmonicRatio: 0.16,
        detuneCents: 6,
        pan: 0.16,
        delayMs: 130,
        durationMs: 250,
        gain: 0.048,
      },
    ],
  },
  // Breezy upward confirmation chirp when an invite lands (E4 -> B4)
  inviteSent: {
    cutoffHz: 1460,
    ambienceWet: 0.16,
    notes: [
      {
        startFreqHz: 311.13,
        freqHz: 329.63,
        transientHz: 1200,
        transientGain: 0.014,
        pan: -0.08,
        delayMs: 0,
        durationMs: 65,
        gain: 0.034,
      },
      {
        startFreqHz: 466.16,
        freqHz: 493.88,
        harmonicFreqHz: 987.77,
        harmonicRatio: 0.12,
        pan: 0.12,
        delayMs: 36,
        durationMs: 135,
        gain: 0.038,
      },
    ],
  },
  // Warm ascending glass confirmation when accepting a party invite (D4 -> A4 -> D5)
  inviteAccepted: {
    cutoffHz: 1440,
    ambienceWet: 0.2,
    notes: [
      { freqHz: 293.66, pan: -0.1, delayMs: 0, durationMs: 75, gain: 0.026 },
      { freqHz: 440.0, pan: 0.04, delayMs: 42, durationMs: 95, gain: 0.03 },
      {
        freqHz: 587.33,
        harmonicFreqHz: 1174.66,
        harmonicRatio: 0.1,
        pan: 0.12,
        delayMs: 88,
        durationMs: 155,
        gain: 0.032,
      },
    ],
  },
  // Gentle glass marimba double-tap for incoming Direct Messages (G4 -> D5)
  dmReceived: {
    cutoffHz: 1420,
    ambienceWet: 0.18,
    notes: [
      {
        startFreqHz: 370.0,
        freqHz: 392.0,
        transientHz: 1120,
        transientGain: 0.012,
        pan: -0.1,
        delayMs: 0,
        durationMs: 90,
        gain: 0.036,
      },
      {
        startFreqHz: 554.37,
        freqHz: 587.33,
        harmonicFreqHz: 1174.66,
        harmonicRatio: 0.12,
        pan: 0.1,
        delayMs: 55,
        durationMs: 155,
        gain: 0.04,
      },
    ],
  },
  // Tactile airy glass click for outgoing DMs & Quick-Reply (C5)
  dmSent: {
    cutoffHz: 1180,
    notes: [
      {
        startFreqHz: 493.88,
        freqHz: 523.25,
        pan: 0.06,
        delayMs: 0,
        durationMs: 48,
        gain: 0.022,
      },
    ],
  },
  // Ultra-soft in-thread glass droplet when a peer replies while you are viewing their thread
  dmInThreadSoftPop: {
    cutoffHz: 1050,
    ambienceWet: 0.1,
    notes: [
      {
        startFreqHz: 415.3,
        freqHz: 440.0,
        pan: -0.05,
        delayMs: 0,
        durationMs: 68,
        gain: 0.017,
      },
    ],
  },
  // Crisp crystalline pop for DM reactions (E5 -> B5)
  dmReactionPop: {
    cutoffHz: 1580,
    notes: [
      { freqHz: 659.25, pan: -0.04, delayMs: 0, durationMs: 36, gain: 0.016 },
      { freqHz: 987.77, pan: 0.04, delayMs: 28, durationMs: 48, gain: 0.018 },
    ],
  },
  // Warm subtle tick confirming message edit
  dmEditConfirm: {
    cutoffHz: 1100,
    notes: [
      { startFreqHz: 392.0, freqHz: 440.0, delayMs: 0, durationMs: 52, gain: 0.018 },
    ],
  },
  // Soft descending breath for message delete / undo
  dmDeleteUndo: {
    cutoffHz: 900,
    notes: [
      { startFreqHz: 440.0, freqHz: 329.63, delayMs: 0, durationMs: 75, gain: 0.018 },
    ],
  },
  // Delicate glass camera shutter click for DM photo / frame snap
  dmImageSnap: {
    cutoffHz: 1650,
    notes: [
      { freqHz: 587.33, transientHz: 1450, transientGain: 0.014, delayMs: 0, durationMs: 42, gain: 0.02 },
    ],
  },
  // Voice note recording start (rising duo)
  dmVoiceRecStart: {
    cutoffHz: 1320,
    notes: [
      { freqHz: 392.0, delayMs: 0, durationMs: 45, gain: 0.02 },
      { freqHz: 523.25, delayMs: 42, durationMs: 65, gain: 0.022 },
    ],
  },
  // Voice note recording stop (settling note)
  dmVoiceRecStop: {
    cutoffHz: 1120,
    notes: [
      { freqHz: 440.0, delayMs: 0, durationMs: 50, gain: 0.02 },
    ],
  },
  // Airy chime when a watched friend comes online
  friendOnlineChime: {
    cutoffHz: 1400,
    ambienceWet: 0.2,
    notes: [
      { freqHz: 440.0, pan: -0.1, delayMs: 0, durationMs: 85, gain: 0.022 },
      { freqHz: 659.25, pan: 0.1, delayMs: 55, durationMs: 120, gain: 0.024 },
    ],
  },
  // Whisper-quiet tactile tick for pill hover / tab slide
  pillHoverTick: {
    cutoffHz: 950,
    notes: [
      { freqHz: 523.25, delayMs: 0, durationMs: 24, gain: 0.008 },
    ],
  },
  tabSlide: {
    cutoffHz: 1020,
    notes: [
      { startFreqHz: 349.23, freqHz: 392.0, delayMs: 0, durationMs: 36, gain: 0.011 },
    ],
  },
  // Gentle harmonic ring pulse for 1-on-1 direct voice call
  callRingIncoming: {
    cutoffHz: 1380,
    ambienceWet: 0.25,
    notes: [
      { freqHz: 440.0, harmonicFreqHz: 880.0, harmonicRatio: 0.18, pan: -0.1, delayMs: 0, durationMs: 180, gain: 0.032 },
      { freqHz: 554.37, harmonicFreqHz: 1108.73, harmonicRatio: 0.15, pan: 0.1, delayMs: 130, durationMs: 220, gain: 0.034 },
    ],
  },
  callConnect: {
    cutoffHz: 1480,
    ambienceWet: 0.2,
    notes: [
      { freqHz: 392.0, delayMs: 0, durationMs: 75, gain: 0.026 },
      { freqHz: 587.33, delayMs: 55, durationMs: 115, gain: 0.028 },
    ],
  },
  callEnd: {
    cutoffHz: 880,
    notes: [
      { startFreqHz: 440.0, freqHz: 293.66, delayMs: 0, durationMs: 120, gain: 0.024 },
    ],
  },
  // Warm double wooden-crystal knock for Ask to Join (D4 -> A4)
  knockReceived: {
    cutoffHz: 980,
    ambienceWet: 0.16,
    notes: [
      {
        freqHz: 293.66,
        transientHz: 880,
        transientGain: 0.016,
        pan: -0.08,
        delayMs: 0,
        durationMs: 65,
        gain: 0.036,
      },
      {
        freqHz: 440.0,
        transientHz: 960,
        transientGain: 0.018,
        pan: 0.08,
        delayMs: 82,
        durationMs: 85,
        gain: 0.038,
      },
    ],
  },
  // Bright ascending crystal chord when a friend request is accepted (C4 -> E4 -> G4 -> B4)
  friendAccepted: {
    cutoffHz: 1520,
    ambienceWet: 0.2,
    notes: [
      { freqHz: 261.63, pan: -0.14, delayMs: 0, durationMs: 80, gain: 0.032 },
      { freqHz: 329.63, pan: -0.05, delayMs: 45, durationMs: 95, gain: 0.034 },
      { freqHz: 392.0, pan: 0.06, delayMs: 90, durationMs: 110, gain: 0.036 },
      {
        freqHz: 493.88,
        harmonicFreqHz: 987.77,
        harmonicRatio: 0.12,
        pan: 0.14,
        delayMs: 135,
        durationMs: 175,
        gain: 0.036,
      },
    ],
  },
  // Warm triple harmonic bell for new Friend Requests (E4 -> G#4 -> B4)
  friendRequest: {
    cutoffHz: 1520,
    ambienceWet: 0.22,
    notes: [
      {
        startFreqHz: 311.13,
        freqHz: 329.63,
        pan: -0.14,
        delayMs: 0,
        durationMs: 95,
        gain: 0.038,
      },
      {
        startFreqHz: 392.0,
        freqHz: 415.3,
        pan: 0.05,
        delayMs: 55,
        durationMs: 120,
        gain: 0.04,
      },
      {
        startFreqHz: 466.16,
        freqHz: 493.88,
        harmonicFreqHz: 987.77,
        harmonicRatio: 0.14,
        pan: 0.14,
        delayMs: 110,
        durationMs: 195,
        gain: 0.042,
      },
    ],
  },
  // Gentle airy shimmer when sending a Friend Request (E4 -> B4)
  friendRequestSent: {
    cutoffHz: 1320,
    ambienceWet: 0.16,
    notes: [
      {
        startFreqHz: 311.13,
        freqHz: 329.63,
        pan: -0.08,
        delayMs: 0,
        durationMs: 70,
        gain: 0.026,
      },
      {
        startFreqHz: 466.16,
        freqHz: 493.88,
        harmonicFreqHz: 987.77,
        harmonicRatio: 0.1,
        pan: 0.1,
        delayMs: 42,
        durationMs: 135,
        gain: 0.03,
      },
    ],
  },
  // Soft muted downward glass tap when declining or dismissing a request (G4 -> D4)
  friendDeclined: {
    cutoffHz: 920,
    ambienceWet: 0.1,
    notes: [
      {
        freqHz: 392.0,
        pan: 0.06,
        delayMs: 0,
        durationMs: 48,
        gain: 0.02,
      },
      {
        freqHz: 293.66,
        pan: -0.06,
        delayMs: 34,
        durationMs: 72,
        gain: 0.018,
      },
    ],
  },
  // Soft, non-jarring low double-thud for error notifications
  errorTone: {
    cutoffHz: 560,
    notes: [
      {
        startFreqHz: 207.65,
        freqHz: 196.0,
        wave: "triangle",
        delayMs: 0,
        durationMs: 85,
        gain: 0.034,
      },
      {
        startFreqHz: 164.81,
        freqHz: 146.83,
        wave: "triangle",
        delayMs: 55,
        durationMs: 130,
        gain: 0.036,
      },
    ],
  },
  // Tactile velvet brass latch closing (E4 -> B3)
  roomLocked: {
    cutoffHz: 960,
    ambienceWet: 0.08,
    notes: [
      {
        freqHz: 329.63,
        transientHz: 980,
        transientGain: 0.014,
        delayMs: 0,
        durationMs: 70,
        gain: 0.036,
      },
      {
        startFreqHz: 261.63,
        freqHz: 246.94,
        detuneCents: -4,
        delayMs: 52,
        durationMs: 120,
        gain: 0.04,
      },
    ],
  },
  // Soft velvet latch opening (B3 -> E4)
  roomUnlocked: {
    cutoffHz: 1180,
    ambienceWet: 0.1,
    notes: [
      {
        freqHz: 246.94,
        delayMs: 0,
        durationMs: 68,
        gain: 0.032,
      },
      {
        startFreqHz: 311.13,
        freqHz: 329.63,
        harmonicFreqHz: 659.25,
        harmonicRatio: 0.12,
        delayMs: 48,
        durationMs: 135,
        gain: 0.038,
      },
    ],
  },
  // Subtle crystal chime when subtitle timing is synced across the room
  subSyncPushed: {
    cutoffHz: 1520,
    ambienceWet: 0.14,
    notes: [
      {
        freqHz: 392.0,
        pan: -0.1,
        delayMs: 0,
        durationMs: 85,
        gain: 0.034,
      },
      {
        startFreqHz: 554.37,
        freqHz: 587.33,
        harmonicFreqHz: 880.0,
        harmonicRatio: 0.14,
        pan: 0.12,
        delayMs: 54,
        durationMs: 165,
        gain: 0.038,
      },
    ],
  },
  // Airy soft glide for Mini Mode snap transition
  miniModeSnap: {
    cutoffHz: 1080,
    ambienceWet: 0.06,
    notes: [
      {
        startFreqHz: 349.23,
        freqHz: 293.66,
        delayMs: 0,
        durationMs: 90,
        gain: 0.026,
      },
    ],
  },
  // Warm velvet broadcast chime (G4 -> D5 shimmer)
  streamStarted: {
    cutoffHz: 1380,
    ambienceWet: 0.18,
    notes: [
      {
        startFreqHz: 369.99,
        freqHz: 392.0,
        harmonicFreqHz: 196.0,
        harmonicRatio: 0.28,
        pan: -0.12,
        delayMs: 0,
        durationMs: 170,
        gain: 0.044,
      },
      {
        startFreqHz: 554.37,
        freqHz: 587.33,
        harmonicFreqHz: 880.0,
        harmonicRatio: 0.12,
        pan: 0.12,
        delayMs: 65,
        durationMs: 240,
        gain: 0.042,
      },
    ],
  },
  // Soft descending release (D4 -> A3)
  streamStopped: {
    cutoffHz: 980,
    ambienceWet: 0.12,
    notes: [
      {
        startFreqHz: 311.13,
        freqHz: 293.66,
        delayMs: 0,
        durationMs: 130,
        gain: 0.032,
      },
      {
        startFreqHz: 233.08,
        freqHz: 220.0,
        delayMs: 55,
        durationMs: 170,
        gain: 0.026,
      },
    ],
  },
  // Subtle crystal lock when stream buffer hits ready threshold
  streamReadyLock: {
    cutoffHz: 1520,
    ambienceWet: 0.12,
    notes: [
      {
        startFreqHz: 493.88,
        freqHz: 523.25,
        harmonicFreqHz: 1046.5,
        harmonicRatio: 0.12,
        delayMs: 0,
        durationMs: 120,
        gain: 0.028,
      },
    ],
  },
  // Gentle tap nudge when a guest requests a stream
  streamRequestNudge: {
    cutoffHz: 1280,
    ambienceWet: 0.1,
    notes: [
      {
        startFreqHz: 415.3,
        freqHz: 440.0,
        delayMs: 0,
        durationMs: 95,
        gain: 0.03,
      },
      {
        startFreqHz: 523.25,
        freqHz: 554.37,
        delayMs: 70,
        durationMs: 135,
        gain: 0.026,
      },
    ],
  },
  // Whisper-soft landing thump after a big stream seek settles
  streamSeekLanded: {
    cutoffHz: 1120,
    ambienceWet: 0.08,
    notes: [
      {
        startFreqHz: 246.94,
        freqHz: 293.66,
        delayMs: 0,
        durationMs: 110,
        gain: 0.024,
      },
    ],
  },
  // Warm muted amber double-note for notification warnings
  notifyWarn: {
    cutoffHz: 1020,
    ambienceWet: 0.1,
    notes: [
      {
        startFreqHz: 349.23,
        freqHz: 329.63,
        pan: -0.06,
        delayMs: 0,
        durationMs: 120,
        gain: 0.032,
      },
      {
        startFreqHz: 293.66,
        freqHz: 277.18,
        pan: 0.06,
        delayMs: 68,
        durationMs: 155,
        gain: 0.026,
      },
    ],
  },
  // Delicate ascending emerald crystal chime for generic success toasts
  notifySuccess: {
    cutoffHz: 1520,
    ambienceWet: 0.14,
    notes: [
      {
        startFreqHz: 415.3,
        freqHz: 440.0,
        pan: -0.08,
        delayMs: 0,
        durationMs: 115,
        gain: 0.028,
      },
      {
        startFreqHz: 554.37,
        freqHz: 587.33,
        harmonicFreqHz: 1174.66,
        harmonicRatio: 0.12,
        pan: 0.08,
        delayMs: 56,
        durationMs: 160,
        gain: 0.026,
      },
    ],
  },
  // Whisper-soft glass air tap for actionable info prompts
  notifyPrompt: {
    cutoffHz: 1360,
    ambienceWet: 0.08,
    notes: [
      {
        startFreqHz: 493.88,
        freqHz: 523.25,
        delayMs: 0,
        durationMs: 95,
        gain: 0.022,
      },
    ],
  },
};

const PEER_REJOIN_FLAP_MS = 25_000;
const PEER_JOIN_DEDUP_MS = 25_000;
const CUE_COOLDOWN_MS = 900;

let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const Ctor =
    window.AudioContext ??
    (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedAudioCtx || sharedAudioCtx.state === "closed") {
    sharedAudioCtx = new Ctor();
  }
  return sharedAudioCtx;
}

function createAmbienceBus(ctx: AudioContext, destination: AudioNode, wetAmount: number): AudioNode {
  const dry = ctx.createGain();
  dry.gain.value = 1.0;
  dry.connect(destination);

  if (wetAmount <= 0) return dry;

  const delay = ctx.createDelay(0.25);
  delay.delayTime.value = 0.048;

  const feedback = ctx.createGain();
  feedback.gain.value = 0.22;

  const damp = ctx.createBiquadFilter();
  damp.type = "lowpass";
  damp.frequency.value = 1100;

  const wet = ctx.createGain();
  wet.gain.value = wetAmount;

  dry.connect(delay);
  delay.connect(damp);
  damp.connect(feedback);
  feedback.connect(delay);
  damp.connect(wet);
  wet.connect(destination);

  return dry;
}

function scheduleNote(
  ctx: AudioContext,
  destination: AudioNode,
  baseTime: number,
  note: CueNote,
  gainScale: number,
): void {
  const start = baseTime + note.delayMs / 1000;
  const dur = Math.max(0.05, note.durationMs / 1000);
  const peak = Math.max(0.002, note.gain * gainScale);

  const env = ctx.createGain();
  env.gain.setValueAtTime(0.0001, start);
  env.gain.exponentialRampToValueAtTime(peak, start + 0.009);
  env.gain.exponentialRampToValueAtTime(0.0001, start + dur);

  let target: AudioNode = destination;
  if (note.pan && typeof ctx.createStereoPanner === "function") {
    const panner = ctx.createStereoPanner();
    panner.pan.setValueAtTime(Math.max(-0.6, Math.min(0.6, note.pan)), start);
    panner.connect(destination);
    target = panner;
  }
  env.connect(target);

  const osc = ctx.createOscillator();
  osc.type = note.wave ?? "sine";
  if (note.startFreqHz && note.startFreqHz > 0) {
    osc.frequency.setValueAtTime(note.startFreqHz, start);
    osc.frequency.exponentialRampToValueAtTime(note.freqHz, start + Math.min(0.06, dur * 0.55));
  } else {
    osc.frequency.setValueAtTime(note.freqHz, start);
  }
  osc.connect(env);
  osc.start(start);
  osc.stop(start + dur + 0.025);

  // Optional detuned stereo/chorus twin for lush warmth
  if (note.detuneCents && note.detuneCents > 0) {
    const twinGain = ctx.createGain();
    twinGain.gain.setValueAtTime(0.3, start);
    twinGain.connect(env);

    const twin = ctx.createOscillator();
    twin.type = note.wave ?? "sine";
    twin.detune.setValueAtTime(note.detuneCents, start);
    if (note.startFreqHz && note.startFreqHz > 0) {
      twin.frequency.setValueAtTime(note.startFreqHz, start);
      twin.frequency.exponentialRampToValueAtTime(note.freqHz, start + Math.min(0.06, dur * 0.55));
    } else {
      twin.frequency.setValueAtTime(note.freqHz, start);
    }
    twin.connect(twinGain);
    twin.start(start);
    twin.stop(start + dur + 0.025);
  }

  // Optional harmonic shimmer overtone
  if (note.harmonicFreqHz && note.harmonicRatio) {
    const overtoneGain = ctx.createGain();
    overtoneGain.gain.setValueAtTime(note.harmonicRatio, start);
    overtoneGain.connect(env);

    const overtone = ctx.createOscillator();
    overtone.type = "triangle";
    overtone.frequency.setValueAtTime(note.harmonicFreqHz, start);
    overtone.connect(overtoneGain);
    overtone.start(start);
    overtone.stop(start + dur + 0.025);
  }

  // Optional tactile micro-transient click/tap
  if (note.transientHz && note.transientGain) {
    const clickEnv = ctx.createGain();
    const clickPeak = Math.max(0.001, note.transientGain * 0.65 * gainScale);
    clickEnv.gain.setValueAtTime(0.0001, start);
    clickEnv.gain.exponentialRampToValueAtTime(clickPeak, start + 0.002);
    clickEnv.gain.exponentialRampToValueAtTime(0.0001, start + 0.015);
    clickEnv.connect(target);

    const clickOsc = ctx.createOscillator();
    clickOsc.type = "triangle";
    clickOsc.frequency.setValueAtTime(note.transientHz, start);
    clickOsc.frequency.exponentialRampToValueAtTime(note.transientHz * 0.45, start + 0.014);
    clickOsc.connect(clickEnv);
    clickOsc.start(start);
    clickOsc.stop(start + 0.02);
  }
}

let lastPeerLeftSoundAtMs = 0;
let lastNonHoverCueAtMs = 0;

export function wasPeerLeftCuePlayedRecently(withinMs = 8000): boolean {
  return lastPeerLeftSoundAtMs > 0 && Date.now() - lastPeerLeftSoundAtMs < withinMs;
}

export function wasRecentSoundCuePlayed(withinMs = 650): boolean {
  return lastNonHoverCueAtMs > 0 && Date.now() - lastNonHoverCueAtMs < withinMs;
}

export function playSoundCue(cue: SoundCue, options: PlaySoundOptions = {}): void {
  if (
    !shouldPlaySoundCueWithPrefs(
      cue,
      useNotificationPrefsStore.getState().prefs,
      useAppStore.getState().soundEffectsEnabled,
      Boolean(options.forcePreview),
    )
  ) {
    return;
  }
  if (cue === "peerLeft") {
    lastPeerLeftSoundAtMs = Date.now();
  }
  if (cue !== "pillHoverTick") {
    lastNonHoverCueAtMs = Date.now();
  }

  const ctx = getAudioContext();
  if (!ctx) return;

  const recipe = CUE_RECIPES[cue];
  const moviePlaying = Boolean(options.moviePlaying);
  const gainScale = moviePlaying ? 0.45 : 0.82;
  const cutoffHz = moviePlaying ? Math.max(460, recipe.cutoffHz - 240) : recipe.cutoffHz;
  const ambienceWet = moviePlaying ? (recipe.ambienceWet ?? 0) * 0.5 : (recipe.ambienceWet ?? 0);

  const fire = () => {
    try {
      const filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.setValueAtTime(cutoffHz, ctx.currentTime);
      filter.Q.setValueAtTime(0.75, ctx.currentTime);
      filter.connect(ctx.destination);

      const bus = createAmbienceBus(ctx, filter, ambienceWet);
      const now = ctx.currentTime + 0.008;
      for (const note of recipe.notes) {
        scheduleNote(ctx, bus, now, note, gainScale);
      }
    } catch {
      // Ignore Web Audio graph failures on suspended/restricted environments
    }
  };

  if (ctx.state === "suspended") {
    void ctx.resume().then(fire).catch(() => undefined);
  } else {
    fire();
  }
}

export interface PlayRatingSoundOptions {
  moviePlaying?: boolean;
  kind?: "score" | "heart" | "cancel";
}

const RATING_SCRUB_SCALE_HZ = [
  329.63, // 1: E4
  369.99, // 2: F#4
  392.0,  // 3: G4
  440.0,  // 4: A4
  466.16, // 5: A#4
  493.88, // 6: B4
  554.37, // 7: C#5
  587.33, // 8: D5
  659.25, // 9: E5
  739.99, // 10: F#5
] as const;

let lastRatingScrubTickAtMs = 0;

/**
 * Dynamic Web Audio synthesis tailored to the rating score (1..10), heart toggle,
 * or cancellation so every action carries distinct emotional feedback.
 */
export function playRatingScoreSound(
  score: number,
  options: PlayRatingSoundOptions = {},
): void {
  if (
    !shouldPlaySoundCueWithPrefs(
      "ratingSubmitted",
      useNotificationPrefsStore.getState().prefs,
      useAppStore.getState().soundEffectsEnabled,
      false,
    )
  ) {
    return;
  }
  lastNonHoverCueAtMs = Date.now();
  const ctx = getAudioContext();
  if (!ctx) return;

  const kind = options.kind ?? "score";
  const moviePlaying = Boolean(options.moviePlaying);
  const gainScale = moviePlaying ? 0.44 : 0.82;
  const s = Number.isFinite(score) ? Math.max(0, Math.min(10, score)) : 0;

  let recipe: CueRecipe;
  if (kind === "cancel") {
    recipe = {
      cutoffHz: 920,
      ambienceWet: 0.08,
      notes: [
        { startFreqHz: 466.16, freqHz: 349.23, delayMs: 0, durationMs: 115, gain: 0.024 },
      ],
    };
  } else if (kind === "heart") {
    recipe = {
      cutoffHz: 1380,
      ambienceWet: 0.22,
      notes: [
        { freqHz: 392.0, pan: -0.08, delayMs: 0, durationMs: 105, gain: 0.03 },
        {
          freqHz: 493.88,
          harmonicFreqHz: 739.99,
          harmonicRatio: 0.14,
          pan: 0.1,
          delayMs: 56,
          durationMs: 190,
          gain: 0.034,
        },
      ],
    };
  } else if (s <= 3) {
    recipe = {
      cutoffHz: 1020,
      ambienceWet: 0.12,
      notes: [
        { freqHz: 369.99, delayMs: 0, durationMs: 100, gain: 0.026 },
        { startFreqHz: 329.63, freqHz: 311.13, delayMs: 55, durationMs: 155, gain: 0.028 },
      ],
    };
  } else if (s <= 6) {
    recipe = {
      cutoffHz: 1260,
      ambienceWet: 0.16,
      notes: [
        { freqHz: 392.0, pan: -0.08, delayMs: 0, durationMs: 95, gain: 0.03 },
        { freqHz: 440.0, pan: 0.08, delayMs: 48, durationMs: 165, gain: 0.032 },
      ],
    };
  } else if (s <= 9) {
    const lowHz = s >= 9 ? 493.88 : s >= 8 ? 466.16 : 440.0;
    const highHz = s >= 9 ? 739.99 : s >= 8 ? 698.46 : 659.25;
    recipe = {
      cutoffHz: 1520,
      ambienceWet: 0.2,
      notes: [
        { startFreqHz: lowHz * 0.96, freqHz: lowHz, pan: -0.1, delayMs: 0, durationMs: 110, gain: 0.034 },
        {
          startFreqHz: highHz * 0.96,
          freqHz: highHz,
          harmonicFreqHz: highHz * 1.5,
          harmonicRatio: 0.14,
          pan: 0.12,
          delayMs: 50,
          durationMs: 200,
          gain: 0.038,
        },
      ],
    };
  } else {
    // 10/10 Masterpiece crystalline ascending triad
    recipe = {
      cutoffHz: 1840,
      ambienceWet: 0.26,
      notes: [
        { freqHz: 523.25, pan: -0.14, delayMs: 0, durationMs: 130, gain: 0.032 },
        { freqHz: 659.25, pan: 0.02, delayMs: 48, durationMs: 170, gain: 0.034 },
        {
          freqHz: 783.99,
          harmonicFreqHz: 1046.5,
          harmonicRatio: 0.18,
          pan: 0.14,
          delayMs: 96,
          durationMs: 260,
          gain: 0.04,
        },
      ],
    };
  }

  const cutoffHz = moviePlaying ? Math.max(480, recipe.cutoffHz - 240) : recipe.cutoffHz;
  const ambienceWet = moviePlaying ? (recipe.ambienceWet ?? 0) * 0.5 : (recipe.ambienceWet ?? 0);

  const fire = () => {
    try {
      const filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.setValueAtTime(cutoffHz, ctx.currentTime);
      filter.Q.setValueAtTime(0.75, ctx.currentTime);
      filter.connect(ctx.destination);

      const bus = createAmbienceBus(ctx, filter, ambienceWet);
      const now = ctx.currentTime + 0.008;
      for (const note of recipe.notes) {
        scheduleNote(ctx, bus, now, note, gainScale);
      }
    } catch {
      // Ignore Web Audio graph failures on suspended/restricted environments
    }
  };

  if (ctx.state === "suspended") {
    void ctx.resume().then(fire).catch(() => undefined);
  } else {
    fire();
  }
}

/**
 * Whisper-quiet tactile dial tick while scrubbing across rating buttons 1..10.
 */
export function playRatingScrubTick(
  score: number,
  options: { moviePlaying?: boolean } = {},
): void {
  if (
    !shouldPlaySoundCueWithPrefs(
      "pillHoverTick",
      useNotificationPrefsStore.getState().prefs,
      useAppStore.getState().soundEffectsEnabled,
      false,
    )
  ) {
    return;
  }
  const nowMs = Date.now();
  if (nowMs - lastRatingScrubTickAtMs < 24) return;
  lastRatingScrubTickAtMs = nowMs;

  const ctx = getAudioContext();
  if (!ctx) return;

  const idx = Math.max(0, Math.min(9, Math.floor(score) - 1));
  const freqHz = RATING_SCRUB_SCALE_HZ[idx] ?? 440;
  const moviePlaying = Boolean(options.moviePlaying);
  const gainScale = moviePlaying ? 0.5 : 0.9;
  const cutoffHz = moviePlaying ? 820 : 1120;

  const fire = () => {
    try {
      const filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.setValueAtTime(cutoffHz, ctx.currentTime);
      filter.connect(ctx.destination);
      scheduleNote(
        ctx,
        filter,
        ctx.currentTime + 0.002,
        { freqHz, delayMs: 0, durationMs: 22, gain: 0.0085 },
        gainScale,
      );
    } catch {
      // ignore
    }
  };

  if (ctx.state === "suspended") {
    void ctx.resume().then(fire).catch(() => undefined);
  } else {
    fire();
  }
}

export interface PlayReactionSoundOptions {
  moviePlaying?: boolean;
  repeat?: boolean;
}

const REACTION_PENTATONIC_HZ = [
  369.99, // F#4
  440.0, // A4
  493.88, // B4
  587.33, // D5
  659.25, // E5
] as const;

const PRESET_REACTION_BASE_HZ: Record<string, number> = {
  "❤️": 440.0, // Warm A4
  "😂": 587.33, // Playful D5
  "😮": 493.88, // Bright B4
  "😱": 369.99, // Tense F#4 drop
  "😢": 329.63, // Mellow E4
  "🔥": 659.25, // Crisp E5 spark
  "👏": 523.25, // Lively pop
};

let lastReactionTapAtMs = 0;
let lastReactionRepeatAtMs = 0;

function pickReactionBaseHz(emoji: string): number {
  const mapped = PRESET_REACTION_BASE_HZ[emoji];
  if (mapped) return mapped;
  let hash = 0;
  for (let i = 0; i < emoji.length; i += 1) {
    hash = (hash * 31 + emoji.charCodeAt(i)) | 0;
  }
  return REACTION_PENTATONIC_HZ[Math.abs(hash) % REACTION_PENTATONIC_HZ.length];
}

/**
 * Synthesizes a subtle Liquid-Glass droplet pop when clicking/tapping a reaction,
 * automatically ducking during active playback and throttling hold-stream repeats.
 */
export function playReactionSoundCue(
  emoji: string,
  options: PlayReactionSoundOptions = {},
): void {
  if (
    !shouldPlaySoundCueWithPrefs(
      "reactionPop",
      useNotificationPrefsStore.getState().prefs,
      useAppStore.getState().soundEffectsEnabled,
      false,
    )
  ) {
    return;
  }

  const nowMs = Date.now();
  if (options.repeat) {
    if (nowMs - lastReactionRepeatAtMs < 145) return;
    lastReactionRepeatAtMs = nowMs;
  } else {
    if (nowMs - lastReactionTapAtMs < 28) return;
    lastReactionTapAtMs = nowMs;
    lastReactionRepeatAtMs = nowMs;
  }

  const ctx = getAudioContext();
  if (!ctx) return;

  const moviePlaying = Boolean(options.moviePlaying);
  const gainScale = (moviePlaying ? 0.55 : 1.0) * (options.repeat ? 0.42 : 1.0);
  const cutoffHz = moviePlaying ? 860 : 1150;
  const baseHz = pickReactionBaseHz(emoji);
  const organicJitter = 0.975 + Math.random() * 0.05;
  const repeatLift = options.repeat ? 1.06 : 1.0;
  const startHz = baseHz * 0.84 * organicJitter * repeatLift;
  const endHz = baseHz * 1.18 * organicJitter * repeatLift;

  const fire = () => {
    try {
      const filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.setValueAtTime(cutoffHz, ctx.currentTime);
      filter.Q.setValueAtTime(1.1, ctx.currentTime);
      filter.connect(ctx.destination);

      const start = ctx.currentTime + 0.004;
      const peak = Math.max(0.002, 0.026 * gainScale);
      const dur = options.repeat ? 0.055 : 0.072;

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, start);
      env.gain.exponentialRampToValueAtTime(peak, start + 0.007);
      env.gain.exponentialRampToValueAtTime(0.0001, start + dur);
      env.connect(filter);

      const osc = ctx.createOscillator();
      osc.type = "sine";
      osc.frequency.setValueAtTime(startHz, start);
      osc.frequency.exponentialRampToValueAtTime(endHz, start + dur * 0.72);
      osc.connect(env);
      osc.start(start);
      osc.stop(start + dur + 0.015);

      // Whisper-quiet crystal shimmer harmonic on primary clicks
      if (!options.repeat) {
        const overtoneGain = ctx.createGain();
        overtoneGain.gain.setValueAtTime(0.11, start);
        overtoneGain.connect(env);

        const overtone = ctx.createOscillator();
        overtone.type = "triangle";
        overtone.frequency.setValueAtTime(endHz * 1.5, start);
        overtone.connect(overtoneGain);
        overtone.start(start);
        overtone.stop(start + dur * 0.65);
      }
    } catch {
      // Ignore Web Audio graph failures on suspended/restricted environments
    }
  };

  if (ctx.state === "suspended") {
    void ctx.resume().then(fire).catch(() => undefined);
  } else {
    fire();
  }
}

interface TrackedPeer {
  isReady: boolean;
}

function normalizePeerKey(name: string): string {
  const clean = name.trim().toLowerCase();
  if (!clean) return "";
  return clean.replace(/(?:\s+\(\d+\)|_[2-9]|_1\d)$/, "").trim();
}

export class RoomSoundTracker {
  private wasConnected = false;
  private hasConnectedInSession = false;
  private initialRosterSeeded = false;
  private wasAllReady = false;
  private knownPeers = new Map<string, TrackedPeer>();
  private recentLeftAtMs = new Map<string, number>();
  private recentJoinedAtMs = new Map<string, number>();
  private lastCueAtMs = new Map<SoundCue, number>();

  reset(): void {
    this.wasConnected = false;
    this.hasConnectedInSession = false;
    this.initialRosterSeeded = false;
    this.wasAllReady = false;
    this.knownPeers.clear();
    this.recentLeftAtMs.clear();
    this.recentJoinedAtMs.clear();
    this.lastCueAtMs.clear();
  }

  private allowCue(cue: SoundCue, nowMs: number): boolean {
    const prev = this.lastCueAtMs.get(cue);
    if (prev !== undefined && nowMs - prev < CUE_COOLDOWN_MS) {
      return false;
    }
    this.lastCueAtMs.set(cue, nowMs);
    return true;
  }

  update(
    status: SyncStatusPayload,
    participants: readonly Participant[],
    localUsername: string,
    nowMs = Date.now(),
  ): SoundCue[] {
    const cues: SoundCue[] = [];
    const connected = status.state === "connected";

    if (!connected) {
      if (status.state === "reconnecting" || status.state === "connecting") {
        if (this.wasConnected) {
          this.wasConnected = false;
          this.initialRosterSeeded = false;
          for (const key of this.knownPeers.keys()) {
            this.recentJoinedAtMs.set(key, nowMs);
          }
        }
        return cues;
      }
      this.wasConnected = false;
      this.initialRosterSeeded = false;
      this.wasAllReady = false;
      this.knownPeers.clear();
      return cues;
    }

    if (!this.wasConnected) {
      this.wasConnected = true;
      this.initialRosterSeeded = false;
      this.wasAllReady = false;
      this.knownPeers.clear();
      if (!this.hasConnectedInSession && this.allowCue("roomConnected", nowMs)) {
        cues.push("roomConnected");
      }
      this.hasConnectedInSession = true;
    }

    const selfKey = normalizePeerKey(resolveEffectiveUsername(status, localUsername));
    const currentPeers = new Map<string, TrackedPeer>();
    for (const peer of participants) {
      const key = normalizePeerKey(peer.username);
      if (!key || key === selfKey) continue;
      currentPeers.set(key, { isReady: peer.isReady });
    }

    const allReadyNow = participants.length >= 2 && participants.every((p) => p.isReady);

    if (!this.initialRosterSeeded) {
      // Wait for either non-empty participants or explicit roster seed once connected
      if (participants.length > 0) {
        this.initialRosterSeeded = true;
        this.knownPeers = currentPeers;
        this.wasAllReady = allReadyNow;
        for (const key of currentPeers.keys()) {
          this.recentJoinedAtMs.set(key, nowMs);
        }
      }
      return cues;
    }

    // Expire old reconnect flap and join dedup markers
    for (const [key, leftAt] of this.recentLeftAtMs) {
      if (nowMs - leftAt >= PEER_REJOIN_FLAP_MS) {
        this.recentLeftAtMs.delete(key);
      }
    }
    for (const [key, joinedAt] of this.recentJoinedAtMs) {
      if (nowMs - joinedAt >= PEER_JOIN_DEDUP_MS) {
        this.recentJoinedAtMs.delete(key);
      }
    }

    let joinedDetected = false;
    let leftDetected = false;
    let peerBecameReady = false;

    for (const [key, peer] of currentPeers) {
      const prev = this.knownPeers.get(key);
      if (!prev) {
        const leftAt = this.recentLeftAtMs.get(key);
        const joinedAt = this.recentJoinedAtMs.get(key);
        if (
          (leftAt === undefined || nowMs - leftAt >= PEER_REJOIN_FLAP_MS) &&
          (joinedAt === undefined || nowMs - joinedAt >= PEER_JOIN_DEDUP_MS)
        ) {
          joinedDetected = true;
        }
        this.recentJoinedAtMs.set(key, nowMs);
        this.recentLeftAtMs.delete(key);
      } else if (!prev.isReady && peer.isReady) {
        peerBecameReady = true;
      }
    }

    for (const key of this.knownPeers.keys()) {
      if (!currentPeers.has(key)) {
        this.recentLeftAtMs.set(key, nowMs);
        leftDetected = true;
      }
    }

    this.knownPeers = currentPeers;
    const becameAllReady = allReadyNow && !this.wasAllReady;
    this.wasAllReady = allReadyNow;

    if (joinedDetected && this.allowCue("peerJoined", nowMs)) {
      cues.push("peerJoined");
    }
    if (leftDetected && this.allowCue("peerLeft", nowMs)) {
      cues.push("peerLeft");
    }
    if (becameAllReady) {
      if (this.allowCue("allReady", nowMs)) {
        cues.push("allReady");
      }
    } else if (peerBecameReady && this.allowCue("peerReady", nowMs)) {
      cues.push("peerReady");
    }

    return cues;
  }
}
