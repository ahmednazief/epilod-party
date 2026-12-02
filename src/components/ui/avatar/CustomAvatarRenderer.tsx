import { useId, type ReactNode } from "react";
import {
  ACC_COLORS,
  BG_THEMES,
  BROW_STYLES,
  decodeCustomAvatar,
  EYE_COLORS,
  EYE_STYLES,
  EYEWEAR_OPTIONS,
  FACIAL_HAIR_STYLES,
  HAIR_COLORS,
  HAIR_STYLES,
  HEADWEAR_OPTIONS,
  HIJAB_COLORS,
  MOUTH_STYLES,
  OUTFIT_COLORS,
  OUTFIT_STYLES,
  SKIN_TONES,
  type CustomAvatarRecipe,
} from "./customAvatarSchema";

export type AvatarMannequinMode =
  | "skin"
  | "hair"
  | "eyes"
  | "brows"
  | "mouth"
  | "beard"
  | "eyewear"
  | "outfit"
  | "headwear"
  | "backdrop";

function BackHairLayer({
  styleId,
  color,
  accent,
}: {
  styleId: string;
  color: string;
  accent: string;
  isGirl?: boolean;
}): ReactNode {
  switch (styleId) {
    // ── BOY SHORT (0..7) — match crown cleanly with zero double-shell halo ────
    case "boy-fade":
      return (
        <path
          d="M16.4 30.5 C16.6 16.2 23.6 13.0 32 13.0 C40.4 13.0 47.4 16.2 47.6 30.5 L45 33 L19 33 Z"
          fill={color}
        />
      );
    case "boy-textured":
      return (
        <path
          d="M16.0 30.8 C16.2 16.0 23.2 12.6 32 12.6 C40.8 12.6 47.8 16.0 48.0 30.8 L45.5 33 L18.5 33 Z"
          fill={color}
        />
      );
    case "boy-curly":
      return (
        <g>
          <path
            d="M15.4 30.2 C14.6 25.8 15.2 21.0 17.6 18.2 C18.6 14.4 22.0 12.2 26.2 12.4 C29.0 10.8 35.0 10.8 37.8 12.4 C42.0 12.2 45.4 14.4 46.4 18.2 C48.8 21.0 49.4 25.8 48.6 30.2 L45.5 33.5 L18.5 33.5 Z"
            fill={color}
          />
        </g>
      );
    case "boy-side-part":
      return (
        <path
          d="M16.2 31 C16.4 16.0 23.6 12.8 32.4 12.8 C41.0 12.8 47.6 16.2 47.8 31 L45.5 33.5 L18.5 33.5 Z"
          fill={color}
        />
      );
    case "boy-curtains":
      return (
        <g>
          <path
            d="M15.2 32.5 C15.4 16.0 22.8 12.8 32 12.8 C41.2 12.8 48.6 16.0 48.8 32.5 C48.6 37.5 46.4 40.8 43.2 42 L20.8 42 C17.6 40.8 15.4 37.5 15.2 32.5 Z"
            fill={color}
          />
          <path
            d="M15.4 33 C16 38 18 41 21 42 L43 42 C46 41 48 38 48.6 33 Z"
            fill="#000000"
            fillOpacity="0.22"
          />
        </g>
      );
    case "boy-buzz":
      return (
        <path
          d="M16.8 29.0 C17.0 16.8 23.8 13.8 32 13.8 C40.2 13.8 47.0 16.8 47.2 29.0 Z"
          fill={color}
        />
      );
    case "boy-wavy":
      return (
        <path
          d="M15.8 31 C16.0 16.0 23.2 12.6 32 12.6 C40.8 12.6 48.0 16.0 48.2 31 L45.5 33.5 L18.5 33.5 Z"
          fill={color}
        />
      );
    case "boy-undercut":
      return (
        <path
          d="M16.2 29.8 C16.6 15.6 23.8 11.8 32.4 11.8 C41.0 11.8 47.4 15.6 47.8 29.8 L45.5 32.5 L18.5 32.5 Z"
          fill={color}
        />
      );

    // ── BOY LONG (8..13) — seamless tapered nape flow (no detached boxes) ───
    case "boy-wolf":
      return (
        <g>
          <path
            d="M15.6 30.5 C15.8 16.0 22.8 12.6 32 12.6 C41.2 12.6 48.2 16.0 48.4 30.5 C49.2 35.8 48.2 40.5 46.5 44.5 C43.8 43.2 41.2 44.8 38.2 45.8 C35.5 44.5 28.5 44.5 25.8 45.8 C22.8 44.8 20.2 43.2 17.5 44.5 C15.8 40.5 14.8 35.8 15.6 30.5 Z"
            fill={color}
          />
          <path
            d="M16.5 33 C16.5 38 17.8 42.2 19 44.5 L45 44.5 C46.2 42.2 47.5 38 47.5 33 Z"
            fill="#000000"
            fillOpacity="0.24"
          />
        </g>
      );
    case "boy-shoulder":
      return (
        <g>
          <path
            d="M15.6 31 C15.8 15.2 23.0 11.6 32 11.6 C41.0 11.6 48.2 15.2 48.4 31 C49.4 36.8 48.2 41.8 45.6 45 C41.5 43.8 22.5 43.8 18.4 45 C15.8 41.8 14.6 36.8 15.6 31 Z"
            fill={color}
          />
          <path
            d="M16 33 C16 38.5 17.5 42.5 19.5 44.5 L44.5 44.5 C46.5 42.5 48 38.5 48 33 Z"
            fill="#000000"
            fillOpacity="0.24"
          />
        </g>
      );
    case "boy-manbun":
      return (
        <g>
          {/* Centered top-back bun anchored behind crown */}
          <circle cx="32" cy="10.4" r="4.4" fill={color} />
          <path
            d="M28.4 12.2 Q32 13.6 35.6 12.2"
            fill="none"
            stroke={accent}
            strokeWidth="1.4"
            strokeLinecap="round"
          />
          <path
            d="M16.6 29.5 C17.0 16.2 23.6 12.8 32 12.8 C40.4 12.8 47.0 16.2 47.4 29.5 L45.5 34 L18.5 34 Z"
            fill={color}
          />
        </g>
      );
    case "boy-long-curl":
      return (
        <g>
          <path
            d="M15.0 30.8 C14.4 25.5 15.4 20.5 17.8 17.5 C19.5 13.8 25.0 12.0 32 12.0 C39.0 12.0 44.5 13.8 46.2 17.5 C48.6 20.5 49.6 25.5 49.0 30.8 C50.4 35.2 49.6 40.5 46.2 43.8 C43.2 45.2 39.2 44.2 36.0 45.2 C33.5 46.0 30.5 46.0 28.0 45.2 C24.8 44.2 20.8 45.2 17.8 43.8 C14.4 40.5 13.6 35.2 15.0 30.8 Z"
            fill={color}
          />
          <path
            d="M15.8 33.5 C16.2 39 18 42.8 20.5 44.8 L43.5 44.8 C46 42.8 47.8 39 48.2 33.5 Z"
            fill="#000000"
            fillOpacity="0.24"
          />
        </g>
      );
    case "boy-dreads":
      return (
        <g>
          <path
            d="M15.2 30.5 C15.4 15.8 22.8 12.4 32 12.4 C41.2 12.4 48.6 15.8 48.8 30.5 C49.4 36.5 48.5 42.0 45.8 45.6 C44.2 45.6 43.0 44.6 42.0 43.2 C41.0 44.8 39.5 45.8 37.8 45.6 C36.6 45.4 35.2 44.4 32 44.4 C28.8 44.4 27.4 45.4 26.2 45.6 C24.5 45.8 23.0 44.8 22.0 43.2 C21.0 44.6 19.8 45.6 18.2 45.6 C15.5 42.0 14.6 36.5 15.2 30.5 Z"
            fill={color}
          />
          <path
            d="M16 33.5 L48 33.5 L45.5 44.8 L18.5 44.8 Z"
            fill="#000000"
            fillOpacity="0.24"
          />
        </g>
      );
    case "boy-curtain-long":
      return (
        <g>
          <path
            d="M14.8 32 C15.0 15.8 22.6 12.6 32 12.6 C41.4 12.6 49.0 15.8 49.2 32 C49.6 38.2 48.0 43.5 44.2 46.2 C40.2 44.8 23.8 44.8 19.8 46.2 C16.0 43.5 14.4 38.2 14.8 32 Z"
            fill={color}
          />
          <path
            d="M15.5 33.5 C16 39.2 17.8 43.5 20.5 45.8 L43.5 45.8 C46.2 43.5 48 39.2 48.5 33.5 Z"
            fill="#000000"
            fillOpacity="0.24"
          />
        </g>
      );

    // ── GIRL SHORT (14..19) ──────────────────────────────────────────────────
    case "girl-pixie":
      return (
        <g>
          <path
            d="M15.4 31.5 C15.6 16.0 22.8 12.8 32 12.8 C41.2 12.8 48.4 16.0 48.6 31.5 C47.8 37.2 44.8 40.5 41.0 41.2 L23.0 41.2 C19.2 40.5 16.2 37.2 15.4 31.5 Z"
            fill={color}
          />
          <path d="M16 34 C17.5 39 20.5 40.8 23 41.2 L41 41.2 C43.5 40.8 46.5 39 48 34 Z" fill="#000000" fillOpacity="0.2" />
        </g>
      );
    case "girl-french-bob":
      return (
        <g>
          <path
            d="M14.0 33 C14.2 16.0 22.2 12.8 32 12.8 C41.8 12.8 49.8 16.0 50.0 33 C50.4 40.2 48.6 45.4 45.6 46.8 C42.8 46.0 40.5 46.8 32 46.8 C23.5 46.8 21.2 46.0 18.4 46.8 C15.4 45.4 13.6 40.2 14.0 33 Z"
            fill={color}
          />
          <path d="M15 35 L49 35 L46 46.5 L18 46.5 Z" fill="#000000" fillOpacity="0.22" />
        </g>
      );
    case "girl-chin-bob":
      return (
        <g>
          <path
            d="M13.8 33.5 C13.8 16.0 22.0 12.8 32 12.8 C42.0 12.8 50.2 16.0 50.2 33.5 C50.4 41.8 46.8 47.4 41.8 48.6 C37.8 47.8 26.2 47.8 22.2 48.6 C17.2 47.4 13.6 41.8 13.8 33.5 Z"
            fill={color}
          />
          <path d="M14.5 35.5 L49.5 35.5 L44 48.2 L20 48.2 Z" fill="#000000" fillOpacity="0.22" />
        </g>
      );
    case "girl-wavy-lob":
      return (
        <g>
          <path
            d="M13.6 32 C13.6 15.8 21.8 12.8 32 12.8 C42.2 12.8 50.4 15.8 50.4 32 C52.0 37.5 50.0 42 51.0 47 C51.6 50.5 49.4 53.5 47.0 54.0 L17.0 54.0 C14.6 53.5 12.4 50.5 13.0 47 C14.0 42 12.0 37.5 13.6 32 Z"
            fill={color}
          />
          <path d="M14 35.5 L50 35.5 L47.5 53.8 L16.5 53.8 Z" fill="#000000" fillOpacity="0.22" />
          <path d="M16 39 Q14 45 16.5 51 M48 39 Q50 45 47.5 51" fill="none" stroke={accent} strokeWidth="1.25" strokeLinecap="round" opacity="0.38" />
        </g>
      );
    case "girl-curly-bob":
      return (
        <g>
          <path
            d="M14.2 30.8 C12.8 26.5 13.6 20.8 16.8 17.8 C18.2 14.0 22.0 12.2 26.4 12.4 C29.0 10.8 35.0 10.8 37.6 12.4 C42.0 12.2 45.8 14.0 47.2 17.8 C50.4 20.8 51.2 26.5 49.8 30.8 C52.0 34.8 51.4 40.8 48.2 43.8 C48.8 47.2 46.0 49.5 42.2 49.0 L21.8 49.0 C18.0 49.5 15.2 47.2 15.8 43.8 C12.6 40.8 12.0 34.8 14.2 30.8 Z"
            fill={color}
          />
          <path d="M15 35 L49 35 L44.5 48.8 L19.5 48.8 Z" fill="#000000" fillOpacity="0.22" />
          <path d="M16.5 37 Q14.5 41 17 44.5 M47.5 37 Q49.5 41 47 44.5" fill="none" stroke={accent} strokeWidth="1.25" strokeLinecap="round" opacity="0.38" />
        </g>
      );
    case "girl-wolf":
      return (
        <g>
          <path
            d="M14.0 31.5 C14.2 15.8 22.0 12.8 32 12.8 C42.0 12.8 49.8 15.8 50.0 31.5 C51.4 38.2 53.0 43.5 51.0 47.5 C48.5 46.2 46.5 47.0 44.8 52.0 C41.2 50.2 37.0 51.5 32 51.5 C27.0 51.5 22.8 50.2 19.2 52.0 C17.5 47.0 15.5 46.2 13.0 47.5 C11.0 43.5 12.6 38.2 14.0 31.5 Z"
            fill={color}
          />
          <path d="M14.5 35 L49.5 35 L45.5 51.2 L18.5 51.2 Z" fill="#000000" fillOpacity="0.22" />
        </g>
      );

    // ── GIRL LONG (20..29) ───────────────────────────────────────────────────
    case "girl-sleek":
      return (
        <g>
          <path
            d="M13.4 30 C13.4 15.2 22.0 12.8 32 12.8 C42.0 12.8 50.6 15.2 50.6 30 L51.6 64 L12.4 64 Z"
            fill={color}
          />
          <path d="M13.8 34 L50.2 34 L51.2 64 L12.8 64 Z" fill="#000000" fillOpacity="0.22" />
          <line x1="16" y1="36" x2="15.4" y2="60" stroke={accent} strokeWidth="1.25" strokeLinecap="round" opacity="0.36" />
          <line x1="48" y1="36" x2="48.6" y2="60" stroke={accent} strokeWidth="1.25" strokeLinecap="round" opacity="0.36" />
        </g>
      );
    case "girl-waves":
      return (
        <g>
          <path
            d="M12.6 30.5 C12.6 15.2 21.6 12.6 32 12.6 C42.4 12.6 51.4 15.2 51.4 30.5 C53.4 38 50.8 44.5 52.4 51.5 C53.6 56 51.8 60 51.2 64 L12.8 64 C12.2 60 10.4 56 11.6 51.5 C13.2 44.5 10.6 38 12.6 30.5 Z"
            fill={color}
          />
          <path d="M13 34 L51 34 L51 64 L13 64 Z" fill="#000000" fillOpacity="0.22" />
          <path d="M15.8 39 Q13.5 47 16.5 56 M48.2 39 Q50.5 47 47.5 56" fill="none" stroke={accent} strokeWidth="1.4" strokeLinecap="round" opacity="0.38" />
        </g>
      );
    case "girl-curls":
      return (
        <g>
          <path
            d="M13.6 29.5 C11.8 25 12.8 19.8 16.2 17.0 C17.8 13.6 21.8 12.0 26.4 12.2 C29.0 10.6 35.0 10.6 37.6 12.2 C42.2 12.0 46.2 13.6 47.8 17.0 C51.2 19.8 52.2 25 50.4 29.5 C53.0 33.8 52.6 39.8 49.8 43.2 C52.4 47 52.0 53 49.4 56.5 C50.8 59.5 49.6 62.5 48.0 64 L16.0 64 C14.4 62.5 13.2 59.5 14.6 56.5 C12.0 53 11.6 47 14.2 43.2 C11.4 39.8 11.0 33.8 13.6 29.5 Z"
            fill={color}
          />
          <path d="M14 34 L50 34 L48 64 L16 64 Z" fill="#000000" fillOpacity="0.22" />
          <path d="M15.5 38 Q13.5 42 16 45.5 M48.5 38 Q50.5 42 48 45.5 M16 50 Q14 54 16.5 58 M48 50 Q50 54 47.5 58" fill="none" stroke={accent} strokeWidth="1.25" strokeLinecap="round" opacity="0.38" />
        </g>
      );
    case "girl-ponytail":
      return (
        <g>
          <path d="M15.8 30.5 C16.4 16.0 23.0 12.8 32 12.8 C41.0 12.8 47.6 16.0 48.2 30.5 Z" fill={color} />
          <path d="M36 13.8 C48.2 9.2 57.0 18.4 53.2 38.5 C51.5 43.5 48.2 46.5 46.0 48 C48.0 40 48.2 31.5 44.2 26 C42.0 22.8 39.0 22 36.5 22 Z" fill={color} />
          <path d="M41.5 15.5 Q49.2 21.5 50.2 33" fill="none" stroke={accent} strokeWidth="1.45" strokeLinecap="round" opacity="0.48" />
          <ellipse cx="38.2" cy="16.2" rx="3.4" ry="2.6" fill={accent} />
        </g>
      );
    case "girl-twintails":
      return (
        <g>
          <path d="M15.8 30.5 C16.4 16.0 23.0 12.8 32 12.8 C41.0 12.8 47.6 16.0 48.2 30.5 Z" fill={color} />
          <path d="M16.2 21.2 C8.4 21.0 5.8 36.8 10.0 56 C13.2 50 15.6 41 16.8 32.5 Z" fill={color} />
          <path d="M47.8 21.2 C55.6 21.0 58.2 36.8 54.0 56 C50.8 50 48.4 41 47.2 32.5 Z" fill={color} />
          <path d="M12.5 27.5 Q10 38 11.2 49 M51.5 27.5 Q54 38 52.8 49" fill="none" stroke={accent} strokeWidth="1.2" strokeLinecap="round" opacity="0.4" />
          <circle cx="15.4" cy="23.5" r="2.6" fill={accent} />
          <circle cx="48.6" cy="23.5" r="2.6" fill={accent} />
        </g>
      );
    case "girl-buns":
      return (
        <g>
          <path d="M9.4 19.2 C9.4 13.8 13.2 11.0 17.2 12.0 C20.5 13.0 21.8 16.2 21.0 20.5 C19.5 24.5 14.2 25.5 11.2 23.5 C9.8 22.2 9.4 20.5 9.4 19.2 Z" fill={color} />
          <path d="M54.6 19.2 C54.6 13.8 50.8 11.0 46.8 12.0 C43.5 13.0 42.2 16.2 43.0 20.5 C44.5 24.5 49.8 25.5 52.8 23.5 C54.2 22.2 54.6 20.5 54.6 19.2 Z" fill={color} />
          <path d="M12.8 15.2 Q16 13.6 18.5 16.8 M51.2 15.2 Q48 13.6 45.5 16.8" fill="none" stroke={accent} strokeWidth="1.25" strokeLinecap="round" opacity="0.52" />
          <path d="M15.8 30.5 C16.4 16.0 23.0 12.8 32 12.8 C41.0 12.8 47.6 16.0 48.2 30.5 Z" fill={color} />
        </g>
      );
    case "girl-braids":
      return (
        <g>
          <path d="M15.8 31.5 C16.2 16.2 23.0 12.8 32 12.8 C41.0 12.8 47.8 16.2 48.2 31.5 Z" fill={color} />
          <path d="M14.5 37 C11.5 38.5 11.5 42.5 14.8 43.8 C18 42.5 18 38.5 14.5 37 Z" fill={color} />
          <path d="M14.2 43 C11.2 44.5 11.2 48.5 14.4 49.8 C17.5 48.5 17.5 44.5 14.2 43 Z" fill={color} />
          <path d="M14 49 C11.4 50.5 11.4 54.2 14.2 55.4 C17 54.2 17 50.5 14 49 Z" fill={color} />
          <path d="M12.5 55.2 L15.8 55.2 L14.2 60.5 Z" fill={color} />
          <rect x="12.2" y="54.2" width="4" height="1.8" rx="0.9" fill={accent} />
          <path d="M49.5 37 C52.5 38.5 52.5 42.5 49.2 43.8 C46 42.5 46 38.5 49.5 37 Z" fill={color} />
          <path d="M49.8 43 C52.8 44.5 52.8 48.5 49.6 49.8 C46.5 48.5 46.5 44.5 49.8 43 Z" fill={color} />
          <path d="M50 49 C52.6 50.5 52.6 54.2 49.8 55.4 C47 54.2 47 50.5 50 49 Z" fill={color} />
          <path d="M48.2 55.2 L51.5 55.2 L49.8 60.5 Z" fill={color} />
          <rect x="47.8" y="54.2" width="4" height="1.8" rx="0.9" fill={accent} />
        </g>
      );
    case "girl-halfup":
      return (
        <g>
          <path d="M13.4 32 C13.4 15.2 22.0 12.8 32 12.8 C42.0 12.8 50.6 15.2 50.6 32 L51.8 60 L12.2 60 Z" fill={color} />
          <path d="M13.8 35 L50.2 35 L51.2 60 L12.8 60 Z" fill="#000000" fillOpacity="0.22" />
          <path d="M26.8 12.8 C26.8 8.2 29.2 7.0 32 7.0 C34.8 7.0 37.2 8.2 37.2 12.8 C35.8 15.0 28.2 15.0 26.8 12.8 Z" fill={color} />
          <rect x="28.2" y="12.4" width="7.6" height="2" rx="1" fill={accent} />
        </g>
      );
    case "girl-hime":
      return (
        <g>
          <path d="M13.2 31 C13.2 15.2 22.0 12.8 32 12.8 C42.0 12.8 50.8 15.2 50.8 31 L51.6 64 L12.4 64 Z" fill={color} />
          <path d="M13.8 34 L50.2 34 L51.2 64 L12.8 64 Z" fill="#000000" fillOpacity="0.22" />
          <path d="M14.4 28.5 L18.6 28.5 L18.2 45.5 C16.8 46.5 15.2 46.2 14.4 44.5 Z" fill={color} />
          <path d="M45.4 28.5 L49.6 28.5 L49.6 44.5 C48.8 46.2 47.2 46.5 45.8 45.5 Z" fill={color} />
        </g>
      );
    case "girl-side-sweep":
      return (
        <g>
          <path d="M13.8 31 C14.2 15.2 22.4 12.8 32 12.8 C41.8 12.8 50.4 15.6 50.4 32 C51.6 43.5 49.2 54.5 45.8 63 L17.6 57.5 C14.8 49 13.4 39.5 13.8 31 Z" fill={color} />
          <path d="M14.5 35 L50.2 35 L45.8 63 L17.6 57.5 Z" fill="#000000" fillOpacity="0.22" />
          <path d="M46.5 34 Q49.5 45 45.5 57" fill="none" stroke={accent} strokeWidth="1.4" strokeLinecap="round" opacity="0.45" />
        </g>
      );

    // ── GIRL HIJAB (28..31) ──────────────────────────────────────────────────
    case "hijab-classic":
    case "hijab-modern":
    case "hijab-sport":
    case "hijab-pleated":
      return (
        <path
          d="M12.5 34 C12.5 14.5 21 11 32 11 C43 11 51.5 14.5 51.5 34 C51.5 44 48 51 44 54 L20 54 C16 51 12.5 44 12.5 34 Z"
          fill={accent}
        />
      );
    default:
      return (
        <path
          d="M16.2 30.5 C16.4 16.0 23.2 12.8 32 12.8 C40.8 12.8 47.6 16.0 47.8 30.5 Z"
          fill={color}
        />
      );
  }
}

