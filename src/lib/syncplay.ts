import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { createSerialQueue } from "./asyncGuard";
import { isDesktop, safeInvoke } from "./bridge";
import type { SubtitleEncodingHint } from "./mpv";
import type { TimelineSegment, TimelineTransform } from "./sourceAlignment";

export type FileMatchStatus =
  | "matched"
  | "sameLengthDifferentEncode"
  | "durationMismatch"
  | "differentFile"
  | "noFile";

export type SourceRelation =
  | "exact"
  | "differentEncode"
  | "differentCut"
  | "fpsMismatch"
  | "differentMedia"
  | "missing";

export interface Participant {
  username: string;
  room: string;
  position: number;
  fileName?: string | null;
  fileDuration?: number | null;
  isReady: boolean;
  isController: boolean;
  isHost?: boolean;
  isAdmin?: boolean;
  fileMatch: FileMatchStatus;
  sourceRelation?: SourceRelation;
  durationDeltaSecs?: number | null;
  suggestedFpsScale?: number | null;
  suggestedFpsLabel?: string | null;
  buffering?: boolean;
  lagSecs?: number | null;
  rttMs?: number | null;
  inVoice?: boolean;
  voiceMuted?: boolean;
  voiceDeafened?: boolean;
}

export interface SyncHealthPayload {
  rttMs: number | null;
  jitterMs: number;
  offsetMs: number;
  driftSecs: number;
  seekLeadMs: number;
  endpoint: string;
  seq: number;
  reconnects: number;
}

export interface RoomControlState {
  hostControlActive: boolean;
  localIsHost: boolean;
  localIsAdmin: boolean;
  hostUsername: string | null;
  adminUsernames: string[];
  sessionElapsedMs?: number;
  locked?: boolean;
}

export type ControlNoticeKind =
  | "hostEnabled"
  | "hostReleased"
  | "adminGranted"
  | "adminRevoked"
  | "hostAbsentUnlocked"
  | "hostReconnected"
  | "guestBlocked";

export interface ControlNoticePayload {
  kind: ControlNoticeKind;
  actor?: string | null;
}

export interface RoomStatePayload {
  position: number;
  paused: boolean;
}

export type P2pTransportKind = "punching" | "directLan" | "directWan" | "fallbackSyncplay";

export interface P2pPeerStatus {
  username: string;
  transport: P2pTransportKind;
  rttMs?: number | null;
  autoAlignState: string;
  summary?: string | null;
}

export interface P2pStatusPayload {
  natMode: string;
  peers: P2pPeerStatus[];
}

export interface AutoAlignedPayload {
  offsetSecs: number;
  scale: number;
  segmentCount: number;
  confidence: number;
  summary: string;
}

export interface ReactionEventPayload {
  username: string;
  avatarId: string;
  emoji: string;
  count: number;
  via: "p2p" | "p2pRelay" | "syncplay";
}

export interface ChatMessageEventPayload {
  id: string;
  username: string;
  avatarId: string;
  text: string;
  replyToId?: string | null;
  via: "p2p" | "p2pRelay" | "syncplay";
}

export interface ChatEditEventPayload {
  targetMsgId: string;
  username: string;
  text: string;
  via: "p2p" | "p2pRelay" | "syncplay";
}

export interface ChatDeleteEventPayload {
  targetMsgId: string;
  username: string;
  via: "p2p" | "p2pRelay" | "syncplay";
}

export interface ChatReactEventPayload {
  targetMsgId: string;
  username: string;
  emoji: string;
  via: "p2p" | "p2pRelay" | "syncplay";
}

export interface ChatTypingEventPayload {
  username: string;
  isTyping: boolean;
}

export interface PeerSeekPayload {
  username: string;
  deltaSecs: number;
  positionSecs: number;
}

export interface SharedSubtitleEventPayload {
  id: string;
  sender: string;
  fileName: string;
  ext: "srt" | "vtt" | "ass" | "ssa" | string;
  lang?: string | null;
  content: string;
  sizeBytes: number;
}

export interface ShareSubtitleResultDto {
  id: string;
  fileName: string;
  sizeBytes: number;
}

