import type { WorldConfig } from "./config";
import { clamp, fbm, hash3, hashString, hashUnit, lerp, ridged, smoothstep } from "./noise";
import { placeName, type DistrictKind } from "./names";

/**
 * Top of the deterministic generation hierarchy:
 *   seed → continents/landscape → settlement locations → city boundaries.
 * Lower levels (rail network, city blocks, buildings) live in rail.ts and city.ts.
 * Nothing here stores the world: every query is a pure function plus bounded caches.
 */
export const REGION = 2400; // metres per planning cell (one settlement at most)
export const SEA_LEVEL = 0;

export interface Settlement {
  i: number;
  j: number;
  x: number;
  z: number;
  /** Plateau height the town is built on. */
  y: number;
  /** 1 remote hamlet … 7 major city centre. */
  tier: number;
  radius: number;
  name: string;
  /** Street-grid orientation in radians. */
  rotation: number;
  /** Base street spacing in metres. */
  spacing: number;
  coastal: boolean;
  palette: number;
  hash: number;
}
export const TIER_NAMES = [
  "",
  "Remote hamlet",
  "Village",
  "Small town",
  "Garden suburb",
  "Market town",
  "City",
  "Grand city",
];
const TIER_RADIUS = [0, 80, 150, 240, 330, 430, 560, 700];

export class LRU<K, V> {
  private map = new Map<K, V>();
  constructor(private limit: number) {}
  get(key: K): V | undefined {
    const v = this.map.get(key);
    if (v !== undefined) {
      this.map.delete(key);
      this.map.set(key, v);
    }
    return v;
  }
  set(key: K, v: V) {
    this.map.set(key, v);
    if (this.map.size > this.limit) this.map.delete(this.map.keys().next().value as K);
  }
  get size() {
    return this.map.size;
  }
}

export class World {
  readonly salt: number;
  private settlementCache = new LRU<string, Settlement | null>(4096);
  private geoBias: number;
  private mountainBias: number;
  constructor(readonly config: WorldConfig) {
    this.salt = hashString(config.seed);
    this.geoBias = { balanced: 0.32, coastal: 0.12, islands: 0.02, lowland: 0.5, mountain: 0.45 }[config.geography];
    this.mountainBias = { balanced: 0, coastal: -0.1, islands: -0.05, lowland: -0.35, mountain: 0.3 }[config.geography];
  }

  /** Continentality in roughly [-1, 1]: negative is open sea. */
  continent(x: number, z: number) {
    const s = this.salt;
    const scale = this.config.geography === "islands" ? 3200 : 8000;
    return fbm(x / scale + 11.3, z / scale - 7.1, 4, s + 11) + this.geoBias;
  }

  /** Natural landscape height before settlements and railways reshape it. */
  baseHeight(x: number, z: number): number {
    const s = this.salt;
    const c = this.continent(x, z);
    const landT = smoothstep(-0.05, 0.35, c);
    const hills = fbm(x / 820, z / 820, 5, s + 23) * 22 + fbm(x / 260, z / 260, 3, s + 29) * 3;
    const mountainMask = smoothstep(0.05, 0.45, fbm(x / 6500, z / 6500, 3, s + 31) + this.mountainBias);
    const ridge = ridged(x / 2100, z / 2100, 5, s + 37);
    const mountains = ridge * ridge * 330 * mountainMask * smoothstep(0.08, 0.4, c);
    let h = c * 55 + hills * (0.25 + 0.75 * landT) + mountains;
    // Rivers: a meandering zero-set of low-frequency noise carves valleys and channels.
    const r = Math.abs(fbm(x / 2700 + 3.7, z / 2700 - 1.9, 3, s + 41));
    const valley = 1 - smoothstep(0, 0.17, r);
    h = h * (1 - 0.6 * valley * landT);
    const channel = 1 - smoothstep(0.012, 0.03, r);
    h = lerp(h, Math.min(h, -2.2), channel * smoothstep(0.0, 0.2, c + 0.1));
    return h;
  }
  /** A river factor in [0, 1] (1 = in the channel); useful for decoration and naming. */
  riverAt(x: number, z: number) {
    const r = Math.abs(fbm(x / 2700 + 3.7, z / 2700 - 1.9, 3, this.salt + 41));
    return 1 - smoothstep(0.012, 0.05, r);
  }

