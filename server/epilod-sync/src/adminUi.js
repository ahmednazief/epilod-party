export function renderAdminDashboardHtml() {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
  <meta name="theme-color" content="#060608" />
  <meta name="apple-mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
  <meta name="mobile-web-app-capable" content="yes" />
  <title>Epilod Party — Admin</title>
  <link rel="icon" type="image/png" href="/images/app-icon.png" />
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Outfit:wght@500;600;700&display=swap" rel="stylesheet" />
  <link rel="stylesheet" href="/admin/styles.css" />
</head>
<body class="ep-amethyst-canvas">
  <div class="ep-ambient-layer" aria-hidden="true">
    <div class="ep-ambient-orb ep-ambient-orb-purple"></div>
    <div class="ep-ambient-orb ep-ambient-orb-silver"></div>
  </div>

  <div id="app" class="ep-app-root">
    <div class="ep-boot-shell" aria-busy="true" aria-label="Loading dashboard">
      <div class="ep-boot-topbar">
        <div class="ep-boot-brand">
          <div class="ep-skeleton ep-boot-logo"></div>
          <div class="ep-skeleton ep-boot-wordmark"></div>
        </div>
        <div class="ep-skeleton ep-boot-nav"></div>
        <div class="ep-skeleton ep-boot-user"></div>
      </div>
      <div class="ep-boot-main">
        <div class="ep-boot-head">
          <div class="ep-boot-head-copy">
            <div class="ep-skeleton ep-boot-title"></div>
            <div class="ep-skeleton ep-boot-subtitle"></div>
          </div>
          <div class="ep-skeleton ep-boot-action"></div>
        </div>
        <div class="ep-metrics-grid ep-metrics-4">
          <div class="ep-skeleton ep-boot-kpi"></div>
          <div class="ep-skeleton ep-boot-kpi"></div>
          <div class="ep-skeleton ep-boot-kpi"></div>
          <div class="ep-skeleton ep-boot-kpi"></div>
        </div>
        <div class="ep-skeleton ep-boot-panel"></div>
      </div>
    </div>
  </div>

  <div id="toast-stack" class="ep-toast-stack" aria-live="polite"></div>
  <div id="chart-tooltip" class="ep-chart-tooltip" hidden></div>
  <script src="/admin/app.js"></script>
</body>
</html>`;
}

export function renderAdminDashboardCss() {
  return `/* Epilod Party — Full-Bleed Smoked-Obsidian & Liquid Glass Web Console */
:root {
  --color-canvas: #060608;
  --color-chrome: #0C0C10;
  --color-raised: #14141A;
  --color-hover: #1E1E26;
  --color-hairline: rgba(255, 255, 255, 0.08);
  --color-primary: #F4F4F6;
  --color-secondary: #A1A1AA;
  --color-muted: #71717A;
  --color-accent: #7C3AED;
  --color-accent-hover: #8B5CF6;
  --color-accent-soft: #C4B5FD;
  --color-accent-bright: #A78BFA;
  --color-emerald: #34D399;
  --color-sky: #38BDF8;
  --color-teal: #2DD4BF;
  --color-ok: #4ADE80;
  --color-warn: #FBBF24;
  --color-bad: #F87171;
  --font-sans: "Inter", "Segoe UI Variable Display", system-ui, -apple-system, sans-serif;
  --font-display: "Outfit", "Inter", system-ui, sans-serif;
  --font-mono: "Cascadia Mono", "Consolas", ui-monospace, SFMono-Regular, Menlo, monospace;
  --spring-fluid: cubic-bezier(0.22, 1.24, 0.36, 1);
  --spring-soft: cubic-bezier(0.16, 1, 0.3, 1);
  --ease-glass: cubic-bezier(0.22, 1, 0.36, 1);
}

*, *::before, *::after {
  box-sizing: border-box;
}

html, body {
  margin: 0;
  padding: 0;
  min-height: 100%;
  background-color: var(--color-canvas);
  color: var(--color-primary);
  font-family: var(--font-sans);
  font-size: 13.5px;
  -webkit-font-smoothing: antialiased;
  overflow-x: hidden;
  color-scheme: dark;
}

::selection {
  background-color: rgba(139, 92, 246, 0.38);
  color: #ffffff;
}

*::-webkit-scrollbar {
  width: 7px;
  height: 7px;
}
*::-webkit-scrollbar-track {
  background: transparent;
}
*::-webkit-scrollbar-thumb {
  background-color: rgba(255, 255, 255, 0.12);
  background-image: linear-gradient(180deg, rgba(255, 255, 255, 0.24), rgba(196, 181, 253, 0.15));
  border-radius: 9999px;
}
*::-webkit-scrollbar-thumb:hover {
  background-color: rgba(196, 181, 253, 0.28);
}

.num {
  font-family: var(--font-sans);
  font-variant-numeric: tabular-nums lining-nums;
  font-feature-settings: "tnum" 1, "lnum" 1, "calt" 1;
}

.mono {
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
}

/* Epilod Ambient Canvas */
.ep-amethyst-canvas {
  background-color: #060608;
  background-image:
    radial-gradient(70% 45% at 50% 0%, rgba(124, 58, 237, 0.05) 0%, rgba(255, 255, 255, 0) 70%),
    radial-gradient(50% 45% at 50% 100%, rgba(124, 58, 237, 0.035) 0%, rgba(124, 58, 237, 0) 72%);
}

.ep-ambient-layer {
  position: fixed;
  inset: 0;
  pointer-events: none;
  z-index: 0;
  overflow: hidden;
}

.ep-ambient-orb {
  position: absolute;
  border-radius: 9999px;
  will-change: transform;
}

.ep-ambient-orb-purple {
  width: 620px;
  height: 620px;
  top: -120px;
  left: 12%;
  background: radial-gradient(
    circle at 42% 38%,
    rgba(139, 92, 246, 0.18) 0%,
    rgba(124, 58, 237, 0.06) 44%,
    rgba(124, 58, 237, 0) 74%
  );
  filter: blur(50px);
  animation: epOrbFloatA 24s ease-in-out infinite alternate;
}

.ep-ambient-orb-silver {
  width: 540px;
  height: 540px;
  bottom: -140px;
  right: 10%;
  background: radial-gradient(
    circle at 58% 55%,
    rgba(228, 228, 236, 0.13) 0%,
    rgba(161, 161, 170, 0.05) 46%,
    rgba(161, 161, 170, 0) 74%
  );
  filter: blur(52px);
  animation: epOrbFloatB 28s ease-in-out infinite alternate;
}

@keyframes epOrbFloatA {
  0% { transform: translate3d(0, 0, 0) scale(1); }
  100% { transform: translate3d(44px, 28px, 0) scale(1.06); }
}

@keyframes epOrbFloatB {
  0% { transform: translate3d(0, 0, 0) scale(1); }
  100% { transform: translate3d(-40px, -26px, 0) scale(1.05); }
}

/* Surfaces */
.ep-glass-sheet {
  position: relative;
  isolation: isolate;
  background: linear-gradient(
    168deg,
    rgba(255, 255, 255, 0.055) 0%,
    rgba(18, 18, 24, 0.86) 38%,
    rgba(11, 11, 16, 0.94) 100%
  );
  background-clip: padding-box;
  border: 1px solid rgba(255, 255, 255, 0.10);
  -webkit-backdrop-filter: blur(28px) saturate(125%);
  backdrop-filter: blur(28px) saturate(125%);
  box-shadow: 0 24px 64px -18px rgba(0, 0, 0, 0.85);
}

.ep-glass-well {
  position: relative;
  background: #111118;
  border: 0;
  border-radius: 16px;
  -webkit-backdrop-filter: blur(16px);
  backdrop-filter: blur(16px);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.07),
    0 14px 34px -22px rgba(0, 0, 0, 0.75);
}

/* Proportioned Action Buttons */
.ep-btn-glass {
  height: 35px;
  padding: 0 13px;
  border-radius: 10px;
  border: 1px solid rgba(255, 255, 255, 0.07);
  background: rgba(255, 255, 255, 0.042);
  color: #E4E4E7;
  font-family: var(--font-sans);
  font-size: 12.5px;
  font-weight: 500;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  box-shadow: none;
  transition: transform 135ms var(--ease-glass), background-color 160ms ease, border-color 160ms ease, color 160ms ease;
}

.ep-btn-glass:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.08);
  border-color: rgba(255, 255, 255, 0.12);
  color: #ffffff;
}

.ep-btn-primary {
  height: 36px;
  padding: 0 15px;
  border-radius: 10px;
  background: #7C3AED;
  border: 0;
  color: #ffffff;
  font-family: var(--font-sans);
  font-size: 12.5px;
  font-weight: 500;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.16),
    0 4px 14px -4px rgba(124, 58, 237, 0.45);
  transition: transform 135ms var(--ease-glass), background-color 160ms ease, box-shadow 160ms ease;
}

.ep-btn-primary:hover:not(:disabled) {
  background: #8B5CF6;
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.22),
    0 6px 18px -4px rgba(139, 92, 246, 0.55);
}

.ep-btn-solid {
  height: 36px;
  padding: 0 15px;
  border-radius: 10px;
  border: 0;
  background: rgba(167, 139, 250, 0.16);
  color: #DDD6FE;
  font-family: var(--font-sans);
  font-size: 12.5px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  white-space: nowrap;
  cursor: pointer;
  box-shadow: inset 0 1px 0 rgba(221, 214, 254, 0.14);
  transition: transform 135ms var(--ease-glass), background-color 160ms ease, color 160ms ease, opacity 160ms ease;
}

.ep-btn-solid:hover:not(:disabled) {
  background: rgba(167, 139, 250, 0.25);
  color: #FFFFFF;
}

.ep-btn-solid:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.ep-btn-solid.ep-btn-sm {
  height: 32px;
  padding: 0 12px;
  font-size: 12px;
}

.ep-btn-ghost-danger {
  height: 31px;
  padding: 0 12px;
  border-radius: 9px;
  border: 0;
  background: rgba(248, 113, 113, 0.10);
  color: #FCA5A5;
  font-family: var(--font-sans);
  font-size: 12px;
  font-weight: 500;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  transition: background-color 160ms ease, color 160ms ease, transform 135ms var(--ease-glass);
}

.ep-btn-ghost-danger:hover:not(:disabled) {
  background: rgba(248, 113, 113, 0.18);
  color: #FEE2E2;
}

.ep-btn-ghost-danger.is-confirm {
  background: rgba(248, 113, 113, 0.28);
  color: #FFFFFF;
}

.ep-btn-text {
  background: transparent;
  border: 0;
  color: var(--color-accent-soft);
  font-family: var(--font-sans);
  font-size: 12.5px;
  font-weight: 500;
  padding: 6px 10px;
  border-radius: 8px;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  cursor: pointer;
  transition: background-color 160ms ease, color 160ms ease;
}

.ep-btn-text:hover {
  background: rgba(255, 255, 255, 0.06);
  color: #ffffff;
}

.ep-press {
  cursor: pointer;
}
.ep-press:active:not(:disabled) {
  transform: scale(0.96);
  transition-duration: 70ms;
}
.ep-press:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.ep-glass-input {
  width: 100%;
  height: 38px;
  background: rgba(9, 9, 13, 0.75);
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 10px;
  color: var(--color-primary);
  font-family: var(--font-sans);
  font-size: 13px;
  padding: 0 13px;
  outline: none;
  transition: border-color 180ms ease, box-shadow 180ms ease, background-color 180ms ease;
}
.ep-glass-input:focus {
  border-color: rgba(167, 139, 250, 0.50);
  background: rgba(12, 12, 18, 0.94);
  box-shadow: 0 0 0 3px rgba(124, 58, 237, 0.14);
}
.ep-glass-input::placeholder {
  color: var(--color-muted);
}

@keyframes epPopIn {
  0% { opacity: 0; transform: translateY(8px) scale(0.985); }
  100% { opacity: 1; transform: translateY(0) scale(1); }
}

@keyframes epTabIn {
  0% { opacity: 0; transform: translateY(5px); }
  100% { opacity: 1; transform: translateY(0); }
}

@keyframes epSpin {
  to { transform: rotate(360deg); }
}

@keyframes epShimmer {
  0% { background-position: -200% 0; }
  100% { background-position: 200% 0; }
}

.anim-pop-in {
  animation: epPopIn 0.32s var(--spring-soft) both;
}

.anim-tab-in {
  animation: epTabIn 0.24s var(--spring-soft) both;
}

/* App Shell */
.ep-app-root {
  position: relative;
  z-index: 1;
  min-height: 100vh;
  display: flex;
  flex-direction: column;
}

.ep-boot-shell {
  width: 100%;
  min-height: 100dvh;
  display: flex;
  flex-direction: column;
}

.ep-boot-topbar {
  height: 64px;
  max-width: 1320px;
  width: 100%;
  margin: 0 auto;
  padding: 0 28px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}

.ep-boot-brand {
  display: flex;
  align-items: center;
  gap: 10px;
}

.ep-boot-logo {
  width: 28px;
  height: 28px;
  border-radius: 8px;
}

.ep-boot-wordmark {
  width: 104px;
  height: 16px;
  border-radius: 6px;
}

.ep-boot-nav {
  width: 420px;
  height: 36px;
  border-radius: 999px;
}

.ep-boot-user {
  width: 96px;
  height: 34px;
  border-radius: 999px;
}

.ep-boot-main {
  max-width: 1320px;
  width: 100%;
  margin: 0 auto;
  padding: 28px 28px 64px;
  display: flex;
  flex-direction: column;
  gap: 22px;
}

.ep-boot-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
}

.ep-boot-head-copy {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ep-boot-title {
  width: 168px;
  height: 28px;
  border-radius: 9px;
}

.ep-boot-subtitle {
  width: 260px;
  height: 14px;
  border-radius: 6px;
}

.ep-boot-action {
  width: 170px;
  height: 36px;
  border-radius: 12px;
}

.ep-boot-kpi {
  height: 106px;
  border-radius: 18px;
}

.ep-boot-panel {
  height: 320px;
  border-radius: 20px;
}

.ep-boot-spinner {
  width: 16px;
  height: 16px;
  border-radius: 9999px;
  border: 2px solid rgba(255, 255, 255, 0.16);
  border-top-color: var(--color-accent-soft);
  animation: epSpin 0.8s linear infinite;
}

.ep-brand-img {
  display: block;
  border-radius: 8px;
  object-fit: contain;
  user-select: none;
  flex-shrink: 0;
}

/* Login View */
.ep-login-stage {
  flex: 1;
  display: grid;
  place-items: center;
  padding: 24px;
}

.ep-login-card {
  width: 100%;
  max-width: 380px;
  border-radius: 24px;
  padding: 32px 28px 28px;
}

.ep-login-brand {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  margin-bottom: 24px;
}

.ep-login-brand .ep-brand-img {
  width: 46px;
  height: 46px;
  border-radius: 12px;
  margin-bottom: 12px;
}

.ep-login-title {
  font-family: var(--font-display);
  font-size: 19px;
  font-weight: 600;
  letter-spacing: -0.015em;
  margin: 0;
}

.ep-login-sub {
  font-size: 12.5px;
  color: var(--color-muted);
  margin: 3px 0 0;
}

.ep-form-group {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 14px;
}

.ep-label {
  font-size: 12px;
  font-weight: 500;
  color: var(--color-secondary);
}

.ep-input-wrap {
  position: relative;
  display: flex;
  align-items: center;
}

.ep-input-wrap .ep-glass-input {
  padding-right: 40px;
}

.ep-input-eye {
  position: absolute;
  right: 8px;
  background: transparent;
  border: 0;
  color: var(--color-muted);
  cursor: pointer;
  padding: 5px;
  display: grid;
  place-items: center;
  border-radius: 8px;
}
.ep-input-eye:hover {
  color: var(--color-primary);
}

.ep-alert-box {
  margin-top: 14px;
  padding: 10px 12px;
  border-radius: 12px;
  font-size: 12.5px;
  line-height: 1.4;
  display: flex;
  align-items: flex-start;
  gap: 8px;
}

.ep-alert-bad {
  background: rgba(248, 113, 113, 0.11);
  border: 1px solid rgba(248, 113, 113, 0.30);
  color: #FECACA;
}

.ep-btn-full {
  width: 100%;
  height: 40px;
  font-size: 13.5px;
  margin-top: 18px;
}

/* Sticky Full-Width Top Navigation Bar (Web Layout) */
.ep-web-header {
  position: sticky;
  top: 0;
  z-index: 40;
  width: 100%;
  background: rgba(9, 9, 13, 0.78);
  -webkit-backdrop-filter: blur(24px) saturate(135%);
  backdrop-filter: blur(24px) saturate(135%);
  border-bottom: 1px solid rgba(255, 255, 255, 0.07);
}

.ep-web-header-inner {
  max-width: 1280px;
  margin: 0 auto;
  padding: 0 36px;
  height: 64px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
}

.ep-header-brand {
  display: flex;
  align-items: center;
  gap: 11px;
  flex-shrink: 0;
}

.ep-header-name {
  font-family: var(--font-display);
  font-size: 15px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--color-primary);
}

.ep-header-sep {
  color: rgba(255, 255, 255, 0.18);
  font-size: 14px;
}

.ep-header-scope {
  font-size: 12.5px;
  color: var(--color-muted);
}

.ep-header-live {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  margin-left: 8px;
  padding-left: 14px;
  border-left: 1px solid rgba(255, 255, 255, 0.08);
  font-size: 12px;
  color: var(--color-secondary);
}

.ep-status-dot {
  width: 6px;
  height: 6px;
  border-radius: 9999px;
  flex-shrink: 0;
  background: #52525B;
}

.ep-status-dot.is-live {
  background: var(--color-ok);
  box-shadow: 0 0 8px rgba(74, 222, 128, 0.65);
}

.ep-header-nav-wrap {
  position: fixed;
  left: 50%;
  bottom: 20px;
  transform: translateX(-50%);
  z-index: 50;
  max-width: calc(100vw - 32px);
  display: flex;
  align-items: center;
  justify-content: flex-start;
  overflow-x: auto;
  scrollbar-width: none;
  border-radius: 16px;
  box-shadow: 0 22px 48px -12px rgba(0, 0, 0, 0.82);
}

.ep-header-nav-wrap::-webkit-scrollbar {
  display: none;
}

.ep-header-right {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-shrink: 0;
}

.ep-header-email {
  font-size: 12.5px;
  color: var(--color-secondary);
  max-width: 190px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Segmented Capsule & Clean Sliding Indicator */
.ep-segmented {
  position: relative;
  display: inline-flex;
  align-items: center;
  padding: 3px;
  border-radius: 11px;
  background: rgba(255, 255, 255, 0.035);
  border: 1px solid rgba(255, 255, 255, 0.05);
}

.ep-segmented.ep-segmented-nav {
  height: 54px;
  padding: 6px;
  gap: 2px;
  border-radius: 16px;
  background: rgba(10, 10, 14, 0.90);
  -webkit-backdrop-filter: blur(22px) saturate(140%);
  backdrop-filter: blur(22px) saturate(140%);
  border: 1px solid rgba(255, 255, 255, 0.06);
  box-shadow: none;
  flex-shrink: 0;
}

.ep-segmented-nav .ep-droplet-pill {
  top: 6px;
  bottom: 6px;
  border-radius: 11px;
  background: transparent;
  border: 0;
  box-shadow: none;
  will-change: transform, width;
  transition:
    transform 0.46s cubic-bezier(0.32, 1.24, 0.42, 1),
    width 0.38s cubic-bezier(0.32, 1.24, 0.42, 1);
}

.ep-nav-droplet-inner {
  width: 100%;
  height: 100%;
  border-radius: inherit;
  background: linear-gradient(180deg, rgba(167, 139, 250, 0.16) 0%, rgba(124, 58, 237, 0.06) 100%);
  border: 0;
  box-shadow: inset 0 1px 0 rgba(196, 181, 253, 0.14);
  transition:
    transform 0.22s cubic-bezier(0.32, 1.24, 0.42, 1),
    background 0.2s ease,
    box-shadow 0.2s ease;
}

.ep-segmented-nav .ep-droplet-pill.is-gliding .ep-nav-droplet-inner {
  animation: epDockLiquid 0.42s cubic-bezier(0.22, 1, 0.36, 1);
}

@keyframes epDockLiquid {
  0% { transform: scale(1, 1); }
  38% { transform: scale(1.09, 0.92); }
  72% { transform: scale(0.98, 1.03); }
  100% { transform: scale(1, 1); }
}

.ep-segmented-nav .ep-seg-btn {
  height: 40px;
  padding: 0 15px;
  gap: 8px;
  font-size: 13px;
  border-radius: 11px;
}

.ep-segmented.ep-segmented-sm {
  height: 32px;
  border-radius: 10px;
}

.ep-droplet-pill {
  position: absolute;
  top: 3px;
  bottom: 3px;
  left: 0;
  border-radius: 8.5px;
  background: rgba(255, 255, 255, 0.095);
  border: 0;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.28);
  transition: transform 0.28s var(--spring-fluid), width 0.28s var(--spring-fluid);
  pointer-events: none;
  z-index: 0;
}

.ep-segmented-sm .ep-droplet-pill {
  border-radius: 7.5px;
}

.ep-seg-btn {
  position: relative;
  z-index: 1;
  background: transparent;
  border: 0;
  color: var(--color-secondary);
  font-family: var(--font-sans);
  font-size: 12.5px;
  font-weight: 500;
  padding: 0 13px;
  height: 30px;
  border-radius: 8.5px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  white-space: nowrap;
  transition: color 0.16s ease;
}

.ep-segmented-sm .ep-seg-btn {
  font-size: 12px;
  padding: 0 11px;
  height: 24px;
  border-radius: 7.5px;
}

.ep-seg-btn:hover {
  color: var(--color-primary);
}

.ep-seg-btn.is-active {
  color: #ffffff;
  font-weight: 600;
}

/* Open Website Page Container */
.ep-web-main {
  width: 100%;
  max-width: 1280px;
  margin: 0 auto;
  padding: 38px 36px 124px;
  display: flex;
  flex-direction: column;
  gap: 26px;
}

.ep-page-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 18px;
  flex-wrap: wrap;
}

.ep-page-title {
  font-family: var(--font-display);
  font-size: 26px;
  font-weight: 600;
  letter-spacing: -0.025em;
  line-height: 1.15;
  margin: 0;
  color: var(--color-primary);
}

.ep-page-desc {
  font-size: 13.5px;
  color: var(--color-secondary);
  margin: 5px 0 0;
}

.ep-page-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.ep-page-actions .ep-btn-glass {
  height: 32px;
}

/* Separated Metric Cards Grid */
.ep-metrics-grid {
  display: grid;
  gap: 18px;
}

.ep-metrics-4 {
  grid-template-columns: repeat(4, minmax(0, 1fr));
}

.ep-metrics-3 {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}

.ep-metric-card {
  position: relative;
  overflow: hidden;
  padding: 20px 22px;
  border-radius: 16px;
  background-color: #111118;
  border: 0;
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.08),
    0 12px 30px -22px rgba(0, 0, 0, 0.75);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ep-card-tint-emerald {
  background-image: radial-gradient(90% 95% at 100% 0%, rgba(52, 211, 153, 0.22) 0%, transparent 68%);
}
.ep-card-tint-sky {
  background-image: radial-gradient(90% 95% at 100% 0%, rgba(56, 189, 248, 0.20) 0%, transparent 68%);
}
.ep-card-tint-amethyst {
  background-image: radial-gradient(90% 95% at 100% 0%, rgba(167, 139, 250, 0.24) 0%, transparent 68%);
}
.ep-card-tint-amber {
  background-image: radial-gradient(90% 95% at 100% 0%, rgba(251, 191, 36, 0.20) 0%, transparent 68%);
}
.ep-card-tint-teal {
  background-image: radial-gradient(90% 95% at 100% 0%, rgba(45, 212, 191, 0.20) 0%, transparent 68%);
}
.ep-card-tint-coral {
  background-image: radial-gradient(90% 95% at 100% 0%, rgba(248, 113, 113, 0.22) 0%, transparent 68%);
}

.ep-metric-head {
  display: flex;
  align-items: center;
  gap: 8px;
}

.ep-tone-dot {
  width: 6px;
  height: 6px;
  border-radius: 9999px;
  flex-shrink: 0;
  background: rgba(255, 255, 255, 0.25);
}

