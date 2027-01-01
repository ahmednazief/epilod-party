import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MutableRefObject,
} from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../../../i18n";
import { isTextEntryElement } from "../../../lib/shortcuts";
import { useAnimatedPresence } from "../../../lib/useAnimatedPresence";
import { useModalFocusTrap } from "../../../lib/useModalFocusTrap";
import { requestConfirm, useConfirmStore } from "../../../store/useConfirmStore";
import { AnimatedCollapse } from "../AnimatedCollapse";
import {
  AppBackdropIcon,
  AppCheckIcon,
  AppCloseIcon,
  AppExtrasIcon,
  AppEyeIcon,
  AppGlassesIcon,
  AppHairIcon,
  AppOutfitIcon,
  AppResetIcon,
  AppShuffleIcon,
  AppSkinIcon,
  AppSmileIcon,
  AppUndoArrowIcon,
} from "../AppIcons";
import { GlassHoverTip } from "../GlassHoverTip";
import { SegmentedTabs, type SegmentedTabItem } from "../SegmentedTabs";
import { localizeAvatarLabel } from "./customAvatarLabelsAr";
import { CustomAvatarSvgContent, type AvatarMannequinMode } from "./CustomAvatarRenderer";
import {
  ACC_COLORS,
  BG_THEMES,
  BROW_STYLES,
  coerceHairForBase,
  decodeCustomAvatar,
  encodeCustomAvatar,
  EYE_COLORS,
  EYE_STYLES,
  EYEWEAR_OPTIONS,
  FACIAL_HAIR_STYLES,
  getHairStyleLabel,
  HAIR_COLORS,
  HAIR_STYLES,
  HEADWEAR_OPTIONS,
  HIJAB_COLORS,
  isHijabStyle,
  MOUTH_STYLES,
  OUTFIT_COLORS,
  OUTFIT_STYLES,
  randomizeCustomRecipe,
  SKIN_TONES,
  type AvatarBase,
  type ColorOption,
  type CustomAvatarId,
  type CustomAvatarRecipe,
  type HairCategory,
} from "./customAvatarSchema";

type StudioTab =
  | "skin"
  | "hair"
  | "eyes"
  | "face"
  | "glasses"
  | "outfit"
  | "headwear"
  | "backdrop";

const STUDIO_TAB_AR: Record<StudioTab, string> = {
  skin: "لون البشرة",
  hair: "الشعر والحجاب",
  eyes: "العيون والحواجب",
  face: "التعبير واللحية",
  glasses: "النظارات",
  outfit: "الملابس",
  headwear: "الإكسسوارات",
  backdrop: "الخلفية",
};

const STUDIO_ICON_TABS: ReadonlyArray<{
  id: StudioTab;
  label: string;
  Icon: typeof AppSkinIcon;
  accentRgb: string;
}> = [
  { id: "skin", label: "Skin Tone", Icon: AppSkinIcon, accentRgb: "232, 168, 124" },
  { id: "hair", label: "Hair & Hijab", Icon: AppHairIcon, accentRgb: "167, 139, 250" },
  { id: "eyes", label: "Eyes & Brows", Icon: AppEyeIcon, accentRgb: "125, 211, 252" },
  { id: "face", label: "Expression & Beard", Icon: AppSmileIcon, accentRgb: "244, 166, 193" },
  { id: "glasses", label: "Glasses & Shades", Icon: AppGlassesIcon, accentRgb: "103, 232, 249" },
  { id: "outfit", label: "Outfit", Icon: AppOutfitIcon, accentRgb: "129, 140, 248" },
  { id: "headwear", label: "Headwear", Icon: AppExtrasIcon, accentRgb: "251, 191, 36" },
  { id: "backdrop", label: "Backdrop", Icon: AppBackdropIcon, accentRgb: "192, 132, 252" },
];

const HAIR_FILTER_ITEMS_GIRL: ReadonlyArray<SegmentedTabItem<"all" | HairCategory>> = [
  { value: "all", label: "All" },
  { value: "short", label: "Short" },
  { value: "long", label: "Long" },
  { value: "hijab", label: "Hijab" },
];

const HAIR_FILTER_ITEMS_BOY: ReadonlyArray<SegmentedTabItem<"all" | HairCategory>> = [
  { value: "all", label: "All" },
  { value: "short", label: "Short" },
  { value: "long", label: "Long" },
];

const HAIR_SECTIONS_GIRL: ReadonlyArray<{ cat: HairCategory; title: string }> = [
  { cat: "short", title: "Short Hair" },
  { cat: "long", title: "Long Hair" },
  { cat: "hijab", title: "Hijab" },
];

const HAIR_SECTIONS_BOY: ReadonlyArray<{ cat: HairCategory; title: string }> = [
  { cat: "short", title: "Short Hair" },
  { cat: "long", title: "Long Hair" },
];

function MiniRecipePreview({
  recipe,
  size = 56,
  mannequinMode,
}: {
  recipe: CustomAvatarRecipe;
  size?: number;
  mannequinMode?: AvatarMannequinMode;
}) {
  return (
    <span
      className="inline-flex items-center justify-center rounded-full overflow-hidden shrink-0"
      style={{ width: size, height: size }}
    >
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 64 64"
        className="w-full h-full block"
        aria-hidden="true"
      >
        <CustomAvatarSvgContent recipeOverride={recipe} mannequinMode={mannequinMode} />
      </svg>
    </span>
  );
}

function ColorSwatchStrip({
  label,
  colors,
  selectedIdx,
  onSelect,
  hideValueLabel = false,
}: {
  label: string;
  colors: readonly ColorOption[];
  selectedIdx: number;
  onSelect: (idx: number) => void;
  hideValueLabel?: boolean;
}) {
  const { locale } = useI18n();
  const isAr = locale === "ar";
  const colsClass = colors.length === 12 ? "grid-cols-6" : "grid-cols-8";
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between px-0.5">
        <span className="text-[11px] font-medium text-secondary">{label}</span>
        {!hideValueLabel && (
          <span className="text-[10.5px] font-medium text-muted">
            {localizeAvatarLabel(colors[selectedIdx]?.label, isAr)}
          </span>
        )}
      </div>
      <div className="py-1 px-1">
        <div className={`w-full grid ${colsClass} gap-y-2.5 justify-items-center`}>
          {colors.map((c, idx) => {
            const active = idx === selectedIdx;
            const isLight =
              c.id === "cream" ||
              c.id === "pearl-cream" ||
              c.id === "ivory" ||
              c.id === "pearl" ||
              c.id === "silver" ||
              c.id === "platinum" ||
              c.id === "soft-blush";
            return (
              <GlassHoverTip key={c.id} label={localizeAvatarLabel(c.label, isAr)} delayMs={180}>
                <button
                  type="button"
                  onClick={() => onSelect(idx)}
                  aria-label={localizeAvatarLabel(c.label, isAr)}
                  aria-pressed={active}
                  style={{ backgroundColor: c.hex }}
                  className={`ep-press relative w-[24px] h-[24px] rounded-full flex items-center justify-center cursor-pointer transition-[transform,box-shadow] duration-150 ${
                    active
                      ? "ring-2 ring-white ring-offset-2 ring-offset-[#131020] scale-110 shadow-[0_4px_12px_rgba(0,0,0,0.48)]"
                      : "ring-1 ring-white/30 shadow-[inset_0_1px_1px_rgba(255,255,255,0.22),0_2px_6px_rgba(0,0,0,0.45)] hover:scale-110 hover:ring-white/55"
                  }`}
                >
                  {active && (
                    <AppCheckIcon
                      size={11}
                      className={`anim-pop-in ${
                        isLight
                          ? "text-slate-900"
                          : "text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.65)]"
                      }`}
                    />
                  )}
                </button>
              </GlassHoverTip>
            );
          })}
        </div>
      </div>
    </div>
  );
}

