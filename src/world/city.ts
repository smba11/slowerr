import { fbm, hash3, hashUnit, lerp, rng, smoothstep } from "./noise";
import { REGION, type Settlement, type World } from "./world";
import type { DistrictKind } from "./names";
import type { RailProx } from "./railprox";
import type { Rail } from "./rail";

/**
 * City planning below the settlement level:
 *   city boundary → street lattice (warped, district-specific) → blocks →
 *   parcels → building specs, plus parks, plazas, street trees and props.
 * Each block / road / frontage slot is owned by exactly one tile (by its
 * centroid), so tiles can be generated independently and in any order.
 */
export type Family =
  | "townhouse" | "cottage" | "apartment" | "shop" | "cafe" | "hotel" | "warehouse"
  | "harbor" | "hillside" | "farmhouse" | "barn" | "modern" | "civic" | "church" | "market" | "station" | "villa";
export type RoofKind = "gable" | "gableSide" | "hip" | "flat" | "mansard" | "steep";
export interface BuildingSpec {
  x: number; z: number; y: number;
  w: number; d: number;
  floors: number; floorH: number;
  yaw: number;
  family: Family;
  roof: RoofKind;
  wall: number; trim: number; roofColor: number; shutter: number;
  shop: boolean;
  plinth: number;
  seed: number;
  district: DistrictKind | "country";
}
export type TreeKind = "broadleaf" | "conifer" | "poplar" | "blossom" | "bush" | "birch";
export interface TreeSpec { x: number; z: number; y: number; kind: TreeKind; scale: number; tint: number }
export type PropKind = "lamp" | "bench" | "fountain" | "stall" | "planter" | "kiosk" | "bollard" | "statue" | "boat" | "parasol" | "hedge" | "fence" | "flowerbed" | "pond";
export interface PropSpec { kind: PropKind; x: number; z: number; y: number; yaw: number; s: number; color: number }
export type RoadKind = "avenue" | "street" | "lane" | "alley";
export interface RoadSeg { x0: number; z0: number; x1: number; z1: number; width: number; kind: RoadKind }
export type AreaKind = "plaza" | "park" | "yard" | "parking" | "garden";
export interface AreaSpec { kind: AreaKind; pts: number[] }
export interface CityOut {
  buildings: BuildingSpec[];
  trees: TreeSpec[];
  props: PropSpec[];
  roads: RoadSeg[];
  areas: AreaSpec[];
}

// Original, warm storybook palettes (wall colours) per settlement palette index.
const WALLS = [
  [0xeccb8c, 0xdca397, 0xe2dfb5, 0x9ebeb2, 0xeac4a3, 0xbbc6d0, 0xd3b4b0, 0xf0e2c6],
  [0xf2d4a0, 0xe7a58a, 0xc9d8b6, 0xa9c7d6, 0xf3e7d0, 0xe4b9c7, 0xd8c48f, 0xb8d2c4],
  [0xe9e1d0, 0xd9b99b, 0xc6cdb8, 0xdac6a8, 0xb7c4c6, 0xe6cfb3, 0xcfb6a0, 0xeadcc0],
  [0xf4c7a1, 0xf2dc8e, 0x9fcfc4, 0xe79f93, 0xb4c9e8, 0xf6e6c4, 0xd7a9c9, 0xc2d99b],
  [0xd8c3a5, 0xc9a382, 0xb9b39a, 0xe0d2b4, 0xa7a99a, 0xcfb08e, 0xe6dccb, 0xb59a7c],
  [0xf6dfe0, 0xd5e6f1, 0xf9ecc8, 0xe0f0dd, 0xf1d3bd, 0xe8dcf2, 0xd7ecea, 0xf4e2b8],
];
const ROOFS = [0xb5624a, 0xa3523f, 0xc07a52, 0x7d6a64, 0x5f6e78, 0x8f4b3d, 0x9b7a5a, 0x6a7f6e];
const SHUTTERS = [0x6f9c94, 0x4f7a8f, 0x8fae7a, 0xb0604e, 0x5b6f8a, 0xd0a24c, 0x7b5e8c];
const TRIM = [0xf6efe0, 0xefe3cb, 0xe8dccb, 0xfaf4ea];

export class CityPlanner {
  constructor(readonly world: World, readonly rail: Rail) {}

  /** Settlements whose influence may reach a rectangle. */
  settlementsNear(x0: number, z0: number, x1: number, z1: number): Settlement[] {
    const out: Settlement[] = [];
    for (let i = Math.floor(x0 / REGION) - 1; i <= Math.floor(x1 / REGION) + 1; i++)
      for (let j = Math.floor(z0 / REGION) - 1; j <= Math.floor(z1 / REGION) + 1; j++) {
        const s = this.world.settlement(i, j);
        if (!s) continue;
        const r = s.radius * 1.4 + s.spacing * 2;
        if (s.x + r < x0 || s.x - r > x1 || s.z + r < z0 || s.z - r > z1) continue;
        out.push(s);
      }
    return out;
  }

  /** Warped lattice vertex of a settlement's street grid. */
  vertex(s: Settlement, u: number, v: number): { x: number; z: number; ok: boolean } {
    const sp = s.spacing;
    const c = Math.cos(s.rotation), sn = Math.sin(s.rotation);
    const core = Math.hypot(u, v) * sp < s.radius * 0.35;
    const jit = core ? 0.2 : 0.08;
    const lu = u * sp + (hashUnit(u, v, 1, s.hash) - 0.5) * sp * jit;
    const lv = v * sp + (hashUnit(u, v, 2, s.hash) - 0.5) * sp * jit;
    let x = s.x + lu * c - lv * sn, z = s.z + lu * sn + lv * c;
    // Organic warping so streets curve gently instead of forming a perfect grid.
    const w = this.world.salt + s.hash;
    x += fbm(x / 420, z / 420, 2, w + 1) * sp * 0.42;
    z += fbm(x / 420, z / 420, 2, w + 2) * sp * 0.42;
    const d = Math.hypot(x - s.x, z - s.z) / (s.radius * this.world.edgeWobble(s, x, z));
    let ok = d < 1 && this.world.baseHeight(x, z) > 0.9;
    if (ok) {
      const dom = this.world.settlementAt(x, z);
      ok = !!dom && dom.s.hash === s.hash;
    }
    return { x, z, ok };
  }

