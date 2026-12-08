import { clamp, fbm, hash3, hashUnit, lerp } from "./noise";
import { LRU, REGION, World, type Settlement } from "./world";

/**
 * The tram network is a graph over planning cells: each cell can hold one node
 * (its settlement's central station, or a rural waypoint). Edges connect
 * neighbouring cells. Geometry is generated lazily and deterministically from
 * the two endpoint nodes only, so any edge can be rebuilt identically anywhere.
 */
export const SPACING = 2; // metres between track samples
export const JUNCTION_RADIUS = 34; // edges stop this far from node centres; connectors join them
export const MAX_GRADE = 0.05;
export type TrackFlag = 0 | 1 | 2; // ground, bridge, tunnel

export interface RailNode {
  i: number;
  j: number;
  x: number;
  z: number;
  y: number;
  key: string;
  settlement: Settlement | null;
  name: string;
}
export type StopKind = "hub" | "urban" | "historic" | "waterfront" | "rural";
export interface Stop {
  s: number;
  kind: StopKind;
  name: string;
  /** Which side (+1 right, -1 left, relative to increasing s) the platform is on. */
  side: number;
}
export interface Sample {
  x: number;
  y: number;
  z: number;
  dx: number;
  dz: number;
  grade: number;
}
export const nodeKey = (i: number, j: number) => `${i},${j}`;

export class Rail {
  private nodes = new LRU<string, RailNode | null>(4096);
  private edges = new LRU<string, RailEdge>(160);
  constructor(readonly world: World) {}

  node(i: number, j: number): RailNode | null {
    const key = nodeKey(i, j);
    const hit = this.nodes.get(key);
    if (hit !== undefined) return hit;
    const w = this.world;
    const s = w.settlement(i, j);
    let n: RailNode | null = null;
    if (s) n = { i, j, x: s.x, z: s.z, y: Math.max(2, s.y), key, settlement: s, name: s.name };
    else {
      for (let k = 0; k < 4 && !n; k++) {
        const x = (i + 0.5 + (hashUnit(i, j, k, w.salt + 211) - 0.5) * 0.3) * REGION;
        const z = (j + 0.5 + (hashUnit(i, j, k, w.salt + 213) - 0.5) * 0.3) * REGION;
        const h = w.height(x, z);
        if (h > 1.5 && h < 210)
          n = { i, j, x, z, y: h, key, settlement: null, name: `${w.settlement(i, j)?.name ?? junctionName(w.salt, i, j)}` };
      }
    }
    this.nodes.set(key, n);
    return n;
  }

