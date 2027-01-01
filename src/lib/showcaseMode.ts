import { useAppStore } from "../store/useAppStore";
import { useChatStore } from "../store/useChatStore";
import { useFriendsStore } from "../store/useFriendsStore";
import { usePlayerStore } from "../store/usePlayerStore";
import { usePlaylistStore } from "../store/usePlaylistStore";
import { enqueueReactionBurst } from "../store/useReactionStore";
import { useRatingStore } from "../store/useRatingStore";
import { useRecentWatchersStore } from "../store/useRecentWatchersStore";
import { seedOfficialRatingsCache } from "./officialRatings";
import { buildRatingKey } from "./ratings";
import { useSubtitleStore } from "../store/useSubtitleStore";
import { useStreamStore } from "../store/useStreamStore";
import { useSyncStore } from "../store/useSyncStore";
import { useVoiceStore } from "../store/useVoiceStore";
import { useIntroStore } from "../store/useIntroStore";
import { useWatchTogetherStore } from "../store/useWatchTogetherStore";
import { useNotificationStore } from "../store/useNotificationStore";
import { syncDocumentLocale } from "../i18n";

export type ShowcaseScene =
  | "hero"
  | "episodes"
  | "reactions"
  | "preferences"
  | "rating"
  | "voice"
  | "skip-intro"
  | "next-episode"
  | "mismatch"
  | "buffering"
  | "stream-lobby"
  | "stream-curtain"
  | "stream-sidebar"
  | "room-backdrop"
  | "notifications";

export interface ShowcaseConfig {
  scene: ShowcaseScene;
  initialTab: "room" | "episodes" | "reactions" | "stream" | null;
}

const VALID_SCENES = new Set<string>([
  "hero",
  "episodes",
  "reactions",
  "preferences",
  "rating",
  "voice",
  "skip-intro",
  "next-episode",
  "mismatch",
  "buffering",
  "stream-lobby",
  "stream-curtain",
  "stream-sidebar",
  "room-backdrop",
  "notifications",
]);

export function getActiveShowcaseConfig(): ShowcaseConfig | null {
  if (!import.meta.env.DEV || typeof window === "undefined") return null;
  const params = new URLSearchParams(window.location.search);
  const raw = params.get("showcase") ?? "";
  if (!VALID_SCENES.has(raw)) return null;
  const scene = raw as ShowcaseScene;

  if (scene === "hero") {
    return {
      scene,
      initialTab: null,
    };
  }
  if (scene === "episodes") {
    return {
      scene,
      initialTab: "episodes",
    };
  }
  if (scene === "rating") {
    return {
      scene,
      initialTab: null,
    };
  }
  if (scene === "voice") {
    return {
      scene,
      initialTab: null,
    };
  }

  if (scene === "reactions") {
    return {
      scene,
      initialTab: "reactions",
    };
  }
  if (scene === "stream-sidebar") {
    return {
      scene,
      initialTab: params.get("popover") === "1" ? "stream" : null,
    };
  }
  if (
    scene === "skip-intro" ||
    scene === "next-episode" ||
    scene === "mismatch" ||
    scene === "buffering" ||
    scene === "stream-lobby" ||
    scene === "stream-curtain" ||
    scene === "room-backdrop" ||
    scene === "notifications"
  ) {
    return {
      scene,
      initialTab: null,
    };
  }
  return {
    scene: "preferences",
    initialTab: null,
  };
}

let reactionIntervalId: number | null = null;

async function paintVideoStill(url: string, focalX = 0.5): Promise<void> {
  const img = new Image();
  img.crossOrigin = "anonymous";
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error("Failed to load showcase still: " + url));
    img.src = url;
  });

  const stage =
    (document.querySelector('[data-showcase-stage="true"]') as HTMLElement | null) ||
    document.documentElement;
  const w = Math.max(480, stage.clientWidth || window.innerWidth);
  const h = Math.max(480, stage.clientHeight || window.innerHeight);

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const scale = Math.max(w / img.naturalWidth, h / img.naturalHeight);
  const dw = img.naturalWidth * scale;
  const dh = img.naturalHeight * scale;
  const dx = Math.min(0, Math.max(w - dw, (w - dw) * focalX));
  const dy = (h - dh) / 2;
  ctx.drawImage(img, dx, dy, dw, dh);

  const imageData = ctx.getImageData(0, 0, w, h);
  usePlayerStore.setState({
    loaded: true,
    paused: false,
    engineSurfaceVisible: false,
    frozenFrame: {
      width: w,
      height: h,
      rgba: imageData.data,
    },
  });
}