function OutfitLayer({
  styleId,
  color,
  accent,
}: {
  styleId: string;
  color: string;
  accent: string;
}): ReactNode {
  const baseBody = (
    <path d="M11.5 64 C12.5 49 21.5 45 32 45 C42.5 45 51.5 49 52.5 64 Z" fill={color} />
  );
  const neckShadow = (
    <ellipse cx="32" cy="46.2" rx="7.6" ry="2.6" fill="#000000" opacity="0.18" />
  );

  switch (styleId) {
    case "hoodie":
      return (
        <g>
          {baseBody}
          {/* Hood collar rim */}
          <path
            d="M19.5 47.5 Q32 54.5 44.5 47.5 Q42.5 44.5 32 45.2 Q21.5 44.5 19.5 47.5 Z"
            fill={accent}
            opacity="0.22"
          />
          <path d="M21 47 Q32 53.5 43 47" fill="none" stroke={accent} strokeWidth="2.1" strokeLinecap="round" />
          <line x1="27.2" y1="50" x2="27.2" y2="58.5" stroke={accent} strokeWidth="1.8" strokeLinecap="round" />
          <line x1="36.8" y1="50" x2="36.8" y2="58.5" stroke={accent} strokeWidth="1.8" strokeLinecap="round" />
          <circle cx="27.2" cy="59" r="1.1" fill={accent} />
          <circle cx="36.8" cy="59" r="1.1" fill={accent} />
          {neckShadow}
        </g>
      );
    case "varsity":
      return (
        <g>
          {/* Contrast sleeves */}
          <path d="M11.5 64 C12.5 50 18 46.5 23 45.8 L21.5 64 Z" fill={accent} opacity="0.88" />
          <path d="M52.5 64 C51.5 50 46 46.5 41 45.8 L42.5 64 Z" fill={accent} opacity="0.88" />
          <path d="M21 64 L22.5 45.5 Q32 44.5 41.5 45.5 L43 64 Z" fill={color} />
          {/* Striped ribbed collar & snaps */}
          <path d="M24 45.5 Q32 51.5 40 45.5" fill="none" stroke={accent} strokeWidth="2.4" strokeLinecap="round" />
          <line x1="32" y1="49.5" x2="32" y2="64" stroke={accent} strokeWidth="1.5" opacity="0.85" />
          <circle cx="32" cy="53.5" r="1.1" fill={accent} />
          <circle cx="32" cy="58.5" r="1.1" fill={accent} />
          {neckShadow}
        </g>
      );
    case "sweater":
      return (
        <g>
          {baseBody}
          <path d="M22.5 46 Q32 52 41.5 46" fill="none" stroke={accent} strokeWidth="2.8" strokeLinecap="round" opacity="0.88" />
          <path d="M24.5 46.5 Q32 51 39.5 46.5" fill="none" stroke={color} strokeWidth="1" strokeLinecap="round" opacity="0.55" />
          <path d="M16 56 Q32 59.5 48 56" fill="none" stroke={accent} strokeWidth="1.3" strokeLinecap="round" opacity="0.28" />
          {neckShadow}
        </g>
      );
    case "scarf":
      return (
        <g>
          {baseBody}
          {/* Cozy wrapped scarf */}
          <path d="M18.5 47.5 Q32 54.5 45.5 47.5 L44.5 53 Q32 59 19.5 53 Z" fill={accent} />
          <rect x="34.5" y="50.5" width="7.2" height="12.5" rx="2.6" fill={accent} />
          <path d="M22 49.5 Q32 54 42 49.5" fill="none" stroke={color} strokeWidth="1.2" strokeLinecap="round" opacity="0.35" />
          {neckShadow}
        </g>
      );
    case "preppy":
      return (
        <g>
          {baseBody}
          <path d="M24.5 45.5 L32 56 L39.5 45.5 Z" fill={accent} />
          <path d="M24.5 45.5 L29 51.8 L32 49.5 L35 51.8 L39.5 45.5" fill="none" stroke="#FFFFFF" strokeWidth="1.6" strokeLinejoin="round" opacity="0.82" />
          <path d="M30.6 50.8 L33.4 50.8 L32.6 57.5 L32 58.6 L31.4 57.5 Z" fill={color} opacity="0.85" />
          {neckShadow}
        </g>
      );
    case "tech-zip":
      return (
        <g>
          {baseBody}
          {/* High stand collar + angled tech seams */}
          <path d="M22.5 45 L32 48.5 L41.5 45 L40 50 L24 50 Z" fill={accent} opacity="0.25" />
          <path d="M19 49 L25 64 M45 49 L39 64" stroke={accent} strokeWidth="1.9" opacity="0.72" />
          <line x1="32" y1="47.5" x2="32" y2="64" stroke={accent} strokeWidth="1.8" />
          <rect x="30.8" y="51" width="2.4" height="3.2" rx="0.9" fill={accent} />
          {neckShadow}
        </g>
      );
    case "tee":
      return (
        <g>
          {baseBody}
          <path d="M24.5 45.5 Q32 51.2 39.5 45.5" fill="none" stroke={accent} strokeWidth="2.1" strokeLinecap="round" />
          <circle cx="32" cy="56.5" r="3.4" fill={accent} opacity="0.9" />
          <circle cx="32" cy="56.5" r="1.4" fill={color} />
          {neckShadow}
        </g>
      );
    case "cardigan":
      return (
        <g>
          {baseBody}
          <path d="M24.5 45.5 L32 64 L39.5 45.5 Z" fill={accent} />
          <path d="M24.5 45.5 L32 64 L39.5 45.5" fill="none" stroke={color} strokeWidth="1.4" opacity="0.45" />
          <circle cx="32" cy="55.5" r="1.2" fill={color} />
          <circle cx="32" cy="60.5" r="1.2" fill={color} />
          {neckShadow}
        </g>
      );
    case "streetwear":
      return (
        <g>
          <path d="M10 64 C11 48.5 21 44.5 32 44.5 C43 44.5 53 48.5 54 64 Z" fill={color} />
          <path d="M23 45.5 Q32 52.5 41 45.5" fill="none" stroke={accent} strokeWidth="2.3" strokeLinecap="round" />
          <rect x="25.5" y="54" width="13" height="4.8" rx="2.4" fill={accent} opacity="0.9" />
          <line x1="28" y1="56.4" x2="36" y2="56.4" stroke={color} strokeWidth="1.2" strokeLinecap="round" opacity="0.7" />
          {neckShadow}
        </g>
      );
    case "vest":
      return (
        <g>
          {baseBody}
          <path d="M25.5 45.5 L32 64 L38.5 45.5 Z" fill="#F8FAFC" opacity="0.94" />
          <path d="M22.5 46.5 L26.5 64 M41.5 46.5 L37.5 64" stroke={accent} strokeWidth="2" opacity="0.78" />
          <rect x="39.5" y="56.5" width="4.8" height="2.2" rx="1" fill={accent} opacity="0.88" />
          {neckShadow}
        </g>
      );
    case "astro":
      return (
        <g>
          <path d="M12.5 64 C13.5 49.5 22 45.5 32 45.5 C42 45.5 50.5 49.5 51.5 64 Z" fill={color} />
          {/* Metallic space collar ring & chest telemetry module */}
          <path d="M21 46.5 Q32 52.5 43 46.5" fill="none" stroke="#E2E8F0" strokeWidth="2.8" strokeLinecap="round" />
          <rect x="25.5" y="52.5" width="13" height="6.2" rx="2.6" fill="#E2E8F0" />
          <circle cx="29" cy="55.6" r="1.3" fill={accent} />
          <rect x="32" y="54.6" width="4.5" height="2" rx="1" fill={color} />
          {neckShadow}
        </g>
      );
    case "turtleneck":
    default:
      return (
        <g>
          {baseBody}
          <rect x="23.5" y="43.5" width="17" height="7" rx="3.2" fill={color} />
          <path d="M24 47.2 Q32 49.2 40 47.2" fill="none" stroke={accent} strokeWidth="1.5" strokeLinecap="round" opacity="0.65" />
          {neckShadow}
        </g>
      );
  }
}