  /** Lattice index window that may contain features inside the rectangle. */
  private window(s: Settlement, x0: number, z0: number, x1: number, z1: number) {
    const c = Math.cos(s.rotation), sn = Math.sin(s.rotation);
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const [x, z] of [[x0, z0], [x1, z0], [x0, z1], [x1, z1]]) {
      const dx = x - s.x, dz = z - s.z;
      const lu = (dx * c + dz * sn) / s.spacing, lv = (-dx * sn + dz * c) / s.spacing;
      u0 = Math.min(u0, lu); u1 = Math.max(u1, lu); v0 = Math.min(v0, lv); v1 = Math.max(v1, lv);
    }
    const lim = Math.ceil((s.radius * 1.35) / s.spacing) + 1;
    return {
      u0: Math.max(-lim, Math.floor(u0) - 2), u1: Math.min(lim, Math.ceil(u1) + 2),
      v0: Math.max(-lim, Math.floor(v0) - 2), v1: Math.min(lim, Math.ceil(v1) + 2),
    };
  }

  roadKind(s: Settlement, u: number, v: number, horizontal: boolean): RoadKind {
    const line = horizontal ? v : u;
    if (line % 4 === 0 && s.tier >= 4) return "avenue";
    if (s.tier <= 2) return "lane";
    const d = (Math.hypot(u, v) * s.spacing) / s.radius;
    return d > 0.8 ? "lane" : "street";
  }
  static width(kind: RoadKind) {
    return kind === "avenue" ? 13 : kind === "street" ? 8.5 : kind === "lane" ? 6.5 : 4.2;
  }

  /** All lattice road segments of a settlement within a padded rectangle (not tile-owned). */
  roadsAround(s: Settlement, x0: number, z0: number, x1: number, z1: number, cache: Map<string, { x: number; z: number; ok: boolean }>): RoadSeg[] {
    const out: RoadSeg[] = [];
    const W = this.window(s, x0, z0, x1, z1);
    const vtx = (u: number, v: number) => {
      const k = `${s.hash}:${u},${v}`;
      let p = cache.get(k);
      if (!p) cache.set(k, (p = this.vertex(s, u, v)));
      return p;
    };
    for (let u = W.u0; u <= W.u1; u++)
      for (let v = W.v0; v <= W.v1; v++) {
        const a = vtx(u, v);
        if (!a.ok) continue;
        for (const [du, dv] of [[1, 0], [0, 1]]) {
          const b = vtx(u + du, v + dv);
          if (!b.ok) continue;
          const kind = this.roadKind(s, u, v, dv === 0);
          out.push({ x0: a.x, z0: a.z, x1: b.x, z1: b.z, width: CityPlanner.width(kind), kind });
        }
      }
    return out;
  }

  /** Generate everything a tile owns. */
  tile(x0: number, z0: number, size: number, prox: RailProx, out: CityOut) {
    const x1 = x0 + size, z1 = z0 + size;
    const inTile = (x: number, z: number) => x >= x0 && x < x1 && z >= z0 && z < z1;
    const cache = new Map<string, { x: number; z: number; ok: boolean }>();
    const world = this.world;
    const density = world.config.buildingDensity;
    const settlements = this.settlementsNear(x0, z0, x1, z1);
    const allRoads: RoadSeg[] = [];
    for (const s of settlements) {
      const roads = this.roadsAround(s, x0 - 90, z0 - 90, x1 + 90, z1 + 90, cache);
      for (const r of roads) {
        // Drop lattice streets that would run inside the tram boulevard.
        const a = prox.nearest(r.x0, r.z0, 18), b = prox.nearest(r.x1, r.z1, 18), m = prox.nearest((r.x0 + r.x1) / 2, (r.z0 + r.z1) / 2, 14);
        if (a && b && m) continue;
        allRoads.push(r);
        if (inTile((r.x0 + r.x1) / 2, (r.z0 + r.z1) / 2)) out.roads.push(r);
      }
    }
    const roadClear = (x: number, z: number, margin: number) => {
      for (const r of allRoads) {
        const dx = r.x1 - r.x0, dz = r.z1 - r.z0;
        const t = Math.max(0, Math.min(1, ((x - r.x0) * dx + (z - r.z0) * dz) / (dx * dx + dz * dz || 1)));
        if (Math.hypot(x - r.x0 - dx * t, z - r.z0 - dz * t) < r.width / 2 + margin) return false;
      }
      return true;
    };
    // --- Blocks ---
    for (const s of settlements) {
      const W = this.window(s, x0, z0, x1, z1);
      const vtx = (u: number, v: number) => {
        const k = `${s.hash}:${u},${v}`;
        let p = cache.get(k);
        if (!p) cache.set(k, (p = this.vertex(s, u, v)));
        return p;
      };
      for (let u = W.u0; u < W.u1; u++)
        for (let v = W.v0; v < W.v1; v++) {
          const c0 = vtx(u, v), c1 = vtx(u + 1, v), c2 = vtx(u + 1, v + 1), c3 = vtx(u, v + 1);
          if (!c0.ok || !c1.ok || !c2.ok || !c3.ok) continue;
          const cx = (c0.x + c1.x + c2.x + c3.x) / 4, cz = (c0.z + c1.z + c2.z + c3.z) / 4;
          if (!inTile(cx, cz)) continue;
          const widths = [
            CityPlanner.width(this.roadKind(s, u, v, true)),
            CityPlanner.width(this.roadKind(s, u + 1, v, false)),
            CityPlanner.width(this.roadKind(s, u, v + 1, true)),
            CityPlanner.width(this.roadKind(s, u, v, false)),
          ];
          this.block(s, u, v, [c0.x, c0.z, c1.x, c1.z, c2.x, c2.z, c3.x, c3.z], widths, prox, roadClear, density, out);
        }
    }
    // --- Frontage along urban tram boulevards ---
    this.frontage(x0, z0, size, prox, roadClear, density, out);
    // --- Street furniture along roads this tile owns ---
    for (const r of out.roads) {
      const len = Math.hypot(r.x1 - r.x0, r.z1 - r.z0);
      const ux = (r.x1 - r.x0) / len, uz = (r.z1 - r.z0) / len;
      const step = r.kind === "avenue" ? 13 : 24;
      for (let t = step / 2, k = 0; t < len - 4; t += step, k++) {
        const side = k % 2 ? 1 : -1;
        const off = r.width / 2 + 1.1;
        const px = r.x0 + ux * t - uz * off * side, pz = r.z0 + uz * t + ux * off * side;
        if (prox.nearest(px, pz, 6)) continue;
        const y = world.height(px, pz);
        if (y < 0.5) continue;
        if (r.kind === "avenue" && world.config.vegetation > 0.2) {
          for (const sd of [-1, 1]) {
            const tx = r.x0 + ux * t - uz * (r.width / 2 + 1.2) * sd, tz = r.z0 + uz * t + ux * (r.width / 2 + 1.2) * sd;
            out.trees.push({ x: tx, z: tz, y: world.height(tx, tz), kind: hash3(u32(tx), u32(tz), 1, 7) % 3 === 0 ? "blossom" : "broadleaf", scale: 0.75, tint: hashUnit(u32(tx), 0, 0, 3) });
          }
        }
        if (k % 2 === 0 || r.kind !== "avenue") out.props.push({ kind: "lamp", x: px, z: pz, y, yaw: Math.atan2(ux, uz), s: 1, color: 0x445a52 });
      }
    }
  }

  private block(
    s: Settlement, u: number, v: number, quad: number[], widths: number[], prox: RailProx,
    roadClear: (x: number, z: number, m: number) => boolean, density: number, out: CityOut,
  ) {
    const world = this.world;
    const cx = (quad[0] + quad[2] + quad[4] + quad[6]) / 4, cz = (quad[1] + quad[3] + quad[5] + quad[7]) / 4;
    const dist = world.districtAt(cx, cz);
    const kind = dist.kind;
    const h = hash3(u, v, 11, s.hash);
    const r = rng(h);
    // Sub-divide historic and dense blocks into smaller blocks separated by alleys/streets.
    const subs: { q: number[]; w: number[] }[] = [];
    const split = kind === "core" ? 2 : kind === "dense" && s.tier >= 5 ? (h & 1 ? 2 : 1) : 1;
    const centreBlock = Math.abs(u) + Math.abs(v) === 0 || (u === -1 && v === -1);
    if (split === 2 && !centreBlock) {
      const lerpQ = (a: number, b: number) => {
        // bilinear point at (a,b) in [0,1]²
        const x = lerp(lerp(quad[0], quad[2], a), lerp(quad[6], quad[4], a), b);
        const z = lerp(lerp(quad[1], quad[3], a), lerp(quad[7], quad[5], a), b);
        return [x, z];
      };
      const ma = 0.42 + r() * 0.16, mb = 0.42 + r() * 0.16;
      const grid = [[0, 0], [ma, 0], [1, 0], [0, mb], [ma, mb], [1, mb], [0, 1], [ma, 1], [1, 1]].map(([a, b]) => lerpQ(a, b));
      const alley = CityPlanner.width("alley");
      const cell = (i0: number, i1: number, i2: number, i3: number, w: number[]) =>
        subs.push({ q: [...grid[i0], ...grid[i1], ...grid[i2], ...grid[i3]], w });
      cell(0, 1, 4, 3, [widths[0], alley, alley, widths[3]]);
      cell(1, 2, 5, 4, [widths[0], widths[1], alley, alley]);
      cell(4, 5, 8, 7, [alley, widths[1], widths[2], alley]);
      cell(3, 4, 7, 6, [alley, alley, widths[2], widths[3]]);
      // Alleys as roads owned by this block.
      out.roads.push(
        { x0: grid[1][0], z0: grid[1][1], x1: grid[7][0], z1: grid[7][1], width: alley, kind: "alley" },
        { x0: grid[3][0], z0: grid[3][1], x1: grid[5][0], z1: grid[5][1], width: alley, kind: "alley" },
      );
    } else subs.push({ q: quad, w: widths });

    for (let si = 0; si < subs.length; si++) {
      const { q, w } = subs[si];
      const inner = insetQuad(q, w.map((x) => x / 2 + (kind === "suburb" || kind === "village" ? 1.4 : 2.4)));
      if (!inner) continue;
      const area = polyArea(inner);
      if (area < 120) continue;
      const bh = hash3(u * 4 + si, v, 13, s.hash);
      const pick = (bh % 1000) / 1000;
      // Civic squares at the heart of towns, parks scattered through neighbourhoods.
      if (centreBlock && si === 0 && s.tier >= 3) {
        this.plaza(s, inner, out, true);
        continue;
      }
      if ((kind === "core" && pick < 0.1) || (kind === "dense" && pick < 0.05) || (kind === "waterfront" && pick < 0.12)) {
        this.plaza(s, inner, out, false);
        continue;
      }
      if ((kind === "residential" && pick < 0.12) || (kind === "suburb" && pick < 0.08) || (kind === "dense" && pick < 0.1)) {
        this.park(inner, bh, prox, out);
        continue;
      }
      this.parcels(s, kind, inner, bh, prox, roadClear, density, dist.d, out);
    }
  }

  private plaza(s: Settlement, poly: number[], out: CityOut, civic: boolean) {
    const world = this.world;
    out.areas.push({ kind: "plaza", pts: poly });
    const [cx, cz] = centroid(poly);
    const y = world.height(cx, cz);
    const r = rng(hash3(Math.round(cx), Math.round(cz), 17, s.hash));
    out.props.push({ kind: civic ? "statue" : "fountain", x: cx, z: cz, y, yaw: r() * 6.28, s: civic ? 1.3 : 1, color: 0xe6dcc8 });
    // Market stalls and café parasols around the square.
    const n = poly.length / 2;
    for (let i = 0; i < n; i++) {
      const ax = poly[2 * i], az = poly[2 * i + 1], bx = poly[(2 * i + 2) % poly.length], bz = poly[(2 * i + 3) % poly.length];
      const mx = lerp(ax, bx, 0.5) * 0.7 + cx * 0.3, mz = lerp(az, bz, 0.5) * 0.7 + cz * 0.3;
      const yaw = Math.atan2(cx - mx, cz - mz);
      if (r() < 0.6) {
        for (let k = -1; k <= 1; k++) {
          const ox = Math.cos(yaw) * k * 3.4, oz = -Math.sin(yaw) * k * 3.4;
          out.props.push({ kind: i % 2 ? "stall" : "parasol", x: mx + ox, z: mz + oz, y: world.height(mx + ox, mz + oz), yaw, s: 1, color: [0xd9705a, 0xe7c25d, 0x6f9c94, 0xf2ead8][(i + k + 3) % 4] });
        }
      } else out.props.push({ kind: "bench", x: mx, z: mz, y: world.height(mx, mz), yaw, s: 1, color: 0x7a5a42 });
      if (r() < 0.7) {
        const tx = lerp(ax, cx, 0.18), tz = lerp(az, cz, 0.18);
        out.trees.push({ x: tx, z: tz, y: world.height(tx, tz), kind: r() < 0.5 ? "blossom" : "broadleaf", scale: 0.85, tint: r() });
      }
    }
    if (civic && s.tier >= 4) {
      // A landmark on the square's longest side: church or civic hall.
      const [ax, az, bx, bz] = longestSide(poly);
      const mx = (ax + bx) / 2, mz = (az + bz) / 2;
      const yaw = Math.atan2(cx - mx, cz - mz);
      const lx = mx + (cx - mx) * 0.22, lz = mz + (cz - mz) * 0.22;
      out.buildings.push({
        x: lx, z: lz, y: world.height(lx, lz), w: 13, d: 20, floors: s.tier >= 6 ? 4 : 3, floorH: 3.8, yaw,
        family: s.hash & 1 ? "church" : "civic", roof: "steep", wall: 0xefe6d2, trim: 0xfaf4ea, roofColor: 0x5f6e78,
        shutter: 0x6f9c94, shop: false, plinth: 0.6, seed: s.hash, district: "core",
      });
    }
  }

  private park(poly: number[], h: number, prox: RailProx, out: CityOut) {
    const world = this.world;
    out.areas.push({ kind: "park", pts: poly });
    const r = rng(h);
    const [cx, cz] = centroid(poly);
    const veg = world.config.vegetation;
    const n = Math.round((polyArea(poly) / 140) * veg);
    for (let k = 0; k < n; k++) {
      const [x, z] = randomIn(poly, r);
      if (prox.nearest(x, z, 7)) continue;
      out.trees.push({ x, z, y: world.height(x, z), kind: (["broadleaf", "blossom", "conifer", "birch", "bush", "poplar"] as const)[Math.floor(r() * 6)], scale: 0.7 + r() * 0.6, tint: r() });
    }
    if (r() < 0.5) out.props.push({ kind: "pond", x: cx, z: cz, y: world.height(cx, cz), yaw: r() * 6, s: 6 + r() * 5, color: 0x7fb5b0 });
    else out.props.push({ kind: "fountain", x: cx, z: cz, y: world.height(cx, cz), yaw: 0, s: 0.8, color: 0xe6dcc8 });
    for (let k = 0; k < 4; k++) {
      const [x, z] = randomIn(poly, r);
      out.props.push({ kind: k % 2 ? "bench" : "flowerbed", x, z, y: world.height(x, z), yaw: r() * 6.28, s: 1, color: [0xe58fa0, 0xf2c65c, 0xb59ce0, 0xf08c6c][k] });
    }
  }

  private parcels(
    s: Settlement, kind: DistrictKind, poly: number[], h: number, prox: RailProx,
    roadClear: (x: number, z: number, m: number) => boolean, density: number, d: number, out: CityOut,
  ) {
    const world = this.world;
    const r = rng(h);
    const placed: number[][] = [];
    const n = poly.length / 2;
    const [cx, cz] = centroid(poly);
    // Max depth: keep a courtyard by limiting depth to ~40% of the block's short extent.
    let minExtent = Infinity;
    for (let i = 0; i < n; i++) {
      const ax = poly[2 * i], az = poly[2 * i + 1];
      minExtent = Math.min(minExtent, Math.hypot(ax - cx, az - cz));
    }
    const prof = profile(kind, s.tier, density);
    const fill = Math.min(1, prof.fill * (0.55 + 0.45 * density));
    const walls = WALLS[s.palette];
    for (let i = 0; i < n; i++) {
      const ax = poly[2 * i], az = poly[2 * i + 1], bx = poly[(2 * i + 2) % (2 * n)], bz = poly[(2 * i + 3) % (2 * n)];
      const L = Math.hypot(bx - ax, bz - az);
      if (L < 6) continue;
      const tx = (bx - ax) / L, tz = (bz - az) / L;
      // inward normal (polygon is counter-clockwise after normalisation)
      const nx = -tz, nz = tx;
      let c = 0;
      while (c < L - 4) {
        const lotW = prof.width[0] + r() * (prof.width[1] - prof.width[0]);
        const wUse = Math.min(lotW, L - c);
        if (wUse < prof.width[0] * 0.7) break;
        const depth = Math.min(prof.depth[0] + r() * (prof.depth[1] - prof.depth[0]), minExtent * 0.85);
        const setback = prof.setback[0] + r() * (prof.setback[1] - prof.setback[0]);
        const along = c + wUse / 2;
        c += wUse;
        if (r() > fill || depth < 5) {
          // Empty lot: garden with a tree or two.
          if (world.config.vegetation > 0.2 && r() < 0.6) {
            const px = ax + tx * along + nx * (setback + depth * 0.5), pz = az + tz * along + nz * (setback + depth * 0.5);
            if (pointInPoly(px, pz, poly) && !prox.nearest(px, pz, 6))
              out.trees.push({ x: px, z: pz, y: world.height(px, pz), kind: r() < 0.3 ? "blossom" : r() < 0.5 ? "bush" : "broadleaf", scale: 0.7 + r() * 0.4, tint: r() });
          }
          continue;
        }
        const bw = wUse - prof.gap;
        const px = ax + tx * along + nx * (setback + depth / 2), pz = az + tz * along + nz * (setback + depth / 2);
        const corners = obb(px, pz, bw, depth, tx, tz);
        if (!corners.every((_, k) => k % 2 || pointInPoly(corners[k], corners[k + 1], poly))) continue;
        if (placed.some((o) => obbOverlap(o, corners))) continue;
        // Keep clear of the track; along tram boulevards also leave room for the frontage row.
        let blocked = false;
        for (let k = 0; k < 10 && !blocked; k += 2) {
          const qx = k < 8 ? corners[k] : px, qz = k < 8 ? corners[k + 1] : pz;
          const n = prox.nearest(qx, qz, 30);
          if (n && n.d < (n.seg.urban > 0.3 && n.seg.flag === 0 ? 24 : 9)) blocked = true;
        }
        if (blocked) continue;
        let lo = Infinity, hi = -Infinity, wet = false;
        for (let k = 0; k < 8; k += 2) {
          const y = world.height(corners[k], corners[k + 1]);
          lo = Math.min(lo, y);
          hi = Math.max(hi, y);
          if (y < 0.4) wet = true;
        }
        if (wet || hi - lo > 6) continue;
        placed.push(corners);
        const fam = prof.families[Math.floor(r() * prof.families.length)];
        const floors = Math.max(1, Math.round(prof.floors[0] + r() * (prof.floors[1] - prof.floors[0]) + (1 - d) * prof.coreBoost));
        out.buildings.push({
          x: px, z: pz, y: lo, w: bw, d: depth, floors, floorH: fam === "warehouse" ? 4.6 : 3.1,
          yaw: Math.atan2(-nx, -nz), family: fam, roof: prof.roofs[Math.floor(r() * prof.roofs.length)],
          wall: walls[Math.floor(r() * walls.length)], trim: TRIM[Math.floor(r() * TRIM.length)],
          roofColor: ROOFS[(s.palette + Math.floor(r() * 3)) % ROOFS.length], shutter: SHUTTERS[Math.floor(r() * SHUTTERS.length)],
          shop: prof.shops > r() && (fam === "townhouse" || fam === "apartment" || fam === "shop" || fam === "cafe"),
          plinth: hi - lo + 0.3, seed: hash3(Math.round(px * 10), Math.round(pz * 10), 3, s.hash), district: kind,
        });
        // Front-garden hedges and trees in low-density districts.
        if (setback > 3 && world.config.vegetation > 0.1) {
          const gx = ax + tx * along + nx * 1.2, gz = az + tz * along + nz * 1.2;
          out.props.push({ kind: "hedge", x: gx, z: gz, y: world.height(gx, gz), yaw: Math.atan2(tx, tz), s: bw * 0.9, color: 0x6f8f5a });
        }
      }
    }
    // Courtyard and back-garden planting.
    if (world.config.vegetation > 0.1) {
      const trees = Math.round((polyArea(poly) / 420) * world.config.vegetation * (kind === "core" ? 0.4 : 1));
      for (let k = 0; k < trees; k++) {
        const [x, z] = randomIn(poly, r);
        if (placed.some((o) => pointInObb(x, z, o, 2.2))) continue;
        out.trees.push({ x, z, y: world.height(x, z), kind: r() < 0.25 ? "blossom" : r() < 0.4 ? "bush" : r() < 0.15 ? "poplar" : "broadleaf", scale: 0.6 + r() * 0.5, tint: r() });
      }
    }
    void roadClear;
  }

  /** Buildings lining urban tram boulevards, facing the tracks. */
  private frontage(x0: number, z0: number, size: number, prox: RailProx, roadClear: (x: number, z: number, m: number) => boolean, density: number, out: CityOut) {
    const world = this.world;
    const SLOT = 11;
    for (const e of prox.edges) {
      const k0 = Math.max(0, Math.floor((Math.min(e.minX, e.maxX) - 0) / 1));
      void k0;
      for (let slot = 0; slot * SLOT < e.length; slot++) {
        const s = slot * SLOT + SLOT / 2;
        const k = Math.min(e.n - 1, Math.round(s / 2));
        const x = e.xs[k], z = e.zs[k];
        // Cheap reject far from tile.
        if (x < x0 - 40 || x > x0 + size + 40 || z < z0 - 40 || z > z0 + size + 40) continue;
        const near = prox.nearest(x, z, 1.5);
        if (!near || !near.seg.frontage || near.seg.edge !== e.key) continue;
        const k1 = Math.min(e.n - 1, k + 1), kk = Math.max(0, k - 1);
        const tx0 = e.xs[k1] - e.xs[kk], tz0 = e.zs[k1] - e.zs[kk];
        const tl = Math.hypot(tx0, tz0) || 1;
        const tx = tx0 / tl, tz = tz0 / tl;
        const curv = e.curvature(s);
        const dist = world.districtAt(x, z);
        if (!dist.settlement) continue;
        const prof = profile(dist.kind === "suburb" ? "residential" : dist.kind, dist.settlement.tier, density);
        for (const side of [-1, 1]) {
          const h = hash3(slot, side, 21, world.salt ^ (e.n * 7919));
          const r = rng(h);
          if (r() > Math.min(0.97, 0.7 + 0.3 * density)) continue;
          const depth = 9 + r() * 4;
          const off = 9.5 + depth / 2;
          // Width limited by the distance to neighbouring slots at the front and back
          // building lines, so façades never overlap on the inside of curves.
          let w = SLOT - 0.25;
          for (const o of [9.5, 22.6])
            for (const nb of [slot - 1, slot + 1]) {
              const q = slotPoint(e, nb, SLOT, side, o);
              const me = slotPoint(e, slot, SLOT, side, o);
              if (q && me) w = Math.min(w, Math.hypot(q[0] - me[0], q[1] - me[1]) - 0.4);
            }
          if (w < 5) continue;
          void curv;
          const nx = -tz * side, nz = tx * side;
          const px = x + nx * off, pz = z + nz * off;
          if (px < x0 || px >= x0 + size || pz < z0 || pz >= z0 + size) continue;
          const corners = obb(px, pz, w, depth, tx, tz);
          if (prox.clearance(corners, 9) < 8.8) continue;
          if (prox.clearance(corners, 24, e.key) < 22) continue;
          if (!roadClear(px, pz, Math.max(w, depth) / 2 - 0.5)) continue;
          let lo = Infinity, hi = -Infinity, wet = false;
          for (let q = 0; q < 8; q += 2) {
            const y = world.height(corners[q], corners[q + 1]);
            lo = Math.min(lo, y);
            hi = Math.max(hi, y);
            if (y < 0.4) wet = true;
          }
          if (wet || hi - lo > 6) continue;
          const s2 = dist.settlement;
          const fam = prof.families[Math.floor(r() * prof.families.length)];
          out.buildings.push({
            x: px, z: pz, y: lo, w, d: depth, floors: Math.max(2, Math.round(prof.floors[0] + r() * (prof.floors[1] - prof.floors[0]) + 0.5)),
            floorH: 3.2, yaw: Math.atan2(-nx, -nz), family: fam, roof: prof.roofs[Math.floor(r() * prof.roofs.length)],
            wall: WALLS[s2.palette][Math.floor(r() * 8)], trim: TRIM[Math.floor(r() * 4)], roofColor: ROOFS[(s2.palette + Math.floor(r() * 3)) % 8],
            shutter: SHUTTERS[Math.floor(r() * 7)], shop: r() < 0.65, plinth: hi - lo + 0.3, seed: h, district: dist.kind,
          });
          // Street trees and lamps along the boulevard between track and façades.
          if (slot % 2 === 0 && world.config.vegetation > 0.2) {
            const tx2 = x + nx * 8.2, tz2 = z + nz * 8.2;
            out.trees.push({ x: tx2, z: tz2, y: world.height(tx2, tz2), kind: slot % 6 === 0 ? "blossom" : "broadleaf", scale: 0.72, tint: r() });
          } else if (slot % 4 === 1) {
            const lx = x + nx * 7.9, lz = z + nz * 7.9;
            out.props.push({ kind: "lamp", x: lx, z: lz, y: world.height(lx, lz), yaw: Math.atan2(tx, tz), s: 1, color: 0x445a52 });
          }
        }
      }
    }
  }

  /** Farmsteads, hamlets and countryside planting outside settlements. */
  countryside(x0: number, z0: number, size: number, prox: RailProx, out: CityOut) {
    const world = this.world;
    const CELL = 210;
    for (let i = Math.floor(x0 / CELL); i <= Math.floor((x0 + size) / CELL); i++)
      for (let j = Math.floor(z0 / CELL); j <= Math.floor((z0 + size) / CELL); j++) {
        const h = hash3(i, j, 31, world.salt);
        if ((h % 1000) / 1000 > 0.26) continue;
        const r = rng(h);
        const x = (i + 0.2 + r() * 0.6) * CELL, z = (j + 0.2 + r() * 0.6) * CELL;
        if (x < x0 || x >= x0 + size || z < z0 || z >= z0 + size) continue;
        if (world.urbanity(x, z) > 0) continue;
        const y = world.height(x, z);
        if (y < 2 || y > 170 || world.forest(x, z) > 0.55) continue;
        if (Math.abs(world.height(x + 15, z) - y) + Math.abs(world.height(x, z + 15) - y) > 5) continue;
        if (prox.nearest(x, z, 30)) continue;
        const yaw = r() * Math.PI * 2;
        const c = Math.cos(yaw), sn = Math.sin(yaw);
        const pal = WALLS[(h >>> 4) % 6];
        out.buildings.push({ x, z, y: y - 0.2, w: 9 + r() * 3, d: 7 + r() * 2, floors: 2, floorH: 3, yaw, family: "farmhouse", roof: r() < 0.5 ? "gable" : "hip", wall: pal[Math.floor(r() * 8)], trim: 0xf6efe0, roofColor: ROOFS[Math.floor(r() * 8)], shutter: SHUTTERS[Math.floor(r() * 7)], shop: false, plinth: 0.6, seed: h, district: "country" });
        const bx = x + c * 14 + sn * 6, bz = z - sn * 14 + c * 6;
        const by = world.height(bx, bz);
        if (by > 1.5 && !prox.nearest(bx, bz, 24))
          out.buildings.push({ x: bx, z: bz, y: by - 0.2, w: 10, d: 14, floors: 1, floorH: 5, yaw, family: "barn", roof: "gableSide", wall: r() < 0.5 ? 0xa4553f : 0x8a6a4a, trim: 0xf2e6cf, roofColor: 0x6b5a50, shutter: 0xf2e6cf, shop: false, plinth: 0.5, seed: h + 1, district: "country" });
        for (let k = 0; k < 4; k++) {
          const tx = x + (r() - 0.5) * 40, tz = z + (r() - 0.5) * 40;
          if (Math.hypot(tx - x, tz - z) < 9 || Math.hypot(tx - bx, tz - bz) < 10) continue;
          out.trees.push({ x: tx, z: tz, y: world.height(tx, tz), kind: r() < 0.4 ? "poplar" : "broadleaf", scale: 0.9 + r() * 0.5, tint: r() });
        }
        out.props.push({ kind: "fence", x: x - sn * 12, z: z - c * 12, y: world.height(x - sn * 12, z - c * 12), yaw: yaw + Math.PI / 2, s: 22, color: 0xd9c9a8 });
      }
    // Forests, copses, hedgerow trees, lakeside reeds.
    const veg = world.config.vegetation;
    if (veg <= 0) return;
    const STEP = 11;
    for (let gx = Math.ceil(x0 / STEP) * STEP; gx < x0 + size; gx += STEP)
      for (let gz = Math.ceil(z0 / STEP) * STEP; gz < z0 + size; gz += STEP) {
        const h = hash3(gx, gz, 37, world.salt);
        const p = (h % 10000) / 10000;
        const f = world.forest(gx, gz);
        const prob = (f * 0.8 + 0.025) * veg;
        if (p > prob) continue;
        const x = gx + (((h >>> 14) % 100) / 100 - 0.5) * STEP * 0.9, z = gz + (((h >>> 21) % 100) / 100 - 0.5) * STEP * 0.9;
        if (world.urbanity(x, z) > 0.02) continue;
        const y = world.height(x, z);
        if (y < 1 || y > 300) continue;
        if (prox.nearest(x, z, 7)) continue;
        const alt = smoothstep(60, 160, y);
        const t = ((h >>> 3) % 100) / 100;
        const kind: TreeKind = t < alt * 0.9 + 0.12 ? "conifer" : t < 0.3 ? "birch" : t < 0.42 ? "poplar" : t < 0.5 ? "bush" : "broadleaf";
        out.trees.push({ x, z, y, kind, scale: 0.8 + ((h >>> 9) % 100) / 120, tint: ((h >>> 5) % 100) / 100 });
      }
  }
}