  /** Is there a line between two adjacent cells? Symmetric and deterministic. */
  linked(i: number, j: number, i2: number, j2: number): boolean {
    if (i2 < i || (i2 === i && j2 < j)) return this.linked(i2, j2, i, j);
    const di = i2 - i, dj = j2 - j;
    if (Math.abs(di) > 1 || Math.abs(dj) > 1 || (di === 0 && dj === 0)) return false;
    const c = this.world.config.railComplexity, salt = this.world.salt;
    let p: number;
    if (dj === 0) p = 0.8 + 0.18 * c;
    else if (di === 0) p = 0.55 + 0.4 * c;
    else {
      // One diagonal per square, chosen per square so diagonals never cross.
      const si = i, sj = Math.min(j, j2);
      const flip = hash3(si, sj, 5, salt + 307) & 1;
      if ((dj === 1) !== (flip === 0)) return false;
      p = 0.08 + 0.35 * c;
    }
    if (hashUnit(i * 3 + di, j * 3 + dj, 1, salt + 311) > p) return false;
    const a = this.node(i, j), b = this.node(i2, j2);
    if (!a || !b) return false;
    // Reject long open-water crossings and absurd climbs between endpoints.
    let wet = 0, run = 0, worst = 0;
    for (let k = 1; k < 40; k++) {
      const t = k / 40;
      const h = this.world.baseHeight(lerp(a.x, b.x, t), lerp(a.z, b.z, t));
      if (h < 0.3) {
        wet++;
        run++;
        worst = Math.max(worst, run);
      } else run = 0;
    }
    if (worst > 9 || wet > 14) return false;
    return Math.abs(a.y - b.y) / Math.hypot(a.x - b.x, a.z - b.z) < 0.09;
  }
  neighbours(n: RailNode): RailNode[] {
    const out: RailNode[] = [];
    for (let di = -1; di <= 1; di++)
      for (let dj = -1; dj <= 1; dj++)
        if ((di || dj) && this.linked(n.i, n.j, n.i + di, n.j + dj)) {
          const m = this.node(n.i + di, n.j + dj);
          if (m) out.push(m);
        }
    return out;
  }
  edgeKey(a: RailNode, b: RailNode) {
    return a.i < b.i || (a.i === b.i && a.j < b.j) ? `${a.key}>${b.key}` : `${b.key}>${a.key}`;
  }
  edge(a: RailNode, b: RailNode): RailEdge {
    const key = this.edgeKey(a, b);
    let e = this.edges.get(key);
    if (!e) {
      const [p, q] = key.startsWith(a.key + ">") ? [a, b] : [b, a];
      e = new RailEdge(this.world, p, q, key);
      this.edges.set(key, e);
    }
    return e;
  }
  /** All edges whose bounds touch a rectangle (both nodes within one cell ring). */
  edgesNear(x0: number, z0: number, x1: number, z1: number, pad = 0): RailEdge[] {
    const out: RailEdge[] = [];
    const i0 = Math.floor((x0 - REGION) / REGION), i1 = Math.floor((x1 + REGION) / REGION);
    const j0 = Math.floor((z0 - REGION) / REGION), j1 = Math.floor((z1 + REGION) / REGION);
    for (let i = i0; i <= i1; i++)
      for (let j = j0; j <= j1; j++) {
        const a = this.node(i, j);
        if (!a) continue;
        for (const [di, dj] of [[1, 0], [0, 1], [1, 1], [1, -1]]) {
          if (!this.linked(i, j, i + di, j + dj)) continue;
          const b = this.node(i + di, j + dj)!;
          // Cheap reject using a padded control-point box before building geometry.
          const m = REGION * 0.32 + pad;
          if (Math.max(a.x, b.x) + m < x0 || Math.min(a.x, b.x) - m > x1) continue;
          if (Math.max(a.z, b.z) + m < z0 || Math.min(a.z, b.z) - m > z1) continue;
          const e = this.edge(a, b);
          if (e.maxX + pad < x0 || e.minX - pad > x1 || e.maxZ + pad < z0 || e.minZ - pad > z1) continue;
          out.push(e);
        }
      }
    return out;
  }
  nodesNear(x0: number, z0: number, x1: number, z1: number): RailNode[] {
    const out: RailNode[] = [];
    for (let i = Math.floor(x0 / REGION) - 1; i <= Math.floor(x1 / REGION) + 1; i++)
      for (let j = Math.floor(z0 / REGION) - 1; j <= Math.floor(z1 / REGION) + 1; j++) {
        const n = this.node(i, j);
        if (n && n.x > x0 - 60 && n.x < x1 + 60 && n.z > z0 - 60 && n.z < z1 + 60) out.push(n);
      }
    return out;
  }
  /** Find the node nearest the origin that has at least two lines, to start a journey. */
  startNode(): RailNode {
    let best: RailNode | null = null;
    for (let r = 0; r < 12 && !best; r++)
      for (let i = -r; i <= r; i++)
        for (let j = -r; j <= r; j++) {
          if (Math.max(Math.abs(i), Math.abs(j)) !== r) continue;
          const n = this.node(i, j);
          if (n?.settlement && n.settlement.tier >= 3 && this.neighbours(n).length >= 2)
            if (!best || Math.hypot(n.x, n.z) < Math.hypot(best.x, best.z)) best = n;
        }
    if (!best) throw new Error("No connected station found near the origin for this seed.");
    return best;
  }
}