function HijabChestDrape({
  styleId,
  color,
  accent,
}: {
  styleId: string;
  color: string;
  accent: string;
}): ReactNode {
  if (styleId === "hijab-sport") {
    return (
      <g>
        <path
          d="M17.5 39 C17.5 47 23.5 52 32 52 C40.5 52 46.5 47 46.5 39 L44.5 49 C40 53 24 53 19.5 49 Z"
          fill={color}
        />
        <path d="M21 47 Q32 52.5 43 47" fill="none" stroke={accent} strokeWidth="1.4" opacity="0.65" />
      </g>
    );
  }

  return (
    <g>
      <path
        d="M15.5 38 C15 49 22 55.5 32 55.5 C42 55.5 49 49 48.5 38 L47 47 C43.5 53.5 20.5 53.5 17 47 Z"
        fill={color}
      />
      <path
        d="M19.5 46.5 Q32 53.5 44.5 46.5"
        fill="none"
        stroke={accent}
        strokeWidth="1.5"
        strokeLinecap="round"
        opacity="0.7"
      />
    </g>
  );
}

function FacialHairLayer({
  styleId,
  hairColor,
}: {
  styleId: string;
  hairColor: string;
}): ReactNode {
  if (styleId === "none") return null;

  switch (styleId) {
    case "stubble":
      return (
        <path
          d="M22.5 39.5 C23.5 45.8 27.5 47.6 32 47.6 C36.5 47.6 40.5 45.8 41.5 39.5 C39.5 44 36 45.6 32 45.6 C28 45.6 24.5 44 22.5 39.5 Z"
          fill={hairColor}
          opacity="0.22"
        />
      );
    case "mustache":
      return (
        <path
          d="M27.2 39.2 Q29.6 37.5 32 39 Q34.4 37.5 36.8 39.2"
          fill="none"
          stroke={hairColor}
          strokeWidth="1.9"
          strokeLinecap="round"
        />
      );
    case "goatee":
      return (
        <g>
          <path
            d="M28 39 Q30 37.8 32 38.8 Q34 37.8 36 39"
            fill="none"
            stroke={hairColor}
            strokeWidth="1.6"
            strokeLinecap="round"
          />
          <path
            d="M28.2 44.4 Q32 47.6 35.8 44.4 Q32 45.8 28.2 44.4 Z"
            fill={hairColor}
            opacity="0.88"
          />
        </g>
      );
    case "boxed-beard":
      return (
        <path
          d="M19.8 36.2 C20.4 44.2 25.6 47.4 32 47.4 C38.4 47.4 43.6 44.2 44.2 36.2 C42.4 41.6 37.8 44.2 32 44.2 C26.2 44.2 21.6 41.6 19.8 36.2 Z"
          fill={hairColor}
          opacity="0.86"
        />
      );
    case "chin-tuft":
      return (
        <path
          d="M29.8 44.8 Q32 47.2 34.2 44.8 Q32 45.6 29.8 44.8 Z"
          fill={hairColor}
          opacity="0.85"
        />
      );
    default:
      return null;
  }
}

