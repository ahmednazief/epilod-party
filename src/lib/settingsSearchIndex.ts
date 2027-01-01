import type { SettingsTab } from "../store/useAppStore";

export interface SettingsSearchItem {
  id: string;
  tab: SettingsTab;
  titleEn: string;
  titleAr: string;
  keywords: string;
}

export const SETTINGS_SEARCH_INDEX: ReadonlyArray<SettingsSearchItem> = [
  // Profile
  { id: "display-name", tab: "profile", titleEn: "Display Name", titleAr: "الاسم المعروض", keywords: "username profile name nickname اسم حساب ملف" },
  { id: "avatar", tab: "profile", titleEn: "Avatar & Studio", titleAr: "الصورة الرمزية", keywords: "avatar icon picture studio customize صورة افاتار" },
  { id: "discord-recovery", tab: "storage", titleEn: "Discord Backup & Recovery", titleAr: "الربط والاستعادة عبر Discord", keywords: "discord oauth backup recovery restore sync vault ربط استعادة ديسكورد نسخة" },

  // Appearance
  { id: "language", tab: "appearance", titleEn: "Language", titleAr: "اللغة", keywords: "language english arabic rtl locale لغة عربي انجليزي" },
  { id: "play-bar-style", tab: "appearance", titleEn: "Play Bar Style", titleAr: "نمط شريط التشغيل", keywords: "play bar floating full width transport شريط التشغيل عائم كامل" },
  { id: "play-bar-opacity", tab: "appearance", titleEn: "Play Bar Opacity", titleAr: "شفافية شريط التشغيل", keywords: "play bar opacity transparency glass شفافية شريط التشغيل" },
  { id: "calm-motion", tab: "appearance", titleEn: "Calm Motion", titleAr: "حركة هادئة", keywords: "animation reduce motion calm حركة انيميشن تقليل" },
  { id: "low-power", tab: "appearance", titleEn: "Low Power Mode", titleAr: "وضع توفير الطاقة", keywords: "performance battery gpu blur low power طاقة اداء بطارية" },

  // Playback
  { id: "skip-intro-mode", tab: "playback", titleEn: "Skip Intro", titleAr: "تخطي المقدمة", keywords: "skip intro opening op تخطي مقدمة شارة" },
  { id: "outro-next-mode", tab: "playback", titleEn: "Next Episode on Outro", titleAr: "الحلقة التالية عند النهاية", keywords: "outro next episode autoplay نهاية حلقة تالية" },
  { id: "remember-position", tab: "playback", titleEn: "Remember Playback Position", titleAr: "تذكّر موضع المشاهدة", keywords: "resume continue watching timestamp موضع استكمال تذكر" },
  { id: "track-watched", tab: "playback", titleEn: "Track Watched Episodes", titleAr: "تتبع الحلقات المُشاهدة", keywords: "history progress episodes watched تتبع حلقات مشاهدة" },
  { id: "outro-rating", tab: "playback", titleEn: "Outro Rating Vote (1–10)", titleAr: "تقييم نهاية الحلقة (1–10)", keywords: "rate rating vote score outro تقييم تصويت حلقة" },
  { id: "seekbar-thumbs", tab: "playback", titleEn: "Seekbar Thumbnail Previews", titleAr: "معاينة مصغرة على شريط التقديم", keywords: "thumbnail preview scrubber seekbar معاينة مصغرة شريط التقديم" },
  { id: "auto-fetch-subs", tab: "playback", titleEn: "Auto-Fetch Subtitles", titleAr: "جلب الترجمة تلقائياً", keywords: "auto fetch download subtitles ترجمة جلب تلقائي" },
  { id: "preferred-sub-langs", tab: "playback", titleEn: "Preferred Subtitle Language", titleAr: "لغة الترجمة المفضلة", keywords: "preferred subtitle language arabic english لغة ترجمة مفضلة" },
  { id: "subtitle-font", tab: "playback", titleEn: "Subtitle Font & Style", titleAr: "خط وتنسيق الترجمة", keywords: "subtitle font size color bold ترجمة خط حجم لون" },
  { id: "bold-subtitles", tab: "playback", titleEn: "Bold Subtitle Font", titleAr: "خط ترجمة عريض (Bold)", keywords: "bold subtitle weight ترجمة عريض" },
  { id: "override-fansubs", tab: "playback", titleEn: "Override Styled Fansubs", titleAr: "توحيد تنسيق الترجمات الملوّنة", keywords: "ass ssa fansub override style ترجمة ملونة توحيد" },
  { id: "arabic-punctuation", tab: "playback", titleEn: "Fix Arabic Punctuation", titleAr: "ضبط علامات الترقيم العربية", keywords: "arabic punctuation rtl subtitle ترقيم عربي ترجمة" },
  { id: "opensubtitles-key", tab: "playback", titleEn: "OpenSubtitles API Key", titleAr: "مفتاح OpenSubtitles API", keywords: "opensubtitles api key subtitle مفتاح ترجمة" },
  { id: "global-shortcuts", tab: "playback", titleEn: "Global Shortcuts", titleAr: "اختصارات عامة", keywords: "global hotkey keyboard shortcuts اختصارات كيبورد عامة" },
  { id: "video-osd", tab: "playback", titleEn: "On-Screen Video Notices (OSD)", titleAr: "تنبيهات داخل الفيديو (OSD)", keywords: "osd overlay notice video تنبيهات فيديو" },
  { id: "watch-history", tab: "playback", titleEn: "Clear Watch History", titleAr: "مسح سجل المشاهدة", keywords: "clear watch history resume progress مسح سجل مشاهدة" },

  // Party & Privacy
  { id: "floating-reactions", tab: "party", titleEn: "Floating Reactions", titleAr: "التفاعلات العائمة", keywords: "emoji reactions floating تفاعلات ايموجي عائمة" },
  { id: "ambient-chat-peeks", tab: "party", titleEn: "Ambient Chat Peeks", titleAr: "معاينات الدردشة العائمة", keywords: "chat peeks popup overlay دردشة معاينة رسائل" },
  { id: "save-chat-history", tab: "party", titleEn: "Save Chat History", titleAr: "حفظ سجل الدردشة", keywords: "chat history save local سجل دردشة حفظ" },
  { id: "party-sound-cues", tab: "party", titleEn: "Party Sound Cues", titleAr: "أصوات أحداث الغرفة", keywords: "sound cues join leave sfx صوت غرفة تنبيه" },
  { id: "streamer-mode", tab: "party", titleEn: "Streamer Mode", titleAr: "وضع البث (Streamer Mode)", keywords: "streamer privacy hide room code obs بث خصوصية اخفاء" },
  { id: "private-file-titles", tab: "party", titleEn: "Private File Titles", titleAr: "إخفاء أسماء الملفات", keywords: "privacy filename hide private اخفاء اسم ملف خصوصية" },
  { id: "auto-fix-fps", tab: "party", titleEn: "Auto-Fix FPS Mismatch", titleAr: "ضبط فرق معدل الإطارات تلقائياً", keywords: "fps sync frame rate mismatch معدل الاطارات ضبط" },
  { id: "start-when-ready", tab: "party", titleEn: "Start When All Ready", titleAr: "التشغيل عند استعداد الجميع", keywords: "ready auto play start استعداد تشغيل جماعي" },
  { id: "pause-on-leave", tab: "party", titleEn: "Pause When Someone Leaves", titleAr: "الإيقاف عند مغادرة عضو", keywords: "pause leave disconnect ايقاف مغادرة" },
  { id: "auto-mini-mode", tab: "party", titleEn: "Auto Mini Mode", titleAr: "الوضع المصغّر التلقائي", keywords: "mini mode pip window مصغر نافذة" },
  { id: "minimize-to-tray", tab: "party", titleEn: "Minimize to System Tray", titleAr: "التصغير إلى شريط النظام", keywords: "tray close background minimize تصغير شريط النظام خلفية" },
  { id: "discord-rpc", tab: "party", titleEn: "Discord Rich Presence", titleAr: "حالة النشاط على Discord", keywords: "discord rpc rich presence status ديسكورد نشاط حالة" },
  { id: "discord-allow-join", tab: "party", titleEn: "Allow Join via Discord", titleAr: "السماح بالانضمام من Discord", keywords: "discord invite join rpc انضمام دعوة ديسكورد" },
  { id: "analytics", tab: "party", titleEn: "Anonymous Diagnostics Telemetry", titleAr: "إحصائيات الاستخدام المجهولة", keywords: "analytics telemetry privacy stats احصائيات خصوصية" },

  // Notifications
  { id: "notif-enable", tab: "notifications", titleEn: "Enable Notifications", titleAr: "تفعيل الإشعارات", keywords: "notifications master toggle اشعارات تفعيل" },
  { id: "notif-friend-requests", tab: "notifications", titleEn: "Friend Requests", titleAr: "طلبات الصداقة", keywords: "friend request notifications طلبات صداقة" },
  { id: "notif-friend-updates", tab: "notifications", titleEn: "Friend Accepted & Updates", titleAr: "قبول الصداقة والتحديثات", keywords: "friend accepted updates قبول صداقة" },
  { id: "notif-dm", tab: "notifications", titleEn: "Direct Messages", titleAr: "الرسائل الخاصة", keywords: "dm direct messages private رسائل خاصة" },
  { id: "notif-invites", tab: "notifications", titleEn: "Party Invitations", titleAr: "دعوات المشاهدة", keywords: "party invite room دعوات مشاهدة غرفة" },
  { id: "notif-room-events", tab: "notifications", titleEn: "Room Activity & Events", titleAr: "نشاط وأحداث الغرفة", keywords: "room events activity نشاط احداث" },
  { id: "notif-playback", tab: "notifications", titleEn: "Playback & Episode Updates", titleAr: "تحديثات التشغيل والحلقات", keywords: "playback episode updates تشغيل حلقات" },
  { id: "notif-desktop", tab: "notifications", titleEn: "Windows Desktop Notifications", titleAr: "إشعارات ويندوز", keywords: "windows desktop toast notifications اشعارات ويندوز" },
  { id: "notif-sounds", tab: "notifications", titleEn: "Notification Sounds", titleAr: "أصوات الإشعارات", keywords: "sound chime alert notifications صوت اشعارات" },
  { id: "notif-streamer-privacy", tab: "notifications", titleEn: "Streamer Privacy (Hide DM Previews)", titleAr: "إخفاء نص الرسائل في الإشعارات", keywords: "streamer hide preview dm privacy اخفاء نص رسائل" },

  // Voice & Audio
  { id: "voice-enable", tab: "voice", titleEn: "Enable Voice Chat", titleAr: "تفعيل المحادثة الصوتية", keywords: "voice mic chat enable صوت مايك محادثة" },
  { id: "voice-auto-sens", tab: "voice", titleEn: "Auto-Sensitivity", titleAr: "حساسية تلقائية", keywords: "sensitivity threshold gate mic حساسية تلقائية مايك" },
  { id: "voice-isolate", tab: "voice", titleEn: "Isolate My Voice (Noisy Room)", titleAr: "عزل صوتي (للغرف المزدحمة)", keywords: "noise suppression isolate rnnoise filter عزل ضوضاء" },
  { id: "voice-ptt-focus", tab: "voice", titleEn: "Only When Epilod Is Focused", titleAr: "فقط عندما يكون Epilod نشطاً", keywords: "ptt push to talk focused hotkey زر التحدث" },
  { id: "voice-echo", tab: "voice", titleEn: "Echo Protection", titleAr: "حماية من الصدى", keywords: "echo cancellation feedback صدى حماية" },
  { id: "voice-hw-aec", tab: "voice", titleEn: "Windows Hardware AEC", titleAr: "إلغاء الصدى عبر ويندوز", keywords: "aec hardware communications windows الغاء صدى ويندوز" },
  { id: "voice-p2p-relay", tab: "voice", titleEn: "Allow P2P Voice Relay", titleAr: "السماح بتمرير الصوت P2P", keywords: "p2p relay turn voice تمرير صوت" },
  { id: "voice-data-saver", tab: "voice", titleEn: "Voice Data Saver (28 kbps)", titleAr: "توفير بيانات الصوت", keywords: "data saver bandwidth bitrate 28kbps توفير بيانات صوت" },

  // Storage & Backup
  { id: "storage-backup", tab: "storage", titleEn: "Storage, Cache & Backups", titleAr: "التخزين والنسخ الاحتياطي", keywords: "storage cache export import backup chat history تخزين ذاكرة مؤقتة نسخة احتياطية سجل" },
  { id: "active-sessions", tab: "storage", titleEn: "Linked Devices & Active Sessions", titleAr: "الأجهزة المتصلة والجلسات النشطة", keywords: "devices sessions revoke sign out linked اجهزة جلسات تسجيل خروج" },
  { id: "webview-permissions", tab: "storage", titleEn: "WebView Permissions", titleAr: "أذونات المتصفح المضمّن", keywords: "webview permissions reset microphone camera اذونات صلاحيات متصفح" },

  // Updates
  { id: "updates-section", tab: "updates", titleEn: "App Updates & Auto-Download", titleAr: "التحديثات والتنزيل التلقائي", keywords: "update version patch download install تحديث اصدار تنزيل" },

  // Server
  { id: "server-endpoint", tab: "server", titleEn: "Connection & Server Endpoint", titleAr: "عنوان الخادم والاتصال", keywords: "server endpoint host url connection خادم سيرفر اتصال" },
  { id: "server-lan-smb", tab: "server", titleEn: "Allow Shared LAN Folders (UNC / SMB)", titleAr: "السماح بمجلدات الشبكة المحلية", keywords: "lan smb unc shared folders شبكة محلية مجلدات" },
  { id: "media-library-folders", tab: "server", titleEn: "Media Library Folders", titleAr: "مجلدات مكتبة الوسائط", keywords: "media library folders scan local مجلدات مكتبة وسائط" },

  // Diagnostics
  { id: "diagnostics-logs", tab: "logs", titleEn: "Diagnostics & Logs", titleAr: "التشخيص والسجلات", keywords: "logs debug diagnostics copy export سجل تشخيص اخطاء" },
];

function normalizeSearchText(input: string): string {
  return input
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, "") // strip Arabic diacritics
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .trim();
}

export function searchSettings(query: string): SettingsSearchItem[] {
  const norm = normalizeSearchText(query);
  if (!norm) return [];
  const tokens = norm.split(/\s+/).filter(Boolean);
  return SETTINGS_SEARCH_INDEX.filter((item) => {
    const haystack = normalizeSearchText(
      `${item.titleEn} ${item.titleAr} ${item.keywords} ${item.tab}`,
    );
    return tokens.every((tok) => haystack.includes(tok));
  });
}
