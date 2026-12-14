# Epilod Party — Complete Itemized Feature & System Inventory (`v0.4.3`)

**Audit Phase:** Phase 00 (Batch 1)  
**Baseline Commit:** `4f5b24c`  
**Source Verification:** Direct repository extraction across `src/`, `src-tauri/`, `crates/`, `server/epilod-sync/`, `src-installer/`, and `installer/`.  
**Delta vs Historical (`v0.3.3-rc.1`):** Feature Groups grew from `29` → **`36`** (+7); Tauri App Commands grew from `135` → **`162`** (+27) + **`9`** Installer Commands; Frontend Stores grew from `18` → **`21`** (+3); Durable Objects grew from `2` → **`3`** (+`SquadDO`).

---

## 1. Master Feature Groups (`FG-01` – `FG-36`)

### Category A — Identity, Accounts, OAuth & Profiles (`FG-01` – `FG-06`)
| ID | Feature Group | Components / UI | Stores / Libs | Backend / Worker | Persistence & Security Boundary |
| --- | --- | --- | --- | --- | --- |
| `FG-01` | Display Name & Profile | `HomeScreen`, `SettingsModal` | `useAppStore` | `sync_connect`, `presence_configure`, `RoomDO`/`PresenceDO` | `ep.username`; Room/Presence WS |
| `FG-02` | Preset Avatars & Custom Avatar Studio | `AvatarCustomizerStudio`, `CustomAvatarRenderer`, `ProfileAvatar`, `PresenceAvatar` | `customAvatarSchema.ts`, `avatarAccent.ts`, `useAppStore` | `sync_send_avatar_presence`, `RoomDO` (`~EP2:AV:`), `PresenceDO` | `ep.avatarId`, `ep.customAvatars` |
| `FG-03` | Cryptographic Watcher Identity & Friend Tag (`Name#1234`) | `FriendsDrawer` | `presence.ts`, `useFriendsStore` | `identity_get_or_create`, `identity_rotate_friend_tag`, `presence.rs`, `epilod-core::ed25519`, `PresenceDO` | `%APPDATA%/EpilodParty/identity.v2.dpapi`, `ep.watcherIdentity.v1`, `ep.myHandle.v1` |
| `FG-04` | **NEW (`v0.4.3`)** Google & Discord OAuth Account Linking & Cloud Vault Recovery | `SettingsModal`, `DiscordLinkPromptToast` | `oauthRecovery.ts` | `oauth_start_loopback`, `oauth_await_loopback_callback`, `oauth_open_url`, `presence_get_exportable_vault_identity`, `presence_restore_vault_identity`, Worker `/oauth/{config,exchange,sync,unlink}` | `ep.linkedAccount.v1` (stores `syncToken`!), DPAPI vault, Worker encrypted vault |
| `FG-05` | **NEW (`v0.4.3`)** Verified Watcher Badges | `VerifiedBadge`, `PartyViewersStrip`, `FriendsDrawer`, `ChatSidebar` | `verifiedUsers.ts` | `sync_send_watcher_card`, `RoomDO` (`peerWatcherIds`) | Hardcoded `VERIFIED_WATCHER_IDS` set (FE-only) |
| `FG-06` | Encrypted Local Backups & Snapshots | `SettingsModal` | `dataBackup.ts`, `backupIdentitySanitize.ts`, `backupTransactional.ts` | `backup_encrypt_envelope`, `backup_decrypt_envelope`, `storage_export_backup`, `storage_import_backup`, `storage_{create,list,read}_snapshot`, `backup_crypto.rs` | Argon2id + ChaCha20-Poly1305 `.epilodbackup`; last 3 local snapshots |

