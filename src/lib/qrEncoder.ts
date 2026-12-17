// Minimal pure-TypeScript ISO/IEC 18004 QR Code encoder (Byte mode, ECC Level M, Versions 1..6)
// Zero external dependencies.

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i += 1) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsEncode(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGeneratorPoly(ecCount);
  const res = new Uint8Array(data.length + ecCount);
  res.set(data);
  for (let i = 0; i < data.length; i += 1) {
    const coef = res[i];
    if (coef !== 0) {
      for (let j = 0; j < gen.length; j += 1) {
        res[i + j] ^= gfMul(gen[j], coef);
      }
    }
  }
  return res.slice(data.length);
}

// Version 1..6 ECC Level M specs: [totalDataBytes, ecBytesPerBlock, numBlocks]
const QR_V_SPEC_M: ReadonlyArray<readonly [number, number, number]> = [
  [0, 0, 0],
  [16, 10, 1], // V1: 21x21, max 14 byte-mode chars
  [28, 16, 1], // V2: 25x25, max 26 chars
  [44, 26, 1], // V3: 29x29, max 42 chars
  [64, 18, 2], // V4: 33x33, max 62 chars
  [86, 24, 2], // V5: 37x37, max 84 chars
  [108, 16, 4], // V6: 41x41, max 106 chars
];

const ALIGN_POS: ReadonlyArray<readonly number[]> = [
  [],
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
];

function chooseVersion(byteLen: number): number {
  for (let v = 1; v < QR_V_SPEC_M.length; v += 1) {
    const [dataBytes] = QR_V_SPEC_M[v];
    // 4-bit mode + 8-bit length + byteLen * 8 + 4-bit terminator <= dataBytes * 8
    if (2 + byteLen <= dataBytes) return v;
  }
  return 6;
}

function encodeDataCodewords(bytes: Uint8Array, version: number): Uint8Array {
  const [totalData, ecPerBlock, numBlocks] = QR_V_SPEC_M[version];
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i -= 1) {
      bits.push((val >>> i) & 1);
    }
  };

  pushBits(0b0100, 4); // Byte mode
  const maxBytes = Math.min(bytes.length, totalData - 2);
  pushBits(maxBytes, 8);
  for (let i = 0; i < maxBytes; i += 1) {
    pushBits(bytes[i], 8);
  }
  pushBits(0, Math.min(4, totalData * 8 - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);

  const data = new Uint8Array(totalData);
  for (let i = 0; i < bits.length / 8; i += 1) {
    let b = 0;
    for (let j = 0; j < 8; j += 1) b = (b << 1) | bits[i * 8 + j];
    data[i] = b;
  }
  let padIdx = 0;
  for (let i = bits.length / 8; i < totalData; i += 1) {
    data[i] = padIdx % 2 === 0 ? 0xec : 0x11;
    padIdx += 1;
  }

  const blockSize = Math.floor(totalData / numBlocks);
  const remainder = totalData % numBlocks;
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;
  for (let b = 0; b < numBlocks; b += 1) {
    const len = blockSize + (b >= numBlocks - remainder ? 1 : 0);
    const slice = data.slice(offset, offset + len);
    offset += len;
    dataBlocks.push(slice);
    ecBlocks.push(rsEncode(slice, ecPerBlock));
  }

  const out: number[] = [];
  const maxBlockLen = blockSize + (remainder > 0 ? 1 : 0);
  for (let i = 0; i < maxBlockLen; i += 1) {
    for (let b = 0; b < numBlocks; b += 1) {
      if (i < dataBlocks[b].length) out.push(dataBlocks[b][i]);
    }
  }
  for (let i = 0; i < ecPerBlock; i += 1) {
    for (let b = 0; b < numBlocks; b += 1) {
      out.push(ecBlocks[b][i]);
    }
  }
  return new Uint8Array(out);
}

function formatBitsForMask(maskId: number): number {
  // ECC Level M = 0b00
  const data = (0b00 << 3) | (maskId & 0b111);
  let rem = data << 10;
  const gen = 0b10100110111;
  for (let i = 14; i >= 10; i -= 1) {
    if ((rem >>> i) & 1) rem ^= gen << (i - 10);
  }
  return ((data << 10) | rem) ^ 0b101010000010010;
}