function MouthAndBlushLayer({
  styleId,
  mouthStroke,
}: {
  styleId: string;
  mouthStroke: string;
}): ReactNode {
  const hasBlush = styleId.endsWith("-blush");
  const baseMouth = styleId.replace("-blush", "");

  return (
    <g>
      {hasBlush && (
        <g opacity="0.45">
          <ellipse cx="21.5" cy="37.8" rx="3.1" ry="1.8" fill="#FB7185" />
          <ellipse cx="42.5" cy="37.8" rx="3.1" ry="1.8" fill="#FB7185" />
        </g>
      )}
      {baseMouth === "smile" && (
        <path
          d="M29 40.5 Q32 43.1 35 40.5"
          fill="none"
          stroke={mouthStroke}
          strokeWidth="1.9"
          strokeLinecap="round"
        />
      )}
      {baseMouth === "grin" && (
        <g>
          <path d="M27.6 39.8 Q32 44.3 36.4 39.8 Z" fill="#FFFFFF" />
          <path
            d="M27.6 39.8 Q32 44.3 36.4 39.8"
            fill="none"
            stroke={mouthStroke}
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </g>
      )}
      {baseMouth === "cat" && (
        <path
          d="M28.2 40.4 Q30.1 42.6 32 40.4 Q33.9 42.6 35.8 40.4"
          fill="none"
          stroke={mouthStroke}
          strokeWidth="1.75"
          strokeLinecap="round"
        />
      )}
      {baseMouth === "smirk" && (
        <path
          d="M29.2 41 Q32.8 42.6 36.2 39.6"
          fill="none"
          stroke={mouthStroke}
          strokeWidth="1.9"
          strokeLinecap="round"
        />
      )}
      {baseMouth === "o" && (
        <ellipse
          cx="32"
          cy="41.2"
          rx="1.9"
          ry="2.2"
          fill="#F43F5E"
          fillOpacity="0.35"
          stroke={mouthStroke}
          strokeWidth="1.6"
        />
      )}
      {baseMouth === "calm" && (
        <path
          d="M29.6 40.8 Q32 42 34.4 40.8"
          fill="none"
          stroke={mouthStroke}
          strokeWidth="1.8"
          strokeLinecap="round"
        />
      )}
      {baseMouth === "playful" && (
        <g>
          <path
            d="M28.5 40.2 Q32 43.4 35.5 40.2"
            fill="none"
            stroke={mouthStroke}
            strokeWidth="1.85"
            strokeLinecap="round"
          />
          <path d="M30.5 41.7 Q32 44.2 33.5 41.7 Z" fill="#FB7185" />
        </g>
      )}
      {baseMouth === "pout" && (
        <path
          d="M30 41.6 Q32 40.4 34 41.6"
          fill="none"
          stroke={mouthStroke}
          strokeWidth="1.85"
          strokeLinecap="round"
        />
      )}
      {baseMouth === "cheerful" && (
        <path
          d="M28 39.8 Q32 43.8 36 39.8"
          fill="none"
          stroke={mouthStroke}
          strokeWidth="2"
          strokeLinecap="round"
        />
      )}
      {baseMouth === "neutral" && (
        <line
          x1="29.5"
          y1="41"
          x2="34.5"
          y2="41"
          stroke={mouthStroke}
          strokeWidth="1.85"
          strokeLinecap="round"
        />
      )}
    </g>
  );
}

function EyesAndBrowsLayer({
  eyeStyleId,
  eyeColor,
  browStyleId,
  browColor,
  isGirl,
}: {
  eyeStyleId: string;
  eyeColor: string;
  browStyleId: string;
  browColor: string;
  isGirl: boolean;
}): ReactNode {
  const y = 33.8;

  const renderStandardEye = (cx: number, r = 3.25) => (
    <g>
      <circle cx={cx} cy={y} r={r} fill={eyeColor} />
      <circle cx={cx + 1.05} cy={y - 1.05} r={1.15} fill="#FFFFFF" />
      <circle cx={cx - 0.95} cy={y + 1.05} r={0.58} fill="#FFFFFF" opacity="0.72" />
    </g>
  );

  const renderEyes = () => {
    switch (eyeStyleId) {
      case "wink":
        return (
          <g>
            {renderStandardEye(25.2)}
            <path
              d={`M35.5 ${y + 0.5} Q38.8 ${y - 2.6} 42 ${y + 0.5}`}
              fill="none"
              stroke={eyeColor}
              strokeWidth="2.2"
              strokeLinecap="round"
            />
          </g>
        );
      case "lashes":
        return (
          <g>
            {renderStandardEye(25.2)}
            {renderStandardEye(38.8)}
            <path d={`M21.8 ${y - 2} L20.2 ${y - 3.3}`} stroke={eyeColor} strokeWidth="1.5" strokeLinecap="round" />
            <path d={`M42.2 ${y - 2} L43.8 ${y - 3.3}`} stroke={eyeColor} strokeWidth="1.5" strokeLinecap="round" />
          </g>
        );
      case "calm":
        return (
          <g>
            {renderStandardEye(25.2, 3.0)}
            {renderStandardEye(38.8, 3.0)}
            <path d={`M21.5 ${y - 1.4} Q25.2 ${y - 2.8} 28.9 ${y - 1.4}`} fill="none" stroke={eyeColor} strokeWidth="1.7" strokeLinecap="round" />
            <path d={`M35.1 ${y - 1.4} Q38.8 ${y - 2.8} 42.5 ${y - 1.4}`} fill="none" stroke={eyeColor} strokeWidth="1.7" strokeLinecap="round" />
          </g>
        );
      case "happy-arcs":
        return (
          <g>
            <path d={`M22 ${y + 0.8} Q25.2 ${y - 2.8} 28.4 ${y + 0.8}`} fill="none" stroke={eyeColor} strokeWidth="2.2" strokeLinecap="round" />
            <path d={`M35.6 ${y + 0.8} Q38.8 ${y - 2.8} 42 ${y + 0.8}`} fill="none" stroke={eyeColor} strokeWidth="2.2" strokeLinecap="round" />
          </g>
        );
      case "starry":
        return (
          <g>
            <circle cx={25.2} cy={y} r={3.45} fill={eyeColor} />
            <circle cx={38.8} cy={y} r={3.45} fill={eyeColor} />
            <circle cx={26.3} cy={y - 1.1} r={1.25} fill="#FFFFFF" />
            <circle cx={39.9} cy={y - 1.1} r={1.25} fill="#FFFFFF" />
            <circle cx={24.4} cy={y + 1.2} r={0.8} fill="#FDE047" />
            <circle cx={38.0} cy={y + 1.2} r={0.8} fill="#FDE047" />
          </g>
        );
      case "confident":
        return (
          <g>
            <ellipse cx={25.2} cy={y + 0.3} rx={3.1} ry={2.6} fill={eyeColor} />
            <ellipse cx={38.8} cy={y + 0.3} rx={3.1} ry={2.6} fill={eyeColor} />
            <circle cx={26.2} cy={y - 0.6} r={1.0} fill="#FFFFFF" />
            <circle cx={39.8} cy={y - 0.6} r={1.0} fill="#FFFFFF" />
          </g>
        );
      case "cat":
        return (
          <g>
            <ellipse cx={25.2} cy={y} rx={3.2} ry={3.35} fill={eyeColor} />
            <ellipse cx={38.8} cy={y} rx={3.2} ry={3.35} fill={eyeColor} />
            <circle cx={26.1} cy={y - 1.1} r={1.15} fill="#FFFFFF" />
            <circle cx={39.7} cy={y - 1.1} r={1.15} fill="#FFFFFF" />
            <path d={`M21.8 ${y - 1.2} L20.5 ${y - 2.6}`} stroke={eyeColor} strokeWidth="1.4" strokeLinecap="round" />
            <path d={`M42.2 ${y - 1.2} L43.5 ${y - 2.6}`} stroke={eyeColor} strokeWidth="1.4" strokeLinecap="round" />
          </g>
        );
      case "focused":
        return (
          <g>
            {renderStandardEye(25.2, 2.95)}
            {renderStandardEye(38.8, 2.95)}
          </g>
        );
      case "cozy":
        return (
          <g>
            <path d={`M22 ${y - 0.4} Q25.2 ${y + 2.4} 28.4 ${y - 0.4}`} fill="none" stroke={eyeColor} strokeWidth="2.1" strokeLinecap="round" />
            <path d={`M35.6 ${y - 0.4} Q38.8 ${y + 2.4} 42 ${y - 0.4}`} fill="none" stroke={eyeColor} strokeWidth="2.1" strokeLinecap="round" />
          </g>
        );
      case "sparkle":
      default:
        return (
          <g>
            {renderStandardEye(25.2, isGirl ? 3.35 : 3.2)}
            {renderStandardEye(38.8, isGirl ? 3.35 : 3.2)}
            {isGirl && (
              <>
                <path d={`M22.1 ${y - 1.9} L20.9 ${y - 2.8}`} stroke={eyeColor} strokeWidth="1.2" strokeLinecap="round" opacity="0.7" />
                <path d={`M41.9 ${y - 1.9} L43.1 ${y - 2.8}`} stroke={eyeColor} strokeWidth="1.2" strokeLinecap="round" opacity="0.7" />
              </>
            )}
          </g>
        );
    }
  };

  const renderBrows = () => {
    if (browStyleId === "none") return null;
    const by = 28.4;
    switch (browStyleId) {
      case "arched":
        return (
          <g fill="none" stroke={browColor} strokeWidth="1.45" strokeLinecap="round">
            <path d={`M22.2 ${by + 0.4} Q25.2 ${by - 1.3} 28.2 ${by + 0.2}`} />
            <path d={`M35.8 ${by + 0.2} Q38.8 ${by - 1.3} 41.8 ${by + 0.4}`} />
          </g>
        );
      case "straight":
        return (
          <g fill="none" stroke={browColor} strokeWidth="1.6" strokeLinecap="round">
            <line x1="22.2" y1={by} x2="28.2" y2={by + 0.3} />
            <line x1="35.8" y1={by + 0.3} x2="41.8" y2={by} />
          </g>
        );
      case "thick":
        return (
          <g fill="none" stroke={browColor} strokeWidth="2.1" strokeLinecap="round">
            <path d={`M22 ${by + 0.3} Q25.2 ${by - 0.8} 28.3 ${by + 0.2}`} />
            <path d={`M35.7 ${by + 0.2} Q38.8 ${by - 0.8} 42 ${by + 0.3}`} />
          </g>
        );
      case "gentle":
        return (
          <g fill="none" stroke={browColor} strokeWidth="1.35" strokeLinecap="round" opacity="0.88">
            <path d={`M22.5 ${by + 0.5} Q25.2 ${by - 0.6} 28 ${by - 0.2}`} />
            <path d={`M36 ${by - 0.2} Q38.8 ${by - 0.6} 41.5 ${by + 0.5}`} />
          </g>
        );
      case "soft":
      default:
        return (
          <g fill="none" stroke={browColor} strokeWidth="1.5" strokeLinecap="round">
            <path d={`M22.3 ${by + 0.2} Q25.2 ${by - 0.9} 28.1 ${by + 0.2}`} />
            <path d={`M35.9 ${by + 0.2} Q38.8 ${by - 0.9} 41.7 ${by + 0.2}`} />
          </g>
        );
    }
  };

  return (
    <g>
      {renderEyes()}
      {renderBrows()}
    </g>
  );
}

function HairGlossSheen(_props: {
  accent?: string;
  glossId?: string;
  y?: number;
  split?: boolean;
}): ReactNode {
  return null;
}