### Category B — Rooms, Social, Presence, Squads & Invitations (`FG-07` – `FG-14`)
| ID | Feature Group | Components / UI | Stores / Libs | Backend / Worker | Persistence & Security Boundary |
| --- | --- | --- | --- | --- | --- |
| `FG-07` | Create/Join/Leave Watch Party Rooms & Deep Links | `HomeScreen`, `RoomPanel`, `OtpCodeInput`, `QuickSwitcherModal` | `useAppStore`, `useSyncStore`, `roomJoinHelper.ts`, `roomSessionLogic.ts`, `inviteLinks.ts` | `sync_{connect,prewarm,reconnect,disconnect,switch_backup}`, `consume_pending_deep_link`, `RoomDO` `/ws` | RAM password or DPAPI per-recent-room; `RoomDO` SQLite |
| `FG-08` | Participants, Late Joiners & Network Recovery | `RoomPanel`, `PartyViewersStrip`, `PartyLoungeShared`, `ChatVoiceStrip`, `StatusDot` | `useSyncStore`, `syncController.ts`, `networkRecovery.ts` | `cloud_sync/mod.rs`, `syncplay/mod.rs`, `RoomDO` | Transient WS state + 65s retained DO state |
| `FG-09` | Host/Admin Authority & Ready Gate | `RoomPanel`, `PartyVoiceStage`, `TransportBar` | `syncReady.ts`, `useAppStore`, `useSyncStore` | `sync_set_room_admin`, `sync_set_ready`, `epilod-core::room_control`, `RoomDO` (`setAdmin`, `releaseHost`, `ready`) | `hostToken` (SHA-256 hash in `RoomDO`), 60s reconnect grace |
| `FG-10` | Recent/Pinned Rooms & Live Occupancy Peek | `HomeScreen` | `useRecentRoomsStore`, `localLibrary.ts` | `probe_pinned_rooms`, `get_room_watch_targets`, `dpapi_{protect,unprotect}_secret`, Worker `/peek`, `/watch` | `localStorage` + DPAPI password blobs |
| `FG-11` | Friends Graph, Requests, Blocklist, Close Friends & Presence Privacy | `FriendsDrawer`, `FriendProfileCardModal`, `TopFriendsPill`, `StagePresencePopups` | `useFriendsStore`, `useRecentWatchersStore`, `presence.ts` | `presence_{configure,reconnect,set_state,peek,rpc,send_ephemeral}`, `PresenceDO` `/presence`, `/presence-peek` | `ep.friendsCache.v1`, `ep.friendsCacheOwner.v1`, `ep.friendPrefs.v1`, `ep.presencePrivacy.v1`, `PresenceDO` SQLite |
| `FG-12` | Party Invites & Native Windows Toasts | `InviteFriendsPopover`, `PartyInviteToast`, `DesktopToastWindow` | `inviteDisplay.ts`, `useNotificationStore` | `presence_send_invite`, `win_toast_{ready,click,dismiss}`, `win_toast.rs`, `PresenceDO` | `ep.mutePartyInvites`, `PresenceDO` `offline_inbox` |
| `FG-13` | **NEW (`v0.4.3`)** Watch Squads (`SquadDO`) | `WatchSquadsModal` | `useSquadsStore` | Worker `/squad` → `SquadDO` (`create`, `join`, `leave`, `send`) | `ep.watchSquads.v1`, `ep.watchSquadTokens.v1`, `SquadDO` SQLite |
| `FG-14` | **NEW (`v0.4.3`)** Watch Together & Shared Watchlist | `WatchTogetherCard` | `useWatchTogetherStore`, `watchTogether.ts` | `PresenceDO` session membership & invites | `ep.watchTogether.v1`, `ep.sharedWatchlist.v1` |