export interface ChatSeenEventPayload {
  username: string;
  lastMsgId: string;
  via: "p2p" | "p2pRelay" | "syncplay";
}

export interface IntroSkipVoteEventPayload {
  segKey: string;
  username: string;
  via: "p2p" | "p2pRelay";
}

export interface ChatImageMetaEventPayload {
  id: string;
  sender: string;
  avatarId: string;
  caption?: string | null;
  spoiler: boolean;
  width: number;
  height: number;
  byteLen: number;
  replyToId?: string | null;
  via: "p2p" | "p2pRelay";
}

export interface ChatImageDataEventPayload {
  id: string;
  sender: string;
  dataB64: string;
  via: "p2p" | "p2pRelay";
}

export type SyncStatusPayload =
  | { state: "disconnected"; sessionGen?: number }
  | { state: "connecting"; endpoint: string; attempt: number; sessionGen?: number }
  | { state: "connected"; endpoint: string; tls: boolean; username: string; sessionGen?: number }
  | {
      state: "reconnecting";
      endpoint: string;
      attempt: number;
      retryInSecs: number;
      suggestBackup: boolean;
      sessionGen?: number;
    }
  | {
      state: "error";
      endpoint: string;
      message: string;
      suggestBackup: boolean;
      circuitOpen: boolean;
      sessionGen?: number;
    };

export const enqueueSyncLifecycle = createSerialQueue();

export interface SyncConnectParams {
  endpoint: string;
  username: string;
  roomCode: string;
  literalRoom?: boolean;
  password?: string | null;
  hostOnly?: boolean;
  claimEmpty?: boolean;
}

export async function syncConnect(params: SyncConnectParams): Promise<number> {
  return safeInvoke<number>("sync_connect", {
    endpoint: params.endpoint,
    username: params.username,
    roomCode: params.roomCode,
    literalRoom: params.literalRoom ?? false,
    password: params.password ?? null,
    hostOnly: params.hostOnly ?? false,
    claimEmpty: params.claimEmpty ?? false,
  });
}

export async function syncPrewarm(endpoint: string, roomCode?: string): Promise<void> {
  try {
    await safeInvoke("sync_prewarm", { endpoint, roomCode: roomCode ?? null });
  } catch {
    // Best-effort DNS/TLS/DO warm-up; ignore failures.
  }
}

export async function syncReconnect(): Promise<number> {
  return safeInvoke<number>("sync_reconnect");
}

export async function syncForceResync(): Promise<void> {
  await safeInvoke("sync_force_resync");
}

export async function syncSetRoomAdmin(username: string, grant: boolean): Promise<void> {
  await safeInvoke("sync_set_room_admin", { username, grant });
}

export async function syncSetRoomLock(locked: boolean): Promise<void> {
  await safeInvoke("sync_set_room_lock", { locked });
}

export async function syncKickPeer(username: string): Promise<void> {
  await safeInvoke("sync_kick_peer", { username });
}

export async function syncHostMutePeer(username: string): Promise<void> {
  await safeInvoke("sync_host_mute_peer", { username });
}

export async function syncPushSubDelay(params: {
  delaySecs: number;
  fileKey: string;
  subFileName: string;
  fromMagicSync?: boolean;
}): Promise<void> {
  await safeInvoke("sync_push_sub_delay", {
    delaySecs: params.delaySecs,
    fileKey: params.fileKey,
    subFileName: params.subFileName,
    fromMagicSync: Boolean(params.fromMagicSync),
  });
}

export interface RoomLockPayload {
  locked: boolean;
  by: string;
}

export interface PeerKickedPayload {
  username: string;
  by: string;
}

export interface HostMutedPayload {
  by: string;
}

export interface SubDelaySyncPayload {
  delaySecs: number;
  fileKey: string;
  subFileName: string;
  fromMagicSync: boolean;
  by: string;
  atMs: number;
}

export function onSyncRoomLock(cb: (payload: RoomLockPayload) => void): Promise<UnlistenFn> {
  return listen<RoomLockPayload>("sync://room-lock", (e) => cb(e.payload));
}

export function onSyncPeerKicked(cb: (payload: PeerKickedPayload) => void): Promise<UnlistenFn> {
  return listen<PeerKickedPayload>("sync://peer-kicked", (e) => cb(e.payload));
}