function paintCinematicMoodyFrame(): void {
  const stage =
    (document.querySelector('[data-showcase-stage="true"]') as HTMLElement | null) ||
    document.documentElement;
  const w = Math.max(480, stage.clientWidth || window.innerWidth);
  const h = Math.max(480, stage.clientHeight || window.innerHeight);

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  // Deep atmospheric night-cinema gradient
  const base = ctx.createLinearGradient(0, 0, w, h);
  base.addColorStop(0, "#090b16");
  base.addColorStop(0.45, "#151226");
  base.addColorStop(1, "#0b141c");
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, w, h);

  // Soft cinematic bokeh orbs (warm amber + cool teal + lavender horizon)
  const bokehs: Array<[number, number, number, string]> = [
    [0.24, 0.36, 0.28, "rgba(139, 92, 246, 0.24)"],
    [0.52, 0.48, 0.34, "rgba(38, 128, 148, 0.26)"],
    [0.72, 0.38, 0.22, "rgba(232, 162, 82, 0.22)"],
    [0.36, 0.56, 0.16, "rgba(245, 198, 124, 0.18)"],
    [0.64, 0.58, 0.20, "rgba(124, 58, 237, 0.20)"],
    [0.16, 0.66, 0.14, "rgba(56, 189, 248, 0.14)"],
    [0.82, 0.62, 0.18, "rgba(217, 119, 6, 0.14)"],
  ];
  for (const [bx, by, br, color] of bokehs) {
    const cx = w * bx;
    const cy = h * by;
    const r = Math.min(w, h) * br;
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    g.addColorStop(0, color);
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  }

  // Subtle widescreen horizon light band for depth behind frosted glass
  const band = ctx.createLinearGradient(0, h * 0.36, 0, h * 0.64);
  band.addColorStop(0, "rgba(255,255,255,0)");
  band.addColorStop(0.5, "rgba(196,181,253,0.06)");
  band.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = band;
  ctx.fillRect(0, h * 0.36, w, h * 0.28);

  // Cinematic letterbox-free vignette
  const vig = ctx.createRadialGradient(
    w * 0.5,
    h * 0.48,
    Math.min(w, h) * 0.24,
    w * 0.5,
    h * 0.5,
    Math.max(w, h) * 0.72,
  );
  vig.addColorStop(0, "rgba(0,0,0,0)");
  vig.addColorStop(1, "rgba(4,4,8,0.68)");
  ctx.fillStyle = vig;
  ctx.fillRect(0, 0, w, h);

  const imageData = ctx.getImageData(0, 0, w, h);
  usePlayerStore.setState({
    loaded: true,
    paused: false,
    engineSurfaceVisible: false,
    frozenFrame: {
      width: w,
      height: h,
      rgba: imageData.data,
    },
  });
}

function defaultStillUrl(scene: ShowcaseScene): string {
  const params = new URLSearchParams(window.location.search);
  const explicitBg = params.get("bg");
  if (explicitBg) return explicitBg;
  const file =
    scene === "episodes"
      ? "train.jpg"
      : scene === "reactions"
        ? "rooftop.jpg"
        : "hero.jpg";
  return `http://127.0.0.1:8766/${file}?v=${Date.now()}`;
}