### Category C — Media Player, File Matching, Subtitles & Video Sync (`FG-15` – `FG-24`)
| ID | Feature Group | Components / UI | Stores / Libs | Backend / Worker | Persistence & Security Boundary |
| --- | --- | --- | --- | --- | --- |
| `FG-15` | Open Local Media, Drag-and-Drop & OS File Association | `HomeScreen`, `WatchRoom`, `TransportBar`, `EpisodesPanel` | `openFile.ts`, `fileDrop.ts`, `playlist.ts` | `mpv_load`, `scan_media_paths`, `check_local_files_exist`, `consume_pending_open_file`, `set_allow_network_shares`, `validation.rs` | `ep.allowNetworkShares`, `ep.customLibraryFolders` |
| `FG-16` | HTTPS Stream URL Loading | Internal API (`mpv.ts`) | `mpv.ts` | `mpv_load_stream_url`, `validation::validate_stream_url` | Session-only; SSRF/DNS-rebinding boundary |
| `FG-17` | Embedded `mpv` Transport, Volume, Speed, Loop, Aspect & Freeze Frame | `WatchRoom`, `TransportBar`, `PlaybackPanel`, `Scrubber`, `FrozenVideoFrame`, `VideoGlassBackdrop`, `ViewportPlaceholder` | `usePlayerStore`, `seekCoalesce.ts`, `audioDelay.ts`, `freezeFrameLifecycle.ts`, `playbackReset.ts`, `playbackResetStore.ts` | `mpv_*` (26 commands), `mpv/{mod,hwnd,ipc,process}.rs`, `epilod-core::mpv_ipc` | `ep.player.{volume,muted,aspectMode}`, `ep.dialogueBoost`, `ep.audioDelayByFile` |
| `FG-18` | Audio & Subtitle Tracks, Styling, Delay & Arabic Fix | `SubtitlePanel`, `WatchRoom` | `useSubtitleStore`, `tracks.ts`, `subtitlePrefs.ts`, `subtitleStylePrefs.ts`, `seriesTrackPrefs.ts` | `mpv_{add,remove}_subtitle`, `mpv_set_{sub,secondary_sub,audio}_track`, `mpv_set_sub_style`, `mpv_set_{sub,secondary_sub}_delay`, `detect_embedded_subtitle_languages` | `ep.sub*`, `ep.fixArabicPunctuation` |
| `FG-19` | Magic Sync (Audio-Speech Subtitle Align) & OpenSubtitles | `SubtitlePanel`, `SettingsModal` | `autoSyncSummary.ts`, `sharedSubtitleActions.ts`, `useSubtitleStore` | `subtitle_{auto_sync,two_anchor_sync,cancel_auto_sync,search_online,download_online,auto_fetch_online}`, `sync_share_subtitle`, `apply_shared_subtitle`, `autosync.rs`, `subtitles.rs` | `ep.osApiKey.dpapi` (and legacy `ep.osApiKey`), `ep.autoFetchSubs`, `ep.preferredSubLangs` |
| `FG-20` | Seekbar Thumbnails, Media Posters & Continue Watching | `Scrubber`, `HomeScreen`, `EpisodeTitleCard` | `thumbnails.ts`, `resume.ts`, `continueWatching.ts`, `mediaPoster.ts`, `useResumeStore` | `generate_seekbar_thumbnails`, `cancel_seekbar_thumbnails`, `clear_thumbnail_cache`, `{capture,get,delete}_resume_thumbnail`, `thumbnails.rs` | `%LOCALAPPDATA%/EpilodParty/thumbnails`, `ep.thumbCacheCapMb`, `ep.mediaPosters.v1` |
| `FG-21` | File Matching, Local Auto-Match, Auto-Open & Scene Alignment | `FileMismatchBanner`, `AlignModePill`, `RoomPanel`, `SettingsModal` | `usePartyFileMismatch.ts`, `fileMismatch.ts`, `sourceAlignment.ts`, `timelineActions.ts`, `syncHealth.ts` | `find_local_media_matches`, `sync_set_file`, `sync_set_timeline_transform`, `sync_nudge_timeline_offset`, `sync_set_align_mode`, `sync_align_scene_here`, `sync_run_p2p_auto_align`, `sparse_align.rs` | `ep.partyAutoOpenMedia`, `ep.autoFixFileMismatch`, `ep.hashFilenames`, `ep.sourceAlignments.v1` |
| `FG-22` | Playlist, Queue, Auto-Next & Follow Party Episode | `EpisodesPanel`, `NextEpisodeOverlay`, `WatchRoom` | `usePlaylistStore`, `useSeriesProgressStore`, `autoNext.ts`, `seriesProgress.ts` | Frontend + `RoomDO` file announce | `ep.queue`, `ep.autoPlayNext`, `ep.followPartyEpisode`, `ep.trackWatchedEpisodes` |
| `FG-23` | Smart Intro Skip & Outro Detection | `SkipIntroOverlay`, `WatchRoom` | `useIntroStore`, `introActions.ts` | `detect_video_intro`, `intro_cancel_detect`, `sync_send_intro_skip_vote`, `intro.rs`, `RoomDO` | `ep.introCache.v1`, `ep.manualIntroCache.v1`, `ep.skipIntroMode`, `ep.outroNextMode` |
| `FG-24` | Distributed Playback Sync (NTP Clock + Drift + P2P Fast-Path) | `WatchRoom`, `TransportBar` | `syncFileAnnounce.ts`, `syncSpeedGuard.ts`, `syncStatusDisplay.ts`, `playerActions.ts`, `playerLifecycle.ts` | `sync_user_{play,pause,seek}`, `sync_set_scrubbing`, `sync_force_resync`, `cloud_sync/mod.rs`, `syncplay/mod.rs`, `RoomDO` | Authoritative `RoomDO` `state` (`seq`, `position`, `paused`) |