export function onSyncHostMuted(cb: (payload: HostMutedPayload) => void): Promise<UnlistenFn> {
  return listen<HostMutedPayload>("sync://host-muted", (e) => cb(e.payload));
}

export function onSyncSubDelaySync(cb: (payload: SubDelaySyncPayload) => void): Promise<UnlistenFn> {
  return listen<SubDelaySyncPayload>("sync://sub-delay-sync", (e) => cb(e.payload));
}

export async function syncDisconnect(): Promise<void> {
  await safeInvoke("sync_disconnect");
}

export async function syncSetFile(params: {
  name: string;
  path?: string | null;
  sizeBytes?: number | null;
  durationSecs: number;
  hashIdentity?: boolean;
}): Promise<void> {
  await safeInvoke("sync_set_file", {
    name: params.name,
    path: params.path ?? null,
    sizeBytes: params.sizeBytes ?? null,
    durationSecs: params.durationSecs,
    hashIdentity: params.hashIdentity ?? false,
  });
}

export async function syncSetReady(isReady: boolean, manual = true): Promise<void> {
  await safeInvoke("sync_set_ready", { isReady, manual });
}

export async function syncUserPlay(position: number): Promise<void> {
  await safeInvoke("sync_user_play", { position });
}

export async function syncUserPause(position: number): Promise<void> {
  await safeInvoke("sync_user_pause", { position });
}

export async function syncUserSeek(position: number): Promise<void> {
  await safeInvoke("sync_user_seek", { position });
}

export async function syncSetScrubbing(scrubbing: boolean): Promise<void> {
  await safeInvoke("sync_set_scrubbing", { scrubbing });
}

export async function syncSetTimelineTransform(transform: TimelineTransform): Promise<void> {
  await safeInvoke("sync_set_timeline_transform", {
    offsetSecs: transform.offsetSecs,
    scale: transform.scale,
  });
}

export async function syncNudgeTimelineOffset(deltaSecs: number): Promise<void> {
  await safeInvoke("sync_nudge_timeline_offset", { deltaSecs });
}

export async function syncSetAlignMode(enabled: boolean): Promise<void> {
  await safeInvoke("sync_set_align_mode", { enabled });
}

export async function syncAlignSceneHere(
  localPosSecs?: number | null,
): Promise<TimelineTransform> {
  return safeInvoke<TimelineTransform>("sync_align_scene_here", {
    localPosSecs: localPosSecs ?? null,
  });
}

export async function syncRunP2pAutoAlign(force = true): Promise<void> {
  await safeInvoke("sync_run_p2p_auto_align", { force });
}

export async function syncSendReaction(
  emoji: string,
  avatarId: string,
  count = 1,
): Promise<void> {
  await safeInvoke("sync_send_reaction", { emoji, avatarId, count });
}

export async function syncSendChat(
  id: string,
  text: string,
  avatarId: string,
  replyToId?: string | null,
): Promise<void> {
  await safeInvoke("sync_send_chat", {
    id,
    text,
    avatarId,
    replyToId: replyToId ?? null,
  });
}

export async function syncSendChatTyping(isTyping: boolean): Promise<void> {
  await safeInvoke("sync_send_chat_typing", { isTyping });
}

export async function syncSendChatEdit(targetMsgId: string, text: string): Promise<void> {
  await safeInvoke("sync_send_chat_edit", { targetMsgId, text });
}

export async function syncSendChatDelete(targetMsgId: string): Promise<void> {
  await safeInvoke("sync_send_chat_delete", { targetMsgId });
}

export async function syncSendChatReact(targetMsgId: string, emoji: string): Promise<void> {
  await safeInvoke("sync_send_chat_react", { targetMsgId, emoji });
}

export async function syncSendChatSeen(lastMsgId: string): Promise<void> {
  await safeInvoke("sync_send_chat_seen", { lastMsgId });
}

export async function syncSendAvatarPresence(avatarId: string): Promise<void> {
  await safeInvoke("sync_send_avatar_presence", { avatarId });
}

export async function syncSendIntroSkipVote(segKey: string): Promise<void> {
  await safeInvoke("sync_send_intro_skip_vote", { segKey });
}

