import { memo, type ReactNode } from "react";

interface RoomNameEmojiProps {
  name: string | null | undefined;
  size?: number;
  className?: string;
}

type SvgRenderer = () => ReactNode;

const EMOJI_RENDERERS: Record<string, SvgRenderer> = {
  "zinger sandwich": () => (
    <>
      <path d="M3.5 11.5C3.5 7.6 7.3 5 12 5s8.5 2.6 8.5 6.5c0 .7-.5 1.2-1.2 1.2H4.7c-.7 0-1.2-.5-1.2-1.2z" fill="#F59E0B" />
      <path d="M5.5 9.2c1.2-1.6 3.5-2.7 6.5-2.7" stroke="#FDE68A" strokeWidth="1.2" strokeLinecap="round" opacity=".8" />
      <circle cx="8.5" cy="8.2" r=".7" fill="#FEF3C7" />
      <circle cx="12.2" cy="7.4" r=".7" fill="#FEF3C7" />
      <circle cx="15.5" cy="8.5" r=".7" fill="#FEF3C7" />
      <path d="M2.8 13.1c1.3-1.1 2.7-.2 4 .5 1.4.7 2.8-.6 4.2-.5 1.5.1 2.8 1 4.2.3 1.4-.7 3-.9 6-.1l-.6 1.5H3.3l-.5-1.7z" fill="#22C55E" />
      <path d="M3.8 14.3h16.4l-1 1.6-2-.4-2.2.8-2.8-.6-2.5.7-2.4-.7-2.1.4-1.4-1.8z" fill="#D97706" />
      <path d="M7.5 14.4h3.2l-.9 2-2.3-2z" fill="#FACC15" />
      <rect x="4" y="16.2" width="16" height="3.2" rx="1.6" fill="#E68A1E" />
      <rect x="5" y="17.1" width="14" height=".9" rx=".45" fill="#FCD34D" opacity=".4" />
    </>
  ),
  "zinger supreme": () => (
    <>
      {/* Crowned double-decker spicy zinger */}
      <path d="M3 10.2C3 6.7 7 4.2 12 4.2s9 2.5 9 6c0 .6-.5 1.1-1.1 1.1H4.1c-.6 0-1.1-.5-1.1-1.1z" fill="#F59E0B" />
      <path d="M5.4 8.2c1.1-1.5 3.3-2.5 6.2-2.5" stroke="#FDE68A" strokeWidth="1.2" strokeLinecap="round" opacity=".85" />
      <circle cx="8" cy="7.4" r=".65" fill="#FEF3C7" />
      <circle cx="11.5" cy="6.6" r=".65" fill="#FEF3C7" />
      <circle cx="15.2" cy="7.5" r=".65" fill="#FEF3C7" />
      <circle cx="13.5" cy="8.7" r=".55" fill="#FEF3C7" />
      {/* Crispy golden chicken + lettuce */}
      <path d="M2.6 11.4c1.5-.8 2.8.5 4.2.3 1.4-.2 2.8-1 4.2-.2 1.4.8 3 .2 4.5-.2 1.5-.4 3.2.1 5.8.2l-.4 1.3H3.1l-.5-1.4z" fill="#22C55E" />
      <rect x="3.4" y="12.5" width="17.2" height="2.2" rx="1.1" fill="#C2410C" />
      {/* Melting cheddar */}
      <path d="M4 14.3h16l-1.5 2.4-2-2-2.5 1.8-2-1.8-2.8 1.9-1.7-1.9H4v-.4z" fill="#FACC15" />
      {/* Bottom spicy crispy patty */}
      <rect x="3.6" y="15.6" width="16.8" height="2" rx="1" fill="#EA580C" />
      {/* Bottom bun */}
      <rect x="3.8" y="17.4" width="16.4" height="3" rx="1.5" fill="#E68A1E" />
      {/* Cute tiny face */}
      <circle cx="9.6" cy="8.9" r=".8" fill="#451A03" />
      <circle cx="14.4" cy="8.9" r=".8" fill="#451A03" />
      <path d="M10.7 9.6c.4.45 2.2.45 2.6 0" stroke="#451A03" strokeWidth=".85" strokeLinecap="round" fill="none" />
      <circle cx="8.1" cy="9.4" r=".7" fill="#FB7185" opacity=".55" />
      <circle cx="15.9" cy="9.4" r=".7" fill="#FB7185" opacity=".55" />
    </>
  ),
  "banana": () => (
    <>
      <path d="M6.2 4.8l1.6-1.2 1.3 1.9c-.8 4.8 1.3 9.7 6.3 11.7 1.2.5 2.5.7 3.7.6.6 0 1 .6.7 1.1-.6 1.1-2.5 2.1-5.6 1.9-5.9-.3-10.2-5.4-9.5-12.5.2-1.4.8-2.7 1.5-3.5z" fill="#FACC15" />
      <path d="M7.6 5.5c-.5 5.4 2.2 10.6 7.8 12.6" stroke="#FEF08A" strokeWidth="1.4" strokeLinecap="round" fill="none" />
      <path d="M6.2 4.8l1.6-1.2 1 1.4-1.5 1-1.1-1.2z" fill="#78350F" />
      <circle cx="19.3" cy="18.2" r="1" fill="#78350F" />
    </>
  ),
  "crispy falafel": () => (
    <>
      <circle cx="12" cy="12" r="8.2" fill="#854D0E" />
      <circle cx="11.6" cy="11.6" r="7.2" fill="#A16207" />
      <path d="M7.2 8.2c1.2-1.6 3.1-2.4 5.2-2.2" stroke="#FCD34D" strokeWidth="1.2" strokeLinecap="round" opacity=".5" />
      <circle cx="8.5" cy="10" r=".9" fill="#16A34A" />
      <circle cx="15.2" cy="9.2" r=".85" fill="#22C55E" />
      <circle cx="13.8" cy="15.2" r=".9" fill="#15803D" />
      <circle cx="8.8" cy="15.6" r=".75" fill="#22C55E" />
      <circle cx="12" cy="12.2" r=".7" fill="#FEF3C7" opacity=".75" />
      <circle cx="10.2" cy="13.2" r=".5" fill="#FEF3C7" opacity=".6" />
      <circle cx="15.4" cy="12.6" r=".6" fill="#FEF3C7" opacity=".7" />
    </>
  ),
  "spicy shawarma": () => (
    <>
      <g transform="rotate(-24 12 12)">
        <rect x="6" y="4" width="12" height="16" rx="4.2" fill="#FDE68A" />
        <path d="M6.5 9.5l11-2M6.5 14l11-2" stroke="#D97706" strokeWidth="1.2" opacity=".45" />
        <ellipse cx="12" cy="5.8" rx="4.4" ry="2.2" fill="#92400E" />
        <circle cx="10.2" cy="5.4" r="1.1" fill="#22C55E" />
        <circle cx="13.6" cy="5.6" r="1" fill="#EF4444" />
        <path d="M8.5 11h7" stroke="#FEF9C3" strokeWidth="1.4" strokeLinecap="round" opacity=".7" />
      </g>
      <path d="M18.6 3.5c.8 1.5 1.9 2.4 1.5 4-.3 1.2-1.4 1.8-2.4 1.3-1-.5-1.1-1.9-.3-3 .5-.7 1-1.4 1.2-2.3z" fill="#EF4444" />
    </>
  ),
  "chaotic pickle": () => (
    <>
      <rect x="7" y="2.8" width="10" height="18.4" rx="5" fill="#22C55E" transform="rotate(14 12 12)" />
      <path d="M10.5 6.5c-.8 2.8-1.4 6.2-1.1 9.6" stroke="#86EFAC" strokeWidth="1.4" strokeLinecap="round" transform="rotate(14 12 12)" opacity=".7" />
      <circle cx="13.2" cy="8.5" r=".95" fill="#15803D" />
      <circle cx="10.8" cy="14.5" r="1" fill="#15803D" />
      <circle cx="13.5" cy="16" r=".7" fill="#15803D" />
      <circle cx="10.4" cy="10.2" r="1.1" fill="#052E16" />
      <circle cx="14.1" cy="11.1" r="1.1" fill="#052E16" />
      <circle cx="10.7" cy="9.9" r=".35" fill="#FFFFFF" />
      <circle cx="14.4" cy="10.8" r=".35" fill="#FFFFFF" />
      <path d="M10.4 13.1c.8.8 2.2 1 3.1.2" stroke="#052E16" strokeWidth="1" strokeLinecap="round" fill="none" />
    </>
  ),
  "turbo potato": () => (
    <>
      <path d="M5.2 12.6C4.4 8.2 7.5 4.8 12.1 5c4.5.2 7.3 3.7 6.8 8.2-.4 3.9-3.3 6.2-7.1 6-3.7-.2-6-2.5-6.6-6.6z" fill="#D97706" />
      <path d="M7.6 8.6c1.2-1.5 3-2.3 5-2" stroke="#FCD34D" strokeWidth="1.2" strokeLinecap="round" opacity=".6" />
      <circle cx="9.2" cy="14.5" r=".75" fill="#92400E" opacity=".65" />
      <circle cx="15.2" cy="10.2" r=".7" fill="#92400E" opacity=".65" />
      <circle cx="10" cy="11.6" r=".95" fill="#451A03" />
      <circle cx="14" cy="11.6" r=".95" fill="#451A03" />
      <path d="M10.8 13.5c.6.5 1.8.5 2.4 0" stroke="#451A03" strokeWidth=".95" strokeLinecap="round" fill="none" />
      {/* Turbo speed streaks */}
      <path d="M2 10h2.8M1.5 13h2.2M2.5 16h2" stroke="#FDE047" strokeWidth="1.3" strokeLinecap="round" />
    </>
  ),
  "ninja avocado": () => (
    <>
      <path d="M12 3c3.5 0 7.2 6.8 7.2 11.4 0 4-3.2 6.8-7.2 6.8s-7.2-2.8-7.2-6.8C4.8 9.8 8.5 3 12 3z" fill="#166534" />
      <path d="M12 4.6c2.7 0 5.6 5.8 5.6 9.6 0 3.2-2.5 5.4-5.6 5.4s-5.6-2.2-5.6-5.4c0-3.8 2.9-9.6 5.6-9.6z" fill="#BEF264" />
      {/* Ninja headband */}
      <path d="M6.4 9.5h11.2" stroke="#1E1B4B" strokeWidth="2.4" strokeLinecap="round" />
      <path d="M17.2 9.4l2.8-1.4M17.2 9.8l2.5 1.2" stroke="#EF4444" strokeWidth="1.2" strokeLinecap="round" />
      <circle cx="12" cy="14.7" r="3.4" fill="#92400E" />
      <circle cx="10.9" cy="13.5" r="1" fill="#D97706" opacity=".6" />
    </>
  ),
  "disco waffle": () => (
    <>
      <circle cx="12" cy="12" r="8.6" fill="#D97706" />
      <circle cx="12" cy="12" r="7.4" fill="#F59E0B" />
      <path d="M7.5 9h9M6.2 12h11.6M7.5 15h9M9 6.5v11M12 5.4v13.2M15 6.5v11" stroke="#B45309" strokeWidth="1.15" strokeLinecap="round" opacity=".65" />
      <rect x="9.8" y="9.8" width="4.4" height="4.4" rx="1" fill="#FEF08A" transform="rotate(12 12 12)" />
      <circle cx="18.8" cy="5.2" r="1.2" fill="#E879F9" />
      <path d="M5.5 4.2l.5 1.3 1.3.5-1.3.5-.5 1.3-.5-1.3-1.3-.5 1.3-.5.5-1.3z" fill="#38BDF8" />
    </>
  ),
  "sneaky nugget": () => (
    <>
      <path d="M5.8 11.2c.2-3.4 2.9-5.8 6.4-5.4 2.4.2 3.8 1.2 4.8 2.8 1.6.9 2.6 2.6 2.2 4.6-.5 3-3.1 5.2-7.1 5.2-4.2 0-6.5-2.6-6.3-7.2z" fill="#D97706" />
      <path d="M7.4 10.6c.4-2.3 2.4-3.6 4.8-3.4" stroke="#FDE68A" strokeWidth="1.3" strokeLinecap="round" opacity=".65" />
      <circle cx="10.2" cy="12" r=".95" fill="#451A03" />
      <circle cx="14.2" cy="12" r=".95" fill="#451A03" />
      <path d="M8.8 10.2l2.2.5M15.4 10.2l-2.2.5" stroke="#451A03" strokeWidth=".9" strokeLinecap="round" />
      <path d="M10.8 14.3c.7.4 1.9.4 2.6 0" stroke="#451A03" strokeWidth=".9" strokeLinecap="round" fill="none" />
    </>
  ),
  "cosmic taco": () => (
    <>
      <path d="M3.5 15.8C3.5 9.8 7.3 5.8 12 5.8s8.5 4 8.5 10c0 .9-.7 1.6-1.6 1.6H5.1c-.9 0-1.6-.7-1.6-1.6z" fill="#FBBF24" />
      <path d="M5.2 14.8c0-4.4 3-7.5 6.8-7.5s6.8 3.1 6.8 7.5" fill="#92400E" opacity=".28" />
      <circle cx="8" cy="10.5" r="1.4" fill="#22C55E" />
      <circle cx="11.5" cy="9.2" r="1.5" fill="#EF4444" />
      <circle cx="15.2" cy="10.5" r="1.4" fill="#22C55E" />
      <path d="M4.2 15.4c2.4-2.2 13.2-2.2 15.6 0l.4 1.8H3.8l.4-1.8z" fill="#F59E0B" />
      <circle cx="19" cy="4.8" r="1" fill="#A78BFA" />
      <path d="M5 4l.4 1.1 1.1.4-1.1.4-.4 1.1-.4-1.1-1.1-.4 1.1-.4.4-1.1z" fill="#67E8F9" />
    </>
  ),
  "dramatic onion": () => (
    <>
      <path d="M12 3.2c1.2 1.8 1.5 3.1 1.5 3.8 3.4.8 6 3.7 6 7.3 0 4.2-3.4 6.9-7.5 6.9s-7.5-2.7-7.5-6.9c0-3.6 2.6-6.5 6-7.3 0-.7.3-2 1.5-3.8z" fill="#C084FC" />
      <path d="M12 6.8c2.2 1.3 3.6 4.2 3.6 7.5 0 2.7-1.4 5-3.6 6.4" stroke="#E9D5FF" strokeWidth="1.1" fill="none" opacity=".6" />
      <path d="M12 6.8c-2.2 1.3-3.6 4.2-3.6 7.5 0 2.7 1.4 5 3.6 6.4" stroke="#E9D5FF" strokeWidth="1.1" fill="none" opacity=".6" />
      <circle cx="9.6" cy="13.8" r=".95" fill="#3B0764" />
      <circle cx="14.4" cy="13.8" r=".95" fill="#3B0764" />
      <path d="M10.4 16.5c.8-.7 2.4-.7 3.2 0" stroke="#3B0764" strokeWidth="1" strokeLinecap="round" fill="none" />
      <path d="M9 15.6c-.5.9-.5 1.7 0 1.9s.7-.6 0-1.9z" fill="#38BDF8" />
    </>
  ),
  "sleepy burrito": () => (
    <>
      <g transform="rotate(-18 12 12)">
        <rect x="4.5" y="6.8" width="15" height="10.4" rx="4.5" fill="#FDE68A" />
        <ellipse cx="6.8" cy="12" rx="2.6" ry="4.4" fill="#A16207" />
        <circle cx="6.4" cy="10.8" r="1.1" fill="#22C55E" />
        <circle cx="6.8" cy="13.4" r="1" fill="#EF4444" />
        <path d="M11 11.4c.5.5 1.5.5 2 0M14.5 11.4c.5.5 1.5.5 2 0" stroke="#78350F" strokeWidth="1" strokeLinecap="round" fill="none" />
      </g>
      <path d="M17.2 4.4h2.5l-2.3 2.5h2.5" stroke="#C4B5FD" strokeWidth="1.1" strokeLinecap="round" strokeLinejoin="round" fill="none" />
    </>
  ),
  "flying samosa": () => (
    <>
      <path d="M12 4.2l8.5 14.4c.4.7-.1 1.6-.9 1.6H4.4c-.8 0-1.3-.9-.9-1.6L12 4.2z" fill="#F59E0B" />
      <path d="M12 6.8l6.2 10.6H5.8L12 6.8z" fill="#FCD34D" opacity=".45" />
      <path d="M4.2 18.6c2.5-1.2 5.2-1.2 7.8 0 2.6-1.2 5.3-1.2 7.8 0" stroke="#B45309" strokeWidth="1.1" fill="none" opacity=".6" />
      <path d="M2.2 8.5h3.2M1.5 12h2.4" stroke="#FDE047" strokeWidth="1.2" strokeLinecap="round" opacity=".8" />
    </>
  ),
  "cheesy nacho": () => (
    <>
      <path d="M12 4l9 15.2H3L12 4z" fill="#F59E0B" />
      <path d="M12 4l4.5 7.6c-1.1 1.2-2.2.2-3.2 1.2-1 1-2.2-.2-3.4.9L8.2 10.4 12 4z" fill="#FDE047" />
      <circle cx="9.2" cy="15.8" r="1" fill="#D97706" opacity=".6" />
      <circle cx="14.8" cy="16.2" r="1.1" fill="#D97706" opacity=".6" />
      <circle cx="12" cy="13.8" r=".75" fill="#B45309" opacity=".65" />
      <circle cx="16.5" cy="6.2" r="1.1" fill="#FACC15" />
    </>
  ),
  "wobbly pudding": () => (
    <>
      <ellipse cx="12" cy="19.2" rx="8.6" ry="2.2" fill="#E2E8F0" opacity=".85" />
      <path d="M6.2 18.6l1.6-9.4C8.1 7.6 9.9 6.6 12 6.6s3.9 1 4.2 2.6l1.6 9.4H6.2z" fill="#FDE68A" />
      <path d="M7.8 9.2C8.1 7.6 9.9 6.6 12 6.6s3.9 1 4.2 2.6c.2 1-1.1 1.8-1.9 1.1-.8-.7-1.6 1.5-2.6 1.3-.9-.2-1.2-1.8-2-1.2-.8.5-2.1-.2-1.9-1.2z" fill="#92400E" />
      <circle cx="10.2" cy="14.8" r=".85" fill="#78350F" />
      <circle cx="13.8" cy="14.8" r=".85" fill="#78350F" />
      <path d="M11 16.3c.5.4 1.5.4 2 0" stroke="#78350F" strokeWidth=".85" strokeLinecap="round" fill="none" />
    </>
  ),
  "crunchy toast": () => (
    <>
      <path d="M5.4 9.2c-1.4-2.1-.1-4.8 2.6-4.8h8c2.7 0 4 2.7 2.6 4.8v9c0 1.3-1 2.2-2.2 2.2H7.6c-1.2 0-2.2-.9-2.2-2.2v-9z" fill="#B45309" />
      <path d="M7 9.6c-1-1.4-.1-3.5 1.7-3.5h6.6c1.8 0 2.7 2.1 1.7 3.5v7.9c0 .7-.5 1.2-1.2 1.2H8.2c-.7 0-1.2-.5-1.2-1.2V9.6z" fill="#FDE68A" />
      <rect x="9.6" y="10.4" width="4.8" height="4" rx="1" fill="#FACC15" transform="rotate(-10 12 12.4)" />
      <circle cx="9.8" cy="16.1" r=".75" fill="#78350F" />
      <circle cx="14.2" cy="16.1" r=".75" fill="#78350F" />
    </>
  ),
  "suspicious cat": () => (
    <>
      <path d="M5.5 9.8L6.2 4.2l4.1 3.3h3.4l4.1-3.3.7 5.6c.4 5.2-2.6 9.2-6.5 9.2S5.1 15 5.5 9.8z" fill="#FBBF24" />
      <path d="M7 8.4L7.3 5.9l2 1.8L7 8.4zM17 8.4l-.3-2.5-2 1.8 2.3.7z" fill="#FDE68A" />
      <path d="M8.1 11.8h2.6M13.3 11.8h2.6" stroke="#451A03" strokeWidth="1.5" strokeLinecap="round" />
      <circle cx="9.7" cy="12.6" r=".8" fill="#451A03" />
      <circle cx="14.9" cy="12.6" r=".8" fill="#451A03" />
      <path d="M11 15l1 .9 1-.9" stroke="#78350F" strokeWidth="1" strokeLinecap="round" strokeLinejoin="round" fill="none" />
    </>
  ),
  "chaotic goose": () => (
    <>
      <circle cx="11.2" cy="11.5" r="6.8" fill="#F8FAFC" />
      <path d="M16 11.2l5.2 1.6-5.2 2.4V11.2z" fill="#F97316" />
      <circle cx="12.2" cy="9.6" r="1.2" fill="#0F172A" />
      <circle cx="12.5" cy="9.3" r=".4" fill="#FFFFFF" />
      <path d="M10.4 7.7l3.2 1.1" stroke="#0F172A" strokeWidth="1.1" strokeLinecap="round" />
      <path d="M6.8 17.2l2.4 2.8M11 17.8l1 2.4" stroke="#F97316" strokeWidth="1.4" strokeLinecap="round" />
    </>
  ),
  "midnight popcorn": () => (
    <>
      <circle cx="8.6" cy="7.4" r="2.6" fill="#FEF3C7" />
      <circle cx="12" cy="5.8" r="2.8" fill="#FEF9C3" />
      <circle cx="15.4" cy="7.4" r="2.6" fill="#FEF3C7" />
      <circle cx="10.2" cy="8.5" r="2" fill="#FDE68A" />
      <circle cx="14" cy="8.5" r="2" fill="#FDE68A" />
      <path d="M6 9.8h12l-1.6 10.6H7.6L6 9.8z" fill="#EF4444" />
      <path d="M9.6 9.8l.4 10.6M14.4 9.8l-.4 10.6" stroke="#FFFFFF" strokeWidth="1.9" />
    </>
  ),
  "fluffy pancake": () => (
    <>
      <ellipse cx="12" cy="17.2" rx="8.2" ry="3.2" fill="#D97706" />
      <ellipse cx="12" cy="14" rx="8" ry="3.2" fill="#F59E0B" />
      <ellipse cx="12" cy="10.8" rx="7.6" ry="3.1" fill="#FBBF24" />
      <path d="M8.5 10.5c1.5 1.8 1.5 4.2 3.1 4.2s1.6-2.4 3.1-3.1c1.2-.5 2.4.8 3.2.2" stroke="#92400E" strokeWidth="1.5" strokeLinecap="round" fill="none" />
      <rect x="9.6" y="7.6" width="4.8" height="3.2" rx="1" fill="#FEF08A" />
    </>
  ),
  "bouncy mango": () => (
    <>
      <path d="M13.2 5.4c3.4-.3 6.2 2.4 6 6.2-.2 4.6-4.2 8.4-9.2 8.4-3.6 0-5.8-2.2-5.4-5.4.5-4.3 4.2-8.8 8.6-9.2z" fill="#F59E0B" />
      <path d="M8.4 10.8c1.6-2.4 4.1-3.8 6.8-3.8" stroke="#FDE047" strokeWidth="1.6" strokeLinecap="round" opacity=".7" />
      <path d="M14.2 5.5c1.2-2.2 3.2-2.6 4.4-2.1-.6 1.8-2.1 3-4.4 2.1z" fill="#22C55E" />
      <circle cx="10.5" cy="13.8" r=".85" fill="#78350F" />
      <circle cx="14" cy="13.2" r=".85" fill="#78350F" />
    </>
  ),
  "velvet pretzel": () => (
    <>
      <path d="M6.8 15.8c-2.6-2.4-2.8-6.6-.4-8.8 2.4-2.2 5.6-1 5.6 2.6 0-3.6 3.2-4.8 5.6-2.6 2.4 2.2 2.2 6.4-.4 8.8-2.2 2-5.2 2.8-5.2 2.8s-3-.8-5.2-2.8z" stroke="#92400E" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" fill="none" />
      <path d="M6.8 15.8c-2.6-2.4-2.8-6.6-.4-8.8 2.4-2.2 5.6-1 5.6 2.6 0-3.6 3.2-4.8 5.6-2.6 2.4 2.2 2.2 6.4-.4 8.8" stroke="#D97706" strokeWidth="1.3" strokeLinecap="round" fill="none" opacity=".75" />
      <circle cx="8" cy="7.5" r=".7" fill="#FEF3C7" />
      <circle cx="15.8" cy="7.8" r=".7" fill="#FEF3C7" />
      <circle cx="12" cy="12.5" r=".7" fill="#FEF3C7" />
      <circle cx="8.5" cy="16.5" r=".65" fill="#FEF3C7" />
      <circle cx="15.5" cy="16.5" r=".65" fill="#FEF3C7" />
    </>
  ),
  "laser croissant": () => (
    <>
      <path d="M4.2 14.5c0-5 3.6-8.4 7.8-8.4s7.8 3.4 7.8 8.4c0 2.1-1.3 3.4-2.8 3.1-1.7-.4-2.5-2.6-5-2.6s-3.3 2.2-5 2.6c-1.5.3-2.8-1-2.8-3.1z" fill="#F59E0B" />
      <path d="M8.8 6.8l1.2 8.2M15.2 6.8l-1.2 8.2" stroke="#B45309" strokeWidth="1.2" opacity=".6" />
      <path d="M7.6 9.5c1.8-1.4 6.6-1.4 8.8 0" stroke="#FDE68A" strokeWidth="1.1" strokeLinecap="round" opacity=".75" />
      <path d="M18.8 4.2L22 2.8M19.8 6.8l2.6-.4" stroke="#F472B6" strokeWidth="1.3" strokeLinecap="round" />
    </>
  ),
  "grumpy muffin": () => (
    <>
      <path d="M6.4 11.4h11.2l-1.5 8.8H7.9l-1.5-8.8z" fill="#C4B5FD" />
      <path d="M8.8 11.4l.6 8.8M15.2 11.4l-.6 8.8" stroke="#A78BFA" strokeWidth="1.2" />
      <path d="M4.5 11.2C4.5 7 7.8 4.2 12 4.2s7.5 2.8 7.5 7c0 .8-.6 1.4-1.4 1.4H5.9c-.8 0-1.4-.6-1.4-1.4z" fill="#92400E" />
      <circle cx="9.6" cy="9.4" r=".95" fill="#29120A" />
      <circle cx="14.4" cy="9.4" r=".95" fill="#29120A" />
      <path d="M8 7.6l2.8.8M16 7.6l-2.8.8" stroke="#29120A" strokeWidth="1" strokeLinecap="round" />
      <path d="M10.4 11.4c.7-.6 2.5-.6 3.2 0" stroke="#29120A" strokeWidth=".95" strokeLinecap="round" fill="none" />
    </>
  ),
  "sassy dumpling": () => (
    <>
      <path d="M3.8 15c0-4.8 3.6-8.4 8.2-8.4s8.2 3.6 8.2 8.4c0 2.6-2.4 4.2-8.2 4.2S3.8 17.6 3.8 15z" fill="#FEF3C7" />
      <path d="M9.5 6.8l1.2 2.4M12 6.6v2.6M14.5 6.8l-1.2 2.4" stroke="#E5E7EB" strokeWidth="1.2" strokeLinecap="round" />
      <circle cx="9.5" cy="13.5" r=".95" fill="#451A03" />
      <circle cx="14.5" cy="13.5" r=".95" fill="#451A03" />
      <circle cx="7.6" cy="14.6" r=".85" fill="#FDA4AF" opacity=".7" />
      <circle cx="16.4" cy="14.6" r=".85" fill="#FDA4AF" opacity=".7" />
      <path d="M10.8 15.6c.7.4 1.8.4 2.4 0" stroke="#451A03" strokeWidth=".95" strokeLinecap="round" fill="none" />
    </>
  ),
  "mighty broccoli": () => (
    <>
      <path d="M10.2 13h3.6l.8 7.5h-5.2l.8-7.5z" fill="#86EFAC" />
      <circle cx="8" cy="10.4" r="4" fill="#16A34A" />
      <circle cx="16" cy="10.4" r="4" fill="#15803D" />
      <circle cx="12" cy="7.5" r="4.4" fill="#22C55E" />
      <path d="M9.8 6.4c.8-1 2.2-1.5 3.6-1.2" stroke="#86EFAC" strokeWidth="1.3" strokeLinecap="round" opacity=".75" />
    </>
  ),
  "golden kunafa": () => (
    <>
      <ellipse cx="12" cy="14.6" rx="9" ry="5" fill="#B45309" />
      <ellipse cx="12" cy="12.2" rx="8.6" ry="4.6" fill="#F59E0B" />
      <path d="M5.5 12c2.2-2 10.8-2 13 0M6.8 10.2c2.2-1.5 8.2-1.5 10.4 0M7.4 13.8c2.2-1.3 7-1.3 9.2 0" stroke="#FDE68A" strokeWidth="1.1" strokeLinecap="round" opacity=".75" />
      {/* Crushed pistachio sprinkle */}
      <circle cx="10.8" cy="11.2" r="1.1" fill="#4ADE80" />
      <circle cx="12.8" cy="10.6" r=".95" fill="#22C55E" />
      <circle cx="13.5" cy="12.1" r=".85" fill="#86EFAC" />
      <circle cx="10.4" cy="12.4" r=".75" fill="#22C55E" />
    </>
  ),
  "toasted bagel": () => (
    <>
      <circle cx="12" cy="12" r="8.4" fill="#B45309" />
      <circle cx="12" cy="12" r="7.2" fill="#D97706" />
      <circle cx="12" cy="12" r="3" fill="#18122B" />
      <circle cx="12" cy="12" r="3.4" stroke="#F59E0B" strokeWidth=".9" opacity=".6" />
      <circle cx="8.2" cy="8.2" r=".7" fill="#FEF3C7" />
      <circle cx="15.8" cy="8.4" r=".7" fill="#FEF3C7" />
      <circle cx="17.2" cy="13.4" r=".7" fill="#FEF3C7" />
      <circle cx="7.4" cy="14.2" r=".7" fill="#FEF3C7" />
    </>
  ),
  "pixel penguin": () => (
    <>
      <rect x="6" y="4" width="12" height="16" rx="5.5" fill="#1E293B" />
      <rect x="8.2" y="9" width="7.6" height="10.2" rx="3.8" fill="#F8FAFC" />
      <circle cx="9.8" cy="8.4" r="1" fill="#FFFFFF" />
      <circle cx="14.2" cy="8.4" r="1" fill="#FFFFFF" />
      <circle cx="9.8" cy="8.4" r=".5" fill="#0F172A" />
      <circle cx="14.2" cy="8.4" r=".5" fill="#0F172A" />
      <path d="M10.4 10.6h3.2L12 12.6l-1.6-2z" fill="#F59E0B" />
      <rect x="7.5" y="19" width="3.2" height="1.6" rx=".8" fill="#F59E0B" />
      <rect x="13.3" y="19" width="3.2" height="1.6" rx=".8" fill="#F59E0B" />
    </>
  ),
  "dizzy donut": () => (
    <>
      <circle cx="12" cy="12" r="8.4" fill="#D97706" />
      <path d="M3.8 11.4C4.2 6.8 7.8 3.6 12 3.6s7.8 3.2 8.2 7.8c.2 1.8-1.4 2.4-2.4 1.5s-2.2 2.4-3.4 1.6-1.8-1.6-2.8-1.1-1.6 2.1-2.8 1.5-2.2-2.6-3.4-1.6c-1 .8-1.8-.3-1.6-1.9z" fill="#F472B6" />
      <circle cx="12" cy="12" r="3" fill="#18122B" />
      <rect x="7.5" y="6.8" width="2.1" height=".95" rx=".45" fill="#FEF08A" transform="rotate(-25 8.5 7.2)" />
      <rect x="14.2" y="6.2" width="2.1" height=".95" rx=".45" fill="#67E8F9" transform="rotate(30 15.2 6.6)" />
      <rect x="16.2" y="10" width="2" height=".95" rx=".45" fill="#A78BFA" transform="rotate(-18 17.2 10.5)" />
    </>
  ),
  "chill pineapple": () => (
    <>
      <path d="M12 2.5l-1.8 4.4M12 2.5l1.8 4.4M9 4.2l1.8 3M15 4.2l-1.8 3" stroke="#22C55E" strokeWidth="1.8" strokeLinecap="round" />
      <rect x="6.5" y="7.5" width="11" height="13" rx="5.2" fill="#F59E0B" />
      <path d="M7.5 11.5l9 6M16.5 11.5l-9 6" stroke="#B45309" strokeWidth="1" opacity=".45" />
      {/* Cool sunglasses */}
      <rect x="7.2" y="11" width="4.2" height="2.6" rx=".9" fill="#0F172A" />
      <rect x="12.6" y="11" width="4.2" height="2.6" rx=".9" fill="#0F172A" />
      <path d="M11.4 11.8h1.2" stroke="#0F172A" strokeWidth="1.2" />
    </>
  ),
  "happy biscuit": () => (
    <>
      <rect x="4.5" y="5.5" width="15" height="13" rx="4" fill="#D97706" />
      <rect x="5.8" y="6.8" width="12.4" height="10.4" rx="2.8" fill="#FBBF24" />
      <circle cx="9.2" cy="11" r="1" fill="#78350F" />
      <circle cx="14.8" cy="11" r="1" fill="#78350F" />
      <path d="M9.6 13.8c.9 1 3.9 1 4.8 0" stroke="#78350F" strokeWidth="1.1" strokeLinecap="round" fill="none" />
      <circle cx="7.4" cy="8.4" r=".6" fill="#B45309" opacity=".6" />
      <circle cx="16.6" cy="8.4" r=".6" fill="#B45309" opacity=".6" />
      <circle cx="7.4" cy="15.6" r=".6" fill="#B45309" opacity=".6" />
      <circle cx="16.6" cy="15.6" r=".6" fill="#B45309" opacity=".6" />
    </>
  ),
  "greedy gremlin": () => (
    <>
      <path d="M2.5 9.2l4.8 1.5-2.6 3.5-2.2-5zM21.5 9.2l-4.8 1.5 2.6 3.5 2.2-5z" fill="#A855F7" />
      <circle cx="12" cy="13" r="6.4" fill="#9333EA" />
      <circle cx="9.6" cy="12" r="1.4" fill="#FEF08A" />
      <circle cx="14.4" cy="12" r="1.4" fill="#FEF08A" />
      <circle cx="9.6" cy="12" r=".7" fill="#1E1B4B" />
      <circle cx="14.4" cy="12" r=".7" fill="#1E1B4B" />
      <path d="M9.2 15.6c1.1 1 4.5 1 5.6 0" stroke="#1E1B4B" strokeWidth="1.1" strokeLinecap="round" fill="none" />
    </>
  ),
  "silly duckling": () => (
    <>
      <circle cx="12" cy="12.5" r="7.2" fill="#FACC15" />
      <path d="M10.4 5.5c.8-1.8 2.4-1.8 3.2 0" stroke="#F59E0B" strokeWidth="1.6" strokeLinecap="round" fill="none" />
      <circle cx="9.2" cy="11.2" r="1.05" fill="#451A03" />
      <circle cx="14.8" cy="11.2" r="1.05" fill="#451A03" />
      <ellipse cx="12" cy="14.2" rx="2.6" ry="1.5" fill="#F97316" />
      <circle cx="7.4" cy="13.4" r="1" fill="#FB7185" opacity=".55" />
      <circle cx="16.6" cy="13.4" r="1" fill="#FB7185" opacity=".55" />
    </>
  ),
  "juicy burger": () => (
    <>
      <path d="M3.8 10.6C3.8 7 7.4 4.6 12 4.6s8.2 2.4 8.2 6c0 .7-.5 1.2-1.2 1.2H5c-.7 0-1.2-.5-1.2-1.2z" fill="#F59E0B" />
      <circle cx="8.6" cy="7.8" r=".65" fill="#FEF3C7" />
      <circle cx="12.5" cy="7" r=".65" fill="#FEF3C7" />
      <circle cx="15.8" cy="8" r=".65" fill="#FEF3C7" />
      <rect x="3.5" y="11.8" width="17" height="1.7" rx=".85" fill="#22C55E" />
      <rect x="3.8" y="13.5" width="16.4" height="2.6" rx="1.2" fill="#78350F" />
      <path d="M6.2 13.5h5.2l-2.1 2.5-3.1-2.5z" fill="#FACC15" />
      <rect x="4" y="16.5" width="16" height="3" rx="1.5" fill="#E68A1E" />
    </>
  ),
  "choco brownie": () => (
    <>
      <path d="M4 11.5l8-4.5 8 4.5-8 4.5-8-4.5z" fill="#78350F" />
      <path d="M4 11.5l8 4.5v4.5l-8-4.5v-4.5z" fill="#451A03" />
      <path d="M20 11.5l-8 4.5v4.5l8-4.5v-4.5z" fill="#5C2D12" />
      <path d="M7.5 10.6c2.5-1.2 6.5-1.2 9 0" stroke="#92400E" strokeWidth="1" strokeLinecap="round" fill="none" />
      <circle cx="10.2" cy="11.2" r=".7" fill="#3B1A0E" />
      <circle cx="13.8" cy="12" r=".7" fill="#3B1A0E" />
    </>
  ),
  "rocket koshari": () => (
    <>
      {/* Classic bowl of Koshari with rocket spark */}
      <path d="M4 13h16c0 4.5-3.4 7.5-8 7.5S4 17.5 4 13z" fill="#7C3AED" />
      <ellipse cx="12" cy="12.6" rx="7.6" ry="3" fill="#FDE68A" />
      <path d="M6.5 12c2.2-2.2 8.8-2.2 11 0" fill="#EF4444" />
      <path d="M8.4 10.2l1.6-1.2M12.2 9.4l2.2.8M15 11l1.4-.6" stroke="#92400E" strokeWidth="1.2" strokeLinecap="round" />
      <path d="M12 3.2c1.2 1.8 1.5 3.6 0 4.8-1.5-1.2-1.2-3 0-4.8z" fill="#FB923C" />
    </>
  ),
  "lucky cookie": () => (
    <>
      <circle cx="12" cy="12" r="8.2" fill="#D97706" />
      <circle cx="11.8" cy="11.8" r="7.2" fill="#F59E0B" />
      <circle cx="8.6" cy="9.2" r="1.3" fill="#451A03" />
      <circle cx="15" cy="9.6" r="1.2" fill="#451A03" />
      <circle cx="11.4" cy="13.2" r="1.4" fill="#451A03" />
      <circle cx="15.2" cy="15.2" r="1.1" fill="#451A03" />
      <circle cx="8.4" cy="15.6" r="1" fill="#451A03" />
    </>
  ),
  "funky meatball": () => (
    <>
      <circle cx="12" cy="12" r="7.8" fill="#78350F" />
      <circle cx="11.6" cy="11.4" r="6.8" fill="#92400E" />
      <path d="M7.2 8.8c1.4-1.8 3.6-2.8 6-2.4" stroke="#FCD34D" strokeWidth="1.2" strokeLinecap="round" opacity=".35" />
      <circle cx="9.6" cy="11.5" r=".9" fill="#FEF3C7" />
      <circle cx="14.4" cy="11.5" r=".9" fill="#FEF3C7" />
      <path d="M10.4 14.3c.9.7 2.3.7 3.2 0" stroke="#FEF3C7" strokeWidth="1" strokeLinecap="round" fill="none" />
      <circle cx="18.2" cy="6.2" r="1.4" fill="#EF4444" />
    </>
  ),
  "zesty lemon": () => (
    <>
      <path d="M5.5 16.5C3.5 14 4.8 8.8 8.8 6s8.2-2.6 9.8-.2c1.6 2.4.3 7.6-3.7 10.4s-7.4 2.8-9.4.3z" fill="#FACC15" />
      <path d="M8.6 8.8c2-1.8 4.4-2.6 6.8-2.2" stroke="#FEF9C3" strokeWidth="1.4" strokeLinecap="round" opacity=".85" />
      <path d="M17.2 6.8c1.8-1 3.4-.6 4 .6-1.4 1.2-2.8 1-4-.6z" fill="#22C55E" />
    </>
  ),
  "wacky noodle": () => (
    <>
      <path d="M4.2 12.6h15.6c0 4.6-3.5 7.8-7.8 7.8s-7.8-3.2-7.8-7.8z" fill="#F43F5E" />
      <path d="M7.5 12c0-2.8 1.8-2.8 1.8-5.4M12 12c0-2.8 1.8-2.8 1.8-5.4M16.2 12c0-2.6-1.4-2.6-1.4-5.2" stroke="#FDE68A" strokeWidth="1.6" strokeLinecap="round" fill="none" />
      <path d="M6.2 15.2h11.6" stroke="#FDA4AF" strokeWidth="1" strokeLinecap="round" opacity=".7" />
    </>
  ),
  "fizzy soda": () => (
    <>
      <path d="M13 3l2.2-1.2" stroke="#F472B6" strokeWidth="1.6" strokeLinecap="round" />
      <path d="M12.2 7.2L13 3" stroke="#F472B6" strokeWidth="1.6" strokeLinecap="round" />
      <path d="M6.5 7.5h11l-1.4 12.8H7.9L6.5 7.5z" fill="#38BDF8" />
      <path d="M7.6 10.6h8.8l-.8 8.2H8.4l-.8-8.2z" fill="#0EA5E9" opacity=".6" />
      <rect x="5.8" y="6.2" width="12.4" height="2" rx="1" fill="#F8FAFC" />
      <circle cx="10.2" cy="13.5" r=".9" fill="#E0F2FE" />
      <circle cx="13.6" cy="15.8" r=".75" fill="#E0F2FE" />
      <circle cx="12.2" cy="11.8" r=".6" fill="#FFFFFF" />
    </>
  ),
  "sparkly churro": () => (
    <>
      <g transform="rotate(-35 12 12)">
        <rect x="9.5" y="2.8" width="5" height="18.4" rx="2.5" fill="#D97706" />
        <path d="M10.8 4.8v14.4M13.2 4.8v14.4" stroke="#FDE68A" strokeWidth=".9" strokeLinecap="round" opacity=".65" />
      </g>
      <path d="M18.2 4.5l.6 1.5 1.5.6-1.5.6-.6 1.5-.6-1.5-1.5-.6 1.5-.6.6-1.5z" fill="#FDE047" />
      <circle cx="6.2" cy="17.8" r="1" fill="#FDE047" />
    </>
  ),
  "sneaky panda": () => (
    <>
      <circle cx="6.8" cy="7.2" r="2.8" fill="#1E293B" />
      <circle cx="17.2" cy="7.2" r="2.8" fill="#1E293B" />
      <circle cx="12" cy="13" r="7.2" fill="#F8FAFC" />
      <ellipse cx="9" cy="12.4" rx="2.1" ry="1.6" fill="#1E293B" transform="rotate(-18 9 12.4)" />
      <ellipse cx="15" cy="12.4" rx="2.1" ry="1.6" fill="#1E293B" transform="rotate(18 15 12.4)" />
      <circle cx="9.2" cy="12.3" r=".7" fill="#FFFFFF" />
      <circle cx="14.8" cy="12.3" r=".7" fill="#FFFFFF" />
      <ellipse cx="12" cy="15.2" rx="1.2" ry=".85" fill="#1E293B" />
    </>
  ),
  "lazy koala": () => (
    <>
      <circle cx="6.2" cy="9.8" r="3.4" fill="#94A3B8" />
      <circle cx="17.8" cy="9.8" r="3.4" fill="#94A3B8" />
      <circle cx="6.2" cy="9.8" r="1.6" fill="#E2E8F0" />
      <circle cx="17.8" cy="9.8" r="1.6" fill="#E2E8F0" />
      <circle cx="12" cy="13" r="6.8" fill="#94A3B8" />
      <ellipse cx="12" cy="13.8" rx="1.8" ry="2.5" fill="#334155" />
      <path d="M8.3 12.2c.5.5 1.5.5 2 0M13.7 12.2c.5.5 1.5.5 2 0" stroke="#1E293B" strokeWidth="1.1" strokeLinecap="round" fill="none" />
    </>
  ),
  "dramatic molokhia": () => (
    <>
      {/* Steaming green Egyptian molokhia pot */}
      <path d="M4.2 12.2h15.6c0 4.6-3.4 7.8-7.8 7.8s-7.8-3.2-7.8-7.8z" fill="#64748B" />
      <ellipse cx="12" cy="12" rx="7.2" ry="2.8" fill="#15803D" />
      <ellipse cx="11.6" cy="11.8" rx="5.2" ry="1.6" fill="#22C55E" opacity=".65" />
      <path d="M2.6 13.5h2M19.4 13.5h2" stroke="#94A3B8" strokeWidth="1.6" strokeLinecap="round" />
      <path d="M9.2 8.2c-.6-1.4.6-2.2 0-3.6M13.2 8c-.6-1.4.6-2.2 0-3.6" stroke="#BBF7D0" strokeWidth="1.2" strokeLinecap="round" opacity=".8" fill="none" />
    </>
  ),
  "turbo hawawshi": () => (
    <>
      {/* Folded golden crispy Egyptian hawawshi pita */}
      <path d="M3.5 15.2C3.5 9.2 7.4 5.6 12 5.6s8.5 3.6 8.5 9.6c0 1.4-1 2.4-2.4 2.4H5.9c-1.4 0-2.4-1-2.4-2.4z" fill="#D97706" />
      <path d="M5.4 14.5C5.4 10.2 8.3 7.5 12 7.5s6.6 2.7 6.6 7" fill="#F59E0B" />
      <circle cx="9.2" cy="11" r=".7" fill="#FEF3C7" />
      <circle cx="12.2" cy="9.6" r=".7" fill="#FEF3C7" />
      <circle cx="15.2" cy="11.2" r=".7" fill="#FEF3C7" />
      <path d="M4.2 15.6c2.6 1.4 13 1.4 15.6 0" stroke="#78350F" strokeWidth="2.1" strokeLinecap="round" fill="none" />
      <path d="M2 10.5h2.4M1.5 13.5h2" stroke="#FDE047" strokeWidth="1.2" strokeLinecap="round" />
    </>
  ),
  "fancy taameya": () => (
    <>
      <circle cx="12" cy="12.5" r="7.8" fill="#65A30D" />
      <circle cx="11.8" cy="12.2" r="6.8" fill="#84CC16" />
      <circle cx="12" cy="12.2" r="4.8" fill="#4D7C0F" opacity=".3" />
      <circle cx="9" cy="10.2" r=".7" fill="#FEF3C7" />
      <circle cx="14.5" cy="9.8" r=".7" fill="#FEF3C7" />
      <circle cx="15.2" cy="14.2" r=".7" fill="#FEF3C7" />
      <circle cx="9.2" cy="14.6" r=".7" fill="#FEF3C7" />
      <circle cx="12" cy="12.5" r=".75" fill="#FEF3C7" />
      {/* Tiny fancy crown */}
      <path d="M8.8 5.2l1.2-2.2 2 1.6 2-1.6 1.2 2.2H8.8z" fill="#FACC15" />
    </>
  ),
  "cosmic fattah": () => (
    <>
      <path d="M3.8 12.6h16.4c0 4.6-3.6 7.8-8.2 7.8s-8.2-3.2-8.2-7.8z" fill="#E2E8F0" />
      <ellipse cx="12" cy="12.4" rx="7.6" ry="2.8" fill="#FEF9C3" />
      <path d="M6.8 12c2.2-1.8 8.2-1.8 10.4 0" fill="#DC2626" />
      <rect x="9.8" y="9.2" width="4.4" height="2.8" rx="1" fill="#78350F" />
      <circle cx="18.6" cy="5.4" r="1.1" fill="#C4B5FD" />
      <path d="M5.2 4.6l.5 1.2 1.2.5-1.2.5-.5 1.2-.5-1.2-1.2-.5 1.2-.5.5-1.2z" fill="#FDE047" />
    </>
  ),
  "speedy foul": () => (
    <>
      <path d="M4.2 13h15.6c0 4.2-3.4 7.4-7.8 7.4S4.2 17.2 4.2 13z" fill="#B45309" />
      <ellipse cx="12" cy="12.6" rx="7.4" ry="2.8" fill="#78350F" />
      <ellipse cx="10.4" cy="12.4" rx="2.6" ry="1.1" fill="#FACC15" opacity=".7" />
      <circle cx="14.5" cy="12.2" r="1.1" fill="#22C55E" />
      <circle cx="13.2" cy="11.2" r=".9" fill="#EF4444" />
      <path d="M2.2 8.2h2.8M1.6 10.8h2.2" stroke="#FDE047" strokeWidth="1.2" strokeLinecap="round" />
    </>
  ),
  "chilled mahalabia": () => (
    <>
      <path d="M5.5 11.2h13l-1.8 8.2H7.3l-1.8-8.2z" fill="#E0F2FE" opacity=".9" />
      <ellipse cx="12" cy="11" rx="6.5" ry="2.4" fill="#FFFFFF" />
      <circle cx="10.4" cy="10.8" r="1" fill="#22C55E" />
      <circle cx="13" cy="10.6" r=".85" fill="#4ADE80" />
      <circle cx="12" cy="11.7" r=".75" fill="#F43F5E" />
      <path d="M12 3.8v3.2M10.6 4.8l2.8 1.2M13.4 4.8l-2.8 1.2" stroke="#7DD3FC" strokeWidth="1" strokeLinecap="round" />
    </>
  ),
  "royal basbousa": () => (
    <>
      <path d="M3.8 12l8.2-4.8 8.2 4.8-8.2 4.8L3.8 12z" fill="#FBBF24" />
      <path d="M3.8 12l8.2 4.8v3.6l-8.2-4.8V12z" fill="#D97706" />
      <path d="M20.2 12L12 16.8v3.6l8.2-4.8V12z" fill="#B45309" />
      <ellipse cx="12" cy="11.6" rx="2.1" ry="1.3" fill="#FEF3C7" />
      <ellipse cx="12" cy="11.6" rx="1.2" ry=".75" fill="#D97706" />
    </>
  ),
  "secret macaron": () => (
    <>
      <path d="M4.2 10.6C4.2 7.4 7.7 5.6 12 5.6s7.8 1.8 7.8 5c0 .7-.5 1.2-1.2 1.2H5.4c-.7 0-1.2-.5-1.2-1.2z" fill="#F472B6" />
      <rect x="4.8" y="11.8" width="14.4" height="2.4" rx="1.2" fill="#FEF3C7" />
      <path d="M4.2 15.2c0 3 3.5 4.8 7.8 4.8s7.8-1.8 7.8-4.8c0-.7-.5-1.2-1.2-1.2H5.4c-.7 0-1.2.5-1.2 1.2z" fill="#EC4899" />
      <path d="M7.2 8.2c1.4-1 3.4-1.4 5.4-1.2" stroke="#FBCFE8" strokeWidth="1.2" strokeLinecap="round" opacity=".8" />
    </>
  ),
  "ninja ramen": () => (
    <>
      <path d="M3.6 12.6h16.8c0 4.6-3.6 7.8-8.4 7.8s-8.4-3.2-8.4-7.8z" fill="#1E1B4B" />
      <ellipse cx="12" cy="12.2" rx="8" ry="2.6" fill="#F59E0B" />
      <circle cx="9.6" cy="11.8" r="1.8" fill="#FEF9C3" />
      <circle cx="9.6" cy="11.8" r=".9" fill="#F59E0B" />
      <path d="M14 11.4c1.6-1 3-.6 3.6.4" stroke="#FDE68A" strokeWidth="1.2" strokeLinecap="round" fill="none" />
      <path d="M13.2 10.6l7-6.2M15.4 11.2l5.8-4.6" stroke="#F43F5E" strokeWidth="1.4" strokeLinecap="round" />
    </>
  ),
  "sizzling fajita": () => (
    <>
      <ellipse cx="12" cy="15.2" rx="8.2" ry="4.4" fill="#334155" />
      <path d="M19.8 15.2h2.4" stroke="#1E293B" strokeWidth="2.4" strokeLinecap="round" />
      <ellipse cx="12" cy="14.2" rx="6.6" ry="3.2" fill="#92400E" />
      <path d="M7.8 13.8l3.2 1.2M12.2 12.8l3.8 1.8" stroke="#EF4444" strokeWidth="1.5" strokeLinecap="round" />
      <path d="M9.6 15.2l3.4-.8M11.2 13l1.6 1.8" stroke="#22C55E" strokeWidth="1.4" strokeLinecap="round" />
      <path d="M9.5 9.2c-.5-1.2.5-2 0-3.2M13.5 8.8c-.5-1.2.5-2 0-3.2" stroke="#FDBA74" strokeWidth="1.2" strokeLinecap="round" fill="none" />
    </>
  ),
  "moody espresso": () => (
    <>
      <path d="M17.2 10.8h1.8a2.2 2.2 0 0 1 0 4.4h-2" stroke="#E2E8F0" strokeWidth="1.7" strokeLinecap="round" fill="none" />
      <path d="M5.2 9.4h12v5.4a5.6 5.6 0 0 1-5.6 5.6h-.8a5.6 5.6 0 0 1-5.6-5.6V9.4z" fill="#F8FAFC" />
      <ellipse cx="11.2" cy="9.4" rx="5.8" ry="1.8" fill="#451A03" />
      <path d="M8.8 6.8c-.5-1 .5-1.8 0-2.8M12.4 6.6c-.5-1 .5-1.8 0-2.8" stroke="#CBD5E1" strokeWidth="1.2" strokeLinecap="round" fill="none" opacity=".8" />
    </>
  ),
  "velvet tiramisu": () => (
    <>
      <rect x="4.5" y="13.5" width="15" height="6.2" rx="1.6" fill="#5C2D12" />
      <rect x="4.5" y="10.4" width="15" height="3.6" rx=".8" fill="#FEF3C7" />
      <rect x="4.5" y="7.4" width="15" height="3.4" rx="1.4" fill="#92400E" />
      <path d="M6 7.4h12" stroke="#451A03" strokeWidth="1.8" strokeLinecap="round" />
      <circle cx="9.2" cy="6.2" r="1.4" fill="#FFFBEB" />
      <circle cx="14.8" cy="6.2" r="1.4" fill="#FFFBEB" />
    </>
  ),
  "tiny cupcake": () => (
    <>
      <path d="M6.8 13.2h10.4l-1.4 7H8.2l-1.4-7z" fill="#F59E0B" />
      <path d="M9.4 13.2l.4 7M14.6 13.2l-.4 7" stroke="#D97706" strokeWidth="1.1" />
      <path d="M5.4 12.8c0-2.6 2.8-4 6.6-4s6.6 1.4 6.6 4c0 .8-.6 1.2-1.4 1.2H6.8c-.8 0-1.4-.4-1.4-1.2z" fill="#F472B6" />
      <path d="M8 9.2c0-2 1.8-3.4 4-3.4s4 1.4 4 3.4" fill="#FBCFE8" />
      <circle cx="12" cy="5.2" r="1.9" fill="#EF4444" />
    </>
  ),
  "wobbly jelly": () => (
    <>
      <ellipse cx="12" cy="19.2" rx="8.4" ry="2" fill="#E2E8F0" opacity=".8" />
      <path d="M5.4 18.6c0-6 2.6-12 6.6-12s6.6 6 6.6 12H5.4z" fill="#FB7185" />
      <path d="M8.6 11.4c.5-2.1 1.6-3.3 3-3.4" stroke="#FFE4E6" strokeWidth="1.5" strokeLinecap="round" opacity=".85" fill="none" />
      <circle cx="10" cy="14.5" r=".85" fill="#4C0519" />
      <circle cx="14" cy="14.5" r=".85" fill="#4C0519" />
      <path d="M10.8 16.2c.6.45 1.8.45 2.4 0" stroke="#4C0519" strokeWidth=".9" strokeLinecap="round" fill="none" />
    </>
  ),
};

export function hasRoomNameEmoji(name: string | null | undefined): boolean {
  if (!name) return false;
  return Object.prototype.hasOwnProperty.call(EMOJI_RENDERERS, name.trim().toLowerCase());
}

/**
 * Custom glossy SVG emoji matching Epilod Party's built-in funny default room names.
 * Returns null if the name is a custom user-chosen room name.
 */
export const RoomNameEmoji = memo(function RoomNameEmoji({
  name,
  size = 18,
  className = "",
}: RoomNameEmojiProps) {
  if (!name) return null;
  const renderer = EMOJI_RENDERERS[name.trim().toLowerCase()];
  if (!renderer) return null;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      {renderer()}
    </svg>
  );
});