function FrontHairOrHijabLayer({
  styleId,
  color,
  accent,
  glossId,
}: {
  styleId: string;
  color: string;
  accent: string;
  glossId?: string;
  isGirl?: boolean;
}): ReactNode {
  switch (styleId) {
    // ── HIJAB FACE FRAMES ────────────────────────────────────────────────────
    case "hijab-classic":
      return (
        <g>
          <path
            d="M15.5 34 C15.5 16.5 23 13 32 13 C41 13 48.5 16.5 48.5 34 C47 24.5 41 20.5 32 20.5 C23 20.5 17 24.5 15.5 34 Z"
            fill={color}
          />
          {/* Smooth cheek wrap */}
          <path
            d="M15.5 32 C15.5 42 20.5 48.5 27.5 50 L23 47 C18.5 43.5 17.5 38 17.5 32 Z"
            fill={color}
          />
          <path
            d="M48.5 32 C48.5 42 43.5 48.5 36.5 50 L41 47 C45.5 43.5 46.5 38 46.5 32 Z"
            fill={color}
          />
          <path
            d="M18 28 C21 21 26.5 19.5 32 19.5 C37.5 19.5 43 21 46 28"
            fill="none"
            stroke={accent}
            strokeWidth="1.2"
            opacity="0.55"
          />
        </g>
      );
    case "hijab-modern":
      return (
        <g>
          {/* Undercap peek */}
          <path
            d="M17 31 C18 19 24.5 16 32 16 C39.5 16 46 19 47 31 C43 24 38 22 32 22 C26 22 21 24 17 31 Z"
            fill={accent}
          />
          {/* Layered asymmetric drape */}
          <path
            d="M15 34 C15.5 16 23.5 12.5 33 12.5 C42 12.5 49 16.5 49 34 C46.5 24 39 20.5 30 22.5 C22 24.2 17.5 27 15 34 Z"
            fill={color}
          />
          <path
            d="M15.5 32 C15.5 42.5 21 48.5 28 50.5 L23 47 C18.8 43.5 17.5 38 17.5 32 Z"
            fill={color}
          />
          <path
            d="M48.5 32 C48.5 42.5 43 48.5 36 50.5 L41 47 C45.2 43.5 46.5 38 46.5 32 Z"
            fill={color}
          />
          <path d="M23 19.5 Q34 17 44 23" fill="none" stroke={accent} strokeWidth="1.25" opacity="0.55" />
        </g>
      );
    case "hijab-sport":
      return (
        <g>
          <path
            d="M16 34 C16 17 23 13.5 32 13.5 C41 13.5 48 17 48 34 C46.5 24 41 20 32 20 C23 20 17.5 24 16 34 Z"
            fill={color}
          />
          <path
            d="M16 31 C16 41 20 46.5 27 49 L23.5 45.5 C19.5 42 18 37 18 31 Z"
            fill={color}
          />
          <path
            d="M48 31 C48 41 44 46.5 37 49 L40.5 45.5 C44.5 42 46 37 46 31 Z"
            fill={color}
          />
          <path
            d="M21 20.5 Q32 18.5 43 20.5"
            fill="none"
            stroke={accent}
            strokeWidth="1.35"
            strokeLinecap="round"
            opacity="0.7"
          />
        </g>
      );
    case "hijab-pleated":
      return (
        <g>
          <path
            d="M15.5 34 C15.5 16.5 23 13 32 13 C41 13 48.5 16.5 48.5 34 C47 24.5 41 20.5 32 20.5 C23 20.5 17 24.5 15.5 34 Z"
            fill={color}
          />
          <path
            d="M15.5 32 C15.5 42 20.5 48.5 27.5 50 L23 47 C18.5 43.5 17.5 38 17.5 32 Z"
            fill={color}
          />
          <path
            d="M48.5 32 C48.5 42 43.5 48.5 36.5 50 L41 47 C45.5 43.5 46.5 38 46.5 32 Z"
            fill={color}
          />
          {/* Pleat lines & pearl pin */}
          <path d="M18.5 24 Q24 18.5 32 18.5" fill="none" stroke={accent} strokeWidth="1.15" opacity="0.6" />
          <path d="M45.5 24 Q40 18.5 32 18.5" fill="none" stroke={accent} strokeWidth="1.15" opacity="0.6" />
          <circle cx="44" cy="39" r="1.45" fill="#FDE68A" />
        </g>
      );

    // ── BOY SHORT (0..7) ─────────────────────────────────────────────────────
    case "boy-fade":
      return (
        <g>
          <path
            d="M16.4 30.2 C16.6 16.2 23.6 13.0 32 13.0 C40.4 13.0 47.4 16.2 47.6 30.2 C43.8 23.6 38.0 21.6 32 21.6 C26.0 21.6 20.2 23.6 16.4 30.2 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={18.2} />
        </g>
      );
    case "boy-textured":
      return (
        <g>
          {/* Soft rounded layered fringe */}
          <path
            d="M16.0 30.2 C16.2 16.0 23.2 12.6 32 12.6 C40.8 12.6 47.8 16.0 48.0 30.2 C44.6 25.0 40.6 23.4 36.2 24.8 C34.0 22.8 30.0 22.8 27.8 24.8 C23.4 23.4 19.4 25.0 16.0 30.2 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={18.2} />
        </g>
      );
    case "boy-curly":
      return (
        <g>
          <path
            d="M15.8 29.4 C16.2 15.0 23.0 11.4 32 11.4 C41.0 11.4 47.8 15.0 48.2 29.4 C44.8 24.4 41.2 22.6 38.0 24.8 C35.6 22.4 33.4 22.4 32 24.4 C30.6 22.4 28.4 22.4 26.0 24.8 C22.8 22.6 19.2 24.4 15.8 29.4 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={18.2} />
        </g>
      );
    case "boy-side-part":
      return (
        <g>
          <path
            d="M16.2 30.8 C16.4 16.0 23.6 12.8 32.4 12.8 C41.0 12.8 47.6 16.2 47.8 30.2 C44.0 23.8 38.5 21.0 31.2 23.2 C24.8 25.2 20.0 27.0 16.2 30.8 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={18.2} />
        </g>
      );
    case "boy-curtains":
      return (
        <g>
          <path
            d="M15.4 32.2 C15.6 16.0 23.0 12.8 32 12.8 C41.0 12.8 48.4 16.0 48.6 32.2 C45.8 28.2 44.2 25.2 42.4 24.0 C39.2 22.2 35.4 22.8 32 26.8 C28.6 22.8 24.8 22.2 21.6 24.0 C19.8 25.2 18.2 28.2 15.4 32.2 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={18.8} split />
        </g>
      );
    case "boy-buzz":
      return (
        <g>
          <path
            d="M16.8 28.2 C17.2 16.8 23.8 13.8 32 13.8 C40.2 13.8 46.8 16.8 47.2 28.2 C42.4 22.0 37.0 20.6 32 20.6 C27.0 20.6 21.6 22.0 16.8 28.2 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={18} />
        </g>
      );
    case "boy-wavy":
      return (
        <g>
          <path
            d="M15.8 30.8 C16.2 16.0 23.2 12.6 32 12.6 C40.8 12.6 47.8 16.0 48.2 30.8 C44.2 24.8 39.2 23.4 35.5 25.6 C31.6 22.2 26.2 25.6 22.4 24.0 C19.5 25.4 17.6 27.6 15.8 30.8 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={18.4} />
        </g>
      );
    case "boy-undercut":
      return (
        <g>
          <path
            d="M16.2 29.6 C16.6 15.6 23.8 11.8 32.4 11.8 C41.0 11.8 47.4 15.6 47.8 29.6 C42.2 21.4 34.6 20.2 27.6 23.6 C22.5 22.8 18.8 25.4 16.2 29.6 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={17.5} />
        </g>
      );

    // ── BOY LONG (8..13) ────────────────────────────────────────────────────
    case "boy-wolf":
      return (
        <g>
          <path
            d="M15.8 30.2 C16.2 16.0 23.0 12.6 32 12.6 C41.0 12.6 47.8 16.0 48.2 30.2 C45.0 25.0 41.6 23.4 38.4 25.2 C36.0 23.0 33.8 23.0 32 25.0 C30.2 23.0 28.0 23.0 25.6 25.2 C22.4 23.4 19.0 25.0 15.8 30.2 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={18} />
        </g>
      );
    case "boy-shoulder":
      return (
        <g>
          <path
            d="M15.8 30.2 C16.2 15.2 23.2 11.6 32 11.6 C40.8 11.6 47.8 15.2 48.2 30.2 C44.2 21.8 38.6 19.6 32 20.0 C25.4 19.6 19.8 21.8 15.8 30.2 Z"
            fill={color}
          />
          <path d="M22.5 16.2 Q32 12.8 41.5 16.2" fill="none" stroke={accent} strokeWidth="1.35" strokeLinecap="round" opacity="0.48" />
          <HairGlossSheen glossId={glossId} y={16.5} />
        </g>
      );
    case "boy-manbun":
      return (
        <g>
          <path
            d="M16.6 29.2 C17.2 16.2 23.8 12.8 32 12.8 C40.2 12.8 46.8 16.2 47.4 29.2 C43.4 22.0 37.8 20.4 32 20.4 C26.2 20.4 20.6 22.0 16.6 29.2 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={17.6} />
        </g>
      );
    case "boy-long-curl":
      return (
        <g>
          <path
            d="M15.6 30.5 C16.0 15.4 23.0 12.0 32 12.0 C41.0 12.0 48.0 15.4 48.4 30.5 C44.2 24.2 39.0 22.0 32.4 24.8 C26.4 22.4 20.4 24.6 15.6 30.5 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={18} />
        </g>
      );
    case "boy-dreads":
      return (
        <g>
          <path
            d="M15.4 30.2 C15.8 15.8 23.0 12.4 32 12.4 C41.0 12.4 48.2 15.8 48.6 30.2 C45.4 25.2 42.4 23.8 39.6 25.2 C37.2 23.2 34.8 23.2 32 25.2 C29.2 23.2 26.8 23.2 24.4 25.2 C21.6 23.8 18.6 25.2 15.4 30.2 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={18} />
        </g>
      );
    case "boy-curtain-long":
      return (
        <g>
          <path
            d="M15.2 31.8 C15.4 15.8 22.8 12.6 32 12.6 C41.2 12.6 48.6 15.8 48.8 31.8 C45.2 25.6 39.0 22.4 32 26.6 C25.0 22.4 18.8 25.6 15.2 31.8 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={18.2} split />
        </g>
      );

    // ── GIRL SHORT (14..19) ──────────────────────────────────────────────────
    case "girl-pixie":
      return (
        <g>
          <path
            d="M15.6 32.0 C16.0 16.0 23.0 12.8 32 12.8 C41.0 12.8 48.0 16.2 48.4 31.2 C45.0 24.2 39.2 21.6 31.6 23.0 C24.0 24.0 18.8 26.8 15.6 32.0 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={18.6} />
        </g>
      );
    case "girl-french-bob":
      return (
        <g>
          <path
            d="M15.0 33.5 C15.2 16.0 22.6 12.8 32 12.8 C41.4 12.8 48.8 16.0 49.0 33.5 C46.4 29.8 44.8 26.4 43.2 24.4 Q37.6 25.4 32 24.6 Q26.4 25.4 20.8 24.4 C19.2 26.4 17.6 29.8 15.0 33.5 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={18.8} />
        </g>
      );
    case "girl-chin-bob":
      return (
        <g>
          <path
            d="M14.8 34.0 C15.2 16.0 22.4 12.8 32 12.8 C41.6 12.8 48.8 16.0 49.2 34.0 C46.2 30.2 44.4 26.4 42.6 24.4 C39.2 22.8 35.6 22.8 32 26.2 C28.4 22.8 24.8 22.8 21.4 24.4 C19.6 26.4 17.8 30.2 14.8 34.0 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={18.8} split />
        </g>
      );
    case "girl-wavy-lob":
      return (
        <g>
          <path
            d="M14.8 33.8 C15.2 15.8 22.4 12.8 32 12.8 C41.6 12.8 48.8 15.8 49.2 33.8 C46.0 29.8 44.4 26.4 42.4 24.6 C39.0 23.0 35.4 23.4 32 26.6 C28.6 23.4 25.0 23.0 21.6 24.6 C19.6 26.4 18.0 29.8 14.8 33.8 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={18.8} split />
        </g>
      );
    case "girl-curly-bob":
      return (
        <g>
          <path
            d="M15.4 30.4 C15.8 15.2 22.8 11.4 32 11.4 C41.2 11.4 48.2 15.2 48.6 30.4 C45.0 24.4 41.2 22.4 37.6 24.8 C34.8 22.2 29.2 22.2 26.4 24.8 C22.8 22.4 19.0 24.4 15.4 30.4 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={18.8} />
        </g>
      );
    case "girl-wolf":
      return (
        <g>
          <path
            d="M14.8 34.0 C15.2 15.8 22.4 12.8 32 12.8 C41.6 12.8 48.8 15.8 49.2 34.0 C46.4 30.2 44.6 26.6 42.8 24.6 C40.0 24.2 37.8 26.2 35.6 24.2 C33.8 22.8 30.2 22.8 28.4 24.2 C26.2 26.2 24.0 24.2 21.2 24.6 C19.4 26.6 17.6 30.2 14.8 34.0 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={18.6} />
        </g>
      );

    // ── GIRL LONG (20..29) ───────────────────────────────────────────────────
    case "girl-sleek":
      return (
        <g>
          <path
            d="M14.6 33.8 C15.0 15.4 22.4 12.8 32 12.8 C41.6 12.8 49.0 15.4 49.4 33.8 C46.4 29.8 44.6 25.8 42.8 23.8 C39.6 22.4 35.8 22.2 32 22.2 C28.2 22.2 24.4 22.4 21.2 23.8 C19.4 25.8 17.6 29.8 14.6 33.8 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={18.6} />
        </g>
      );
    case "girl-waves":
    case "girl-halfup":
      return (
        <g>
          <path
            d="M14.6 33.8 C15.0 15.4 22.4 12.8 32 12.8 C41.6 12.8 49.0 15.4 49.4 33.8 C46.2 29.8 44.2 26.0 42.4 24.2 C39.0 22.6 35.4 22.8 32 26.0 C28.6 22.8 25.0 22.6 21.6 24.2 C19.8 26.0 17.8 29.8 14.6 33.8 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={18.8} split />
        </g>
      );
    case "girl-curls":
      return (
        <g>
          <path
            d="M15.2 31.2 C15.8 15.4 22.8 11.4 32 11.4 C41.2 11.4 48.2 15.4 48.8 31.2 C44.8 24.8 41.2 22.8 37.8 25.2 C34.8 22.6 29.2 22.6 26.2 25.2 C22.8 22.8 19.2 24.8 15.2 31.2 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={18.6} />
        </g>
      );
    case "girl-ponytail":
      return (
        <g>
          <path
            d="M15.8 32.4 C16.4 16.0 23.0 12.8 32 12.8 C41.0 12.8 47.6 16.0 48.2 32.4 C45.0 27.2 43.0 24.0 41.2 22.8 C38.0 22.0 34.4 22.6 31.2 25.2 C26.2 22.2 21.2 24.2 15.8 32.4 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={18.6} />
        </g>
      );
    case "girl-twintails":
      return (
        <g>
          <path
            d="M15.8 32.4 C16.4 16.0 23.0 12.8 32 12.8 C41.0 12.8 47.6 16.0 48.2 32.4 C45.2 27.6 43.6 24.8 42.0 24.2 C39.2 23.8 37.0 25.8 35.4 24.0 C33.4 22.4 30.6 22.4 28.6 24.0 C27.0 25.8 24.8 23.8 22.0 24.2 C20.4 24.8 18.8 27.6 15.8 32.4 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={18.6} />
        </g>
      );
    case "girl-buns":
      return (
        <g>
          <path
            d="M15.8 32.0 C16.4 16.0 23.0 12.8 32 12.8 C41.0 12.8 47.6 16.0 48.2 32.0 C44.6 25.6 39.2 22.4 33.0 26.0 C28.4 22.2 20.6 23.8 15.8 32.0 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={18.6} />
        </g>
      );
    case "girl-braids":
      return (
        <g>
          <path
            d="M15.6 32.8 C16.2 16.2 23.0 12.8 32 12.8 C41.0 12.8 47.8 16.2 48.4 32.8 C44.8 26.4 39.0 22.4 32 25.8 C25.0 22.4 19.2 26.4 15.6 32.8 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={18.6} split />
        </g>
      );
    case "girl-hime":
      return (
        <g>
          <path
            d="M14.8 32.0 C15.2 15.4 22.4 12.8 32 12.8 C41.6 12.8 48.8 15.4 49.2 32.0 C46.4 28.2 44.8 25.6 43.8 24.2 Q38 24.8 32 24.4 Q26 24.8 20.2 24.2 C19.2 25.6 17.6 28.2 14.8 32.0 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={18.6} />
        </g>
      );
    case "girl-side-sweep":
      return (
        <g>
          <path
            d="M14.8 33.5 C15.2 15.4 22.4 12.8 32.2 12.8 C41.2 12.8 48.2 16.0 48.8 32.5 C45.4 25.6 39.2 21.6 31.8 24.0 C24.6 26.2 19.0 28.8 14.8 33.5 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={18.8} />
        </g>
      );

    default:
      return (
        <g>
          <path
            d="M16.4 30.8 C17.0 16.2 23.6 13.0 32 13.0 C40.4 13.0 47.0 16.2 47.6 30.8 C42.5 23.5 37 22 32 22 C27 22 21.5 23.5 16.4 30.8 Z"
            fill={color}
          />
          <HairGlossSheen glossId={glossId} y={19} />
        </g>
      );
  }
}

