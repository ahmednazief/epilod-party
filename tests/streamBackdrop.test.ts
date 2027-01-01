import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { buildSync } from "esbuild";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

type StreamBackdropModule = typeof import("../src/lib/streamBackdrop");

async function loadStreamBackdropModule(): Promise<StreamBackdropModule> {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "epilod-stream-backdrop-"));
  const outFile = path.join(outDir, "bundle.mjs");
  try {
    buildSync({
      entryPoints: [path.join(REPO_ROOT, "src/lib/streamBackdrop.ts")],
      outfile: outFile,
      bundle: true,
      format: "esm",
      platform: "node",
      target: "node22",
    });
    return (await import(pathToFileURL(outFile).href)) as StreamBackdropModule;
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
}

const backdropMod = await loadStreamBackdropModule();
const { clearStreamBackdropCacheForTests, fetchStreamBackdrop, getCachedStreamBackdrop } =
  backdropMod;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

test("movie resolves Cinemeta HD background and ignores portrait-only posters", async () => {
  clearStreamBackdropCacheForTests();
  const originalFetch = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = async (input) => {
    const url = String(input);
    calls.push(url);
    if (url.includes("v3-cinemeta.strem.io/catalog/movie/")) {
      return jsonResponse({
        metas: [
          {
            id: "tt0816692",
            name: "Interstellar",
            releaseInfo: "2014",
            poster: "https://images.metahub.space/poster/small/tt0816692/img",
            background: "https://images.metahub.space/background/medium/tt0816692/img",
          },
        ],
      });
    }
    return jsonResponse({ metas: [] });
  };

  try {
    const art = await fetchStreamBackdrop("Interstellar.2014.1080p.BluRay.mkv");
    assert.deepEqual(art, {
      url: "https://images.metahub.space/background/medium/tt0816692/img",
      fallbackUrls: [],
      source: "cinemeta-bg",
    });
    assert.equal(calls.length, 2); // Checks series too when movie catalog has < 2 candidates.

    // Portrait-only result with no imdb id must return null (never poster).
    globalThis.fetch = async () =>
      jsonResponse({
        metas: [
          {
            id: "custom-no-imdb",
            name: "Portrait Only Film",
            poster: "https://images.metahub.space/poster/small/tt9999999/img",
          },
        ],
      });
    const miss = await fetchStreamBackdrop("Portrait.Only.Film.2025.mkv");
    assert.equal(miss, null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("series prioritizes HD TVMaze background, then Cinemeta background, then 16:9 episode still", async () => {
  clearStreamBackdropCacheForTests();
  const originalFetch = globalThis.fetch;

  try {
    // 1. TVMaze HD background (>= 1200px wide) wins over Cinemeta background.
    globalThis.fetch = async (input) => {
      const url = String(input);
      if (url.includes("api.tvmaze.com/search/shows")) {
        return jsonResponse([{ score: 1, show: { id: 169, name: "Breaking Bad", weight: 100 } }]);
      }
      if (url.includes("api.tvmaze.com/shows/169/images")) {
        return jsonResponse([
          {
            type: "poster",
            resolutions: {
              original: { url: "https://static.tvmaze.com/uploads/images/original_untouched/0/1.jpg", width: 2000, height: 3000 },
            },
          },
          {
            type: "background",
            resolutions: {
              original: { url: "https://static.tvmaze.com/uploads/images/original_untouched/219/547904.jpg", width: 1920, height: 1080 },
            },
          },
        ]);
      }
      if (url.includes("v3-cinemeta.strem.io/catalog/series/")) {
        return jsonResponse({
          metas: [
            {
              id: "tt0903747",
              name: "Breaking Bad",
              background: "https://images.metahub.space/background/medium/tt0903747/img",
            },
          ],
        });
      }
      return jsonResponse([]);
    };
    const hd = await fetchStreamBackdrop("Breaking.Bad.S01E01.1080p.mkv");
    assert.deepEqual(hd, {
      url: "https://static.tvmaze.com/uploads/images/original_untouched/219/547904.jpg",
      fallbackUrls: ["https://images.metahub.space/background/medium/tt0903747/img"],
      source: "tvmaze-bg",
    });

    // 2. When TVMaze only has small/missing backgrounds, Cinemeta background wins.
    clearStreamBackdropCacheForTests();
    globalThis.fetch = async (input) => {
      const url = String(input);
      if (url.includes("api.tvmaze.com/search/shows")) {
        return jsonResponse([{ score: 1, show: { id: 200, name: "Small Bg Show", weight: 90 } }]);
      }
      if (url.includes("api.tvmaze.com/shows/200/images")) {
        return jsonResponse([
          {
            type: "background",
            resolutions: {
              original: { url: "https://static.tvmaze.com/uploads/images/original_untouched/1/2.jpg", width: 800, height: 450 },
            },
          },
        ]);
      }
      if (url.includes("v3-cinemeta.strem.io/catalog/series/")) {
        return jsonResponse({
          metas: [
            {
              id: "tt1234567",
              name: "Small Bg Show",
              background: "https://images.metahub.space/background/medium/tt1234567/img",
            },
          ],
        });
      }
      return jsonResponse([]);
    };
    const cm = await fetchStreamBackdrop("Small.Bg.Show.S02E03.720p.mkv");
    assert.deepEqual(cm, {
      url: "https://images.metahub.space/background/medium/tt1234567/img",
      fallbackUrls: ["https://static.tvmaze.com/uploads/images/original_untouched/1/2.jpg"],
      source: "cinemeta-bg",
    });

    // 3. When neither show background exists, falls back to TVMaze 16:9 episode still.
    clearStreamBackdropCacheForTests();
    globalThis.fetch = async (input) => {
      const url = String(input);
      if (url.includes("api.tvmaze.com/search/shows")) {
        return jsonResponse([{ score: 1, show: { id: 300, name: "Still Only Show", weight: 80 } }]);
      }
      if (url.includes("api.tvmaze.com/shows/300/images")) {
        return jsonResponse([
          {
            type: "poster",
            resolutions: {
              original: { url: "https://static.tvmaze.com/uploads/images/original_untouched/3/4.jpg", width: 1000, height: 1500 },
            },
          },
        ]);
      }
      if (url.includes("api.tvmaze.com/shows/300/episodebynumber?season=1&number=5")) {
        return jsonResponse({
          image: {
            original: "https://static.tvmaze.com/uploads/images/original_untouched/405/1012681.jpg",
          },
        });
      }
      return jsonResponse({ metas: [] });
    };
    const still = await fetchStreamBackdrop("Still.Only.Show.S01E05.mkv");
    assert.deepEqual(still, {
      url: "https://static.tvmaze.com/uploads/images/original_untouched/405/1012681.jpg",
      fallbackUrls: [],
      source: "tvmaze-still",
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("hashed filenames return null with zero network calls", async () => {
  clearStreamBackdropCacheForTests();
  const originalFetch = globalThis.fetch;
  let fetchCount = 0;
  globalThis.fetch = async () => {
    fetchCount += 1;
    return jsonResponse({});
  };
  try {
    const art = await fetchStreamBackdrop("a1b2c3d4e5f6.mkv");
    assert.equal(art, null);
    assert.equal(fetchCount, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("untrusted artwork hosts are rejected for CSP safety", async () => {
  clearStreamBackdropCacheForTests();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    jsonResponse({
      metas: [
        {
          id: "custom-untrusted",
          name: "Untrusted Host Movie",
          background: "https://evil.example.com/backdrop.jpg",
        },
      ],
    });
  try {
    const art = await fetchStreamBackdrop("Untrusted.Host.Movie.2024.mkv");
    assert.equal(art, null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("ephemeral memory cache never touches localStorage, respects TTL, and evicts past 12 entries", async () => {
  clearStreamBackdropCacheForTests();
  const originalFetch = globalThis.fetch;
  const originalLocalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const originalDateNow = Date.now;
  let localStorageWrites = 0;
  let nowMs = 1_000_000;
  Date.now = () => nowMs;

  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: () => null,
      setItem: () => {
        localStorageWrites += 1;
      },
      removeItem: () => undefined,
      clear: () => undefined,
    },
  });

  let fetchCalls = 0;
  globalThis.fetch = async (input) => {
    fetchCalls += 1;
    const url = String(input);
    const match = url.match(/search=([^.]+)\.json/);
    const q = match ? decodeURIComponent(match[1]) : "Film";
    const id = `tt${String(1000000 + fetchCalls)}`;
    return jsonResponse({
      metas: [
        {
          id,
          name: q,
          background: `https://images.metahub.space/background/medium/${id}/img`,
        },
      ],
    });
  };

  try {
    // Fill 13 distinct movies -> oldest ("Movie 01") must be evicted at cap 12.
    for (let i = 1; i <= 13; i += 1) {
      const name = `Cache Movie ${String(i).padStart(2, "0")}.2024.mkv`;
      const res = await fetchStreamBackdrop(name);
      assert.ok(res?.url);
    }
    assert.equal(localStorageWrites, 0, "streamBackdrop must never write to localStorage");
    assert.equal(getCachedStreamBackdrop("Cache Movie 01.2024.mkv"), undefined);
    assert.ok(getCachedStreamBackdrop("Cache Movie 13.2024.mkv")?.url);

    // Advance past 20-minute hit TTL -> entry expires.
    nowMs += 21 * 60 * 1000;
    assert.equal(getCachedStreamBackdrop("Cache Movie 13.2024.mkv"), undefined);
  } finally {
    Date.now = originalDateNow;
    globalThis.fetch = originalFetch;
    if (originalLocalStorage) {
      Object.defineProperty(globalThis, "localStorage", originalLocalStorage);
    } else {
      delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  }
});

test("aborting first caller (React StrictMode remount) does not poison shared in-flight fetch", async () => {
  clearStreamBackdropCacheForTests();
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;

  globalThis.fetch = async (_input, init) => {
    fetchCalls += 1;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, 40);
      init?.signal?.addEventListener(
        "abort",
        () => {
          clearTimeout(timer);
          reject(new Error("aborted"));
        },
        { once: true },
      );
    });
    return jsonResponse({
      metas: [
        {
          id: "tt0816692",
          name: "Interstellar",
          releaseInfo: "2014",
          background: "https://images.metahub.space/background/medium/tt0816692/img",
        },
      ],
    });
  };

  try {
    const c1 = new AbortController();
    const c2 = new AbortController();
    const p1 = fetchStreamBackdrop("Interstellar.2014.1080p.mkv", c1.signal);
    const p2 = fetchStreamBackdrop("Interstellar.2014.1080p.mkv", c2.signal);
    c1.abort();

    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(r1, null);
    assert.deepEqual(r2, {
      url: "https://images.metahub.space/background/medium/tt0816692/img",
      fallbackUrls: [],
      source: "cinemeta-bg",
    });
    assert.equal(fetchCalls, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Arabic movie and series titles resolve via Wikidata P345 with origin=* to Metahub HD backdrops", async () => {
  clearStreamBackdropCacheForTests();
  const originalFetch = globalThis.fetch;
  const seenUrls: string[] = [];

  globalThis.fetch = async (input) => {
    const url = String(input);
    seenUrls.push(url);
    if (url.includes("action=wbsearchentities")) {
      assert.match(url, /origin=\*/);
      if (url.includes(encodeURIComponent("الفيل الأزرق"))) {
        return jsonResponse({ search: [{ id: "Q16124384" }] });
      }
      if (url.includes(encodeURIComponent("الحشاشين"))) {
        return jsonResponse({ search: [{ id: "Q115800000" }, { id: "Q99999" }] });
      }
      return jsonResponse({ search: [] });
    }
    if (url.includes("action=wbgetentities")) {
      assert.match(url, /origin=\*/);
      return jsonResponse({
        entities: {
          Q16124384: {
            claims: { P345: [{ mainsnak: { datavalue: { value: "tt3461252" } } }] },
          },
          Q115800000: {
            claims: { P345: [{ mainsnak: { datavalue: { value: "tt21200366" } } }] },
          },
          Q99999: {
            claims: { P345: [{ mainsnak: { datavalue: { value: "tt11111111" } } }] },
          },
        },
      });
    }
    return jsonResponse({});
  };

  try {
    const movie = await fetchStreamBackdrop("الفيل الأزرق.2014.mkv");
    assert.deepEqual(movie, {
      url: "https://images.metahub.space/background/medium/tt3461252/img",
      fallbackUrls: [],
      source: "wikidata-bg",
    });

    const series = await fetchStreamBackdrop("الحشاشين الحلقة 1.mkv");
    assert.deepEqual(series, {
      url: "https://images.metahub.space/background/medium/tt21200366/img",
      fallbackUrls: ["https://images.metahub.space/background/medium/tt11111111/img"],
      source: "wikidata-bg",
    });
    assert.ok(seenUrls.some((u) => u.includes("www.wikidata.org")));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("multiple ranked Cinemeta movie results populate fallbackUrls for 404 resilience", async () => {
  clearStreamBackdropCacheForTests();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("v3-cinemeta.strem.io/catalog/movie/")) {
      return jsonResponse({
        metas: [
          {
            id: "tt43689538",
            name: "El Feel El Azraq",
            releaseInfo: "2014",
            background: "https://images.metahub.space/background/medium/tt43689538/img",
          },
          {
            id: "tt3461252",
            name: "El Feel El Azraq 1",
            releaseInfo: "2014",
            background: "https://images.metahub.space/background/medium/tt3461252/img",
          },
          {
            id: "tt10515086",
            name: "El Feel El Azraq 2",
            releaseInfo: "2019",
            background: "https://images.metahub.space/background/medium/tt10515086/img",
          },
        ],
      });
    }
    return jsonResponse({ metas: [] });
  };
  try {
    const art = await fetchStreamBackdrop("El.Feel.El.Azraq.2014.1080p.mkv");
    assert.deepEqual(art, {
      url: "https://images.metahub.space/background/medium/tt43689538/img",
      fallbackUrls: [
        "https://images.metahub.space/background/medium/tt3461252/img",
        "https://images.metahub.space/background/medium/tt10515086/img",
      ],
      source: "cinemeta-bg",
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("tauri.conf.json CSP permits Wikidata API in connect-src without changing img-src", () => {
  const conf = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, "src-tauri/tauri.conf.json"), "utf8"),
  ) as { app: { security: { csp: string } } };
  const csp = conf.app.security.csp;
  assert.match(csp, /connect-src[^;]*https:\/\/www\.wikidata\.org/);
  assert.doesNotMatch(csp, /img-src[^;]*wikidata\.org/);
});

test("generic and ultra-short local filenames return null with zero network calls", async () => {
  clearStreamBackdropCacheForTests();
  const originalFetch = globalThis.fetch;
  let fetchCount = 0;
  globalThis.fetch = async () => {
    fetchCount += 1;
    return jsonResponse({});
  };
  try {
    for (const name of ["video1.mp4", "movie.mkv", "clip_2.mp4", "sample.mkv", "a.mkv", "ab.mp4"]) {
      const art = await fetchStreamBackdrop(name);
      assert.equal(art, null, `expected null for generic name ${name}`);
    }
    assert.equal(fetchCount, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("unrelated false-positive titles are rejected by confidence gate", async () => {
  clearStreamBackdropCacheForTests();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("api.tvmaze.com/search/shows")) {
      return jsonResponse([
        { score: 0.9, show: { id: 999, name: "Completely Different Show", weight: 100 } },
      ]);
    }
    if (url.includes("api.tvmaze.com/shows/999/images")) {
      return jsonResponse([
        {
          type: "background",
          resolutions: {
            original: {
              url: "https://static.tvmaze.com/uploads/images/original_untouched/99/999.jpg",
              width: 1920,
              height: 1080,
            },
          },
        },
      ]);
    }
    if (url.includes("v3-cinemeta.strem.io/catalog/")) {
      return jsonResponse({
        metas: [
          {
            id: "tt7777777",
            name: "Unrelated Documentary",
            background: "https://images.metahub.space/background/medium/tt7777777/img",
          },
        ],
      });
    }
    return jsonResponse({ search: [] });
  };

  try {
    const seriesMiss = await fetchStreamBackdrop("Quantum.Mystery.S01E01.mkv");
    assert.equal(seriesMiss, null);
    const movieMiss = await fetchStreamBackdrop("Midnight.Expressway.2024.mkv");
    assert.equal(movieMiss, null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