.ep-tone-emerald { background: #34D399; box-shadow: 0 0 8px rgba(52, 211, 153, 0.45); }
.ep-tone-sky { background: #38BDF8; box-shadow: 0 0 8px rgba(56, 189, 248, 0.35); }
.ep-tone-amethyst { background: #A78BFA; box-shadow: 0 0 8px rgba(167, 139, 250, 0.40); }
.ep-tone-amber { background: #FBBF24; box-shadow: 0 0 8px rgba(251, 191, 36, 0.35); }
.ep-tone-teal { background: #2DD4BF; box-shadow: 0 0 8px rgba(45, 212, 191, 0.35); }
.ep-tone-coral { background: #F87171; box-shadow: 0 0 8px rgba(248, 113, 113, 0.45); }

.ep-metric-label {
  font-size: 12.5px;
  font-weight: 500;
  color: var(--color-secondary);
}

.ep-metric-value {
  font-family: var(--font-display);
  font-size: 30px;
  font-weight: 600;
  letter-spacing: -0.025em;
  line-height: 1.15;
  color: var(--color-primary);
  margin-top: 2px;
}

.ep-metric-sub {
  font-size: 12px;
  color: var(--color-muted);
  margin-top: 2px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* Panels & Split Grids */
.ep-grid-2 {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 22px;
}

.ep-rollout-stats {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 16px;
  padding-bottom: 0;
  border-bottom: 0;
  margin-bottom: 0;
}

.ep-rollout-stat-label {
  font-size: 12px;
  color: var(--color-muted);
  margin-bottom: 4px;
}

.ep-rollout-stat-val {
  font-family: var(--font-display);
  font-size: 26px;
  font-weight: 600;
  line-height: 1.15;
  color: var(--color-primary);
}

.ep-rollout-stat-sub {
  font-size: 12px;
  color: var(--color-secondary);
  margin-top: 4px;
}

.ep-rollout-bar-track {
  height: 8px;
  border-radius: 9999px;
  background: rgba(255, 255, 255, 0.06);
  overflow: hidden;
  display: flex;
}

.ep-rollout-bar-latest {
  height: 100%;
  background: linear-gradient(90deg, #7C3AED, #A78BFA);
  transition: width 0.55s var(--spring-soft);
}

.ep-rollout-bar-older {
  height: 100%;
  background: rgba(251, 191, 36, 0.55);
  transition: width 0.55s var(--spring-soft);
}

.ep-tag-inline {
  font-size: 11px;
  font-weight: 500;
  padding: 2px 7px;
  border-radius: 6px;
  margin-left: 8px;
}

.ep-tag-latest {
  background: rgba(139, 92, 246, 0.14);
  color: #C4B5FD;
}

.ep-tag-owner {
  background: rgba(167, 139, 250, 0.13);
  color: #C4B5FD;
}

.ep-tag-admin {
  background: rgba(56, 189, 248, 0.12);
  color: #7DD3FC;
}

.ep-panel {
  padding: 22px 26px;
}

.ep-panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  margin-bottom: 18px;
  flex-wrap: wrap;
}

.ep-panel-title {
  font-size: 15px;
  font-weight: 600;
  color: var(--color-primary);
  margin: 0;
}

.ep-panel-desc {
  font-size: 12.5px;
  color: var(--color-muted);
  margin: 3px 0 0;
}

.ep-panel-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-top: 14px;
  margin-top: 8px;
  border-top: 1px solid rgba(255, 255, 255, 0.06);
  font-size: 12px;
  color: var(--color-muted);
}

.ep-chart-box {
  width: 100%;
  display: flex;
  flex-direction: column;
  position: relative;
}

.ep-chart-svg {
  width: 100%;
  height: 250px;
  display: block;
  overflow: visible;
}

.ep-chart-box.is-compact .ep-chart-svg {
  height: 185px;
}

.ep-chart-hero {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 10px;
  padding: 0 2px;
}

.ep-chart-hero-left {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
}

.ep-chart-hero-val {
  font-family: var(--font-display);
  font-size: 24px;
  font-weight: 600;
  letter-spacing: -0.025em;
  color: #FFFFFF;
  line-height: 1.1;
}

.ep-chart-hero-sub {
  font-size: 12.5px;
  color: #8A8A96;
}

.ep-chart-hero-date {
  font-size: 12px;
  font-weight: 500;
  color: #A1A1AA;
  padding: 3px 9px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.06);
  white-space: nowrap;
  flex-shrink: 0;
}

.ep-chart-tooltip {
  position: fixed;
  z-index: 90;
  pointer-events: none;
  padding: 9px 12px;
  border-radius: 12px;
  background: rgba(12, 12, 18, 0.94);
  border: 1px solid rgba(255, 255, 255, 0.14);
  -webkit-backdrop-filter: blur(18px);
  backdrop-filter: blur(18px);
  box-shadow: 0 14px 32px rgba(0, 0, 0, 0.78);
  font-size: 12px;
  min-width: 155px;
}

/* Hairline Key-Value Rows */
.ep-kv-list {
  display: flex;
  flex-direction: column;
}

.ep-kv-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  padding: 12px 0;
  border-bottom: 1px solid rgba(255, 255, 255, 0.055);
  font-size: 13px;
}

.ep-kv-row:first-child {
  padding-top: 2px;
}

.ep-kv-row:last-child {
  border-bottom: 0;
  padding-bottom: 2px;
}

.ep-kv-label {
  color: var(--color-secondary);
}

.ep-kv-val {
  font-weight: 600;
  color: var(--color-primary);
}

/* Tonal Stat Tiles & Rollout Strip */
.ep-stat-tiles {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.ep-stat-tiles-3 {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}

.ep-stat-tile {
  background-color: #181822;
  border: 0;
  border-radius: 14px;
  padding: 14px 16px;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.06);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.ep-stat-tile-label {
  font-size: 12px;
  color: #8A8A96;
  font-weight: 500;
}

.ep-stat-tile-val {
  font-family: var(--font-display);
  font-size: 24px;
  font-weight: 600;
  line-height: 1.15;
  letter-spacing: -0.02em;
  color: #FFFFFF;
}

.ep-stat-tile-val.is-zero {
  color: #63636E;
}

.ep-rollout-strip {
  margin-top: 10px;
  padding: 12px 14px;
  border-radius: 14px;
  background-color: #181822;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.06);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.ep-rollout-strip-left {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.ep-rollout-strip-label {
  font-size: 12.5px;
  font-weight: 500;
  color: #8A8A96;
}

.ep-rollout-strip-meta {
  font-size: 13px;
  font-weight: 600;
  color: #E4E4E7;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* Slim Progress Bars */
.ep-bar-list {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.ep-bar-meta {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  font-size: 13px;
  margin-bottom: 7px;
}

.ep-bar-track {
  height: 7px;
  border-radius: 9999px;
  background: rgba(255, 255, 255, 0.06);
  overflow: hidden;
}

.ep-bar-fill {
  height: 100%;
  border-radius: 9999px;
  background: linear-gradient(90deg, #7C3AED, #A78BFA);
  transition: width 0.55s var(--spring-soft);
}
.ep-fill-sky { background: linear-gradient(90deg, #0284C7, #38BDF8); }
.ep-fill-emerald { background: linear-gradient(90deg, #059669, #34D399); }
.ep-fill-teal { background: linear-gradient(90deg, #0D9488, #2DD4BF); }
.ep-fill-amber { background: linear-gradient(90deg, #D97706, #FBBF24); }

/* Tables */
.ep-table-wrap {
  width: 100%;
  overflow-x: auto;
}

.ep-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
}

.ep-table th {
  text-align: left;
  padding: 10px 12px;
  font-size: 11.5px;
  font-weight: 500;
  color: var(--color-muted);
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
}

.ep-table td {
  padding: 12px 12px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.05);
  color: var(--color-primary);
  vertical-align: middle;
}

.ep-table tr:last-child td {
  border-bottom: 0;
}

.ep-table tbody tr:hover td {
  background: rgba(255, 255, 255, 0.02);
}

.ep-table tbody tr.ep-row-clickable {
  cursor: pointer;
}

.ep-detail-pre {
  margin: 4px 0 6px;
  padding: 14px 16px;
  border-radius: 12px;
  background: rgba(6, 6, 10, 0.72);
  border: 1px solid rgba(255, 255, 255, 0.07);
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--color-secondary);
  overflow-x: auto;
  white-space: pre-wrap;
  word-break: break-word;
}

/* Access & Settings */
.ep-access-wrap {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 22px;
}

.ep-access-grid {
  display: grid;
  grid-template-columns: 1.15fr 1fr;
  gap: 20px;
  align-items: start;
}

.ep-access-card {
  display: flex;
  flex-direction: column;
}

.ep-access-card .ep-glass-input {
  height: 40px;
  border: 0;
  background: #181822;
  border-radius: 11px;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.04);
}

.ep-access-card .ep-glass-input:focus {
  border: 0;
  background: #1C1C28;
  box-shadow: 0 0 0 1.5px rgba(167, 139, 250, 0.48);
}

.ep-member-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ep-member-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  padding: 13px 14px;
  border: 0;
  border-radius: 13px;
  background: rgba(255, 255, 255, 0.028);
  transition: background-color 150ms ease;
}

.ep-member-row:hover {
  background: rgba(255, 255, 255, 0.045);
}

.ep-member-main {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
  flex: 1;
}

.ep-member-avatar {
  width: 36px;
  height: 36px;
  border-radius: 999px;
  flex-shrink: 0;
  display: grid;
  place-items: center;
  font-family: var(--font-display);
  font-size: 13px;
  font-weight: 600;
  background: rgba(255, 255, 255, 0.07);
  color: #E4E4E7;
  border: 0;
}

.ep-member-avatar.is-owner {
  background: rgba(167, 139, 250, 0.16);
  color: #DDD6FE;
}

.ep-member-info {
  min-width: 0;
  flex: 1;
}

.ep-member-email {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 7px;
  font-size: 13.5px;
  font-weight: 500;
  color: var(--color-primary);
}

.ep-member-email-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 100%;
}

.ep-role-pill {
  display: inline-flex;
  align-items: center;
  height: 19px;
  padding: 0 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 500;
  background: rgba(255, 255, 255, 0.06);
  color: var(--color-secondary);
  border: 0;
}

.ep-role-pill.is-owner {
  background: rgba(167, 139, 250, 0.14);
  color: #C4B5FD;
}

.ep-role-pill.is-self {
  background: rgba(52, 211, 153, 0.12);
  color: #6EE7B7;
}

.ep-role-pill.is-warn {
  background: rgba(251, 191, 36, 0.12);
  color: #FCD34D;
}

.ep-member-meta {
  font-size: 12px;
  color: var(--color-muted);
  margin-top: 3px;
}

.ep-member-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.ep-member-actions .ep-btn-glass {
  height: 31px;
  padding: 0 12px;
  font-size: 12px;
  border: 0;
  border-radius: 9px;
  background: rgba(255, 255, 255, 0.065);
}

.ep-member-actions .ep-btn-glass:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.12);
}

.ep-pw-stack {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.ep-field-group {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ep-field-label {
  font-size: 12px;
  font-weight: 500;
  color: var(--color-secondary);
}

.ep-pw-fields {
  display: grid;
  grid-template-columns: 1fr;
  gap: 12px;
}

.ep-pw-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 2px;
}

.ep-field-hint {
  font-size: 12px;
  color: var(--color-muted);
}

.ep-pw-inline {
  position: relative;
  display: flex;
  align-items: center;
}

.ep-pw-inline .ep-glass-input {
  padding-right: 78px;
}

.ep-inline-gen {
  position: absolute;
  right: 6px;
  height: 26px;
  padding: 0 9px;
  border-radius: 8px;
  border: 0;
  background: rgba(255, 255, 255, 0.08);
  color: var(--color-secondary);
  font-family: var(--font-sans);
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
}
.ep-inline-gen:hover {
  background: rgba(255, 255, 255, 0.14);
  color: #fff;
}

.ep-session-box {
  margin-top: 22px;
  padding: 14px 16px;
  border-radius: 13px;
  border: 0;
  background: rgba(248, 113, 113, 0.055);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
}

.ep-audit-dot {
  display: inline-block;
  width: 6px;
  height: 6px;
  border-radius: 9999px;
  margin-right: 8px;
  vertical-align: middle;
}

/* Skeleton & Empty */
.ep-skeleton {
  height: 108px;
  border-radius: 18px;
  background: linear-gradient(90deg, rgba(255, 255, 255, 0.025) 25%, rgba(255, 255, 255, 0.06) 50%, rgba(255, 255, 255, 0.025) 75%);
  background-size: 200% 100%;
  animation: epShimmer 1.5s infinite;
  border: 0;
}

.ep-empty-note {
  padding: 28px 16px;
  text-align: center;
  color: var(--color-muted);
  font-size: 12.5px;
}

/* Toasts & Modals */
.ep-toast-stack {
  position: fixed;
  right: 22px;
  bottom: 90px;
  z-index: 100;
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-width: 360px;
}

.ep-toast {
  padding: 11px 15px;
  border-radius: 14px;
  font-size: 12.5px;
  display: flex;
  align-items: center;
  gap: 9px;
  animation: epPopIn 0.28s var(--spring-soft) both;
}

.ep-modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 85;
  background: rgba(4, 4, 8, 0.72);
  -webkit-backdrop-filter: blur(8px);
  backdrop-filter: blur(8px);
  display: grid;
  place-items: center;
  padding: 20px;
}

.ep-modal-card {
  width: 100%;
  max-width: 410px;
  border-radius: 24px;
  padding: 26px;
}

.ep-inline-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

/* Watchers Directory */
.ep-watchers-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.ep-watchers-controls {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.ep-watcher-row-clickable {
  cursor: pointer;
  transition: background 0.16s ease;
}

.ep-watcher-row-clickable:hover {
  background: rgba(196, 181, 253, 0.045);
}

.ep-badge-svg {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  vertical-align: middle;
}

.ep-badge-svg.is-verified { filter: drop-shadow(0 0 5px rgba(139, 92, 246, 0.45)); }
.ep-badge-svg.is-og_beta { filter: drop-shadow(0 0 5px rgba(245, 158, 11, 0.42)); }
.ep-badge-svg.is-founder { filter: drop-shadow(0 0 5px rgba(249, 115, 22, 0.44)); }
.ep-badge-svg.is-vip { filter: drop-shadow(0 0 5px rgba(232, 121, 249, 0.44)); }
.ep-badge-svg.is-early_supporter { filter: drop-shadow(0 0 5px rgba(16, 185, 129, 0.42)); }
.ep-badge-svg.is-staff { filter: drop-shadow(0 0 5px rgba(14, 165, 233, 0.44)); }

.ep-mod-tag {
  display: inline-flex;
  align-items: center;
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.02em;
  padding: 2px 7px;
  border-radius: 999px;
  line-height: 1.4;
  white-space: nowrap;
}

.ep-mod-tag.is-banned {
  background: rgba(244, 63, 94, 0.14);
  color: #FDA4AF;
  border: 1px solid rgba(244, 63, 94, 0.28);
}

.ep-mod-tag.is-suspended {
  background: rgba(245, 158, 11, 0.14);
  color: #FCD34D;
  border: 1px solid rgba(245, 158, 11, 0.26);
}

.ep-mod-tag.is-muted {
  background: rgba(148, 163, 184, 0.14);
  color: #CBD5E1;
  border: 1px solid rgba(148, 163, 184, 0.24);
}

/* Watcher Inspector Drawer */
.ep-drawer-backdrop {
  position: fixed;
  inset: 0;
  z-index: 90;
  background: rgba(4, 4, 8, 0.62);
  -webkit-backdrop-filter: blur(8px);
  backdrop-filter: blur(8px);
  display: flex;
  justify-content: flex-end;
  animation: epFadeIn 0.18s ease both;
}

.ep-drawer-panel {
  width: min(440px, 100vw);
  height: 100dvh;
  background: #0F0E16;
  border-left: 1px solid rgba(255, 255, 255, 0.06);
  box-shadow: -20px 0 60px rgba(0, 0, 0, 0.55);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  animation: epDrawerIn 0.24s cubic-bezier(0.22, 1, 0.36, 1) both;
}

@keyframes epFadeIn {
  from { opacity: 0; }
  to { opacity: 1; }
}

@keyframes epDrawerIn {
  from { transform: translateX(36px); opacity: 0.7; }
  to { transform: translateX(0); opacity: 1; }
}

.ep-drawer-head {
  padding: 20px 22px 16px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-shrink: 0;
}

.ep-drawer-head-plain {
  border-bottom: 1px solid rgba(255, 255, 255, 0.055);
}

.ep-drawer-tabs {
  padding: 0 22px 14px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.055);
  flex-shrink: 0;
}

.ep-drawer-tabs .ep-segmented {
  width: 100%;
  display: flex;
}

.ep-drawer-tabs .ep-segmented button {
  flex: 1;
  justify-content: center;
}

.ep-drawer-close {
  width: 30px;
  height: 30px;
  border-radius: 999px;
  border: none;
  background: rgba(255, 255, 255, 0.06);
  color: #A1A1AA;
  display: grid;
  place-items: center;
  cursor: pointer;
  flex-shrink: 0;
  transition: background 0.15s ease, color 0.15s ease;
}

.ep-drawer-close:hover {
  background: rgba(255, 255, 255, 0.11);
  color: #FFFFFF;
}

.ep-icon-btn-subtle {
  width: 30px;
  height: 30px;
  border-radius: 999px;
  border: none;
  background: transparent;
  color: #71717A;
  display: grid;
  place-items: center;
  cursor: pointer;
  flex-shrink: 0;
  transition: background 0.15s ease, color 0.15s ease;
}

.ep-icon-btn-subtle:hover {
  background: rgba(255, 255, 255, 0.07);
  color: #E4E4E7;
}

.ep-drawer-body {
  flex: 1;
  overflow-y: auto;
  padding: 18px 22px 32px;
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.ep-sheet-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ep-sheet-title {
  font-size: 12.5px;
  font-weight: 500;
  color: #8E8E9B;
  padding: 0 4px;
}

.ep-sheet-group {
  background: rgba(255, 255, 255, 0.032);
  border: 1px solid rgba(255, 255, 255, 0.055);
  border-radius: 16px;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.ep-sheet-row {
  padding: 11px 14px;
  min-height: 46px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.ep-sheet-row + .ep-sheet-row,
.ep-sheet-divider {
  border-top: 1px solid rgba(255, 255, 255, 0.05);
}

.ep-sheet-row-btn {
  width: 100%;
  background: transparent;
  border: none;
  font-family: inherit;
  text-align: left;
  cursor: pointer;
  color: #E4E4E7;
  transition: background 0.14s ease;
}

.ep-sheet-row-btn:hover {
  background: rgba(255, 255, 255, 0.04);
}

.ep-sheet-row-btn.is-selected {
  color: #FFFFFF;
}

.ep-sheet-row-left {
  display: flex;
  align-items: center;
  gap: 11px;
  min-width: 0;
  font-size: 13.5px;
  font-weight: 500;
}

.ep-sheet-row-desc {
  font-size: 12px;
  color: #7E7E8B;
  margin-top: 2px;
  line-height: 1.35;
}

.ep-badge-row-check {
  color: #A78BFA;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.ep-badge-none-dot {
  width: 14px;
  height: 14px;
  border-radius: 999px;
  border: 1.5px solid #52525B;
  display: inline-block;
  flex-shrink: 0;
}

.ep-sheet-input {
  width: 100%;
  background: transparent;
  border: none;
  color: #F4F4F5;
  font-size: 13.5px;
  line-height: 1.45;
  padding: 12px 14px;
  outline: none;
  font-family: inherit;
}

.ep-sheet-input::placeholder {
  color: #6B6B78;
}

.ep-sheet-textarea {
  width: 100%;
  min-height: 82px;
  resize: none;
  background: transparent;
  border: none;
  color: #F4F4F5;
  font-size: 13.5px;
  line-height: 1.5;
  padding: 12px 14px;
  outline: none;
  font-family: inherit;
}

.ep-sheet-textarea::placeholder {
  color: #6B6B78;
}

.ep-sheet-footer {
  padding: 10px 12px;
  background: rgba(255, 255, 255, 0.018);
  border-top: 1px solid rgba(255, 255, 255, 0.05);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.ep-sheet-footer-end {
  justify-content: flex-end;
}

.ep-sheet-hint {
  font-size: 12px;
  color: #71717A;
}

.ep-sheet-seg-wrap {
  padding: 10px 12px;
}

.ep-sheet-seg-wrap .ep-segmented {
  width: 100%;
  display: flex;
}

.ep-sheet-seg-wrap .ep-segmented button {
  flex: 1;
  justify-content: center;
}

.ep-sheet-history-row {
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 3px;
  font-size: 12.5px;
}

.ep-sheet-history-row + .ep-sheet-history-row {
  border-top: 1px solid rgba(255, 255, 255, 0.05);
}

.ep-restriction-box {
  padding: 14px;
  border-radius: 16px;
  background: rgba(244, 63, 94, 0.07);
  border: 1px solid rgba(244, 63, 94, 0.22);
  display: flex;
  flex-direction: column;
  gap: 9px;
}

.ep-btn-inline-reset {
  height: 28px;
  padding: 0 11px;
  border-radius: 8px;
  border: 1px solid rgba(255, 255, 255, 0.09);
  background: rgba(255, 255, 255, 0.04);
  color: #D4D4D8;
  font-size: 12px;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  flex-shrink: 0;
  transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease;
}

.ep-btn-inline-reset:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.08);
  color: #FFFFFF;
}

.ep-btn-inline-reset.is-confirm {
  background: rgba(244, 63, 94, 0.18);
  border-color: rgba(244, 63, 94, 0.42);
  color: #FECDD3;
}

/* Native Epilod Toggle Switch */
.ep-switch {
  position: relative;
  width: 38px;
  height: 22px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.11);
  border: 1px solid rgba(255, 255, 255, 0.08);
  cursor: pointer;
  flex-shrink: 0;
  padding: 0;
  transition: background 0.18s ease, border-color 0.18s ease;
}

.ep-switch::after {
  content: "";
  position: absolute;
  top: 2px;
  left: 2px;
  width: 16px;
  height: 16px;
  border-radius: 999px;
  background: #E4E4E7;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.4);
  transition: transform 0.2s cubic-bezier(0.22, 1, 0.36, 1), background 0.18s ease;
}

.ep-switch.is-on {
  background: rgba(244, 63, 94, 0.85);
  border-color: rgba(251, 113, 133, 0.65);
}

.ep-switch.is-on::after {
  transform: translateX(16px);
  background: #FFFFFF;
}

/* Global Broadcast Live Preview (matches Epilod Party toast) */
.ep-broadcast-preview {
  display: flex;
  align-items: flex-start;
  gap: 11px;
  padding: 13px 14px;
  border-radius: 14px;
  background: rgba(255, 255, 255, 0.032);
  border: 1px solid rgba(167, 139, 250, 0.2);
}

.ep-broadcast-preview.is-warning {
  border-color: rgba(251, 191, 36, 0.28);
  background: rgba(245, 158, 11, 0.055);
}

.ep-broadcast-preview-icon {
  width: 28px;
  height: 28px;
  border-radius: 9px;
  display: grid;
  place-items: center;
  flex-shrink: 0;
  background: rgba(139, 92, 246, 0.15);
  color: #C4B5FD;
}

.ep-broadcast-preview.is-warning .ep-broadcast-preview-icon {
  background: rgba(245, 158, 11, 0.15);
  color: #FCD34D;
}

.ep-broadcast-active-card {
  padding: 14px;
  border-radius: 16px;
  background: rgba(52, 211, 153, 0.065);
  border: 1px solid rgba(52, 211, 153, 0.22);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ep-broadcast-active-card.is-warning {
  background: rgba(245, 158, 11, 0.075);
  border-color: rgba(245, 158, 11, 0.24);
}

.ep-live-dot-mini {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: #34D399;
  box-shadow: 0 0 0 0 rgba(52, 211, 153, 0.55);
  animation: epPulseDot 2s infinite;
  display: inline-block;
  flex-shrink: 0;
}

@keyframes epPulseDot {
  0% { box-shadow: 0 0 0 0 rgba(52, 211, 153, 0.5); }
  70% { box-shadow: 0 0 0 6px rgba(52, 211, 153, 0); }
  100% { box-shadow: 0 0 0 0 rgba(52, 211, 153, 0); }
}

.ep-header-count-chip {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 999px;
  background: rgba(244, 63, 94, 0.2);
  color: #FDA4AF;
  font-size: 10.5px;
  font-weight: 700;
  line-height: 1;
}

.ep-search-input {
  width: 240px;
  height: 34px;
  font-size: 12.5px;
}

.ep-watcher-cell {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 210px;
}

.ep-avatar-wrap {
  position: relative;
  width: 40px;
  height: 40px;
  flex-shrink: 0;
}

.ep-avatar-img {
  width: 40px;
  height: 40px;
  border-radius: 9999px;
  display: block;
  object-fit: cover;
  border: 1px solid rgba(255, 255, 255, 0.10);
  background: #14141C;
}

.ep-presence-badge {
  position: absolute;
  right: -1px;
  bottom: -1px;
  width: 11px;
  height: 11px;
  border-radius: 9999px;
  border: 2px solid #0F0F15;
  background: #52525B;
}

.ep-presence-badge.is-in_party,
.ep-presence-badge.is-online {
  background: #34D399;
}

.ep-presence-badge.is-solo {
  background: #38BDF8;
}

.ep-presence-badge.is-idle {
  background: #FBBF24;
}

.ep-presence-badge.is-dnd {
  background: #F87171;
}

.ep-presence-badge.is-invisible {
  background: #18181B;
  box-shadow: inset 0 0 0 2px #94A3B8;
}

.ep-watcher-name {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--color-primary);
  display: flex;
  align-items: center;
  gap: 6px;
}

.ep-watcher-handle {
  font-size: 12px;
  font-weight: 400;
  color: var(--color-muted);
}

.ep-watcher-sub {
  font-size: 11.5px;
  color: var(--color-muted);
  margin-top: 2px;
  max-width: 240px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ep-status-inline {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 12.5px;
  font-weight: 500;
}

.ep-sync-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px;
  border-radius: 10px;
  background: rgba(124, 58, 237, 0.08);
  border: 1px solid rgba(167, 139, 250, 0.18);
  font-size: 12.5px;
  color: var(--color-accent-soft);
  margin-bottom: 14px;
}

/* Bugs & Quota Lab */
.ep-bug-row {
  transition: border-color 140ms ease, background 140ms ease;
}
.ep-bug-row:hover {
  border-color: rgba(255, 255, 255, 0.14);
}
.ep-bug-row-top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 14px;
  cursor: pointer;
}
.ep-bug-badges {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.ep-bug-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.04em;
  background: rgba(255, 255, 255, 0.05);
  border: 1px solid rgba(255, 255, 255, 0.10);
  color: rgba(244, 244, 246, 0.85);
}
.ep-bug-pill-lavender {
  background: rgba(124, 58, 237, 0.16);
  border-color: rgba(196, 181, 253, 0.30);
  color: #DDD6FE;
}
.ep-bug-pill-mint {
  background: rgba(16, 185, 129, 0.14);
  border-color: rgba(52, 211, 153, 0.28);
  color: #6EE7B7;
}
.ep-bug-pre {
  margin: 0;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  line-height: 1.5;
  padding: 12px;
  border-radius: 10px;
  background: rgba(6, 5, 11, 0.55);
  border: 1px solid rgba(255, 255, 255, 0.08);
  overflow-x: auto;
  max-height: 240px;
}
.ep-net-subtab-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 14px;
  flex-wrap: wrap;
}
.ep-net-dist-card {
  padding: 14px 16px;
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.03);
  border: 1px solid rgba(255, 255, 255, 0.07);
  margin-bottom: 14px;
}
.ep-net-dist-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 10px;
  font-size: 12px;
  color: rgba(244, 244, 246, 0.8);
}
.ep-net-dist-track {
  display: flex;
  height: 8px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.07);
  overflow: hidden;
  gap: 2px;
}
.ep-net-dist-seg {
  height: 100%;
  min-width: 2px;
  transition: width 260ms var(--ease-glass);
}
.ep-net-dist-seg.is-stream-rx { background: #8B5CF6; }
.ep-net-dist-seg.is-stream-tx { background: #60A5FA; }
.ep-net-dist-seg.is-voice-dir { background: #34D399; }
.ep-net-dist-seg.is-voice-turn { background: #FBBF24; }
.ep-net-legend {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 14px;
  margin-top: 10px;
  font-size: 11.5px;
  color: rgba(244, 244, 246, 0.7);
}
.ep-net-legend-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.ep-net-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  flex-shrink: 0;
}
.ep-net-filters {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 12px;
}
.ep-net-breakdown-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(128px, 1fr));
  gap: 8px;
  margin-bottom: 10px;
}
.ep-net-breakdown-cell {
  padding: 10px 12px;
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.03);
  border: 1px solid rgba(255, 255, 255, 0.07);
}
.ep-net-breakdown-label {
  font-size: 10.5px;
  color: rgba(244, 244, 246, 0.56);
  margin-bottom: 4px;
}
.ep-net-breakdown-val {
  font-size: 13.5px;
  font-weight: 600;
  color: #F4F4F6;
}
.ep-bug-net-card {
  padding: 10px 12px;
  border-radius: 10px;
  background: rgba(139, 92, 246, 0.06);
  border: 1px solid rgba(196, 181, 253, 0.18);
  margin-bottom: 10px;
}
.ep-bug-net-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
  color: #DDD6FE;
  font-weight: 600;
  margin-bottom: 6px;
}
.ep-bug-net-stats {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  font-size: 11.5px;
  color: rgba(244, 244, 246, 0.85);
}
.ep-quota-bar-track {
  height: 5px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.08);
  border: 0;
  margin-top: 10px;
  overflow: hidden;
}
.ep-quota-bar-fill {
  height: 100%;
  border-radius: 999px;
  transition: width 260ms var(--ease-glass);
}
.ep-quota-slider {
  -webkit-appearance: none;
  appearance: none;
  width: min(260px, 100%);
  height: 6px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.12);
  outline: none;
  cursor: pointer;
}
.ep-quota-slider::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: #DDD6FE;
  border: 2px solid #7C3AED;
  box-shadow: 0 2px 10px rgba(124, 58, 237, 0.55);
  cursor: pointer;
}
.ep-quota-slider::-moz-range-thumb {
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: #DDD6FE;
  border: 2px solid #7C3AED;
  box-shadow: 0 2px 10px rgba(124, 58, 237, 0.55);
  cursor: pointer;
}

/* Mobile-only elements hidden on desktop */
.ep-mobile-only,
.ep-mobile-dock,
.ep-mobile-topbar-actions,
.ep-mobile-page-title,
.ep-mobile-card-list,
.ep-chart-readout {
  display: none;
}

.ep-quota-presets {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 16px;
}
.ep-quota-preset-btn {
  height: 34px;
  padding: 0 14px;
  border-radius: 999px;
  border: 0;
  background: rgba(255, 255, 255, 0.06);
  color: var(--color-secondary);
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
  transition: background 140ms ease, color 140ms ease;
}
.ep-quota-preset-btn:hover {
  background: rgba(255, 255, 255, 0.10);
  color: var(--color-primary);
}
.ep-quota-preset-btn.is-active {
  background: rgba(124, 58, 237, 0.24);
  color: #DDD6FE;
}

.ep-desktop-only {
  display: block;
}

/* Native Mobile Lightbox & Sheet Base */
.ep-sheet-backdrop {
  position: fixed;
  inset: 0;
  z-index: 90;
  background: rgba(4, 4, 8, 0.72);
  -webkit-backdrop-filter: blur(10px);
  backdrop-filter: blur(10px);
  display: flex;
  align-items: flex-end;
  justify-content: center;
  animation: epFadeIn 0.24s ease both;
}

@keyframes epFadeIn {
  from { opacity: 0; }
  to { opacity: 1; }
}

@keyframes epSheetUp {
  from { transform: translateY(100%); }
  to { transform: translateY(0); }
}

.ep-sheet-card {
  width: 100%;
  max-width: 480px;
  max-height: 88dvh;
  overflow-y: auto;
  overscroll-behavior-y: contain;
  border-radius: 16px 16px 0 0;
  background: #12121A;
  border: 0;
  padding: 16px 18px calc(22px + env(safe-area-inset-bottom));
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.10),
    0 -18px 50px rgba(0, 0, 0, 0.72);
  animation: epSheetUp 0.34s cubic-bezier(0.32, 0.72, 0, 1) both;
}

.ep-sheet-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 14px;
}

.ep-sheet-title {
  font-family: var(--font-display);
  font-size: 16px;
  font-weight: 600;
  color: #FFFFFF;
  letter-spacing: -0.015em;
  margin: 0;
}

.ep-sheet-close-btn {
  width: 32px;
  height: 32px;
  border-radius: 10px;
  border: 0;
  background: rgba(255, 255, 255, 0.07);
  color: #A1A1AA;
  display: grid;
  place-items: center;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
  transition: background-color 0.15s ease, color 0.15s ease, transform 0.12s ease;
}

.ep-sheet-close-btn:active {
  transform: scale(0.92);
  background: rgba(255, 255, 255, 0.13);
  color: #FFFFFF;
}

.ep-sheet-handle {
  width: 36px;
  height: 4px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.20);
  margin: 0 auto 16px;
}

.ep-sheet-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  margin-bottom: 18px;
}

.ep-sheet-tile {
  position: relative;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 10px;
  padding: 15px 16px;
  border-radius: 16px;
  background-color: #1A1A25;
  border: 0;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.06);
  color: var(--color-primary);
  font: inherit;
  text-align: left;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
  touch-action: manipulation;
  transition: transform 0.14s ease, background-color 0.18s ease;
}

.ep-sheet-tile:active {
  transform: scale(0.97);
  background-color: #222230;
}

.ep-sheet-tint-sky {
  background-image: radial-gradient(95% 95% at 100% 0%, rgba(56, 189, 248, 0.16) 0%, transparent 70%);
}
.ep-sheet-tint-amethyst {
  background-image: radial-gradient(95% 95% at 100% 0%, rgba(167, 139, 250, 0.18) 0%, transparent 70%);
}
.ep-sheet-tint-amber {
  background-image: radial-gradient(95% 95% at 100% 0%, rgba(251, 191, 36, 0.15) 0%, transparent 70%);
}
.ep-sheet-tint-emerald {
  background-image: radial-gradient(95% 95% at 100% 0%, rgba(52, 211, 153, 0.15) 0%, transparent 70%);
}

.ep-sheet-tile.is-active {
  background-color: rgba(139, 92, 246, 0.18);
  box-shadow: inset 0 1px 0 rgba(196, 181, 253, 0.22);
  color: #FFFFFF;
}

.ep-sheet-tile-icon {
  width: 34px;
  height: 34px;
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.06);
  display: grid;
  place-items: center;
  color: #C4B5FD;
}

.ep-sheet-tint-sky .ep-sheet-tile-icon {
  background: rgba(56, 189, 248, 0.14);
  color: #7DD3FC;
}
.ep-sheet-tint-amethyst .ep-sheet-tile-icon {
  background: rgba(167, 139, 250, 0.15);
  color: #C4B5FD;
}
.ep-sheet-tint-amber .ep-sheet-tile-icon {
  background: rgba(251, 191, 36, 0.14);
  color: #FCD34D;
}
.ep-sheet-tint-emerald .ep-sheet-tile-icon {
  background: rgba(52, 211, 153, 0.14);
  color: #6EE7B7;
}

.ep-sheet-tile.is-active .ep-sheet-tile-icon {
  filter: brightness(1.15);
}

.ep-sheet-tile-title {
  font-size: 14.5px;
  font-weight: 600;
  color: #FFFFFF;
  line-height: 1.2;
}

.ep-sheet-tile-sub {
  font-size: 12px;
  font-weight: 400;
  color: #8A8A96;
  line-height: 1.3;
  margin-top: 2px;
}

.ep-sheet-account {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 12px 12px 14px;
  border-radius: 14px;
  background: #1A1A25;
  border: 0;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.05);
}

.ep-sheet-account-info {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.ep-sheet-account-kicker {
  font-size: 11px;
  color: #71717A;
  font-weight: 500;
}

.ep-sheet-email {
  font-size: 13px;
  color: #E4E4E7;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ep-sheet-signout-btn {
  flex-shrink: 0;
  height: 34px;
  padding: 0 12px;
  border-radius: 10px;
  border: 0;
  background: rgba(248, 113, 113, 0.11);
  color: #FCA5A5;
  font-family: var(--font-sans);
  font-size: 12.5px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
  transition: background-color 0.16s ease, color 0.16s ease, transform 0.12s ease;
}

.ep-sheet-signout-btn.is-confirm {
  background: #DC2626;
  color: #FFFFFF;
}

.ep-sheet-signout-btn:active {
  transform: scale(0.95);
}

.ep-lightbox-backdrop {
  position: fixed;
  inset: 0;
  z-index: 120;
  background: rgba(4, 4, 8, 0.94);
  -webkit-backdrop-filter: blur(14px);
  backdrop-filter: blur(14px);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: calc(16px + env(safe-area-inset-top)) 16px calc(20px + env(safe-area-inset-bottom));
}

.ep-lightbox-close {
  position: fixed;
  top: calc(14px + env(safe-area-inset-top));
  right: 16px;
  width: 44px;
  height: 44px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.18);
  background: rgba(20, 20, 28, 0.85);
  color: #F4F4F6;
  display: grid;
  place-items: center;
  cursor: pointer;
}

.ep-lightbox-img {
  max-width: 100%;
  max-height: 82dvh;
  object-fit: contain;
  border-radius: 12px;
  border: 1px solid rgba(255, 255, 255, 0.12);
}

/* Grouped inset list for mobile cards (zero card-in-card clutter) */
.ep-bugs-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 14px;
}
.ep-bugs-export-pill {
  height: 32px;
  padding: 0 12px;
  border-radius: 10px;
  border: 0;
  background: rgba(167, 139, 250, 0.13);
  color: #C4B5FD;
  font-family: var(--font-sans);
  font-size: 12.5px;
  font-weight: 600;
  text-decoration: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
  -webkit-tap-highlight-color: transparent;
  transition: background-color 0.16s ease, color 0.16s ease, transform 0.12s ease;
}
.ep-bugs-export-pill:hover {
  background: rgba(167, 139, 250, 0.22);
  color: #FFFFFF;
}
.ep-bugs-export-pill:active {
  transform: scale(0.96);
}
.ep-bugs-filter-wrap {
  margin-bottom: 14px;
}
.ep-empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 34px 16px;
  text-align: center;
}
.ep-empty-state-icon {
  width: 38px;
  height: 38px;
  border-radius: 12px;
  background: rgba(52, 211, 153, 0.10);
  color: #6EE7B7;
  display: grid;
  place-items: center;
}
.ep-empty-state-title {
  font-size: 14px;
  font-weight: 600;
  color: #E4E4E7;
}
.ep-empty-state-sub {
  font-size: 12.5px;
  color: #71717A;
}
.ep-bug-list {
  display: flex;
  flex-direction: column;
}
.ep-bug-meta-line {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--color-muted);
}
.ep-bug-sev-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  flex-shrink: 0;
}
.ep-bug-title {
  font-weight: 600;
  font-size: 14px;
  line-height: 1.38;
  margin-top: 6px;
  color: var(--color-primary);
}
.ep-bug-sub {
  font-size: 12px;
  color: var(--color-muted);
  margin-top: 4px;
}
.ep-bug-actions-row {
  display: flex;
  gap: 8px;
  flex-shrink: 0;
  align-items: center;
}
.ep-bug-shot-thumb {
  max-width: 100%;
  max-height: 440px;
  border-radius: 12px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  object-fit: contain;
  background: rgba(6, 5, 11, 0.72);
  align-self: flex-start;
  cursor: zoom-in;
}
.ep-bug-detail {
  margin-top: 16px;
  padding-top: 0;
  border-top: 0;
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.ep-bug-detail-grid {
  display: grid;
  grid-template-columns: minmax(240px, 340px) minmax(0, 1fr);
  gap: 18px;
  align-items: start;
}
.ep-bug-detail-grid.is-single {
  grid-template-columns: minmax(0, 1fr);
}
@media (max-width: 820px) {
  .ep-bug-detail-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
.ep-bug-shot-card {
  position: relative;
  border-radius: 12px;
  border: 0;
  background: rgba(6, 5, 11, 0.65);
  overflow: hidden;
  cursor: zoom-in;
}
.ep-bug-shot-img {
  display: block;
  width: 100%;
  max-height: 300px;
  object-fit: contain;
  background: transparent;
}
.ep-bug-shot-hint {
  position: absolute;
  right: 8px;
  bottom: 8px;
  padding: 3px 9px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 500;
  color: rgba(244, 244, 246, 0.9);
  background: rgba(12, 10, 20, 0.85);
  border: 0;
  opacity: 0;
  transition: opacity 150ms ease;
  pointer-events: none;
}
.ep-bug-shot-card:hover .ep-bug-shot-hint {
  opacity: 1;
}
.ep-bug-info-col {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}
.ep-bug-desc {
  padding: 12px 14px;
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.035);
  border: 0;
  font-size: 13px;
  line-height: 1.55;
  color: rgba(244, 244, 246, 0.92);
  white-space: pre-wrap;
  word-break: break-word;
}
.ep-bug-meta-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.ep-bug-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  border-radius: 7px;
  font-size: 11.5px;
  color: rgba(226, 232, 240, 0.8);
  background: rgba(255, 255, 255, 0.055);
  border: 0;
}
.ep-bug-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.ep-bug-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.ep-bug-section-label {
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: rgba(161, 161, 170, 0.82);
}
.ep-bug-copy-btn {
  padding: 3px 9px;
  border-radius: 7px;
  font-size: 11px;
  font-weight: 500;
  color: rgba(212, 212, 216, 0.78);
  background: rgba(255, 255, 255, 0.05);
  border: 0;
  cursor: pointer;
  transition: background-color 140ms ease, color 140ms ease;
}
.ep-bug-copy-btn:hover {
  color: #FFFFFF;
  background: rgba(255, 255, 255, 0.1);
}
.ep-bug-timeline {
  border-radius: 10px;
  border: 0;
  background: rgba(6, 5, 11, 0.5);
  max-height: 220px;
  overflow-y: auto;
}
.ep-bug-crumb-row {
  display: grid;
  grid-template-columns: 60px auto minmax(0, 1fr);
  gap: 10px;
  align-items: baseline;
  padding: 7px 12px;
  font-size: 12px;
  line-height: 1.4;
  border-bottom: 0;
}
.ep-bug-crumb-row:nth-child(even) {
  background: rgba(255, 255, 255, 0.02);
}
.ep-bug-crumb-time {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  color: rgba(161, 161, 170, 0.72);
}
.ep-bug-crumb-ev {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11.5px;
  font-weight: 600;
  color: #C4B5FD;
  white-space: nowrap;
}
.ep-bug-crumb-detail {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11.5px;
  color: rgba(226, 232, 240, 0.76);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ep-bug-detail-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding-top: 4px;
  border-top: 0;
}
.ep-bug-detail-footer .ep-btn-glass,
.ep-bug-detail-footer .ep-btn-ghost-danger {
  height: 32px;
  padding: 0 13px;
  font-size: 12px;
  font-weight: 500;
  border: 0;
  border-radius: 9px;
  justify-content: center;
}
.ep-bug-detail-footer .ep-btn-glass {
  background: rgba(255, 255, 255, 0.07);
}
.ep-bug-detail-footer .ep-btn-glass:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.13);
}
.ep-bug-footer-meta {
  font-size: 11.5px;
  color: rgba(161, 161, 170, 0.72);
}

/* Grouped inset card rows (shared across Desktop & Mobile — tonal, no double borders) */
.ep-grouped-list {
  display: flex;
  flex-direction: column;
  border-radius: 16px;
  background: #111117;
  border: 0;
  overflow: hidden;
}
.ep-panel .ep-grouped-list {
  background: transparent;
  border: 0;
  border-radius: 0;
  overflow: visible;
}
.ep-grouped-row {
  padding: 14px 16px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.045);
  transition: background-color 160ms ease, box-shadow 160ms ease;
}
.ep-panel .ep-grouped-row {
  padding: 14px 12px;
  margin: 0 -12px;
  border-radius: 12px;
  border-bottom-color: rgba(255, 255, 255, 0.04);
}
.ep-grouped-row:last-child {
  border-bottom: 0;
}
.ep-grouped-row.is-tap {
  cursor: pointer;
}
.ep-grouped-row.is-tap:hover {
  background: rgba(255, 255, 255, 0.036);
}
.ep-grouped-row.is-tap:active {
  background: rgba(255, 255, 255, 0.058);
}
.ep-bug-list {
  gap: 6px;
}
.ep-panel .ep-bug-list .ep-grouped-row {
  padding: 14px 16px;
  margin: 0;
  border-bottom: 0;
  border-radius: 13px;
  background: rgba(255, 255, 255, 0.022);
}
.ep-panel .ep-bug-list .ep-grouped-row.is-tap:hover {
  background: rgba(255, 255, 255, 0.048);
}
.ep-panel .ep-bug-list .ep-grouped-row.is-tap:active {
  background: rgba(255, 255, 255, 0.068);
}
.ep-panel .ep-bug-list .ep-grouped-row.is-expanded,
.ep-panel .ep-bug-list .ep-grouped-row.is-expanded:hover {
  background: rgba(255, 255, 255, 0.04);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.07);
}

.ep-mobile-card-list.ep-grouped-list {
  display: none;
}

