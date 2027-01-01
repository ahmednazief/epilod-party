import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { transformSync } from "esbuild";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

type ResolveDynamicBadgeFn = (params: {
  resolvedWid: string;
  localWatcherId: string;
  selfBadge?: { tier?: string | null; label?: string | null; explicit?: boolean } | null;
  friends?: ReadonlyArray<{
    watcherId: string;
    badgeTier?: string | null;
    badgeLabel?: string | null;
    badgeExplicit?: boolean;
  }>;
  isAr: boolean;
}) => {
  dynamicTier: string | null;
  dynamicLabel: string;
  explicitlyRemoved: boolean;
};

function loadProductionResolveDynamicBadge(): ResolveDynamicBadgeFn {
  const src = fs.readFileSync(path.join(REPO_ROOT, "src/components/ui/VerifiedBadge.tsx"), "utf8").replace(/\r\n/g, "\n");
  const start = src.indexOf("const DYNAMIC_BADGE_LABELS:");
  const end = src.indexOf("\nfunction DynamicBadgeSvg(");
  assert.ok(start >= 0 && end > start, "Could not locate badge resolution block in VerifiedBadge.tsx");
  const block = src.slice(start, end).replace(/\bexport\s+/g, "");
  const js = transformSync(block, {
    loader: "ts",
    target: "es2022",
  }).code;
  const factory = new Function(`${js}\nreturn resolveDynamicBadge;`);
  return factory();
}

const resolveDynamicBadge = loadProductionResolveDynamicBadge();

const SELF_ID = "w_314b0999751943e317ee1d94";
const FRIEND_ID = "w_89479710ab2f6e1a941d90d6";

test("selfBadge.explicit: true with tier 'none' suppresses static fallback", () => {
  const res = resolveDynamicBadge({
    resolvedWid: SELF_ID,
    localWatcherId: SELF_ID,
    selfBadge: { tier: "none", label: "", explicit: true },
    isAr: false,
  });
  assert.deepEqual(res, { dynamicTier: null, dynamicLabel: "", explicitlyRemoved: true });
});

test("friend badgeExplicit: true with badgeTier 'none' suppresses static fallback", () => {
  const res = resolveDynamicBadge({
    resolvedWid: FRIEND_ID,
    localWatcherId: SELF_ID,
    friends: [{ watcherId: FRIEND_ID, badgeTier: "none", badgeLabel: "", badgeExplicit: true }],
    isAr: false,
  });
  assert.deepEqual(res, { dynamicTier: null, dynamicLabel: "", explicitlyRemoved: true });
});

test("older payloads omitting badgeExplicit/explicit retain backward-compatible fallback", () => {
  const selfRes = resolveDynamicBadge({
    resolvedWid: SELF_ID,
    localWatcherId: SELF_ID,
    selfBadge: { tier: "none", label: "" },
    isAr: false,
  });
  assert.deepEqual(selfRes, { dynamicTier: null, dynamicLabel: "", explicitlyRemoved: false });

  const friendRes = resolveDynamicBadge({
    resolvedWid: FRIEND_ID,
    localWatcherId: SELF_ID,
    friends: [{ watcherId: FRIEND_ID, badgeTier: "none", badgeLabel: "" }],
    isAr: false,
  });
  assert.deepEqual(friendRes, { dynamicTier: null, dynamicLabel: "", explicitlyRemoved: false });
});

test("unknown or prototype-key badgeTier values are safely ignored without crashes", () => {
  for (const badTier of ["superadmin", "future_tier", "__proto__", "constructor", "toString", ""]) {
    const selfRes = resolveDynamicBadge({
      resolvedWid: SELF_ID,
      localWatcherId: SELF_ID,
      selfBadge: { tier: badTier, label: "Spoofed" },
      isAr: false,
    });
    assert.deepEqual(selfRes, { dynamicTier: null, dynamicLabel: "", explicitlyRemoved: false });

    const friendRes = resolveDynamicBadge({
      resolvedWid: FRIEND_ID,
      localWatcherId: SELF_ID,
      friends: [{ watcherId: FRIEND_ID, badgeTier: badTier, badgeLabel: "Spoofed" }],
      isAr: true,
    });
    assert.deepEqual(friendRes, { dynamicTier: null, dynamicLabel: "", explicitlyRemoved: false });
  }
});

test("recognized dynamic badges (including og_beta) resolve EN/AR labels and custom labels", () => {
  const enOg = resolveDynamicBadge({
    resolvedWid: FRIEND_ID,
    localWatcherId: SELF_ID,
    friends: [{ watcherId: FRIEND_ID, badgeTier: "og_beta", badgeLabel: "" }],
    isAr: false,
  });
  assert.deepEqual(enOg, {
    dynamicTier: "og_beta",
    dynamicLabel: "Verified OG Beta Tester",
    explicitlyRemoved: false,
  });

  const arOg = resolveDynamicBadge({
    resolvedWid: SELF_ID,
    localWatcherId: SELF_ID,
    selfBadge: { tier: "og_beta", label: "" },
    isAr: true,
  });
  assert.deepEqual(arOg, {
    dynamicTier: "og_beta",
    dynamicLabel: "مُجرّب مبكر موثّق (OG)",
    explicitlyRemoved: false,
  });

  const custom = resolveDynamicBadge({
    resolvedWid: FRIEND_ID,
    localWatcherId: SELF_ID,
    friends: [{ watcherId: FRIEND_ID, badgeTier: "founder", badgeLabel: "  Core Creator  " }],
    isAr: false,
  });
  assert.deepEqual(custom, {
    dynamicTier: "founder",
    dynamicLabel: "Core Creator",
    explicitlyRemoved: false,
  });
});

test("VerifiedBadge uses resolveDynamicBadge and does not read arbitrary unvalidated tiers", () => {
  const src = fs.readFileSync(path.join(REPO_ROOT, "src/components/ui/VerifiedBadge.tsx"), "utf8");
  assert.match(src, /Object\.hasOwn\(DYNAMIC_BADGE_LABELS,\s*tier\)/);
  assert.match(src, /resolveDynamicBadge\(\{/);
});
