import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useAnimatedPresence } from "../../lib/useAnimatedPresence";
import { useModalFocusTrap } from "../../lib/useModalFocusTrap";
import {
  AppCloseIcon,
  AppDiscordBrandIcon,
  AppLockIcon,
  AppRecoveryCloudRestoreIcon,
  AppRecoveryFriendsIcon,
  AppRecoveryProgressIcon,
  AppRecoveryRatingsIcon,
} from "./AppIcons";
import { Button } from "./Button";
import { GlassHoverTip } from "./GlassHoverTip";
import { LogoMark } from "./LogoMark";

type GuideStep = 0 | 1 | 2;

interface DiscordRecoveryGuideModalProps {
  open: boolean;
  dir: "ltr" | "rtl";
  isAr: boolean;
  onClose: () => void;
}

const STEP_TITLES = {
  en: [
    "Approve once in Discord",
    "Everything stays backed up",
    "Restore on any PC",
  ],
  ar: [
    "وافق مرة واحدة في المتصفح",
    "كل بياناتك محفوظة تلقائيًا",
    "استعد حسابك على أي جهاز",
  ],
} as const;

export function DiscordRecoveryGuideModal({
  open,
  dir,
  isAr,
  onClose,
}: DiscordRecoveryGuideModalProps) {
  const [step, setStep] = useState<GuideStep>(0);
  const presence = useAnimatedPresence(open, 200);
  const sheetRef = useRef<HTMLDivElement | null>(null);

  useModalFocusTrap(open && !presence.exiting, sheetRef);

  useEffect(() => {
    if (open) setStep(0);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, onClose]);

  if (!presence.mounted || typeof document === "undefined") return null;

  const titles = isAr ? STEP_TITLES.ar : STEP_TITLES.en;

  return createPortal(
    <div
      className="fixed inset-0 z-[110] flex items-center justify-center p-4"
      role="dialog"
      dir={dir}
      aria-modal="true"
      aria-label={isAr ? "كيف يعمل الربط مع Discord\u200F؟" : "How Discord Recovery Works"}
    >
      <div
        aria-hidden="true"
        onClick={() => {
          if (!presence.exiting) onClose();
        }}
        className={`ep-modal-backdrop ${
          presence.exiting ? "anim-backdrop-out pointer-events-none" : "anim-backdrop-in"
        } fixed inset-0`}
      />

      <div
        ref={sheetRef}
        tabIndex={-1}
        className={`ep-glass-sheet ${
          presence.exiting ? "anim-modal-out" : "anim-modal-in"
        } relative z-10 w-full max-w-[430px] rounded-[26px] p-6 space-y-5 focus:outline-none`}
      >
        {/* Minimal Header */}
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-0.5 text-start min-w-0">
            <div className="text-[11px] font-medium text-white/45">
              {isAr ? `الخطوة ${step + 1} من 3` : `Step ${step + 1} of 3`}
            </div>
            <h3 className="text-[15.5px] font-semibold text-white tracking-[-0.01em] leading-snug">
              {titles[step]}
            </h3>
          </div>
          <GlassHoverTip label={isAr ? "إغلاق" : "Close"}>
            <button
              type="button"
              onClick={onClose}
              aria-label={isAr ? "إغلاق" : "Close"}
              className="ep-bar-icon-btn ep-press w-7 h-7 rounded-full flex items-center justify-center text-white/55 hover:text-white cursor-pointer shrink-0"
            >
              <AppCloseIcon size={12} />
            </button>
          </GlassHoverTip>
        </div>

        {/* Step Body */}
        <div key={step} className="anim-tab-in">
          {step === 0 && (
            <div className="space-y-4">
              {/* Single clean authentic Discord OAuth card */}
              <div className="rounded-2xl bg-[#313338] overflow-hidden shadow-[0_14px_34px_rgba(0,0,0,0.42)]">
                {/* Quiet domain bar */}
                <div
                  dir="ltr"
                  className="bg-[#2B2D31] px-3.5 py-2 flex items-center justify-center gap-1.5 text-[10.5px] text-white/55 font-mono"
                >
                  <AppLockIcon size={10} className="text-emerald-400 shrink-0" />
                  <span className="truncate">discord.com/oauth2/authorize</span>
                </div>

                {/* App ↔ Discord pairing */}
                <div className="px-5 py-5 space-y-3.5">
                  <div dir="ltr" className="flex items-center justify-center gap-3.5">
                    <LogoMark size={32} />
                    <div className="flex items-center gap-1.5" aria-hidden="true">
                      <span className="w-1 h-1 rounded-full bg-white/25" />
                      <span className="w-1 h-1 rounded-full bg-white/40" />
                      <span className="w-1 h-1 rounded-full bg-white/25" />
                    </div>
                    <div className="w-8 h-8 rounded-full bg-[#5865F2] text-white flex items-center justify-center shrink-0">
                      <AppDiscordBrandIcon size={17} />
                    </div>
                  </div>

                  <div className="text-center space-y-1">
                    <div className="text-[13.5px] font-semibold text-white">Epilod Party</div>
                    <div className="text-[11.5px] text-[#B5BAC1]">
                      {isAr
                        ? "الاسم والصورة فقط"
                        : "Username & avatar only"}
                    </div>
                  </div>
                </div>

                {/* Authentic flat footer */}
                <div className="bg-[#2B2D31] px-4 py-2.5 flex items-center justify-between">
                  <span className="text-[11.5px] text-[#949BA4]">
                    {isAr ? "إلغاء" : "Cancel"}
                  </span>
                  <span className="px-4 py-1.5 rounded-[5px] bg-[#5865F2] text-white text-[11.5px] font-medium">
                    Authorize
                  </span>
                </div>
              </div>

              <p className="text-[12px] text-white/55 leading-relaxed text-start">
                {isAr
                  ? "تفتح صفحة Discord الرسمية في متصفحك لربط حسابك وحفظ بياناتك تلقائيًا."
                  : "Official Discord opens in your browser to link your account and keep your data backed up."}
              </p>
            </div>
          )}

          {step === 1 && (
            <div className="space-y-4">
              {/* Unboxed calm list with bespoke multi-stop gradient icons */}
              <div className="space-y-4 py-1">
                <div className="flex items-center gap-3.5">
                  <AppRecoveryFriendsIcon size={32} className="shrink-0" />
                  <div className="min-w-0 text-start">
                    <div className="text-[13px] font-medium text-white leading-snug">
                      {isAr ? "الأصدقاء والرسائل الخاصة" : "Friends & direct messages"}
                    </div>
                    <div className="text-[11.5px] text-white/50 leading-snug">
                      {isAr ? "قائمتك ومحادثاتك محفوظة بالكامل" : "Your list and chats stay intact"}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-3.5">
                  <AppRecoveryRatingsIcon size={32} className="shrink-0" />
                  <div className="min-w-0 text-start">
                    <div className="text-[13px] font-medium text-white leading-snug">
                      {isAr ? "تقييمات الأفلام والحلقات" : "Movie & episode ratings"}
                    </div>
                    <div className="text-[11.5px] text-white/50 leading-snug">
                      {isAr ? "كل تقييماتك وملاحظاتك كما هي" : "Every score you gave stays synced"}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-3.5">
                  <AppRecoveryProgressIcon size={32} className="shrink-0" />
                  <div className="min-w-0 text-start">
                    <div className="text-[13px] font-medium text-white leading-snug">
                      {isAr ? "سجل المشاهدة ومكان التوقف" : "Watch history & resume point"}
                    </div>
                    <div className="text-[11.5px] text-white/50 leading-snug">
                      {isAr ? "كمّل من نفس الدقيقة اللي وقفت عندها" : "Pick up from the exact minute"}
                    </div>
                  </div>
                </div>
              </div>

              <p className="text-[11.5px] text-white/50 leading-relaxed text-start pt-1">
                {isAr
                  ? "تُشفّر نسختك تلقائيًا دون كلمة سر تحفظها. في الوضع التلقائي يحفظ Epilod مفتاح الاستعادة محمياً بحساب Discord المرتبط (هذا الوضع ليس zero-knowledge)."
                  : "Encrypted automatically with no separate password to remember. In Auto mode, Epilod escrows the recovery key protected by your linked Discord account (not zero-knowledge)."}
              </p>
            </div>
          )}

          {step === 2 && (
            <div className="flex flex-col items-center text-center py-3 space-y-4">
              <AppRecoveryCloudRestoreIcon
                size={56}
                className="drop-shadow-[0_6px_20px_rgba(88,101,242,0.4)]"
              />

              <div className="text-[12px] font-medium text-[#b4bdfb] leading-relaxed">
                {isAr
                  ? "الإعدادات ← التخزين ← استعادة حساب سابق"
                  : "Settings → Storage → Restore existing"}
              </div>

              <p className="text-[12px] text-white/60 leading-relaxed max-w-[330px]">
                {isAr ? (
                  <>
                    لو نزّلت ويندوز جديد أو غيّرت جهازك، اضغط{" "}
                    <bdi className="font-medium text-white/85">Authorize</bdi> في{" "}
                    <bdi>Discord</bdi> وهيرجع حسابك كامل في ثوانٍ.
                  </>
                ) : (
                  "If you reinstall Windows or switch PCs, just click Authorize in Discord and your whole account returns in seconds."
                )}
              </p>
            </div>
          )}
        </div>

        {/* Minimal Footer */}
        <div className="flex items-center justify-between pt-1">
          <div className="flex items-center gap-1.5" aria-label={isAr ? "الخطوات" : "Steps"}>
            {([0, 1, 2] as const).map((idx) => (
              <button
                key={idx}
                type="button"
                onClick={() => setStep(idx)}
                aria-label={isAr ? `الخطوة ${idx + 1}` : `Step ${idx + 1}`}
                aria-current={step === idx ? "step" : undefined}
                className={`h-1.5 rounded-full cursor-pointer transition-all duration-200 ${
                  step === idx ? "w-5 bg-[#8ea0ff]" : "w-1.5 bg-white/20 hover:bg-white/40"
                }`}
              />
            ))}
          </div>

          <div className="flex items-center gap-1.5">
            {step > 0 && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setStep((prev) => Math.max(0, prev - 1) as GuideStep)}
              >
                {isAr ? "السابق" : "Back"}
              </Button>
            )}
            <Button
              variant="discord"
              size="sm"
              onClick={() => {
                if (step < 2) setStep((prev) => (prev + 1) as GuideStep);
                else onClose();
              }}
            >
              {step < 2 ? (isAr ? "التالي" : "Next") : isAr ? "فهمت" : "Got it"}
            </Button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