function junctionName(salt: number, i: number, j: number) {
  const names = ["Crossing", "Junction", "Halt", "Siding", "Signal Box", "Points"];
  const w = ["Bramble", "Heron", "Mill", "Stone", "Clover", "Larch", "Mossy", "Swallow", "Oak", "Copper"];
  const h = hash3(i, j, 9, salt);
  return `${w[h % w.length]} ${names[(h >>> 8) % names.length]}`;
}

export class RailEdge {
  readonly n: number;
  readonly length: number;
  readonly xs: Float64Array;
  readonly zs: Float64Array;
  readonly ys: Float32Array;
  readonly flags: Uint8Array;
  /** Urban intensity per sample, used for street-running track and stop placement. */
  readonly urban: Float32Array;
  readonly stops: Stop[] = [];
  minX = Infinity;
  maxX = -Infinity;
  minZ = Infinity;
  maxZ = -Infinity;
  constructor(world: World, readonly a: RailNode, readonly b: RailNode, readonly key: string) {
    const salt = world.salt ^ hash3(a.i, a.j, b.i * 31 + b.j, 401);
    const L0 = Math.hypot(b.x - a.x, b.z - a.z);
    const ux = (b.x - a.x) / L0, uz = (b.z - a.z) / L0;
    const px = -uz, pz = ux;
    // 1. Terrain-aware control points.
    const ctrl: [number, number][] = [[a.x, a.z]];
    let prev = 0;
    const K = 5;
    for (let k = 1; k < K; k++) {
      const t = k / K;
      const bias = fbm(t * 1.7, (salt % 997) * 0.01, 2, salt) * 0.16 * L0;
      let bestO = 0, bestCost = Infinity;
      for (let c = -3; c <= 3; c++) {
        const o = bias + c * 0.055 * L0;
        const x = a.x + ux * L0 * t + px * o, z = a.z + uz * L0 * t + pz * o;
        const h = world.baseHeight(x, z);
        const want = lerp(a.y, b.y, t);
        const cost = Math.abs(h - want) * 1.2 + (h < 0.5 ? 140 : 0) + Math.abs(o - prev) * 0.05 + Math.abs(o) * 0.012;
        if (cost < bestCost) {
          bestCost = cost;
          bestO = o;
        }
      }
      prev = bestO;
      ctrl.push([a.x + ux * L0 * t + px * bestO, a.z + uz * L0 * t + pz * bestO]);
    }
    ctrl.push([b.x, b.z]);
    // 2. Centripetal Catmull-Rom through control points, densely sampled.
    const pts: number[] = [];
    const P = [
      [2 * ctrl[0][0] - ctrl[1][0], 2 * ctrl[0][1] - ctrl[1][1]],
      ...ctrl,
      [2 * ctrl[K][0] - ctrl[K - 1][0], 2 * ctrl[K][1] - ctrl[K - 1][1]],
    ];
    for (let seg = 1; seg < P.length - 2; seg++) {
      const [p0, p1, p2, p3] = [P[seg - 1], P[seg], P[seg + 1], P[seg + 2]];
      const steps = 80;
      for (let s = 0; s < steps; s++) catmull(p0, p1, p2, p3, s / steps, pts);
    }
    pts.push(b.x, b.z);
    // 3. Resample at uniform arc length.
    const dense = pts.length / 2;
    const cum = new Float64Array(dense);
    for (let k = 1; k < dense; k++)
      cum[k] = cum[k - 1] + Math.hypot(pts[2 * k] - pts[2 * k - 2], pts[2 * k + 1] - pts[2 * k - 1]);
    const total = cum[dense - 1];
    this.n = Math.max(2, Math.round(total / SPACING) + 1);
    this.length = (this.n - 1) * SPACING;
    const scale = total / this.length;
    this.xs = new Float64Array(this.n);
    this.zs = new Float64Array(this.n);
    for (let k = 0, m = 0; k < this.n; k++) {
      const s = k * SPACING * scale;
      while (m < dense - 2 && cum[m + 1] < s) m++;
      const t = clamp((s - cum[m]) / Math.max(1e-9, cum[m + 1] - cum[m]), 0, 1);
      this.xs[k] = lerp(pts[2 * m], pts[2 * m + 2], t);
      this.zs[k] = lerp(pts[2 * m + 1], pts[2 * m + 3], t);
    }
    // Light smoothing removes residual kinks while keeping the ends fixed.
    for (let pass = 0; pass < 3; pass++)
      for (let k = 1; k < this.n - 1; k++) {
        this.xs[k] = (this.xs[k - 1] + this.xs[k] * 2 + this.xs[k + 1]) / 4;
        this.zs[k] = (this.zs[k - 1] + this.zs[k] * 2 + this.zs[k + 1]) / 4;
      }
    for (let k = 0; k < this.n; k++) {
      this.minX = Math.min(this.minX, this.xs[k]);
      this.maxX = Math.max(this.maxX, this.xs[k]);
      this.minZ = Math.min(this.minZ, this.zs[k]);
      this.maxZ = Math.max(this.maxZ, this.zs[k]);
    }
    // 4. Vertical profile: smoothed ground, bridges over water, grade-limited.
    const ground = new Float32Array(this.n);
    this.urban = new Float32Array(this.n);
    const target = new Float32Array(this.n);
    for (let k = 0; k < this.n; k++) {
      ground[k] = world.height(this.xs[k], this.zs[k]);
      this.urban[k] = k % 4 === 0 ? world.urbanity(this.xs[k], this.zs[k]) : 0;
    }
    for (let k = 0; k < this.n; k++) if (k % 4) this.urban[k] = this.urban[k - (k % 4)];
    for (let k = 0; k < this.n; k++) target[k] = Math.max(ground[k], ground[k] < 0.4 ? 6.5 : 0.6);
    const win = 40;
    const prefix = new Float64Array(this.n + 1);
    for (let k = 0; k < this.n; k++) prefix[k + 1] = prefix[k] + target[k];
    this.ys = new Float32Array(this.n);
    const grade = Math.max(MAX_GRADE, (Math.abs(b.y - a.y) / this.length) * 1.3);
    for (let k = 0; k < this.n; k++) {
      const lo = Math.max(0, k - win), hi = Math.min(this.n, k + win + 1);
      let y = (prefix[hi] - prefix[lo]) / (hi - lo);
      const sa = k * SPACING, sb = this.length - sa;
      y = clamp(y, a.y - grade * sa, a.y + grade * sa);
      y = clamp(y, b.y - grade * sb, b.y + grade * sb);
      this.ys[k] = y;
    }
    // Settle into the end platforms so connectors meet flat track.
    for (let k = 0; k < this.n; k++) {
      const sa = k * SPACING, sb = this.length - sa;
      const wa = clamp(1 - (sa - JUNCTION_RADIUS) / 60, 0, 1), wb = clamp(1 - (sb - JUNCTION_RADIUS) / 60, 0, 1);
      this.ys[k] = lerp(lerp(this.ys[k], a.y, wa), b.y, wb);
    }
    // Hard grade limit in both directions keeps the profile drivable after blending.
    for (let pass = 0; pass < 2; pass++) {
      for (let k = 1; k < this.n; k++)
        this.ys[k] = clamp(this.ys[k], this.ys[k - 1] - grade * SPACING, this.ys[k - 1] + grade * SPACING);
      for (let k = this.n - 2; k >= 0; k--)
        this.ys[k] = clamp(this.ys[k], this.ys[k + 1] - grade * SPACING, this.ys[k + 1] + grade * SPACING);
    }
    // 5. Classify ground / bridge / tunnel.
    this.flags = new Uint8Array(this.n);
    for (let k = 0; k < this.n; k++) {
      const d = ground[k] - this.ys[k];
      this.flags[k] = d > 7 ? 2 : -d > 3.2 || ground[k] < 0.4 ? 1 : 0;
    }
    // Remove isolated flag flickers shorter than 16 m.
    for (let k = 1; k < this.n - 1; k++) {
      let r = k;
      while (r < this.n && this.flags[r] === this.flags[k]) r++;
      if (r - k < 8 && this.flags[k - 1] === (this.flags[r] ?? this.flags[k - 1]))
        for (let q = k; q < r; q++) this.flags[q] = this.flags[k - 1];
      k = r - 1;
    }
    // 6. Stops.
    const nameA = a.name, nameB = b.name;
    if (a.settlement) this.stops.push({ s: JUNCTION_RADIUS + 26, kind: "hub", name: `${nameA} Central`, side: 1 });
    if (b.settlement) this.stops.push({ s: this.length - JUNCTION_RADIUS - 26, kind: "hub", name: `${nameB} Central`, side: -1 });
    let last = JUNCTION_RADIUS + 26;
    for (let k = 0; k < this.n; k += 4) {
      const s = k * SPACING;
      if (s - last < 520 || this.length - s < 260 || this.flags[k] !== 0) continue;
      const u = this.urban[k];
      const near = s < this.length / 2 ? a : b;
      const town = near.settlement ?? b.settlement ?? a.settlement;
      if (u > 0.18) {
        const kind: StopKind = world.waterNear(this.xs[k], this.zs[k], 70)
          ? "waterfront"
          : u > 0.6 && hashUnit(k, 0, 1, salt) > 0.5 ? "historic" : "urban";
        this.stops.push({ s, kind, name: stopName(salt + k, town?.name ?? nameA, kind), side: hashUnit(k, 1, 1, salt) > 0.5 ? 1 : -1 });
        last = s;
      } else if (s - last > 1300 && hashUnit(k, 2, 1, salt) > 0.6) {
        this.stops.push({ s, kind: "rural", name: stopName(salt + k, town?.name ?? nameA, "rural"), side: 1 });
        last = s;
      }
    }
    this.stops.sort((p, q) => p.s - q.s);
  }
  /** Position and tangent at arc length s along a → b. */
  sample(s: number, out: Sample): Sample {
    const f = clamp(s / SPACING, 0, this.n - 1.000001);
    const k = Math.floor(f), t = f - k;
    out.x = lerp(this.xs[k], this.xs[k + 1], t);
    out.z = lerp(this.zs[k], this.zs[k + 1], t);
    out.y = lerp(this.ys[k], this.ys[k + 1], t);
    const k0 = Math.max(0, k - 1), k1 = Math.min(this.n - 1, k + 2);
    const dx = this.xs[k1] - this.xs[k0], dz = this.zs[k1] - this.zs[k0];
    const l = Math.hypot(dx, dz) || 1;
    out.dx = dx / l;
    out.dz = dz / l;
    out.grade = (this.ys[k1] - this.ys[k0]) / l;
    return out;
  }
  flagAt(s: number): TrackFlag {
    return this.flags[clamp(Math.round(s / SPACING), 0, this.n - 1)] as TrackFlag;
  }
  urbanAt(s: number) {
    return this.urban[clamp(Math.round(s / SPACING), 0, this.n - 1)];
  }
  /** Signed curvature (1/m) at s, positive turning left. */
  curvature(s: number): number {
    const k = clamp(Math.round(s / SPACING), 3, this.n - 4);
    const ax = this.xs[k] - this.xs[k - 3], az = this.zs[k] - this.zs[k - 3];
    const bx = this.xs[k + 3] - this.xs[k], bz = this.zs[k + 3] - this.zs[k];
    const cross = ax * bz - az * bx, dot = ax * bx + az * bz;
    return Math.atan2(cross, dot) / (6 * SPACING);
  }
}
function catmull(p0: number[], p1: number[], p2: number[], p3: number[], t: number, out: number[]) {
  const alpha = 0.5;
  const d = (p: number[], q: number[]) => Math.pow(Math.hypot(q[0] - p[0], q[1] - p[1]) || 1e-6, alpha);
  const t0 = 0, t1 = t0 + d(p0, p1), t2 = t1 + d(p1, p2), t3 = t2 + d(p2, p3);
  const tt = lerp(t1, t2, t);
  const r: number[] = [];
  for (let c = 0; c < 2; c++) {
    const a1 = ((t1 - tt) / (t1 - t0)) * p0[c] + ((tt - t0) / (t1 - t0)) * p1[c];
    const a2 = ((t2 - tt) / (t2 - t1)) * p1[c] + ((tt - t1) / (t2 - t1)) * p2[c];
    const a3 = ((t3 - tt) / (t3 - t2)) * p2[c] + ((tt - t2) / (t3 - t2)) * p3[c];
    const b1 = ((t2 - tt) / (t2 - t0)) * a1 + ((tt - t0) / (t2 - t0)) * a2;
    const b2 = ((t3 - tt) / (t3 - t1)) * a2 + ((tt - t1) / (t3 - t1)) * a3;
    r.push(((t2 - tt) / (t2 - t1)) * b1 + ((tt - t1) / (t2 - t1)) * b2);
  }
  out.push(r[0], r[1]);
}
function stopName(h: number, town: string, kind: StopKind) {
  const urban = ["Lantern Street", "Fountain Square", "Library", "Opera", "Linden Avenue", "Clock Street", "Tannery Lane", "Museum", "Bakers Row", "Post Office", "Park Gate", "Glasshouse"];
  const water = ["Quay", "Pier", "Boathouse", "Ferry Steps", "Harbour Wall", "Lighthouse"];
  const rural = ["Orchard Halt", "Meadow Halt", "Mill Lane", "Farm Crossing", "Wood End", "Sheepfold"];
  const list = kind === "waterfront" ? water : kind === "rural" ? rural : urban;
  const pick = list[Math.abs(h) % list.length];
  return kind === "rural" ? pick : `${town} ${pick}`;
}

