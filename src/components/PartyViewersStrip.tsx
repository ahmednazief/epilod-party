import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { formatUserError } from "../lib/errors";
import { playSoundCue } from "../lib/soundEffects";
import { formatParticipantMatchBadge } from "../lib/fileMismatch";
import { toggleReadyStatus } from "../lib/playerActions";
import { isIdentityTransform } from "../lib/sourceAlignment";
import { getControllerLockState, resolveEffectiveUsername } from "../lib/syncController";
import {
  syncHostMutePeer,
  syncKickPeer,
  syncSetRoomAdmin,
  type Participant,
} from "../lib/syncplay";
import { requestConfirm } from "../store/useConfirmStore";
import { applyTimelineTransform, setSceneAlignMode } from "../lib/timelineActions";
import { usePresencePayload } from "../lib/useAnimatedPresence";
import { isLocalVoiceSpeaking } from "../lib/voiceActions";
import { useAppStore } from "../store/useAppStore";
import { useI18n } from "../i18n";
import { useNotificationStore } from "../store/useNotificationStore";
import { usePlayerStore } from "../store/usePlayerStore";
import { useSyncStore } from "../store/useSyncStore";
import { useVoiceStore } from "../store/useVoiceStore";
import {
  buildMemberMeta,
  computeMemberCardCoords,
  MemberActionMenuPortal,
  type MemberMenuCoords,
  resolveMemberAvatarStatus,
  useAvatarHopRef,
} from "./PartyLoungeShared";
import { AnimatedCollapse } from "./ui/AnimatedCollapse";
import { AppChevronIcon } from "./ui/AppIcons";
import { GlassHoverTip } from "./ui/GlassHoverTip";
import { PartyAdminIcon, PartyHostIcon, PlayerEyeIcon } from "./ui/PlayerIcons";
import { PresenceAvatar } from "./ui/PresenceAvatar";
import { resolveAvatarAccentRgb, resolvePeerAvatarId } from "./ui/ProfileAvatar";
import { VerifiedBadge } from "./ui/VerifiedBadge";

export const MAX_INLINE_VIEWERS = 4;