### Category D — Voice, DSP, P2P & Cloudflare TURN (`FG-25` – `FG-27`)
| ID | Feature Group | Components / UI | Stores / Libs | Backend / Worker | Persistence & Security Boundary |
| --- | --- | --- | --- | --- | --- |
| `FG-25` | Party Voice Chat, DSP (AEC3/DPDFNet) & P2P Encrypted UDP Mesh | `PartyVoiceStage`, `VoiceQuickControls`, `VoiceQuickSettingsTray`, `StageSpeakerOverlay`, `SettingsModal` | `useVoiceStore`, `voice.ts`, `voiceActions.ts`, `voiceConnectivity.ts`, `voicePeerOverrides.ts` | `voice_*` (15 commands), `voice.rs`, `p2p.rs`, `epilod-core::{voice_dsp,dpdfnet_onnx,speaker_isolation,p2p}` | 26+ `ep.voice.*` keys; ChaCha20-Poly1305 UDP |
| `FG-26` | **NEW (`v0.4.3`)** Cloudflare TURN Fallback (UDP & TLS) | `PartyVoiceStage`, `VoiceQuickSettingsTray` | `voiceConnectivity.ts`, `useVoiceStore` | `turn.rs`, `p2p.rs`, `RoomDO` `requestTurnCredentials` (CF TURN REST API) | Ephemeral TURN creds, rate/quota limits in `RoomDO` |
| `FG-27` | Voice Calibration & Diagnostic WAV Capture | `SettingsModal` | `useVoiceStore` | `voice_start_calibration`, `voice_{start,stop}_diagnostic_capture`, `voice_get_{report,diagnostics}` | Bounded local WAV capture |