export function initShowcaseMode(): void {
  const cfg = getActiveShowcaseConfig();
  if (!cfg) return;

  const scene = cfg.scene;
  const selectedFileName =
    scene === "episodes"
      ? "Stranger.Things.S02E04.1080p.mkv"
      : scene === "reactions"
        ? "Game.of.Thrones.S05E09.1080p.mkv"
        : "Breaking.Bad.S05E05.1080p.mkv";

  useAppStore.setState({
    screen: "room",
    username: "Noor",
    avatarId: "luna",
    roomCode: "482 917",
    selectedFileName,
    chatPeeksEnabled: true,
    reactionsEnabled: true,
    hideParticipants: false,
    fullWidthPlayBar: true,
    settingsOpen: scene === "preferences",
    settingsTab: "profile",
  });

  useSyncStore.setState({
    status: {
      state: "connected",
      endpoint: "syncplay.pl:8999",
      tls: true,
      username: "Noor",
    },
    localReady: true,
    participants: [
      {
        username: "Noor",
        room: "epilod-482917",
        position: 2894,
        fileName: selectedFileName,
        fileDuration: 6840,
        isReady: true,
        isController: true,
        isHost: true,
        fileMatch: "matched",
      },
      {
        username: "Maya",
        room: "epilod-482917",
        position: 2894,
        fileName: selectedFileName,
        fileDuration: 6840,
        isReady: true,
        isController: true,
        isAdmin: true,
        fileMatch: "matched",
      },
      {
        username: "Tariq",
        room: "epilod-482917",
        position: 2894,
        fileName: selectedFileName,
        fileDuration: 6840,
        isReady: true,
        isController: false,
        fileMatch: "matched",
      },
      {
        username: "Omar",
        room: "epilod-482917",
        position: 2894,
        fileName: selectedFileName,
        fileDuration: 6840,
        isReady: true,
        isController: false,
        fileMatch: "matched",
      },
    ],
    roomControl: {
      hostControlActive: true,
      localIsHost: true,
      localIsAdmin: false,
      hostUsername: "Noor",
      adminUsernames: ["Maya"],
    },
    p2pStatus: {
      natMode: "symmetric",
      peers: [
        { username: "Maya", transport: "directLan", autoAlignState: "aligned" },
        { username: "Tariq", transport: "directWan", autoAlignState: "aligned" },
        { username: "Omar", transport: "directWan", autoAlignState: "aligned" },
      ],
    },
  });

  useSubtitleStore.setState({
    visible: false,
    loadedFilePath: null,
    originalFilePath: null,
  });

  const isEpisodesScene = scene === "episodes";
  const isReactionsScene = scene === "reactions";

  usePlaylistStore.setState({
    folderName: isEpisodesScene
      ? "Stranger Things — Season 2"
      : isReactionsScene
        ? "Game of Thrones — Season 5"
        : "Breaking Bad — Season 5",
    currentIndex: 3,
    autoPlayNext: true,
    followPartyEpisode: true,
    items: isEpisodesScene
      ? [
          {
            path: "01.mkv",
            fileName: "Stranger.Things.S02E01.MADMAX.mkv",
            cleanTitle: "MADMAX",
            season: 2,
            episode: 1,
            episodeBadge: "S02E01",
            subtitlePath: "01.srt",
          },
          {
            path: "02.mkv",
            fileName: "Stranger.Things.S02E02.Trick.or.Treat.Freak.mkv",
            cleanTitle: "Trick or Treat, Freak",
            season: 2,
            episode: 2,
            episodeBadge: "S02E02",
            subtitlePath: "02.srt",
          },
          {
            path: "03.mkv",
            fileName: "Stranger.Things.S02E03.The.Pollywog.mkv",
            cleanTitle: "The Pollywog",
            season: 2,
            episode: 3,
            episodeBadge: "S02E03",
            subtitlePath: "03.srt",
          },
          {
            path: "04.mkv",
            fileName: "Stranger.Things.S02E04.Will.the.Wise.mkv",
            cleanTitle: "Will the Wise",
            season: 2,
            episode: 4,
            episodeBadge: "S02E04",
            subtitlePath: "04.srt",
          },
          {
            path: "05.mkv",
            fileName: "Stranger.Things.S02E05.Dig.Dug.mkv",
            cleanTitle: "Dig Dug",
            season: 2,
            episode: 5,
            episodeBadge: "S02E05",
            subtitlePath: "05.srt",
          },
        ]
      : isReactionsScene
        ? [
            {
              path: "06.mkv",
              fileName: "Game.of.Thrones.S05E06.Unbowed.Unbent.Unbroken.mkv",
              cleanTitle: "Unbowed, Unbent, Unbroken",
              season: 5,
              episode: 6,
              episodeBadge: "S05E06",
              subtitlePath: "06.srt",
            },
            {
              path: "07.mkv",
              fileName: "Game.of.Thrones.S05E07.The.Gift.mkv",
              cleanTitle: "The Gift",
              season: 5,
              episode: 7,
              episodeBadge: "S05E07",
              subtitlePath: "07.srt",
            },
            {
              path: "08.mkv",
              fileName: "Game.of.Thrones.S05E08.Hardhome.mkv",
              cleanTitle: "Hardhome",
              season: 5,
              episode: 8,
              episodeBadge: "S05E08",
              subtitlePath: "08.srt",
            },
            {
              path: "09.mkv",
              fileName: "Game.of.Thrones.S05E09.The.Dance.of.Dragons.mkv",
              cleanTitle: "The Dance of Dragons",
              season: 5,
              episode: 9,
              episodeBadge: "S05E09",
              subtitlePath: "09.srt",
            },
            {
              path: "10.mkv",
              fileName: "Game.of.Thrones.S05E10.Mothers.Mercy.mkv",
              cleanTitle: "Mother's Mercy",
              season: 5,
              episode: 10,
              episodeBadge: "S05E10",
              subtitlePath: "10.srt",
            },
          ]
        : [
            {
              path: "02.mkv",
              fileName: "Breaking.Bad.S05E02.Madrigal.mkv",
              cleanTitle: "Madrigal",
              season: 5,
              episode: 2,
              episodeBadge: "S05E02",
              subtitlePath: "02.srt",
            },
            {
              path: "03.mkv",
              fileName: "Breaking.Bad.S05E03.Hazard.Pay.mkv",
              cleanTitle: "Hazard Pay",
              season: 5,
              episode: 3,
              episodeBadge: "S05E03",
              subtitlePath: "03.srt",
            },
            {
              path: "04.mkv",
              fileName: "Breaking.Bad.S05E04.Fifty-One.mkv",
              cleanTitle: "Fifty-One",
              season: 5,
              episode: 4,
              episodeBadge: "S05E04",
              subtitlePath: "04.srt",
            },
            {
              path: "05.mkv",
              fileName: "Breaking.Bad.S05E05.Dead.Freight.mkv",
              cleanTitle: "Dead Freight",
              season: 5,
              episode: 5,
              episodeBadge: "S05E05",
              subtitlePath: "05.srt",
            },
            {
              path: "06.mkv",
              fileName: "Breaking.Bad.S05E06.Buyout.mkv",
              cleanTitle: "Buyout",
              season: 5,
              episode: 6,
              episodeBadge: "S05E06",
              subtitlePath: "06.srt",
            },
          ],
  });

  usePlayerStore.setState({
    loaded: true,
    paused: false,
    positionSecs: scene === "episodes" ? 860 : scene === "reactions" ? 1868 : scene === "rating" ? 6828 : 2894,
    durationSecs: scene === "episodes" ? 1440 : scene === "reactions" ? 2880 : 6840,
    volume: 92,
    muted: false,
    engineSurfaceVisible: false,
  });

  const now = Date.now();
  useChatStore.setState({
    chatOpen: scene === "hero",
    unreadCount: 0,
    typingPeers: scene === "hero" ? { Omar: now + 60000 } : {},
    peeks:
      scene === "reactions"
        ? [
            {
              id: "peek-1",
              sender: "Maya",
              avatarId: "maya",
              text: "Those sky lanterns look unreal in 4K ✨",
              isMention: false,
              createdAtMs: now,
              expiresAtMs: now + 600000,
            },
            {
              id: "peek-2",
              sender: "Tariq",
              avatarId: "kai",
              text: "Best movie night setup ever 🍿",
              isMention: false,
              createdAtMs: now,
              expiresAtMs: now + 600000,
            },
          ]
        : [],
    messages: [
      {
        id: "m1",
        kind: "message",
        sender: "Maya",
        avatarId: "maya",
        text: "That desert sunset cinematography in 4K!! ✨",
        replyToId: null,
        isSelf: false,
        timestampMs: now - 45000,
        editedAtMs: null,
        reactions: {},
        via: "p2p",
      },
      {
        id: "m2",
        kind: "message",
        sender: "Noor",
        avatarId: "luna",
        text: "Wait till the train heist starts right after this 🍿",
        replyToId: "m1",
        isSelf: true,
        timestampMs: now - 24000,
        editedAtMs: null,
        reactions: {},
        via: "p2p",
      },
      {
        id: "m3",
        kind: "message",
        sender: "Tariq",
        avatarId: "kai",
        text: "Zero lag on sync, this is unreal 🔥 check 14:32",
        replyToId: null,
        isSelf: false,
        timestampMs: now - 6000,
        editedAtMs: null,
        reactions: { "🔥": ["Noor", "Maya"] },
        via: "p2p",
      },
      {
        id: "m4",
        kind: "message",
        sender: "Noor",
        avatarId: "luna",
        text: "Best scene in the whole season right here!",
        replyToId: null,
        isSelf: true,
        timestampMs: now - 2000,
        editedAtMs: null,
        reactions: { "❤️": ["Maya"] },
        via: "p2p",
      },
    ],
    seenByPeer: {
      maya: { username: "Maya", lastMsgId: "m4", seenAtMs: now - 1000 },
      tariq: { username: "Tariq", lastMsgId: "m4", seenAtMs: now - 800 },
      omar: { username: "Omar", lastMsgId: "m2", seenAtMs: now - 12000 },
    },
  });

  if (scene === "stream-sidebar") {
    const params = new URLSearchParams(window.location.search);
    const isViewer = params.get("viewer") === "1";
    const isReq = params.get("request") === "1";
    useChatStore.getState().setChatOpen(true);
    useStreamStore.setState({
      role: isReq ? "idle" : isViewer ? "viewer" : "host",
      bitrateKbps: 1450,
      streamRequestFrom: isReq ? "Maya" : null,
      activeStream: isReq
        ? null
        : {
            sessionId: "0123456789abcdef0123456789abcdef",
            hostUsername: isViewer ? "Maya" : "Noor",
            mode: "remux",
            mediaName: "Breaking.Bad.S05E05.Dead.Freight.1080p.mkv",
            durationSecs: 3180,
            segDurationMs: 3000,
            bitrateKbps: 1450,
          },
    });
    const renderMood = () => paintCinematicMoodyFrame();
    renderMood();
    window.setTimeout(renderMood, 80);
    window.addEventListener("resize", renderMood);
  } else if (scene === "stream-lobby") {
    const isReq = new URLSearchParams(window.location.search).get("req") === "1";
    useAppStore.setState({
      selectedFileName: null,
      selectedFilePath: null,
    });
    usePlaylistStore.setState({
      folderName: null,
      currentIndex: -1,
      items: [],
    });
    usePlayerStore.setState({
      loaded: false,
      paused: true,
      playerError: null,
      engineSurfaceVisible: false,
      frozenFrame: null,
    });
    useSyncStore.setState((s) => ({
      participants: s.participants.map((p) =>
        p.username === "Noor" ? { ...p, fileName: undefined, fileDuration: undefined, isReady: false } : p,
      ),
    }));
    useChatStore.getState().setChatOpen(true);
    useStreamStore.setState({
      role: "idle",
      activeStream: isReq
        ? null
        : {
            sessionId: "0123456789abcdef0123456789abcdef",
            hostUsername: "Maya",
            mode: "remux",
            mediaName: "Breaking.Bad.S05E05.Dead.Freight.1080p.mkv",
            durationSecs: 3180,
            segDurationMs: 3000,
            bitrateKbps: 1450,
          },
    });
  } else if (scene === "stream-curtain") {
    const params = new URLSearchParams(window.location.search);
    const isArLang = params.get("lang") === "ar";
    const isSeries = params.get("media") === "series";
    const mediaName = isSeries
      ? "Breaking.Bad.S01E01.Pilot.1080p.BluRay.mkv"
      : "Interstellar.2014.1080p.BluRay.mkv";
    useAppStore.getState().setLocale(isArLang ? "ar" : "en");
    syncDocumentLocale(isArLang ? "ar" : "en");
    useAppStore.setState({ selectedFileName: mediaName });
    usePlayerStore.setState({ loaded: false, playerError: null });
    useStreamStore.setState({
      role: "viewer",
      dataMode: "balanced",
      isBufferingOverlay: false,
      bigSeekPendingSecs: null,
      activeStream: {
        sessionId: "showcase-curtain",
        hostUsername: "Mkawy",
        mode: "transcode",
        mediaName,
        durationSecs: isSeries ? 3480 : 10140,
        segDurationMs: 3000,
        bitrateKbps: 750,
        hasHdr: false,
      },
    });
  } else if (scene === "room-backdrop") {
    const params = new URLSearchParams(window.location.search);
    const variant = params.get("variant") ?? "preplay";
    const isEn = params.get("lang") === "en";
    const chatOpen = params.get("chat") === "1";
    const peersRaw = Number(params.get("peers") ?? "0");
    const targetPeerCount = Number.isFinite(peersRaw) && peersRaw > 4 ? Math.min(12, Math.floor(peersRaw)) : 0;
    const mediaName = params.get("media") || "The.X-Files.S03E02.1080p.BluRay.mkv";
    const locale = isEn ? "en" : "ar";

    const extraPeerNames = ["Salma", "Youssef", "Laila", "Karim", "Hana", "Ziad", "Rami", "Dina"];
    const extraPeerAvatars: Record<string, string> = {
      salma: "zoe",
      youssef: "leo",
      laila: "iris",
      karim: "milo",
      hana: "nina",
      ziad: "sam",
      rami: "ace",
      dina: "eva",
    };

    useAppStore.getState().setLocale(locale);
    syncDocumentLocale(locale);
    useAppStore.setState({
      peerAvatars: {
        maya: "maya",
        tariq: "kai",
        omar: "omar",
        ...extraPeerAvatars,
      },
    });
    useChatStore.getState().setChatOpen(chatOpen);
    usePlaylistStore.setState({
      folderName: "The X-Files — Season 3",
      currentIndex: 1,
      items: [],
    });

    const buildExtraPeers = (fileName: string | undefined, ready: boolean) => {
      if (targetPeerCount <= 4) return [];
      const extraNeeded = targetPeerCount - 4;
      return extraPeerNames.slice(0, extraNeeded).map((name) => ({
        username: name,
        room: "epilod-482917",
        position: 2894,
        fileName,
        fileDuration: fileName ? 2700 : undefined,
        isReady: ready,
        isController: false,
        isHost: false,
        fileMatch: fileName ? ("matched" as const) : ("noFile" as const),
      }));
    };

    if (variant === "peer" || variant === "stream") {
      useAppStore.setState({
        selectedFileName: null,
        selectedFilePath: null,
        roomEntryPrePlayEligible: false,
      });
      usePlayerStore.setState({
        loaded: false,
        paused: true,
        playerError: null,
        engineSurfaceVisible: false,
        frozenFrame: null,
      });
      useSyncStore.setState((s) => ({
        participants: [
          ...s.participants.map((p) => {
            if (p.username === "Noor") {
              return { ...p, fileName: undefined, fileDuration: undefined, isReady: false, isHost: false };
            }
            if (p.username === "Maya") {
              return { ...p, fileName: mediaName, fileDuration: 2700, isReady: true, isHost: true };
            }
            return { ...p, fileName: mediaName, fileDuration: 2700, isReady: true };
          }),
          ...buildExtraPeers(mediaName, true),
        ],
        roomControl: {
          hostControlActive: true,
          localIsHost: false,
          localIsAdmin: false,
          hostUsername: "Maya",
          adminUsernames: [],
        },
      }));
      useVoiceStore.setState({ joined: false, joining: false, roster: [], speakingPeers: [] });
      useStreamStore.setState({
        role: "idle",
        dataMode: "balanced",
        activeStream:
          variant === "stream"
            ? {
                sessionId: "showcase-room-stream",
                hostUsername: "Maya",
                mode: "remux",
                mediaName,
                durationSecs: 2700,
                segDurationMs: 3000,
                bitrateKbps: 1450,
              }
            : null,
      });
    } else {
      const isHostLocked = variant === "host-locked";
      const isVoice = variant === "voice";
      useAppStore.setState({
        selectedFileName: mediaName,
        selectedFilePath: `D:\\Shows\\The X-Files\\Season 3\\${mediaName}`,
        roomEntryPrePlayEligible: true,
      });
      usePlayerStore.setState({
        loaded: true,
        paused: true,
        positionSecs: 860,
        durationSecs: 2700,
        playerError: null,
        engineSurfaceVisible: false,
        frozenFrame: null,
      });
      useSyncStore.setState((s) => ({
        participants: [
          ...s.participants.map((p) => ({
            ...p,
            fileName: mediaName,
            fileDuration: 2700,
            isReady: true,
            isHost: isHostLocked ? p.username === "Maya" : p.username === "Noor",
            isController: isHostLocked ? p.username === "Maya" : p.isController,
            isAdmin: isHostLocked ? false : p.isAdmin,
          })),
          ...buildExtraPeers(mediaName, true),
        ],
        roomControl: isHostLocked
          ? {
              hostControlActive: true,
              localIsHost: false,
              localIsAdmin: false,
              hostUsername: "Maya",
              adminUsernames: [],
            }
          : {
              hostControlActive: false,
              localIsHost: true,
              localIsAdmin: false,
              hostUsername: "Noor",
              adminUsernames: ["Maya"],
            },
      }));
      useStreamStore.setState({
        role: "idle",
        dataMode: "balanced",
        activeStream: null,
      });
      if (isVoice) {
        useVoiceStore.setState({
          voiceEnabled: true,
          joined: true,
          joining: false,
          muted: false,
          deafened: false,
          localGateOpen: true,
          localLevelDb: -16,
          localSpeechProb: 0.94,
          speakingPeers: ["Maya"],
          streamStatus: "live",
          streamError: null,
          roster: [
            {
              username: "Maya",
              voiceId: 1,
              epoch: 1,
              inVoice: true,
              muted: false,
              deafened: false,
              transport: "directLan",
              relayVia: null,
              rttMs: 4,
              lossPct: 0,
              jitterMs: 1.2,
              bitrateKbps: 48,
              qualityBars: 4,
              healthReason: null,
              healthFix: null,
            },
            {
              username: "Tariq",
              voiceId: 2,
              epoch: 1,
              inVoice: true,
              muted: true,
              deafened: false,
              transport: "directWan",
              relayVia: null,
              rttMs: 28,
              lossPct: 0.1,
              jitterMs: 3.1,
              bitrateKbps: 48,
              qualityBars: 4,
              healthReason: null,
              healthFix: null,
            },
          ],
        });
      } else {
        useVoiceStore.setState({ joined: false, joining: false, roster: [], speakingPeers: [] });
      }
    }
  } else if (scene === "buffering") {
    const seekRaw = new URLSearchParams(window.location.search).get("seek");
    const seekSecs = seekRaw !== null && Number.isFinite(Number(seekRaw)) ? Number(seekRaw) : null;
    useStreamStore.setState({
      role: "viewer",
      isBufferingOverlay: true,
      bigSeekPendingSecs: seekSecs,
    });
    const renderMood = () => paintCinematicMoodyFrame();
    renderMood();
    window.setTimeout(renderMood, 80);
    window.addEventListener("resize", renderMood);
  } else if (scene === "notifications") {
    const params = new URLSearchParams(window.location.search);
    const variant = params.get("variant") ?? "action-success";
    const isArLang = params.get("lang") === "ar";
    useAppStore.getState().setLocale(isArLang ? "ar" : "en");
    syncDocumentLocale(isArLang ? "ar" : "en");
    useAppStore.setState({
      peerAvatars: {
        omar: "omar",
        maya: "maya",
        tariq: "kai",
      },
    });
    const renderMood = () => paintCinematicMoodyFrame();
    renderMood();
    window.setTimeout(renderMood, 80);
    window.addEventListener("resize", renderMood);

    const nStore = useNotificationStore.getState();
    nStore.clearAll();
    const applyVariant = () => {
      const ns = useNotificationStore.getState();
      ns.clearAll();
      if (variant === "error-warn") {
        ns.push(
          "error",
          isArLang
            ? "تعذّر بدء البث المباشر — تحقّق من الاتصال وأعد المحاولة."
            : "Could not start the live stream — check your connection and retry.",
          10000,
          "demo-err",
          { label: isArLang ? "إعادة المحاولة" : "Retry", onClick: () => undefined },
        );
        ns.push(
          "error",
          isArLang
            ? "تعذّر بدء البث المباشر — تحقّق من الاتصال وأعد المحاولة."
            : "Could not start the live stream — check your connection and retry.",
          10000,
          "demo-err",
          { label: isArLang ? "إعادة المحاولة" : "Retry", onClick: () => undefined },
        );
        ns.push(
          "warn",
          isArLang
            ? "اتصال Omar بطيء مؤقتاً — يتم خفض الجودة تلقائياً."
            : "Omar's connection is slow — lowering quality automatically.",
          10000,
          "demo-warn",
          undefined,
          "Omar",
        );
        ns.push(
          "warn",
          isArLang
            ? "تنبيه ثالث في طابور الانتظار"
            : "Queued warning waiting in overflow",
          10000,
          "demo-queued",
        );
        useSyncStore.setState({ partyBrb: null });
      } else if (variant === "peer-intermission") {
        ns.push(
          "info",
          isArLang
            ? "أوقف Omar الفيديو مؤقتاً لحين عودته"
            : "Omar paused the video while stepping away",
          10000,
          "peer-joined:Omar",
          undefined,
          "Omar",
        );
        ns.push(
          "info",
          isArLang
            ? "تم استئناف التشغيل من 05:44"
            : "Resumed from 05:44",
          10000,
          "demo-resume",
          { label: isArLang ? "من البداية" : "Start over", onClick: () => undefined },
        );
        useSyncStore.setState({
          partyBrb: {
            active: true,
            by: "Maya",
            durationSecs: 300,
            endsAtMs: Date.now() + 245_000,
            countdownSecs: 3,
          },
          participants: [
            {
              username: "Noor",
              room: "epilod-482917",
              position: 2894,
              fileName: selectedFileName,
              fileDuration: 6840,
              isReady: true,
              isController: true,
              isHost: true,
              fileMatch: "matched",
            },
            {
              username: "Maya",
              room: "epilod-482917",
              position: 2894,
              fileName: "Breaking.Bad.S05E05.Dead.Freight.2160p.REMUX.mkv",
              fileDuration: 6912,
              isReady: true,
              isController: true,
              isAdmin: true,
              fileMatch: "durationMismatch",
            },
          ],
        });
      } else if (variant === "single-align") {
        ns.push(
          "success",
          isArLang
            ? "تمت مزامنة الترجمة تلقائياً مع الجميع"
            : "Subtitles synced automatically with the party",
          10000,
          "demo-sub-ok",
        );
        useSyncStore.setState({
          alignMode: true,
          liveRoomPositionSecs: 2894,
          partyBrb: null,
        });
      } else {
        // action-success (default)
        ns.push(
          "info",
          isArLang
            ? "تم استئناف التشغيل من 05:44"
            : "Resumed from 05:44",
          10000,
          "demo-resume",
          { label: isArLang ? "من البداية" : "Start over", onClick: () => undefined },
        );
        ns.push(
          "success",
          isArLang
            ? "تم نسخ رمز الغرفة إلى الحافظة"
            : "Room code copied to clipboard",
          10000,
          "demo-copied",
        );
        useSyncStore.setState({ partyBrb: null });
      }
    };
    window.setTimeout(applyVariant, 220);
  } else {
    const bgUrl = defaultStillUrl(scene);
    const focalX = scene === "episodes" ? 0.16 : scene === "reactions" ? 0.62 : 0.45;
    window.setTimeout(() => {
      void paintVideoStill(bgUrl, focalX).catch(() => paintCinematicMoodyFrame());
    }, 120);

    window.addEventListener("resize", () => {
      void paintVideoStill(bgUrl, focalX).catch(() => paintCinematicMoodyFrame());
    });
  }

  seedOfficialRatingsCache({
    showKey: "stranger things",
    showTitle: "Stranger Things",
    source: "tvmaze",
    showRating: 8.6,
    episodes: {
      S02E01: 8.2,
      S02E02: 8.4,
      S02E03: 8.5,
      S02E04: 8.8,
      S02E05: 8.6,
    },
    updatedAt: Date.now(),
  });
  seedOfficialRatingsCache({
    showKey: "breaking bad",
    showTitle: "Breaking Bad",
    source: "tvmaze",
    showRating: 9.2,
    episodes: {
      S05E02: 8.8,
      S05E03: 8.9,
      S05E04: 9.0,
      S05E05: 9.7,
      S05E06: 9.1,
    },
    updatedAt: Date.now(),
  });

  if (scene === "episodes") {
    const rStore = useRatingStore.getState();
    const k1 = buildRatingKey("Stranger.Things.S02E01.MADMAX.mkv", 3100);
    const k2 = buildRatingKey("Stranger.Things.S02E02.Trick.or.Treat.Freak.mkv", 3200);
    if (k1) rStore.castLocalVote(k1, "Noor", "luna", 9, "Stranger.Things.S02E01.MADMAX.mkv");
    if (k2) rStore.castLocalVote(k2, "Noor", "luna", 10, "Stranger.Things.S02E02.Trick.or.Treat.Freak.mkv");
  }

  if (scene === "voice") {
    const params = new URLSearchParams(window.location.search);
    const mixParam = params.get("mix");
    const isPoorPing = params.get("poor") === "1";
    const isMismatchDemo = params.get("mismatch") === "1";
    if (isMismatchDemo) {
      useSyncStore.setState((s) => ({
        participants: s.participants.map((p) => {
          if (p.username === "Tariq") {
            return {
              ...p,
              fileName:
                "Harry.Potter.and.the.Order.of.the.Phoenix.2007.1080p.BluRay.x265.10bit.AAC5.1-[YTS.MX].mkv",
              fileMatch: "differentFile" as const,
              sourceRelation: "differentMedia" as const,
            };
          }
          if (p.username === "Omar") {
            return {
              ...p,
              fileName: "Breaking.Bad.S05E06.Buyout.1080p.WEB-DL.DDP5.1.H.264-NTb.mkv",
              fileMatch: "differentFile" as const,
              sourceRelation: "differentMedia" as const,
            };
          }
          return p;
        }),
      }));
    }
    const isMixed = mixParam === "1";
    const isIdleStage = mixParam === "idle";
    const isVoiceEmpty = mixParam === "0" || isIdleStage;
    if (isIdleStage) {
      usePlayerStore.setState({ loaded: false });
    }
    useChatStore.getState().setChatOpen(true);
    useVoiceStore.setState({
      voiceEnabled: true,
      joined: !isVoiceEmpty,
      joining: false,
      muted: false,
      deafened: false,
      localGateOpen: !isVoiceEmpty,
      localLevelDb: -16,
      localSpeechProb: 0.94,
      speakingPeers: isVoiceEmpty ? [] : isMixed ? ["Maya"] : ["Maya", "Tariq"],
      streamStatus: isVoiceEmpty ? "idle" : "live",
      streamError: null,
      roster: isVoiceEmpty
        ? []
        : [
        {
          username: "Maya",
          voiceId: 1,
          epoch: 1,
          inVoice: true,
          muted: false,
          deafened: false,
          transport: "directLan",
          relayVia: null,
          rttMs: 4,
          lossPct: 0,
          jitterMs: 1.2,
          bitrateKbps: 48,
          qualityBars: 4,
          healthReason: null,
          healthFix: null,
        },
        ...(isMixed
          ? []
          : [
              {
                username: "Tariq",
                voiceId: 2,
                epoch: 1,
                inVoice: true,
                muted: false,
                deafened: false,
                transport: "directWan" as const,
                relayVia: null,
                rttMs: isPoorPing ? 204 : 28,
                lossPct: isPoorPing ? 6 : 0.2,
                jitterMs: isPoorPing ? 18.4 : 3.1,
                bitrateKbps: 48,
                qualityBars: isPoorPing ? 1 : 4,
                healthReason: null,
                healthFix: null,
              },
              {
                username: "Omar",
                voiceId: 3,
                epoch: 1,
                inVoice: true,
                muted: true,
                deafened: false,
                transport: "relayed" as const,
                relayVia: "Maya",
                rttMs: 62,
                lossPct: 0.8,
                jitterMs: 7.4,
                bitrateKbps: 32,
                qualityBars: 3,
                healthReason: null,
                healthFix: null,
              },
            ]),
      ],
    });
  }

  if (scene === "rating") {
    const ratingKey = buildRatingKey(selectedFileName, 6840);
    if (ratingKey) {
      const rStore = useRatingStore.getState();
      rStore.resetSession();
      rStore.openForKey(ratingKey, selectedFileName.replace(/\.[^.]+$/, ""));
      rStore.castLocalVote(ratingKey, "Noor", "luna", 9, selectedFileName);
      rStore.receivePeerVote(ratingKey, "Maya", "maya", 9);
      rStore.receivePeerVote(ratingKey, "Tariq", "kai", 8);
      rStore.receivePeerVote(ratingKey, "Omar", "fox", 10);
    }
  }

  if (scene === "skip-intro") {
    usePlayerStore.setState({
      loaded: true,
      paused: false,
      positionSecs: 48,
      durationSecs: 2640,
    });
    useIntroStore.setState({
      videoKey: "showcase-skip-intro",
      segments: [
        {
          kind: "intro",
          startSecs: 30,
          endSecs: 118,
          skipTargetSecs: 118,
          source: "chapter",
          confidence: "high",
          similarity: 0.96,
          matchedEpisodes: 4,
          label: "Opening Theme",
        },
      ],
      outro: null,
      manualIntro: null,
    });
  }

  if (scene === "next-episode") {
    usePlayerStore.setState({
      loaded: true,
      paused: false,
      positionSecs: 2630,
      durationSecs: 2640,
    });
  }

  if (scene === "mismatch") {
    useSyncStore.setState({
      participants: [
        {
          username: "Noor",
          room: "epilod-482917",
          position: 2894,
          fileName: selectedFileName,
          fileDuration: 6840,
          isReady: true,
          isController: true,
          isHost: true,
          fileMatch: "matched",
        },
        {
          username: "Maya",
          room: "epilod-482917",
          position: 2894,
          fileName: "Breaking.Bad.S05E05.Dead.Freight.2160p.REMUX.mkv",
          fileDuration: 6912,
          isReady: true,
          isController: true,
          isAdmin: true,
          fileMatch: "durationMismatch",
        },
      ],
    });
  }

  if (scene === "reactions") {
    const fire = () => {
      enqueueReactionBurst({ username: "Maya", avatarId: "maya", emoji: "🔥", count: 1 });
      window.setTimeout(() => {
        enqueueReactionBurst({ username: "Omar", avatarId: "omar", emoji: "😮", count: 1 });
      }, 280);
      window.setTimeout(() => {
        enqueueReactionBurst({ username: "Noor", avatarId: "luna", emoji: "❤️", count: 1, isSelf: true });
      }, 560);
    };
    window.setTimeout(fire, 250);
    if (reactionIntervalId !== null) window.clearInterval(reactionIntervalId);
    reactionIntervalId = window.setInterval(fire, 1800);
  }
}

