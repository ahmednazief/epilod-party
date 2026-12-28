import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  AppArrowIcon,
  AppCheckIcon,
  AppExtrasIcon,
  AppEyeIcon,
  AppGlassesIcon,
  AppHairIcon,
  AppOutfitIcon,
  AppResetIcon,
  AppShuffleIcon,
  AppSkinIcon,
  AppSmileIcon,
} from "../AppIcons";
import { GlassHoverTip } from "../GlassHoverTip";
import { SegmentedTabs, type SegmentedTabItem } from "../SegmentedTabs";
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
  | "extras";

import { useI18n } from "../../../i18n";
import { localizeAvatarLabel } from "./customAvatarLabelsAr";

const STUDIO_TAB_AR: Record<StudioTab, string> = {
  skin: "لون البشرة",
  hair: "الشعر والحجاب",
  eyes: "العيون والحواجب",
  face: "التعبير واللحية",
  glasses: "النظارات",
  outfit: "الملابس",
  extras: "الإكسسوارات والخلفية",
};

const STUDIO_ICON_TABS: ReadonlyArray<{
  id: StudioTab;
  label: string;
  Icon: typeof AppSkinIcon;
}> = [
  { id: "skin", label: "Skin Tone", Icon: AppSkinIcon },
  { id: "hair", label: "Hair & Hijab", Icon: AppHairIcon },
  { id: "eyes", label: "Eyes & Brows", Icon: AppEyeIcon },
  { id: "face", label: "Expression & Beard", Icon: AppSmileIcon },
  { id: "glasses", label: "Glasses & Shades", Icon: AppGlassesIcon },
  { id: "outfit", label: "Outfit", Icon: AppOutfitIcon },
  { id: "extras", label: "Headwear & Backdrop", Icon: AppExtrasIcon },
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

const EXTRAS_SUB_TABS: ReadonlyArray<SegmentedTabItem<"headwear" | "backdrop">> = [
  { value: "headwear", label: "Headwear" },
  { value: "backdrop", label: "Backdrop" },
];

function MiniRecipePreview({
  recipe,
  size = 48,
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
      <div className="flex justify-center py-1 px-1">
        <div className={`inline-grid ${colsClass} gap-2`}>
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
              <button
                key={c.id}
                type="button"
                onClick={() => onSelect(idx)}
                aria-label={localizeAvatarLabel(c.label, isAr)}
                aria-pressed={active}
                title={localizeAvatarLabel(c.label, isAr)}
                style={{ backgroundColor: c.hex }}
                className={`ep-press relative w-[22px] h-[22px] rounded-full flex items-center justify-center cursor-pointer ${
                  active
                    ? "ring-2 ring-white ring-offset-2 ring-offset-[#12111c] scale-110 shadow-[0_4px_12px_rgba(0,0,0,0.45)]"
                    : "ring-1 ring-white/20 hover:scale-110"
                }`}
              >
                {active && (
                  <AppCheckIcon
                    size={10}
                    className={`anim-pop-in ${
                      isLight
                        ? "text-slate-900"
                        : "text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.65)]"
                    }`}
                  />
                )}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

interface AvatarCustomizerStudioProps {
  initialId: CustomAvatarId;
  onChange: (nextId: CustomAvatarId) => void;
  onBack: () => void;
  compact?: boolean;
}

export function AvatarCustomizerStudio({
  initialId,
  onChange,
  onBack,
  compact = false,
}: AvatarCustomizerStudioProps) {
  const { locale, dir } = useI18n();
  const isAr = locale === "ar";
  const initialRecipeRef = useRef<CustomAvatarRecipe>(decodeCustomAvatar(initialId));
  const [recipe, setRecipe] = useState<CustomAvatarRecipe>(() =>
    decodeCustomAvatar(initialId),
  );
  const [activeTab, setActiveTab] = useState<StudioTab>("hair");
  const [hairFilter, setHairFilter] = useState<"all" | HairCategory>("all");
  const [extrasSubTab, setExtrasSubTab] = useState<"headwear" | "backdrop">("headwear");
  const [popSeq, setPopSeq] = useState(0);
  const [shuffleSpin, setShuffleSpin] = useState(false);

  const railContainerRef = useRef<HTMLDivElement | null>(null);
  const railButtonRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const prevRailTabRef = useRef<StudioTab>(activeTab);
  const [railIndicator, setRailIndicator] = useState<{ left: number; width: number }>({
    left: 0,
    width: 0,
  });
  const [railMorphing, setRailMorphing] = useState(false);
  const [railPressed, setRailPressed] = useState(false);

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
  }, [activeTab, compact]);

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
  const draftFacialHairRef = useRef<number>(recipe.facialHair);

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
    setRecipe(next);
    triggerStagePop();
    onChange(encodeCustomAvatar(next));
  };

  const updateField = <K extends keyof CustomAvatarRecipe>(
    key: K,
    val: CustomAvatarRecipe[K],
  ) => {
    const next = { ...recipe, [key]: val };
    if (key === "hairOrHijabColor") {
      if (isHijabStyle(recipe.hairStyle)) {
        draftHijabColorRef.current = val;
      } else {
        draftHairColorRef.current = val;
      }
    }
    if (key === "facialHair") {
      draftFacialHairRef.current = val;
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

    if (nextBase === "boy" && hairFilter === "hijab") {
      setHairFilter("all");
    }

    commitRecipe({
      ...recipe,
      base: nextBaseNum,
      hairStyle: targetHair,
      hairOrHijabColor: targetColor,
      facialHair: nextFacialHair,
    });
  };

  const handleSelectHair = (hairIdx: number) => {
    const wasHijab = isHijabStyle(recipe.hairStyle);
    const nowHijab = isHijabStyle(hairIdx);

    if (wasHijab !== nowHijab) {
      if (wasHijab) {
        draftHijabColorRef.current = recipe.hairOrHijabColor;
      } else {
        draftHairColorRef.current = recipe.hairOrHijabColor;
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

    commitRecipe({
      ...recipe,
      hairStyle: hairIdx,
      hairOrHijabColor: nextColor,
      facialHair: nowHijab ? 0 : recipe.facialHair,
    });
  };

  const handleRandomize = () => {
    setShuffleSpin(true);
    if (spinTimerRef.current !== null) window.clearTimeout(spinTimerRef.current);
    spinTimerRef.current = window.setTimeout(() => setShuffleSpin(false), 260);

    const next = randomizeCustomRecipe(recipe.base === 1 ? "boy" : "girl");
    if (isHijabStyle(next.hairStyle)) {
      draftHijabColorRef.current = next.hairOrHijabColor;
    } else {
      draftHairColorRef.current = next.hairOrHijabColor;
    }
    draftFacialHairRef.current = next.facialHair;
    commitRecipe(next);
  };

  const handleReset = () => {
    const base = initialRecipeRef.current;
    commitRecipe(base);
  };

  const isHijab = isHijabStyle(recipe.hairStyle);
  const activeBg = BG_THEMES[recipe.bgTheme] ?? BG_THEMES[0];
  const tileAvatarSize = compact ? 48 : 52;
  const heroSize = compact ? 96 : 104;
  const gridGapClass = compact ? "gap-1.5" : "gap-2";

  const renderTileButton = (
    key: string,
    label: string,
    active: boolean,
    candidate: CustomAvatarRecipe,
    onClick: () => void,
    disabled = false,
    disabledTip?: string,
    overlayLabel?: string,
    _mannequinMode?: AvatarMannequinMode,
  ) => (
    <button
      key={key}
      type="button"
      disabled={disabled}
      onClick={onClick}
      aria-label={label}
      aria-pressed={active}
      title={disabled && disabledTip ? disabledTip : label}
      className={`ep-press relative rounded-2xl py-1.5 px-1 flex items-center justify-center ${
        disabled
          ? "opacity-30 cursor-not-allowed bg-white/[0.02]"
          : active
            ? "bg-accent/25 ring-2 ring-accent-soft text-white shadow-[0_6px_18px_rgba(124,58,237,0.3)] cursor-pointer"
            : "bg-white/[0.045] hover:bg-white/[0.09] text-secondary hover:text-white cursor-pointer"
      }`}
    >
      <MiniRecipePreview recipe={candidate} size={tileAvatarSize} />
      {overlayLabel && (
        <span className="pointer-events-none absolute bottom-1 left-1/2 -translate-x-1/2 px-1.5 py-[1px] rounded-full bg-black/70 border border-white/15 text-[9px] font-semibold leading-tight text-white/90 whitespace-nowrap">
          {overlayLabel}
        </span>
      )}
    </button>
  );

  return (
    <div dir={dir} className="anim-tab-in flex-1 min-h-0 flex flex-col gap-2.5">
      {/* Top Action Bar + Prominent Hero Character Stage */}
      <div className="shrink-0 space-y-2.5">
        <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2">
          <div className="justify-self-start">
            <GlassHoverTip label={isAr ? "العودة للقوالب" : "Back to Presets"}>
              <button
                type="button"
                onClick={onBack}
                aria-label={isAr ? "العودة للقوالب" : "Back to Presets"}
                className="ep-glass-pill ep-press h-8 px-2.5 rounded-full inline-flex items-center gap-1 text-[11px] font-medium text-secondary hover:text-white cursor-pointer"
              >
                <AppArrowIcon direction={isAr ? "right" : "left"} size={12} />
                <span>{isAr ? "القوالب" : "Presets"}</span>
              </button>
            </GlassHoverTip>
          </div>

          <div className="w-[116px] justify-self-center">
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

          <div className="flex items-center gap-1 justify-self-end">
            <GlassHoverTip label={isAr ? "مظهر عشوائي" : "Randomize look"}>
              <button
                type="button"
                onClick={handleRandomize}
                aria-label={isAr ? "مظهر عشوائي" : "Randomize look"}
                className="ep-glass-pill ep-press h-8 w-8 rounded-full flex items-center justify-center text-secondary hover:text-white cursor-pointer"
              >
                <AppShuffleIcon
                  size={12}
                  className={`transition-transform duration-250 ${
                    shuffleSpin ? "rotate-180" : ""
                  }`}
                />
              </button>
            </GlassHoverTip>
            <GlassHoverTip label={isAr ? "إعادة الضبط" : "Reset changes"}>
              <button
                type="button"
                onClick={handleReset}
                aria-label={isAr ? "إعادة الضبط" : "Reset changes"}
                className="ep-glass-pill ep-press h-8 w-8 rounded-full flex items-center justify-center text-secondary hover:text-white cursor-pointer"
              >
                <AppResetIcon size={12} />
              </button>
            </GlassHoverTip>
            <button
              type="button"
              onClick={onBack}
              className="ep-glass-pill-active ep-press h-8 px-3 rounded-full text-[11px] font-semibold text-white cursor-pointer"
            >
              {isAr ? "تم" : "Done"}
            </button>
          </div>
        </div>

        {/* Centered Hero Stage */}
        <div className="relative flex items-center justify-center py-1">
          <div
            aria-hidden="true"
            style={{ backgroundColor: activeBg.glow }}
            className="pointer-events-none absolute w-28 h-28 rounded-full blur-2xl opacity-25 transition-colors duration-300"
          />
          <div
            key={popSeq}
            style={{ width: heroSize, height: heroSize }}
            className={`relative z-10 inline-flex items-center justify-center rounded-full ring-2 ring-accent/75 shadow-[0_10px_28px_rgba(124,58,237,0.42)] ${
              popSeq > 0 ? "anim-studio-pop" : ""
            }`}
          >
            <MiniRecipePreview recipe={recipe} size={heroSize} />
          </div>
        </div>

        {/* Single-Row Custom Icon Category Rail with Sliding Droplet Indicator */}
        <div
          ref={railContainerRef}
          role="tablist"
          aria-label={isAr ? "فئات تخصيص الشخصية" : "Character customization categories"}
          dir="ltr"
          className="ep-glass-tray relative grid grid-cols-7 gap-1 p-1 rounded-full"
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
            const localizedLabel = isAr ? STUDIO_TAB_AR[id] : label;
            return (
              <GlassHoverTip key={id} label={localizedLabel} className="flex w-full">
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
                  onClick={() => setActiveTab(id)}
                  className={`ep-press relative z-10 h-7.5 w-full rounded-full flex items-center justify-center cursor-pointer ${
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
      </div>

      {/* Concise Scrollable Options Area with Smooth Edge Fade */}
      <div
        key={activeTab}
        className="anim-tab-in flex-1 min-h-0 overflow-y-auto overflow-x-hidden ps-0.5 pe-1.5 pt-2 pb-3 [mask-image:linear-gradient(to_bottom,transparent,black_8px,black_calc(100%-10px),transparent)]"
      >
        {activeTab === "skin" && (
          <div className="space-y-2">
            <div className="flex items-center justify-between px-0.5">
              <span className="text-[11px] font-medium text-secondary">
                {isAr ? "لون البشرة" : "Skin Tone"}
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

          return (
            <div className="space-y-2.5">
              <ColorSwatchStrip
                label={
                  effectiveHairFilter === "hijab" || isHijab
                    ? isAr
                      ? "لون الحجاب"
                      : "Hijab Color"
                    : isAr
                      ? "لون الشعر"
                      : "Hair Color"
                }
                colors={effectiveHairFilter === "hijab" || isHijab ? HIJAB_COLORS : HAIR_COLORS}
                selectedIdx={recipe.hairOrHijabColor}
                onSelect={(idx) => updateField("hairOrHijabColor", idx)}
                hideValueLabel={false}
              />

              <SegmentedTabs
                ariaLabel={isAr ? "تصفية التسريحات" : "Filter hairstyles"}
                variant="underline"
                value={effectiveHairFilter}
                items={hairFilterItems}
                onChange={setHairFilter}
                trailing={
                  <span className="text-[10.5px] font-medium text-white/60 truncate max-w-[115px]">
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
                                    : draftHijabColorRef.current
                                  : isHijab
                                    ? draftHairColorRef.current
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
            <ColorSwatchStrip
              label={isAr ? "لون الإطار" : "Frame Color"}
              colors={ACC_COLORS}
              selectedIdx={recipe.accColor}
              onSelect={(idx) => updateField("accColor", idx)}
              hideValueLabel={false}
            />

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
          <div className="space-y-2.5">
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

        {activeTab === "extras" && (
          <div className="space-y-2.5">
            <SegmentedTabs
              ariaLabel={isAr ? "تصنيف الإضافات" : "Extras sub-category"}
              variant="underline"
              value={extrasSubTab}
              items={EXTRAS_SUB_TABS.map((item) => ({
                ...item,
                label: isAr
                  ? item.value === "headwear"
                    ? "قبعات"
                    : "خلفية"
                  : item.label,
              }))}
              onChange={setExtrasSubTab}
            />

            {extrasSubTab === "headwear" ? (
              <>
                <ColorSwatchStrip
                  label={isAr ? "لون الإكسسوار" : "Accessory Color"}
                  colors={ACC_COLORS}
                  selectedIdx={recipe.accColor}
                  onSelect={(idx) => updateField("accColor", idx)}
                  hideValueLabel={false}
                />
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
              </>
            ) : (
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
            )}
          </div>
        )}
      </div>
    </div>
  );
}