export async function syncSetChatImageMode(mode: "auto" | "tap" | "off"): Promise<void> {
  await safeInvoke("sync_set_chat_image_mode", { mode });
}

export async function syncSendChatImage(params: {
  id: string;
  avatarId?: string | null;
  caption?: string | null;
  spoiler: boolean;
  width: number;
  height: number;
  dataB64: string;
  replyToId?: string | null;
}): Promise<void> {
  await safeInvoke("sync_send_chat_image", {
    id: params.id,
    avatarId: params.avatarId ?? null,
    caption: params.caption ?? null,
    spoiler: params.spoiler,
    width: params.width,
    height: params.height,
    dataB64: params.dataB64,
    replyToId: params.replyToId ?? null,
  });
}

export async function syncRequestChatImage(id: string, sender: string): Promise<void> {
  await safeInvoke("sync_request_chat_image", { id, sender });
}

export async function syncShareSubtitle(params: {
  path: string;
  encodingHint?: SubtitleEncodingHint;
  displayName?: string | null;
  lang?: string | null;
}): Promise<ShareSubtitleResultDto> {
  return safeInvoke<ShareSubtitleResultDto>("sync_share_subtitle", {
    path: params.path,
    encodingHint: params.encodingHint ?? "auto",
    displayName: params.displayName ?? null,
    lang: params.lang ?? null,
  });
}

export async function applySharedSubtitle(params: {
  id: string;
  fileName: string;
  ext: string;
  content: string;
  fixRtl?: boolean;
}): Promise<string> {
  return safeInvoke<string>("apply_shared_subtitle", {
    id: params.id,
    fileName: params.fileName,
    ext: params.ext,
    content: params.content,
    fixRtl: params.fixRtl ?? true,
  });
}

function noopUnlisten(): UnlistenFn {
  return () => undefined;
}

export async function onSyncStatus(cb: (status: SyncStatusPayload) => void): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<SyncStatusPayload>("sync://status", (e) => cb(e.payload));
}

export async function onSyncRoomRerolled(
  cb: (payload: { roomCode: string; sessionGen?: number }) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<{ roomCode: string; sessionGen?: number }>("sync://room-rerolled", (e) =>
    cb(e.payload),
  );
}

export async function onSyncParticipants(cb: (list: Participant[]) => void): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<Participant[]>("sync://participants", (e) => cb(e.payload));
}

export async function onSyncError(cb: (message: string) => void): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<{ message: string }>("sync://error", (e) => cb(e.payload.message));
}

export async function onSyncServerOverride(cb: (setBy: string) => void): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<{ setBy: string }>("sync://server-override", (e) => cb(e.payload.setBy));
}

export async function onSyncPeerNotReady(
  cb: (payload: { username: string; manual: boolean }) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<{ username: string; manual: boolean }>("sync://peer-not-ready", (e) =>
    cb(e.payload),
  );
}

export async function onSyncPeerLeft(
  cb: (payload: { username: string }) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<{ username: string }>("sync://peer-left", (e) => cb(e.payload));
}

export async function onSyncTimelineTransform(
  cb: (transform: TimelineTransform) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<TimelineTransform>("sync://timeline-transform", (e) => cb(e.payload));
}

export async function onSyncRoomState(
  cb: (state: RoomStatePayload) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<RoomStatePayload>("sync://room-state", (e) => cb(e.payload));
}

export async function onSyncTimelineSegments(
  cb: (segments: TimelineSegment[]) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<TimelineSegment[]>("sync://timeline-segments", (e) => cb(e.payload));
}

export async function onSyncP2pStatus(
  cb: (status: P2pStatusPayload) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<P2pStatusPayload>("sync://p2p-status", (e) => cb(e.payload));
}

export async function onSyncAutoAligned(
  cb: (payload: AutoAlignedPayload) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<AutoAlignedPayload>("sync://auto-aligned", (e) => cb(e.payload));
}

export async function onSyncPlayBlocked(
  cb: (payload: { usernames: string[] }) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<{ usernames: string[] }>("sync://play-blocked", (e) => cb(e.payload));
}