export function encodeQrMatrix(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text);
  const version = chooseVersion(bytes.length);
  const size = version * 4 + 17;
  const codewords = encodeDataCodewords(bytes, version);

  const grid: Array<Array<boolean | null>> = Array.from({ length: size }, () =>
    Array<boolean | null>(size).fill(null),
  );
  const reserved: boolean[][] = Array.from({ length: size }, () =>
    Array<boolean>(size).fill(false),
  );

  const setFixed = (r: number, c: number, val: boolean) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    grid[r][c] = val;
    reserved[r][c] = true;
  };

  const placeFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr += 1) {
      for (let dc = -1; dc <= 7; dc += 1) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const inBox = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const dark =
          inBox &&
          (dr === 0 ||
            dr === 6 ||
            dc === 0 ||
            dc === 6 ||
            (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
        setFixed(r, c, dark);
      }
    }
  };

  placeFinder(0, 0);
  placeFinder(0, size - 7);
  placeFinder(size - 7, 0);

  for (let i = 8; i < size - 8; i += 1) {
    setFixed(6, i, i % 2 === 0);
    setFixed(i, 6, i % 2 === 0);
  }
  setFixed(size - 8, 8, true);

  const aligns = ALIGN_POS[version];
  for (const ar of aligns) {
    for (const ac of aligns) {
      if (reserved[ar][ac]) continue;
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          const dark = Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0);
          setFixed(ar + dr, ac + dc, dark);
        }
      }
    }
  }

  // Reserve format info cells
  for (let i = 0; i < 9; i += 1) {
    if (i !== 6) {
      reserved[8][i] = true;
      reserved[i][8] = true;
    }
  }
  for (let i = 0; i < 8; i += 1) {
    reserved[8][size - 1 - i] = true;
    reserved[size - 1 - i][8] = true;
  }

  // Place data bits in zig-zag
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  let up = true;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col -= 1;
    for (let step = 0; step < size; step += 1) {
      const r = up ? size - 1 - step : step;
      for (let dc = 0; dc < 2; dc += 1) {
        const c = col - dc;
        if (reserved[r][c]) continue;
        const bit =
          bitIdx < totalBits
            ? Boolean((codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1)
            : false;
        grid[r][c] = bit;
        bitIdx += 1;
      }
    }
    up = !up;
  }

  // Evaluate mask 0..7 and pick lowest penalty
  const maskFn = (mask: number, r: number, c: number): boolean => {
    switch (mask) {
      case 0:
        return (r + c) % 2 === 0;
      case 1:
        return r % 2 === 0;
      case 2:
        return c % 3 === 0;
      case 3:
        return (r + c) % 3 === 0;
      case 4:
        return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
      case 5:
        return ((r * c) % 2) + ((r * c) % 3) === 0;
      case 6:
        return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
      default:
        return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    }
  };

  let bestMask = 0;
  let bestScore = Infinity;
  let bestMatrix: boolean[][] = [];

  for (let mask = 0; mask < 8; mask += 1) {
    const m: boolean[][] = Array.from({ length: size }, (_, r) =>
      Array.from({ length: size }, (_, c) => {
        const base = Boolean(grid[r][c]);
        return reserved[r][c] ? base : maskFn(mask, r, c) ? !base : base;
      }),
    );

    const fmt = formatBitsForMask(mask);
    for (let i = 0; i < 6; i += 1) m[8][i] = Boolean((fmt >>> (14 - i)) & 1);
    m[8][7] = Boolean((fmt >>> 8) & 1);
    m[8][8] = Boolean((fmt >>> 7) & 1);
    m[7][8] = Boolean((fmt >>> 6) & 1);
    for (let i = 9; i < 15; i += 1) m[14 - i][8] = Boolean((fmt >>> (14 - i)) & 1);

    for (let i = 0; i < 7; i += 1) m[size - 1 - i][8] = Boolean((fmt >>> (14 - i)) & 1);
    m[size - 8][8] = true;
    for (let i = 0; i < 8; i += 1) m[8][size - 8 + i] = Boolean((fmt >>> (7 - i)) & 1);

    let penalty = 0;
    for (let r = 0; r < size; r += 1) {
      let run = 1;
      for (let c = 1; c < size; c += 1) {
        if (m[r][c] === m[r][c - 1]) {
          run += 1;
          if (run === 5) penalty += 3;
          else if (run > 5) penalty += 1;
        } else {
          run = 1;
        }
      }
    }
    for (let c = 0; c < size; c += 1) {
      let run = 1;
      for (let r = 1; r < size; r += 1) {
        if (m[r][c] === m[r - 1][c]) {
          run += 1;
          if (run === 5) penalty += 3;
          else if (run > 5) penalty += 1;
        } else {
          run = 1;
        }
      }
    }
    if (penalty < bestScore) {
      bestScore = penalty;
      bestMask = mask;
      bestMatrix = m;
    }
  }
  void bestMask;
  return bestMatrix;
}