export const PartyViewersStrip = memo(function PartyViewersStrip() {
  const { dir, locale } = useI18n();
  const isAr = locale === "ar";
  const username = useAppStore((s) => s.username);
  const avatarId = useAppStore((s) => s.avatarId);
  const peerAvatars = useAppStore((s) => s.peerAvatars);
  const hideParticipants = useAppStore((s) => s.hideParticipants);
  const setHideParticipants = useAppStore((s) => s.setHideParticipants);
  const selectedFileName = useAppStore((s) => s.selectedFileName);

  const status = useSyncStore((s) => s.status);
  const participants = useSyncStore((s) => s.participants);
  const roomControl = useSyncStore((s) => s.roomControl);
  const timelineOffsetSecs = useSyncStore((s) => s.timelineOffsetSecs);
  const timelineScale = useSyncStore((s) => s.timelineScale);
  const timelineSegments = useSyncStore((s) => s.timelineSegments);

  const localLoaded = usePlayerStore((s) => s.loaded);
  const playerError = usePlayerStore((s) => s.playerError);
  const pushNote = useNotificationStore((s) => s.push);

  const voiceEnabled = useVoiceStore((s) => s.voiceEnabled);
  const voiceJoined = useVoiceStore((s) => s.joined);
  const voiceMuted = useVoiceStore((s) => s.muted);
  const voiceDeafened = useVoiceStore((s) => s.deafened);
  const voiceGateOpen = useVoiceStore((s) => s.localGateOpen);
  const voiceLocalSpeaking = useVoiceStore((s) => s.localSpeaking);
  const voiceSpeakingPeers = useVoiceStore((s) => s.speakingPeers);
  const voiceRoster = useVoiceStore((s) => s.roster);
  const voiceStreamStatus = useVoiceStore((s) => s.streamStatus);
  const voiceStreamError = useVoiceStore((s) => s.streamError);
  const voiceBtHfpDropped = useVoiceStore((s) => s.bluetoothHfpDropped);
  const voicePeerOverrides = useVoiceStore((s) => s.peerOverrides);

  const [viewersExpanded, setViewersExpanded] = useState(false);
  const [busyAdminUser, setBusyAdminUser] = useState<string | null>(null);
  const [openMemberUser, setOpenMemberUser] = useState<string | null>(null);
  const [memberMenuCoords, setMemberMenuCoords] = useState<MemberMenuCoords | null>(null);

  const stripRef = useRef<HTMLDivElement | null>(null);
  const memberAnchorRefs = useRef<Record<string, HTMLElement | null>>({});
  const memberMenuBoxRef = useRef<HTMLDivElement | null>(null);

  const syncConnected = status.state === "connected";
  const effectiveUsername = resolveEffectiveUsername(status, username);
  const ctrlLock = getControllerLockState(
    syncConnected,
    participants,
    effectiveUsername,
    roomControl,
  );
  const hasTimelineAlignment =
    !isIdentityTransform({ offsetSecs: timelineOffsetSecs, scale: timelineScale }) ||
    timelineSegments.length > 1;
  const scaleCalibrated = Math.abs(timelineScale - 1.0) > 0.001;
  const localHasFile = localLoaded && !playerError && Boolean(selectedFileName?.trim());

  const voiceCaptureHealthy =
    voiceStreamStatus !== "micBusy" &&
    voiceStreamStatus !== "permissionDenied" &&
    voiceStreamStatus !== "reconnecting" &&
    !voiceStreamError &&
    !voiceBtHfpDropped;

  const localSpeaking = isLocalVoiceSpeaking({
    joined: voiceJoined,
    muted: voiceMuted,
    deafened: voiceDeafened,
    localGateOpen: voiceGateOpen,
    localSpeaking: voiceLocalSpeaking,
    streamStatus: voiceStreamStatus,
    streamError: voiceStreamError,
    bluetoothHfpDropped: voiceBtHfpDropped,
  });

  const getMemberMeta = (p: Participant) =>
    buildMemberMeta({
      participant: p,
      effectiveUsername,
      ctrlLock,
      syncConnected,
      localLoaded,
      scaleCalibrated,
      hasTimelineAlignment,
      voiceEnabled,
      voiceJoined,
      voiceMuted,
      voiceDeafened,
      voiceCaptureHealthy,
      localSpeaking,
      voiceRoster,
      voiceSpeakingPeers,
      voicePeerOverrides,
    });

  const memberEntries = participants.map((p) => ({
    participant: p,
    meta: getMemberMeta(p),
  }));
  const watchingOnlyMembers = memberEntries.filter((m) => !m.meta.peerInVoice);

  useEffect(() => {
    if (watchingOnlyMembers.length <= MAX_INLINE_VIEWERS && viewersExpanded) {
      setViewersExpanded(false);
    }
  }, [watchingOnlyMembers.length, viewersExpanded]);

  const toggleMemberMenu = useCallback((peerKey: string) => {
    setOpenMemberUser((cur) => (cur === peerKey ? null : peerKey));
  }, []);

  useLayoutEffect(() => {
    if (!openMemberUser) {
      setMemberMenuCoords(null);
      return;
    }

    const updatePosition = () => {
      const anchor = memberAnchorRefs.current[openMemberUser];
      if (!anchor) {
        setOpenMemberUser(null);
        return;
      }
      setMemberMenuCoords(computeMemberCardCoords(openMemberUser, anchor, stripRef.current));
    };

    const onScroll = (e: Event) => {
      if (
        memberMenuBoxRef.current &&
        e.target instanceof Node &&
        memberMenuBoxRef.current.contains(e.target)
      ) {
        return;
      }
      setOpenMemberUser(null);
    };

    updatePosition();
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [openMemberUser, viewersExpanded]);

  useEffect(() => {
    if (!openMemberUser) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      const clickedAnyAnchor = Object.values(memberAnchorRefs.current).some(
        (el) => Boolean(el && el.contains(target)),
      );
      if (
        memberMenuBoxRef.current &&
        !memberMenuBoxRef.current.contains(target) &&
        !clickedAnyAnchor
      ) {
        setOpenMemberUser(null);
      }
    };
    window.addEventListener("mousedown", onMouseDown);
    return () => {
      window.removeEventListener("mousedown", onMouseDown);
    };
  }, [openMemberUser]);

  useEffect(() => {
    if (!openMemberUser && !viewersExpanded) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      if (openMemberUser) {
        setOpenMemberUser(null);
      } else if (viewersExpanded) {
        setViewersExpanded(false);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [openMemberUser, viewersExpanded]);

  const handleTogglePeerAdmin = async (peerUsername: string, grant: boolean) => {
    setBusyAdminUser(peerUsername);
    try {
      await syncSetRoomAdmin(peerUsername, grant);
      pushNote(
        "info",
        grant
          ? isAr
            ? `أصبح ${peerUsername} مشرفاً للغرفة`
            : `${peerUsername} is now a room admin`
          : isAr
            ? `تمت إزالة صلاحية الإشراف من ${peerUsername}`
            : `Removed admin from ${peerUsername}`,
      );
    } catch (err) {
      pushNote("error", formatUserError(err, isAr ? "تعذّر تحديث مشرف الغرفة." : "Could not update room admin."));
    } finally {
      setBusyAdminUser((prev) => (prev === peerUsername ? null : prev));
    }
  };

  const activeMenuParticipant = openMemberUser
    ? participants.find((p) => p.username.trim().toLowerCase() === openMemberUser) ?? null
    : null;
  const activeMenuPayload = usePresencePayload(
    activeMenuParticipant && memberMenuCoords && memberMenuCoords.peerKey === openMemberUser
      ? { participant: activeMenuParticipant, coords: memberMenuCoords }
      : null,
    190,
  );

  const visible = syncConnected && (hideParticipants || watchingOnlyMembers.length > 0);
  const inlineViewers = watchingOnlyMembers.slice(0, MAX_INLINE_VIEWERS);
  const extraCount = Math.max(0, watchingOnlyMembers.length - inlineViewers.length);
  const readyCount = participants.filter((p) => p.isReady).length;
  const notReadyCount = Math.max(0, participants.length - readyCount);

  return (
    <div ref={stripRef} dir={dir} className="px-4 shrink-0">
      <AnimatedCollapse
        open={visible}
        durationMs={240}
        variant="liquid"
        className="-mx-1"
        innerClassName="px-1 pt-1 pb-2"
      >
        {hideParticipants ? (
          <button
            type="button"
            onClick={() => setHideParticipants(false)}
            className="ep-menu-row ep-press w-full px-2 py-1 rounded-xl flex items-center justify-between gap-2 text-start text-[11px] text-secondary hover:text-white cursor-pointer"
          >
            <span className="inline-flex items-center gap-1.5">
              <PlayerEyeIcon hidden size={13} />
              <span>{isAr ? "أيقونات الأعضاء مخفية" : "Profile icons hidden"}</span>
            </span>
            <span className="font-medium text-accent-soft">{isAr ? "إظهار" : "Show"}</span>
          </button>
        ) : (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2 min-h-[34px]">
              <div className="flex items-center gap-2 min-w-0 flex-nowrap py-1 px-1 -my-1 -mx-1">
                {inlineViewers.map(({ participant: p, meta }) => (
                  <ViewerCircleItem
                    key={p.username}
                    participant={p}
                    meta={meta}
                    localHasFile={localHasFile}
                    hasTimelineAlignment={hasTimelineAlignment}
                    scaleCalibrated={scaleCalibrated}
                    voiceCaptureHealthy={voiceCaptureHealthy}
                    effectiveUsername={effectiveUsername}
                    avatarId={avatarId}
                    peerAvatars={peerAvatars}
                    isMenuOpen={
                      memberMenuCoords?.peerKey === meta.peerKey && openMemberUser === meta.peerKey
                    }
                    setAnchorEl={(el) => {
                      memberAnchorRefs.current[meta.peerKey] = el;
                    }}
                    onToggleMenu={() => toggleMemberMenu(meta.peerKey)}
                  />
                ))}

                {extraCount > 0 && (
                  <GlassHoverTip
                    label={viewersExpanded ? (isAr ? "عرض أقل" : "Show less") : (isAr ? `${watchingOnlyMembers.length} يشاهدون` : `${watchingOnlyMembers.length} watching`)}
                  >
                    <button
                      type="button"
                      aria-expanded={viewersExpanded}
                      aria-label={
                        viewersExpanded
                          ? isAr
                            ? "طي المشاهدين"
                            : "Collapse viewers"
                          : isAr
                            ? `عرض ${extraCount} مشاهدين إضافيين`
                            : `Show ${extraCount} more viewers`
                      }
                      onClick={() => setViewersExpanded((v) => !v)}
                      className="ep-bar-pill ep-press h-7 min-w-7 px-2 rounded-full inline-flex items-center justify-center text-[11px] font-semibold text-secondary hover:text-white num cursor-pointer shrink-0"
                    >
                      {viewersExpanded ? (
                        <AppChevronIcon direction="up" size={11} />
                      ) : (
                        `+${extraCount}`
                      )}
                    </button>
                  </GlassHoverTip>
                )}
              </div>

              {participants.length === 1 && !voiceJoined ? (
                <span className="text-[11px] text-muted truncate">
                  {isAr ? "بانتظار الأصدقاء…" : "Waiting for friends…"}
                </span>
              ) : notReadyCount > 0 ? (
                <span className="text-[10.5px] font-medium text-warn num shrink-0">
                  {isAr ? `${readyCount}/${participants.length} جاهز` : `${readyCount}/${participants.length} ready`}
                </span>
              ) : (
                <span className="text-[10.5px] font-medium text-muted/80 shrink-0">
                  {isAr ? "يشاهدون" : "Watching"}
                </span>
              )}
            </div>

            <AnimatedCollapse
              open={viewersExpanded && watchingOnlyMembers.length > MAX_INLINE_VIEWERS}
              durationMs={240}
              variant="liquid"
            >
              <div className="ep-menu-scroll max-h-[144px] overflow-y-auto overflow-x-hidden flex flex-wrap items-center gap-2 pt-0.5 pb-1 pe-0.5">
                {watchingOnlyMembers.slice(MAX_INLINE_VIEWERS).map(({ participant: p, meta }, idx) => (
                  <div
                    key={p.username}
                    style={{ animationDelay: `${Math.min(idx, 8) * 28}ms` }}
                    className="ep-voice-avatar-pop"
                  >
                    <ViewerCircleItem
                      participant={p}
                      meta={meta}
                      localHasFile={localHasFile}
                      hasTimelineAlignment={hasTimelineAlignment}
                      scaleCalibrated={scaleCalibrated}
                      voiceCaptureHealthy={voiceCaptureHealthy}
                      effectiveUsername={effectiveUsername}
                      avatarId={avatarId}
                      peerAvatars={peerAvatars}
                      isMenuOpen={
                        memberMenuCoords?.peerKey === meta.peerKey && openMemberUser === meta.peerKey
                      }
                      setAnchorEl={(el) => {
                        memberAnchorRefs.current[meta.peerKey] = el;
                      }}
                      onToggleMenu={() => toggleMemberMenu(meta.peerKey)}
                    />
                  </div>
                ))}
              </div>
            </AnimatedCollapse>
          </div>
        )}
      </AnimatedCollapse>

      {activeMenuPayload.mounted && activeMenuPayload.value && (
        <MemberActionMenuPortal
          menuBoxRef={memberMenuBoxRef}
          menuPeer={activeMenuPayload.value.participant}
          menuMeta={getMemberMeta(activeMenuPayload.value.participant)}
          coords={activeMenuPayload.value.coords}
          exiting={activeMenuPayload.exiting}
          effectiveUsername={effectiveUsername}
          avatarId={avatarId}
          peerAvatars={peerAvatars}
          voiceEnabled={voiceEnabled}
          busyAdminUser={busyAdminUser}
          onTogglePeerAdmin={(u, grant) => void handleTogglePeerAdmin(u, grant)}
          onFixFps={(scale, label) => {
            void applyTimelineTransform(
              { offsetSecs: timelineOffsetSecs, scale },
              isAr
                ? `تمت مطابقة FPS (${label ?? "معاير"})`
                : `FPS matched (${label ?? "calibrated"})`,
            );
          }}
          onAlignScene={() => {
            void setSceneAlignMode(true);
          }}
          onToggleReady={toggleReadyStatus}
          onHostMutePeer={(peerUsername) => {
            void syncHostMutePeer(peerUsername)
              .then(() => {
                playSoundCue("micMuted");
                pushNote(
                  "info",
                  isAr ? `تم كتم ميكروفون ${peerUsername}.` : `Muted ${peerUsername}'s mic.`,
                );
              })
              .catch((err) => {
                pushNote(
                  "error",
                  formatUserError(err, isAr ? "تعذّر كتم المشارك." : "Could not mute participant."),
                );
              });
          }}
          onKickPeer={(peerUsername) => {
            void requestConfirm({
              title: isAr ? `إخراج ${peerUsername}؟` : `Remove ${peerUsername}?`,
              message: isAr
                ? `هل تريد إخراج ${peerUsername} من الغرفة؟`
                : `Remove ${peerUsername} from this Watch Party?`,
              confirmLabel: isAr ? "إخراج" : "Remove",
              cancelLabel: isAr ? "إلغاء" : "Cancel",
              tone: "danger",
            }).then((ok) => {
              if (!ok) return;
              void syncKickPeer(peerUsername)
                .then(() => {
                  pushNote(
                    "info",
                    isAr
                      ? `تم إخراج ${peerUsername} من الغرفة.`
                      : `Removed ${peerUsername} from the room.`,
                  );
                })
                .catch((err) => {
                  pushNote(
                    "error",
                    formatUserError(
                      err,
                      isAr ? "تعذّر إخراج المشارك." : "Could not remove participant.",
                    ),
                  );
                });
            });
          }}
          onCloseMenu={() => setOpenMemberUser(null)}
        />
      )}
    </div>
  );
});

const ViewerCircleItem = memo(function ViewerCircleItem({
  participant: p,
  meta,
  localHasFile,
  hasTimelineAlignment,
  scaleCalibrated,
  voiceCaptureHealthy,
  effectiveUsername,
  avatarId,
  peerAvatars,
  isMenuOpen,
  setAnchorEl,
  onToggleMenu,
}: {
  participant: ReturnType<typeof useSyncStore.getState>["participants"][number];
  meta: ReturnType<typeof buildMemberMeta>;
  localHasFile: boolean;
  hasTimelineAlignment: boolean;
  scaleCalibrated: boolean;
  voiceCaptureHealthy: boolean;
  effectiveUsername: string;
  avatarId: string;
  peerAvatars: Record<string, import("./ui/ProfileAvatar").AvatarId>;
  isMenuOpen: boolean;
  setAnchorEl: (el: HTMLElement | null) => void;
  onToggleMenu: () => void;
}) {
  const { locale } = useI18n();
  const isAr = locale === "ar";
  const hopRef = useAvatarHopRef(meta.peerKey, "watching");
  const badge = formatParticipantMatchBadge(p, {
    localHasFile,
    isSelf: meta.isSelf,
    aligned: hasTimelineAlignment,
    scaleCalibrated,
  });
  const avatarStatus = resolveMemberAvatarStatus({
    isSelf: meta.isSelf,
    voiceCaptureHealthy,
    inVoice: false,
    voiceMutedOrDeafened: false,
    locallyMuted: false,
    isMismatch: badge.isMismatch,
    isReady: p.isReady,
    showReadyCheck: true,
  });

  const resolvedAvatarId = resolvePeerAvatarId(
    p.username,
    effectiveUsername,
    avatarId,
    peerAvatars,
  );
  const accentRgb = resolveAvatarAccentRgb(resolvedAvatarId);
  const roleIcon = meta.isRowHost ? (
    <PartyHostIcon size={11.5} className="shrink-0" />
  ) : meta.isRowAdmin ? (
    <PartyAdminIcon size={11} className="shrink-0" />
  ) : undefined;

  return (
    <GlassHoverTip
      placement="top"
      label={meta.isSelf ? (isAr ? `${p.username} (أنت)` : `${p.username} (you)`) : p.username}
      badge={
        <>
          <VerifiedBadge username={p.username} size="xs" disableTooltip className="-ms-0.5" />
          {roleIcon}
        </>
      }
      tintRgb={accentRgb}
      delayMs={65}
      disabled={isMenuOpen}
    >
      <button
        ref={setAnchorEl}
        type="button"
        aria-label={meta.isSelf ? (isAr ? `${p.username} (أنت)` : `${p.username} (you)`) : p.username}
        onClick={(e) => {
          e.stopPropagation();
          onToggleMenu();
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onToggleMenu();
        }}
        className="ep-press relative rounded-full inline-flex items-center justify-center cursor-pointer"
      >
        <span ref={hopRef} className="inline-flex">
          <PresenceAvatar
            avatarId={resolvedAvatarId}
            size={32}
            speaking={false}
            status={avatarStatus}
            className="ep-voice-avatar-pop"
            avatarClassName="ring-1 ring-white/[0.10]"
          />
        </span>
      </button>
    </GlassHoverTip>
  );
});