function EyewearLayer({
  eyewearId,
  frameColor,
  gradId,
}: {
  eyewearId: string;
  frameColor: string;
  gradId: string;
}): ReactNode {
  if (eyewearId === "none") return null;

  const y = 33.8;

  switch (eyewearId) {
    // ── PRESCRIPTION / OPTICAL ───────────────────────────────────────────────
    case "rx-round":
      return (
        <g>
          <circle cx="25.2" cy={y} r="5.3" fill="#FFFFFF" fillOpacity="0.08" stroke={frameColor} strokeWidth="1.7" />
          <circle cx="38.8" cy={y} r="5.3" fill="#FFFFFF" fillOpacity="0.08" stroke={frameColor} strokeWidth="1.7" />
          <line x1="30.5" y1={y} x2="33.5" y2={y} stroke={frameColor} strokeWidth="1.6" />
          <line x1="22.4" y1={y - 2.6} x2="24.4" y2={y - 0.6} stroke="#FFFFFF" strokeWidth="1.1" strokeLinecap="round" opacity="0.28" />
          <line x1="36.0" y1={y - 2.6} x2="38.0" y2={y - 0.6} stroke="#FFFFFF" strokeWidth="1.1" strokeLinecap="round" opacity="0.28" />
        </g>
      );
    case "rx-rect":
      return (
        <g>
          <rect x="19.6" y={y - 4.1} width="10.6" height="8.0" rx="2.4" fill="#FFFFFF" fillOpacity="0.08" stroke={frameColor} strokeWidth="1.75" />
          <rect x="33.8" y={y - 4.1} width="10.6" height="8.0" rx="2.4" fill="#FFFFFF" fillOpacity="0.08" stroke={frameColor} strokeWidth="1.75" />
          <line x1="30.2" y1={y - 0.4} x2="33.8" y2={y - 0.4} stroke={frameColor} strokeWidth="1.7" />
          <line x1="21.5" y1={y - 2.4} x2="23.4" y2={y - 0.5} stroke="#FFFFFF" strokeWidth="1.1" strokeLinecap="round" opacity="0.26" />
          <line x1="35.7" y1={y - 2.4} x2="37.6" y2={y - 0.5} stroke="#FFFFFF" strokeWidth="1.1" strokeLinecap="round" opacity="0.26" />
        </g>
      );
    case "rx-browline":
      return (
        <g>
          <path d={`M19.8 ${y - 1.5} C19.8 ${y + 3.6} 22.2 ${y + 4.3} 25.2 ${y + 4.3} C28.2 ${y + 4.3} 30.2 ${y + 3.2} 30.2 ${y - 1.5}`} fill="#FFFFFF" fillOpacity="0.07" stroke={frameColor} strokeWidth="1.1" />
          <path d={`M33.8 ${y - 1.5} C33.8 ${y + 3.2} 35.8 ${y + 4.3} 38.8 ${y + 4.3} C41.8 ${y + 4.3} 44.2 ${y + 3.6} 44.2 ${y - 1.5}`} fill="#FFFFFF" fillOpacity="0.07" stroke={frameColor} strokeWidth="1.1" />
          <path d={`M19.2 ${y - 2.3} Q25 ${y - 4.3} 30.4 ${y - 2.1}`} fill="none" stroke={frameColor} strokeWidth="2.3" strokeLinecap="round" />
          <path d={`M33.6 ${y - 2.1} Q39 ${y - 4.3} 44.8 ${y - 2.3}`} fill="none" stroke={frameColor} strokeWidth="2.3" strokeLinecap="round" />
          <line x1="30.2" y1={y - 1.5} x2="33.8" y2={y - 1.5} stroke={frameColor} strokeWidth="1.5" />
        </g>
      );
    case "rx-cat-eye":
      return (
        <g>
          <path
            d={`M18.6 ${y - 3.6} L29.8 ${y - 2.2} C30.4 ${y + 2.4} 28 ${y + 4.2} 24.8 ${y + 4.2} C21.2 ${y + 4.2} 19.2 ${y + 1.8} 18.6 ${y - 3.6} Z`}
            fill="#FFFFFF"
            fillOpacity="0.08"
            stroke={frameColor}
            strokeWidth="1.7"
            strokeLinejoin="round"
          />
          <path
            d={`M45.4 ${y - 3.6} L34.2 ${y - 2.2} C33.6 ${y + 2.4} 36 ${y + 4.2} 39.2 ${y + 4.2} C42.8 ${y + 4.2} 44.8 ${y + 1.8} 45.4 ${y - 3.6} Z`}
            fill="#FFFFFF"
            fillOpacity="0.08"
            stroke={frameColor}
            strokeWidth="1.7"
            strokeLinejoin="round"
          />
          <line x1="29.9" y1={y - 1.2} x2="34.1" y2={y - 1.2} stroke={frameColor} strokeWidth="1.6" />
        </g>
      );
    case "rx-oversized":
      return (
        <g>
          <circle cx="24.8" cy={y + 0.3} r="6.1" fill="#FFFFFF" fillOpacity="0.08" stroke={frameColor} strokeWidth="1.45" />
          <circle cx="39.2" cy={y + 0.3} r="6.1" fill="#FFFFFF" fillOpacity="0.08" stroke={frameColor} strokeWidth="1.45" />
          <line x1="30.9" y1={y - 0.5} x2="33.1" y2={y - 0.5} stroke={frameColor} strokeWidth="1.45" />
          <line x1="21.5" y1={y - 2.7} x2="23.6" y2={y - 0.6} stroke="#FFFFFF" strokeWidth="1.15" strokeLinecap="round" opacity="0.28" />
          <line x1="35.9" y1={y - 2.7} x2="38.0" y2={y - 0.6} stroke="#FFFFFF" strokeWidth="1.15" strokeLinecap="round" opacity="0.28" />
        </g>
      );

    // ── SUNGLASSES ───────────────────────────────────────────────────────────
    case "sun-wayfarer":
      return (
        <g>
          <rect x="19" y={y - 4.0} width="11.4" height="8.2" rx="2.3" fill="#0F172A" fillOpacity="0.9" stroke={frameColor} strokeWidth="1.6" />
          <rect x="33.6" y={y - 4.0} width="11.4" height="8.2" rx="2.3" fill="#0F172A" fillOpacity="0.9" stroke={frameColor} strokeWidth="1.6" />
          <line x1="30.4" y1={y - 1.5} x2="33.6" y2={y - 1.5} stroke={frameColor} strokeWidth="2.0" />
          <line x1="21.2" y1={y - 2.2} x2="24.0" y2={y + 0.8} stroke="#FFFFFF" strokeWidth="1.2" strokeLinecap="round" opacity="0.4" />
          <line x1="35.8" y1={y - 2.2} x2="38.6" y2={y + 0.8} stroke="#FFFFFF" strokeWidth="1.2" strokeLinecap="round" opacity="0.4" />
        </g>
      );
    case "sun-aviator":
      return (
        <g>
          <path
            d={`M19.2 ${y - 3.6} L30.2 ${y - 2.8} C30.4 ${y + 2.6} 28.2 ${y + 4.8} 24.4 ${y + 4.8} C20.4 ${y + 4.8} 19 ${y + 1.5} 19.2 ${y - 3.6} Z`}
            fill="#18181B"
            fillOpacity="0.86"
            stroke={frameColor}
            strokeWidth="1.35"
          />
          <path
            d={`M44.8 ${y - 3.6} L33.8 ${y - 2.8} C33.6 ${y + 2.6} 35.8 ${y + 4.8} 39.6 ${y + 4.8} C43.6 ${y + 4.8} 45 ${y + 1.5} 44.8 ${y - 3.6} Z`}
            fill="#18181B"
            fillOpacity="0.86"
            stroke={frameColor}
            strokeWidth="1.35"
          />
          <line x1="29.4" y1={y - 3.3} x2="34.6" y2={y - 3.3} stroke={frameColor} strokeWidth="1.35" />
          <line x1="30.2" y1={y - 1.4} x2="33.8" y2={y - 1.4} stroke={frameColor} strokeWidth="1.2" />
          <line x1="21.4" y1={y - 1.8} x2="23.8" y2={y + 0.8} stroke="#FFFFFF" strokeWidth="1.15" strokeLinecap="round" opacity="0.38" />
          <line x1="36.2" y1={y - 1.8} x2="38.6" y2={y + 0.8} stroke="#FFFFFF" strokeWidth="1.15" strokeLinecap="round" opacity="0.38" />
        </g>
      );
    case "sun-round":
      return (
        <g>
          <circle cx="25.2" cy={y} r="5.3" fill="#18181B" fillOpacity="0.9" stroke={frameColor} strokeWidth="1.65" />
          <circle cx="38.8" cy={y} r="5.3" fill="#18181B" fillOpacity="0.9" stroke={frameColor} strokeWidth="1.65" />
          <line x1="30.5" y1={y - 0.3} x2="33.5" y2={y - 0.3} stroke={frameColor} strokeWidth="1.65" />
          <line x1="22.3" y1={y - 2.4} x2="24.7" y2={y} stroke="#FFFFFF" strokeWidth="1.2" strokeLinecap="round" opacity="0.38" />
          <line x1="35.9" y1={y - 2.4} x2="38.3" y2={y} stroke="#FFFFFF" strokeWidth="1.2" strokeLinecap="round" opacity="0.38" />
        </g>
      );
    case "sun-rose-gradient": {
      const gid = `ep-av-sg-${gradId}`;
      return (
        <g>
          <defs>
            <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#8B5CF6" stopOpacity="0.88" />
              <stop offset="100%" stopColor="#EC4899" stopOpacity="0.78" />
            </linearGradient>
          </defs>
          <rect x="19.3" y={y - 3.9} width="11.0" height="8.0" rx="3.2" fill={`url(#${gid})`} stroke={frameColor} strokeWidth="1.5" />
          <rect x="33.7" y={y - 3.9} width="11.0" height="8.0" rx="3.2" fill={`url(#${gid})`} stroke={frameColor} strokeWidth="1.5" />
          <line x1="30.3" y1={y - 1.2} x2="33.7" y2={y - 1.2} stroke={frameColor} strokeWidth="1.5" />
          <line x1="21.4" y1={y - 2.0} x2="23.9" y2={y + 0.5} stroke="#FFFFFF" strokeWidth="1.15" strokeLinecap="round" opacity="0.4" />
          <line x1="35.8" y1={y - 2.0} x2="38.3" y2={y + 0.5} stroke="#FFFFFF" strokeWidth="1.15" strokeLinecap="round" opacity="0.4" />
        </g>
      );
    }
    case "sun-cyber-visor":
      return (
        <g>
          <rect x="18.5" y={y - 3.8} width="27" height="7.6" rx="3.0" fill="#0F172A" stroke={frameColor} strokeWidth="1.4" />
          <rect x="22.8" y={y - 1.3} width="5.2" height="2.6" rx="1.1" fill="#34D399" />
          <rect x="36.0" y={y - 1.3} width="5.2" height="2.6" rx="1.1" fill="#34D399" />
        </g>
      );
    case "cinema-3d":
      return (
        <g>
          <rect x="18" y={y - 4.3} width="28" height="9.2" rx="2.4" fill="#E2E8F0" />
          <rect x="19.8" y={y - 2.7} width="10.4" height="5.9" rx="1.2" fill="#22D3EE" />
          <rect x="33.8" y={y - 2.7} width="10.4" height="5.9" rx="1.2" fill="#F43F5E" />
        </g>
      );
    default:
      return null;
  }
}