### Category E — Chat, DMs, Reactions, Polls & Ratings (`FG-28` – `FG-32`)
| ID | Feature Group | Components / UI | Stores / Libs | Backend / Worker | Persistence & Security Boundary |
| --- | --- | --- | --- | --- | --- |
| `FG-28` | Party Room Chat, Ephemeral Images & Paginated JSONL History | `ChatSidebar`, `FloatingChatPeeks`, `EmojiPickerTray` | `useChatStore`, `chat.ts`, `chatHistory.ts`, `chatImages.ts`, `roomNames.ts` | `sync_send_chat*`, `sync_send_room_name`, `sync_{send,request}_chat_image`, `sync_set_chat_image_mode`, `save_chat_image_file`, `chat_history_*` (7 commands), `chat_history.rs`, `RoomDO` | JSONL on disk; `ep.saveChatHistory.v1`, `ep.chat*` |
| `FG-29` | Direct Messages (DMs), E2EE ECDH, Media, Stickers & Link Previews | `FriendsDrawer`, `DirectMessagePeekToast`, `DmMediaBubbles`, `DmPartyInviteCard` | `dmHistory.ts`, `dmCrypto.ts`, `dmStickers.ts`, `useFriendsStore` | `dm_fetch_link_preview`, `dm_media_cache_{put,get}`, `dm_extras.rs`, `PresenceDO` (`sendDirectMessage`, `sendDirectMedia`, `dmEcdhKey`, `dmEdit`, `dmDelete`, `dmReaction`, `dmKnock`, `dmTyping`, `dmRead`) | `ep.dmEcdh.v1` (!), `ep.peerEcdhPub.v1`, `ep.dmDrafts.v1`, `ep.dmOutbox.v1`, `ep.dmBookmarks.v1`, disk media cache |
| `FG-30` | Live Floating Reactions & Hotspots | `ReactionPopover`, `FloatingReactionsOverlay`, `TransportBar` | `useReactionStore`, `reactions.ts`, `reactionPresets.ts`, `emojiCatalog.ts` | `sync_send_reaction`, `p2p.rs` (`EPR`), `RoomDO` | `ep.reactionPresets`, `ep.recentEmojis`, `ep.reactionsEnabled` |
| `FG-31` | Quick Room Polls | `ChatSidebar` | `usePollStore` | `sync_send_poll_{create,vote}`, `RoomDO` | Session-only |
| `FG-32` | Outro Episode Ratings | `RatingOverlay`, `EpisodesPanel` | `useRatingStore`, `ratings.ts`, `ratingWindow.ts` | `sync_send_rating_vote`, `officialRatings.ts`, `RoomDO` | Local ratings cache |

### Category F — Notifications, SFX, Diagnostics, Lifecycle, Storage & Updates (`FG-33` – `FG-36`)
| ID | Feature Group | Components / UI | Stores / Libs | Backend / Worker | Persistence & Security Boundary |
| --- | --- | --- | --- | --- | --- |
| `FG-33` | **NEW (`v0.4.3`)** Notification Management & Sound Effects | `NotificationStrip`, `SocialToastStack`, `SettingsModal` | `useNotificationPrefsStore`, `useNotificationStore`, `notificationPrefs.ts`, `soundEffects.ts` | `presence_set_notification_prefs`, `win_toast.rs` | `ep.notificationPrefs.v1`, `ep.soundEffects`, `ep.dmSoundsMuted.v1`, `ep.dmQuietWhilePlaying.v1` |
| `FG-34` | Settings, Storage Domains, WebView2 Hardening & Window Chrome | `SettingsModal`, `TitleBar`, `ShortcutsModal`, `ContextMenu`, `WebviewPermissionModal`, `ErrorBoundary` | `storageBridge.ts`, `persist.ts`, `userdataSyncCoordinator.ts`, `webviewHardening.ts`, `usePlayerShortcuts.ts`, `shortcuts.ts`, `useModalFocusTrap.ts`, `useViewportRect.ts`, `viewportSync.ts`, `fullscreenUi.ts`, `partyLayout.ts`, `watchRoomLayout.ts`, `showcaseMode.ts` | `storage_*`, `window_*`, `set_global_shortcuts_enabled`, `read_clipboard_text`, `resolve_webview_permission`, `webview_permissions.rs`, `job_object.rs` | `%APPDATA%/EpilodParty`, `localStorage`, Win32 `KILL_JOB` |
| `FG-35` | **NEW (`v0.4.3`)** Error Reporting & Diagnostics Pipeline | `ErrorBoundary`, `SettingsModal` | `logger.ts`, `errors.ts` | `log_frontend_event`, `get_logs_snapshot`, `error_report.rs`, Worker `/diag/report`, `/diag/admin/*`, `RoomDO` `requestDiagToken`, `diag.js` | Sanitized ring buffer; Worker SQLite/DO or KV diagnostics |
| `FG-36` | In-App Auto-Updater (Full & Partial) & Standalone Windows SFX Installer | `TitleBar`, `SettingsModal`, `installer/src/*` | `useUpdaterStore`, `updater.ts`, `installer/src/lib/installerBridge.ts` | `update_*` (5 commands), `updater.rs`, `epilod-core::updater`, `src-installer/src/*` (9 commands), `epilod-installer-core` | `%LOCALAPPDATA%/EpilodParty/updates/`, `install-receipt.json`, Uninstall registry |