export async function onSyncRoomControl(
  cb: (control: RoomControlState) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<RoomControlState>("sync://room-control", (e) => cb(e.payload));
}

export async function onSyncControlNotice(
  cb: (notice: ControlNoticePayload) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<ControlNoticePayload>("sync://control-notice", (e) => cb(e.payload));
}

export async function onSyncReaction(
  cb: (reaction: ReactionEventPayload) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<ReactionEventPayload>("sync://reaction", (e) => cb(e.payload));
}

export async function onSyncChat(
  cb: (message: ChatMessageEventPayload) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<ChatMessageEventPayload>("sync://chat", (e) => cb(e.payload));
}

export async function onSyncChatTyping(
  cb: (typing: ChatTypingEventPayload) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<ChatTypingEventPayload>("sync://chat-typing", (e) => cb(e.payload));
}

export async function onSyncChatEdit(
  cb: (edit: ChatEditEventPayload) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<ChatEditEventPayload>("sync://chat-edit", (e) => cb(e.payload));
}

export async function onSyncChatDelete(
  cb: (del: ChatDeleteEventPayload) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<ChatDeleteEventPayload>("sync://chat-delete", (e) => cb(e.payload));
}

export async function onSyncChatReact(
  cb: (react: ChatReactEventPayload) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<ChatReactEventPayload>("sync://chat-react", (e) => cb(e.payload));
}

export async function onSyncPeerSeek(
  cb: (payload: PeerSeekPayload) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<PeerSeekPayload>("sync://peer-seek", (e) => cb(e.payload));
}

export async function onSyncHealth(
  cb: (payload: SyncHealthPayload) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<SyncHealthPayload>("sync://health", (e) => cb(e.payload));
}

export async function onSyncSubtitleShared(
  cb: (payload: SharedSubtitleEventPayload) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<SharedSubtitleEventPayload>("sync://subtitle-shared", (e) => cb(e.payload));
}

export interface ChatDeliveryPayload {
  id: string;
  status: "delivered" | "failed";
}

export async function onChatDelivery(
  cb: (payload: ChatDeliveryPayload) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<ChatDeliveryPayload>("chat://delivery", (e) => cb(e.payload));
}

export async function onSyncChatSeen(
  cb: (payload: ChatSeenEventPayload) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<ChatSeenEventPayload>("sync://chat-seen", (e) => cb(e.payload));
}

export async function onSyncIntroSkipVote(
  cb: (payload: IntroSkipVoteEventPayload) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<IntroSkipVoteEventPayload>("sync://intro-skip-vote", (e) => cb(e.payload));
}

export async function onSyncChatImageMeta(
  cb: (payload: ChatImageMetaEventPayload) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<ChatImageMetaEventPayload>("sync://chat-image-meta", (e) => cb(e.payload));
}

export async function onSyncChatImageData(
  cb: (payload: ChatImageDataEventPayload) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<ChatImageDataEventPayload>("sync://chat-image-data", (e) => cb(e.payload));
}

export interface PeerAvatarEventPayload {
  username: string;
  avatarId: string;
}

export async function onSyncPeerAvatar(
  cb: (payload: PeerAvatarEventPayload) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<PeerAvatarEventPayload>("sync://peer-avatar", (e) => {
    if (e.payload) cb(e.payload);
  });
}

export interface PollCreateEventPayload {
  id: string;
  question: string;
  options: string[];
  ttlSecs: number;
  allowAddOptions?: boolean;
  creator: string;
}

export interface PollVoteEventPayload {
  pollId: string;
  optionIdx: number;
  username: string;
}

export interface PollAddOptionEventPayload {
  pollId: string;
  text: string;
  username: string;
}

export interface RoomNamePayload {
  username: string;
  roomName: string;
  silent?: boolean;
}

export async function syncSendRoomName(roomName: string): Promise<void> {
  await safeInvoke("sync_send_room_name", { roomName });
}

export async function onSyncRoomName(
  cb: (payload: RoomNamePayload) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<RoomNamePayload>("sync://room-name", (e) => {
    if (e.payload) cb(e.payload);
  });
}