const MAX_HISTORY_STEPS = 40;

interface AvatarCustomizerStudioProps {
  initialId: CustomAvatarId;
  onSave: (nextId: CustomAvatarId) => void;
  onCancel: () => void;
  willReplaceOldest?: boolean;
  /** Render inside the dedicated 2-column AvatarStudioModal. */
  modalLayout?: boolean;
  compact?: boolean;
  cancelHandlerRef?: MutableRefObject<(() => void) | null>;
}

export function AvatarCustomizerStudio({
  initialId,
  onSave,
  onCancel,
  willReplaceOldest = false,
  modalLayout = false,
  compact = false,
  cancelHandlerRef,
}: AvatarCustomizerStudioProps) {
  const { locale, dir } = useI18n();
  const isAr = locale === "ar";
  const initialRecipeRef = useRef<CustomAvatarRecipe>(decodeCustomAvatar(initialId));
  const [history, setHistory] = useState<CustomAvatarRecipe[]>(() => [
    decodeCustomAvatar(initialId),
  ]);
  const [historyIdx, setHistoryIdx] = useState(0);
  const recipe = history[historyIdx] ?? initialRecipeRef.current;
  const canUndo = historyIdx > 0;
  const canRedo = historyIdx < history.length - 1;
  const isDirty = encodeCustomAvatar(recipe) !== initialId;

  const [activeTab, setActiveTab] = useState<StudioTab>("skin");
  const [tabDir, setTabDir] = useState<1 | -1>(1);
  const [hairFilter, setHairFilter] = useState<"all" | HairCategory>("all");
  const [showFullLook, setShowFullLook] = useState(false);
  const [popSeq, setPopSeq] = useState(0);
  const [shuffleSpin, setShuffleSpin] = useState(false);

  const railContainerRef = useRef<HTMLDivElement | null>(null);
  const railButtonRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const scrollPaneRef = useRef<HTMLDivElement | null>(null);
  const prevRailTabRef = useRef<StudioTab>(activeTab);
  const [railIndicator, setRailIndicator] = useState<{ left: number; width: number }>({
    left: 0,
    width: 0,
  });
  const [railMorphing, setRailMorphing] = useState(false);
  const [railPressed, setRailPressed] = useState(false);

  useEffect(() => {
    setShowFullLook(false);
    if (scrollPaneRef.current) {
      scrollPaneRef.current.scrollTop = 0;
    }
  }, [activeTab]);

  useLayoutEffect(() => {
    const container = railContainerRef.current;
    if (!container) return;

    const measure = () => {
      const activeBtn = railButtonRefs.current[activeTab];
      if (!activeBtn) {
        setRailIndicator({ left: 0, width: 0 });
        return;
      }
      setRailIndicator({
        left: activeBtn.offsetLeft,
        width: activeBtn.offsetWidth,
      });
    };

    measure();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    ro?.observe(container);
    return () => {
      ro?.disconnect();
    };
  }, [activeTab, compact, dir]);

  useEffect(() => {
    if (prevRailTabRef.current !== activeTab) {
      setRailMorphing(true);
      const timer = window.setTimeout(() => setRailMorphing(false), 200);
      prevRailTabRef.current = activeTab;
      return () => window.clearTimeout(timer);
    }
  }, [activeTab]);

  const draftGirlHairRef = useRef<number>(
    recipe.base === 0 ? coerceHairForBase(recipe.hairStyle, "girl") : 18,
  );
  const draftBoyHairRef = useRef<number>(
    recipe.base === 1 ? coerceHairForBase(recipe.hairStyle, "boy") : 1,
  );
  const draftHairColorRef = useRef<number>(
    isHijabStyle(recipe.hairStyle) ? 0 : recipe.hairOrHijabColor,
  );
  const draftHijabColorRef = useRef<number>(
    isHijabStyle(recipe.hairStyle) ? recipe.hairOrHijabColor : 0,
  );
  const [previewHairColor, setPreviewHairColor] = useState<number>(draftHairColorRef.current);
  const [previewHijabColor, setPreviewHijabColor] = useState<number>(draftHijabColorRef.current);
  const draftFacialHairRef = useRef<number>(recipe.facialHair);
  const draftHeadwearRef = useRef<number>(recipe.headwear);

  const spinTimerRef = useRef<number | null>(null);
  useEffect(() => {
    return () => {
      if (spinTimerRef.current !== null) window.clearTimeout(spinTimerRef.current);
    };
  }, []);

  const triggerStagePop = () => {
    setPopSeq((n) => n + 1);
  };

  const commitRecipe = (next: CustomAvatarRecipe) => {
    setHistory((prev) => {
      const sliced = prev.slice(0, historyIdx + 1);
      const appended = [...sliced, next];
      if (appended.length > MAX_HISTORY_STEPS) {
        return appended.slice(appended.length - MAX_HISTORY_STEPS);
      }
      return appended;
    });
    setHistoryIdx((idx) => Math.min(idx + 1, MAX_HISTORY_STEPS - 1));
    triggerStagePop();
  };

  const syncDraftRefsFromRecipe = (target: CustomAvatarRecipe) => {
    if (target.base === 0) {
      draftGirlHairRef.current = target.hairStyle;
    } else {
      draftBoyHairRef.current = target.hairStyle;
    }
    if (isHijabStyle(target.hairStyle)) {
      draftHijabColorRef.current = target.hairOrHijabColor;
      setPreviewHijabColor(target.hairOrHijabColor);
    } else {
      draftHairColorRef.current = target.hairOrHijabColor;
      setPreviewHairColor(target.hairOrHijabColor);
    }
    draftFacialHairRef.current = target.facialHair;
    draftHeadwearRef.current = target.headwear;
  };

  const handleUndo = () => {
    if (!canUndo) return;
    const nextIdx = Math.max(0, historyIdx - 1);
    const target = history[nextIdx];
    if (target) syncDraftRefsFromRecipe(target);
    setHistoryIdx(nextIdx);
    triggerStagePop();
  };

  const handleRedo = () => {
    if (!canRedo) return;
    const nextIdx = Math.min(history.length - 1, historyIdx + 1);
    const target = history[nextIdx];
    if (target) syncDraftRefsFromRecipe(target);
    setHistoryIdx(nextIdx);
    triggerStagePop();
  };

  const handleRequestCancel = useCallback(async () => {
    if (isDirty) {
      const ok = await requestConfirm({
        title: isAr ? "تجاهل التعديلات؟" : "Discard changes?",
        message: isAr
          ? "لديك تعديلات غير محفوظة على شخصيتك. هل تريد الخروج وتجاهلها؟"
          : "You have unsaved character changes. Leave and discard them?",
        confirmLabel: isAr ? "تجاهل" : "Discard",
        cancelLabel: isAr ? "العودة للتعديل" : "Keep editing",
        tone: "danger",
      });
      if (!ok) return;
    }
    onCancel();
  }, [isDirty, isAr, onCancel]);

  useEffect(() => {
    if (!cancelHandlerRef) return;
    cancelHandlerRef.current = () => {
      void handleRequestCancel();
    };
    return () => {
      cancelHandlerRef.current = null;
    };
  }, [cancelHandlerRef, handleRequestCancel]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (useConfirmStore.getState().pending) return;
        e.preventDefault();
        e.stopPropagation();
        void handleRequestCancel();
        return;
      }
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      if (isTextEntryElement(e.target)) return;
      if (e.code === "KeyZ" && !e.shiftKey) {
        if (historyIdx > 0) {
          e.preventDefault();
          e.stopPropagation();
          const nextIdx = Math.max(0, historyIdx - 1);
          const target = history[nextIdx];
          if (target) syncDraftRefsFromRecipe(target);
          setHistoryIdx(nextIdx);
          setPopSeq((n) => n + 1);
        }
      } else if (e.code === "KeyY" || (e.code === "KeyZ" && e.shiftKey)) {
        if (historyIdx < history.length - 1) {
          e.preventDefault();
          e.stopPropagation();
          const nextIdx = Math.min(history.length - 1, historyIdx + 1);
          const target = history[nextIdx];
          if (target) syncDraftRefsFromRecipe(target);
          setHistoryIdx(nextIdx);
          setPopSeq((n) => n + 1);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [historyIdx, history, handleRequestCancel]);

  const updateField = <K extends keyof CustomAvatarRecipe>(
    key: K,
    val: CustomAvatarRecipe[K],
  ) => {
    const next = { ...recipe, [key]: val };
    if (key === "hairOrHijabColor") {
      if (isHijabStyle(recipe.hairStyle)) {
        draftHijabColorRef.current = val;
        setPreviewHijabColor(val);
      } else {
        draftHairColorRef.current = val;
        setPreviewHairColor(val);
      }
    }
    if (key === "facialHair") {
      draftFacialHairRef.current = val;
    }
    if (key === "headwear") {
      draftHeadwearRef.current = val;
    }
    commitRecipe(next);
  };

  const handleBaseSwitch = (nextBase: AvatarBase) => {
    const nextBaseNum = nextBase === "boy" ? 1 : 0;
    if (nextBaseNum === recipe.base) return;

    const currentHijab = isHijabStyle(recipe.hairStyle);
    if (recipe.base === 0) {
      draftGirlHairRef.current = recipe.hairStyle;
    } else {
      draftBoyHairRef.current = recipe.hairStyle;
    }

    const targetHair = coerceHairForBase(
      nextBase === "boy" ? draftBoyHairRef.current : draftGirlHairRef.current,
      nextBase,
    );
    const targetHijab = isHijabStyle(targetHair);
    const targetColor = targetHijab
      ? draftHijabColorRef.current
      : currentHijab
        ? draftHairColorRef.current
        : recipe.hairOrHijabColor;

    const nextFacialHair =
      nextBase === "boy" && !targetHijab ? draftFacialHairRef.current : 0;

    let nextHeadwear = recipe.headwear;
    if (targetHijab) {
      const hwOpt = HEADWEAR_OPTIONS[recipe.headwear];
      if (hwOpt && !hwOpt.hijabCompatible) {
        draftHeadwearRef.current = recipe.headwear;
        nextHeadwear = 0;
      }
    }

    if (nextBase === "boy" && hairFilter === "hijab") {
      setHairFilter("all");
    }

    commitRecipe({
      ...recipe,
      base: nextBaseNum,
      hairStyle: targetHair,
      hairOrHijabColor: targetColor,
      facialHair: nextFacialHair,
      headwear: nextHeadwear,
    });
  };

  const handleSelectHair = (hairIdx: number) => {
    const wasHijab = isHijabStyle(recipe.hairStyle);
    const nowHijab = isHijabStyle(hairIdx);

    if (wasHijab !== nowHijab) {
      if (wasHijab) {
        draftHijabColorRef.current = recipe.hairOrHijabColor;
        setPreviewHijabColor(recipe.hairOrHijabColor);
      } else {
        draftHairColorRef.current = recipe.hairOrHijabColor;
        setPreviewHairColor(recipe.hairOrHijabColor);
      }
    }

    if (recipe.base === 0) {
      draftGirlHairRef.current = hairIdx;
    } else {
      draftBoyHairRef.current = hairIdx;
    }

    const nextColor = nowHijab
      ? draftHijabColorRef.current
      : draftHairColorRef.current;

    let nextHeadwear = recipe.headwear;
    if (nowHijab) {
      const hwOpt = HEADWEAR_OPTIONS[recipe.headwear];
      if (hwOpt && !hwOpt.hijabCompatible) {
        draftHeadwearRef.current = recipe.headwear;
        nextHeadwear = 0;
      }
    } else if (wasHijab && recipe.headwear === 0 && draftHeadwearRef.current !== 0) {
      nextHeadwear = draftHeadwearRef.current;
    }

    commitRecipe({
      ...recipe,
      hairStyle: hairIdx,
      hairOrHijabColor: nextColor,
      facialHair: nowHijab ? 0 : recipe.facialHair,
      headwear: nextHeadwear,
    });
  };

  const handleRandomize = () => {
    setShuffleSpin(true);
    if (spinTimerRef.current !== null) window.clearTimeout(spinTimerRef.current);
    spinTimerRef.current = window.setTimeout(() => setShuffleSpin(false), 260);

    const next = randomizeCustomRecipe(recipe.base === 1 ? "boy" : "girl");
    if (isHijabStyle(next.hairStyle)) {
      draftHijabColorRef.current = next.hairOrHijabColor;
      setPreviewHijabColor(next.hairOrHijabColor);
    } else {
      draftHairColorRef.current = next.hairOrHijabColor;
      setPreviewHairColor(next.hairOrHijabColor);
    }
    draftFacialHairRef.current = next.facialHair;
    draftHeadwearRef.current = next.headwear;
    commitRecipe(next);
  };

  const handleReset = () => {
    if (!isDirty) return;
    const base = initialRecipeRef.current;
    syncDraftRefsFromRecipe(base);
    commitRecipe(base);
  };

  const switchStudioTab = (nextId: StudioTab) => {
    if (nextId === activeTab) return;
    const prevIdx = STUDIO_ICON_TABS.findIndex((t) => t.id === activeTab);
    const nextIdx = STUDIO_ICON_TABS.findIndex((t) => t.id === nextId);
    const delta = nextIdx >= prevIdx ? 1 : -1;
    setTabDir(dir === "rtl" ? (delta === 1 ? -1 : 1) : delta);
    setActiveTab(nextId);
  };

  const handleRailKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const curIdx = STUDIO_ICON_TABS.findIndex((t) => t.id === activeTab);
    if (curIdx === -1) return;
    const isForward = dir === "rtl" ? e.key === "ArrowLeft" : e.key === "ArrowRight";
    const nextIdx =
      (curIdx + (isForward ? 1 : -1) + STUDIO_ICON_TABS.length) % STUDIO_ICON_TABS.length;
    const nextTab = STUDIO_ICON_TABS[nextIdx];
    if (nextTab) {
      switchStudioTab(nextTab.id);
      railButtonRefs.current[nextTab.id]?.focus();
    }
  };

  const isHijab = isHijabStyle(recipe.hairStyle);
  const activeBg = BG_THEMES[recipe.bgTheme] ?? BG_THEMES[0];
  const tileAvatarSize = modalLayout ? 56 : compact ? 44 : 50;
  const heroSize = modalLayout ? 140 : compact ? 84 : 98;
  const gridGapClass = modalLayout ? "gap-2.5" : compact ? "gap-1.5" : "gap-2";

  const obstructKind: "eyewear" | "headwear" | null =
    activeTab === "eyes" && recipe.eyewear !== 0
      ? "eyewear"
      : activeTab === "hair" && recipe.headwear !== 0
        ? "headwear"
        : null;
  const heroPreviewRecipe: CustomAvatarRecipe =
    obstructKind === "eyewear" && !showFullLook
      ? { ...recipe, eyewear: 0 }
      : obstructKind === "headwear" && !showFullLook
        ? { ...recipe, headwear: 0 }
        : recipe;

  const getTabLabel = (id: StudioTab, fallback: string): string => {
    if (id === "hair" && recipe.base === 1) {
      return isAr ? "الشعر" : "Hair";
    }
    if (id === "face" && recipe.base === 0) {
      return isAr ? "التعبير" : "Expression";
    }
    return isAr ? STUDIO_TAB_AR[id] : fallback;
  };

  const activeTabMeta = STUDIO_ICON_TABS.find((t) => t.id === activeTab) ?? STUDIO_ICON_TABS[0];
  const activeTabTitle = getTabLabel(activeTabMeta.id, activeTabMeta.label);

  const renderTileButton = (
    key: string,
    label: string,
    active: boolean,
    candidate: CustomAvatarRecipe,
    onClick: () => void,
    disabled = false,
    disabledTip?: string,
    overlayLabel?: string,
    mannequinMode?: AvatarMannequinMode,
  ) => (
    <GlassHoverTip
      key={key}
      delayMs={disabled ? 115 : 220}
      label={disabled && disabledTip ? disabledTip : label}
      className="inline-flex w-full"
    >
      <button
        type="button"
        disabled={disabled}
        onClick={onClick}
        aria-label={label}
        aria-pressed={active}
        className={`ep-press relative w-full rounded-2xl py-2 px-1 flex items-center justify-center transition-[transform,background-color,box-shadow] duration-180 ${
          disabled
            ? "opacity-30 cursor-not-allowed bg-white/[0.02]"
            : active
              ? "bg-accent/25 ring-2 ring-accent-soft text-white shadow-[0_6px_18px_rgba(124,58,237,0.3)] cursor-pointer"
              : "bg-white/[0.045] hover:bg-white/[0.09] text-secondary hover:text-white cursor-pointer"
        }`}
      >
        <MiniRecipePreview
          recipe={candidate}
          size={tileAvatarSize}
          mannequinMode={mannequinMode}
        />
        {overlayLabel && (
          <span className="pointer-events-none absolute bottom-1.5 left-1/2 -translate-x-1/2 px-1.5 py-[1px] rounded-full bg-black/68 text-[9px] font-semibold leading-tight text-white/90 whitespace-nowrap">
            {overlayLabel}
          </span>
        )}
      </button>
    </GlassHoverTip>
  );

  const categoryRail = (
    <div
      ref={railContainerRef}
      role="tablist"
      aria-label={isAr ? "فئات تخصيص الشخصية" : "Character customization categories"}
      onKeyDown={handleRailKeyDown}
      style={{ ["--ep-studio-tab-rgb" as string]: activeTabMeta.accentRgb }}
      className="ep-studio-rail ep-glass-tray relative grid grid-cols-8 gap-0.5 p-1 rounded-full"
    >
      {railIndicator.width > 0 && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-1 bottom-1 left-0 transition-[transform,width] duration-[380ms] ease-[cubic-bezier(0.22,1.18,0.36,1)] will-change-[transform,width]"
          style={{
            width: `${railIndicator.width}px`,
            transform: `translateX(${railIndicator.left}px)`,
          }}
        >
          <span
            data-morphing={railMorphing ? "true" : undefined}
            data-pressed={railPressed ? "true" : undefined}
            className="ep-droplet-indicator ep-droplet-core block h-full w-full rounded-full"
          />
        </span>
      )}
      {STUDIO_ICON_TABS.map(({ id, label, Icon }) => {
        const active = activeTab === id;
        const localizedLabel = getTabLabel(id, label);
        return (
          <GlassHoverTip key={id} label={localizedLabel} placement="bottom" className="flex w-full">
            <button
              ref={(el) => {
                railButtonRefs.current[id] = el;
              }}
              type="button"
              role="tab"
              aria-selected={active}
              aria-label={localizedLabel}
              onPointerDown={() => {
                if (active) setRailPressed(true);
              }}
              onPointerUp={() => setRailPressed(false)}
              onPointerCancel={() => setRailPressed(false)}
              onPointerLeave={() => setRailPressed(false)}
              onClick={() => switchStudioTab(id)}
              className={`ep-press relative z-10 h-8 w-full rounded-full flex items-center justify-center cursor-pointer ${
                active
                  ? "text-white"
                  : "ep-tray-option text-secondary hover:text-white"
              }`}
            >
              <Icon size={15} />
            </button>
          </GlassHoverTip>
        );
      })}
    </div>
  );

  const optionsContent = (
    <div
      ref={scrollPaneRef}
      key={activeTab}
      className={`${
        tabDir >= 0 ? "ep-studio-pane-next" : "ep-studio-pane-prev"
      } flex-1 min-h-0 overflow-y-auto overflow-x-hidden ep-settings-scroll ep-scroll-fade-mask ${
        modalLayout ? "px-5 pt-1 pb-4" : "ps-0.5 pe-1.5 pt-2 pb-3"
      }`}
    >
      {activeTab === "skin" && (
        <div className="space-y-2.5">
          <div className="flex items-center justify-between px-0.5">
            <span className="text-[11px] font-medium text-secondary">
              {isAr ? "اختر درجة البشرة" : "Choose skin tone"}
            </span>
            <span className="text-[10.5px] font-medium text-muted">
              {localizeAvatarLabel(SKIN_TONES[recipe.skinTone]?.label, isAr)}
            </span>
          </div>
          <div className={`grid grid-cols-4 ${gridGapClass}`}>
            {SKIN_TONES.map((tone, idx) =>
              renderTileButton(
                tone.id,
                localizeAvatarLabel(tone.label, isAr),
                recipe.skinTone === idx,
                { ...recipe, skinTone: idx },
                () => updateField("skinTone", idx),
                false,
                undefined,
                undefined,
                "skin",
              ),
            )}
          </div>
        </div>
      )}

      {activeTab === "hair" && (() => {
        const effectiveHairFilter: "all" | HairCategory =
          recipe.base === 1 && hairFilter === "hijab" ? "all" : hairFilter;
        const hairFilterArMap: Record<"all" | HairCategory, string> = {
          all: "الكل",
          short: "قصير",
          long: "طويل",
          hijab: "حجاب",
        };
        const hairSectionArMap: Record<HairCategory, string> = {
          short: "شعر قصير",
          long: "شعر طويل",
          hijab: "حجاب",
        };
        const hairFilterItems = (
          recipe.base === 0 ? HAIR_FILTER_ITEMS_GIRL : HAIR_FILTER_ITEMS_BOY
        ).map((item) => ({
          ...item,
          label: isAr ? hairFilterArMap[item.value] : item.label,
        }));
        const hairSections =
          recipe.base === 0 ? HAIR_SECTIONS_GIRL : HAIR_SECTIONS_BOY;

        const browsingHijabOnly = effectiveHairFilter === "hijab" && !isHijab;
        const browsingHairOnly =
          (effectiveHairFilter === "short" || effectiveHairFilter === "long") && isHijab;
        const swatchIsHijab = browsingHijabOnly || (!browsingHairOnly && isHijab);
        const swatchSelectedIdx = browsingHijabOnly
          ? previewHijabColor
          : browsingHairOnly
            ? previewHairColor
            : recipe.hairOrHijabColor;

        return (
          <div className="space-y-3">
            <ColorSwatchStrip
              label={
                swatchIsHijab
                  ? isAr
                    ? "لون الحجاب"
                    : "Hijab Color"
                  : isAr
                    ? "لون الشعر"
                    : "Hair Color"
              }
              colors={swatchIsHijab ? HIJAB_COLORS : HAIR_COLORS}
              selectedIdx={swatchSelectedIdx}
              onSelect={(idx) => {
                if (browsingHijabOnly) {
                  draftHijabColorRef.current = idx;
                  setPreviewHijabColor(idx);
                } else if (browsingHairOnly) {
                  draftHairColorRef.current = idx;
                  setPreviewHairColor(idx);
                } else {
                  updateField("hairOrHijabColor", idx);
                }
              }}
              hideValueLabel={false}
            />

            <SegmentedTabs
              ariaLabel={isAr ? "تصفية التسريحات" : "Filter hairstyles"}
              variant="underline"
              value={effectiveHairFilter}
              items={hairFilterItems}
              onChange={setHairFilter}
              trailing={
                <span className="text-[10.5px] font-medium text-white/60 truncate max-w-[130px]">
                  {localizeAvatarLabel(getHairStyleLabel(recipe.hairStyle, recipe.base === 0), isAr)}
                </span>
              }
            />

            <div key={effectiveHairFilter} className="anim-tab-in space-y-3">
              {hairSections.map((section) => {
                if (effectiveHairFilter !== "all" && effectiveHairFilter !== section.cat) {
                  return null;
                }
                const activeGender = recipe.base === 1 ? "boy" : "girl";
                const items = HAIR_STYLES.map((style, idx) => ({ style, idx })).filter(
                  ({ style }) => style.gender === activeGender && style.category === section.cat,
                );
                if (items.length === 0) return null;
                return (
                  <div key={section.cat} className="space-y-1.5">
                    <div className="flex items-center justify-between px-0.5">
                      <span className="text-[10.5px] font-semibold uppercase tracking-wider text-muted/85">
                        {isAr ? hairSectionArMap[section.cat] : section.title}
                      </span>
                      <span className="text-[10px] text-muted/60 num">{items.length}</span>
                    </div>
                    <div className={`grid grid-cols-4 ${gridGapClass}`}>
                      {items.map(({ style, idx }) =>
                        renderTileButton(
                          style.id,
                          localizeAvatarLabel(getHairStyleLabel(idx, recipe.base === 0), isAr),
                          recipe.hairStyle === idx,
                          {
                            ...recipe,
                            headwear: 0,
                            hairStyle: idx,
                            hairOrHijabColor:
                              style.category === "hijab"
                                ? isHijab
                                  ? recipe.hairOrHijabColor
                                  : previewHijabColor
                                : isHijab
                                  ? previewHairColor
                                  : recipe.hairOrHijabColor,
                          },
                          () => handleSelectHair(idx),
                          false,
                          undefined,
                          undefined,
                          "hair",
                        ),
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })()}

      {activeTab === "eyes" && (
        <div className="space-y-3">
          <ColorSwatchStrip
            label={isAr ? "لون العيون" : "Eye Color"}
            colors={EYE_COLORS}
            selectedIdx={recipe.eyeColor}
            onSelect={(idx) => updateField("eyeColor", idx)}
            hideValueLabel={false}
          />

          <div className="space-y-1.5">
            <div className="flex items-center justify-between px-0.5">
              <span className="text-[10.5px] font-semibold uppercase tracking-wider text-muted/85">
                {isAr ? "شكل العيون" : "Eye Shape"}
              </span>
              <span className="text-[10.5px] font-medium text-muted">
                {localizeAvatarLabel(EYE_STYLES[recipe.eyeStyle]?.label, isAr)}
              </span>
            </div>
            <div className={`grid grid-cols-4 ${gridGapClass}`}>
              {EYE_STYLES.map((eye, idx) =>
                renderTileButton(
                  eye.id,
                  localizeAvatarLabel(eye.label, isAr),
                  recipe.eyeStyle === idx,
                  { ...recipe, eyewear: 0, eyeStyle: idx },
                  () => updateField("eyeStyle", idx),
                  false,
                  undefined,
                  undefined,
                  "eyes",
                ),
              )}
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between px-0.5">
              <span className="text-[10.5px] font-semibold uppercase tracking-wider text-muted/85">
                {isAr ? "الحواجب" : "Eyebrows"}
              </span>
              <span className="text-[10.5px] font-medium text-muted">
                {localizeAvatarLabel(BROW_STYLES[recipe.browStyle]?.label, isAr)}
              </span>
            </div>
            <div className={`grid grid-cols-4 ${gridGapClass}`}>
              {BROW_STYLES.map((brow, idx) =>
                renderTileButton(
                  brow.id,
                  localizeAvatarLabel(brow.label, isAr),
                  recipe.browStyle === idx,
                  { ...recipe, eyewear: 0, browStyle: idx },
                  () => updateField("browStyle", idx),
                  false,
                  undefined,
                  brow.id === "none" ? (isAr ? "بدون" : "None") : undefined,
                  "brows",
                ),
              )}
            </div>
          </div>
        </div>
      )}

      {activeTab === "face" && (
        <div className="space-y-3">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between px-0.5">
              <span className="text-[10.5px] font-semibold uppercase tracking-wider text-muted/85">
                {isAr ? "التعبير" : "Expression"}
              </span>
              <span className="text-[10.5px] font-medium text-muted">
                {localizeAvatarLabel(MOUTH_STYLES[recipe.mouthAndBlush]?.label, isAr)}
              </span>
            </div>
            <div className={`grid grid-cols-4 ${gridGapClass}`}>
              {MOUTH_STYLES.map((mouth, idx) =>
                renderTileButton(
                  mouth.id,
                  localizeAvatarLabel(mouth.label, isAr),
                  recipe.mouthAndBlush === idx,
                  { ...recipe, mouthAndBlush: idx },
                  () => updateField("mouthAndBlush", idx),
                  false,
                  undefined,
                  undefined,
                  "mouth",
                ),
              )}
            </div>
          </div>

          {recipe.base === 1 && !isHijab && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between px-0.5">
                <span className="text-[10.5px] font-semibold uppercase tracking-wider text-muted/85">
                  {isAr ? "اللحية" : "Facial Hair"}
                </span>
                <span className="text-[10.5px] font-medium text-muted">
                  {localizeAvatarLabel(FACIAL_HAIR_STYLES[recipe.facialHair]?.label, isAr)}
                </span>
              </div>
              <div className={`grid grid-cols-4 ${gridGapClass}`}>
                {FACIAL_HAIR_STYLES.map((fh, idx) =>
                  renderTileButton(
                    fh.id,
                    localizeAvatarLabel(fh.label, isAr),
                    recipe.facialHair === idx,
                    { ...recipe, facialHair: idx },
                    () => updateField("facialHair", idx),
                    false,
                    undefined,
                    fh.id === "none" ? (isAr ? "بدون" : "None") : undefined,
                    "beard",
                  ),
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {activeTab === "glasses" && (
        <div className="space-y-3">
          <AnimatedCollapse open={recipe.eyewear !== 0} durationMs={180}>
            <ColorSwatchStrip
              label={
                recipe.headwear !== 0
                  ? isAr
                    ? "لون الإطار (مشترك مع الإكسسوار)"
                    : "Frame Color (shared w/ headwear)"
                  : isAr
                    ? "لون الإطار"
                    : "Frame Color"
              }
              colors={ACC_COLORS}
              selectedIdx={recipe.accColor}
              onSelect={(idx) => updateField("accColor", idx)}
              hideValueLabel={false}
            />
          </AnimatedCollapse>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between px-0.5">
              <span className="text-[10.5px] font-semibold uppercase tracking-wider text-muted/85">
                {isAr ? "طبية" : "Optical"}
              </span>
              <span className="text-[10.5px] font-medium text-muted">
                {localizeAvatarLabel(EYEWEAR_OPTIONS[recipe.eyewear]?.label, isAr)}
              </span>
            </div>
            <div className={`grid grid-cols-4 ${gridGapClass}`}>
              {EYEWEAR_OPTIONS.map((ew, idx) => {
                if (ew.kind !== "none" && ew.kind !== "optical") {
                  return null;
                }
                return renderTileButton(
                  ew.id,
                  localizeAvatarLabel(ew.label, isAr),
                  recipe.eyewear === idx,
                  { ...recipe, eyewear: idx },
                  () => updateField("eyewear", idx),
                  false,
                  undefined,
                  ew.id === "none" ? (isAr ? "بدون" : "None") : undefined,
                  "eyewear",
                );
              })}
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between px-0.5">
              <span className="text-[10.5px] font-semibold uppercase tracking-wider text-muted/85">
                {isAr ? "شمسية" : "Sunglasses"}
              </span>
            </div>
            <div className={`grid grid-cols-4 ${gridGapClass}`}>
              {EYEWEAR_OPTIONS.map((ew, idx) => {
                if (ew.kind !== "sun" && ew.kind !== "party") {
                  return null;
                }
                return renderTileButton(
                  ew.id,
                  localizeAvatarLabel(ew.label, isAr),
                  recipe.eyewear === idx,
                  { ...recipe, eyewear: idx },
                  () => updateField("eyewear", idx),
                  false,
                  undefined,
                  undefined,
                  "eyewear",
                );
              })}
            </div>
          </div>
        </div>
      )}

      {activeTab === "outfit" && (
        <div className="space-y-3">
          <ColorSwatchStrip
            label={isAr ? "لون الملابس" : "Outfit Color"}
            colors={OUTFIT_COLORS}
            selectedIdx={recipe.outfitColor}
            onSelect={(idx) => updateField("outfitColor", idx)}
            hideValueLabel={false}
          />

          <div className={`grid grid-cols-4 ${gridGapClass}`}>
            {OUTFIT_STYLES.map((outfit, idx) =>
              renderTileButton(
                outfit.id,
                localizeAvatarLabel(outfit.label, isAr),
                recipe.outfitStyle === idx,
                { ...recipe, outfitStyle: idx },
                () => updateField("outfitStyle", idx),
                false,
                undefined,
                undefined,
                "outfit",
              ),
            )}
          </div>
        </div>
      )}

      {activeTab === "headwear" && (
        <div className="space-y-3">
          <AnimatedCollapse open={recipe.headwear !== 0} durationMs={180}>
            <ColorSwatchStrip
              label={
                recipe.eyewear !== 0
                  ? isAr
                    ? "لون الإكسسوار (مشترك مع النظارة)"
                    : "Accessory Color (shared w/ glasses)"
                  : isAr
                    ? "لون الإكسسوار"
                    : "Accessory Color"
              }
              colors={ACC_COLORS}
              selectedIdx={recipe.accColor}
              onSelect={(idx) => updateField("accColor", idx)}
              hideValueLabel={false}
            />
          </AnimatedCollapse>
          <div className={`grid grid-cols-4 ${gridGapClass}`}>
            {HEADWEAR_OPTIONS.map((hw, idx) => {
              const blocked = isHijab && !hw.hijabCompatible;
              return renderTileButton(
                hw.id,
                localizeAvatarLabel(hw.label, isAr),
                recipe.headwear === idx,
                { ...recipe, headwear: idx },
                () => updateField("headwear", idx),
                blocked,
                isAr ? "غير متاح مع الحجاب" : "Not available with Hijab",
                hw.id === "none" ? (isAr ? "بدون" : "None") : undefined,
                "headwear",
              );
            })}
          </div>
        </div>
      )}

      {activeTab === "backdrop" && (
        <div className="space-y-2.5">
          <div className="flex items-center justify-between px-0.5">
            <span className="text-[11px] font-medium text-secondary">
              {isAr ? "اختر الخلفية" : "Choose backdrop"}
            </span>
            <span className="text-[10.5px] font-medium text-muted">
              {localizeAvatarLabel(activeBg.label, isAr)}
            </span>
          </div>
          <div className={`grid grid-cols-4 ${gridGapClass}`}>
            {BG_THEMES.map((bg, idx) =>
              renderTileButton(
                bg.id,
                localizeAvatarLabel(bg.label, isAr),
                recipe.bgTheme === idx,
                { ...recipe, bgTheme: idx },
                () => updateField("bgTheme", idx),
                false,
                undefined,
                undefined,
                "backdrop",
              ),
            )}
          </div>
        </div>
      )}
    </div>
  );

  const heroStage = (
    <div className="flex flex-col items-center gap-3">
      <div className="relative flex items-center justify-center">
        <div
          aria-hidden="true"
          style={{ backgroundColor: activeBg.glow }}
          className={`pointer-events-none absolute rounded-full blur-2xl opacity-30 transition-colors duration-300 ${
            modalLayout ? "w-40 h-40" : "w-24 h-24"
          }`}
        />
        <div
          key={popSeq}
          style={{ width: heroSize, height: heroSize }}
          className={`relative z-10 inline-flex items-center justify-center rounded-full ring-2 ring-accent/70 shadow-[0_14px_34px_rgba(124,58,237,0.42)] ${
            popSeq > 0 ? "anim-studio-pop" : ""
          }`}
        >
          <MiniRecipePreview recipe={heroPreviewRecipe} size={heroSize} />
        </div>
      </div>

      <div className="h-5 flex items-center justify-center">
        {obstructKind && (
          <button
            type="button"
            onClick={() => setShowFullLook((v) => !v)}
            className="ep-press anim-tab-in inline-flex items-center gap-1 text-[10.5px] font-medium text-secondary hover:text-white cursor-pointer whitespace-nowrap"
          >
            <AppEyeIcon size={11} className="opacity-80 shrink-0" />
            <span>
              {showFullLook
                ? isAr
                  ? "عرض كامل · إخفاء مؤقت"
                  : "Full look · Peek"
                : obstructKind === "eyewear"
                  ? isAr
                    ? "النظارة مخفية مؤقتاً · عرض"
                    : "Glasses lifted · Show full"
                  : isAr
                    ? "القبعة مخفية مؤقتاً · عرض"
                    : "Headwear lifted · Show full"}
            </span>
          </button>
        )}
      </div>
    </div>
  );

  const utilityToolbar = (
    <div
      className={
        modalLayout
          ? "w-full flex items-center justify-between"
          : "flex items-center justify-center gap-2"
      }
    >
      <GlassHoverTip label={isAr ? "تراجع (Ctrl+Z)" : "Undo (Ctrl+Z)"}>
        <button
          type="button"
          disabled={!canUndo}
          onClick={handleUndo}
          aria-label={isAr ? "تراجع" : "Undo"}
          className={`ep-studio-tool-btn ep-press ${
            modalLayout ? "h-[34px] w-[34px]" : "h-8 w-8"
          } rounded-full flex items-center justify-center text-secondary hover:text-white cursor-pointer disabled:opacity-30 disabled:pointer-events-none`}
        >
          <AppUndoArrowIcon size={13} className="rtl:-scale-x-100" />
        </button>
      </GlassHoverTip>
      <GlassHoverTip label={isAr ? "إعادة (Ctrl+Y)" : "Redo (Ctrl+Y)"}>
        <button
          type="button"
          disabled={!canRedo}
          onClick={handleRedo}
          aria-label={isAr ? "إعادة" : "Redo"}
          className={`ep-studio-tool-btn ep-press ${
            modalLayout ? "h-[34px] w-[34px]" : "h-8 w-8"
          } rounded-full flex items-center justify-center text-secondary hover:text-white cursor-pointer disabled:opacity-30 disabled:pointer-events-none`}
        >
          <AppUndoArrowIcon size={13} className="-scale-x-100 rtl:scale-x-100" />
        </button>
      </GlassHoverTip>
      <GlassHoverTip label={isAr ? "مظهر عشوائي" : "Randomize look"}>
        <button
          type="button"
          onClick={handleRandomize}
          aria-label={isAr ? "مظهر عشوائي" : "Randomize look"}
          className={`ep-studio-tool-btn ep-press ${
            modalLayout ? "h-[34px] w-[34px]" : "h-8 w-8"
          } rounded-full flex items-center justify-center text-secondary hover:text-white cursor-pointer`}
        >
          <AppShuffleIcon
            size={13}
            className={`transition-transform duration-250 ${
              shuffleSpin ? "rotate-180" : ""
            }`}
          />
        </button>
      </GlassHoverTip>
      <GlassHoverTip label={isAr ? "إعادة الضبط" : "Reset changes"}>
        <button
          type="button"
          disabled={!isDirty}
          onClick={handleReset}
          aria-label={isAr ? "إعادة الضبط" : "Reset changes"}
          className={`ep-studio-tool-btn ep-press ${
            modalLayout ? "h-[34px] w-[34px]" : "h-8 w-8"
          } rounded-full flex items-center justify-center text-secondary hover:text-white cursor-pointer disabled:opacity-30 disabled:pointer-events-none`}
        >
          <AppResetIcon size={13} />
        </button>
      </GlassHoverTip>
    </div>
  );

  if (modalLayout) {
    return (
      <>
        {/* Stage Column */}
        <aside className="col-span-5 ep-studio-stage flex flex-col justify-between p-5 min-h-0 min-w-0">
          <div className="flex items-center justify-between">
            <h2 className="text-[13px] font-semibold tracking-tight text-white/90">
              {isAr ? "استوديو الشخصية" : "Character Studio"}
            </h2>
          </div>

          <div className="flex flex-col items-center gap-4 my-auto py-2">
            {heroStage}

            <div className="w-full max-w-[172px] flex flex-col gap-3">
              <SegmentedTabs
                ariaLabel={isAr ? "نوع الشخصية" : "Character base style"}
                size="sm"
                fullWidth
                value={recipe.base === 1 ? "boy" : "girl"}
                items={[
                  { value: "girl", label: isAr ? "بنت" : "Girl" },
                  { value: "boy", label: isAr ? "ولد" : "Boy" },
                ]}
                onChange={handleBaseSwitch}
              />

              {utilityToolbar}
            </div>

            {willReplaceOldest && (
              <div className="text-center text-[10.5px] font-medium text-amber-300/85 leading-snug px-2">
                {isAr
                  ? "عند الحفظ سيتم استبدال أقدم شخصية (4/4)"
                  : "Saving replaces your oldest character (4/4)"}
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 pt-2">
            <button
              type="button"
              onClick={() => void handleRequestCancel()}
              className="ep-glass-pill ep-press flex-1 h-9 rounded-full text-xs font-medium text-secondary hover:text-white cursor-pointer whitespace-nowrap"
            >
              {isAr ? "إلغاء" : "Cancel"}
            </button>
            <button
              type="button"
              onClick={() => onSave(encodeCustomAvatar(recipe))}
              className="ep-glass-primary-pill ep-press flex-1 h-9 rounded-full text-xs font-semibold text-white cursor-pointer whitespace-nowrap"
            >
              {isAr ? "حفظ" : "Save"}
            </button>
          </div>
        </aside>

        {/* Options Column */}
        <div className="col-span-7 ep-studio-content flex flex-col min-h-0 min-w-0">
          <div className="px-5 pt-4 pb-2.5 flex items-center justify-between gap-2 shrink-0">
            <span
              key={activeTab}
              className="anim-inline-label-in text-[13.5px] font-semibold text-white tracking-tight truncate"
            >
              {activeTabTitle}
            </span>
            <GlassHoverTip label={isAr ? "إغلاق" : "Close"}>
              <button
                type="button"
                onClick={() => void handleRequestCancel()}
                aria-label={isAr ? "إغلاق" : "Close"}
                className="ep-bar-icon-btn ep-press h-7 w-7 rounded-full flex items-center justify-center text-muted hover:text-white cursor-pointer shrink-0"
              >
                <AppCloseIcon size={15} />
              </button>
            </GlassHoverTip>
          </div>

          <div className="px-5 pb-2 shrink-0">{categoryRail}</div>

          {optionsContent}
        </div>
      </>
    );
  }

  return (
    <div dir={dir} className="anim-tab-in flex-1 min-h-0 flex flex-col gap-2.5">
      <div className="shrink-0 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => void handleRequestCancel()}
            className="ep-glass-pill ep-press h-8 px-3 rounded-full text-[11px] font-medium text-secondary hover:text-white cursor-pointer whitespace-nowrap"
          >
            {isAr ? "إلغاء" : "Cancel"}
          </button>
          <div className="w-[116px]">
            <SegmentedTabs
              ariaLabel={isAr ? "نوع الشخصية" : "Character base style"}
              size="xs"
              fullWidth
              value={recipe.base === 1 ? "boy" : "girl"}
              items={[
                { value: "girl", label: isAr ? "بنت" : "Girl" },
                { value: "boy", label: isAr ? "ولد" : "Boy" },
              ]}
              onChange={handleBaseSwitch}
            />
          </div>
          <button
            type="button"
            onClick={() => onSave(encodeCustomAvatar(recipe))}
            className="ep-glass-primary-pill ep-press h-8 px-3 rounded-full text-[11px] font-semibold text-white cursor-pointer whitespace-nowrap"
          >
            {isAr ? "حفظ" : "Save"}
          </button>
        </div>

        {heroStage}
        {utilityToolbar}
        {categoryRail}
      </div>

      {optionsContent}
    </div>
  );
}

interface AvatarStudioModalProps {
  open: boolean;
  initialId: CustomAvatarId;
  onSave: (nextId: CustomAvatarId) => void;
  onCancel: () => void;
  willReplaceOldest?: boolean;
}

export function AvatarStudioModal({
  open,
  initialId,
  onSave,
  onCancel,
  willReplaceOldest = false,
}: AvatarStudioModalProps) {
  const { locale, dir } = useI18n();
  const isAr = locale === "ar";
  const { mounted, exiting } = useAnimatedPresence(open, 200);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const cancelHandlerRef = useRef<(() => void) | null>(null);
  const confirmPending = useConfirmStore((s) => s.pending !== null);
  const [sessionSeq, setSessionSeq] = useState(0);
  const lastOpenRef = useRef(false);

  useEffect(() => {
    if (open && !lastOpenRef.current) {
      setSessionSeq((n) => n + 1);
    }
    lastOpenRef.current = open;
  }, [open]);

  useModalFocusTrap(open && !exiting && !confirmPending, sheetRef);

  if (!mounted || typeof document === "undefined") return null;

  return createPortal(
    <div
      dir={dir}
      role="dialog"
      aria-modal="true"
      aria-label={isAr ? "استوديو تخصيص الشخصية" : "Avatar Studio"}
      className={`fixed inset-0 z-[112] flex items-center justify-center p-4 ${
        exiting ? "pointer-events-none" : ""
      }`}
    >
      <div
        aria-hidden="true"
        onPointerDown={() => {
          if (exiting || useConfirmStore.getState().pending) return;
          cancelHandlerRef.current?.();
        }}
        className={`ep-modal-backdrop fixed inset-0 ${
          exiting ? "anim-backdrop-out" : "anim-backdrop-in"
        }`}
      />
      <div
        ref={sheetRef}
        tabIndex={-1}
        onPointerDown={(e) => e.stopPropagation()}
        className={`ep-glass-sheet ep-studio-sheet ${
          exiting ? "ep-studio-modal-out" : "ep-studio-modal-in"
        } relative z-10 w-full max-w-[680px] h-[548px] max-h-[86vh] rounded-[28px] overflow-hidden grid grid-cols-12 focus:outline-none`}
      >
        <AvatarCustomizerStudio
          key={sessionSeq}
          initialId={initialId}
          onSave={onSave}
          onCancel={onCancel}
          willReplaceOldest={willReplaceOldest}
          cancelHandlerRef={cancelHandlerRef}
          modalLayout
        />
      </div>
    </div>,
    document.body,
  );
}