/** Point at a lateral offset from the track at the centre of a frontage slot. */
function slotPoint(e: { n: number; xs: Float64Array; zs: Float64Array }, slot: number, SLOT: number, side: number, off: number): [number, number] | null {
  const s = slot * SLOT + SLOT / 2;
  const k = Math.round(s / 2);
  if (k < 0 || k >= e.n) return null;
  const k1 = Math.min(e.n - 1, k + 1), k0 = Math.max(0, k - 1);
  const tx = e.xs[k1] - e.xs[k0], tz = e.zs[k1] - e.zs[k0];
  const l = Math.hypot(tx, tz) || 1;
  return [e.xs[k] + (-tz / l) * side * off, e.zs[k] + (tx / l) * side * off];
}
interface Profile {
  families: Family[];
  roofs: RoofKind[];
  width: [number, number];
  depth: [number, number];
  setback: [number, number];
  floors: [number, number];
  coreBoost: number;
  gap: number;
  fill: number;
  shops: number;
}
function profile(kind: DistrictKind, tier: number, density: number): Profile {
  const big = tier >= 6 ? 1 : 0;
  const dens = (a: number, b: number): [number, number] => [a * (0.75 + 0.25 * density), b * (0.7 + 0.3 * density)];
  switch (kind) {
    case "core":
      return { families: ["townhouse", "townhouse", "shop", "cafe", "hotel"], roofs: ["steep", "gable", "mansard", "gable"], width: [6, 9], depth: [9, 13], setback: [0, 0], floors: dens(3, 4 + big), coreBoost: 1, gap: 0, fill: 0.97, shops: 0.7 };
    case "dense":
      return { families: big ? ["apartment", "apartment", "modern", "shop", "hotel"] : ["apartment", "townhouse", "shop"], roofs: ["flat", "mansard", "hip", "flat"], width: [10, 17], depth: [11, 15], setback: [0, 1], floors: dens(4, 6 + big * 3), coreBoost: 2, gap: 0, fill: 0.95, shops: 0.5 };
    case "residential":
      return { families: ["townhouse", "townhouse", "cottage", "apartment"], roofs: ["gable", "hip", "gable", "steep"], width: [7, 11], depth: [8, 11], setback: [1.5, 4], floors: dens(2, 3), coreBoost: 0.5, gap: 0.6, fill: 0.9, shops: 0.12 };
    case "suburb":
      return { families: ["cottage", "villa", "cottage"], roofs: ["hip", "gable", "gable"], width: [12, 17], depth: [8, 10], setback: [4, 7], floors: [1, 2], coreBoost: 0, gap: 4.5, fill: 0.8, shops: 0 };
    case "harbor":
      return { families: ["warehouse", "harbor", "warehouse", "market"], roofs: ["gableSide", "gable", "flat"], width: [12, 22], depth: [12, 18], setback: [0, 1], floors: [1, 3], coreBoost: 0.5, gap: 0.8, fill: 0.85, shops: 0.2 };
    case "waterfront":
      return { families: ["hotel", "cafe", "harbor", "townhouse"], roofs: ["gable", "hip", "flat", "steep"], width: [7, 12], depth: [9, 12], setback: [0, 2], floors: dens(2, 4), coreBoost: 0.5, gap: 0.3, fill: 0.9, shops: 0.6 };
    case "hillside":
      return { families: ["hillside", "cottage", "townhouse"], roofs: ["gable", "hip", "flat"], width: [7, 11], depth: [7, 10], setback: [1, 3], floors: [2, 3], coreBoost: 0, gap: 1.5, fill: 0.85, shops: 0.05 };
    default:
      return { families: ["cottage", "cottage", "farmhouse", "townhouse"], roofs: ["gable", "steep", "hip"], width: [8, 13], depth: [7, 9], setback: [2, 5], floors: [1, 2], coreBoost: 0.5, gap: 3, fill: 0.78, shops: 0.1 };
  }
}