export async function syncSendPollCreate(params: {
  id: string;
  question: string;
  options: string[];
  ttlSecs?: number;
  allowAddOptions?: boolean;
}): Promise<void> {
  await safeInvoke("sync_send_poll_create", {
    id: params.id,
    question: params.question,
    options: params.options,
    ttlSecs: params.ttlSecs ?? 30,
    allowAddOptions: Boolean(params.allowAddOptions),
  });
}

export async function syncSendPollVote(pollId: string, optionIdx: number): Promise<void> {
  await safeInvoke("sync_send_poll_vote", { pollId, optionIdx });
}

export async function syncSendPollAddOption(pollId: string, text: string): Promise<void> {
  await safeInvoke("sync_send_poll_add_option", { pollId, text });
}

export async function onSyncPollCreate(
  cb: (payload: PollCreateEventPayload) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<PollCreateEventPayload>("sync://poll-create", (e) => {
    if (e.payload) cb(e.payload);
  });
}

export async function onSyncPollVote(
  cb: (payload: PollVoteEventPayload) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<PollVoteEventPayload>("sync://poll-vote", (e) => {
    if (e.payload) cb(e.payload);
  });
}

export async function onSyncPollAddOption(
  cb: (payload: PollAddOptionEventPayload) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<PollAddOptionEventPayload>("sync://poll-add-option", (e) => {
    if (e.payload) cb(e.payload);
  });
}

export interface PartySpeedEventPayload {
  speed: number;
  username?: string;
}

export interface SpotPingEventPayload {
  username: string;
  x: number;
  y: number;
}

export interface PartyBrbEventPayload {
  username: string;
  active: boolean;
  durationSecs: number;
  countdownSecs: number;
}

export interface TimelineHighlightEventPayload {
  username: string;
  id: string;
  positionSecs: number;
  label: string;
}

export interface RoomVoiceNoteEventPayload {
  id: string;
  username: string;
  avatarId: string;
  durationMs: number;
  dataB64: string;
  waveform: number[];
}

export async function syncSetPartySpeed(speed: number): Promise<void> {
  await safeInvoke("sync_set_party_speed", { speed });
}

export async function onSyncPartySpeed(
  cb: (payload: PartySpeedEventPayload) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<PartySpeedEventPayload>("sync://party-speed", (e) => {
    if (e.payload) cb(e.payload);
  });
}

export async function syncSendSpotPing(x: number, y: number): Promise<void> {
  await safeInvoke("sync_send_spot_ping", { x, y });
}

export async function onSyncSpotPing(
  cb: (payload: SpotPingEventPayload) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<SpotPingEventPayload>("sync://spot-ping", (e) => {
    if (e.payload) cb(e.payload);
  });
}

export async function syncSendPartyBrb(params: {
  active: boolean;
  durationSecs: number;
  countdownSecs?: number;
}): Promise<void> {
  await safeInvoke("sync_send_party_brb", {
    active: params.active,
    durationSecs: params.durationSecs,
    countdownSecs: params.countdownSecs ?? 3,
  });
}

export async function onSyncPartyBrb(
  cb: (payload: PartyBrbEventPayload) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<PartyBrbEventPayload>("sync://party-brb", (e) => {
    if (e.payload) cb(e.payload);
  });
}

export async function syncSendTimelineHighlight(params: {
  positionSecs: number;
  label: string;
  id?: string;
}): Promise<void> {
  await safeInvoke("sync_send_timeline_highlight", {
    positionSecs: params.positionSecs,
    label: params.label,
    id: params.id,
  });
}

export async function onSyncTimelineHighlight(
  cb: (payload: TimelineHighlightEventPayload) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<TimelineHighlightEventPayload>("sync://timeline-highlight", (e) => {
    if (e.payload) cb(e.payload);
  });
}

export async function syncSendRoomVoiceNote(params: {
  id: string;
  avatarId: string;
  durationMs: number;
  dataB64: string;
  waveform: number[];
}): Promise<void> {
  await safeInvoke("sync_send_room_voice_note", params);
}

export async function onSyncRoomVoiceNote(
  cb: (payload: RoomVoiceNoteEventPayload) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<RoomVoiceNoteEventPayload>("sync://room-voice-note", (e) => {
    if (e.payload) cb(e.payload);
  });
}