---

## 2. Complete Inventory Counts Summary (`v0.4.3`)

| Layer | Count | Notes |
| --- | --- | --- |
| Feature Groups (`FG-01`..`FG-36`) | **36** | Up from 29 in `v0.3.3-rc.1` |
| App Tauri Commands (`src-tauri/src/lib.rs`) | **162** | 162 defined, 162 registered, 0 unreferenced in `src/` |
| Installer Tauri Commands (`src-installer/src/`) | **9** | `get_installer_defaults`, `preflight_install_dir`, `inspect_install_dir`, `verify_existing_install`, `close_running_epilod_processes`, `start_install`, `start_uninstall`, `cancel_install`, `launch_installed_app` |
| Frontend Zustand Stores (`src/store/`) | **21** | Up from 18 in `v0.3.3-rc.1` |
| Frontend Components (`src/components/`) | **72** | 28 top-level + 41 `ui/` + 3 `ui/avatar/` |
| Frontend Hooks (`src/hooks/`) | **2** | `usePartyFileMismatch.ts`, `usePlayerShortcuts.ts` |
| Frontend Lib Modules (`src/lib/`) | **87** | Plus 9 `.test.mjs` files |
| Rust Backend Modules (`src-tauri/src/`) | **28** | Including `mpv/` (4), `cloud_sync/` (1), `syncplay/` (1) |
| `epilod-core` Modules | **24** | Including `bin/epilod_voice_lab.rs` |
| `epilod-installer-core` Modules | **7** | Including `bin/epilod_pack.rs` |
| Cloudflare Worker Source Modules | **5** | `index.js`, `room.js`, `presence.js`, `squad.js`, `diag.js` |
| Durable Objects (`wrangler.jsonc`) | **3** | `RoomDO`, `PresenceDO`, `SquadDO` (all SQLite-backed) |
| Worker HTTP Routes | **15** | `/health`, `/peek`, `/presence-peek`, `/presence`, `/ws`, `/watch`, `/oauth/{config,exchange,sync,unlink}`, `/squad`, `/diag/{report,admin,admin/app.js,admin/summary,admin/incidents,admin/incident,admin/prune}` |
| `RoomDO` WS Message Types | **22** | `chat`, `chatDelete`, `chatEdit`, `chatReact`, `chatSeen`, `file`, `introSkipVote`, `p2pSignal`, `pause`, `ping`, `play`, `reaction`, `ready`, `releaseHost`, `requestDiagToken`, `requestTurnCredentials`, `resync`, `seek`, `setAdmin`, `status`, `typing`, `voiceStatus` |
| `PresenceDO` WS/RPC Ops | **29** | `accept`, `ackInbox`, `ackMedia`, `block`, `cancelFriendRequest`, `decline`, `dmDelete`, `dmEcdhKey`, `dmEdit`, `dmKnock`, `dmReaction`, `dmRead`, `dmTyping`, `hello`, `issueRoomToken`, `listSessions`, `removeFriend`, `respondFriendRequest`, `revokeOtherSessions`, `revokeRoomTokens`, `rotateHandle`, `sendDirectMedia`, `sendDirectMessage`, `sendFriendRequest`, `sendInvite`, `setCloseFriend`, `state`, `unblockUser` |
| `SquadDO` Actions | **4** | `create`, `join`, `leave`, `send` |
| Rust→FE Tauri Events | **67** | `app://*` (3), `autosync:progress` (1), `chat://*` (1), `mpv://*` (12), `presence://*` (5), `sync://*` (32), `updater://*` (1), `voice://*` (9), `window://*` (2) |
| `localStorage` Keys (`ep.*`) | **136** | Includes sensitive keys flagged for Phase 01/02 (`ep.dmEcdh.v1`, `ep.linkedAccount.v1`, `ep.watchSquadTokens.v1`, legacy `ep.osApiKey`) |
| Frontend `setInterval` Timers | **20** | Across 16 files (`FriendsDrawer` has 4, `ChatSidebar` 2, `WatchRoom` 2) |
| Automated Test Files | **52** | `38` `tests/*.test.ts` + `9` `src/lib/*.test.mjs` + `5` `server/epilod-sync/test/*.test.js` (+ `k6-load.js` + `qa-kit`) |