function HeadwearLayer({
  headwearId,
  color,
  accent,
  isHijab,
}: {
  headwearId: string;
  color: string;
  accent: string;
  isHijab: boolean;
}): ReactNode {
  if (headwearId === "none") return null;

  switch (headwearId) {
    case "headphones":
      return (
        <g>
          <path d="M12.2 33 C12.2 10.4 51.8 10.4 51.8 33" fill="none" stroke={color} strokeWidth="3.6" strokeLinecap="round" />
          <path d="M14.2 33 C14.2 13.0 49.8 13.0 49.8 33" fill="none" stroke="#000000" strokeOpacity="0.18" strokeWidth="1.2" />
          <rect x="9.8" y="27.2" width="6.8" height="13" rx="3.4" fill={accent} />
          <rect x="47.4" y="27.2" width="6.8" height="13" rx="3.4" fill={accent} />
          <rect x="11.4" y="29" width="2" height="9.4" rx="1" fill="#FFFFFF" opacity="0.22" />
          <rect x="50.6" y="29" width="2" height="9.4" rx="1" fill="#FFFFFF" opacity="0.22" />
        </g>
      );
    case "cat-headset":
      return (
        <g>
          <path d="M13.0 29 C14.8 12.2 49.2 12.2 51.0 29" fill="none" stroke={color} strokeWidth="2.8" strokeLinecap="round" />
          <path d="M14.5 23 L18.2 10.2 L25.6 17.8 Z" fill={color} stroke={color} strokeWidth="0.8" strokeLinejoin="round" />
          <path d="M49.5 23 L45.8 10.2 L38.4 17.8 Z" fill={color} stroke={color} strokeWidth="0.8" strokeLinejoin="round" />
          <path d="M16.8 20.8 L19.2 13.2 L23.6 18.2 Z" fill={accent} />
          <path d="M47.2 20.8 L44.8 13.2 L40.4 18.2 Z" fill={accent} />
          <rect x="10.4" y="27.5" width="6.0" height="11.5" rx="3.0" fill={color} />
          <rect x="47.6" y="27.5" width="6.0" height="11.5" rx="3.0" fill={color} />
          <circle cx="13.4" cy="33.2" r="1.4" fill={accent} opacity="0.85" />
          <circle cx="50.6" cy="33.2" r="1.4" fill={accent} opacity="0.85" />
        </g>
      );
    case "beanie":
      if (isHijab) return null;
      return (
        <g>
          <path d="M15.8 24.2 C16.2 11.8 23.5 9.4 32 9.4 C40.5 9.4 47.8 11.8 48.2 24.2 Z" fill={color} />
          {/* Soft knit ribs */}
          <path d="M23.5 11.2 Q22.0 16.5 22.0 21.5 M32 9.8 L32 21.5 M40.5 11.2 Q42.0 16.5 42.0 21.5" fill="none" stroke="#000000" strokeOpacity="0.16" strokeWidth="1.2" strokeLinecap="round" />
          {/* Underside shadow against hair/forehead */}
          <path d="M15.6 25.5 Q32 27.6 48.4 25.5" fill="none" stroke="#000000" strokeOpacity="0.22" strokeWidth="1.6" strokeLinecap="round" />
          <rect x="14.6" y="20.6" width="34.8" height="5.6" rx="2.8" fill={accent} />
          <line x1="20" y1="21.4" x2="20" y2="25.4" stroke="#000000" strokeOpacity="0.12" strokeWidth="1" />
          <line x1="26" y1="21.4" x2="26" y2="25.4" stroke="#000000" strokeOpacity="0.12" strokeWidth="1" />
          <line x1="32" y1="21.4" x2="32" y2="25.4" stroke="#000000" strokeOpacity="0.12" strokeWidth="1" />
          <line x1="38" y1="21.4" x2="38" y2="25.4" stroke="#000000" strokeOpacity="0.12" strokeWidth="1" />
          <line x1="44" y1="21.4" x2="44" y2="25.4" stroke="#000000" strokeOpacity="0.12" strokeWidth="1" />
        </g>
      );
    case "cap-forward":
      if (isHijab) return null;
      return (
        <g>
          <path d="M16.0 23.8 C16.6 11.8 23.8 10.0 32 10.0 C40.2 10.0 47.4 11.8 48.0 23.8 Z" fill={color} />
          <circle cx="32" cy="9.9" r="1.4" fill={accent} />
          <path d="M24.2 12.2 Q26.5 16.5 26.8 21.5 M39.8 12.2 Q37.5 16.5 37.2 21.5" fill="none" stroke="#000000" strokeOpacity="0.15" strokeWidth="1.1" strokeLinecap="round" />
          {/* Curved visor shadow & arched bill */}
          <path d="M15.2 24.4 Q32 28.4 48.8 24.4" fill="none" stroke="#000000" strokeOpacity="0.22" strokeWidth="1.8" strokeLinecap="round" />
          <path d="M14.2 23.4 Q32 19.6 49.8 23.4 Q32 28.0 14.2 23.4 Z" fill={accent} />
        </g>
      );
    case "cap-back":
      if (isHijab) return null;
      return (
        <g>
          <path d="M16.0 23.8 C16.6 11.8 23.8 10.0 32 10.0 C40.2 10.0 47.4 11.8 48.0 23.8 Z" fill={color} />
          <circle cx="32" cy="9.9" r="1.4" fill={accent} />
          {/* Front forehead cuff trim + snapback arch */}
          <path d="M16.2 23.8 Q32 21.2 47.8 23.8" fill="none" stroke="#000000" strokeOpacity="0.18" strokeWidth="1.5" />
          <path d="M26.5 22.6 Q32 20.2 37.5 22.6" fill="none" stroke={accent} strokeWidth="2.0" strokeLinecap="round" />
          {/* Curved rear visor */}
          <path d="M42.8 20.8 Q49.5 21.8 52.0 24.0 Q49.2 26.2 42.8 25.0 Z" fill={accent} />
        </g>
      );
    case "beret":
      if (isHijab) return null;
      return (
        <g>
          <path
            d="M14.5 21.2 C14.5 11.8 27.5 9.4 40.5 12.2 C48.2 13.8 50.2 18.2 47.2 21.4 C40.0 23.4 22.0 23.4 14.5 21.2 Z"
            fill={color}
          />
          <path d="M16.5 20.8 Q32 23.0 46.8 20.8" fill="none" stroke="#000000" strokeOpacity="0.24" strokeWidth="1.6" strokeLinecap="round" />
          <path d="M16.5 20.4 Q32 22.4 46.8 20.4" fill="none" stroke={accent} strokeWidth="1.8" strokeLinecap="round" />
          <line x1="33.5" y1="10.4" x2="35.2" y2="7.8" stroke={color} strokeWidth="2.2" strokeLinecap="round" />
        </g>
      );
    case "clip-star":
      return (
        <polygon
          points="41.8,20.2 42.9,22.4 45.3,22.7 43.5,24.4 44.0,26.8 41.8,25.6 39.6,26.8 40.1,24.4 38.3,22.7 40.7,22.4"
          fill={accent}
          stroke={color}
          strokeWidth="0.6"
        />
      );
    case "clip-flower":
      return (
        <g>
          <circle cx="42.2" cy="23.4" r="3.2" fill={accent} />
          <circle cx="42.2" cy="23.4" r="1.35" fill={color} />
        </g>
      );
    case "crown-mini":
      return (
        <g>
          <path
            d="M25.6 14.2 L26.8 8.6 L30.2 11.6 L32 7.6 L33.8 11.6 L37.2 8.6 L38.4 14.2 Z"
            fill={accent}
            stroke={color}
            strokeWidth="0.9"
            strokeLinejoin="round"
          />
          <circle cx="32" cy="12.0" r="0.9" fill="#FFFFFF" opacity="0.7" />
        </g>
      );
    default:
      return null;
  }
}

