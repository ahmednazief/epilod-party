# Epilod Party — 40-Domain Master Audit Taxonomy

**Audit Phase:** Phase 00 (Batch 1)  
**Policy:** Every domain (`D01`–`D40`) is evaluated across 6 verification layers (Static, Logic, Security, Runtime, Edge Case, Integration) using strict 5-state verdicts (`PASS`, `FAIL`, `PARTIAL`, `BLOCKED`, `NOT TESTED`).

| Domain ID | Domain Name | Assigned Phase(s) | Batch | Primary Findings Document |
| --- | --- | --- | --- | --- |
| `D01` | Security (1.1 Authn/Authz, 1.2 Identity, 1.3 Network, 1.4 App, 1.5 Crypto, 1.6 Privacy, 1.7 Supply Chain) | Phase 01 (+ cross-checks 02, 05, 06, 08, 11, 16) | Batch 1 | `SECURITY_FINDINGS.md` |
| `D02` | Identity, Accounts (OAuth) & Profiles | Phase 02 | Batch 1 | `IDENTITY_AND_MEMBERSHIP_FINDINGS.md` |
| `D03` | Membership, Licensing & Legacy Migration | Phase 02 | Batch 1 | `IDENTITY_AND_MEMBERSHIP_FINDINGS.md` |
| `D04` | Friends System & Presence (4.1–4.4) | Phase 03 | Batch 1 | `FRIENDS_AND_ROOMS_FINDINGS.md` |
| `D05` | Rooms, Watch Squads & Party Management | Phase 04 | Batch 1 | `FRIENDS_AND_ROOMS_FINDINGS.md` |
| `D06` | Voice System, DSP, P2P & Cloudflare TURN (6.1–6.7) | Phase 05 | Batch 2 | `VOICE_FINDINGS.md` |
| `D07` | Text Chat, DMs & Messaging (7.1–7.5) | Phase 06 | Batch 2 | `CHAT_FINDINGS.md` |
| `D08` | Video Synchronization (8.1–8.6) | Phase 07 | Batch 2 | `VIDEO_SYNC_FINDINGS.md` |
| `D09` | Media Player (`mpv`) & Playback | Phase 07 | Batch 2 | `FUNCTIONAL_FINDINGS.md` |
| `D10` | Data Integrity & Data Management | Phase 08 | Batch 2 | `DATA_AND_STORAGE_FINDINGS.md` |
| `D11` | Cache Management & User Preferences Persistence | Phase 09 | Batch 2 | `CACHE_AND_PERSISTENCE_FINDINGS.md` |
| `D12` | Storage & File System | Phase 08 | Batch 2 | `DATA_AND_STORAGE_FINDINGS.md` |
| `D13` | Application Lifecycle (Startup, Runtime, Shutdown, Recovery) | Phase 10 | Batch 2 | `LIFECYCLE_AND_RECOVERY_FINDINGS.md` |
| `D14` | Network & Backend Infrastructure (Cloudflare Worker & DOs) | Phase 11 | Batch 3 | `NETWORK_AND_BACKEND_FINDINGS.md` |
| `D15` | Notification System | Phase 12 | Batch 3 | `FUNCTIONAL_FINDINGS.md` |
| `D16` | Sound Effects & Audio UX | Phase 12 | Batch 3 | `FUNCTIONAL_FINDINGS.md` |
| `D17` | Animations & Motion | Phase 13 | Batch 3 | `VISUAL_AND_UX_FINDINGS.md` |
| `D18` | Visual UI (18.1–18.5 + Screenshots) | Phase 13 | Batch 3 | `VISUAL_AND_UX_FINDINGS.md` |
| `D19` | Responsiveness & Window Management (7 Resolutions) | Phase 14 | Batch 3 | `VISUAL_AND_UX_FINDINGS.md` |
| `D20` | Interaction & Input | Phase 13 | Batch 3 | `VISUAL_AND_UX_FINDINGS.md` |
| `D21` | Navigation & State Management | Phase 13 | Batch 3 | `VISUAL_AND_UX_FINDINGS.md` |
| `D22` | Settings & Preferences | Phase 09 | Batch 2 | `CACHE_AND_PERSISTENCE_FINDINGS.md` |
| `D23` | Performance & Resource Management (CPU, Memory, GPU) | Phase 15 | Batch 3 | `PERFORMANCE_FINDINGS.md` |
| `D24` | Compatibility (Windows 10/11, HW, Paths, Perms) | Phase 17 | Batch 4 | `FUNCTIONAL_FINDINGS.md` |
| `D25` | Installation, Partial/Full Updates & Uninstallation | Phase 16 | Batch 4 | `LIFECYCLE_AND_RECOVERY_FINDINGS.md` |
| `D26` | Error Handling, Crash Reporting & Diagnostics Security | Phase 01, Phase 10 | Batch 1–2 | `SECURITY_FINDINGS.md`, `LIFECYCLE_AND_RECOVERY_FINDINGS.md` |
| `D27` | Accessibility | Phase 14 | Batch 3 | `VISUAL_AND_UX_FINDINGS.md` |
| `D28` | Localization & Internationalization (Unicode, Arabic, RTL) | Phase 06, Phase 14 | Batch 2–3 | `CHAT_FINDINGS.md`, `VISUAL_AND_UX_FINDINGS.md` |
| `D29` | Concurrency & Race Conditions | Phase 18 | Batch 4 | `INTEGRATION_FINDINGS.md` |
| `D30` | Long-Running Session Reliability | Phase 15 | Batch 3 | `PERFORMANCE_FINDINGS.md` |
| `D31` | Edge Cases & Failure Injection | Phase 19 | Batch 4 | `INTEGRATION_FINDINGS.md` |
| `D32` | Cross-Subsystem Integration (22+ Pairs) | Phase 18 | Batch 4 | `INTEGRATION_FINDINGS.md` |
| `D33` | Regression Testing Audit | Phase 20 | Batch 4 | `REGRESSION_FINDINGS.md` |
| `D34` | Architecture & Code Quality | Phase 00, Phase 18 | Batch 1, 4 | `COMPLETE_ARCHITECTURE_MAP.md`, `INTEGRATION_FINDINGS.md` |
| `D35` | Automated Testing & QA Infrastructure | Phase 01 | Batch 1 | `SECURITY_FINDINGS.md` / `REGRESSION_FINDINGS.md` |
| `D36` | User Experience & Product Logic | Phase 13 | Batch 3 | `VISUAL_AND_UX_FINDINGS.md` |
| `D37` | Cross-Feature Stress & Chaos Testing (Scenarios A–D) | Phase 19 | Batch 4 | `INTEGRATION_FINDINGS.md` |
| `D38` | Feature Completeness | Phase 00, Phase 13 | Batch 1, 3 | `COMPLETE_FEATURE_INVENTORY.md`, `VISUAL_AND_UX_FINDINGS.md` |
| `D39` | Business Logic & Rules | Phase 02, 03, 04 | Batch 1 | `IDENTITY_AND_MEMBERSHIP_FINDINGS.md`, `FRIENDS_AND_ROOMS_FINDINGS.md` |
| `D40` | Production Readiness | Phase 11, Phase 17 | Batch 3–4 | `NETWORK_AND_BACKEND_FINDINGS.md`, `FINAL_AUDIT_REPORT.md` |