/* Responsive */
@media (max-width: 1040px) {
  .ep-web-header-inner {
    padding: 0 20px;
  }
  .ep-web-main {
    padding: 26px 20px 116px;
  }
  .ep-metrics-4, .ep-rollout-stats {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .ep-grid-2, .ep-access-grid {
    grid-template-columns: 1fr;
  }
}

/* Native Mobile Experience (<= 768px) */
@media (max-width: 768px) {
  html, body {
    font-size: 14px;
    -webkit-text-size-adjust: 100%;
  }

  /* Calm smoked-obsidian surface without loud floating orbs */
  .ep-ambient-orb {
    display: none;
  }
  .ep-amethyst-canvas {
    background-color: #07070a;
    background-image: radial-gradient(80% 35% at 50% 0%, rgba(124, 58, 237, 0.08) 0%, rgba(7, 7, 10, 0) 72%);
  }

  button, a, input, select, textarea, [role="button"] {
    touch-action: manipulation;
    -webkit-tap-highlight-color: transparent;
  }

  /* Prevent iOS Safari auto-zoom on focus & drop wireframe borders */
  input, select, textarea, .ep-glass-input {
    font-size: 16px !important;
  }

  .ep-glass-input {
    height: 46px;
    border-radius: 12px;
    border: 0;
    background: #16161F;
  }
  .ep-glass-input:focus {
    border: 0;
    box-shadow: 0 0 0 1.5px rgba(167, 139, 250, 0.55);
  }
  .ep-btn-glass {
    border: 0;
    background: #1A1A24;
  }
  .ep-glass-well,
  .ep-panel,
  .ep-metric-card,
  .ep-login-card {
    border: 0;
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.09);
    background-color: #111117;
  }
  .ep-sheet-card,
  .ep-modal-card {
    border: 0;
    border-top: 1px solid rgba(255, 255, 255, 0.10);
    background: #13131B;
  }
  .ep-sheet-tile {
    border: 0;
    background: #1B1B26;
  }
  .ep-sheet-tile.is-active {
    border: 0;
    background: rgba(124, 58, 237, 0.20);
    color: #DDD6FE;
  }
  .ep-segmented {
    border: 0;
    background: #111117;
  }

  .ep-desktop-only,
  .ep-header-nav-wrap,
  .ep-header-right,
  .ep-header-sep,
  .ep-header-scope,
  .ep-header-name,
  .ep-page-head .ep-page-title,
  .ep-page-head .ep-page-desc,
  .ep-page-head .ep-btn-glass,
  .ep-table-wrap.ep-desktop-table {
    display: none !important;
  }

  .ep-mobile-only,
  .ep-mobile-page-title,
  .ep-mobile-topbar-actions,
  .ep-mobile-card-list,
  .ep-mobile-card-list.ep-grouped-list {
    display: flex;
  }

  .ep-mobile-card-list {
    flex-direction: column;
  }

  /* Slim sticky native top bar (subtle bottom divider matching dock) */
  .ep-web-header {
    background: rgba(7, 7, 10, 0.84);
    -webkit-backdrop-filter: blur(20px) saturate(140%);
    backdrop-filter: blur(20px) saturate(140%);
    border-bottom: 1px solid rgba(255, 255, 255, 0.07);
    padding-top: env(safe-area-inset-top);
  }
  .ep-web-header-inner {
    height: 56px;
    padding: 0 16px;
    flex-wrap: nowrap;
    gap: 10px;
  }
  .ep-header-brand {
    min-width: 0;
    flex: 1;
    gap: 10px;
  }
  .ep-mobile-page-title {
    font-family: var(--font-display);
    font-size: 17px;
    font-weight: 600;
    letter-spacing: -0.015em;
    color: var(--color-primary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .ep-header-live {
    display: none !important;
  }
  .ep-mobile-topbar-actions {
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }
  .ep-mobile-live-pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 28px;
    padding: 0 10px;
    border-radius: 999px;
    border: 0;
    background: rgba(255, 255, 255, 0.05);
    color: #71717A;
    font-size: 12px;
    font-weight: 600;
  }
  .ep-mobile-live-pill.is-live {
    background: rgba(52, 211, 153, 0.12);
    color: #6EE7B7;
  }
  .ep-mobile-icon-btn {
    width: 38px;
    height: 38px;
    border-radius: 12px;
    border: 0;
    background: transparent;
    color: #A1A1AA;
    display: grid;
    place-items: center;
    cursor: pointer;
    padding: 0;
  }
  .ep-mobile-icon-btn:active {
    transform: scale(0.94);
    background: rgba(255, 255, 255, 0.08);
    color: #F4F4F6;
  }
  .ep-spin {
    animation: epSpin 0.8s linear infinite;
  }
  @keyframes epSpin {
    from { transform: rotate(0deg); }
    to { transform: rotate(360deg); }
  }

  /* Main content breathing room for floating bottom dock */
  .ep-web-main {
    padding: 14px 16px calc(96px + env(safe-area-inset-bottom));
    gap: 16px;
  }
  .ep-page-head {
    margin-bottom: 12px;
    padding: 0;
    gap: 0;
  }
  .ep-page-head:empty,
  .ep-page-head.ep-page-head-no-range {
    display: none;
  }
  .ep-page-actions {
    width: 100%;
  }
  .ep-page-actions .ep-segmented {
    width: 100%;
    display: flex;
  }
  .ep-page-actions .ep-segmented .ep-seg-btn {
    flex: 1;
    min-height: 40px;
    justify-content: center;
    font-size: 12.5px;
    padding: 0 6px;
  }

  /* Edge-to-edge native bottom bar with borderless sliding glass bubble */
  .ep-mobile-dock {
    display: flex;
    position: fixed;
    left: 0;
    right: 0;
    bottom: 0;
    max-width: none;
    margin: 0;
    z-index: 60;
    height: calc(62px + env(safe-area-inset-bottom));
    padding: 6px 8px calc(6px + env(safe-area-inset-bottom));
    border-radius: 0;
    background: rgba(10, 10, 14, 0.90);
    -webkit-backdrop-filter: blur(22px) saturate(140%);
    backdrop-filter: blur(22px) saturate(140%);
    border: 0;
    border-top: 1px solid rgba(255, 255, 255, 0.06);
    box-shadow: none;
    align-items: stretch;
    justify-content: space-between;
    gap: 2px;
    touch-action: none;
    user-select: none;
    -webkit-user-select: none;
  }
  .ep-dock-bubble {
    position: absolute;
    top: 6px;
    bottom: calc(6px + env(safe-area-inset-bottom));
    left: 0;
    border-radius: 11px;
    pointer-events: none;
    z-index: 0;
    will-change: transform, width;
    transition:
      transform 0.46s cubic-bezier(0.32, 1.24, 0.42, 1),
      width 0.38s cubic-bezier(0.32, 1.24, 0.42, 1);
  }
  .ep-dock-bubble.is-dragging {
    transition: width 0.18s ease;
  }
  .ep-dock-bubble-inner {
    width: 100%;
    height: 100%;
    border-radius: inherit;
    background: linear-gradient(180deg, rgba(167, 139, 250, 0.16) 0%, rgba(124, 58, 237, 0.06) 100%);
    border: 0;
    box-shadow: inset 0 1px 0 rgba(196, 181, 253, 0.14);
    transition:
      transform 0.22s cubic-bezier(0.32, 1.24, 0.42, 1),
      background 0.2s ease,
      box-shadow 0.2s ease;
  }
  .ep-dock-bubble.is-dragging .ep-dock-bubble-inner {
    transform: scale(1.04, 1.05);
    background: linear-gradient(180deg, rgba(167, 139, 250, 0.24) 0%, rgba(124, 58, 237, 0.10) 100%);
    box-shadow: inset 0 1px 0 rgba(196, 181, 253, 0.22);
  }
  .ep-dock-bubble.is-gliding .ep-dock-bubble-inner {
    animation: epDockLiquid 0.42s cubic-bezier(0.22, 1, 0.36, 1);
  }
  .ep-dock-btn {
    position: relative;
    z-index: 1;
    flex: 1;
    min-width: 0;
    border: 0;
    background: transparent;
    color: #71717A;
    border-radius: 11px;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 3px;
    font-family: var(--font-sans);
    font-size: 11px;
    font-weight: 500;
    line-height: 1.1;
    cursor: pointer;
    padding: 0 2px;
    transition:
      color 0.22s ease,
      transform 0.2s cubic-bezier(0.32, 1.24, 0.42, 1);
    -webkit-tap-highlight-color: transparent;
  }
  .ep-dock-btn:active {
    transform: scale(0.94);
  }
  .ep-dock-btn.is-active {
    color: #FFFFFF;
    font-weight: 600;
    background: transparent;
  }
  .ep-dock-icon {
    display: inline-flex;
    align-items: center;
    transition: transform 0.32s cubic-bezier(0.32, 1.24, 0.42, 1);
  }
  .ep-dock-btn.is-active .ep-dock-icon {
    transform: scale(1.09) translateY(-0.5px);
  }
  .ep-dock-badge {
    position: absolute;
    top: 5px;
    right: calc(50% - 16px);
    min-width: 16px;
    height: 16px;
    padding: 0 4px;
    border-radius: 999px;
    background: #7C3AED;
    color: #fff;
    font-size: 10px;
    font-weight: 700;
    line-height: 16px;
    text-align: center;
  }

  /* Login screen native polish */
  .ep-login-stage {
    min-height: 100dvh;
    padding: calc(20px + env(safe-area-inset-top)) 16px calc(24px + env(safe-area-inset-bottom));
  }
  .ep-login-card {
    padding: 28px 22px;
    border-radius: 24px;
  }
  .ep-btn-full {
    height: 48px;
    font-size: 15px;
    border-radius: 14px;
  }
  .ep-input-eye {
    width: 44px;
    height: 44px;
    right: 2px;
  }

  /* Balanced 2x2 KPI grids & spacing */
  .ep-metrics-grid.ep-metrics-4,
  .ep-rollout-stats {
    grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
    gap: 10px;
  }
  .ep-metrics-grid.ep-metrics-3 {
    grid-template-columns: 1fr !important;
    gap: 10px;
  }
  .ep-metric-card {
    padding: 16px;
    border-radius: 18px;
    gap: 6px;
  }
  .ep-metric-label {
    font-size: 13px;
    font-weight: 500;
    color: #A1A1AA;
  }
  .ep-metric-value {
    font-size: 32px;
    line-height: 1.08;
    letter-spacing: -0.03em;
    color: #FFFFFF;
  }
  .ep-metric-sub {
    font-size: 12.5px;
    color: #8A8A96;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .ep-panel {
    padding: 18px 16px;
    border-radius: 18px;
  }
  .ep-panel-head {
    flex-direction: column;
    align-items: stretch;
    gap: 10px;
    margin-bottom: 14px;
  }
  .ep-panel-title {
    font-family: var(--font-display);
    font-size: 17px;
    letter-spacing: -0.015em;
  }
  .ep-panel-desc {
    display: none;
  }
  .ep-panel-desc.ep-keep-mobile {
    display: block;
    font-size: 12.5px;
    color: #8A8A96;
  }
  .ep-bug-title,
  .ep-watcher-name {
    font-size: 15px;
  }
  .ep-bug-sub,
  .ep-watcher-sub,
  .ep-mini-stat-val {
    font-size: 13px;
  }
  .ep-kv-row {
    padding: 13px 0;
    font-size: 14px;
  }
  .ep-kv-val {
    font-size: 15px;
    font-weight: 600;
  }
  .ep-grid-2, .ep-access-grid {
    grid-template-columns: 1fr !important;
    gap: 14px;
  }
  .ep-stat-tiles-3 {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  /* Segmented controls full width & thumb-friendly */
  .ep-segmented-sm {
    width: 100%;
    display: flex;
    border-radius: 12px;
    padding: 3px;
  }
  .ep-segmented-sm .ep-droplet-pill {
    border-radius: 9px;
  }
  .ep-segmented-sm .ep-seg-btn {
    flex: 1;
    min-height: 36px;
    border-radius: 9px;
    justify-content: center;
    padding: 0 8px;
    font-size: 12.5px;
    white-space: nowrap;
  }

  /* Charts: proper mobile height */
  .ep-chart-box {
    height: auto !important;
  }
  .ep-chart-svg {
    height: 195px;
  }
  .ep-chart-box.is-compact .ep-chart-svg {
    height: 175px;
  }

  /* Mobile row layout helpers (whitespace instead of stroke dividers) */
  .ep-row-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }
  .ep-row-stats-3 {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 8px;
    margin-top: 6px;
    padding-top: 8px;
    border-top: 0;
  }
  .ep-row-stats-2 {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
    margin-top: 6px;
    padding-top: 8px;
    border-top: 0;
  }
  .ep-mini-stat-label {
    font-size: 11px;
    color: var(--color-muted);
  }
  .ep-mini-stat-val {
    font-size: 12.5px;
    font-weight: 600;
    color: var(--color-primary);
    margin-top: 2px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  /* Bugs tab mobile: clean expand-on-tap grouped list */
  .ep-bug-row-top {
    flex-direction: column;
    align-items: stretch;
    gap: 8px;
  }
  .ep-bug-actions-row {
    width: 100%;
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
    margin-top: 4px;
  }
  .ep-bug-actions-row button,
  .ep-bug-detail-footer .ep-bug-actions-row button {
    height: 42px;
    justify-content: center;
  }

  /* Quota presets mobile stretch */
  .ep-quota-presets {
    width: 100%;
    margin-bottom: 12px;
  }
  .ep-quota-preset-btn {
    flex: 1;
    padding: 0;
    height: 38px;
  }
  .ep-quota-slider {
    width: 100%;
    height: 8px;
  }
  .ep-quota-slider::-webkit-slider-thumb {
    width: 24px;
    height: 24px;
  }
  .ep-quota-slider::-moz-range-thumb {
    width: 24px;
    height: 24px;
  }

  /* Access & forms */
  .ep-access-grid {
    grid-template-columns: 1fr !important;
    gap: 14px;
  }
  .ep-access-card .ep-panel-head .ep-btn-solid {
    width: 100%;
    height: 40px;
  }
  .ep-member-row {
    flex-direction: column;
    align-items: stretch;
    gap: 10px;
  }
  .ep-member-actions {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
    width: 100%;
  }
  .ep-member-actions button {
    height: 40px !important;
    justify-content: center;
  }
  .ep-pw-footer {
    flex-direction: column;
    align-items: stretch;
    gap: 10px;
  }
  .ep-pw-footer button {
    width: 100%;
    height: 44px;
  }
  .ep-session-box {
    flex-direction: column;
    align-items: stretch;
    gap: 12px;
    margin-top: 18px;
  }
  .ep-session-box button {
    width: 100%;
    height: 42px;
    justify-content: center;
  }
  .ep-search-input {
    width: 100%;
    height: 44px;
  }
  .ep-watchers-controls {
    width: 100%;
    flex-direction: column;
    align-items: stretch;
  }

  /* Modals become native bottom sheets on mobile */
  .ep-modal-backdrop {
    align-items: flex-end;
    padding: 0;
  }
  .ep-modal-card {
    max-width: 100%;
    max-height: 88dvh;
    overflow-y: auto;
    overscroll-behavior-y: contain;
    border-radius: 24px 24px 0 0;
    padding: 16px 20px calc(24px + env(safe-area-inset-bottom));
    animation: epSheetUp 0.24s var(--spring-soft) both;
  }
  .ep-modal-card .ep-inline-actions {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
  }
  .ep-modal-card .ep-inline-actions button {
    height: 44px;
    justify-content: center;
  }

  /* Toasts float cleanly above the bottom dock */
  .ep-toast-stack {
    left: 16px;
    right: 16px;
    bottom: calc(84px + env(safe-area-inset-bottom));
    max-width: none;
  }

  /* Drawer mobile safe-area polish */
  .ep-boot-topbar {
    padding: calc(10px + env(safe-area-inset-top)) 16px 0;
    height: auto;
    min-height: 54px;
  }
  .ep-boot-nav {
    display: none;
  }
  .ep-boot-user {
    width: 34px;
    height: 34px;
  }
  .ep-boot-main {
    padding: 18px 16px 96px;
    gap: 16px;
  }
  .ep-boot-head {
    flex-direction: column;
    align-items: flex-start;
  }
  .ep-boot-subtitle {
    width: 210px;
  }
  .ep-boot-action {
    width: 100%;
    height: 38px;
  }
  .ep-boot-kpi {
    height: 92px;
  }
  .ep-boot-panel {
    height: 260px;
  }
  .ep-drawer-panel {
    width: 100vw;
    border-left: none;
  }
  .ep-drawer-head {
    padding: calc(14px + env(safe-area-inset-top)) 16px 14px;
  }
  .ep-drawer-tabs {
    padding: 0 16px 12px;
  }
  .ep-drawer-body {
    padding: 16px 16px calc(28px + env(safe-area-inset-bottom));
    gap: 18px;
  }
  .ep-sheet-input,
  .ep-sheet-textarea {
    font-size: 14px;
  }
}
`;
}

export function renderAdminDashboardJs() {
  return `"use strict";
(function () {
  const appEl = document.getElementById("app");
  const toastStack = document.getElementById("toast-stack");
  const tooltipEl = document.getElementById("chart-tooltip");
  const SVG_NS = "http://www.w3.org/2000/svg";
  const segMemory = new Map();
  let shell = null;

  const VALID_TABS = new Set(["overview", "watchers", "releases", "engagement", "diagnostics", "bugs", "quota", "access"]);
  function readTabFromHash() {
    let raw = (window.location.hash || "").trim().toLowerCase();
    while (raw.startsWith("#") || raw.startsWith("/")) raw = raw.slice(1);
    return VALID_TABS.has(raw) ? raw : "overview";
  }

  const state = {
    user: null,
    tab: readTabFromHash(),
    chartMode: "watchers",
    rangeDays: 30,
    loading: true,
    analytics: null,
    watchersData: null,
    watchersQuery: "",
    watchersFilter: "all",
    watchersSort: "recent",
    showAllWatchers: false,
    selectedWatcherId: null,
    watcherDrawerTab: "profile",
    watcherHistory: [],
    watcherHistoryLoading: false,
    watcherDraftBadge: "none",
    watcherDraftBadgeLabel: "",
    watcherDraftNote: "",
    watcherDraftBanHours: 24,
    watcherDraftBanReason: "",
    watcherDraftBanIp: false,
    watcherDraftKickReason: "",
    watcherDraftNoticeMsg: "",
    watcherDraftNoticeSeverity: "info",
    watcherActionBusy: false,
    watcherConfirmBan: false,
    watcherConfirmResetName: false,
    watcherConfirmResetAvatar: false,
    broadcastDrawerOpen: false,
    broadcastsData: { active: null, broadcasts: [] },
    broadcastDraftTitle: "",
    broadcastDraftMsg: "",
    broadcastDraftSeverity: "info",
    broadcastDraftHours: 24,
    broadcastBusy: false,
    broadcastConfirmEnd: false,
    ipBansDrawerOpen: false,
    ipBansList: [],
    ipBanDraftInput: "",
    ipBanDraftReason: "",
    ipBanDraftHours: 0,
    ipBanBusy: false,
    backfillRunning: false,
    backfillDoneSession: false,
    diagnostics: null,
    bugsData: null,
    bugsSubTab: "issues",
    bugsStatusFilter: "open",
    bugsExpandedId: null,
    bugConfirmDeleteId: null,
    networkUsageData: null,
    networkRoleFilter: "all",
    networkDays: 14,
    networkExpandedId: null,
    networkConfirmDeleteId: null,
    quotaData: null,
    quotaDailyHours: 2,
    team: null,
    showAllReleases: false,
    showAllVersions: false,
    showAllCountries: false,
    showAllIncidents: false,
    showAllAudit: false,
    expandedIncidentId: null,
    passwordModalOpen: false,
    addAdminModalOpen: false,
    removeConfirmEmail: null,
    logoutAllConfirm: false,
    auditFilter: "all",
    resetTargetEmail: null,
    moreSheetOpen: false,
    signOutConfirm: false,
    lightboxSrc: null,
    loginError: "",
    loginSubmitting: false,
  };

  function isMobileViewport() {
    return typeof window !== "undefined" && window.innerWidth <= 768;
  }

  function copyText(txt, okMsg) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(txt).then(
        () => showToast(okMsg || "Copied", "ok"),
        () => showToast("Copy failed", "bad"),
      );
    }
  }

  function syncBodyScrollLock() {
    const locked = Boolean(state.moreSheetOpen || state.passwordModalOpen || state.addAdminModalOpen || state.resetTargetEmail || state.lightboxSrc || state.selectedWatcherId || state.broadcastDrawerOpen || state.ipBansDrawerOpen);
    document.body.style.overflow = locked ? "hidden" : "";
  }

  const BADGE_META = {
    none: { label: "None", color: "#71717A" },
    verified: { label: "Verified", color: "#8B5CF6" },
    og_beta: { label: "Beta Verified", color: "#F59E0B" },
    founder: { label: "Founder", color: "#F97316" },
    vip: { label: "VIP", color: "#E879F9" },
    early_supporter: { label: "Early Supporter", color: "#10B981" },
    staff: { label: "Staff", color: "#0EA5E9" },
  };

  let badgeGradSeq = 0;

  function makeGradientBadgeSvg(size, gradSpec, shapes) {
    badgeGradSeq += 1;
    const gid = "ep_bg_" + badgeGradSeq;
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("width", String(size));
    svg.setAttribute("height", String(size));
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("aria-hidden", "true");

    const defs = document.createElementNS(SVG_NS, "defs");
    const lg = document.createElementNS(SVG_NS, "linearGradient");
    lg.setAttribute("id", gid);
    lg.setAttribute("x1", String(gradSpec.x1 ?? "3"));
    lg.setAttribute("y1", String(gradSpec.y1 ?? "2"));
    lg.setAttribute("x2", String(gradSpec.x2 ?? "21"));
    lg.setAttribute("y2", String(gradSpec.y2 ?? "22"));
    lg.setAttribute("gradientUnits", "userSpaceOnUse");
    for (let i = 0; i < gradSpec.stops.length; i++) {
      const s = document.createElementNS(SVG_NS, "stop");
      s.setAttribute("offset", gradSpec.stops[i][0]);
      s.setAttribute("stop-color", gradSpec.stops[i][1]);
      lg.appendChild(s);
    }
    defs.appendChild(lg);
    svg.appendChild(defs);

    const fillRef = "url(#" + gid + ")";
    for (let i = 0; i < shapes.length; i++) {
      const def = shapes[i];
      const node = document.createElementNS(SVG_NS, def.tag || "path");
      for (const [k, v] of Object.entries(def)) {
        if (k === "tag") continue;
        node.setAttribute(k, v === "url(#G)" ? fillRef : String(v));
      }
      svg.appendChild(node);
    }
    return svg;
  }

  function renderBadgeSvg(tier, size = 14, customLabel = "") {
    const t = String(tier || "none").toLowerCase();
    const label = (customLabel && String(customLabel).trim()) || BADGE_META[t]?.label || "";
    if (t === "verified") {
      return el("span", { className: "ep-badge-svg is-verified", title: label }, [
        makeGradientBadgeSvg(
          size,
          { x1: "3", y1: "2", x2: "21", y2: "22", stops: [["0%", "#C4B5FD"], ["48%", "#8B5CF6"], ["100%", "#6366F1"]] },
          [
            { d: "M12 1.65L14.12 3.31L16.78 2.86L17.83 5.34L20.38 6.18L20.13 8.87L21.95 10.85L20.52 13.13L21.22 15.73L18.87 17.02L18.27 19.65L15.58 19.65L13.78 21.65L12 20.43L10.22 21.65L8.42 19.65L5.73 19.65L5.13 17.02L2.78 15.73L3.48 13.13L2.05 10.85L3.87 8.87L3.62 6.18L6.17 5.34L7.22 2.86L9.88 3.31L12 1.65Z", fill: "url(#G)" },
            { d: "M8.65 12.25L10.95 14.55L15.65 9.55", stroke: "#FFFFFF", "stroke-width": "2.2", "stroke-linecap": "round", "stroke-linejoin": "round" },
          ]
        ),
      ]);
    }
    if (t === "og_beta") {
      return el("span", { className: "ep-badge-svg is-og_beta", title: label }, [
        makeGradientBadgeSvg(
          size,
          { x1: "3", y1: "2", x2: "21", y2: "22", stops: [["0%", "#FDE68A"], ["50%", "#F59E0B"], ["100%", "#B45309"]] },
          [
            { d: "M10.4 2.6C11.39 2.03 12.61 2.03 13.6 2.6L18.9 5.66C19.89 6.23 20.5 7.29 20.5 8.43V15.57C20.5 16.71 19.89 17.77 18.9 18.34L13.6 21.4C12.61 21.97 11.39 21.97 10.4 21.4L5.1 18.34C4.11 17.77 3.5 16.71 3.5 15.57V8.43C3.5 7.29 4.11 6.23 5.1 5.66L10.4 2.6Z", fill: "url(#G)" },
            { d: "M8.65 12.25L10.95 14.55L15.65 9.55", stroke: "#FFFFFF", "stroke-width": "2.2", "stroke-linecap": "round", "stroke-linejoin": "round" },
          ]
        ),
      ]);
    }
    if (t === "founder") {
      return el("span", { className: "ep-badge-svg is-founder", title: label }, [
        makeGradientBadgeSvg(
          size,
          { x1: "3", y1: "3", x2: "21", y2: "21", stops: [["0%", "#FEF08A"], ["48%", "#F97316"], ["100%", "#E11D48"]] },
          [
            { d: "M4.3 17.1L2.95 8.65C2.82 7.85 3.74 7.34 4.37 7.84L8.25 10.95L11.2 4.75C11.53 4.06 12.47 4.06 12.8 4.75L15.75 10.95L19.63 7.84C20.26 7.34 21.18 7.85 21.05 8.65L19.7 17.1C19.55 18.02 18.76 18.7 17.82 18.7H6.18C5.24 18.7 4.45 18.02 4.3 17.1Z", fill: "url(#G)" },
            { tag: "rect", x: "5.1", y: "19.6", width: "13.8", height: "2.1", rx: "1.05", fill: "url(#G)" },
            { d: "M12 5.4L13.4 9.1L12 8.4L10.6 9.1L12 5.4Z", fill: "#FFFFFF", opacity: "0.32" },
            { d: "M12 10.2L13.7 12.6L12 15L10.3 12.6L12 10.2Z", fill: "#FFFBEB", opacity: "0.95" },
          ]
        ),
      ]);
    }
    if (t === "vip") {
      return el("span", { className: "ep-badge-svg is-vip", title: label }, [
        makeGradientBadgeSvg(
          size,
          { x1: "3", y1: "2", x2: "21", y2: "22", stops: [["0%", "#F5D0FE"], ["46%", "#E879F9"], ["100%", "#9333EA"]] },
          [
            { d: "M7.2 3.4H16.8C17.4 3.4 17.95 3.72 18.25 4.24L21.35 9.3C21.66 9.81 21.6 10.46 21.2 10.91L12.92 20.42C12.43 20.98 11.57 20.98 11.08 20.42L2.8 10.91C2.4 10.46 2.34 9.81 2.65 9.3L5.75 4.24C6.05 3.72 6.6 3.4 7.2 3.4Z", fill: "url(#G)" },
            { d: "M7.6 4.4H16.4L14.5 9.8H9.5L7.6 4.4Z", fill: "#FFFFFF", opacity: "0.28" },
            { d: "M3.8 10.2H9.4L11.7 19.3L3.8 10.2Z", fill: "#FFFFFF", opacity: "0.14" },
            { d: "M14.6 10.2H20.2L12.3 19.3L14.6 10.2Z", fill: "#4C1D95", opacity: "0.24" },
            { d: "M12 6.1L12.75 8.15L14.8 8.9L12.75 9.65L12 11.7L11.25 9.65L9.2 8.9L11.25 8.15L12 6.1Z", fill: "#FFFFFF" },
          ]
        ),
      ]);
    }
    if (t === "early_supporter") {
      return el("span", { className: "ep-badge-svg is-early_supporter", title: label }, [
        makeGradientBadgeSvg(
          size,
          { x1: "3", y1: "2", x2: "21", y2: "22", stops: [["0%", "#A7F3D0"], ["48%", "#10B981"], ["100%", "#047857"]] },
          [
            { d: "M12 2.1C13.15 2.1 14.2 2.75 14.75 3.75L15.4 4.95C15.85 5.75 16.55 6.4 17.38 6.8L18.6 7.38C19.65 7.88 20.32 8.95 20.32 10.12V13.88C20.32 15.05 19.65 16.12 18.6 16.62L17.38 17.2C16.55 17.6 15.85 18.25 15.4 19.05L14.75 20.25C14.2 21.25 13.15 21.9 12 21.9C10.85 21.9 9.8 21.25 9.25 20.25L8.6 19.05C8.15 18.25 7.45 17.6 6.62 17.2L5.4 16.62C4.35 16.12 3.68 15.05 3.68 13.88V10.12C3.68 8.95 4.35 7.88 5.4 7.38L6.62 6.8C7.45 6.4 8.15 5.75 8.6 4.95L9.25 3.75C9.8 2.75 10.85 2.1 12 2.1Z", fill: "url(#G)" },
            { d: "M8.2 6.4C9.4 5.2 10.7 4.6 12 4.6C13.3 4.6 14.6 5.2 15.8 6.4", stroke: "#FFFFFF", "stroke-opacity": "0.28", "stroke-width": "1.2", "stroke-linecap": "round" },
            { d: "M12 6.7L13.45 10.55L17.3 12L13.45 13.45L12 17.3L10.55 13.45L6.7 12L10.55 10.55L12 6.7Z", fill: "#FFFFFF" },
          ]
        ),
      ]);
    }
    if (t === "staff") {
      return el("span", { className: "ep-badge-svg is-staff", title: label }, [
        makeGradientBadgeSvg(
          size,
          { x1: "3", y1: "2", x2: "21", y2: "22", stops: [["0%", "#BAE6FD"], ["46%", "#0EA5E9"], ["100%", "#2563EB"]] },
          [
            { d: "M11.22 2.32C11.72 2.08 12.28 2.08 12.78 2.32L19.12 5.3C19.86 5.65 20.32 6.4 20.32 7.22V11.85C20.32 16.65 17.02 20.22 12.56 21.74C12.2 21.86 11.8 21.86 11.44 21.74C6.98 20.22 3.68 16.65 3.68 11.85V7.22C3.68 6.4 4.14 5.65 4.88 5.3L11.22 2.32Z", fill: "url(#G)" },
            { d: "M12 2.45L5.2 5.65C4.68 5.9 4.35 6.43 4.35 7.01V11.85C4.35 16.12 7.26 19.38 11.75 20.92L12 21V2.45Z", fill: "#FFFFFF", opacity: "0.16" },
            { d: "M8.6 10.6L12 7.8L15.4 10.6", stroke: "#FFFFFF", "stroke-width": "2.05", "stroke-linecap": "round", "stroke-linejoin": "round" },
            { d: "M8.6 14.4L12 11.6L15.4 14.4", stroke: "#FFFFFF", "stroke-width": "2.05", "stroke-linecap": "round", "stroke-linejoin": "round" },
          ]
        ),
      ]);
    }
    return null;
  }

  function isRealWatcherId(id) {
    return typeof id === "string" && /^w_[0-9a-f]{24}$/i.test(id);
  }

  function findWatcherById(id) {
    const list = state.watchersData?.watchers || [];
    return list.find((w) => (w.watcherId || "").toLowerCase() === String(id || "").toLowerCase()) || null;
  }

  async function openWatcherDrawer(u) {
    if (!u || !isRealWatcherId(u.watcherId)) return;
    state.selectedWatcherId = u.watcherId;
    state.watcherDrawerTab = "profile";
    state.watcherDraftBadge = u.badgeTier || "none";
    state.watcherDraftBadgeLabel = u.badgeLabel || "";
    const initialDraftTier = state.watcherDraftBadge;
    const initialDraftLabel = state.watcherDraftBadgeLabel;
    state.watcherDraftNote = u.adminNote || "";
    state.watcherDraftBanHours = 24;
    state.watcherDraftBanReason = "";
    state.watcherDraftBanIp = false;
    state.watcherDraftKickReason = "";
    state.watcherDraftNoticeMsg = "";
    state.watcherDraftNoticeSeverity = "info";
    state.watcherConfirmBan = false;
    state.watcherConfirmResetName = false;
    state.watcherConfirmResetAvatar = false;
    state.watcherHistory = [];
    state.watcherHistoryLoading = true;
    render();

    const res = await apiFetch("/admin/api/watchers/" + encodeURIComponent(u.watcherId) + "/history", { method: "GET" });
    if (state.selectedWatcherId === u.watcherId) {
      state.watcherHistoryLoading = false;
      if (res.data?.ok) {
        state.watcherHistory = res.data.history || [];
        if (res.data.controls) {
          applyControlsToLocalWatcher(u.watcherId, res.data.controls);
          if (state.watcherDraftBadge === initialDraftTier && state.watcherDraftBadgeLabel === initialDraftLabel) {
            state.watcherDraftBadge = res.data.controls.badgeTier || "none";
            state.watcherDraftBadgeLabel = res.data.controls.badgeLabel || "";
          }
        }
      }
      render();
    }
  }

  function closeWatcherDrawer() {
    state.selectedWatcherId = null;
    state.watcherConfirmBan = false;
    state.watcherConfirmResetName = false;
    state.watcherConfirmResetAvatar = false;
    render();
  }

  function applyControlsToLocalWatcher(watcherId, controls) {
    const wd = state.watchersData;
    if (!wd || !Array.isArray(wd.watchers) || !controls) return;
    let verifiedCount = 0;
    let restrictedCount = 0;
    for (const w of wd.watchers) {
      if ((w.watcherId || "").toLowerCase() === watcherId.toLowerCase()) {
        w.badgeTier = controls.badgeTier || "none";
        w.badgeLabel = controls.badgeLabel || "";
        w.moderationStatus = controls.status || "active";
        w.banReason = controls.banReason || "";
        w.banExpiresAtMs = controls.banExpiresAtMs || null;
        w.voiceMuted = Boolean(controls.voiceMuted);
        w.chatMuted = Boolean(controls.chatMuted);
        w.adminNote = controls.adminNote || "";
      }
      if (w.badgeTier && w.badgeTier !== "none") verifiedCount += 1;
      if ((w.moderationStatus && w.moderationStatus !== "active") || w.voiceMuted || w.chatMuted) restrictedCount += 1;
    }
    if (wd.summary) {
      wd.summary.verifiedCount = verifiedCount;
      wd.summary.restrictedCount = restrictedCount;
    }
  }

  async function runWatcherAction(watcherId, payload) {
    if (!isRealWatcherId(watcherId) || state.watcherActionBusy) return false;
    state.watcherActionBusy = true;
    render();
    const res = await apiFetch("/admin/api/watchers/" + encodeURIComponent(watcherId) + "/action", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    state.watcherActionBusy = false;
    if (!res.data?.ok) {
      showToast(res.data?.error || "Action failed", "bad");
      render();
      return false;
    }
    if (res.data.controls) {
      applyControlsToLocalWatcher(watcherId, res.data.controls);
    }
    if (res.data.ipBanned) {
      const target = findWatcherById(watcherId);
      if (target) target.ipBanned = true;
      const ipRes = await apiFetch("/admin/api/ip-bans", { method: "GET" });
      if (ipRes.data?.ok) {
        state.ipBansList = ipRes.data.bans || [];
        if (state.watchersData?.summary) state.watchersData.summary.activeIpBansCount = state.ipBansList.length;
      }
    }
    if (payload.action === "reset_profile") {
      const target = findWatcherById(watcherId);
      if (target) {
        if (payload.resetName) target.username = "Watcher";
        if (payload.resetAvatar) {
          target.avatarId = "snoo-violet";
          target.avatarLabel = "PopBot";
          target.isCustomAvatar = false;
        }
      }
    }
    showToast(res.data.message || "Updated", "ok");
    const hRes = await apiFetch("/admin/api/watchers/" + encodeURIComponent(watcherId) + "/history", { method: "GET" });
    if (state.selectedWatcherId === watcherId && hRes.data?.ok) {
      state.watcherHistory = hRes.data.history || [];
    }
    render();
    return true;
  }

  function formatModActionLabel(action) {
    const map = {
      "watcher.badge": "Badge Updated",
      "watcher.kick": "Session Kicked",
      "watcher.ban": "Account Banned",
      "watcher.suspend": "Account Suspended",
      "watcher.unban": "Restriction Lifted",
      "watcher.mute": "Mute Updated",
      "watcher.notice": "Notice Sent",
      "watcher.reset_profile": "Profile Reset",
      "watcher.note": "Note Updated",
    };
    return map[action] || action;
  }

  function renderModerationTag(u) {
    const tags = [];
    if (u.moderationStatus === "banned") tags.push(el("span", { className: "ep-mod-tag is-banned", text: "Banned" }));
    else if (u.moderationStatus === "suspended") tags.push(el("span", { className: "ep-mod-tag is-suspended", text: "Suspended" }));
    else if (u.voiceMuted || u.chatMuted) {
      const label = u.voiceMuted && u.chatMuted ? "Muted" : u.voiceMuted ? "Voice Muted" : "Chat Muted";
      tags.push(el("span", { className: "ep-mod-tag is-muted", text: label }));
    }
    if (u.ipBanned) tags.push(el("span", { className: "ep-mod-tag is-banned", text: "IP Banned" }));
    if (tags.length === 0) return null;
    if (tags.length === 1) return tags[0];
    return el("span", { style: { display: "inline-flex", gap: "4px", alignItems: "center" } }, tags);
  }

  function renderWatcherDrawer() {
    if (!state.selectedWatcherId) return null;
    const u = findWatcherById(state.selectedWatcherId);
    if (!u) return null;
    const avatarsMap = state.watchersData?.avatars || {};
    const st = formatWatcherStatus(u);
    const isRestricted = u.moderationStatus === "banned" || u.moderationStatus === "suspended";
    const busy = Boolean(state.watcherActionBusy);
    const activeTab = state.watcherDrawerTab || "profile";

    const closeBtn = el("button", {
      type: "button",
      className: "ep-drawer-close",
      "aria-label": "Close drawer",
      onClick: closeWatcherDrawer,
    }, [
      makeSvg(14, [{ d: "M6 6L18 18M18 6L6 18", stroke: "currentColor", "stroke-width": "2", "stroke-linecap": "round" }]),
    ]);

    const copyIdBtn = el("button", {
      type: "button",
      className: "ep-icon-btn-subtle",
      title: "Copy watcher ID",
      "aria-label": "Copy watcher ID",
      onClick: () => copyText(u.watcherId, "Watcher ID copied"),
    }, [
      makeSvg(14, [
        { tag: "rect", x: "9", y: "9", width: "11", height: "11", rx: "2.5", stroke: "currentColor", "stroke-width": "1.7" },
        { d: "M5 15H4.5A1.5 1.5 0 0 1 3 13.5V4.5A1.5 1.5 0 0 1 4.5 3H13.5A1.5 1.5 0 0 1 15 4.5V5", stroke: "currentColor", "stroke-width": "1.7", "stroke-linecap": "round" },
      ]),
    ]);

    const header = el("div", { className: "ep-drawer-head" }, [
      el("div", { style: { display: "flex", alignItems: "center", gap: "12px", minWidth: 0, flex: 1 } }, [
        el("div", { className: "ep-avatar-wrap", style: { width: "46px", height: "46px" } }, [
          el("img", {
            className: "ep-avatar-img",
            src: avatarDataUri(avatarsMap, u.avatarId),
            alt: u.username,
            width: "46",
            height: "46",
            style: { width: "46px", height: "46px" },
          }),
          el("span", { className: "ep-presence-badge is-" + u.statusKind }),
        ]),
        el("div", { style: { minWidth: 0, flex: 1, display: "flex", flexDirection: "column", gap: "2px" } }, [
          el("div", { style: { display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" } }, [
            el("span", { style: { fontSize: "16px", fontWeight: "650", color: "#FFFFFF", letterSpacing: "-0.01em" }, text: u.username }),
            renderBadgeSvg(u.badgeTier, 15, u.badgeLabel),
            u.handle ? el("span", { className: "ep-watcher-handle mono", style: { fontSize: "12px" }, text: "#" + u.handle.split("#")[1] }) : null,
            renderModerationTag(u),
          ]),
          el("div", { style: { fontSize: "12.5px", color: st.textColor, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }, text: st.label + (st.sub && st.sub !== "—" ? " · " + st.sub : "") }),
        ]),
      ]),
      el("div", { style: { display: "flex", alignItems: "center", gap: "4px", flexShrink: 0 } }, [copyIdBtn, closeBtn]),
    ]);

    const tabsBar = el("div", { className: "ep-drawer-tabs" }, [
      renderSegmented(
        "watcher-drawer-tab",
        [
          { value: "profile", label: "Profile" },
          { value: "moderation", label: "Moderation" },
          { value: "activity", label: "Activity" },
        ],
        activeTab,
        (v) => { state.watcherDrawerTab = v; render(); },
        "ep-segmented-sm"
      ),
    ]);

    let bodyChildren = [];

    if (activeTab === "profile") {
      const badgeRows = Object.entries(BADGE_META).map(([tier, meta]) => {
        const selected = state.watcherDraftBadge === tier;
        return el("button", {
          type: "button",
          className: "ep-sheet-row ep-sheet-row-btn" + (selected ? " is-selected" : ""),
          onClick: () => {
            state.watcherDraftBadge = tier;
            render();
          },
        }, [
          el("span", { className: "ep-sheet-row-left" }, [
            tier === "none" ? el("span", { className: "ep-badge-none-dot" }) : renderBadgeSvg(tier, 16),
            el("span", { text: meta.label }),
          ]),
          selected
            ? el("span", { className: "ep-badge-row-check" }, [
                makeSvg(15, [{ d: "M5 12.5L9.5 17L19 7.5", stroke: "currentColor", "stroke-width": "2.2", "stroke-linecap": "round", "stroke-linejoin": "round" }]),
              ])
            : null,
        ]);
      });

      const badgeLabelRow = state.watcherDraftBadge !== "none"
        ? el("div", { className: "ep-sheet-divider" }, [
            el("input", {
              type: "text",
              className: "ep-sheet-input",
              placeholder: "Custom title (optional, e.g. Beta Host)",
              value: state.watcherDraftBadgeLabel,
              maxLength: 32,
              onInput: (e) => { state.watcherDraftBadgeLabel = e.target.value; },
            }),
          ])
        : null;

      bodyChildren = [
        el("div", { className: "ep-sheet-section" }, [
          el("div", { className: "ep-sheet-title", text: "Verification badge" }),
          el("div", { className: "ep-sheet-group" }, [
            ...badgeRows,
            badgeLabelRow,
            el("div", { className: "ep-sheet-footer ep-sheet-footer-end" }, [
              el("button", {
                type: "button",
                className: "ep-btn-solid ep-btn-sm ep-press",
                disabled: busy,
                onClick: () => runWatcherAction(u.watcherId, {
                  action: "set_badge",
                  badgeTier: state.watcherDraftBadge,
                  badgeLabel: state.watcherDraftBadgeLabel,
                }),
              }, "Save Badge"),
            ]),
          ]),
        ]),
        el("div", { className: "ep-sheet-section" }, [
          el("div", { className: "ep-sheet-title", text: "Direct notice" }),
          el("div", { className: "ep-sheet-group" }, [
            el("textarea", {
              className: "ep-sheet-textarea",
              placeholder: "Write a message or warning…",
              value: state.watcherDraftNoticeMsg,
              maxLength: 280,
              onInput: (e) => { state.watcherDraftNoticeMsg = e.target.value; },
            }),
            el("div", { className: "ep-sheet-footer" }, [
              renderSegmented(
                "notice-sev",
                [{ value: "info", label: "Info" }, { value: "warning", label: "Warning" }],
                state.watcherDraftNoticeSeverity,
                (v) => { state.watcherDraftNoticeSeverity = v; render(); },
                "ep-segmented-sm"
              ),
              el("button", {
                type: "button",
                className: "ep-btn-solid ep-btn-sm ep-press",
                disabled: busy,
                onClick: async () => {
                  const ok = await runWatcherAction(u.watcherId, {
                    action: "send_notice",
                    message: state.watcherDraftNoticeMsg,
                    severity: state.watcherDraftNoticeSeverity,
                  });
                  if (ok) { state.watcherDraftNoticeMsg = ""; render(); }
                },
              }, "Send"),
            ]),
          ]),
        ]),
        el("div", { className: "ep-sheet-section" }, [
          el("div", { className: "ep-sheet-title", text: "Private note" }),
          el("div", { className: "ep-sheet-group" }, [
            el("textarea", {
              className: "ep-sheet-textarea",
              placeholder: "Internal note visible only to admins…",
              value: state.watcherDraftNote,
              maxLength: 400,
              onInput: (e) => { state.watcherDraftNote = e.target.value; },
            }),
            el("div", { className: "ep-sheet-footer" }, [
              el("span", { className: "ep-sheet-hint", text: "Admins only" }),
              el("button", {
                type: "button",
                className: "ep-btn-glass ep-press",
                disabled: busy,
                style: { height: "30px", padding: "0 12px", fontSize: "12px" },
                onClick: () => runWatcherAction(u.watcherId, { action: "set_note", adminNote: state.watcherDraftNote }),
              }, "Save Note"),
            ]),
          ]),
        ]),
      ];
    } else if (activeTab === "moderation") {
      const ipBanStatusRow = u.ipBanned && u.lastIpHash
        ? el("div", { className: "ep-sheet-row" }, [
            el("div", { style: { minWidth: 0 } }, [
              el("div", { style: { fontSize: "13px", fontWeight: "500", color: "#FECDD3" }, text: "Network IP banned" }),
              el("div", { className: "ep-sheet-row-desc mono", text: "hash " + u.lastIpHash.slice(0, 10) + "…" }),
            ]),
            el("button", {
              type: "button",
              className: "ep-btn-inline-reset",
              disabled: busy,
              onClick: async () => {
                state.watcherActionBusy = true;
                render();
                const res = await apiFetch("/admin/api/ip-bans/" + encodeURIComponent(u.lastIpHash), { method: "DELETE" });
                state.watcherActionBusy = false;
                if (res.data?.ok) {
                  u.ipBanned = false;
                  state.ipBansList = state.ipBansList.filter((b) => b.ipHash !== u.lastIpHash);
                  if (state.watchersData?.summary) state.watchersData.summary.activeIpBansCount = state.ipBansList.length;
                  showToast("IP ban lifted", "ok");
                } else {
                  showToast(res.data?.error || "Failed to lift IP ban", "bad");
                }
                render();
              },
            }, "Lift IP Ban"),
          ])
        : null;

      const restrictionContent = isRestricted
        ? el("div", { style: { display: "flex", flexDirection: "column", gap: "10px" } }, [
            el("div", { className: "ep-restriction-box" }, [
              el("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" } }, [
                el("span", { style: { fontWeight: "600", fontSize: "13.5px", color: "#FECDD3" }, text: u.moderationStatus === "banned" ? "Permanently banned" : "Temporarily suspended" }),
                renderModerationTag(u),
              ]),
              u.banReason ? el("div", { style: { fontSize: "12.5px", color: "#E4E4E7" }, text: u.banReason }) : null,
              u.banExpiresAtMs ? el("div", { style: { fontSize: "12px", color: "#A1A1AA" }, text: "Expires " + new Date(u.banExpiresAtMs).toLocaleString() }) : null,
              el("button", {
                type: "button",
                className: "ep-btn-inline-reset",
                disabled: busy,
                style: { alignSelf: "flex-start", height: "32px" },
                onClick: () => runWatcherAction(u.watcherId, { action: "unban" }),
              }, "Lift Restriction"),
            ]),
            ipBanStatusRow ? el("div", { className: "ep-sheet-group" }, [ipBanStatusRow]) : null,
          ])
        : el("div", { className: "ep-sheet-group" }, [
            el("div", { className: "ep-sheet-seg-wrap" }, [
              renderSegmented(
                "watcher-ban-dur",
                [
                  { value: 1, label: "1h" },
                  { value: 24, label: "24h" },
                  { value: 168, label: "7d" },
                  { value: 720, label: "30d" },
                  { value: 0, label: "Perm" },
                ],
                state.watcherDraftBanHours,
                (v) => { state.watcherDraftBanHours = Number(v); state.watcherConfirmBan = false; render(); },
                "ep-segmented-sm"
              ),
            ]),
            el("div", { className: "ep-sheet-divider" }, [
              el("input", {
                type: "text",
                className: "ep-sheet-input",
                placeholder: "Reason (optional)…",
                value: state.watcherDraftBanReason,
                maxLength: 200,
                onInput: (e) => { state.watcherDraftBanReason = e.target.value; },
              }),
            ]),
            u.lastIpHash && !u.ipBanned
              ? el("div", { className: "ep-sheet-row ep-sheet-divider" }, [
                  el("div", {}, [
                    el("div", { style: { fontSize: "13px", fontWeight: "500", color: "#F4F4F5" }, text: "Also ban network IP" }),
                    el("div", { className: "ep-sheet-row-desc", text: "Blocks new accounts from this network" }),
                  ]),
                  el("button", {
                    type: "button",
                    className: "ep-switch" + (state.watcherDraftBanIp ? " is-on" : ""),
                    role: "switch",
                    "aria-checked": state.watcherDraftBanIp ? "true" : "false",
                    "aria-label": "Also ban network IP",
                    onClick: () => { state.watcherDraftBanIp = !state.watcherDraftBanIp; render(); },
                  }),
                ])
              : null,
            ipBanStatusRow,
            el("div", { className: "ep-sheet-footer ep-sheet-footer-end" }, [
              el("button", {
                type: "button",
                className: "ep-btn-ghost-danger ep-press" + (state.watcherConfirmBan ? " is-confirm" : ""),
                disabled: busy,
                style: { height: "32px", fontSize: "12.5px" },
                onClick: async () => {
                  if (!state.watcherConfirmBan) {
                    state.watcherConfirmBan = true;
                    render();
                    return;
                  }
                  state.watcherConfirmBan = false;
                  const ok = await runWatcherAction(u.watcherId, {
                    action: "ban",
                    durationHours: state.watcherDraftBanHours,
                    reason: state.watcherDraftBanReason,
                    banIp: Boolean(state.watcherDraftBanIp),
                  });
                  if (ok) { state.watcherDraftBanIp = false; state.watcherDraftBanReason = ""; render(); }
                },
              }, state.watcherConfirmBan ? "Confirm " + (state.watcherDraftBanHours === 0 ? "Ban" : "Suspension") : (state.watcherDraftBanHours === 0 ? "Ban Account" : "Suspend Account")),
            ]),
          ]);

      bodyChildren = [
        el("div", { className: "ep-sheet-section" }, [
          el("div", { className: "ep-sheet-title", text: "Permissions" }),
          el("div", { className: "ep-sheet-group" }, [
            el("div", { className: "ep-sheet-row" }, [
              el("div", {}, [
                el("div", { style: { fontSize: "13.5px", fontWeight: "500", color: "#F4F4F5" }, text: "Mute voice" }),
                el("div", { className: "ep-sheet-row-desc", text: "Blocks joining voice lounges" }),
              ]),
              el("button", {
                type: "button",
                className: "ep-switch" + (u.voiceMuted ? " is-on" : ""),
                role: "switch",
                "aria-checked": u.voiceMuted ? "true" : "false",
                "aria-label": "Mute voice",
                disabled: busy,
                onClick: () => runWatcherAction(u.watcherId, { action: "set_mute", voiceMuted: !u.voiceMuted }),
              }),
            ]),
            el("div", { className: "ep-sheet-row" }, [
              el("div", {}, [
                el("div", { style: { fontSize: "13.5px", fontWeight: "500", color: "#F4F4F5" }, text: "Mute party chat" }),
                el("div", { className: "ep-sheet-row-desc", text: "Blocks messages and voice notes" }),
              ]),
              el("button", {
                type: "button",
                className: "ep-switch" + (u.chatMuted ? " is-on" : ""),
                role: "switch",
                "aria-checked": u.chatMuted ? "true" : "false",
                "aria-label": "Mute party chat",
                disabled: busy,
                onClick: () => runWatcherAction(u.watcherId, { action: "set_mute", chatMuted: !u.chatMuted }),
              }),
            ]),
            u.online
              ? el("div", { className: "ep-sheet-row" }, [
                  el("div", { style: { flex: 1, minWidth: 0 } }, [
                    el("input", {
                      type: "text",
                      className: "ep-sheet-input",
                      style: { padding: "2px 0" },
                      placeholder: "Disconnect reason (optional)…",
                      value: state.watcherDraftKickReason,
                      maxLength: 160,
                      onInput: (e) => { state.watcherDraftKickReason = e.target.value; },
                    }),
                  ]),
                  el("button", {
                    type: "button",
                    className: "ep-btn-inline-reset",
                    disabled: busy,
                    onClick: async () => {
                      const ok = await runWatcherAction(u.watcherId, {
                        action: "kick",
                        reason: state.watcherDraftKickReason,
                      });
                      if (ok) { state.watcherDraftKickReason = ""; render(); }
                    },
                  }, "Kick"),
                ])
              : el("div", { className: "ep-sheet-row" }, [
                  el("div", {}, [
                    el("div", { style: { fontSize: "13.5px", fontWeight: "500", color: "#A1A1AA" }, text: "Disconnect session" }),
                    el("div", { className: "ep-sheet-row-desc", text: "Watcher is currently offline" }),
                  ]),
                  el("span", { className: "ep-sheet-hint", text: "Offline" }),
                ]),
          ]),
        ]),
        el("div", { className: "ep-sheet-section" }, [
          el("div", { className: "ep-sheet-title", text: "Account restriction" }),
          restrictionContent,
        ]),
        el("div", { className: "ep-sheet-section" }, [
          el("div", { className: "ep-sheet-title", text: "Profile hygiene" }),
          el("div", { className: "ep-sheet-group" }, [
            el("div", { className: "ep-sheet-row" }, [
              el("div", {}, [
                el("div", { style: { fontSize: "13.5px", fontWeight: "500", color: "#F4F4F5" }, text: "Reset display name" }),
                el("div", { className: "ep-sheet-row-desc", text: 'Reverts to "Watcher"' }),
              ]),
              el("button", {
                type: "button",
                className: "ep-btn-inline-reset" + (state.watcherConfirmResetName ? " is-confirm" : ""),
                disabled: busy,
                onClick: async () => {
                  if (!state.watcherConfirmResetName) { state.watcherConfirmResetName = true; render(); return; }
                  state.watcherConfirmResetName = false;
                  await runWatcherAction(u.watcherId, { action: "reset_profile", resetName: true });
                },
              }, state.watcherConfirmResetName ? "Confirm" : "Reset"),
            ]),
            el("div", { className: "ep-sheet-row" }, [
              el("div", {}, [
                el("div", { style: { fontSize: "13.5px", fontWeight: "500", color: "#F4F4F5" }, text: "Reset avatar" }),
                el("div", { className: "ep-sheet-row-desc", text: "Reverts to PopBot default" }),
              ]),
              el("button", {
                type: "button",
                className: "ep-btn-inline-reset" + (state.watcherConfirmResetAvatar ? " is-confirm" : ""),
                disabled: busy,
                onClick: async () => {
                  if (!state.watcherConfirmResetAvatar) { state.watcherConfirmResetAvatar = true; render(); return; }
                  state.watcherConfirmResetAvatar = false;
                  await runWatcherAction(u.watcherId, { action: "reset_profile", resetAvatar: true });
                },
              }, state.watcherConfirmResetAvatar ? "Confirm" : "Reset"),
            ]),
          ]),
        ]),
      ];
    } else {
      bodyChildren = [
        el("div", { className: "ep-sheet-section" }, [
          el("div", { className: "ep-sheet-title", text: "Recent moderation history" }),
          el("div", { className: "ep-sheet-group" },
            state.watcherHistoryLoading
              ? [el("div", { className: "ep-sheet-row", style: { color: "#71717A", fontSize: "13px" }, text: "Loading history…" })]
              : state.watcherHistory.length === 0
                ? [el("div", { className: "ep-sheet-row", style: { color: "#71717A", fontSize: "13px" }, text: "No actions recorded yet." })]
                : state.watcherHistory.map((h) =>
                    el("div", { className: "ep-sheet-history-row" }, [
                      el("div", { style: { display: "flex", justifyContent: "space-between", gap: "8px" } }, [
                        el("span", { style: { fontWeight: "600", color: "#F4F4F5" }, text: formatModActionLabel(h.action) }),
                        el("span", { className: "num", style: { fontSize: "11.5px", color: "#71717A" }, text: fmtRelTime(h.tsMs) }),
                      ]),
                      h.detail ? el("div", { style: { color: "#A1A1AA" }, text: h.detail }) : null,
                      el("div", { style: { fontSize: "11.5px", color: "#62626E" }, text: h.actorEmail }),
                    ])
                  )
          ),
        ]),
      ];
    }

    const panel = el("div", { className: "ep-drawer-panel", onClick: (e) => e.stopPropagation() }, [
      header,
      tabsBar,
      el("div", { className: "ep-drawer-body" }, bodyChildren),
    ]);

    return el("div", { className: "ep-drawer-backdrop", onClick: closeWatcherDrawer }, [panel]);
  }

  function renderBroadcastDrawer() {
    if (!state.broadcastDrawerOpen) return null;
    const bc = state.broadcastsData || { active: null, broadcasts: [] };
    const active = bc.active;
    const busy = Boolean(state.broadcastBusy);
    const isWarn = state.broadcastDraftSeverity === "warning";

    const previewCard = el("div", { className: "ep-broadcast-preview" + (isWarn ? " is-warning" : "") }, [
      el("div", { className: "ep-broadcast-preview-icon" }, [
        makeSvg(15, isWarn
          ? [{ d: "M12 4L20 18.5H4L12 4Z", stroke: "currentColor", "stroke-width": "1.8", "stroke-linejoin": "round" }, { d: "M12 9.5V13M12 16H12.01", stroke: "currentColor", "stroke-width": "1.9", "stroke-linecap": "round" }]
          : [{ d: "M4.9 19.1A10 10 0 0 1 4.9 4.9M19.1 4.9A10 10 0 0 1 19.1 19.1M8.5 15.5A5 5 0 0 1 8.5 8.5M15.5 8.5A5 5 0 0 1 15.5 15.5", stroke: "currentColor", "stroke-width": "1.7", "stroke-linecap": "round" }, { tag: "circle", cx: "12", cy: "12", r: "1.6", fill: "currentColor" }]
        ),
      ]),
      el("div", { style: { minWidth: 0, flex: 1 } }, [
        el("div", { style: { fontSize: "13px", fontWeight: "600", color: "#FFFFFF" }, text: state.broadcastDraftTitle.trim() || "Announcement" }),
        el("div", { style: { fontSize: "12.5px", color: "#C4C4CC", marginTop: "2px", lineHeight: "1.45" }, text: state.broadcastDraftMsg.trim() || "Message preview for watchers" }),
      ]),
    ]);

    const activeCard = active
      ? el("div", { className: "ep-broadcast-active-card" + (active.severity === "warning" ? " is-warning" : "") }, [
          el("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" } }, [
            el("div", { style: { display: "flex", alignItems: "center", gap: "7px", fontSize: "12px", fontWeight: "600", color: active.severity === "warning" ? "#FCD34D" : "#6EE7B7" } }, [
              el("span", { className: "ep-live-dot-mini", style: active.severity === "warning" ? { background: "#FBBF24", boxShadow: "none", animation: "none" } : {} }),
              el("span", { text: "Live now" }),
            ]),
            el("span", { className: "num", style: { fontSize: "11.5px", color: "#A1A1AA" }, text: fmtNum(active.deliveredLive || 0) + " live" }),
          ]),
          el("div", { style: { fontSize: "13.5px", fontWeight: "600", color: "#FFFFFF" }, text: active.title }),
          el("div", { style: { fontSize: "12.5px", color: "#D4D4D8", lineHeight: "1.45" }, text: active.message }),
          el("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", marginTop: "2px" } }, [
            el("span", { style: { fontSize: "11.5px", color: "#8A8A98" }, text: active.expiresAtMs ? "Ends " + new Date(active.expiresAtMs).toLocaleString() : "Active" }),
            el("button", {
              type: "button",
              className: "ep-btn-inline-reset" + (state.broadcastConfirmEnd ? " is-confirm" : ""),
              disabled: busy,
              onClick: async () => {
                if (!state.broadcastConfirmEnd) {
                  state.broadcastConfirmEnd = true;
                  render();
                  return;
                }
                state.broadcastConfirmEnd = false;
                state.broadcastBusy = true;
                render();
                const res = await apiFetch("/admin/api/broadcasts/" + encodeURIComponent(active.id), { method: "DELETE" });
                state.broadcastBusy = false;
                if (res.data?.ok) {
                  const listRes = await apiFetch("/admin/api/broadcasts", { method: "GET" });
                  if (listRes.data?.ok) state.broadcastsData = listRes.data;
                  showToast("Broadcast ended", "ok");
                } else {
                  showToast(res.data?.error || "Could not end broadcast", "bad");
                }
                render();
              },
            }, state.broadcastConfirmEnd ? "Confirm End?" : "End"),
          ]),
        ])
      : null;

    const historyItems = (bc.broadcasts || []).map((b) =>
      el("div", { className: "ep-sheet-history-row" }, [
        el("div", { style: { display: "flex", justifyContent: "space-between", gap: "8px" } }, [
          el("span", { style: { fontWeight: "600", color: "#F4F4F5" }, text: b.title }),
          el("span", { style: { fontSize: "11.5px", color: b.active ? "#6EE7B7" : "#71717A" }, text: b.active ? "Active" : "Ended" }),
        ]),
        el("div", { style: { color: "#A1A1AA" }, text: b.message }),
        el("div", { className: "num", style: { fontSize: "11.5px", color: "#62626E" }, text: fmtNum(b.deliveredLive || 0) + " live · " + fmtRelTime(b.createdAtMs) }),
      ])
    );

    const panel = el("div", { className: "ep-drawer-panel", onClick: (e) => e.stopPropagation() }, [
      el("div", { className: "ep-drawer-head ep-drawer-head-plain" }, [
        el("div", {}, [
          el("h2", { style: { margin: 0, fontSize: "17px", fontWeight: "650", color: "#FFFFFF", letterSpacing: "-0.01em" }, text: "Global Broadcast" }),
          el("p", { style: { margin: "3px 0 0", fontSize: "12.5px", color: "#8E8E9B" }, text: "Reaches all online and incoming watchers" }),
        ]),
        el("button", { type: "button", className: "ep-drawer-close", "aria-label": "Close broadcast drawer", onClick: () => { state.broadcastDrawerOpen = false; state.broadcastConfirmEnd = false; render(); } }, [
          makeSvg(14, [{ d: "M6 6L18 18M18 6L6 18", stroke: "currentColor", "stroke-width": "2", "stroke-linecap": "round" }]),
        ]),
      ]),
      el("div", { className: "ep-drawer-body" }, [
        activeCard,
        el("div", { className: "ep-sheet-section" }, [
          el("div", { className: "ep-sheet-title", text: "Announcement" }),
          el("div", { className: "ep-sheet-group" }, [
            el("input", {
              type: "text",
              className: "ep-sheet-input",
              placeholder: "Title (e.g. New Update v0.5.1)",
              value: state.broadcastDraftTitle,
              maxLength: 64,
              onInput: (e) => {
                state.broadcastDraftTitle = e.target.value;
                const t = previewCard.querySelector("div > div:first-child");
                if (t) t.textContent = e.target.value.trim() || "Announcement";
              },
            }),
            el("div", { className: "ep-sheet-divider" }, [
              el("textarea", {
                className: "ep-sheet-textarea",
                placeholder: "Write your message…",
                value: state.broadcastDraftMsg,
                maxLength: 280,
                onInput: (e) => {
                  state.broadcastDraftMsg = e.target.value;
                  const m = previewCard.querySelector("div > div:last-child");
                  if (m) m.textContent = e.target.value.trim() || "Message preview for watchers";
                },
              }),
            ]),
            el("div", { className: "ep-sheet-divider ep-sheet-seg-wrap" }, [
              renderSegmented(
                "bc-dur",
                [
                  { value: 1, label: "1h" },
                  { value: 6, label: "6h" },
                  { value: 24, label: "24h" },
                  { value: 72, label: "3d" },
                  { value: 168, label: "7d" },
                ],
                state.broadcastDraftHours,
                (v) => { state.broadcastDraftHours = Number(v); render(); },
                "ep-segmented-sm"
              ),
            ]),
            el("div", { className: "ep-sheet-footer" }, [
              renderSegmented(
                "bc-sev",
                [{ value: "info", label: "Info" }, { value: "warning", label: "Warning" }],
                state.broadcastDraftSeverity,
                (v) => { state.broadcastDraftSeverity = v; render(); },
                "ep-segmented-sm"
              ),
              el("button", {
                type: "button",
                className: "ep-btn-solid ep-btn-sm ep-press",
                disabled: busy,
                onClick: async () => {
                  if (!state.broadcastDraftMsg.trim()) {
                    showToast("Write a broadcast message first", "bad");
                    return;
                  }
                  state.broadcastBusy = true;
                  render();
                  const res = await apiFetch("/admin/api/broadcasts", {
                    method: "POST",
                    body: JSON.stringify({
                      title: state.broadcastDraftTitle,
                      message: state.broadcastDraftMsg,
                      severity: state.broadcastDraftSeverity,
                      durationHours: state.broadcastDraftHours,
                    }),
                  });
                  state.broadcastBusy = false;
                  if (res.data?.ok) {
                    state.broadcastDraftTitle = "";
                    state.broadcastDraftMsg = "";
                    const listRes = await apiFetch("/admin/api/broadcasts", { method: "GET" });
                    if (listRes.data?.ok) state.broadcastsData = listRes.data;
                    showToast(res.data.message || "Broadcast sent", "ok");
                  } else {
                    showToast(res.data?.error || "Broadcast failed", "bad");
                  }
                  render();
                },
              }, busy ? "Sending…" : "Send"),
            ]),
          ]),
        ]),
        el("div", { className: "ep-sheet-section" }, [
          el("div", { className: "ep-sheet-title", text: "Preview" }),
          previewCard,
        ]),
        el("div", { className: "ep-sheet-section" }, [
          el("div", { className: "ep-sheet-title", text: "Recent broadcasts" }),
          el("div", { className: "ep-sheet-group" },
            historyItems.length > 0
              ? historyItems
              : [el("div", { className: "ep-sheet-row", style: { color: "#71717A", fontSize: "13px" }, text: "No broadcasts sent yet." })]
          ),
        ]),
      ]),
    ]);
    return el("div", { className: "ep-drawer-backdrop", onClick: () => { state.broadcastDrawerOpen = false; render(); } }, [panel]);
  }

  function renderIpBansDrawer() {
    if (!state.ipBansDrawerOpen) return null;
    const bans = state.ipBansList || [];
    const busy = Boolean(state.ipBanBusy);

    const panel = el("div", { className: "ep-drawer-panel", onClick: (e) => e.stopPropagation() }, [
      el("div", { className: "ep-drawer-head ep-drawer-head-plain" }, [
        el("div", {}, [
          el("h2", { style: { margin: 0, fontSize: "17px", fontWeight: "650", color: "#FFFFFF", letterSpacing: "-0.01em" }, text: "IP & Network Bans" }),
          el("p", { style: { margin: "3px 0 0", fontSize: "12.5px", color: "#8E8E9B" }, text: "Blocked at the edge using salted SHA-256 hashes" }),
        ]),
        el("button", { type: "button", className: "ep-drawer-close", "aria-label": "Close IP bans drawer", onClick: () => { state.ipBansDrawerOpen = false; render(); } }, [
          makeSvg(14, [{ d: "M6 6L18 18M18 6L6 18", stroke: "currentColor", "stroke-width": "2", "stroke-linecap": "round" }]),
        ]),
      ]),
      el("div", { className: "ep-drawer-body" }, [
        el("div", { className: "ep-sheet-section" }, [
          el("div", { className: "ep-sheet-title", text: "Block network" }),
          el("div", { className: "ep-sheet-group" }, [
            el("input", {
              type: "text",
              className: "ep-sheet-input",
              placeholder: "IP address (e.g. 203.0.113.5) or hash",
              value: state.ipBanDraftInput,
              onInput: (e) => { state.ipBanDraftInput = e.target.value; },
            }),
            el("div", { className: "ep-sheet-divider" }, [
              el("input", {
                type: "text",
                className: "ep-sheet-input",
                placeholder: "Reason (optional)…",
                value: state.ipBanDraftReason,
                maxLength: 200,
                onInput: (e) => { state.ipBanDraftReason = e.target.value; },
              }),
            ]),
            el("div", { className: "ep-sheet-divider ep-sheet-seg-wrap" }, [
              renderSegmented(
                "ip-ban-dur",
                [
                  { value: 24, label: "24h" },
                  { value: 168, label: "7d" },
                  { value: 720, label: "30d" },
                  { value: 0, label: "Permanent" },
                ],
                state.ipBanDraftHours,
                (v) => { state.ipBanDraftHours = Number(v); render(); },
                "ep-segmented-sm"
              ),
            ]),
            el("div", { className: "ep-sheet-footer ep-sheet-footer-end" }, [
              el("button", {
                type: "button",
                className: "ep-btn-ghost-danger ep-press",
                disabled: busy,
                style: { height: "32px", fontSize: "12.5px" },
                onClick: async () => {
                  if (!state.ipBanDraftInput.trim()) {
                    showToast("Enter an IP address or hash", "bad");
                    return;
                  }
                  state.ipBanBusy = true;
                  render();
                  const res = await apiFetch("/admin/api/ip-bans", {
                    method: "POST",
                    body: JSON.stringify({
                      rawIp: state.ipBanDraftInput.trim(),
                      reason: state.ipBanDraftReason,
                      durationHours: state.ipBanDraftHours,
                    }),
                  });
                  state.ipBanBusy = false;
                  if (res.data?.ok) {
                    state.ipBanDraftInput = "";
                    state.ipBanDraftReason = "";
                    const [ipRes, wRes] = await Promise.all([
                      apiFetch("/admin/api/ip-bans", { method: "GET" }),
                      apiFetch("/admin/api/watchers", { method: "GET" }),
                    ]);
                    if (ipRes.data?.ok) state.ipBansList = ipRes.data.bans || [];
                    if (wRes.data?.ok) state.watchersData = wRes.data;
                    showToast(res.data.message || "IP banned", "ok");
                  } else {
                    showToast(res.data?.error || "Could not add IP ban", "bad");
                  }
                  render();
                },
              }, busy ? "Banning…" : "Add IP Ban"),
            ]),
          ]),
        ]),
        el("div", { className: "ep-sheet-section" }, [
          el("div", { className: "ep-sheet-title", text: "Active bans" + (bans.length > 0 ? " (" + fmtNum(bans.length) + ")" : "") }),
          el("div", { className: "ep-sheet-group" },
            bans.length === 0
              ? [el("div", { className: "ep-sheet-row", style: { color: "#71717A", fontSize: "13px" }, text: "No active IP bans." })]
              : bans.map((b) =>
                  el("div", { className: "ep-sheet-row" }, [
                    el("div", { style: { minWidth: 0, flex: 1, display: "flex", flexDirection: "column", gap: "2px" } }, [
                      el("div", { style: { display: "flex", alignItems: "center", gap: "7px", flexWrap: "wrap" } }, [
                        el("span", { className: "mono", style: { fontSize: "13px", fontWeight: "600", color: "#FFFFFF" }, text: b.ipHash.slice(0, 12) + "…" }),
                        b.sourceUsername ? el("span", { style: { fontSize: "12px", color: "#A1A1AA" }, text: b.sourceUsername }) : null,
                      ]),
                      b.reason ? el("div", { style: { fontSize: "12.5px", color: "#D4D4D8" }, text: b.reason }) : null,
                      el("div", { style: { fontSize: "11.5px", color: "#71717A" }, text: (b.expiresAtMs ? "Expires " + new Date(b.expiresAtMs).toLocaleString() : "Permanent") + (b.createdBy ? " · " + b.createdBy : "") }),
                    ]),
                    el("button", {
                      type: "button",
                      className: "ep-btn-inline-reset",
                      disabled: busy,
                      onClick: async () => {
                        state.ipBanBusy = true;
                        render();
                        const res = await apiFetch("/admin/api/ip-bans/" + encodeURIComponent(b.ipHash), { method: "DELETE" });
                        state.ipBanBusy = false;
                        if (res.data?.ok) {
                          state.ipBansList = state.ipBansList.filter((item) => item.ipHash !== b.ipHash);
                          const wRes = await apiFetch("/admin/api/watchers", { method: "GET" });
                          if (wRes.data?.ok) state.watchersData = wRes.data;
                          showToast("IP ban lifted", "ok");
                        } else {
                          showToast(res.data?.error || "Could not lift ban", "bad");
                        }
                        render();
                      },
                    }, "Lift"),
                  ])
                )
          ),
        ]),
      ]),
    ]);
    return el("div", { className: "ep-drawer-backdrop", onClick: () => { state.ipBansDrawerOpen = false; render(); } }, [panel]);
  }

  function makeSvg(size, paths) {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("width", String(size));
    svg.setAttribute("height", String(size));
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("aria-hidden", "true");
    for (let i = 0; i < paths.length; i++) {
      const def = paths[i];
      const node = document.createElementNS(SVG_NS, def.tag || "path");
      for (const [k, v] of Object.entries(def)) {
        if (k !== "tag") node.setAttribute(k, String(v));
      }
      svg.appendChild(node);
    }
    return svg;
  }

  function brandIconImg(size) {
    const img = document.createElement("img");
    img.src = "/images/app-icon.png";
    img.width = size;
    img.height = size;
    img.alt = "";
    img.className = "ep-brand-img";
    img.draggable = false;
    img.addEventListener("error", () => {
      const fallback = makeSvg(size, [
        { tag: "rect", x: "3", y: "3", width: "18", height: "18", rx: "5", fill: "rgba(124,58,237,0.35)", stroke: "#C4B5FD", "stroke-width": "1.6" },
        { d: "M10 8.5L16 12L10 15.5V8.5Z", fill: "#F4F4F6" },
      ]);
      img.replaceWith(fallback);
    }, { once: true });
    return img;
  }

  const ICONS = {
    overview: (s = 14, active = false) => makeSvg(s, [
      { d: "M4 10.6L12 4.2L20 10.6V18.5C20 19.3 19.3 20 18.5 20H14.5V15.2C14.5 14.3 13.8 13.6 12.9 13.6H11.1C10.2 13.6 9.5 14.3 9.5 15.2V20H5.5C4.7 20 4 19.3 4 18.5V10.6Z", fill: active ? "rgba(196,181,253,0.18)" : "none", stroke: active ? "#DDD6FE" : "currentColor", "stroke-width": "1.75", "stroke-linejoin": "round" },
    ]),
    watchers: (s = 14, active = false) => makeSvg(s, [
      { tag: "circle", cx: "9.4", cy: "8.5", r: "3.1", fill: active ? "rgba(196,181,253,0.18)" : "none", stroke: active ? "#DDD6FE" : "currentColor", "stroke-width": "1.75" },
      { d: "M3.8 19C4.2 15.8 6.4 14 9.4 14C12.4 14 14.6 15.8 15 19", fill: active ? "rgba(196,181,253,0.18)" : "none", stroke: active ? "#DDD6FE" : "currentColor", "stroke-width": "1.75", "stroke-linecap": "round", "stroke-linejoin": "round" },
      { tag: "circle", cx: "16.9", cy: "9.6", r: "2.3", stroke: active ? "#DDD6FE" : "currentColor", "stroke-width": "1.65" },
      { d: "M16.5 14.4C18.5 14.7 19.9 16 20.3 18.8", stroke: active ? "#DDD6FE" : "currentColor", "stroke-width": "1.65", "stroke-linecap": "round" },
    ]),
    releases: (s = 14) => makeSvg(s, [
      { d: "M12 3.2L19.4 7.4V16.6L12 20.8L4.6 16.6V7.4L12 3.2Z", fill: "currentColor", "fill-opacity": "0.12", stroke: "currentColor", "stroke-width": "1.7", "stroke-linejoin": "round" },
      { d: "M4.6 7.4L12 11.6L19.4 7.4M12 11.6V20.8", stroke: "currentColor", "stroke-width": "1.65", "stroke-linecap": "round", "stroke-linejoin": "round" },
      { d: "M8.5 5.2L15.5 9.2", stroke: "currentColor", "stroke-width": "1.55", "stroke-linecap": "round", "stroke-opacity": "0.75" },
    ]),
    engagement: (s = 14) => makeSvg(s, [
      { tag: "rect", x: "4.5", y: "12.5", width: "3.2", height: "7", rx: "1.6", fill: "currentColor", "fill-opacity": "0.16", stroke: "currentColor", "stroke-width": "1.55" },
      { tag: "rect", x: "10.4", y: "8.5", width: "3.2", height: "11", rx: "1.6", fill: "currentColor", "fill-opacity": "0.24", stroke: "currentColor", "stroke-width": "1.55" },
      { tag: "rect", x: "16.3", y: "5", width: "3.2", height: "14.5", rx: "1.6", fill: "currentColor", "fill-opacity": "0.16", stroke: "currentColor", "stroke-width": "1.55" },
    ]),
    diagnostics: (s = 14) => makeSvg(s, [
      { tag: "rect", x: "3.5", y: "5", width: "17", height: "14", rx: "4", fill: "currentColor", "fill-opacity": "0.10", stroke: "currentColor", "stroke-width": "1.7" },
      { d: "M6.8 12.2H9.3L10.9 8.8L13.1 15.2L14.7 12.2H17.2", stroke: "currentColor", "stroke-width": "1.75", "stroke-linecap": "round", "stroke-linejoin": "round" },
    ]),
    bugs: (s = 14, active = false) => makeSvg(s, [
      { d: "M9.5 7.5C9.5 6.1 10.6 5 12 5C13.4 5 14.5 6.1 14.5 7.5", stroke: active ? "#DDD6FE" : "currentColor", "stroke-width": "1.75", "stroke-linecap": "round" },
      { tag: "rect", x: "7.5", y: "7.5", width: "9", height: "11.5", rx: "4.5", fill: active ? "rgba(196,181,253,0.18)" : "none", stroke: active ? "#DDD6FE" : "currentColor", "stroke-width": "1.75" },
      { d: "M12 10V19M9.5 5.2L8 3.6M14.5 5.2L16 3.6M7.5 11.2H5M16.5 11.2H19M7.5 15.2H5.4M16.5 15.2H18.6", stroke: active ? "#DDD6FE" : "currentColor", "stroke-width": "1.65", "stroke-linecap": "round" },
    ]),
    quota: (s = 14, active = false) => makeSvg(s, [
      { d: "M4.8 16.8A8.2 8.2 0 1 1 19.2 16.8", fill: active ? "rgba(196,181,253,0.12)" : "none", stroke: active ? "#DDD6FE" : "currentColor", "stroke-width": "1.75", "stroke-linecap": "round" },
      { d: "M12 14.5L16.2 10.3", stroke: active ? "#DDD6FE" : "currentColor", "stroke-width": "1.8", "stroke-linecap": "round" },
      { tag: "circle", cx: "12", cy: "14.5", r: "1.6", fill: active ? "#DDD6FE" : "currentColor" },
      { d: "M6.5 19H17.5", stroke: active ? "#DDD6FE" : "currentColor", "stroke-width": "1.65", "stroke-linecap": "round" },
    ]),
    access: (s = 14) => makeSvg(s, [
      { tag: "circle", cx: "8.5", cy: "12", r: "4", fill: "currentColor", "fill-opacity": "0.14", stroke: "currentColor", "stroke-width": "1.7" },
      { tag: "circle", cx: "8.5", cy: "12", r: "1.2", fill: "currentColor" },
      { d: "M12.5 12H20.5M17.5 12V15.2M20 12V14.4", stroke: "currentColor", "stroke-width": "1.75", "stroke-linecap": "round", "stroke-linejoin": "round" },
    ]),
    refresh: (s = 14) => makeSvg(s, [
      { d: "M19.2 12A7.2 7.2 0 1 1 17 6.8", stroke: "currentColor", "stroke-width": "1.8", "stroke-linecap": "round" },
      { d: "M19.2 4.2V7.6H15.8", stroke: "currentColor", "stroke-width": "1.8", "stroke-linecap": "round", "stroke-linejoin": "round" },
    ]),
    logout: (s = 14) => makeSvg(s, [
      { d: "M10 4.5H6.5C5.4 4.5 4.5 5.4 4.5 6.5V17.5C4.5 18.6 5.4 19.5 6.5 19.5H10", stroke: "currentColor", "stroke-width": "1.8", "stroke-linecap": "round" },
      { d: "M14.5 8.2L18.5 12L14.5 15.8M9.5 12H18", stroke: "currentColor", "stroke-width": "1.8", "stroke-linecap": "round", "stroke-linejoin": "round" },
    ]),
    eye: (s = 15) => makeSvg(s, [
      { d: "M2.8 12C5 8 8.3 6.2 12 6.2C15.7 6.2 19 8 21.2 12C19 16 15.7 17.8 12 17.8C8.3 17.8 5 16 2.8 12Z", stroke: "currentColor", "stroke-width": "1.7" },
      { tag: "circle", cx: "12", cy: "12", r: "2.5", stroke: "currentColor", "stroke-width": "1.7" },
    ]),
    alert: (s = 14) => makeSvg(s, [
      { d: "M12 4L20 18.5H4L12 4Z", stroke: "currentColor", "stroke-width": "1.75", "stroke-linejoin": "round" },
      { d: "M12 9.5V13.2M12 16H12.01", stroke: "currentColor", "stroke-width": "1.8", "stroke-linecap": "round" },
    ]),
    check: (s = 14) => makeSvg(s, [
      { d: "M5.5 12.5L9.8 16.8L18.5 7.5", stroke: "currentColor", "stroke-width": "1.9", "stroke-linecap": "round", "stroke-linejoin": "round" },
    ]),
    chevron: (s = 13, dir = "down") => makeSvg(s, [
      { d: dir === "up" ? "M6 14.5L12 8.5L18 14.5" : "M6 9.5L12 15.5L18 9.5", stroke: "currentColor", "stroke-width": "1.8", "stroke-linecap": "round", "stroke-linejoin": "round" },
    ]),
    more: (s = 20, active = false) => makeSvg(s, [
      { tag: "circle", cx: "6", cy: "12", r: "1.8", fill: active ? "#DDD6FE" : "currentColor" },
      { tag: "circle", cx: "12", cy: "12", r: "1.8", fill: active ? "#DDD6FE" : "currentColor" },
      { tag: "circle", cx: "18", cy: "12", r: "1.8", fill: active ? "#DDD6FE" : "currentColor" },
    ]),
    close: (s = 18) => makeSvg(s, [
      { d: "M6.5 6.5L17.5 17.5M17.5 6.5L6.5 17.5", stroke: "currentColor", "stroke-width": "1.85", "stroke-linecap": "round" },
    ]),
    camera: (s = 13) => makeSvg(s, [
      { d: "M4 8.5C4 7.4 4.9 6.5 6 6.5H8L9.2 4.8H14.8L16 6.5H18C19.1 6.5 20 7.4 20 8.5V17.5C20 18.6 19.1 19.5 18 19.5H6C4.9 19.5 4 18.6 4 17.5V8.5Z", stroke: "currentColor", "stroke-width": "1.65", "stroke-linejoin": "round" },
      { tag: "circle", cx: "12", cy: "13", r: "3", stroke: "currentColor", "stroke-width": "1.65" },
    ]),
    download: (s = 13) => makeSvg(s, [
      { d: "M12 4.5V14.5M8.5 11L12 14.5L15.5 11M5 18.5H19", stroke: "currentColor", "stroke-width": "1.8", "stroke-linecap": "round", "stroke-linejoin": "round" },
    ]),
  };

  function el(tag, attrs, ...childrenArgs) {
    const node = document.createElement(tag);
    let pendingValue;
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === undefined || v === null || v === false) continue;
        if (k === "className") node.className = v;
        else if (k === "text") node.textContent = String(v);
        else if (k === "value" && (node.tagName === "INPUT" || node.tagName === "TEXTAREA" || node.tagName === "SELECT")) {
          pendingValue = v;
        }
        else if (k === "style" && typeof v === "object") {
          for (const [sk, sv] of Object.entries(v)) {
            if (sv === undefined || sv === null) continue;
            if (sk.startsWith("--")) node.style.setProperty(sk, String(sv));
            else node.style[sk] = String(sv);
          }
        } else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2).toLowerCase(), v);
        else node.setAttribute(k, v === true ? "" : String(v));
      }
    }
    const appendChildItem = (c) => {
      if (c == null || c === false) return;
      if (Array.isArray(c)) {
        for (const sub of c) appendChildItem(sub);
      } else {
        node.appendChild(typeof c === "string" || typeof c === "number" ? document.createTextNode(String(c)) : c);
      }
    };
    for (const c of childrenArgs) appendChildItem(c);
    if (pendingValue !== undefined) {
      node.value = String(pendingValue);
    }
    return node;
  }

  function elSvg(tag, attrs) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      node.setAttribute(k, String(v));
    }
    return node;
  }

  function showToast(msg, tone) {
    const t = el("div", {
      className: "ep-glass-sheet ep-toast " + (tone === "bad" ? "ep-alert-bad" : ""),
    }, [
      tone === "bad" ? ICONS.alert(14) : ICONS.check(14),
      el("span", { text: msg }),
    ]);
    toastStack.appendChild(t);
    setTimeout(() => {
      t.style.opacity = "0";
      t.style.transform = "translateY(5px)";
      t.style.transition = "all 0.22s ease";
      setTimeout(() => t.remove(), 230);
    }, 3200);
  }

  function fmtNum(n) {
    return Number(n || 0).toLocaleString("en-US");
  }

  function fmtHours(h) {
    const v = Number(h || 0);
    if (v >= 1000) return v.toLocaleString("en-US", { maximumFractionDigits: 0 }) + "h";
    return v.toLocaleString("en-US", { maximumFractionDigits: 1 }) + "h";
  }

  function fmtRelTime(ms) {
    if (!ms) return "Never";
    const diffSec = Math.max(0, Math.floor((Date.now() - Number(ms)) / 1000));
    if (diffSec < 60) return diffSec + "s ago";
    if (diffSec < 3600) return Math.floor(diffSec / 60) + "m ago";
    if (diffSec < 86400) return Math.floor(diffSec / 3600) + "h ago";
    return Math.floor(diffSec / 86400) + "d ago";
  }

  const SHORT_MONTHS = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
  function fmtShortDate(ymd) {
    const s = String(ymd || "").trim();
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
    if (!m) return s;
    const mi = Number(m[2]) - 1;
    const day = Number(m[3]);
    return (SHORT_MONTHS[mi] || m[2]) + " " + day;
  }

  const regionNames = typeof Intl !== "undefined" && Intl.DisplayNames ? new Intl.DisplayNames(["en"], { type: "region" }) : null;
  function countryName(code) {
    const c = String(code || "").trim().toUpperCase();
    if (!c || c === "XX") return "Unknown";
    try { return ((regionNames && regionNames.of(c)) || c) + " (" + c + ")"; } catch { return c; }
  }

  async function apiFetch(path, opts) {
    let res;
    try {
      res = await fetch(path, {
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", ...(opts && opts.headers) },
        ...opts,
      });
    } catch {
      return {
        status: 0,
        data: { ok: false, error: "Network error — check your connection and try again." },
      };
    }
    const data = await res.json().catch(() => ({ ok: false, error: "Invalid server response" }));
    if (res.status === 401 && path !== "/admin/api/login" && path !== "/admin/api/me" && state.user) {
      state.user = null;
      render();
    }
    return { status: res.status, data };
  }

  async function bootstrap() {
    const me = await apiFetch("/admin/api/me", { method: "GET" });
    if (me.status === 200 && me.data?.ok) {
      state.user = me.data.user;
      if (state.user.mustChangePassword) state.passwordModalOpen = true;
      render();
      await loadActiveData(false);
    } else {
      state.user = null;
      state.loading = false;
      render();
    }
  }

  async function runWatchersBackfillLoop() {
    if (state.backfillRunning || state.backfillDoneSession || !state.user) return;
    state.backfillRunning = true;
    try {
      for (let i = 0; i < 30; i++) {
        if (!state.user) break;
        const syncRes = await apiFetch("/admin/api/watchers/sync", {
          method: "POST",
          body: JSON.stringify({ mode: "backfill" }),
        });
        if (!syncRes.data?.ok) break;
        const wRes = await apiFetch("/admin/api/watchers", { method: "GET" });
        if (wRes.data?.ok) {
          state.watchersData = wRes.data;
          if (state.tab === "watchers" && !document.activeElement?.classList?.contains("ep-search-input")) {
            render();
          }
        }
        if (syncRes.data.done) {
          state.backfillDoneSession = true;
          break;
        }
      }
    } finally {
      state.backfillRunning = false;
      if (state.tab === "watchers") render();
    }
  }

  async function loadActiveData(forceGithub, syncLiveWatchers = false) {
    state.loading = true;
    render();
    if (syncLiveWatchers) {
      await apiFetch("/admin/api/watchers/sync", {
        method: "POST",
        body: JSON.stringify({ mode: "live" }),
      });
    }
    const [statsRes, diagRes, teamRes, watchersRes, bugsRes, netRes, quotaRes, bcRes, ipRes] = await Promise.all([
      apiFetch("/admin/api/stats?range=" + state.rangeDays + (forceGithub ? "&refreshGithub=1" : ""), { method: "GET" }),
      apiFetch("/admin/api/diagnostics", { method: "GET" }),
      apiFetch("/admin/api/users", { method: "GET" }),
      apiFetch("/admin/api/watchers", { method: "GET" }),
      apiFetch("/admin/api/bugs?status=all&limit=100", { method: "GET" }),
      apiFetch("/admin/api/network-usage?days=" + state.networkDays + "&limit=80" + (state.networkRoleFilter !== "all" ? "&role=" + encodeURIComponent(state.networkRoleFilter) : ""), { method: "GET" }),
      apiFetch("/admin/api/quota?days=7", { method: "GET" }),
      apiFetch("/admin/api/broadcasts", { method: "GET" }),
      apiFetch("/admin/api/ip-bans", { method: "GET" }),
    ]);
    if (statsRes.status === 401) {
      state.user = null;
      state.loading = false;
      render();
      return;
    }
    if (statsRes.data?.ok) state.analytics = statsRes.data;
    if (diagRes.data?.ok) state.diagnostics = diagRes.data;
    if (teamRes.data?.ok) state.team = teamRes.data;
    if (watchersRes.data?.ok) state.watchersData = watchersRes.data;
    if (bugsRes.data?.ok) state.bugsData = bugsRes.data;
    if (netRes.data?.ok) state.networkUsageData = netRes.data;
    if (quotaRes.data?.ok) state.quotaData = quotaRes.data;
    if (bcRes.data?.ok) state.broadcastsData = bcRes.data;
    if (ipRes.data?.ok) state.ipBansList = ipRes.data.bans || [];
    state.loading = false;
    render();
    if (state.watchersData && !state.watchersData.sync?.done && !state.backfillRunning && !state.backfillDoneSession) {
      runWatchersBackfillLoop();
    }
  }

  async function reloadNetworkUsage() {
    const res = await apiFetch(
      "/admin/api/network-usage?days=" + state.networkDays + "&limit=80" + (state.networkRoleFilter !== "all" ? "&role=" + encodeURIComponent(state.networkRoleFilter) : ""),
      { method: "GET" },
    );
    if (res.data?.ok) {
      state.networkUsageData = res.data;
      render();
    }
  }

  function showTooltip(evt, title, lines) {
    tooltipEl.replaceChildren(
      el("div", { style: { fontWeight: "600", marginBottom: "4px", color: "#F4F4F6" }, text: title }),
      ...lines.map((l) =>
        el("div", { style: { display: "flex", justifyContent: "space-between", gap: "14px", color: l.color || "#A1A1AA", marginTop: "2px" } }, [
          el("span", { text: l.label }),
          el("strong", { className: "num", text: l.value }),
        ])
      )
    );
    tooltipEl.hidden = false;
    tooltipEl.style.left = Math.min(window.innerWidth - 190, evt.clientX + 14) + "px";
    tooltipEl.style.top = Math.max(12, evt.clientY - 22) + "px";
  }

  function hideTooltip() {
    tooltipEl.hidden = true;
  }

  function buildActivityChart(series, mode) {
    const wrap = el("div", { className: "ep-chart-box" });
    if (!series || series.length === 0) {
      wrap.appendChild(el("div", { className: "ep-empty-note", text: "No activity recorded in this window." }));
      return wrap;
    }
    const mobile = isMobileViewport();
    const heroVal = el("span", { className: "ep-chart-hero-val num" });
    const heroSub = el("span", { className: "ep-chart-hero-sub num" });
    const heroDate = el("span", { className: "ep-chart-hero-date num" });
    const hero = el("div", { className: "ep-chart-hero" }, [
      el("div", { className: "ep-chart-hero-left" }, [heroVal, heroSub]),
      heroDate,
    ]);
    wrap.appendChild(hero);
    const setHero = (primaryText, secondaryText, dateText) => {
      heroVal.textContent = primaryText;
      heroSub.textContent = secondaryText || "";
      heroDate.textContent = dateText || "";
      heroDate.style.display = dateText ? "" : "none";
    };
    const W = mobile ? 360 : 920;
    const H = mobile ? 195 : 250;
    const padL = mobile ? 26 : 34;
    const padR = 10;
    const padT = 16;
    const padB = 26;
    const innerW = W - padL - padR;
    const innerH = H - padT - padB;
    const baseY = padT + innerH;
    const svg = elSvg("svg", { viewBox: "0 0 " + W + " " + H, className: "ep-chart-svg" });
    const defs = document.createElementNS(SVG_NS, "defs");
    svg.appendChild(defs);

    if (mode === "hours") {
      const partyGrad = elSvg("linearGradient", { id: "epBarParty", x1: "0", y1: "0", x2: "0", y2: "1" });
      partyGrad.appendChild(elSvg("stop", { offset: "0%", "stop-color": "#C4B5FD" }));
      partyGrad.appendChild(elSvg("stop", { offset: "100%", "stop-color": "#7C3AED" }));
      defs.appendChild(partyGrad);

      const soloGrad = elSvg("linearGradient", { id: "epBarSolo", x1: "0", y1: "0", x2: "0", y2: "1" });
      soloGrad.appendChild(elSvg("stop", { offset: "0%", "stop-color": "#6EE7B7" }));
      soloGrad.appendChild(elSvg("stop", { offset: "100%", "stop-color": "#059669" }));
      defs.appendChild(soloGrad);

      const maxVal = Math.max(1, ...series.map((d) => d.totalHours));
      for (let g = 0; g <= 1; g++) {
        const y = padT + (innerH * g) / 2;
        const val = (maxVal * (1 - g / 2)).toFixed(maxVal >= 10 ? 0 : 1);
        svg.appendChild(elSvg("line", { x1: padL, y1: y, x2: W - padR, y2: y, stroke: "rgba(255,255,255,0.05)" }));
        const lbl = elSvg("text", { x: padL - 6, y: y + 4, fill: "#63636E", "font-size": mobile ? "10" : "10.5", "text-anchor": "end" });
        lbl.textContent = val + "h";
        svg.appendChild(lbl);
      }
      svg.appendChild(elSvg("line", { x1: padL, y1: baseY, x2: W - padR, y2: baseY, stroke: "rgba(255,255,255,0.08)" }));

      const slotW = innerW / series.length;
      const barW = Math.max(5, Math.min(26, slotW * 0.62));
      const last = series[series.length - 1];
      if (last) setHero(fmtHours(last.totalHours), fmtHours(last.watchPartyHours) + " party", fmtShortDate(last.day));
      series.forEach((d, i) => {
        const x = padL + i * slotW + (slotW - barW) / 2;
        svg.appendChild(elSvg("rect", { x, y: padT, width: barW, height: innerH, rx: 4.5, fill: "rgba(255,255,255,0.03)" }));
        const wpH = (d.watchPartyHours / maxVal) * innerH;
        const soloH = (d.soloHours / maxVal) * innerH;
        const idleH = (d.idleHours / maxVal) * innerH;
        let yC = baseY;
        if (wpH > 0.3) { yC -= wpH; svg.appendChild(elSvg("rect", { x, y: yC, width: barW, height: wpH, rx: 4.5, fill: "url(#epBarParty)" })); }
        if (soloH > 0.3) { yC -= soloH; svg.appendChild(elSvg("rect", { x, y: yC, width: barW, height: soloH, rx: 4.5, fill: "url(#epBarSolo)", opacity: "0.88" })); }
        if (idleH > 0.3) { yC -= idleH; svg.appendChild(elSvg("rect", { x, y: yC, width: barW, height: idleH, rx: 4.5, fill: "rgba(161,161,170,0.28)" })); }
        const hit = elSvg("rect", { x: padL + i * slotW, y: padT, width: slotW, height: innerH, fill: "transparent", style: "cursor: pointer" });
        hit.addEventListener("pointerdown", () => {
          setHero(fmtHours(d.totalHours), fmtHours(d.watchPartyHours) + " party", fmtShortDate(d.day));
        });
        hit.addEventListener("mousemove", (e) => {
          setHero(fmtHours(d.totalHours), fmtHours(d.watchPartyHours) + " party", fmtShortDate(d.day));
          if (!mobile) {
            showTooltip(e, fmtShortDate(d.day), [
              { label: "Total", value: fmtHours(d.totalHours), color: "#F4F4F6" },
              { label: "Watch Party", value: fmtHours(d.watchPartyHours), color: "#C4B5FD" },
              { label: "Solo", value: fmtHours(d.soloHours), color: "#6EE7B7" },
              { label: "Lobby", value: fmtHours(d.idleHours), color: "#A1A1AA" },
            ]);
          }
        });
        hit.addEventListener("mouseleave", () => {
          hideTooltip();
          if (last) setHero(fmtHours(last.totalHours), fmtHours(last.watchPartyHours) + " party", fmtShortDate(last.day));
        });
        svg.appendChild(hit);
      });
      const labelIdx = [0, Math.floor((series.length - 1) / 2), series.length - 1];
      const seen = new Set();
      for (const idx of labelIdx) {
        if (seen.has(idx) || !series[idx]) continue;
        seen.add(idx);
        const cx = padL + idx * slotW + slotW / 2;
        const t = elSvg("text", { x: cx, y: H - 6, fill: "#63636E", "font-size": "10.5", "text-anchor": idx === 0 ? "start" : idx === series.length - 1 ? "end" : "middle" });
        t.textContent = fmtShortDate(series[idx].day);
        svg.appendChild(t);
      }
      wrap.appendChild(svg);
      return wrap;
    }

    const maxVal = Math.max(4, ...series.map((d) => d.dau));
    const grad = elSvg("linearGradient", { id: "epChartArea", x1: "0", y1: "0", x2: "0", y2: "1" });
    grad.appendChild(elSvg("stop", { offset: "0%", "stop-color": "#8B5CF6", "stop-opacity": "0.38" }));
    grad.appendChild(elSvg("stop", { offset: "55%", "stop-color": "#7C3AED", "stop-opacity": "0.11" }));
    grad.appendChild(elSvg("stop", { offset: "100%", "stop-color": "#7C3AED", "stop-opacity": "0.0" }));
    defs.appendChild(grad);

    for (let g = 0; g <= 1; g++) {
      const y = padT + (innerH * g) / 2;
      const val = Math.round(maxVal * (1 - g / 2));
      svg.appendChild(elSvg("line", { x1: padL, y1: y, x2: W - padR, y2: y, stroke: "rgba(255,255,255,0.05)" }));
      const lbl = elSvg("text", { x: padL - 6, y: y + 4, fill: "#63636E", "font-size": mobile ? "10" : "10.5", "text-anchor": "end" });
      lbl.textContent = String(val);
      svg.appendChild(lbl);
    }
    svg.appendChild(elSvg("line", { x1: padL, y1: baseY, x2: W - padR, y2: baseY, stroke: "rgba(255,255,255,0.08)" }));

    const pts = series.map((d, idx) => {
      const x = series.length === 1 ? padL + innerW / 2 : padL + (idx / (series.length - 1)) * innerW;
      const y = padT + innerH - (d.dau / maxVal) * innerH;
      return { x, y, d };
    });

    let lineD = "M " + pts[0].x + " " + pts[0].y;
    for (let i = 1; i < pts.length; i++) {
      const prev = pts[i - 1], curr = pts[i];
      const cx = (prev.x + curr.x) / 2;
      lineD += " C " + cx + " " + prev.y + ", " + cx + " " + curr.y + ", " + curr.x + " " + curr.y;
    }
    const areaD = lineD + " L " + pts[pts.length - 1].x + " " + baseY + " L " + pts[0].x + " " + baseY + " Z";
    svg.appendChild(elSvg("path", { d: areaD, fill: "url(#epChartArea)" }));
    svg.appendChild(elSvg("path", { d: lineD, fill: "none", stroke: "#8B5CF6", "stroke-width": "7", "stroke-opacity": "0.22", "stroke-linecap": "round" }));
    svg.appendChild(elSvg("path", { d: lineD, fill: "none", stroke: "#C4B5FD", "stroke-width": "2.5", "stroke-linecap": "round" }));

    const labelIdx = [0, Math.floor((pts.length - 1) / 2), pts.length - 1];
    const seen = new Set();
    for (const idx of labelIdx) {
      if (seen.has(idx) || !pts[idx]) continue;
      seen.add(idx);
      const t = elSvg("text", { x: pts[idx].x, y: H - 6, fill: "#63636E", "font-size": "10.5", "text-anchor": idx === 0 ? "start" : idx === pts.length - 1 ? "end" : "middle" });
      t.textContent = fmtShortDate(pts[idx].d.day);
      svg.appendChild(t);
    }

    const lastPt = pts[pts.length - 1];
    const cross = elSvg("line", { x1: lastPt.x, y1: padT, x2: lastPt.x, y2: baseY, stroke: "rgba(196,181,253,0.32)", "stroke-dasharray": "3 3", visibility: "hidden" });
    const halo = elSvg("circle", { cx: lastPt.x, cy: lastPt.y, r: "9", fill: "rgba(167,139,250,0.24)" });
    const dot = elSvg("circle", { cx: lastPt.x, cy: lastPt.y, r: "4.5", fill: "#FFFFFF", stroke: "#8B5CF6", "stroke-width": "2.2" });
    svg.appendChild(cross);
    svg.appendChild(halo);
    svg.appendChild(dot);

    const focusPt = (p, showCross) => {
      cross.setAttribute("x1", p.x);
      cross.setAttribute("x2", p.x);
      cross.setAttribute("visibility", showCross ? "visible" : "hidden");
      halo.setAttribute("cx", p.x);
      halo.setAttribute("cy", p.y);
      dot.setAttribute("cx", p.x);
      dot.setAttribute("cy", p.y);
      setHero(fmtNum(p.d.dau) + " active", fmtNum(p.d.newUsers) + " new", fmtShortDate(p.d.day));
    };

    if (lastPt) focusPt(lastPt, false);

    const hitW = Math.max(8, innerW / Math.max(1, pts.length));
    for (const p of pts) {
      const hit = elSvg("rect", { x: p.x - hitW / 2, y: padT, width: hitW, height: innerH, fill: "transparent", style: "cursor: crosshair" });
      hit.addEventListener("pointerdown", () => {
        focusPt(p, true);
      });
      hit.addEventListener("mousemove", (e) => {
        focusPt(p, true);
        if (!mobile) {
          showTooltip(e, fmtShortDate(p.d.day), [
            { label: "Active Watchers", value: fmtNum(p.d.dau), color: "#C4B5FD" },
            { label: "New", value: fmtNum(p.d.newUsers), color: "#6EE7B7" },
            { label: "Returning", value: fmtNum(p.d.returningUsers), color: "#A1A1AA" },
          ]);
        }
      });
      hit.addEventListener("mouseleave", () => {
        if (lastPt) focusPt(lastPt, false);
        hideTooltip();
      });
      svg.appendChild(hit);
    }
    wrap.appendChild(svg);
    return wrap;
  }

  function buildPeakBars(items, labelFn, tooltipTitleFn) {
    const mobile = isMobileViewport();
    const wrap = el("div", { className: "ep-chart-box is-compact" });
    if (!items || items.length === 0) {
      wrap.appendChild(el("div", { className: "ep-empty-note", text: "No activity recorded in this window." }));
      return wrap;
    }
    const heroVal = el("span", { className: "ep-chart-hero-val num" });
    const heroSub = el("span", { className: "ep-chart-hero-sub num" });
    const heroDate = el("span", { className: "ep-chart-hero-date num" });
    const hero = el("div", { className: "ep-chart-hero" }, [
      el("div", { className: "ep-chart-hero-left" }, [heroVal, heroSub]),
      heroDate,
    ]);
    wrap.appendChild(hero);
    const setHero = (item, idx) => {
      const titleText = tooltipTitleFn ? tooltipTitleFn(item, idx) : labelFn(item, idx);
      heroVal.textContent = fmtNum(item.beats);
      heroSub.textContent = fmtNum(item.wpBeats) + " party";
      heroDate.textContent = titleText;
    };

    let peakIdx = 0;
    for (let i = 1; i < items.length; i++) {
      if ((items[i].beats || 0) > (items[peakIdx].beats || 0)) peakIdx = i;
    }
    setHero(items[peakIdx], peakIdx);

    const maxB = Math.max(1, ...items.map((x) => x.beats));
    const W = mobile ? 340 : 540, H = 185, padL = 8, padR = 8, padT = 12, padB = 26;
    const innerW = W - padL - padR;
    const innerH = H - padT - padB;
    const svg = elSvg("svg", { viewBox: "0 0 " + W + " " + H, className: "ep-chart-svg" });
    const defs = document.createElementNS(SVG_NS, "defs");
    const partyGrad = elSvg("linearGradient", { id: "epPeakParty", x1: "0", y1: "0", x2: "0", y2: "1" });
    partyGrad.appendChild(elSvg("stop", { offset: "0%", "stop-color": "#C4B5FD" }));
    partyGrad.appendChild(elSvg("stop", { offset: "100%", "stop-color": "#7C3AED" }));
    defs.appendChild(partyGrad);
    svg.appendChild(defs);

    const slotW = innerW / items.length;
    const barW = Math.max(5, slotW * 0.60);

    items.forEach((item, idx) => {
      const h = (item.beats / maxB) * innerH;
      const wpH = (item.wpBeats / maxB) * innerH;
      const x = padL + idx * slotW + (slotW - barW) / 2;
      svg.appendChild(elSvg("rect", { x, y: padT, width: barW, height: innerH, rx: 4.5, fill: "rgba(255,255,255,0.035)" }));
      if (item.beats > 0) {
        svg.appendChild(elSvg("rect", { x, y: padT + innerH - Math.max(4, h), width: barW, height: Math.max(4, h), rx: 4.5, fill: "rgba(255,255,255,0.16)" }));
      }
      if (wpH > 0) {
        svg.appendChild(elSvg("rect", { x, y: padT + innerH - Math.max(4, wpH), width: barW, height: Math.max(4, wpH), rx: 4.5, fill: "url(#epPeakParty)" }));
      }
      if (items.length <= 7 || idx % 4 === 0) {
        const lbl = elSvg("text", { x: x + barW / 2, y: H - 5, fill: "#63636E", "font-size": mobile ? "10" : "10.5", "text-anchor": "middle" });
        lbl.textContent = labelFn(item, idx);
        svg.appendChild(lbl);
      }
      const titleText = tooltipTitleFn ? tooltipTitleFn(item, idx) : labelFn(item, idx);
      const hit = elSvg("rect", { x: padL + idx * slotW, y: padT, width: slotW, height: innerH, fill: "transparent", style: "cursor: pointer" });
      hit.addEventListener("pointerdown", () => {
        setHero(item, idx);
      });
      hit.addEventListener("mousemove", (e) => {
        setHero(item, idx);
        if (!mobile) {
          showTooltip(e, titleText, [
            { label: "Sessions / Beats", value: fmtNum(item.beats), color: "#F4F4F6" },
            { label: "Watch Party", value: fmtNum(item.wpBeats), color: "#C4B5FD" },
          ]);
        }
      });
      hit.addEventListener("mouseleave", () => {
        setHero(items[peakIdx], peakIdx);
        hideTooltip();
      });
      svg.appendChild(hit);
    });
    wrap.appendChild(svg);
    return wrap;
  }

  function metricCell(label, value, sub, tone) {
    return el("div", { className: "ep-metric-card" + (tone ? " ep-card-tint-" + tone : "") }, [
      el("div", { className: "ep-metric-head" }, [
        el("span", { className: "ep-metric-label", text: label }),
      ]),
      el("div", { className: "ep-metric-value num", text: value }),
      sub ? el("div", { className: "ep-metric-sub", text: sub }) : null,
    ]);
  }

  function renderSegmented(segKey, options, activeValue, onSelect, extraClass) {
    const droplet = el("div", { className: "ep-droplet-pill" });
    const btns = options.map((opt) =>
      el("button", {
        type: "button",
        className: "ep-seg-btn" + (activeValue === opt.value ? " is-active" : ""),
        onClick: () => onSelect(opt.value),
      }, [
        opt.icon ? opt.icon(14, activeValue === opt.value) : null,
        el("span", { text: opt.label }),
      ])
    );
    const wrap = el("div", { className: "ep-segmented " + (extraClass || "") }, [droplet, ...btns]);
    requestAnimationFrame(() => {
      const idx = options.findIndex((o) => o.value === activeValue);
      const b = btns[idx];
      if (!b) return;
      const nextLeft = b.offsetLeft;
      const nextWidth = b.offsetWidth;
      const prev = segMemory.get(segKey);
      if (prev && prev.value !== activeValue && prev.width > 0) {
        droplet.style.transition = "none";
        droplet.style.width = prev.width + "px";
        droplet.style.transform = "translateX(" + prev.left + "px)";
        void droplet.offsetWidth;
        droplet.style.transition = "";
      } else if (!prev || prev.value === activeValue) {
        droplet.style.transition = "none";
        droplet.style.width = nextWidth + "px";
        droplet.style.transform = "translateX(" + nextLeft + "px)";
        void droplet.offsetWidth;
        droplet.style.transition = "";
        segMemory.set(segKey, { left: nextLeft, width: nextWidth, value: activeValue });
        return;
      }
      droplet.style.width = nextWidth + "px";
      droplet.style.transform = "translateX(" + nextLeft + "px)";
      segMemory.set(segKey, { left: nextLeft, width: nextWidth, value: activeValue });
    });
    return wrap;
  }

  function renderShowMoreFooter(showing, total, expanded, noun, onToggle) {
    if (total <= showing && !expanded) return null;
    return el("div", { className: "ep-panel-footer" }, [
      el("span", { className: "num", text: "Showing " + (expanded ? total : Math.min(showing, total)) + " of " + total + " " + noun }),
      el("button", { type: "button", className: "ep-btn-text ep-press", onClick: onToggle }, [
        el("span", { text: expanded ? "Show less" : "Show all " + total + " " + noun }),
        ICONS.chevron(13, expanded ? "up" : "down"),
      ]),
    ]);
  }

  // --- Views ---
  function renderLogin() {
    shell = null;
    segMemory.clear();
    const emailInput = el("input", { id: "login-email", type: "email", className: "ep-glass-input", placeholder: "Email", autocomplete: "email", required: true });
    const pwInput = el("input", { id: "login-pw", type: "password", className: "ep-glass-input", placeholder: "Password", autocomplete: "current-password", required: true });
    const eyeBtn = el("button", {
      type: "button",
      className: "ep-input-eye",
      title: "Show or hide password",
      onClick: () => { pwInput.type = pwInput.type === "password" ? "text" : "password"; },
    }, ICONS.eye(15));

    const form = el("form", {
      onSubmit: async (e) => {
        e.preventDefault();
        if (state.loginSubmitting) return;
        state.loginSubmitting = true;
        state.loginError = "";
        const emailVal = emailInput.value.trim();
        const pwVal = pwInput.value;
        render();
        const res = await apiFetch("/admin/api/login", {
          method: "POST",
          body: JSON.stringify({ email: emailVal, password: pwVal }),
        });
        state.loginSubmitting = false;
        if (res.status === 200 && res.data?.ok) {
          state.user = res.data.user;
          if (state.user.mustChangePassword) state.passwordModalOpen = true;
          await loadActiveData(false);
        } else {
          state.loginError = res.data?.error || "Authentication failed";
          render();
          const elBack = document.getElementById("login-email");
          if (elBack) elBack.value = emailVal;
        }
      },
    }, [
      el("div", { className: "ep-form-group" }, [
        el("label", { className: "ep-label", for: "login-email", text: "Email" }),
        emailInput,
      ]),
      el("div", { className: "ep-form-group" }, [
        el("label", { className: "ep-label", for: "login-pw", text: "Password" }),
        el("div", { className: "ep-input-wrap" }, [pwInput, eyeBtn]),
      ]),
      state.loginError
        ? el("div", { className: "ep-alert-box ep-alert-bad" }, [ICONS.alert(14), el("span", { text: state.loginError })])
        : null,
      el("button", {
        type: "submit",
        className: "ep-btn-primary ep-press ep-btn-full",
        disabled: state.loginSubmitting,
      }, state.loginSubmitting ? "Signing in…" : "Sign In"),
    ]);

    const card = el("div", { className: "ep-glass-sheet ep-login-card anim-pop-in" }, [
      el("div", { className: "ep-login-brand" }, [
        brandIconImg(46),
        el("h1", { className: "ep-login-title", text: "Epilod Party" }),
        el("p", { className: "ep-login-sub", text: "Admin Console" }),
      ]),
      form,
    ]);

    appEl.replaceChildren(el("div", { className: "ep-login-stage" }, card));
  }

  function renderOverviewTab(a) {
    const live = a.live;
    const k = a.kpis;
    const dl = a.downloads;
    const r = a.rollout || {};

    const strip = el("div", { className: "ep-metrics-grid ep-metrics-4" }, [
      metricCell(
        "Online",
        fmtNum(live.onlineNow),
        fmtNum(live.inRoomNow) + " in party · " + fmtNum(live.soloNow) + " solo",
        "emerald"
      ),
      metricCell(
        "Downloads",
        fmtNum(dl.installerDownloads),
        "+" + fmtNum(dl.patchDownloads) + " updates",
        "sky"
      ),
      metricCell(
        "Active (30d)",
        fmtNum(k.mau),
        fmtNum(k.dau) + " today · " + fmtNum(k.wau) + " wk",
        "amethyst"
      ),
      metricCell(
        "Watch Time",
        fmtHours(k.totalHoursRange),
        fmtHours(k.watchPartyHoursRange) + " party",
        "amber"
      ),
    ]);

    const chartPanel = el("div", { className: "ep-glass-well ep-panel" }, [
      el("div", { className: "ep-panel-head" }, [
        el("div", {}, [
          el("h2", { className: "ep-panel-title", text: state.chartMode === "hours" ? "Watch Hours" : "Daily Active Watchers" }),
          el("p", { className: "ep-panel-desc", text: fmtNum(k.totalInstalls) + " tracked watchers · " + fmtHours(k.allTimeHours) + " all-time" }),
        ]),
        renderSegmented(
          "overview-chart",
          [
            { value: "watchers", label: "Active Watchers" },
            { value: "hours", label: "Watch Hours" },
          ],
          state.chartMode,
          (v) => { state.chartMode = v; render(); },
          "ep-segmented-sm"
        ),
      ]),
      buildActivityChart(a.timeseries, state.chartMode),
    ]);

    const statTile = (label, value) => {
      const n = Number(value || 0);
      return el("div", { className: "ep-stat-tile" }, [
        el("span", { className: "ep-stat-tile-label", text: label }),
        el("span", { className: "ep-stat-tile-val num" + (n === 0 ? " is-zero" : ""), text: fmtNum(n) }),
      ]);
    };

    const rolloutMeta = r.latestTag
      ? (r.knownActiveTotal > 0 ? r.adoptionPct + "% active · " : "") + fmtNum(r.updatedCount || 0) + " updates"
      : "";

    const liveSplitPanel = el("div", { className: "ep-glass-well ep-panel" }, [
      el("div", { className: "ep-panel-head" }, [
        el("div", {}, [
          el("h2", { className: "ep-panel-title", text: "Live Rooms & Presence" }),
          el("p", { className: "ep-panel-desc", text: "Real-time status across active servers" }),
        ]),
      ]),
      el("div", { className: "ep-stat-tiles" }, [
        statTile("Party Rooms", live.activeRooms),
        statTile("In Party", live.inRoomNow),
        statTile("In Voice", live.liveVoiceNow),
        statTile("Solo / Lobby", (live.soloNow || 0) + (live.idleNow || 0)),
      ]),
      r.latestTag
        ? el("div", { className: "ep-rollout-strip" }, [
            el("div", { className: "ep-rollout-strip-left" }, [
              el("span", { className: "ep-tag-inline ep-tag-latest mono", style: { marginLeft: "0" }, text: r.latestTag }),
              el("span", { className: "ep-rollout-strip-label", text: "Rollout" }),
            ]),
            el("span", { className: "ep-rollout-strip-meta num", text: rolloutMeta }),
          ])
        : null,
    ]);

    const retentionRows = [
      { label: "Day 1", data: a.retention.d1, fill: "ep-fill-emerald" },
      { label: "Day 7", data: a.retention.d7, fill: "ep-fill-sky" },
      { label: "Day 30", data: a.retention.d30, fill: "" },
    ];
    const hasCohorts = retentionRows.some((row) => Number(row.data?.cohort || 0) > 0);
    const retentionPanel = el("div", { className: "ep-glass-well ep-panel" }, [
      el("div", { className: "ep-panel-head" }, [
        el("div", {}, [
          el("h2", { className: "ep-panel-title", text: "Cohort Retention" }),
          el("p", {
            className: "ep-panel-desc",
            text: hasCohorts ? "Watchers returning after first tracked day" : "Populates automatically once first cohorts pass 24h",
          }),
        ]),
      ]),
      el("div", { className: "ep-bar-list" }, retentionRows.map((row) =>
        el("div", {}, [
          el("div", { className: "ep-bar-meta" }, [
            el("span", { style: { color: "var(--color-secondary)" }, text: row.label }),
            el("span", { className: "num", text: Number(row.data?.pct || 0).toFixed(1) + "% (" + (row.data?.retained || 0) + "/" + (row.data?.cohort || 0) + ")" }),
          ]),
          el("div", { className: "ep-bar-track" }, el("div", { className: "ep-bar-fill " + row.fill, style: { width: Math.max(2, Number(row.data?.pct || 0)) + "%" } })),
        ])
      )),
    ]);

    return el("div", { className: "anim-tab-in", style: { display: "flex", flexDirection: "column", gap: "22px" } }, [
      strip,
      chartPanel,
      el("div", { className: "ep-grid-2" }, [liveSplitPanel, retentionPanel]),
    ]);
  }

  function formatWatcherStatus(u) {
    if (!u.online) {
      return {
        label: "Offline",
        dotColor: "#52525B",
        textColor: "var(--color-muted)",
        sub: u.lastSeenMs ? "Last seen " + fmtRelTime(u.lastSeenMs) : "Registered account",
      };
    }
    if (u.statusKind === "in_party") {
      return {
        label: "In Watch Party" + (u.inVoiceNow ? " · Voice" : ""),
        dotColor: "#34D399",
        textColor: "#6EE7B7",
        sub: u.mediaLabel || (u.roomSize > 0 ? u.roomSize + " in room" : "Connected to room"),
      };
    }
    if (u.statusKind === "solo") {
      return {
        label: "Watching Solo",
        dotColor: "#38BDF8",
        textColor: "#7DD3FC",
        sub: u.mediaLabel || "Local playback",
      };
    }
    if (u.statusKind === "dnd") {
      return {
        label: "Do Not Disturb",
        dotColor: "#F87171",
        textColor: "#FCA5A5",
        sub: u.customStatus || "Desktop app open",
      };
    }
    if (u.statusKind === "idle") {
      return {
        label: "Idle",
        dotColor: "#FBBF24",
        textColor: "#FDE68A",
        sub: u.customStatus || "Away in lobby",
      };
    }
    if (u.statusKind === "invisible") {
      return {
        label: "Online (Invisible)",
        dotColor: "#94A3B8",
        textColor: "var(--color-secondary)",
        sub: u.customStatus || "Appears offline to friends",
      };
    }
    return {
      label: "Online",
      dotColor: "#34D399",
      textColor: "#6EE7B7",
      sub: u.customStatus || "Desktop app open",
    };
  }

  function avatarDataUri(avatarsMap, avatarId) {
    const svg = avatarsMap && avatarsMap[avatarId];
    if (!svg) return "/admin/api/avatar?id=" + encodeURIComponent(avatarId || "");
    return "data:image/svg+xml;utf8," + encodeURIComponent(svg);
  }

  function renderWatchersTab() {
    const wd = state.watchersData;
    if (!wd || !wd.summary) {
      return el("div", { className: "ep-glass-well ep-panel" }, el("div", { className: "ep-empty-note", text: "Watchers directory is loading or unavailable." }));
    }
    const s = wd.summary;
    const syncInfo = wd.sync || { done: true, shardCursor: 256, totalShards: 256 };
    const avatarsMap = wd.avatars || {};

    const strip = el("div", { className: "ep-metrics-grid ep-metrics-4" }, [
      metricCell("Watchers", fmtNum(s.totalWatchers || 0), fmtNum(s.registeredAccounts || 0) + " accounts", "amethyst"),
      metricCell("Online", fmtNum(s.onlineNow || 0), fmtNum(s.inPartyNow || 0) + " in party", "emerald"),
      metricCell("In Voice", fmtNum(s.inVoiceNow || 0), "Active calls", "teal"),
      metricCell("Verified", fmtNum(s.verifiedCount || 0), Number(s.restrictedCount || 0) > 0 ? fmtNum(s.restrictedCount) + " restricted" : "Badged members", "sky"),
    ]);

    const syncBanner = !syncInfo.done
      ? el("div", { className: "ep-sync-banner" }, [
          el("span", { text: "Discovering historical Epilod accounts across handle directory… (" + fmtNum(syncInfo.shardCursor || 0) + " / " + fmtNum(syncInfo.totalShards || 256) + " shards)" }),
          el("span", { className: "ep-boot-spinner", style: { width: "14px", height: "14px" } }),
        ])
      : null;

    const searchInput = el("input", {
      type: "search",
      className: "ep-glass-input ep-search-input",
      placeholder: "Search by name or #handle…",
      value: state.watchersQuery,
    });

    const tableHost = el("div", {});

    function paintWatcherRows() {
      const q = (state.watchersQuery || "").trim().toLowerCase();
      let list = (wd.watchers || []).slice();
      if (state.watchersFilter === "online") list = list.filter((u) => u.online);
      else if (state.watchersFilter === "in_party") list = list.filter((u) => u.online && u.statusKind === "in_party");
      else if (state.watchersFilter === "verified") list = list.filter((u) => u.badgeTier && u.badgeTier !== "none");
      else if (state.watchersFilter === "restricted") list = list.filter((u) => (u.moderationStatus && u.moderationStatus !== "active") || u.voiceMuted || u.chatMuted);
      else if (state.watchersFilter === "offline") list = list.filter((u) => !u.online);

      if (q) {
        list = list.filter((u) =>
          (u.username || "").toLowerCase().includes(q) ||
          (u.handle || "").toLowerCase().includes(q) ||
          (u.customStatus || "").toLowerCase().includes(q) ||
          (u.country || "").toLowerCase().includes(q)
        );
      }

      if (state.watchersSort === "hours") {
        list.sort((a, b) => (b.totalSeconds - a.totalSeconds) || ((b.online ? 1 : 0) - (a.online ? 1 : 0)));
      } else {
        list.sort((a, b) => ((b.online ? 1 : 0) - (a.online ? 1 : 0)) || (b.lastSeenMs - a.lastSeenMs));
      }

      if (list.length === 0) {
        tableHost.replaceChildren(el("div", { className: "ep-empty-note", text: q ? 'No watchers match "' + state.watchersQuery + '".' : "No watchers in this filter." }));
        return;
      }

      const visible = state.showAllWatchers ? list : list.slice(0, 20);
      const tbody = el("tbody", {}, visible.map((u) => {
        const st = formatWatcherStatus(u);
        const manageable = isRealWatcherId(u.watcherId);
        return el("tr", {
          className: manageable ? "ep-watcher-row-clickable" : "",
          onClick: manageable ? () => openWatcherDrawer(u) : undefined,
        }, [
          el("td", {}, el("div", { className: "ep-watcher-cell" }, [
            el("div", { className: "ep-avatar-wrap" }, [
              el("img", {
                className: "ep-avatar-img",
                src: avatarDataUri(avatarsMap, u.avatarId),
                alt: u.username,
                width: "40",
                height: "40",
              }),
              el("span", { className: "ep-presence-badge is-" + u.statusKind }),
            ]),
            el("div", {}, [
              el("div", { className: "ep-watcher-name" }, [
                el("span", { text: u.username }),
                renderBadgeSvg(u.badgeTier, 14, u.badgeLabel),
                u.handle
                  ? el("span", { className: "ep-watcher-handle mono", text: "#" + u.handle.split("#")[1] })
                  : (!u.isRegistered ? el("span", { className: "ep-watcher-handle", text: "Guest" }) : null),
              ]),
              el("div", {
                className: "ep-watcher-sub",
                title: u.altHandles && u.altHandles.length > 0 ? "Previous IDs: " + u.altHandles.join(", ") : "",
                text: (u.isCustomAvatar ? "Studio Avatar" : u.avatarLabel) +
                  (u.handle ? " · " + u.handle : "") +
                  (u.duplicateCount > 0 ? " · +" + u.duplicateCount + " old ID" + (u.duplicateCount > 1 ? "s" : "") : ""),
              }),
            ]),
          ])),
          el("td", {}, [
            el("div", { className: "ep-status-inline", style: { flexWrap: "wrap", gap: "6px" } }, [
              el("span", { className: "ep-audit-dot", style: { background: st.dotColor, marginRight: "0" } }),
              el("span", { style: { color: st.textColor }, text: st.label }),
              renderModerationTag(u),
            ]),
            el("div", { className: "ep-watcher-sub", text: st.sub }),
          ]),
          el("td", {}, [
            el("div", { className: "num", style: { fontWeight: "600" }, text: fmtHours(u.totalHours) }),
            el("div", { className: "ep-watcher-sub num", text: fmtHours(u.watchPartyHours) + " party · " + fmtNum(u.sessionCount) + " sess" }),
          ]),
          el("td", {}, [
            el("div", { className: "mono", style: { fontSize: "12.5px" }, text: u.appVersion !== "0.4.x" ? "v" + u.appVersion : "Desktop" }),
            el("div", { className: "ep-watcher-sub num", text: fmtNum(u.friendsCount) + " friends · " + u.osLabel }),
          ]),
          el("td", {}, [
            el("div", { style: { fontSize: "12.5px" }, text: countryName(u.country) }),
            el("div", { className: "ep-watcher-sub num", text: u.firstSeenMs ? "Joined " + new Date(u.firstSeenMs).toISOString().slice(0, 10) : "—" }),
          ]),
          el("td", { style: { textAlign: "right", width: "92px" } }, [
            manageable
              ? el("button", {
                  type: "button",
                  className: "ep-btn-glass ep-press",
                  style: { height: "30px", padding: "0 12px", fontSize: "12px" },
                  onClick: (e) => { e.stopPropagation(); openWatcherDrawer(u); },
                }, "Manage")
              : el("span", { style: { fontSize: "11.5px", color: "#52525B" }, text: "Guest" }),
          ]),
        ]);
      }));

      const table = el("div", { className: "ep-table-wrap ep-desktop-table" }, el("table", { className: "ep-table" }, [
        el("thead", {}, el("tr", {}, [
          el("th", { text: "Watcher" }),
          el("th", { text: "Status & Activity" }),
          el("th", { text: "Watch Time" }),
          el("th", { text: "Build & Friends" }),
          el("th", { text: "Region & Joined" }),
          el("th", { style: { textAlign: "right" }, text: "" }),
        ])),
        tbody,
      ]));

      const mobileCards = el("div", { className: "ep-mobile-card-list ep-grouped-list" }, visible.map((u) => {
        const st = formatWatcherStatus(u);
        const manageable = isRealWatcherId(u.watcherId);
        const subMeta = [
          u.appVersion !== "0.4.x" ? "v" + u.appVersion : "Desktop",
          countryName(u.country),
        ].filter(Boolean).join(" · ");
        return el("div", {
          className: "ep-grouped-row" + (manageable ? " ep-watcher-row-clickable" : ""),
          onClick: manageable ? () => openWatcherDrawer(u) : undefined,
        }, [
          el("div", { className: "ep-row-head" }, [
            el("div", { className: "ep-watcher-cell", style: { minWidth: 0, flex: 1 } }, [
              el("div", { className: "ep-avatar-wrap" }, [
                el("img", {
                  className: "ep-avatar-img",
                  src: avatarDataUri(avatarsMap, u.avatarId),
                  alt: u.username,
                  width: "40",
                  height: "40",
                }),
                el("span", { className: "ep-presence-badge is-" + u.statusKind }),
              ]),
              el("div", { style: { minWidth: 0 } }, [
                el("div", { className: "ep-watcher-name" }, [
                  el("span", { text: u.username }),
                  renderBadgeSvg(u.badgeTier, 14, u.badgeLabel),
                  u.handle
                    ? el("span", { className: "ep-watcher-handle mono", text: "#" + u.handle.split("#")[1] })
                    : (!u.isRegistered ? el("span", { className: "ep-watcher-handle", text: "Guest" }) : null),
                  renderModerationTag(u),
                ]),
                el("div", { className: "ep-watcher-sub", text: subMeta }),
              ]),
            ]),
            el("div", { style: { flexShrink: 0, textAlign: "right" } }, [
              el("div", { className: "num", style: { fontSize: "14px", fontWeight: "600", color: "#FFFFFF" }, text: fmtHours(u.totalHours) }),
              el("div", { style: { fontSize: "12px", marginTop: "2px", color: u.online ? "#6EE7B7" : "#71717A" }, text: u.online ? (u.statusKind === "in_party" ? "In Party" : "Online") : "Offline" }),
            ]),
          ]),
        ]);
      }));

      const footer = renderShowMoreFooter(20, list.length, state.showAllWatchers, "watchers", () => {
        state.showAllWatchers = !state.showAllWatchers;
        paintWatcherRows();
      });

      tableHost.replaceChildren(...(footer ? [table, mobileCards, footer] : [table, mobileCards]));
    }

    searchInput.addEventListener("input", (e) => {
      state.watchersQuery = e.target.value;
      paintWatcherRows();
    });

    paintWatcherRows();

    const dirPanel = el("div", { className: "ep-glass-well ep-panel" }, [
      el("div", { className: "ep-panel-head ep-watchers-toolbar" }, [
        el("div", {}, [
          el("h2", { className: "ep-panel-title", text: "Watcher Directory" }),
          el("p", { className: "ep-panel-desc", text: "Individual profiles, Epilod Studio & preset avatars, and live presence" }),
        ]),
        el("div", { className: "ep-watchers-controls" }, [
          searchInput,
          renderSegmented(
            "watchers-filter",
            [
              { value: "all", label: "All" },
              { value: "online", label: "Online" },
              { value: "in_party", label: "In Party" },
              { value: "verified", label: "Verified" },
              { value: "restricted", label: "Restricted" },
              { value: "offline", label: "Offline" },
            ],
            state.watchersFilter,
            (v) => { state.watchersFilter = v; state.showAllWatchers = false; render(); },
            "ep-segmented-sm"
          ),
          renderSegmented(
            "watchers-sort",
            [
              { value: "recent", label: "Live & Recent" },
              { value: "hours", label: "Watch Time" },
            ],
            state.watchersSort,
            (v) => { state.watchersSort = v; render(); },
            "ep-segmented-sm"
          ),
        ]),
      ]),
      syncBanner,
      tableHost,
    ]);

    return el("div", { className: "anim-tab-in", style: { display: "flex", flexDirection: "column", gap: "22px" } }, [
      strip,
      dirPanel,
    ]);
  }

  function renderReleasesTab(a) {
    const dl = a.downloads;
    const ro = a.rollout || {};
    const strip = el("div", { className: "ep-metrics-grid ep-metrics-3" }, [
      metricCell("Installers", fmtNum(dl.installerDownloads), "Full .exe setups", "sky"),
      metricCell("In-App Updates", fmtNum(dl.patchDownloads), "Latest " + (dl.latestTag || "—"), "amethyst"),
      metricCell("Update Checks", fmtNum(dl.manifestChecks || 0), dl.cachedAtMs ? "Synced " + fmtRelTime(dl.cachedAtMs) : "Not synced", "teal"),
    ]);

    const hasKnownFleet = Number(ro.knownActiveTotal || 0) > 0;
    const latestPct = hasKnownFleet ? Number(ro.adoptionPct || 0) : 0;
    const olderPct = hasKnownFleet ? Math.max(0, 100 - latestPct) : 0;
    const rolloutPanel = ro.latestTag
      ? el("div", { className: "ep-glass-well ep-panel" }, [
          el("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px", marginBottom: "14px" } }, [
            el("h2", { className: "ep-panel-title", style: { display: "flex", alignItems: "center", gap: "8px" } }, [
              "Latest Rollout",
              el("span", { className: "ep-tag-inline ep-tag-latest mono", style: { marginLeft: "0" }, text: ro.latestTag }),
            ]),
            el("span", {
              className: "num",
              style: {
                fontFamily: "var(--font-display)",
                fontSize: "20px",
                fontWeight: "600",
                color: hasKnownFleet ? "#C4B5FD" : "var(--color-muted)",
              },
              text: hasKnownFleet ? latestPct + "%" : "—",
            }),
          ]),
          el("div", { style: { marginBottom: "20px" } }, [
            el("div", { className: "ep-rollout-bar-track", style: { height: "6px" } }, [
              el("div", { className: "ep-rollout-bar-latest", style: { width: latestPct + "%" } }),
              el("div", { className: "ep-rollout-bar-older", style: { width: olderPct + "%" } }),
            ]),
            el("div", { style: { marginTop: "8px", fontSize: "12.5px", color: "var(--color-muted)", display: "flex", justifyContent: "space-between", gap: "8px" } }, [
              el("span", { className: "num", text: hasKnownFleet ? fmtNum(ro.activeOnLatest || 0) + " of " + fmtNum(ro.knownActiveTotal) + " active" : "Awaiting telemetry" }),
              el("span", { className: "num", text: fmtNum(ro.manifestChecks || 0) + " checks" }),
            ]),
          ]),
          el("div", { className: "ep-rollout-stats" }, [
            el("div", {}, [
              el("div", { className: "ep-rollout-stat-label", text: "CoreUpdates" }),
              el("div", { className: "ep-rollout-stat-val num", style: { color: "#FFFFFF" }, text: fmtNum(ro.updatedCount || 0) }),
            ]),
            el("div", {}, [
              el("div", { className: "ep-rollout-stat-label", text: "New Setups" }),
              el("div", { className: "ep-rollout-stat-val num", style: { color: "#FFFFFF" }, text: fmtNum(ro.freshSetupCount || 0) }),
            ]),
            el("div", {}, [
              el("div", { className: "ep-rollout-stat-label", text: "Total Downloads" }),
              el("div", { className: "ep-rollout-stat-val num", style: { color: "#FFFFFF" }, text: fmtNum(ro.totalReleaseDownloads || 0) }),
            ]),
            el("div", {}, [
              el("div", { className: "ep-rollout-stat-label", text: "Older Builds" }),
              el("div", {
                className: "ep-rollout-stat-val num",
                style: { color: (ro.activeOnOlder || 0) > 0 ? "#FBBF24" : "#71717A" },
                text: fmtNum(ro.activeOnOlder || 0),
              }),
            ]),
          ]),
        ])
      : null;

    const visibleRels = state.showAllReleases ? dl.releases : dl.releases.slice(0, 8);
    const relTable = el("div", { className: "ep-glass-well ep-panel" }, [
      el("div", { className: "ep-panel-head" }, [
        el("div", {}, [
          el("h2", { className: "ep-panel-title", text: "GitHub Releases" }),
          el("p", { className: "ep-panel-desc", text: (dl.repo || "ahmednazief/epilod-party") + " · " + fmtNum(dl.totalDownloads) + " total binary downloads" }),
        ]),
      ]),
      dl.releases.length === 0
        ? el("div", { className: "ep-empty-note", text: dl.error || "No releases found." })
        : el("div", {}, [
            el("div", { className: "ep-table-wrap ep-desktop-table" }, el("table", { className: "ep-table" }, [
              el("thead", {}, el("tr", {}, [
                el("th", { text: "Version" }),
                el("th", { text: "Released" }),
                el("th", { text: "Updated (CoreUpdate)" }),
                el("th", { text: "New Setup (.exe)" }),
                el("th", { text: "Total Downloads" }),
                el("th", { text: "Active Watchers (30d)" }),
                el("th", { text: "Update Checks" }),
              ])),
              el("tbody", {}, visibleRels.map((r, idx) => el("tr", {}, [
                el("td", {}, [
                  el("span", { className: "mono", style: { fontWeight: "600" }, text: r.tag }),
                  idx === 0 ? el("span", { className: "ep-tag-inline ep-tag-latest", text: "Latest" }) : null,
                ]),
                el("td", { className: "num", style: { color: "var(--color-secondary)" }, text: r.publishedAt ? r.publishedAt.slice(0, 10) : "—" }),
                el("td", { className: "num", style: { color: r.patchDownloads > 0 ? "#C4B5FD" : "var(--color-muted)" }, text: fmtNum(r.patchDownloads) }),
                el("td", { className: "num", style: { color: r.installerDownloads > 0 ? "#7DD3FC" : "var(--color-muted)" }, text: fmtNum(r.installerDownloads) }),
                el("td", { className: "num", style: { fontWeight: "600" }, text: fmtNum(r.totalDownloads) }),
                el("td", { className: "num", style: { color: (r.activeWatchers || 0) > 0 ? "#6EE7B7" : "var(--color-muted)" }, text: fmtNum(r.activeWatchers || 0) }),
                el("td", { className: "num", style: { color: "var(--color-muted)" }, text: fmtNum(r.manifestChecks || 0) }),
              ]))),
            ])),
            el("div", { className: "ep-mobile-card-list ep-grouped-list" }, visibleRels.map((r, idx) =>
              el("div", { className: "ep-grouped-row" }, [
                el("div", { className: "ep-row-head" }, [
                  el("div", { style: { display: "flex", alignItems: "center", gap: "8px" } }, [
                    el("span", { className: "mono", style: { fontWeight: "600", fontSize: "15px", color: "#FFFFFF" }, text: r.tag }),
                    idx === 0 ? el("span", { className: "ep-tag-inline ep-tag-latest", style: { marginLeft: "0" }, text: "Latest" }) : null,
                  ]),
                  el("span", { className: "num", style: { fontSize: "14px", fontWeight: "600", color: "#FFFFFF" }, text: fmtNum(r.totalDownloads) + " downloads" }),
                ]),
                el("div", {
                  className: "ep-bug-sub num",
                  style: { marginTop: "5px", color: "#8A8A96" },
                  text:
                    fmtNum(r.patchDownloads) + " updates · " +
                    fmtNum(r.installerDownloads) + " setups" +
                    ((r.activeWatchers || 0) > 0 ? " · " + fmtNum(r.activeWatchers) + " active" : "") +
                    (r.publishedAt ? " · " + r.publishedAt.slice(5, 10) : ""),
                }),
              ])
            )),
            renderShowMoreFooter(8, dl.releases.length, state.showAllReleases, "releases", () => {
              state.showAllReleases = !state.showAllReleases;
              render();
            }),
          ]),
    ]);

    const visibleVers = state.showAllVersions ? a.versions : a.versions.slice(0, 6);
    const verPanel = el("div", { className: "ep-glass-well ep-panel" }, [
      el("div", { className: "ep-panel-head" }, [
        el("div", {}, [
          el("h2", { className: "ep-panel-title", text: "Client Versions" }),
          el("p", { className: "ep-panel-desc", text: "Share of tracked installs per build" }),
        ]),
      ]),
      a.versions.length === 0
        ? el("div", { className: "ep-empty-note", text: "No version telemetry yet." })
        : el("div", {}, [
            el("div", { className: "ep-bar-list" }, visibleVers.map((v, i) =>
              el("div", {}, [
                el("div", { className: "ep-bar-meta" }, [
                  el("span", { className: "mono", text: v.version }),
                  el("span", { className: "num", style: { color: "var(--color-secondary)" }, text: fmtNum(v.installs) + " (" + v.sharePct + "%)" }),
                ]),
                el("div", { className: "ep-bar-track" }, el("div", { className: "ep-bar-fill " + (i === 0 ? "ep-fill-emerald" : "ep-fill-amber"), style: { width: Math.max(2, v.sharePct) + "%" } })),
              ])
            )),
            renderShowMoreFooter(6, a.versions.length, state.showAllVersions, "versions", () => {
              state.showAllVersions = !state.showAllVersions;
              render();
            }),
          ]),
    ]);

    const osPanel = el("div", { className: "ep-glass-well ep-panel" }, [
      el("div", { className: "ep-panel-head" }, [
        el("div", {}, [
          el("h2", { className: "ep-panel-title", text: "Platform Editions" }),
          el("p", { className: "ep-panel-desc", text: "Operating system share across tracked installs" }),
        ]),
      ]),
      a.osBreakdown.length === 0
        ? el("div", { className: "ep-empty-note", text: "No OS breakdown yet." })
        : el("div", { className: "ep-bar-list" }, a.osBreakdown.map((o) =>
            el("div", {}, [
              el("div", { className: "ep-bar-meta" }, [
                el("span", { text: o.os }),
                el("span", { className: "num", style: { color: "var(--color-secondary)" }, text: fmtNum(o.installs) + " (" + o.sharePct + "%)" }),
              ]),
              el("div", { className: "ep-bar-track" }, el("div", { className: "ep-bar-fill ep-fill-sky", style: { width: Math.max(2, o.sharePct) + "%" } })),
            ])
          )),
    ]);

    return el("div", { className: "anim-tab-in", style: { display: "flex", flexDirection: "column", gap: "22px" } }, [
      strip,
      rolloutPanel,
      relTable,
      el("div", { className: "ep-grid-2" }, [verPanel, osPanel]),
    ]);
  }

  function renderEngagementTab(a) {
    const k = a.kpis;
    const strip = el("div", { className: "ep-metrics-grid ep-metrics-4" }, [
      metricCell("Avg Party", Number(k.avgRoomSize || 0).toFixed(1), "Per room", "amethyst"),
      metricCell("Sessions", fmtNum(k.sessionCountRange), k.avgSessionMinutes + "m avg", "sky"),
      metricCell("Voice Usage", Number(k.voiceAdoptionPct || 0).toFixed(1) + "%", "Party sessions", "teal"),
      metricCell(
        "Party Share",
        Number(k.partySharePct || 0).toFixed(1) + "%",
        k.hasSubtitleTelemetry ? "Subs: " + Number(k.subtitleAdoptionPct || 0).toFixed(1) + "%" : "Of watch time",
        "amber"
      ),
    ]);

    const tzOffsetHours = Math.round(-new Date().getTimezoneOffset() / 60);
    const localPeakHours = Array.from({ length: 24 }, (_, localHour) => {
      const utcHour = ((localHour - tzOffsetHours) % 24 + 24) % 24;
      const src = a.peakHours[utcHour] || { beats: 0, wpBeats: 0 };
      return { hour: localHour, utcHour, beats: src.beats, wpBeats: src.wpBeats };
    });

    const dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const peakGrid = el("div", { className: "ep-grid-2" }, [
      el("div", { className: "ep-glass-well ep-panel" }, [
        el("div", { className: "ep-panel-head" }, [
          el("div", {}, [
            el("h2", { className: "ep-panel-title", text: "Activity by Hour (Local)" }),
            el("p", { className: "ep-panel-desc", text: "Purple bars indicate Watch Party sessions" }),
          ]),
        ]),
        buildPeakBars(
          localPeakHours,
          (item) => String(item.hour).padStart(2, "0"),
          (item) => String(item.hour).padStart(2, "0") + ":00 local (" + String(item.utcHour).padStart(2, "0") + ":00 UTC)"
        ),
      ]),
      el("div", { className: "ep-glass-well ep-panel" }, [
        el("div", { className: "ep-panel-head" }, [
          el("div", {}, [
            el("h2", { className: "ep-panel-title", text: "Activity by Day" }),
            el("p", { className: "ep-panel-desc", text: "Weekly watch party cadence" }),
          ]),
        ]),
        buildPeakBars(a.peakDays, (item) => dayNames[item.weekday] || ""),
      ]),
    ]);

    const visibleCountries = state.showAllCountries ? a.countries : a.countries.slice(0, 6);
    const regions = el("div", { className: "ep-glass-well ep-panel" }, [
      el("div", { className: "ep-panel-head" }, [
        el("div", {}, [
          el("h2", { className: "ep-panel-title", text: "Top Regions" }),
          el("p", { className: "ep-panel-desc", text: "Derived from Cloudflare country header — no raw IPs stored" }),
        ]),
      ]),
      a.countries.length === 0
        ? el("div", { className: "ep-empty-note", text: "No regional data recorded yet." })
        : el("div", {}, [
            el("div", { className: "ep-table-wrap ep-desktop-table" }, el("table", { className: "ep-table" }, [
              el("thead", {}, el("tr", {}, [el("th", { text: "Region" }), el("th", { text: "Watchers" }), el("th", { text: "Watch Time" })])),
              el("tbody", {}, visibleCountries.map((c) => el("tr", {}, [
                el("td", { text: countryName(c.country) }),
                el("td", { className: "num", text: fmtNum(c.installs) }),
                el("td", { className: "num", style: { color: "var(--color-secondary)" }, text: fmtHours(c.hours) }),
              ]))),
            ])),
            el("div", { className: "ep-mobile-card-list ep-grouped-list" }, visibleCountries.map((c) =>
              el("div", { className: "ep-grouped-row", style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px" } }, [
                el("span", { style: { fontSize: "14.5px", fontWeight: "500", color: "#FFFFFF", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }, text: countryName(c.country) }),
                el("div", { style: { display: "flex", alignItems: "baseline", gap: "10px", flexShrink: 0 } }, [
                  el("span", { className: "num", style: { fontSize: "14px", fontWeight: "600", color: "#FFFFFF" }, text: fmtNum(c.installs) + " watchers" }),
                  el("span", { className: "num", style: { fontSize: "12.5px", color: "#8A8A96" }, text: fmtHours(c.hours) }),
                ]),
              ])
            )),
            renderShowMoreFooter(6, a.countries.length, state.showAllCountries, "regions", () => {
              state.showAllCountries = !state.showAllCountries;
              render();
            }),
          ]),
    ]);

    return el("div", { className: "anim-tab-in", style: { display: "flex", flexDirection: "column", gap: "22px" } }, [
      strip,
      peakGrid,
      regions,
    ]);
  }

  function renderDiagnosticsTab() {
    const d = state.diagnostics;
    if (!d || !d.summary) {
      return el("div", { className: "ep-glass-well ep-panel" }, el("div", { className: "ep-empty-note", text: "Diagnostics data unavailable." }));
    }
    const s = d.summary;
    const incidents = d.incidents || [];
    const visibleIncidents = state.showAllIncidents ? incidents : incidents.slice(0, 8);

    const strip = el("div", { className: "ep-metrics-grid ep-metrics-3" }, [
      metricCell("Reports (30d)", fmtNum(s.totalReports || 0), "Rolling log", "sky"),
      metricCell("Errors", fmtNum(s.criticalOrErrorReports || 0), (s.criticalOrErrorReports || 0) > 0 ? "Needs review" : "All clear", (s.criticalOrErrorReports || 0) > 0 ? "coral" : "emerald"),
      metricCell("Incidents", fmtNum(incidents.length), "Grouped", "amber"),
    ]);

    const bodyRows = [];
    for (const inc of visibleIncidents) {
      const isExpanded = state.expandedIncidentId === inc.incident_id;
      bodyRows.push(
        el("tr", {
          className: "ep-row-clickable",
          onClick: () => {
            state.expandedIncidentId = isExpanded ? null : inc.incident_id;
            render();
          },
        }, [
          el("td", { className: "mono", text: inc.incident_id }),
          el("td", { text: inc.subsystem }),
          el("td", {}, [
            el("span", { className: "ep-audit-dot", style: { background: inc.max_severity === "fatal" || inc.max_severity === "error" ? "#F87171" : "#FBBF24" } }),
            inc.max_severity,
          ]),
          el("td", { text: inc.origin_classification }),
          el("td", { className: "num", text: fmtNum(inc.participant_count) }),
          el("td", { className: "num", text: fmtNum(inc.report_count) }),
          el("td", { className: "num", style: { color: "var(--color-secondary)" }, text: fmtRelTime(inc.last_ts_ms) }),
        ])
      );
      if (isExpanded) {
        bodyRows.push(
          el("tr", {}, el("td", { colSpan: 7 }, el("pre", { className: "ep-detail-pre", text: JSON.stringify(inc, null, 2) })))
        );
      }
    }

    const incTable = el("div", { className: "ep-glass-well ep-panel" }, [
      el("div", { className: "ep-panel-head" }, [
        el("div", {}, [
          el("h2", { className: "ep-panel-title", text: "Recent Incidents" }),
          el("p", { className: "ep-panel-desc", text: "Automated crash & voice diagnostics from desktop clients" }),
        ]),
      ]),
      incidents.length === 0
        ? el("div", { className: "ep-empty-note", text: "No incidents recorded." })
        : el("div", {}, [
            el("div", { className: "ep-table-wrap ep-desktop-table" }, el("table", { className: "ep-table" }, [
              el("thead", {}, el("tr", {}, [
                el("th", { text: "Incident" }),
                el("th", { text: "Subsystem" }),
                el("th", { text: "Severity" }),
                el("th", { text: "Origin" }),
                el("th", { text: "Peers" }),
                el("th", { text: "Reports" }),
                el("th", { text: "Last Seen" }),
              ])),
              el("tbody", {}, bodyRows),
            ])),
            el("div", { className: "ep-mobile-card-list ep-grouped-list" }, visibleIncidents.map((inc) => {
              const isExp = state.expandedIncidentId === inc.incident_id;
              const sevColor = inc.max_severity === "fatal" || inc.max_severity === "error" ? "#F87171" : "#FBBF24";
              return el("div", {
                className: "ep-grouped-row is-tap",
                onClick: () => {
                  state.expandedIncidentId = isExp ? null : inc.incident_id;
                  render();
                },
              }, [
                el("div", { className: "ep-row-head" }, [
                  el("div", { style: { display: "flex", alignItems: "center", gap: "8px", minWidth: 0 } }, [
                    el("span", { className: "ep-bug-sev-dot", style: { background: sevColor } }),
                    el("span", { style: { fontWeight: "600", fontSize: "13.5px" }, text: inc.subsystem }),
                  ]),
                  el("span", { className: "num", style: { fontSize: "12px", color: "var(--color-muted)" }, text: fmtRelTime(inc.last_ts_ms) }),
                ]),
                el("div", { className: "mono", style: { fontSize: "11.5px", color: "var(--color-secondary)", marginTop: "5px", overflow: "hidden", textOverflow: "ellipsis" }, text: inc.incident_id }),
                el("div", { className: "ep-bug-sub num", text: inc.origin_classification + " · " + fmtNum(inc.participant_count) + " peers · " + fmtNum(inc.report_count) + " reports" }),
                isExp ? el("pre", { className: "ep-bug-pre", style: { marginTop: "10px", color: "rgba(226,232,240,0.84)" }, text: JSON.stringify(inc, null, 2) }) : null,
              ]);
            })),
            renderShowMoreFooter(8, incidents.length, state.showAllIncidents, "incidents", () => {
              state.showAllIncidents = !state.showAllIncidents;
              render();
            }),
          ]),
    ]);

    return el("div", { className: "anim-tab-in", style: { display: "flex", flexDirection: "column", gap: "22px" } }, [
      strip,
      incTable,
    ]);
  }

  function generateStrongPassword() {
    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^&*";
    const arr = new Uint8Array(16);
    crypto.getRandomValues(arr);
    let out = "";
    for (let i = 0; i < arr.length; i++) out += chars[arr[i] % chars.length];
    return out;
  }

  function formatAuditAction(action) {
    switch (action) {
      case "login_success": return { label: "Signed in", tone: "#4ADE80" };
      case "login_failed": return { label: "Failed sign-in", tone: "#F87171" };
      case "login_locked": return { label: "Rate locked", tone: "#FBBF24" };
      case "password_changed": return { label: "Changed password", tone: "#A78BFA" };
      case "password_change_failed": return { label: "Failed password change", tone: "#F87171" };
      case "admin_added": return { label: "Added admin", tone: "#4ADE80" };
      case "admin_removed": return { label: "Removed admin", tone: "#F87171" };
      case "admin_password_reset": return { label: "Reset password", tone: "#FBBF24" };
      case "logout": return { label: "Signed out", tone: "#71717A" };
      case "logout_all_global":
      case "logout_all_self": return { label: "Revoked sessions", tone: "#FBBF24" };
      default: return { label: action, tone: "#71717A" };
    }
  }

  function fmtNetBytes(bytes) {
    const b = Math.max(0, Number(bytes) || 0);
    if (b >= 1024 * 1024 * 1024) return (b / (1024 * 1024 * 1024)).toFixed(2) + " GB";
    if (b >= 1024 * 1024) return (b / (1024 * 1024)).toFixed(1) + " MB";
    if (b >= 1024) return (b / 1024).toFixed(0) + " KB";
    return Math.round(b) + " B";
  }

  function fmtNetDur(secs) {
    const s = Math.max(0, Math.round(Number(secs) || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const rem = s % 60;
    if (h > 0) return h + "h " + m + "m";
    if (m > 0) return m + "m " + rem + "s";
    return rem + "s";
  }

  function renderBandwidthSubTab() {
    const net = state.networkUsageData;
    if (!net) {
      return el("div", { className: "ep-glass-well ep-panel" }, el("div", { className: "ep-empty-note", text: "Loading session bandwidth telemetry..." }));
    }
    const summary = net.summary || {};
    const sessions = Array.isArray(net.sessions) ? net.sessions : [];
    const total = Number(summary.totalBytes || 0);
    const sRx = Number(summary.totalStreamRxBytes || 0);
    const sTx = Number(summary.totalStreamTxBytes || 0);
    const vDir = Number(summary.totalVoiceDirectBytes || 0);
    const vTurn = Number(summary.totalVoiceTurnBytes || 0);
    const pct = (v) => (total > 0 ? Math.max(0, Math.min(100, (v / total) * 100)) : 0);

    const kpiRow = el("div", { className: "ep-metrics-grid ep-metrics-4", style: { marginBottom: "14px" } }, [
      metricCell("Total Usage", fmtNetBytes(total), String(summary.sessionCount || 0) + " sessions", "amethyst"),
      metricCell("Est. 2h Movie", fmtNetBytes(summary.est2hMovieBytes || 0), String(summary.avgKbps || 0) + " kbps avg", "emerald"),
      metricCell("Stream Share", String(summary.streamSharePct || 0) + "%", "Voice " + String(summary.voiceSharePct || 0) + "%", "amethyst"),
      metricCell("TURN Share", String(summary.turnSharePct || 0) + "%", "Of voice bytes", (summary.turnSharePct || 0) > 25 ? "amber" : "emerald"),
    ]);

    const distCard = el("div", { className: "ep-net-dist-card" },
      el("div", { className: "ep-net-dist-head" },
        el("span", { text: "Traffic Breakdown (" + String(net.days || state.networkDays) + "d)" }),
        el("span", { className: "num", text: "Avg duration " + fmtNetDur(summary.avgDurationSecs || 0) }),
      ),
      el("div", { className: "ep-net-dist-track" },
        sRx > 0 ? el("div", { className: "ep-net-dist-seg is-stream-rx", style: { width: pct(sRx).toFixed(2) + "%" } }) : null,
        sTx > 0 ? el("div", { className: "ep-net-dist-seg is-stream-tx", style: { width: pct(sTx).toFixed(2) + "%" } }) : null,
        vDir > 0 ? el("div", { className: "ep-net-dist-seg is-voice-dir", style: { width: pct(vDir).toFixed(2) + "%" } }) : null,
        vTurn > 0 ? el("div", { className: "ep-net-dist-seg is-voice-turn", style: { width: pct(vTurn).toFixed(2) + "%" } }) : null,
      ),
      el("div", { className: "ep-net-legend" },
        el("span", { className: "ep-net-legend-item num" }, el("span", { className: "ep-net-dot", style: { background: "#8B5CF6" } }), "Stream ↓ " + fmtNetBytes(sRx)),
        el("span", { className: "ep-net-legend-item num" }, el("span", { className: "ep-net-dot", style: { background: "#60A5FA" } }), "Stream ↑ " + fmtNetBytes(sTx)),
        el("span", { className: "ep-net-legend-item num" }, el("span", { className: "ep-net-dot", style: { background: "#34D399" } }), "Voice Direct " + fmtNetBytes(vDir)),
        el("span", { className: "ep-net-legend-item num" }, el("span", { className: "ep-net-dot", style: { background: "#FBBF24" } }), "Voice TURN " + fmtNetBytes(vTurn)),
      ),
    );

    const roleSeg = renderSegmented(
      "net-role",
      [
        { value: "all", label: "All" },
        { value: "viewer", label: "Viewer" },
        { value: "host", label: "Host" },
        { value: "voice_only", label: "Voice" },
      ],
      state.networkRoleFilter,
      (v) => {
        state.networkRoleFilter = v;
        void reloadNetworkUsage();
      },
      "ep-segmented-sm",
    );

    const daysSeg = renderSegmented(
      "net-days",
      [
        { value: "7", label: "7d" },
        { value: "14", label: "14d" },
        { value: "30", label: "30d" },
      ],
      String(state.networkDays),
      (v) => {
        state.networkDays = Number(v) || 14;
        void reloadNetworkUsage();
      },
      "ep-segmented-sm",
    );

    const filters = el("div", { className: "ep-net-filters" }, roleSeg, daysSeg);

    const copyJson = (obj) => {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(JSON.stringify(obj, null, 2)).then(
          () => showToast("Session JSON copied", "ok"),
          () => showToast("Copy failed", "bad"),
        );
      }
    };

    const listWrap = sessions.length === 0
      ? el("div", { className: "ep-empty-state" },
          el("div", { className: "ep-empty-state-title", text: "No sessions recorded" }),
          el("div", { className: "ep-empty-state-sub", text: "Sessions are logged silently when users leave a room" }),
        )
      : el("div", { className: "ep-grouped-list ep-bug-list" }, sessions.map((s) => {
          const isExp = state.networkExpandedId === s.id;
          const roleDot = s.role === "host" ? "#60A5FA" : s.role === "voice_only" ? "#34D399" : "#A78BFA";
          const roleLabel = s.role === "host" ? "Host" : s.role === "voice_only" ? "Voice" : "Viewer";
          const top = el("div", { className: "ep-bug-row-top" },
            el("div", { style: { minWidth: 0, flex: 1 } },
              el("div", { className: "ep-bug-meta-line" },
                el("span", { className: "ep-bug-sev-dot", style: { background: roleDot } }),
                el("span", { text: roleLabel + (s.streamMode ? " · " + s.streamMode : "") }),
                s.usedTurn ? el("span", { style: { color: "#FBBF24", fontSize: "10.5px", fontWeight: "600" }, text: "TURN" }) : null,
                el("span", { className: "num", style: { marginLeft: "auto" }, text: fmtRelTime(s.createdAtMs) }),
              ),
              el("div", { className: "ep-bug-title num", text: fmtNetBytes(s.totalBytes) + "  ·  " + fmtNetDur(s.durationSecs) + "  ·  ~" + fmtNetBytes(s.est2hMovieBytes) + "/2h" }),
              el("div", {
                className: "ep-bug-sub num",
                text: (s.handle ? s.handle + " · " : "") + "v" + (s.appVersion || "?") + " · " + String(s.roomPeers || 1) + " peers · " + String(s.avgKbps || 0) + " kbps",
              }),
            ),
          );

          const detail = isExp ? el("div", {
            className: "ep-bug-detail",
            onClick: (e) => e.stopPropagation(),
          },
            el("div", { className: "ep-net-breakdown-grid" },
              el("div", { className: "ep-net-breakdown-cell" },
                el("div", { className: "ep-net-breakdown-label", text: "Stream ↓" }),
                el("div", { className: "ep-net-breakdown-val num", text: fmtNetBytes(s.streamRxBytes) }),
              ),
              el("div", { className: "ep-net-breakdown-cell" },
                el("div", { className: "ep-net-breakdown-label", text: "Stream ↑" }),
                el("div", { className: "ep-net-breakdown-val num", text: fmtNetBytes(s.streamTxBytes) }),
              ),
              el("div", { className: "ep-net-breakdown-cell" },
                el("div", { className: "ep-net-breakdown-label", text: "Voice Direct" }),
                el("div", { className: "ep-net-breakdown-val num", text: fmtNetBytes((s.voiceDirectTxBytes || 0) + (s.voiceDirectRxBytes || 0)) }),
              ),
              el("div", { className: "ep-net-breakdown-cell" },
                el("div", { className: "ep-net-breakdown-label", text: "Voice TURN" }),
                el("div", { className: "ep-net-breakdown-val num", text: fmtNetBytes((s.voiceTurnTxBytes || 0) + (s.voiceTurnRxBytes || 0)) }),
              ),
            ),
            el("div", { className: "ep-bug-detail-footer" },
              el("span", {
                className: "ep-bug-footer-meta num",
                text: (s.codec ? s.codec + " · " : "") + (s.encoder ? s.encoder + " · " : "") + "ID " + String(s.id).slice(0, 8),
              }),
              el("div", { className: "ep-bug-actions-row" },
                el("button", {
                  type: "button",
                  className: "ep-btn-glass ep-press",
                  text: "Copy JSON",
                  onClick: () => copyJson(s),
                }),
                (() => {
                  const isConfirm = state.networkConfirmDeleteId === s.id;
                  return el("button", {
                    type: "button",
                    className: "ep-btn-ghost-danger ep-press" + (isConfirm ? " is-confirm" : ""),
                    text: isConfirm ? "Confirm?" : "Delete",
                    onClick: async () => {
                      if (!isConfirm) {
                        state.networkConfirmDeleteId = s.id;
                        render();
                        return;
                      }
                      state.networkConfirmDeleteId = null;
                      const res = await apiFetch("/admin/api/network-usage/" + encodeURIComponent(s.id), { method: "DELETE" });
                      if (res.data?.ok) {
                        showToast("Session deleted", "ok");
                        await reloadNetworkUsage();
                      } else {
                        showToast(res.data?.error || "Delete failed", "bad");
                        render();
                      }
                    },
                  });
                })(),
              ),
            ),
          ) : null;

          return el("div", {
            className: "ep-grouped-row is-tap" + (isExp ? " is-expanded" : ""),
            onClick: () => {
              state.networkConfirmDeleteId = null;
              state.networkExpandedId = isExp ? null : s.id;
              render();
            },
          }, top, detail);
        }));

    const panel = el("div", { className: "ep-glass-well ep-panel" },
      el("div", { className: "ep-bugs-head" },
        el("h2", { className: "ep-panel-title", text: "Sessions" }),
        el("button", {
          type: "button",
          className: "ep-bugs-export-pill ep-press",
          text: "Refresh",
          onClick: () => { void reloadNetworkUsage(); },
        }),
      ),
      distCard,
      filters,
      listWrap,
    );

    return el("div", null, kpiRow, panel);
  }

  function renderBugsTab() {
    const subTabBar = el("div", { className: "ep-net-subtab-bar" },
      renderSegmented(
        "bugs-subtab",
        [
          { value: "issues", label: "Issues" },
          { value: "bandwidth", label: "Bandwidth & Usage" },
        ],
        state.bugsSubTab,
        (v) => {
          state.bugsSubTab = v;
          if (v === "bandwidth" && !state.networkUsageData) {
            void reloadNetworkUsage();
          }
          render();
        },
        "ep-segmented-sm",
      ),
    );
    if (state.bugsSubTab === "bandwidth") {
      return el("div", { className: "anim-tab-in" }, subTabBar, renderBandwidthSubTab());
    }
    const data = state.bugsData;
    if (!data) {
      return el("div", { className: "ep-glass-well ep-panel" }, subTabBar, el("div", { className: "ep-empty-note", text: "Loading beta issues..." }));
    }
    const allIssues = Array.isArray(data.issues) ? data.issues : [];
    const summary = data.summary || { open: 0, inProgress: 0, resolved: 0, userBugs: 0, withScreenshots: 0 };
    const filtered = state.bugsStatusFilter === "all"
      ? allIssues
      : allIssues.filter((i) => i.status === state.bugsStatusFilter);

    const kpiRow = el("div", { className: "ep-metrics-grid ep-metrics-4", style: { marginBottom: "14px" } }, [
      metricCell("Open", String(summary.open || 0), (summary.open || 0) > 0 ? "Needs review" : "All clear", (summary.open || 0) > 0 ? "amber" : "emerald"),
      metricCell("In Progress", String(summary.inProgress || 0), "Active", "amethyst"),
      metricCell("User Bugs", String(summary.userBugs || 0), "In-app", "amethyst"),
      metricCell("Screenshots", String(summary.withScreenshots || 0), "In R2", "emerald"),
    ]);

    const statusSeg = renderSegmented(
      "bugs-status",
      [
        { value: "open", label: "Open" },
        { value: "in_progress", label: "Active" },
        { value: "resolved", label: "Resolved" },
        { value: "all", label: "All" },
      ],
      state.bugsStatusFilter,
      (v) => {
        state.bugsStatusFilter = v;
        render();
      },
      "ep-segmented-sm",
    );

    const exportBtn = el("a", {
      href: "/admin/api/bugs/export.md?status=" + encodeURIComponent(state.bugsStatusFilter),
      className: "ep-bugs-export-pill",
    }, ICONS.download(13), "Export .md");

    const bugsHead = el("div", { className: "ep-bugs-head" },
      el("h2", { className: "ep-panel-title", text: "Issues" }),
      exportBtn,
    );

    const filterWrap = el("div", { className: "ep-bugs-filter-wrap" }, statusSeg);

    const CAT_LABELS = {
      visual: "UI",
      sync: "Playback",
      voice: "Voice",
      chat: "Chat",
      other: "Other",
    };
    const fmtCrumbTime = (ts) => {
      const n = Number(ts || 0);
      if (!Number.isFinite(n) || n <= 0) return "--:--:--";
      const d = new Date(n);
      const pad = (x) => String(x).padStart(2, "0");
      return pad(d.getHours()) + ":" + pad(d.getMinutes()) + ":" + pad(d.getSeconds());
    };
    const copyText = (txt, okMsg) => {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(txt).then(
          () => showToast(okMsg || "Copied", "ok"),
          () => showToast("Copy failed", "bad"),
        );
      }
    };

    const listWrap = filtered.length === 0
      ? el("div", { className: "ep-empty-state" },
          el("div", { className: "ep-empty-state-icon" }, ICONS.check(18)),
          el("div", { className: "ep-empty-state-title", text: "All clear" }),
          el("div", { className: "ep-empty-state-sub", text: "No issues in this filter" }),
        )
      : el("div", { className: "ep-grouped-list ep-bug-list" }, filtered.map((item) => {
          const isExp = state.bugsExpandedId === item.id;
          const dotColor = item.severity === "fatal" ? "#F87171" : item.severity === "error" ? "#FBBF24" : "#A78BFA";
          const kindLabel =
            item.kind === "user_bug"
              ? "User bug"
              : item.kind === "server_error"
                ? "Server"
                : item.kind === "visual_anomaly"
                  ? "Visual"
                  : "Auto error";
          const catLabel = CAT_LABELS[item.category] || item.category || "Other";

          const top = el("div", { className: "ep-bug-row-top" },
            el("div", { style: { minWidth: 0, flex: 1 } },
              el("div", { className: "ep-bug-meta-line" },
                el("span", { className: "ep-bug-sev-dot", style: { background: dotColor } }),
                el("span", { text: kindLabel + " · " + catLabel }),
                item.hasScreenshot ? el("span", { style: { display: "inline-flex", alignItems: "center", color: "#6EE7B7" }, title: "Has screenshot" }, ICONS.camera(13)) : null,
                el("span", { className: "num", style: { marginLeft: "auto" }, text: fmtRelTime(item.lastSeenMs) }),
              ),
              el("div", { className: "ep-bug-title", text: item.title }),
              el("div", {
                className: "ep-bug-sub num",
                text: (item.handle ? item.handle + " · " : "") + "v" + (item.appVersion || "?") + " · " + item.occurrenceCount + "×",
              }),
            ),
          );

          const ctxObj = item.context && typeof item.context === "object" ? item.context : null;
          const chips = [];
          chips.push("v" + (item.appVersion || "?"));
          chips.push(item.occurrenceCount + "×");
          if (item.handle) chips.push(item.handle);
          if (ctxObj && ctxObj.screen) chips.push("screen: " + String(ctxObj.screen));
          if (ctxObj && ctxObj.room) chips.push("room: " + String(ctxObj.room));
          if (ctxObj && ctxObj.os) chips.push(String(ctxObj.os));
          if (ctxObj && ctxObj.targetElement) chips.push("target: " + String(ctxObj.targetElement));
          if (ctxObj && ctxObj.cropped) chips.push("Cropped");

          const descText = (item.description || "").trim();
          const showDesc = Boolean(descText && descText !== (item.title || "").trim());
          const crumbs = Array.isArray(item.breadcrumbs) ? item.breadcrumbs.slice(-20) : [];

          const shotCard = item.hasScreenshot
            ? el("div", {
                className: "ep-bug-shot-card",
                onClick: () => { state.lightboxSrc = "/admin/api/bugs/" + encodeURIComponent(item.id) + "/screenshot"; render(); },
              },
                el("img", {
                  src: "/admin/api/bugs/" + encodeURIComponent(item.id) + "/screenshot",
                  alt: "Bug screenshot",
                  className: "ep-bug-shot-img",
                }),
                el("span", { className: "ep-bug-shot-hint", text: "Click to enlarge" }),
              )
            : null;

          const netUsage = ctxObj && ctxObj.networkUsage && typeof ctxObj.networkUsage === "object" ? ctxObj.networkUsage : null;
          const infoCol = el("div", { className: "ep-bug-info-col" },
            showDesc ? el("div", { className: "ep-bug-desc", text: descText }) : null,
            el("div", { className: "ep-bug-meta-chips" }, chips.map((c) => el("span", { className: "ep-bug-chip num", text: c }))),
            netUsage
              ? el("div", { className: "ep-bug-net-card" },
                  el("div", { className: "ep-bug-net-head" },
                    el("span", { text: "Session Network Usage" }),
                    el("span", { className: "num", text: fmtNetBytes(netUsage.totalBytes || 0) + " · " + fmtNetDur(netUsage.durationSecs ?? netUsage.elapsedSecs ?? 0) }),
                  ),
                  el("div", { className: "ep-bug-net-stats num" },
                    el("span", { text: "Stream ↓ " + fmtNetBytes(netUsage.streamRxBytes || 0) }),
                    el("span", { text: "Stream ↑ " + fmtNetBytes(netUsage.streamTxBytes || 0) }),
                    el("span", { text: "Voice Direct " + fmtNetBytes(netUsage.voiceDirectBytes ?? ((netUsage.voiceDirectTxBytes || 0) + (netUsage.voiceDirectRxBytes || 0))) }),
                    el("span", { text: "Voice TURN " + fmtNetBytes(netUsage.voiceTurnBytes ?? ((netUsage.voiceTurnTxBytes || 0) + (netUsage.voiceTurnRxBytes || 0))) }),
                  ),
                )
              : null,
            item.stackTrace
              ? el("div", { className: "ep-bug-section" },
                  el("div", { className: "ep-bug-section-head" },
                    el("span", { className: "ep-bug-section-label", text: "Stack Trace" }),
                    el("button", {
                      type: "button",
                      className: "ep-bug-copy-btn ep-press",
                      text: "Copy",
                      onClick: () => copyText(String(item.stackTrace), "Stack trace copied"),
                    }),
                  ),
                  el("pre", { className: "ep-bug-pre", text: item.stackTrace, style: { color: "#FDA4AF", maxHeight: "200px" } }),
                )
              : null,
            crumbs.length > 0
              ? el("div", { className: "ep-bug-section" },
                  el("div", { className: "ep-bug-section-head" },
                    el("span", { className: "ep-bug-section-label", text: "Activity (" + crumbs.length + ")" }),
                    el("button", {
                      type: "button",
                      className: "ep-bug-copy-btn ep-press",
                      text: "Copy JSON",
                      onClick: () => copyText(JSON.stringify(crumbs, null, 2), "Activity JSON copied"),
                    }),
                  ),
                  el("div", { className: "ep-bug-timeline" }, crumbs.map((c) => {
                    const ev = c && (c.event || c.kind || c.name) ? String(c.event || c.kind || c.name) : "event";
                    const detailTxt = c && c.detail !== undefined && c.detail !== null ? String(c.detail) : "";
                    return el("div", { className: "ep-bug-crumb-row", title: detailTxt || ev },
                      el("span", { className: "ep-bug-crumb-time num", text: fmtCrumbTime(c && (c.tsMs || c.ts_ms)) }),
                      el("span", { className: "ep-bug-crumb-ev", text: ev }),
                      el("span", { className: "ep-bug-crumb-detail", text: detailTxt }),
                    );
                  })),
                )
              : null,
          );

          const detail = isExp ? el("div", {
            className: "ep-bug-detail",
            onClick: (e) => e.stopPropagation(),
          },
            el("div", { className: "ep-bug-detail-grid" + (shotCard ? "" : " is-single") }, shotCard, infoCol),
            el("div", { className: "ep-bug-detail-footer" },
              el("span", {
                className: "ep-bug-footer-meta num",
                text: "Reported " + fmtRelTime(item.firstSeenMs || item.lastSeenMs) + (item.status ? " · " + item.status.replace("_", " ") : ""),
              }),
              el("div", { className: "ep-bug-actions-row" },
                el("button", {
                  type: "button",
                  className: "ep-btn-glass ep-press",
                  text: item.status === "resolved" ? "Reopen" : "Resolve",
                  onClick: async (e) => {
                    e.stopPropagation();
                    const next = item.status === "resolved" ? "open" : "resolved";
                    const res = await apiFetch("/admin/api/bugs/" + encodeURIComponent(item.id), {
                      method: "PATCH",
                      body: JSON.stringify({ status: next }),
                    });
                    if (res.data?.ok) {
                      showToast(next === "resolved" ? "Bug marked resolved" : "Bug reopened", "ok");
                      await loadActiveData(false);
                    } else {
                      showToast(res.data?.error || "Could not update bug status", "bad");
                    }
                  },
                }),
                (() => {
                  const isConfirmDel = state.bugConfirmDeleteId === item.id;
                  return el("button", {
                    type: "button",
                    className: "ep-btn-ghost-danger ep-press" + (isConfirmDel ? " is-confirm" : ""),
                    text: isConfirmDel ? "Confirm?" : "Delete",
                    onClick: async (e) => {
                      e.stopPropagation();
                      if (!isConfirmDel) {
                        state.bugConfirmDeleteId = item.id;
                        render();
                        return;
                      }
                      state.bugConfirmDeleteId = null;
                      const res = await apiFetch("/admin/api/bugs/" + encodeURIComponent(item.id), { method: "DELETE" });
                      if (res.data?.ok) {
                        showToast("Bug report deleted", "ok");
                        await loadActiveData(false);
                      } else {
                        showToast(res.data?.error || "Delete failed", "bad");
                        render();
                      }
                    },
                  });
                })(),
              ),
            ),
          ) : null;

          return el("div", {
            className: "ep-grouped-row is-tap" + (isExp ? " is-expanded" : ""),
            onClick: () => {
              state.bugConfirmDeleteId = null;
              state.bugsExpandedId = isExp ? null : item.id;
              render();
            },
          }, top, detail);
        }));

    const issuesPanel = el("div", { className: "ep-glass-well ep-panel" }, bugsHead, filterWrap, listWrap);

    return el("div", { className: "anim-tab-in" }, subTabBar, kpiRow, issuesPanel);
  }

  function renderQuotaTab() {
    const q = state.quotaData;
    if (!q) {
      return el("div", { className: "ep-glass-well ep-panel" }, el("div", { className: "ep-empty-note", text: "Loading Cloudflare quota telemetry..." }));
    }
    const limits = q.limits || { workerHttpPerDay: 100000, doRequestsPerDay: 100000, sqliteWritesPerDay: 100000 };
    const t = q.today || {};
    const pwh = q.perWatchHour || {};
    const fc = q.forecast || {};

    const meterCard = (label, used, max) => {
      const usedNum = Number(used || 0);
      const pct = Math.min(100, (usedNum / Math.max(1, max)) * 100);
      const tone = pct > 80 ? "coral" : pct > 50 ? "amber" : "emerald";
      const fillBg = pct > 80 ? "#F87171" : pct > 50 ? "#FBBF24" : "#A78BFA";
      return el("div", { className: "ep-metric-card ep-card-tint-" + tone },
        el("div", { className: "ep-metric-head" },
          el("span", { className: "ep-metric-label", text: label }),
        ),
        el("div", { className: "ep-metric-value num", text: usedNum.toLocaleString() }),
        el("div", { className: "ep-metric-sub num", text: pct.toFixed(1) + "% of " + Math.round(max / 1000) + "k" }),
        el("div", { className: "ep-quota-bar-track" },
          el("div", { className: "ep-quota-bar-fill", style: { width: pct.toFixed(1) + "%", background: fillBg } }),
        ),
      );
    };

    const dailyHrs = Math.max(0.5, Number(state.quotaDailyHours || 2));
    const estMaxDau = Math.floor((fc.hoursPerDayLimit || 0) / dailyHrs);
    const presets = [0.5, 1, 2, 3, 5];

    return el("div", { className: "anim-tab-in", style: { display: "flex", flexDirection: "column", gap: "14px" } },
      el("div", { className: "ep-metrics-grid ep-metrics-3" },
        meterCard("Worker HTTP", t.workerHttp, limits.workerHttpPerDay),
        meterCard("DO Requests", t.estimatedDoRequests, limits.doRequestsPerDay),
        meterCard("SQLite Writes", t.sqliteWrites, limits.sqliteWritesPerDay),
      ),
      el("div", { className: "ep-glass-well ep-panel" },
        el("div", { className: "ep-panel-head" },
          el("div", {},
            el("h3", { className: "ep-panel-title", text: "Cost Per Watch-Party Hour" }),
            el("p", {
              className: "ep-panel-desc ep-keep-mobile num",
              text: (q.period?.watchPartyHours || 0) + "h measured · " + (pwh.estimatedDoRequests || 0) + " DO req/hr · " + (t.turnGrants || 0) + " TURN",
            }),
          ),
        ),
        el("div", { className: "ep-stat-tiles ep-stat-tiles-3" }, [
          ["Playback Sync /hr", pwh.playbackSync || 0],
          ["Voice Signals /hr", pwh.voiceSignaling || 0],
          ["Chat & Social /hr", pwh.chatSocial || 0],
          ["Presence /hr", pwh.presenceFriends || 0],
          ["SQLite Writes /hr", pwh.sqliteWrites || 0],
          ["TURN Grants", t.turnGrants || 0],
        ].map(([label, val]) => {
          const n = Number(val || 0);
          return el("div", { className: "ep-stat-tile" }, [
            el("span", { className: "ep-stat-tile-label", text: label }),
            el("span", { className: "ep-stat-tile-val num" + (n === 0 ? " is-zero" : ""), text: fmtNum(n) }),
          ]);
        })),
      ),
      el("div", { className: "ep-glass-well ep-panel" },
        el("div", { className: "ep-panel-head" },
          el("div", {},
            el("h3", { className: "ep-panel-title", text: "Capacity Forecaster" }),
            el("p", { className: "ep-panel-desc", text: "Bottleneck: " + (fc.bottleneck || "sqlite_writes") + " · Excludes admin polling" }),
          ),
        ),
        el("div", { className: "ep-quota-presets" }, presets.map((p) =>
          el("button", {
            type: "button",
            className: "ep-quota-preset-btn num" + (Math.abs(dailyHrs - p) < 0.01 ? " is-active" : ""),
            text: p + "h",
            onClick: () => { state.quotaDailyHours = p; render(); },
          })
        )),
        el("div", { style: { display: "flex", flexDirection: "column", gap: "4px" } },
          el("div", { className: "ep-metric-label", text: "Estimated Free-Tier Ceiling" }),
          el("div", { className: "ep-metric-value num", text: "~" + estMaxDau.toLocaleString() + " DAU" }),
          el("div", { className: "ep-metric-sub num", text: "Up to " + Number(fc.hoursPerDayLimit || 0).toLocaleString() + " watch-party hours/day at " + dailyHrs.toFixed(1) + "h avg" }),
        ),
      ),
    );
  }

  function renderAccessTab() {
    const isOwner = state.user?.role === "owner";
    const users = state.team?.users || [];
    const audit = state.team?.auditLog || [];

    const totalAdmins = users.length;
    const ownerCount = users.filter((u) => u.role === "owner").length;
    const adminCount = Math.max(0, totalAdmins - ownerCount);
    const totalSessions = users.reduce((sum, u) => sum + Number(u.activeSessions || 0), 0);
    const failedEvents = audit.filter((r) => ["login_failed", "login_locked", "password_change_failed"].includes(r.action)).length;

    const strip = el("div", { className: "ep-metrics-grid ep-metrics-3" }, [
      metricCell(
        "Authorized Admins",
        fmtNum(totalAdmins),
        ownerCount + " owner · " + adminCount + " admin" + (adminCount === 1 ? "" : "s"),
        "amethyst"
      ),
      metricCell(
        "Active Sessions",
        fmtNum(totalSessions),
        "Across signed-in browsers",
        "emerald"
      ),
      metricCell(
        "Security Events",
        fmtNum(audit.length),
        failedEvents > 0 ? failedEvents + " failed or locked" : "No failed attempts logged",
        failedEvents > 0 ? "coral" : "sky"
      ),
    ]);

    const usersPanel = el("div", { className: "ep-glass-well ep-panel ep-access-card" }, [
      el("div", { className: "ep-panel-head" }, [
        el("div", {}, [
          el("h2", { className: "ep-panel-title", text: "Authorized Admins" }),
          el("p", { className: "ep-panel-desc", text: "Allowlisted accounts for epilod.anvum.com/admin" }),
        ]),
        isOwner
          ? el("button", {
              type: "button",
              className: "ep-btn-solid ep-btn-sm ep-press",
              onClick: () => {
                state.removeConfirmEmail = null;
                state.addAdminModalOpen = true;
                render();
              },
            }, "Add Admin")
          : null,
      ]),
      users.length === 0
        ? el("div", { className: "ep-empty-note", text: "No authorized accounts found." })
        : el("div", { className: "ep-member-list" }, users.map((u) => {
            const isSelf = u.email === state.user?.email;
            const isConfirmingRemove = state.removeConfirmEmail === u.email;
            const initial = (u.email || "?").trim().charAt(0).toUpperCase() || "?";
            return el("div", { className: "ep-member-row" }, [
              el("div", { className: "ep-member-main" }, [
                el("div", {
                  className: "ep-member-avatar" + (u.role === "owner" ? " is-owner" : ""),
                  text: initial,
                }),
                el("div", { className: "ep-member-info" }, [
                  el("div", { className: "ep-member-email" }, [
                    el("span", { className: "ep-member-email-text", text: u.email }),
                    el("span", {
                      className: "ep-role-pill" + (u.role === "owner" ? " is-owner" : ""),
                      text: u.role === "owner" ? "Owner" : "Admin",
                    }),
                    isSelf ? el("span", { className: "ep-role-pill is-self", text: "You" }) : null,
                    u.mustChangePassword ? el("span", { className: "ep-role-pill is-warn", text: "Temp password" }) : null,
                  ]),
                  el("div", {
                    className: "ep-member-meta num",
                    text: "Last sign-in " + fmtRelTime(u.lastLoginMs) +
                      " · " + fmtNum(u.activeSessions) + " active session" + (u.activeSessions === 1 ? "" : "s"),
                  }),
                ]),
              ]),
              isOwner && u.role !== "owner"
                ? el("div", { className: "ep-member-actions" }, [
                    el("button", {
                      type: "button",
                      className: "ep-btn-glass ep-press",
                      style: { height: "31px", padding: "0 11px", fontSize: "12px" },
                      onClick: () => {
                        state.removeConfirmEmail = null;
                        state.resetTargetEmail = u.email;
                        render();
                      },
                    }, "Reset"),
                    el("button", {
                      type: "button",
                      className: "ep-btn-ghost-danger ep-press" + (isConfirmingRemove ? " is-confirm" : ""),
                      onClick: async () => {
                        if (!isConfirmingRemove) {
                          state.removeConfirmEmail = u.email;
                          render();
                          return;
                        }
                        const res = await apiFetch("/admin/api/users?email=" + encodeURIComponent(u.email), { method: "DELETE" });
                        state.removeConfirmEmail = null;
                        if (res.data?.ok) {
                          showToast("Removed " + u.email);
                          await loadActiveData(false);
                        } else {
                          showToast(res.data?.error || "Delete failed", "bad");
                          render();
                        }
                      },
                    }, isConfirmingRemove ? "Confirm?" : "Remove"),
                  ])
                : null,
            ]);
          })),
    ]);

    const curPwEl = el("input", {
      type: "password",
      className: "ep-glass-input",
      autocomplete: "current-password",
      placeholder: "Enter current password",
      required: true,
    });
    const newPwEl = el("input", {
      type: "password",
      className: "ep-glass-input",
      autocomplete: "new-password",
      placeholder: "At least 10 characters",
      required: true,
    });

    const securityPanel = el("div", { className: "ep-glass-well ep-panel ep-access-card" }, [
      el("div", { className: "ep-panel-head" }, [
        el("div", {}, [
          el("h2", { className: "ep-panel-title", text: "Account & Sessions" }),
          el("p", { className: "ep-panel-desc", text: "Signed in as " + state.user.email }),
        ]),
      ]),
      el("form", {
        className: "ep-pw-stack",
        onSubmit: async (e) => {
          e.preventDefault();
          const res = await apiFetch("/admin/api/password", {
            method: "POST",
            body: JSON.stringify({ currentPassword: curPwEl.value, newPassword: newPwEl.value }),
          });
          if (res.data?.ok) {
            state.user.mustChangePassword = false;
            curPwEl.value = "";
            newPwEl.value = "";
            showToast("Password updated");
            await loadActiveData(false);
          } else {
            showToast(res.data?.error || "Password update failed", "bad");
          }
        },
      }, [
        el("div", { className: "ep-pw-fields" }, [
          el("label", { className: "ep-field-group" }, [
            el("span", { className: "ep-field-label", text: "Current password" }),
            curPwEl,
          ]),
          el("label", { className: "ep-field-group" }, [
            el("span", { className: "ep-field-label", text: "New password" }),
            newPwEl,
          ]),
        ]),
        el("div", { className: "ep-pw-footer" }, [
          el("span", { className: "ep-field-hint", text: "Minimum 10 characters" }),
          el("button", { type: "submit", className: "ep-btn-solid ep-press" }, "Update Password"),
        ]),
      ]),
      el("div", { className: "ep-session-box" }, [
        el("div", {}, [
          el("div", { className: "ep-member-email", text: "Revoke Sessions" }),
          el("div", { className: "ep-member-meta", text: isOwner ? "Sign out all browsers and admins immediately" : "Sign out your account across all browsers" }),
        ]),
        el("button", {
          type: "button",
          className: "ep-btn-ghost-danger ep-press" + (state.logoutAllConfirm ? " is-confirm" : ""),
          style: { height: "34px", padding: "0 13px", flexShrink: 0 },
          onClick: async () => {
            if (!state.logoutAllConfirm) {
              state.logoutAllConfirm = true;
              render();
              return;
            }
            state.logoutAllConfirm = false;
            await apiFetch("/admin/api/logout-all", { method: "POST", body: "{}" });
            state.user = null;
            showToast("All sessions revoked");
            render();
          },
        }, state.logoutAllConfirm ? "Confirm?" : "Sign out all"),
      ]),
    ]);

    const filterSets = {
      auth: new Set(["login_success", "logout"]),
      changes: new Set(["password_changed", "admin_added", "admin_removed", "admin_password_reset"]),
      alerts: new Set(["login_failed", "login_locked", "password_change_failed"]),
    };
    const activeFilter = state.auditFilter || "all";
    const filteredAudit = activeFilter === "all" || !filterSets[activeFilter]
      ? audit
      : audit.filter((row) => filterSets[activeFilter].has(row.action));
    const visibleAudit = state.showAllAudit ? filteredAudit : filteredAudit.slice(0, 8);

    const auditPanel = el("div", { className: "ep-glass-well ep-panel" }, [
      el("div", { className: "ep-panel-head" }, [
        el("div", {}, [
          el("h2", { className: "ep-panel-title", text: "Security Activity" }),
          el("p", { className: "ep-panel-desc", text: "Authentication and permission audit trail" }),
        ]),
        renderSegmented(
          "audit-filter",
          [
            { value: "all", label: "All" },
            { value: "auth", label: "Sign-ins" },
            { value: "changes", label: "Changes" },
            { value: "alerts", label: "Alerts" },
          ],
          activeFilter,
          (v) => {
            state.auditFilter = v;
            state.showAllAudit = false;
            render();
          },
          "ep-segmented-sm"
        ),
      ]),
      filteredAudit.length === 0
        ? el("div", { className: "ep-empty-note", text: audit.length === 0 ? "No events recorded." : "No events match this filter." })
        : el("div", {}, [
            el("div", { className: "ep-table-wrap ep-desktop-table" }, el("table", { className: "ep-table" }, [
              el("thead", {}, el("tr", {}, [el("th", { text: "When" }), el("th", { text: "Actor" }), el("th", { text: "Event" }), el("th", { text: "Target" })])),
              el("tbody", {}, visibleAudit.map((row) => {
                const info = formatAuditAction(row.action);
                return el("tr", {}, [
                  el("td", { className: "num", style: { color: "var(--color-muted)", whiteSpace: "nowrap" }, text: fmtRelTime(row.tsMs) }),
                  el("td", { text: row.actorEmail }),
                  el("td", { style: { whiteSpace: "nowrap" } }, [el("span", { className: "ep-audit-dot", style: { background: info.tone } }), info.label]),
                  el("td", { style: { color: "var(--color-secondary)" }, text: row.target || "—" }),
                ]);
              })),
            ])),
            el("div", { className: "ep-mobile-card-list ep-grouped-list" }, visibleAudit.map((row) => {
              const info = formatAuditAction(row.action);
              return el("div", { className: "ep-grouped-row" }, [
                el("div", { className: "ep-row-head" }, [
                  el("div", { style: { display: "flex", alignItems: "center", gap: "8px" } }, [
                    el("span", { className: "ep-bug-sev-dot", style: { background: info.tone } }),
                    el("span", { style: { fontWeight: "600", fontSize: "13px" }, text: info.label }),
                  ]),
                  el("span", { className: "num", style: { fontSize: "11.5px", color: "var(--color-muted)" }, text: fmtRelTime(row.tsMs) }),
                ]),
                el("div", { className: "ep-bug-sub", text: row.actorEmail + (row.target ? " → " + row.target : "") }),
              ]);
            })),
            renderShowMoreFooter(8, filteredAudit.length, state.showAllAudit, "events", () => {
              state.showAllAudit = !state.showAllAudit;
              render();
            }),
          ]),
    ]);

    return el("div", { className: "anim-tab-in ep-access-wrap" }, [
      strip,
      el("div", { className: "ep-access-grid" }, [usersPanel, securityPanel]),
      auditPanel,
    ]);
  }

  function renderModals() {
    if (state.lightboxSrc) {
      return el("div", {
        className: "ep-lightbox-backdrop",
        onClick: () => { state.lightboxSrc = null; render(); },
      }, [
        el("button", {
          type: "button",
          className: "ep-lightbox-close",
          "aria-label": "Close screenshot",
          onClick: (e) => { e.stopPropagation(); state.lightboxSrc = null; render(); },
        }, ICONS.close(18)),
        el("img", {
          src: state.lightboxSrc,
          alt: "Bug screenshot full view",
          className: "ep-lightbox-img",
          onClick: (e) => e.stopPropagation(),
        }),
      ]);
    }

    if (state.moreSheetOpen) {
      const moreTabs = ["releases", "engagement", "diagnostics", "access"]
        .map((id) => NAV_TABS.find((t) => t.value === id))
        .filter(Boolean);
      const sheetTints = {
        releases: "sky",
        engagement: "amethyst",
        diagnostics: "amber",
        access: "emerald",
      };
      return el("div", {
        className: "ep-sheet-backdrop",
        onClick: () => {
          state.moreSheetOpen = false;
          state.signOutConfirm = false;
          render();
        },
      }, el("div", {
        className: "ep-sheet-card",
        onClick: (e) => e.stopPropagation(),
      }, [
        el("div", { className: "ep-sheet-head" }, [
          el("h3", { className: "ep-sheet-title", text: "More" }),
          el("button", {
            type: "button",
            className: "ep-sheet-close-btn",
            "aria-label": "Close menu",
            onClick: () => {
              state.moreSheetOpen = false;
              state.signOutConfirm = false;
              render();
            },
          }, ICONS.close(15)),
        ]),
        el("div", { className: "ep-sheet-grid" }, moreTabs.map((t) =>
          el("button", {
            type: "button",
            className: "ep-sheet-tile ep-sheet-tint-" + (sheetTints[t.value] || "amethyst") + (state.tab === t.value ? " is-active" : ""),
            onClick: () => {
              state.moreSheetOpen = false;
              state.signOutConfirm = false;
              switchTab(t.value);
            },
          }, [
            el("div", { className: "ep-sheet-tile-icon" }, t.icon(18, state.tab === t.value)),
            el("div", {}, [
              el("div", { className: "ep-sheet-tile-title", text: t.label }),
              el("div", { className: "ep-sheet-tile-sub", text: t.value === "releases" ? "Rollout & versions" : t.value === "engagement" ? "Peak hours & regions" : t.value === "diagnostics" ? "Crash incidents" : "Admins & security" }),
            ]),
          ])
        )),
        el("div", { className: "ep-sheet-account" }, [
          el("div", { className: "ep-sheet-account-info" }, [
            el("span", { className: "ep-sheet-account-kicker", text: "Signed in" }),
            el("div", { className: "ep-sheet-email", text: state.user?.email || "" }),
          ]),
          el("button", {
            type: "button",
            className: "ep-sheet-signout-btn" + (state.signOutConfirm ? " is-confirm" : ""),
            onClick: async (e) => {
              if (!state.signOutConfirm) {
                state.signOutConfirm = true;
                const btn = e.currentTarget;
                btn.classList.add("is-confirm");
                btn.replaceChildren(ICONS.logout(14), document.createTextNode("Confirm?"));
                return;
              }
              state.moreSheetOpen = false;
              state.signOutConfirm = false;
              await apiFetch("/admin/api/logout", { method: "POST", body: "{}" });
              state.user = null;
              render();
            },
          }, [ICONS.logout(14), state.signOutConfirm ? "Confirm?" : "Sign out"]),
        ]),
      ]));
    }

    if (state.addAdminModalOpen) {
      const emailEl = el("input", { type: "email", className: "ep-glass-input", placeholder: "teammate@gmail.com", required: true });
      const pwEl = el("input", { type: "text", className: "ep-glass-input mono", placeholder: "Temporary password (10+ chars)", required: true });
      return el("div", {
        className: "ep-modal-backdrop",
        onClick: (e) => {
          if (e.target === e.currentTarget) {
            state.addAdminModalOpen = false;
            render();
          }
        },
      }, el("div", { className: "ep-glass-sheet ep-modal-card anim-pop-in" }, [
        el("div", { className: "ep-sheet-handle ep-mobile-only" }),
        el("h2", { className: "ep-panel-title", text: "Add Admin" }),
        el("p", { className: "ep-panel-desc", style: { marginTop: "5px" }, text: "Grant dashboard access with a temporary password they'll replace on first sign-in." }),
        el("form", {
          onSubmit: async (e) => {
            e.preventDefault();
            const res = await apiFetch("/admin/api/users", {
              method: "POST",
              body: JSON.stringify({ email: emailEl.value.trim(), password: pwEl.value }),
            });
            if (res.data?.ok) {
              state.addAdminModalOpen = false;
              showToast("Added " + res.data.email);
              await loadActiveData(false);
            } else {
              showToast(res.data?.error || "Could not add email", "bad");
            }
          },
        }, [
          el("div", { className: "ep-form-group" }, [
            el("label", { className: "ep-label", text: "Email Address" }),
            emailEl,
          ]),
          el("div", { className: "ep-form-group" }, [
            el("label", { className: "ep-label", text: "Temporary Password" }),
            el("div", { className: "ep-pw-inline" }, [
              pwEl,
              el("button", {
                type: "button",
                className: "ep-inline-gen",
                onClick: () => {
                  const pw = generateStrongPassword();
                  pwEl.value = pw;
                  if (navigator.clipboard) navigator.clipboard.writeText(pw).catch(() => {});
                  showToast("Password generated & copied");
                },
              }, "Generate"),
            ]),
          ]),
          el("div", { className: "ep-inline-actions", style: { marginTop: "18px", justifyContent: "flex-end" } }, [
            el("button", { type: "button", className: "ep-btn-glass ep-press", onClick: () => { state.addAdminModalOpen = false; render(); } }, "Cancel"),
            el("button", { type: "submit", className: "ep-btn-solid ep-press" }, "Add Admin"),
          ]),
        ]),
      ]));
    }

    if (state.passwordModalOpen) {
      const cur = el("input", { type: "password", className: "ep-glass-input", placeholder: "Current temporary password", required: true });
      const nxt = el("input", { type: "password", className: "ep-glass-input", placeholder: "New password (10+ characters)", required: true });
      return el("div", { className: "ep-modal-backdrop" }, el("div", { className: "ep-glass-sheet ep-modal-card anim-pop-in" }, [
        el("div", { className: "ep-sheet-handle ep-mobile-only" }),
        el("h2", { className: "ep-panel-title", text: "Set Permanent Password" }),
        el("p", { className: "ep-panel-desc", style: { marginTop: "5px" }, text: "Replace your temporary password with a private one (10+ characters)." }),
        el("form", {
          onSubmit: async (e) => {
            e.preventDefault();
            const res = await apiFetch("/admin/api/password", {
              method: "POST",
              body: JSON.stringify({ currentPassword: cur.value, newPassword: nxt.value }),
            });
            if (res.data?.ok) {
              state.user.mustChangePassword = false;
              state.passwordModalOpen = false;
              showToast("Password updated");
              render();
            } else {
              showToast(res.data?.error || "Update failed", "bad");
            }
          },
        }, [
          el("div", { className: "ep-form-group" }, [el("label", { className: "ep-label", text: "Current Password" }), cur]),
          el("div", { className: "ep-form-group" }, [el("label", { className: "ep-label", text: "New Password" }), nxt]),
          el("div", { className: "ep-inline-actions", style: { marginTop: "18px", justifyContent: "flex-end" } }, [
            el("button", { type: "button", className: "ep-btn-glass ep-press", onClick: () => { state.passwordModalOpen = false; render(); } }, "Later"),
            el("button", { type: "submit", className: "ep-btn-solid ep-press" }, "Save Password"),
          ]),
        ]),
      ]));
    }

    if (state.resetTargetEmail) {
      const pwEl = el("input", { type: "text", className: "ep-glass-input mono", placeholder: "New temporary password (10+ chars)", required: true });
      return el("div", {
        className: "ep-modal-backdrop",
        onClick: (e) => {
          if (e.target === e.currentTarget) {
            state.resetTargetEmail = null;
            render();
          }
        },
      }, el("div", { className: "ep-glass-sheet ep-modal-card anim-pop-in" }, [
        el("div", { className: "ep-sheet-handle ep-mobile-only" }),
        el("h2", { className: "ep-panel-title", text: "Reset Password" }),
        el("p", { className: "ep-panel-desc", style: { marginTop: "5px" }, text: "Set a temporary password for " + state.resetTargetEmail + ". Their active sessions will sign out." }),
        el("form", {
          onSubmit: async (e) => {
            e.preventDefault();
            const res = await apiFetch("/admin/api/users/reset-password", {
              method: "POST",
              body: JSON.stringify({ email: state.resetTargetEmail, password: pwEl.value }),
            });
            if (res.data?.ok) {
              showToast("Password reset for " + state.resetTargetEmail);
              state.resetTargetEmail = null;
              await loadActiveData(false);
            } else {
              showToast(res.data?.error || "Reset failed", "bad");
            }
          },
        }, [
          el("div", { className: "ep-form-group" }, [
            el("label", { className: "ep-label", text: "Temporary Password" }),
            el("div", { className: "ep-pw-inline" }, [
              pwEl,
              el("button", { type: "button", className: "ep-inline-gen", onClick: () => { pwEl.value = generateStrongPassword(); } }, "Generate"),
            ]),
          ]),
          el("div", { className: "ep-inline-actions", style: { marginTop: "18px", justifyContent: "flex-end" } }, [
            el("button", { type: "button", className: "ep-btn-glass ep-press", onClick: () => { state.resetTargetEmail = null; render(); } }, "Cancel"),
            el("button", { type: "submit", className: "ep-btn-solid ep-press" }, "Reset Password"),
          ]),
        ]),
      ]));
    }
    return null;
  }

  const NAV_TABS = [
    { value: "overview", label: "Overview", desc: "Real-time watchers, setup downloads, and active watch time", icon: ICONS.overview },
    { value: "watchers", label: "Watchers", desc: "Registered accounts, custom avatars, live online status, and watch history", icon: ICONS.watchers },
    { value: "releases", label: "Releases", desc: "Latest update rollout, CoreUpdates, installers, and client versions", icon: ICONS.releases },
    { value: "engagement", label: "Engagement", desc: "Watch party cadence, voice chat adoption, and regional reach", icon: ICONS.engagement },
    { value: "diagnostics", label: "Diagnostics", desc: "Grouped client crash reports and voice diagnostics", icon: ICONS.diagnostics },
    { value: "bugs", label: "Bugs", desc: "Auto errors, server failures, and user screenshot bug reports stored in R2", icon: ICONS.bugs },
    { value: "quota", label: "Quota", desc: "Cloudflare daily burn, watch-hour unit cost, and capacity forecast", icon: ICONS.quota },
    { value: "access", label: "Access", desc: "Allowlisted admin emails, password security, and active sessions", icon: ICONS.access },
  ];

  function switchTab(nextTab) {
    if (!VALID_TABS.has(nextTab)) return;
    if (state.tab === nextTab) {
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    state.tab = nextTab;
    state.removeConfirmEmail = null;
    state.logoutAllConfirm = false;
    state.bugConfirmDeleteId = null;
    state.broadcastConfirmEnd = false;
    if (window.location.hash !== "#" + nextTab) {
      window.location.hash = nextTab;
    }
    window.scrollTo(0, 0);
    render();
  }

  function createPersistentShell() {
    const liveDot = el("span", { className: "ep-status-dot" });
    const liveText = el("span", { className: "num", text: "0 online" });
    const mobileLiveDot = el("span", { className: "ep-status-dot" });
    const mobileLiveText = el("span", { className: "num", text: "0" });
    const mobilePageTitle = el("span", { className: "ep-mobile-page-title", text: "Overview" });
    const mobileRefreshIcon = ICONS.refresh(16);
    const mobileRefreshBtn = el("button", {
      type: "button",
      className: "ep-mobile-icon-btn",
      "aria-label": "Refresh",
      onClick: () => loadActiveData(state.tab === "releases", state.tab === "watchers"),
    }, mobileRefreshIcon);
    const emailSpan = el("span", { className: "ep-header-email" });
    const navDroplet = el("div", { className: "ep-droplet-pill" }, el("div", { className: "ep-nav-droplet-inner" }));
    const navBtns = new Map();

    const navButtonsList = NAV_TABS.map((t) => {
      const iconSlot = el("span", { style: { display: "inline-flex", alignItems: "center" } }, t.icon(15, state.tab === t.value));
      const btn = el("button", {
        type: "button",
        className: "ep-seg-btn" + (state.tab === t.value ? " is-active" : ""),
        onClick: () => switchTab(t.value),
      }, [iconSlot, el("span", { text: t.label })]);
      navBtns.set(t.value, { btn, iconSlot, iconFn: t.icon });
      return btn;
    });

    const navSegmented = el("div", { className: "ep-segmented ep-segmented-nav" }, [navDroplet, ...navButtonsList]);

    const desktopNav = el("nav", { className: "ep-header-nav-wrap", "aria-label": "Admin sections" }, navSegmented);
    const mobileLivePill = el("div", { className: "ep-mobile-live-pill" }, [mobileLiveDot, mobileLiveText]);
    const header = el("header", { className: "ep-web-header" }, el("div", { className: "ep-web-header-inner" }, [
      el("div", { className: "ep-header-brand" }, [
        brandIconImg(28),
        el("span", { className: "ep-header-name", text: "Epilod Party" }),
        el("span", { className: "ep-header-sep", text: "/" }),
        el("span", { className: "ep-header-scope", text: "Admin" }),
        mobilePageTitle,
        el("div", { className: "ep-header-live" }, [liveDot, liveText]),
      ]),
      el("div", { className: "ep-mobile-topbar-actions" }, [
        mobileLivePill,
        mobileRefreshBtn,
      ]),
      el("div", { className: "ep-header-right" }, [
        emailSpan,
        el("button", {
          type: "button",
          className: "ep-btn-glass ep-press",
          onClick: async () => {
            await apiFetch("/admin/api/logout", { method: "POST", body: "{}" });
            state.user = null;
            render();
          },
        }, [ICONS.logout(13), "Sign out"]),
      ]),
    ]));

    const dockDefs = [
      { id: "overview", label: "Home", icon: ICONS.overview },
      { id: "watchers", label: "Watchers", icon: ICONS.watchers },
      { id: "bugs", label: "Bugs", icon: ICONS.bugs },
      { id: "quota", label: "Quota", icon: ICONS.quota },
      { id: "more", label: "More", icon: ICONS.more },
    ];
    const dockBtns = new Map();
    const dockBugBadge = el("span", { className: "ep-dock-badge num", text: "0", style: { display: "none" } });
    const dockBubbleInner = el("div", { className: "ep-dock-bubble-inner" });
    const dockBubble = el("div", { className: "ep-dock-bubble" }, dockBubbleInner);

    let suppressDockClick = false;
    const dockButtons = dockDefs.map((d) => {
      const iconSlot = el("span", { className: "ep-dock-icon" }, d.icon(20, false));
      const btn = el("button", {
        type: "button",
        className: "ep-dock-btn",
        "data-dock-id": d.id,
        onClick: () => {
          if (suppressDockClick) {
            suppressDockClick = false;
            return;
          }
          if (d.id === "more") {
            state.moreSheetOpen = !state.moreSheetOpen;
            render();
          } else {
            state.moreSheetOpen = false;
            switchTab(d.id);
          }
        },
      }, [iconSlot, el("span", { text: d.label }), d.id === "bugs" ? dockBugBadge : null]);
      dockBtns.set(d.id, { btn, iconSlot, iconFn: d.icon });
      return btn;
    });

    const mobileDock = el("nav", { className: "ep-mobile-dock", "aria-label": "Mobile navigation" }, [dockBubble, ...dockButtons]);

    // Interactive touch-scrubbing across the floating glass capsule
    let dragState = null;
    const dockIdAtX = (localX) => {
      let bestId = dockDefs[0].id;
      let bestDist = Infinity;
      for (const d of dockDefs) {
        const entry = dockBtns.get(d.id);
        if (!entry) continue;
        const center = entry.btn.offsetLeft + entry.btn.offsetWidth / 2;
        const dist = Math.abs(localX - center);
        if (dist < bestDist) {
          bestDist = dist;
          bestId = d.id;
        }
      }
      return bestId;
    };
    const highlightDockVisual = (hoverId) => {
      for (const [id, entry] of dockBtns.entries()) {
        const isHit = id === hoverId;
        entry.btn.className = "ep-dock-btn" + (isHit ? " is-active" : "");
        entry.iconSlot.replaceChildren(entry.iconFn(20, isHit));
      }
    };
    mobileDock.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      const rect = mobileDock.getBoundingClientRect();
      dragState = {
        pointerId: e.pointerId,
        startX: e.clientX,
        rectLeft: rect.left,
        dockWidth: mobileDock.clientWidth,
        dragging: false,
        hoverId: null,
      };
    });
    mobileDock.addEventListener("pointermove", (e) => {
      if (!dragState || e.pointerId !== dragState.pointerId) return;
      const dx = Math.abs(e.clientX - dragState.startX);
      if (!dragState.dragging && dx > 6) {
        dragState.dragging = true;
        dockBubble.classList.add("is-dragging");
        try { mobileDock.setPointerCapture(e.pointerId); } catch {}
      }
      if (!dragState.dragging) return;
      const localX = e.clientX - dragState.rectLeft;
      const hoverId = dockIdAtX(localX);
      const hoverEntry = dockBtns.get(hoverId);
      const bubbleW = hoverEntry ? hoverEntry.btn.offsetWidth : dockBubble.offsetWidth || 64;
      const maxX = Math.max(5, dragState.dockWidth - bubbleW - 5);
      const clampedX = Math.max(5, Math.min(maxX, localX - bubbleW / 2));
      dockBubble.style.width = bubbleW + "px";
      dockBubble.style.transform = "translateX(" + clampedX + "px)";
      if (hoverId !== dragState.hoverId) {
        dragState.hoverId = hoverId;
        highlightDockVisual(hoverId);
      }
    });
    const finishDockDrag = (e, cancelled) => {
      if (!dragState || e.pointerId !== dragState.pointerId) return;
      const wasDragging = dragState.dragging;
      const targetId = dragState.hoverId;
      dragState = null;
      if (!wasDragging) return;
      dockBubble.classList.remove("is-dragging");
      try { mobileDock.releasePointerCapture(e.pointerId); } catch {}
      suppressDockClick = true;
      setTimeout(() => { suppressDockClick = false; }, 120);
      if (!cancelled && targetId) {
        if (targetId === "more") {
          state.moreSheetOpen = !state.moreSheetOpen;
          render();
        } else {
          state.moreSheetOpen = false;
          if (state.tab === targetId) {
            render();
          } else {
            switchTab(targetId);
          }
        }
      } else {
        syncShellHeader();
      }
    };
    mobileDock.addEventListener("pointerup", (e) => finishDockDrag(e, false));
    mobileDock.addEventListener("pointercancel", (e) => finishDockDrag(e, true));

    if (!window.__epShellResizeBound) {
      window.__epShellResizeBound = true;
      window.addEventListener("resize", () => {
        if (!shell) return;
        positionNavDroplet(false);
        positionDockBubble(false);
      });
    }

    const mainEl = el("main", { className: "ep-web-main" });
    const modalSlot = el("div", {});
    appEl.replaceChildren(header, mainEl, desktopNav, mobileDock, modalSlot);

    return {
      header,
      liveDot,
      liveText,
      mobileLiveDot,
      mobileLiveText,
      mobileLivePill,
      mobilePageTitle,
      mobileRefreshIcon,
      emailSpan,
      navDroplet,
      navBtns,
      dockBubble,
      dockBtns,
      dockBugBadge,
      mobileDock,
      mainEl,
      modalSlot,
      initializedNav: false,
      lastNavTab: null,
      initializedDock: false,
      lastDockId: null,
    };
  }

  function getActiveDockId() {
    if (state.moreSheetOpen || ["releases", "engagement", "diagnostics", "access"].includes(state.tab)) {
      return "more";
    }
    return state.tab;
  }

  function positionNavDroplet(animate) {
    if (!shell) return;
    const activeEntry = shell.navBtns.get(state.tab);
    if (!activeEntry) return;
    const b = activeEntry.btn;
    if (b.offsetWidth === 0) return;
    if (!animate || !shell.initializedNav) {
      shell.navDroplet.style.transition = "none";
      shell.navDroplet.style.width = b.offsetWidth + "px";
      shell.navDroplet.style.transform = "translateX(" + b.offsetLeft + "px)";
      void shell.navDroplet.offsetWidth;
      shell.navDroplet.style.transition = "";
      shell.initializedNav = true;
      shell.lastNavTab = state.tab;
    } else {
      if (state.tab !== shell.lastNavTab) {
        shell.navDroplet.classList.remove("is-gliding");
        void shell.navDroplet.offsetWidth;
        shell.navDroplet.classList.add("is-gliding");
      }
      shell.navDroplet.style.width = b.offsetWidth + "px";
      shell.navDroplet.style.transform = "translateX(" + b.offsetLeft + "px)";
      shell.lastNavTab = state.tab;
    }
  }

  function positionDockBubble(animate) {
    if (!shell) return;
    const activeDockId = getActiveDockId();
    const activeEntry = shell.dockBtns.get(activeDockId);
    if (!activeEntry) return;
    const b = activeEntry.btn;
    if (b.offsetWidth === 0) return;
    if (!animate || !shell.initializedDock) {
      shell.dockBubble.style.transition = "none";
      shell.dockBubble.style.width = b.offsetWidth + "px";
      shell.dockBubble.style.transform = "translateX(" + b.offsetLeft + "px)";
      void shell.dockBubble.offsetWidth;
      shell.dockBubble.style.transition = "";
      shell.initializedDock = true;
      shell.lastDockId = activeDockId;
    } else {
      if (activeDockId !== shell.lastDockId) {
        shell.dockBubble.classList.remove("is-gliding");
        void shell.dockBubble.offsetWidth;
        shell.dockBubble.classList.add("is-gliding");
      }
      shell.dockBubble.style.width = b.offsetWidth + "px";
      shell.dockBubble.style.transform = "translateX(" + b.offsetLeft + "px)";
      shell.lastDockId = activeDockId;
    }
  }

  function syncShellHeader() {
    if (!shell) return;
    const liveOnline = state.analytics?.live?.onlineNow ?? 0;
    const activeTabObj = NAV_TABS.find((t) => t.value === state.tab) || NAV_TABS[0];
    shell.liveDot.className = "ep-status-dot" + (liveOnline > 0 ? " is-live" : "");
    shell.liveText.textContent = fmtNum(liveOnline) + " online";
    shell.mobileLiveDot.className = "ep-status-dot" + (liveOnline > 0 ? " is-live" : "");
    shell.mobileLivePill.className = "ep-mobile-live-pill" + (liveOnline > 0 ? " is-live" : "");
    shell.mobileLiveText.textContent = fmtNum(liveOnline);
    shell.mobilePageTitle.textContent = activeTabObj.label;
    shell.mobileRefreshIcon.setAttribute("class", state.loading ? "ep-spin" : "");
    shell.emailSpan.textContent = state.user.email;
    shell.emailSpan.title = state.user.email;

    const openBugs = Number(state.bugsData?.summary?.open || 0);
    if (openBugs > 0) {
      shell.dockBugBadge.style.display = "inline-block";
      shell.dockBugBadge.textContent = openBugs > 99 ? "99+" : String(openBugs);
    } else {
      shell.dockBugBadge.style.display = "none";
    }

    const activeDockId = getActiveDockId();
    for (const [id, entry] of shell.dockBtns.entries()) {
      const active = id === activeDockId;
      entry.btn.className = "ep-dock-btn" + (active ? " is-active" : "");
      entry.iconSlot.replaceChildren(entry.iconFn(20, active));
    }

    for (const [val, entry] of shell.navBtns.entries()) {
      const isActive = state.tab === val;
      entry.btn.className = "ep-seg-btn" + (isActive ? " is-active" : "");
      entry.iconSlot.replaceChildren(entry.iconFn(15, isActive));
    }

    requestAnimationFrame(() => {
      positionNavDroplet(true);
      positionDockBubble(true);
    });
  }

  function renderLoadingSkeleton(tab) {
    const skel = (height) => el("div", { className: "ep-skeleton", style: height ? { height } : undefined });
    const metricStrip = (cols) =>
      el("div", { className: "ep-metrics-grid ep-metrics-" + cols }, Array.from({ length: cols }, () => skel("106px")));

    if (tab === "watchers") {
      return el("div", { style: { display: "flex", flexDirection: "column", gap: "22px" } }, [
        metricStrip(4),
        skel("380px"),
      ]);
    }
    if (tab === "releases") {
      return el("div", { style: { display: "flex", flexDirection: "column", gap: "22px" } }, [
        metricStrip(3),
        skel("200px"),
        skel("260px"),
      ]);
    }
    if (tab === "engagement") {
      return el("div", { style: { display: "flex", flexDirection: "column", gap: "22px" } }, [
        metricStrip(4),
        el("div", { className: "ep-grid-2" }, [skel("240px"), skel("240px")]),
        skel("220px"),
      ]);
    }
    if (tab === "diagnostics") {
      return el("div", { style: { display: "flex", flexDirection: "column", gap: "22px" } }, [
        metricStrip(3),
        skel("300px"),
      ]);
    }
    if (tab === "bugs") {
      return el("div", { style: { display: "flex", flexDirection: "column", gap: "16px" } }, [
        metricStrip(4),
        skel("64px"),
        skel("240px"),
      ]);
    }
    if (tab === "quota") {
      return el("div", { style: { display: "flex", flexDirection: "column", gap: "16px" } }, [
        metricStrip(3),
        skel("180px"),
        skel("160px"),
      ]);
    }
    if (tab === "access") {
      return el("div", { style: { display: "flex", flexDirection: "column", gap: "22px" } }, [
        metricStrip(3),
        el("div", { className: "ep-access-grid" }, [skel("280px"), skel("280px")]),
        skel("260px"),
      ]);
    }
    return el("div", { style: { display: "flex", flexDirection: "column", gap: "22px" } }, [
      metricStrip(4),
      skel("320px"),
      el("div", { className: "ep-grid-2" }, [skel("240px"), skel("240px")]),
    ]);
  }

  function renderDashboard() {
    if (!shell || !appEl.contains(shell.header)) {
      shell = createPersistentShell();
    }
    syncShellHeader();

    const activeTabObj = NAV_TABS.find((t) => t.value === state.tab) || NAV_TABS[0];
    const showRange = state.tab === "overview" || state.tab === "engagement";

    const pageActions = el("div", { className: "ep-page-actions" }, [
      showRange
        ? renderSegmented(
            "page-range",
            [
              { value: 1, label: "24h" },
              { value: 7, label: "7d" },
              { value: 30, label: "30d" },
              { value: 90, label: "90d" },
              { value: 0, label: "All" },
            ],
            state.rangeDays,
            (days) => {
              if (state.rangeDays === days) return;
              state.rangeDays = days;
              loadActiveData(false);
            },
            "ep-segmented-sm"
          )
        : null,
      state.tab === "watchers"
        ? el("button", {
            type: "button",
            className: "ep-btn-glass ep-press",
            onClick: () => { state.broadcastDrawerOpen = true; render(); },
          }, [
            makeSvg(13, [
              { d: "M4.9 19.1A10 10 0 0 1 4.9 4.9M19.1 4.9A10 10 0 0 1 19.1 19.1M8.5 15.5A5 5 0 0 1 8.5 8.5M15.5 8.5A5 5 0 0 1 15.5 15.5", stroke: "currentColor", "stroke-width": "1.7", "stroke-linecap": "round" },
              { tag: "circle", cx: "12", cy: "12", r: "1.6", fill: "currentColor" },
            ]),
            "Broadcast",
            state.broadcastsData?.active ? el("span", { className: "ep-live-dot-mini" }) : null,
          ])
        : null,
      state.tab === "watchers"
        ? el("button", {
            type: "button",
            className: "ep-btn-glass ep-press",
            onClick: () => { state.ipBansDrawerOpen = true; render(); },
          }, [
            makeSvg(13, [
              { d: "M12 3.5L19.5 6.8V12.2C19.5 16.7 16.2 19.6 12 21C7.8 19.6 4.5 16.7 4.5 12.2V6.8L12 3.5Z", stroke: "currentColor", "stroke-width": "1.75", "stroke-linejoin": "round" },
              { d: "M9.5 9.5L14.5 14.5M14.5 9.5L9.5 14.5", stroke: "currentColor", "stroke-width": "1.75", "stroke-linecap": "round" },
            ]),
            "IP Bans",
            (state.ipBansList || []).length > 0 ? el("span", { className: "ep-header-count-chip num", text: fmtNum(state.ipBansList.length) }) : null,
          ])
        : null,
      el("button", {
        type: "button",
        className: "ep-btn-glass ep-press",
        onClick: () => loadActiveData(state.tab === "releases", state.tab === "watchers"),
      }, [ICONS.refresh(13), state.tab === "releases" ? "Sync GitHub" : state.tab === "watchers" ? "Sync Live Status" : "Refresh"]),
    ]);

    const pageHead = el("div", { className: "ep-page-head" + (showRange ? "" : " ep-page-head-no-range") }, [
      el("div", {}, [
        el("h1", { className: "ep-page-title", text: activeTabObj.label }),
        el("p", { className: "ep-page-desc", text: activeTabObj.desc }),
      ]),
      pageActions,
    ]);

    let bodyNode;
    if (state.loading || !state.analytics) {
      bodyNode = renderLoadingSkeleton(state.tab);
    } else if (state.tab === "overview") {
      bodyNode = renderOverviewTab(state.analytics);
    } else if (state.tab === "watchers") {
      bodyNode = renderWatchersTab();
    } else if (state.tab === "releases") {
      bodyNode = renderReleasesTab(state.analytics);
    } else if (state.tab === "engagement") {
      bodyNode = renderEngagementTab(state.analytics);
    } else if (state.tab === "diagnostics") {
      bodyNode = renderDiagnosticsTab();
    } else if (state.tab === "bugs") {
      bodyNode = renderBugsTab();
    } else if (state.tab === "quota") {
      bodyNode = renderQuotaTab();
    } else {
      bodyNode = renderAccessTab();
    }

    shell.mainEl.replaceChildren(pageHead, bodyNode);
    const modal = renderModals();
    const drawer = renderWatcherDrawer();
    const bcDrawer = renderBroadcastDrawer();
    const ipDrawer = renderIpBansDrawer();
    const overlays = [modal, drawer, bcDrawer, ipDrawer].filter(Boolean);
    shell.modalSlot.replaceChildren(...overlays);
  }

  function render() {
    hideTooltip();
    syncBodyScrollLock();
    if (!state.user) renderLogin();
    else renderDashboard();
  }

  let resizeTimer = null;
  let lastMobile = isMobileViewport();
  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (!state.user) return;
      const nowMobile = isMobileViewport();
      if (nowMobile !== lastMobile) {
        lastMobile = nowMobile;
        render();
      } else {
        syncShellHeader();
      }
    }, 120);
  });

  window.addEventListener("hashchange", () => {
    const nextTab = readTabFromHash();
    if (nextTab !== state.tab) {
      state.tab = nextTab;
      window.scrollTo(0, 0);
      render();
    }
  });

  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (state.broadcastDrawerOpen) { state.broadcastDrawerOpen = false; render(); }
      else if (state.ipBansDrawerOpen) { state.ipBansDrawerOpen = false; render(); }
      else if (state.selectedWatcherId) closeWatcherDrawer();
    }
  });

  bootstrap();
})();
`;
}