/** One end of an edge as seen from a node: where the edge's usable track begins. */
export interface EdgeEnd {
  edge: RailEdge;
  /** True if the node is the edge's `a` end. */
  atA: boolean;
  /** Arc length on the edge where the junction area starts. */
  s: number;
  x: number;
  y: number;
  z: number;
  /** Unit direction pointing away from the node along the edge. */
  ox: number;
  oz: number;
  other: RailNode;
}
export class Connector {
  readonly xs: Float64Array;
  readonly zs: Float64Array;
  readonly ys: Float32Array;
  readonly n: number;
  readonly length: number;
  constructor(readonly from: EdgeEnd, readonly to: EdgeEnd, readonly turn: number) {
    // Cubic Bézier from the arriving end to the departing end.
    const ax = from.x, az = from.z, bx = to.x, bz = to.z;
    const d1x = -from.ox, d1z = -from.oz;
    const k = Math.hypot(bx - ax, bz - az) * 0.42 + 4;
    const c1x = ax + d1x * k, c1z = az + d1z * k, c2x = bx - to.ox * k, c2z = bz - to.oz * k;
    const dense: number[] = [];
    const M = 120;
    for (let q = 0; q <= M; q++) {
      const t = q / M, u = 1 - t;
      dense.push(
        u * u * u * ax + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t * t * t * bx,
        u * u * u * az + 3 * u * u * t * c1z + 3 * u * t * t * c2z + t * t * t * bz,
      );
    }
    const cum = [0];
    for (let q = 1; q <= M; q++) cum.push(cum[q - 1] + Math.hypot(dense[2 * q] - dense[2 * q - 2], dense[2 * q + 1] - dense[2 * q - 1]));
    const total = cum[M];
    this.n = Math.max(2, Math.round(total / SPACING) + 1);
    this.length = total;
    this.xs = new Float64Array(this.n);
    this.zs = new Float64Array(this.n);
    this.ys = new Float32Array(this.n);
    for (let k2 = 0, m = 0; k2 < this.n; k2++) {
      const s = (k2 / (this.n - 1)) * total;
      while (m < M - 1 && cum[m + 1] < s) m++;
      const t = clamp((s - cum[m]) / Math.max(1e-9, cum[m + 1] - cum[m]), 0, 1);
      this.xs[k2] = lerp(dense[2 * m], dense[2 * m + 2], t);
      this.zs[k2] = lerp(dense[2 * m + 1], dense[2 * m + 3], t);
      const f = k2 / (this.n - 1);
      this.ys[k2] = lerp(from.y, to.y, f * f * (3 - 2 * f));
    }
  }
  /** Local curvature (1/m) from neighbouring samples. */
  curvature(s: number): number {
    const k = clamp(Math.round((s / this.length) * (this.n - 1)), 2, this.n - 3);
    if (this.n < 6) return Math.abs(this.turn) / Math.max(10, this.length);
    const ax = this.xs[k] - this.xs[k - 2], az = this.zs[k] - this.zs[k - 2];
    const bx = this.xs[k + 2] - this.xs[k], bz = this.zs[k + 2] - this.zs[k];
    const step = (Math.hypot(ax, az) + Math.hypot(bx, bz)) / 2 || 1;
    return Math.abs(Math.atan2(ax * bz - az * bx, ax * bx + az * bz)) / step;
  }
  sample(s: number, out: Sample): Sample {
    const f = clamp((s / this.length) * (this.n - 1), 0, this.n - 1.000001);
    const k = Math.floor(f), t = f - k;
    out.x = lerp(this.xs[k], this.xs[k + 1], t);
    out.z = lerp(this.zs[k], this.zs[k + 1], t);
    out.y = lerp(this.ys[k], this.ys[k + 1], t);
    const dx = this.xs[k + 1] - this.xs[k], dz = this.zs[k + 1] - this.zs[k];
    const l = Math.hypot(dx, dz) || 1;
    out.dx = dx / l;
    out.dz = dz / l;
    out.grade = (this.ys[k + 1] - this.ys[k]) / l;
    return out;
  }
}
export const MAX_TURN = (115 * Math.PI) / 180;
export interface Junction {
  node: RailNode;
  ends: EdgeEnd[];
  /** Every permitted through-movement (both directions listed separately). */
  connectors: Connector[];
}
const junctionCache = new WeakMap<Rail, LRU<string, Junction>>();
export function junction(rail: Rail, node: RailNode): Junction {
  let cache = junctionCache.get(rail);
  if (!cache) junctionCache.set(rail, (cache = new LRU(256)));
  const hit = cache.get(node.key);
  if (hit) return hit;
  const tmp: Sample = { x: 0, y: 0, z: 0, dx: 0, dz: 0, grade: 0 };
  const ends: EdgeEnd[] = rail.neighbours(node).map((other) => {
    const edge = rail.edge(node, other);
    const atA = edge.a.key === node.key;
    const s = atA ? JUNCTION_RADIUS : edge.length - JUNCTION_RADIUS;
    edge.sample(s, tmp);
    const sign = atA ? 1 : -1;
    return { edge, atA, s, x: tmp.x, y: tmp.y, z: tmp.z, ox: tmp.dx * sign, oz: tmp.dz * sign, other };
  });
  const connectors: Connector[] = [];
  for (const from of ends)
    for (const to of ends) {
      if (from === to) continue;
      const turn = Math.atan2(-from.ox * to.oz + from.oz * to.ox, -from.ox * to.ox - from.oz * to.oz);
      if (Math.abs(turn) <= MAX_TURN) connectors.push(new Connector(from, to, turn));
    }
  const j = { node, ends, connectors };
  cache.set(node.key, j);
  return j;
}