---

## 3. Complete 162 App Tauri Commands Index (`CMD-001` – `CMD-162`)

- **MPV & Playback (`CMD-001`–`CMD-038`):** `mpv_start`, `mpv_resize`, `mpv_set_visible`, `mpv_get_surface_state`, `mpv_backdrop_frame`, `mpv_capture_freeze_frame`, `mpv_load`, `mpv_load_stream_url`, `mpv_set_pause`, `mpv_seek`, `mpv_stop`, `mpv_set_volume`, `mpv_set_mute`, `mpv_set_speed`, `mpv_set_loop`, `mpv_set_aspect_mode`, `mpv_set_dialogue_boost`, `mpv_set_video_margin_left`, `mpv_set_video_margin_right`, `mpv_add_subtitle`, `mpv_remove_subtitle`, `mpv_set_sub_style`, `mpv_set_sub_delay`, `mpv_set_audio_delay`, `mpv_set_audio_track`, `mpv_set_sub_track`, `mpv_set_secondary_sub_track`, `mpv_set_secondary_sub_delay`, `mpv_show_osd_text`, `subtitle_auto_sync`, `subtitle_two_anchor_sync`, `subtitle_cancel_auto_sync`, `subtitle_search_online`, `subtitle_download_online`, `subtitle_auto_fetch_online`, `detect_embedded_subtitle_languages`, `detect_video_intro`, `intro_cancel_detect`.
- **Window & Network Share Policy (`CMD-039`–`CMD-042`):** `window_set_fullscreen`, `window_is_fullscreen`, `window_drag_from_maximized`, `set_allow_network_shares`.
- **Room Sync, Alignment & Party Signals (`CMD-043`–`CMD-066`):** `sync_connect`, `sync_prewarm`, `sync_reconnect`, `sync_force_resync`, `sync_set_room_admin`, `sync_disconnect`, `sync_switch_backup`, `sync_set_file`, `sync_set_ready`, `sync_user_play`, `sync_user_pause`, `sync_user_seek`, `sync_set_scrubbing`, `sync_set_timeline_transform`, `sync_nudge_timeline_offset`, `sync_set_align_mode`, `sync_align_scene_here`, `sync_run_p2p_auto_align`, `sync_send_reaction`, `sync_send_rating_vote`, `sync_send_poll_create`, `sync_send_poll_vote`, `sync_send_avatar_presence`, `sync_send_watcher_card`.
- **Identity, Backup Crypto, OAuth, Presence & WinToast (`CMD-067`–`CMD-086`):** `identity_get_or_create`, `identity_rotate_friend_tag`, `backup_encrypt_envelope`, `backup_decrypt_envelope`, `oauth_start_loopback`, `oauth_await_loopback_callback`, `oauth_open_url`, `presence_get_exportable_vault_identity`, `presence_restore_vault_identity`, `presence_configure`, `presence_reconnect`, `presence_set_notification_prefs`, `presence_set_state`, `presence_peek`, `presence_send_invite`, `presence_rpc`, `presence_send_ephemeral`, `win_toast_ready`, `win_toast_click`, `win_toast_dismiss`.
- **Room Chat & Shared Subtitles (`CMD-087`–`CMD-099`):** `sync_send_room_name`, `sync_send_chat`, `sync_send_chat_edit`, `sync_send_chat_delete`, `sync_send_chat_react`, `sync_send_chat_seen`, `sync_send_intro_skip_vote`, `sync_set_chat_image_mode`, `sync_send_chat_image`, `sync_request_chat_image`, `sync_send_chat_typing`, `sync_share_subtitle`, `apply_shared_subtitle`.
- **Media Library, Deep Links & Thumbnails (`CMD-100`–`CMD-108`):** `scan_media_paths`, `consume_pending_deep_link`, `consume_pending_open_file`, `generate_seekbar_thumbnails`, `cancel_seekbar_thumbnails`, `clear_thumbnail_cache`, `capture_resume_thumbnail`, `get_resume_thumbnail`, `delete_resume_thumbnail`.
- **Storage, Backups, Snapshots, Chat History & DM Extras (`CMD-109`–`CMD-132`):** `storage_read_all_domains`, `storage_write_domain`, `storage_get_stats`, `storage_clear_cache`, `storage_set_thumb_cap_mb`, `storage_export_backup`, `save_chat_image_file`, `storage_import_backup`, `storage_create_snapshot`, `storage_list_snapshots`, `storage_read_snapshot`, `storage_open_userdata_folder`, `chat_history_append_event`, `chat_history_load_page`, `chat_history_list_rooms`, `chat_history_delete_room`, `chat_history_delete_by_room_id`, `chat_history_search`, `dm_fetch_link_preview`, `dm_media_cache_put`, `dm_media_cache_get`, `chat_history_clear_all`, `chat_history_set_nickname`.
- **Room Probe, Local Match, DPAPI, Shortcuts, Logs & Updater (`CMD-133`–`CMD-145`):** `probe_pinned_rooms`, `get_room_watch_targets`, `find_local_media_matches`, `check_local_files_exist`, `dpapi_protect_secret`, `dpapi_unprotect_secret`, `set_global_shortcuts_enabled`, `log_frontend_event`, `get_logs_snapshot`, `update_get_status`, `update_check`, `update_download`, `update_cancel_download`, `update_apply_and_restart`.
- **Voice, Clipboard & WebView Permissions (`CMD-146`–`CMD-162`):** `voice_list_devices`, `voice_set_config`, `voice_set_movie_playing`, `voice_join`, `voice_leave`, `voice_set_mute`, `voice_set_deafen`, `voice_set_peer_volume`, `voice_start_mic_monitor`, `voice_stop_mic_monitor`, `voice_get_diagnostics`, `voice_start_calibration`, `voice_get_report`, `voice_start_diagnostic_capture`, `voice_stop_diagnostic_capture`, `read_clipboard_text`, `resolve_webview_permission`.