// --- small geometry helpers -------------------------------------------------
const u32 = (v: number) => Math.round(v * 10) | 0;
export function polyArea(p: number[]) {
  let a = 0;
  for (let i = 0; i < p.length; i += 2) {
    const j = (i + 2) % p.length;
    a += p[i] * p[j + 1] - p[j] * p[i + 1];
  }
  return Math.abs(a) / 2;
}
function signedArea(p: number[]) {
  let a = 0;
  for (let i = 0; i < p.length; i += 2) {
    const j = (i + 2) % p.length;
    a += p[i] * p[j + 1] - p[j] * p[i + 1];
  }
  return a / 2;
}
export function centroid(p: number[]): [number, number] {
  let x = 0, z = 0;
  for (let i = 0; i < p.length; i += 2) {
    x += p[i];
    z += p[i + 1];
  }
  return [(x * 2) / p.length, (z * 2) / p.length];
}
/** Offset each side of a quad inward by its own distance; returns CCW polygon or null if degenerate. */
export function insetQuad(q: number[], d: number[]): number[] | null {
  let p = q.slice();
  let dd = d.slice();
  if (signedArea(p) < 0) {
    // Reverse orientation; side i (p_i→p_{i+1}) becomes side (n-2-i).
    p = [p[6], p[7], p[4], p[5], p[2], p[3], p[0], p[1]];
    dd = [d[2], d[1], d[0], d[3]];
  }
  const lines: number[][] = [];
  for (let i = 0; i < 4; i++) {
    const ax = p[2 * i], az = p[2 * i + 1], bx = p[(2 * i + 2) % 8], bz = p[(2 * i + 3) % 8];
    const l = Math.hypot(bx - ax, bz - az) || 1;
    const nx = -(bz - az) / l, nz = (bx - ax) / l; // left normal = inward for CCW
    lines.push([ax + nx * dd[i], az + nz * dd[i], (bx - ax) / l, (bz - az) / l]);
  }
  const out: number[] = [];
  for (let i = 0; i < 4; i++) {
    const [px, pz, ux, uz] = lines[(i + 3) % 4], [qx, qz, vx, vz] = lines[i];
    const den = ux * vz - uz * vx;
    if (Math.abs(den) < 1e-6) return null;
    const t = ((qx - px) * vz - (qz - pz) * vx) / den;
    out.push(px + ux * t, pz + uz * t);
  }
  if (signedArea(out) <= 0) return null;
  // Reject self-intersecting results (inset too large for the block).
  for (let i = 0; i < 4; i++) {
    const ax = out[2 * i], az = out[2 * i + 1], bx = out[(2 * i + 2) % 8], bz = out[(2 * i + 3) % 8];
    const ox = p[2 * i], oz = p[2 * i + 1], qx = p[(2 * i + 2) % 8], qz = p[(2 * i + 3) % 8];
    if ((bx - ax) * (qx - ox) + (bz - az) * (qz - oz) <= 0) return null;
  }
  // The inset must lie inside the original block (skewed blocks can overshoot).
  for (let i = 0; i < 8; i += 2) if (!pointInPoly(out[i], out[i + 1], p)) return null;
  return out;
}
export function pointInPoly(x: number, z: number, p: number[]) {
  let inside = false;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
    const xi = p[i], zi = p[i + 1], xj = p[j], zj = p[j + 1];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}