export function CustomAvatarSvgContent({
  avatarId,
  recipeOverride,
  mannequinMode,
}: {
  avatarId?: string;
  recipeOverride?: CustomAvatarRecipe;
  mannequinMode?: AvatarMannequinMode;
}) {
  const gradId = useId().replace(/:/g, "");
  const recipe = recipeOverride ?? decodeCustomAvatar(avatarId ?? "");

  const isGirl = recipe.base === 0;
  const skin = SKIN_TONES[recipe.skinTone] ?? SKIN_TONES[1];
  const hairOpt = HAIR_STYLES[recipe.hairStyle] ?? HAIR_STYLES[8];
  const isHijab = hairOpt.category === "hijab";

  const hairPalette = isHijab ? HIJAB_COLORS : HAIR_COLORS;
  const hairColorObj = hairPalette[recipe.hairOrHijabColor] ?? hairPalette[0];
  const hairColor = hairColorObj.hex;
  const hairAccent = hairColorObj.accent ?? hairColor;

  const eyeStyle = EYE_STYLES[recipe.eyeStyle] ?? EYE_STYLES[0];
  const eyeColor = (EYE_COLORS[recipe.eyeColor] ?? EYE_COLORS[0]).hex;
  const browStyle = BROW_STYLES[recipe.browStyle] ?? BROW_STYLES[0];
  const mouthStyle = MOUTH_STYLES[recipe.mouthAndBlush] ?? MOUTH_STYLES[0];
  const facialHair = FACIAL_HAIR_STYLES[recipe.facialHair] ?? FACIAL_HAIR_STYLES[0];

  const outfitStyle = OUTFIT_STYLES[recipe.outfitStyle] ?? OUTFIT_STYLES[0];
  const outfitColorObj = OUTFIT_COLORS[recipe.outfitColor] ?? OUTFIT_COLORS[0];
  const eyewear = EYEWEAR_OPTIONS[recipe.eyewear] ?? EYEWEAR_OPTIONS[0];
  const headwear = HEADWEAR_OPTIONS[recipe.headwear] ?? HEADWEAR_OPTIONS[0];
  const accColorObj = ACC_COLORS[recipe.accColor] ?? ACC_COLORS[0];
  const bg = BG_THEMES[recipe.bgTheme] ?? BG_THEMES[0];

  const browColor = isHijab ? "#2A1815" : hairColor;
  const hidesEars = Boolean(hairOpt.hidesEars);
  const hatClipY = !isHijab
    ? headwear.id === "beanie"
      ? 21.8
      : headwear.id === "cap-forward" || headwear.id === "cap-back"
        ? 21.4
        : headwear.id === "beret"
          ? 19.2
          : null
    : null;
  const hatClipId = hatClipY !== null ? `${gradId}-hc` : null;

  if (mannequinMode === "backdrop") {
    return (
      <>
        <rect width="64" height="64" fill={bg.base} />
        <circle cx="46" cy="18" r="19" fill={bg.glow} opacity="0.55" />
        <circle cx="20" cy="48" r="14" fill={bg.glow} opacity="0.24" />
        <circle cx="32" cy="32" r="11" fill="none" stroke="#FFFFFF" strokeOpacity="0.22" strokeWidth="1.2" />
      </>
    );
  }

  if (mannequinMode) {
    const mannequinSkinBase = mannequinMode === "skin" ? skin.base : "#D5D9E4";
    const mannequinSkinShadow = mannequinMode === "skin" ? skin.shadow : "#AEB5C6";
    const showHairFull = mannequinMode === "hair";
    const showHairGhost = mannequinMode === "headwear";
    const showHijabDrape = showHairFull && isHijab;
    const showEars = !showHairFull || !hidesEars;
    const showRealEyes = mannequinMode === "eyes";
    const showRealBrows = mannequinMode === "brows" || mannequinMode === "eyes";
    const showRealMouth = mannequinMode === "mouth";
    const showRealBeard = mannequinMode === "beard" && !isHijab;
    const showEyewear = mannequinMode === "eyewear";
    const showHeadwear = mannequinMode === "headwear";
    const showRealOutfit = mannequinMode === "outfit";
    const ghostClipAttr =
      showHairGhost && hatClipId ? { clipPath: `url(#${hatClipId})` } : {};

    const neutralFaceFeatures = (
      <g opacity="0.28">
        <circle cx="25.2" cy="33.8" r="2.2" fill="#334155" />
        <circle cx="38.8" cy="33.8" r="2.2" fill="#334155" />
        <path d="M29.4 40.8 Q32 42.2 34.6 40.8" fill="none" stroke="#334155" strokeWidth="1.6" strokeLinecap="round" />
      </g>
    );

    const content = (
      <>
        {hatClipId && hatClipY !== null && (
          <defs>
            <clipPath id={hatClipId}>
              <rect x="0" y={hatClipY} width="64" height={64 - hatClipY} />
            </clipPath>
          </defs>
        )}
        {/* Clean neutral studio mannequin background */}
        <rect width="64" height="64" fill="#171525" />
        <circle cx="48" cy="16" r="17" fill="#6D28D9" opacity="0.18" />

        {/* Optional hair / ghost hair silhouette */}
        {showHairFull && (
          <BackHairLayer styleId={hairOpt.id} color={hairColor} accent={hairAccent} isGirl={isGirl} />
        )}
        {showHairGhost && (
          <g opacity="0.22" {...ghostClipAttr}>
            <BackHairLayer styleId={hairOpt.id} color="#94A3B8" accent="#CBD5E1" isGirl={isGirl} />
          </g>
        )}

        {/* Outfit (neutral mannequin bust unless choosing outfits) */}
        {showRealOutfit ? (
          <OutfitLayer
            styleId={outfitStyle.id}
            color={outfitColorObj.hex}
            accent={outfitColorObj.accent ?? "#EDE9FE"}
          />
        ) : (
          <path d="M13 64 C14 50 22 46 32 46 C42 46 50 50 51 64 Z" fill="#2A273F" />
        )}

        {showHijabDrape && (
          <HijabChestDrape styleId={hairOpt.id} color={hairColor} accent={hairAccent} />
        )}

        {/* Ears */}
        {showEars && (
          <g>
            <circle cx="16.5" cy="34" r="3.9" fill={mannequinSkinShadow} />
            <circle cx="47.5" cy="34" r="3.9" fill={mannequinSkinShadow} />
          </g>
        )}

        {/* Mannequin Head */}
        <circle cx="32" cy="33" r="14.6" fill={mannequinSkinBase} />

        {/* Facial hair */}
        {showRealBeard && (
          <FacialHairLayer styleId={facialHair.id} hairColor={hairColor} />
        )}

        {/* Face features isolated to active tab */}
        {!showRealEyes && !showRealBrows && !showRealMouth && neutralFaceFeatures}

        {showRealMouth && (
          <>
            <g opacity="0.28">
              <circle cx="25.2" cy="33.8" r="2.2" fill="#334155" />
              <circle cx="38.8" cy="33.8" r="2.2" fill="#334155" />
            </g>
            <MouthAndBlushLayer styleId={mouthStyle.id} mouthStroke={skin.mouthStroke} />
          </>
        )}

        {(showRealEyes || showRealBrows) && (
          <>
            <g opacity="0.24">
              <path d="M29.4 40.8 Q32 42.2 34.6 40.8" fill="none" stroke="#334155" strokeWidth="1.6" strokeLinecap="round" />
            </g>
            <g opacity={showRealEyes ? 1 : 0.28}>
              <EyesAndBrowsLayer
                eyeStyleId={showRealEyes ? eyeStyle.id : "sparkle"}
                eyeColor={showRealEyes ? eyeColor : "#334155"}
                browStyleId={showRealEyes ? browStyle.id : "none"}
                browColor={mannequinMode === "brows" ? browColor : "#475569"}
                isGirl={isGirl}
              />
            </g>
            {mannequinMode === "brows" && (
              <EyesAndBrowsLayer
                eyeStyleId="focused"
                eyeColor="transparent"
                browStyleId={browStyle.id}
                browColor={browColor}
                isGirl={isGirl}
              />
            )}
          </>
        )}

        {/* Front Hair / Ghost Hair */}
        {showHairFull && (
          <FrontHairOrHijabLayer styleId={hairOpt.id} color={hairColor} accent={hairAccent} isGirl={isGirl} />
        )}
        {showHairGhost && (
          <g opacity="0.24" {...ghostClipAttr}>
            <FrontHairOrHijabLayer styleId={hairOpt.id} color="#94A3B8" accent="#CBD5E1" isGirl={isGirl} />
          </g>
        )}

        {showEyewear && (
          <EyewearLayer
            eyewearId={eyewear.id}
            frameColor={accColorObj.hex}
            gradId={gradId}
          />
        )}

        {showHeadwear && (
          <HeadwearLayer
            headwearId={headwear.id}
            color={accColorObj.hex}
            accent={accColorObj.accent ?? "#FDE047"}
            isHijab={isHijab}
          />
        )}
      </>
    );

    if (mannequinMode === "outfit") {
      return (
        <>
          <rect width="64" height="64" fill="#171525" />
          <g transform="translate(0, -6)">{content}</g>
        </>
      );
    }

    return content;
  }

  const hairGradId = `${gradId}-hg`;
  const glossGradId = `${gradId}-gloss`;
  const hairFill = isHijab ? hairColor : `url(#${hairGradId})`;
  const hatHairClipAttr = hatClipId ? { clipPath: `url(#${hatClipId})` } : {};

  return (
    <>
      <defs>
        <linearGradient id={hairGradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={hairAccent} />
          <stop offset="55%" stopColor={hairColor} />
          <stop offset="100%" stopColor={hairColor} />
        </linearGradient>
        <linearGradient id={glossGradId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.30" />
          <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0.04" />
        </linearGradient>
        {hatClipId && hatClipY !== null && (
          <clipPath id={hatClipId}>
            <rect x="0" y={hatClipY} width="64" height={64 - hatClipY} />
          </clipPath>
        )}
      </defs>

      {/* 1. Background */}
      <rect width="64" height="64" fill={bg.base} />
      <circle cx="48" cy="16" r="17" fill={bg.glow} opacity="0.38" />

      {/* 2. Back Hair / Back Hijab Silhouette (tucked cleanly under hats/caps) */}
      <g {...hatHairClipAttr}>
        <BackHairLayer styleId={hairOpt.id} color={hairFill} accent={hairAccent} isGirl={isGirl} />
      </g>

      {/* 3. Outfit Shoulders */}
      <OutfitLayer
        styleId={outfitStyle.id}
        color={outfitColorObj.hex}
        accent={outfitColorObj.accent ?? "#EDE9FE"}
      />

      {/* 4. Hijab Chest / Shoulder Drape */}
      {isHijab && (
        <HijabChestDrape styleId={hairOpt.id} color={hairColor} accent={hairAccent} />
      )}

      {/* 5. Ears (hidden under Hijab / ear-covering styles) */}
      {!hidesEars && (
        <g>
          <circle cx="16.5" cy="34" r="3.9" fill={skin.shadow} />
          <circle cx="47.5" cy="34" r="3.9" fill={skin.shadow} />
        </g>
      )}

      {/* 6. Face Base */}
      <circle cx="32" cy="33" r="14.6" fill={skin.base} />

      {/* 7. Optional Cute Facial Hair (Boys, non-Hijab) */}
      {!isHijab && facialHair.id !== "none" && (
        <FacialHairLayer styleId={facialHair.id} hairColor={hairColor} />
      )}

      {/* 8. Cheeks & Mouth */}
      <MouthAndBlushLayer styleId={mouthStyle.id} mouthStroke={skin.mouthStroke} />

      {/* 9. Eyes & Eyebrows */}
      <EyesAndBrowsLayer
        eyeStyleId={eyeStyle.id}
        eyeColor={eyeColor}
        browStyleId={browStyle.id}
        browColor={browColor}
        isGirl={isGirl}
      />

      {/* 10. Front Hair / Hijab Face-Frame (crown tucked cleanly under hats/caps) */}
      <g {...hatHairClipAttr}>
        <FrontHairOrHijabLayer
          styleId={hairOpt.id}
          color={hairFill}
          accent={hairAccent}
          glossId={glossGradId}
          isGirl={isGirl}
        />
      </g>

      {/* 11. Eyewear (always above front hair & hijab edges) */}
      <EyewearLayer
        eyewearId={eyewear.id}
        frameColor={accColorObj.hex}
        gradId={gradId}
      />

      {/* 12. Headwear & Audio */}
      <HeadwearLayer
        headwearId={headwear.id}
        color={accColorObj.hex}
        accent={accColorObj.accent ?? "#FDE047"}
        isHijab={isHijab}
      />
    </>
  );
}