  /** Settlement planned for one region cell, or null. Deterministic and cached. */
  settlement(i: number, j: number): Settlement | null {
    const key = `${i},${j}`;
    const hit = this.settlementCache.get(key);
    if (hit !== undefined) return hit;
    const s = this.plan(i, j);
    this.settlementCache.set(key, s);
    return s;
  }
  private plan(i: number, j: number): Settlement | null {
    const salt = this.salt;
    let best: { x: number; z: number; score: number; h: number } | null = null;
    for (let k = 0; k < 5; k++) {
      const x = (i + 0.5 + (hashUnit(i, j, k, salt + 101) - 0.5) * 0.38) * REGION;
      const z = (j + 0.5 + (hashUnit(i, j, k, salt + 103) - 0.5) * 0.38) * REGION;
      const h = this.baseHeight(x, z);
      if (h < 2 || h > 190) continue;
      let rough = 0, water = 0;
      for (let a = 0; a < 8; a++) {
        const ang = (a / 8) * Math.PI * 2;
        const hh = this.baseHeight(x + Math.cos(ang) * 160, z + Math.sin(ang) * 160);
        rough += Math.abs(hh - h);
        if (hh < 0.5) water++;
      }
      // Prefer flat land, near (but not in) water: harbours and river towns.
      const score = -rough / 8 - h * 0.04 + (water > 0 && water < 4 ? 6 : 0) - water * 3;
      if (!best || score > best.score) best = { x, z, score, h };
    }
    if (!best) return null;
    const potential =
      fbm(i * 0.31 + 5.1, j * 0.31 - 2.7, 3, salt + 107) * 0.5 +
      hashUnit(i, j, 9, salt + 109) * 0.9 +
      (best.score > -4 ? 0.25 : 0) - (best.score < -15 ? 0.4 : 0);
    if (potential < 0.08 - 0.1 * this.config.buildingDensity) return null;
    const tier = clamp(Math.round(0.4 + potential * 5 + (best.h < 25 ? 0.3 : 0)), 1, 7);
    let coastal = false, sum = 0, n = 0;
    const radius = TIER_RADIUS[tier];
    for (let a = 0; a < 12; a++) {
      const ang = (a / 12) * Math.PI * 2;
      for (const f of [0.35, 0.7, 1.05]) {
        const hh = this.baseHeight(best.x + Math.cos(ang) * radius * f, best.z + Math.sin(ang) * radius * f);
        if (hh < 0.6) coastal = true;
        else {
          sum += hh;
          n++;
        }
      }
    }
    const y = Math.max(3, n ? (sum / n) * 0.5 + best.h * 0.5 : best.h);
    const hash = hash3(i, j, 77, salt);
    return {
      i,
      j,
      x: best.x,
      z: best.z,
      y,
      tier,
      radius,
      name: placeName(salt, i, j),
      rotation: hashUnit(i, j, 3, salt + 113) * Math.PI,
      spacing: tier >= 6 ? 62 : tier >= 4 ? 74 : 82,
      coastal,
      palette: hash % 6,
      hash,
    };
  }

  /** Settlement whose influence dominates a point, with normalized distance (0 centre … 1 edge). */
  settlementAt(x: number, z: number): { s: Settlement; d: number } | null {
    const ci = Math.floor(x / REGION), cj = Math.floor(z / REGION);
    let best: { s: Settlement; d: number } | null = null;
    for (let di = -1; di <= 1; di++)
      for (let dj = -1; dj <= 1; dj++) {
        const s = this.settlement(ci + di, cj + dj);
        if (!s) continue;
        const d = Math.hypot(x - s.x, z - s.z) / (s.radius * this.edgeWobble(s, x, z));
        if (!best || d < best.d) best = { s, d };
      }
    return best;
  }
  /** Organic, non-circular city boundary. */
  edgeWobble(s: Settlement, x: number, z: number) {
    const ang = Math.atan2(z - s.z, x - s.x);
    return 1 + 0.18 * Math.sin(ang * 3 + (s.hash % 7)) + 0.1 * Math.sin(ang * 5 + (s.hash % 11));
  }
  /** Urban intensity 0 (countryside) … 1 (dense core). */
  urbanity(x: number, z: number): number {
    const at = this.settlementAt(x, z);
    if (!at || at.d >= 1) return 0;
    return (1 - smoothstep(0, 1, at.d)) * (0.35 + at.s.tier * 0.093);
  }

  /** Final ground height including settlement terracing (railway cuttings are applied by tiles). */
  height(x: number, z: number): number {
    const base = this.baseHeight(x, z);
    const at = this.settlementAt(x, z);
    if (!at || at.d > 1.35) return base;
    const w = (1 - smoothstep(0.75, 1.35, at.d)) * smoothstep(0, 3.5, base);
    const target = at.s.y + (base - at.s.y) * 0.22;
    return lerp(base, target, w);
  }

  /** District classification for naming, palettes and building families. */
  districtAt(x: number, z: number): { kind: DistrictKind; settlement: Settlement | null; d: number } {
    const at = this.settlementAt(x, z);
    if (!at || at.d > 1.05) return { kind: "village", settlement: null, d: 9 };
    const { s, d } = at;
    if (s.tier <= 2) return { kind: "village", settlement: s, d };
    const nearWater = this.waterNear(x, z, 90);
    if (nearWater && s.tier >= 5 && d > 0.35) return { kind: "harbor", settlement: s, d };
    if (nearWater) return { kind: "waterfront", settlement: s, d };
    if (d < 0.3) return { kind: "core", settlement: s, d };
    if (Math.abs(this.baseHeight(x, z) - s.y) > 18) return { kind: "hillside", settlement: s, d };
    if (d < 0.55 && s.tier >= 5) return { kind: "dense", settlement: s, d };
    if (d < 0.8) return { kind: "residential", settlement: s, d };
    return { kind: "suburb", settlement: s, d };
  }
  waterNear(x: number, z: number, r: number) {
    for (let a = 0; a < 6; a++) {
      const ang = (a / 6) * Math.PI * 2;
      if (this.baseHeight(x + Math.cos(ang) * r, z + Math.sin(ang) * r) < 0.3) return true;
    }
    return false;
  }

  /** Biome inputs for colouring and vegetation. */
  moisture(x: number, z: number) {
    return fbm(x / 1800, z / 1800, 3, this.salt + 53) * 0.5 + 0.5;
  }
  forest(x: number, z: number) {
    return smoothstep(0.05, 0.4, fbm(x / 700, z / 700, 4, this.salt + 59) + (this.moisture(x, z) - 0.5) * 0.5);
  }
}
