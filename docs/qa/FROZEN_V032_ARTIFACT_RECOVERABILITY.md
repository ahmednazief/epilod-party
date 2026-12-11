# Frozen v0.3.2 Installer Recoverability Report

**Date:** 2026-12-11  
**Mode:** Strictly Read-Only Forensic Search  
**Target Artifact:** `target/release/Epilod Party Setup.exe`  
**Expected Size:** `66,264,583` bytes  
**Expected SHA-256:** `084F1A5645ED590CA8FF8098934FC5C3B91916369D2D8E82E27747F97DCEFEC9`

---

## 1. Exact Matching Copies Found

- **None (`0` local byte-for-byte matches).**

---

## 2. Non-Matching Candidates Inspected

| Path | Size (bytes) | SHA-256 | Notes |
| :--- | :---: | :--- | :--- |
| `target/release/Epilod Party Setup.exe` | `66,457,448` | `867B3C92FE8D506130E2006FCEEDFEB5D7117A659CB73D558FD827F24D6E86C5` | Overwritten by `v0.3.9` build |
| `target/release/rc/0.3.3-rc.1/Epilod Party Setup.exe` | `66,274,515` | `37BB6D81D3F866ABC75DFB0027011525E84FD27C2BADB2421F5D96DB8DCB7F4A` | Intact `0.3.3-rc.1` RC artifact |
| `target/release/epilod-setup.exe` | `3,524,096` | `17E31C4690AD632FFC7982FB64DC3A7E0EDC6122BCF32B3A416F1C7FCEAA03B0` | `v0.3.9` unbundled setup stub |

---

## 3. Git & Remote Recoverability

- **Git-Tracked Binaries:** `git ls-files "*Setup*.exe"` returned **empty** — installer binaries are not tracked in Git.
- **Git Tags:** Tag `v0.3.2` exists in Git history (`v0.3.0` through `v0.3.9`), so `v0.3.2` source code is intact.
- **Conclusion:** Locally, the exact frozen `v0.3.2` binary is **not recoverable** from project-local directories or Git objects. Recovery of the exact byte-for-byte binary requires downloading the published `v0.3.2` release asset from GitHub Releases (`https://github.com/ahmednazief/epilod-party/releases/tag/v0.3.2`) if it was published there.