export function applyFriendsShowcaseIfRequested(): boolean {
  if (!import.meta.env.DEV || typeof window === "undefined") return false;
  const params = new URLSearchParams(window.location.search);
  const mode = params.get("showcase");
  if (
    mode !== "friends" &&
    mode !== "friends-chat" &&
    mode !== "friends-peek" &&
    mode !== "friends-invite"
  ) {
    return false;
  }

  const now = Date.now();
  const minaId = "w_a1b2c3d4e5f6a7b8c9d0e1f2";
  const omarId = "w_b2c3d4e5f6a7b8c9d0e1f2a3";
  const noorId = "w_c3d4e5f6a7b8c9d0e1f2a3b4";
  const salmaId = "w_d4e5f6a7b8c9d0e1f2a3b4c5";
  const tariqId = "w_e5f6a7b8c9d0e1f2a3b4c5d6";

  useAppStore.setState({
    username: "Ahmed",
    avatarId: "leo",
  });

  useWatchTogetherStore.setState({
    byWatcherId: {
      [minaId]: {
        watcherId: minaId,
        totalSeconds: 14 * 3600 + 25 * 60,
        sessionsCount: 11,
        currentSessionSeconds: 5400,
        longestSessionSeconds: 3 * 3600 + 15 * 60,
        recentTitleKeys: ["severance s02e01", "dune part two", "breaking bad s05e05", "interstellar"],
        firstWatchedAt: now - 42 * 86_400_000,
        lastWatchedAt: now - 3600_000,
        lastTickAt: now - 3600_000,
        lastRoomCode: "482917",
      },
    },
  });

  useFriendsStore.setState({
    myHandle: "Ahmed#4821",
    drawerOpen: mode !== "friends-peek" && mode !== "friends-invite",
    activeChatPeerId: mode === "friends-chat" ? minaId : null,
    firstUnreadMsgIdByPeer: mode === "friends-chat" ? { [minaId]: "demo-dm-3" } : {},
    activeDmPeek:
      mode === "friends-peek"
        ? {
            id: "demo-peek-1",
            kind: "dm",
            fromWatcherId: minaId,
            fromUsername: "Mina",
            fromAvatarId: "maya",
            preview: "Starting Severance S02E01 in 2 mins! Ready?",
            createdAt: now,
          }
        : null,
    friends: [
      {
        watcherId: minaId,
        username: "Mina",
        avatarId: "maya",
        online: true,
        inRoom: true,
        mediaLabel: "Severance · S02E01",
        lastSeenAt: now - 10_000,
        unreadCount: 2,
        lastMessagePreview: "Watch Party · Severance · S02E01",
        lastMessageAt: now - 40_000,
        peerReadUpToTs: now - 15_000,
        typingAt: null,
      },
      {
        watcherId: omarId,
        username: "Omar",
        avatarId: "omar",
        online: true,
        inRoom: false,
        mediaLabel: "",
        lastSeenAt: now - 30_000,
        unreadCount: 1,
        lastMessagePreview: "Are we watching Dune tonight?",
        lastMessageAt: now - 180_000,
        peerReadUpToTs: now - 200_000,
        typingAt: null,
      },
      {
        watcherId: noorId,
        username: "Noor",
        avatarId: "luna",
        online: false,
        inRoom: false,
        mediaLabel: "",
        lastSeenAt: now - 3_500_000,
        unreadCount: 0,
        lastMessagePreview: "See you tomorrow!",
        lastMessageAt: now - 3_600_000,
        peerReadUpToTs: now - 3_500_000,
        typingAt: null,
      },
    ],
    incomingRequests: [
      {
        fromWatcherId: salmaId,
        fromUsername: "Salma",
        fromAvatarId: "nova",
        sentAt: now - 120_000,
      },
    ],
    threadsByPeer: {
      [minaId]: {
        loaded: true,
        hasMore: false,
        loadingMore: false,
        messages: [
          {
            id: "demo-dm-1",
            sender: "Mina",
            avatarId: "maya",
            text: "Hey Ahmed! Ready for episode 1?",
            isSelf: false,
            timestampMs: now - 360_000,
            reactions: {},
            kind: "text",
          },
          {
            id: "demo-dm-1b",
            sender: "Mina",
            avatarId: "maya",
            text: "Starting in a minute if you are free",
            isSelf: false,
            timestampMs: now - 330_000,
            reactions: {},
            kind: "text",
          },
          {
            id: "demo-dm-2",
            sender: "Ahmed",
            avatarId: "leo",
            text: "Give me 2 mins, grabbing popcorn",
            isSelf: true,
            timestampMs: now - 210_000,
            editedAtMs: now - 190_000,
            reactions: { "❤️": ["Mina"] },
            kind: "text",
            delivery: "read",
          },
          {
            id: "demo-dm-3",
            sender: "Mina",
            avatarId: "maya",
            text: "Join me in Watch Party Room 482915 — Severance · S02E01",
            isSelf: false,
            timestampMs: now - 90_000,
            reactions: {},
            kind: "partyInvite",
            invite: {
              roomName: "482915",
              roomNickname: "Severance Night",
              literalRoom: false,
              mediaTitle: "Severance · S02E01",
            },
          },
          {
            id: "demo-dm-4",
            sender: "Ahmed",
            avatarId: "leo",
            text: "Joining right now!",
            isSelf: true,
            timestampMs: now - 40_000,
            reactions: {},
            kind: "text",
            delivery: "read",
          },
        ],
      },
    },
  });

  useRecentWatchersStore.setState({
    incomingInvites:
      mode === "friends-invite"
        ? [
            {
              inviteId: "demo-invite-1",
              fromWatcherId: minaId,
              fromUsername: "Mina",
              fromAvatarId: "maya",
              roomName: "482915",
              roomNickname: "Severance Night",
              literalRoom: false,
              mediaTitle: "Severance · S02E01",
              sentAt: now,
              receivedAt: now,
              expiresAt: now + 30_000,
            },
          ]
        : [],
    watchers: [
      {
        watcherId: tariqId,
        inviteCap: "11223344556677889900aabbccddeeff",
        username: "Tariq",
        avatarId: "kai",
        lastSeenAt: now - 600_000,
        lastRoomCode: "482915",
      },
    ],
  });

  return true;
}