/** Oriented box corners (x,z pairs); width along (tx,tz), depth along its normal. */
export function obb(cx: number, cz: number, w: number, d: number, tx: number, tz: number): number[] {
  const nx = -tz, nz = tx, hw = w / 2, hd = d / 2;
  return [
    cx - tx * hw - nx * hd, cz - tz * hw - nz * hd,
    cx + tx * hw - nx * hd, cz + tz * hw - nz * hd,
    cx + tx * hw + nx * hd, cz + tz * hw + nz * hd,
    cx - tx * hw + nx * hd, cz - tz * hw + nz * hd,
  ];
}
/** Separating-axis test for two convex quads; touching edges are allowed. */
export function obbOverlap(a: number[], b: number[]): boolean {
  for (const poly of [a, b])
    for (let i = 0; i < 4; i++) {
      const ex = poly[(2 * i + 2) % 8] - poly[2 * i], ez = poly[(2 * i + 3) % 8] - poly[2 * i + 1];
      const nx = -ez, nz = ex;
      let amin = Infinity, amax = -Infinity, bmin = Infinity, bmax = -Infinity;
      for (let k = 0; k < 8; k += 2) {
        const pa = a[k] * nx + a[k + 1] * nz, pb = b[k] * nx + b[k + 1] * nz;
        amin = Math.min(amin, pa); amax = Math.max(amax, pa);
        bmin = Math.min(bmin, pb); bmax = Math.max(bmax, pb);
      }
      const eps = 0.05 * Math.hypot(nx, nz);
      if (amax <= bmin + eps || bmax <= amin + eps) return false;
    }
  return true;
}
function pointInObb(x: number, z: number, c: number[], margin: number) {
  const [cx, cz] = centroid(c);
  const grow = c.map((v, k) => (k % 2 ? cz + (v - cz) * 1 : cx + (v - cx) * 1));
  if (pointInPoly(x, z, grow)) return true;
  for (let k = 0; k < 8; k += 2) if (Math.hypot(x - c[k], z - c[k + 1]) < margin) return true;
  return false;
}
function randomIn(poly: number[], r: () => number): [number, number] {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < poly.length; i += 2) {
    minX = Math.min(minX, poly[i]); maxX = Math.max(maxX, poly[i]);
    minZ = Math.min(minZ, poly[i + 1]); maxZ = Math.max(maxZ, poly[i + 1]);
  }
  for (let k = 0; k < 12; k++) {
    const x = lerp(minX, maxX, r()), z = lerp(minZ, maxZ, r());
    if (pointInPoly(x, z, poly)) return [x, z];
  }
  return centroid(poly);
}
function longestSide(p: number[]) {
  let best = [0, 0, 0, 0], bl = -1;
  for (let i = 0; i < p.length; i += 2) {
    const j = (i + 2) % p.length;
    const l = Math.hypot(p[j] - p[i], p[j + 1] - p[i + 1]);
    if (l > bl) {
      bl = l;
      best = [p[i], p[i + 1], p[j], p[j + 1]];
    }
  }
  return best;
}