---

## 4. External Dependencies Inventory

- **Frontend (`package.json`):** `react@19.1.0`, `react-dom@19.1.0`, `zustand@5.0.5`, `@tauri-apps/api@2.5.0`, `@tauri-apps/plugin-dialog@2.2.2`, `@fontsource-variable/{inter,noto-sans-arabic,outfit}`, `vite@6.3.5`, `tailwindcss@4.1.7`, `typescript@5.8.3`.
- **Desktop Rust (`src-tauri/Cargo.toml`):** `tauri@2`, `tauri-plugin-dialog@2`, `tauri-plugin-global-shortcut@2`, `webview2-com@0.39.1`, `windows-core@0.62.2`, `windows-sys@0.59`, `tokio@1`, `native-tls@0.2`, `tokio-native-tls@0.3`, `tokio-tungstenite@0.24`, `futures-util@0.3`, `audiopus@0.3.0-rc.0`, `cpal@0.15`, `ringbuf@0.5.2`, `rubato@0.16`, `wasapi@0.27`, `serde@1`, `serde_json@1`.
- **Core Crates (`crates/epilod-core` & `crates/epilod-installer-core`):** Crypto (`ed25519`, `ChaCha20-Poly1305`, `Argon2id`), ONNX/DSP (`sonora*`, `realfft`, `rustfft`, `rubato`), BCJ2+LZMA2 `.epkg`.
- **Worker (`server/epilod-sync/package.json`):** Zero runtime npm deps; devDeps `wrangler@4`, `vitest@4.1.12`, `@cloudflare/vitest-pool-workers@0.23.0`.
- **Bundled Native Binaries:** `mpv.exe`, `ffmpeg.exe`, fonts, WebView2 runtime dependency on Windows 10/11.
