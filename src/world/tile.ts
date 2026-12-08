import { building, PartSink, prop, tree, STRIDE, type PartKey } from "./architecture";
import { CityPlanner, type CityOut, type RoadSeg } from "./city";
import type { WorldConfig } from "./config";
import { fbm, hash3, lerp, smoothstep } from "./noise";
import { JUNCTION_RADIUS, junction, Rail, SPACING, type RailEdge } from "./rail";
import { RailProx } from "./railprox";
import { World } from "./world";

/**
 * A tile is the unit of streaming. Generation is pure and runs in a worker:
 * it returns typed arrays (transferable) with coordinates relative to the
 * tile's corner so GPU precision never depends on distance travelled.
 */
export const NEAR_TILE = 160;
export const FAR_TILE = 640;
export interface TileRequest {
  tx: number;
  tz: number;
  /** 0 full detail, 1 reduced, 2 far silhouette */
  lod: number;
}
export interface TileData {
  key: string;
  tx: number;
  tz: number;
  lod: number;
  size: number;
  x0: number;
  z0: number;
  grid: number;
  heights: Float32Array;
  normals: Float32Array;
  colors: Float32Array;
  detailPos: Float32Array;
  detailCol: Float32Array;
  parts: Partial<Record<PartKey, Float32Array>>;
  /** Pedestrian paths: x0,z0,x1,z1,y (local coords) */
  walks: Float32Array;
  /** Road lanes for traffic: x0,z0,x1,z1,y,width */
  lanes: Float32Array;
  stats: { buildings: number; trees: number; instances: number; ms: number };
}
export const tileKey = (lod: number, tx: number, tz: number) => `${lod}:${tx}:${tz}`;

/** Context with caches; one per worker / per world config. */
export class Generator {
  readonly world: World;
  readonly rail: Rail;
  readonly city: CityPlanner;
  constructor(readonly config: WorldConfig) {
    this.world = new World(config);
    this.rail = new Rail(this.world);
    this.city = new CityPlanner(this.world, this.rail);
  }

  /** Ground height including railway cuttings/embankments. */
  ground(x: number, z: number, prox: RailProx): number {
    let h = this.world.height(x, z);
    const n = prox.nearest(x, z, 26);
    if (n && n.seg.flag === 0) {
      const w = 1 - smoothstep(4.2, 24, n.d);
      h = lerp(h, n.y - 0.42, w);
    } else if (n && n.seg.flag === 1 && n.d < 4 && h > n.y - 2) {
      h = Math.min(h, n.y - 2);
    }
    return h;
  }

  tile(req: TileRequest): TileData {
    const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
    const size = req.lod === 2 ? FAR_TILE : NEAR_TILE;
    const x0 = req.tx * size, z0 = req.tz * size;
    const prox = new RailProx(this.rail, x0, z0, x0 + size, z0 + size, 60);
    const grid = 32;
    const step = size / grid;
    const N = grid + 1;
    const heights = new Float32Array(N * N);
    const colors = new Float32Array(N * N * 3);
    const normals = new Float32Array(N * N * 3);
    // Padded grid so normals match across tile borders (no lighting seams).
    const P = N + 2;
    const padded = new Float32Array(P * P);
    for (let j = 0; j < P; j++)
      for (let i = 0; i < P; i++) padded[j * P + i] = this.ground(x0 + (i - 1) * step, z0 + (j - 1) * step, prox);
    for (let j = 0; j < N; j++)
      for (let i = 0; i < N; i++) {
        heights[j * N + i] = padded[(j + 1) * P + i + 1];
        const hx = padded[(j + 1) * P + i + 2] - padded[(j + 1) * P + i];
        const hz = padded[(j + 2) * P + i + 1] - padded[j * P + i + 1];
        const nx = -hx, ny = 2 * step, nz = -hz, l = Math.hypot(nx, ny, nz);
        normals.set([nx / l, ny / l, nz / l], (j * N + i) * 3);
      }
    for (let j = 0; j < N; j++)
      for (let i = 0; i < N; i++) {
        const x = x0 + i * step, z = z0 + j * step;
        const h = heights[j * N + i];
        const hx = heights[j * N + Math.min(grid, i + 1)] - heights[j * N + Math.max(0, i - 1)];
        const hz = heights[Math.min(grid, j + 1) * N + i] - heights[Math.max(0, j - 1) * N + i];
        const slope = Math.hypot(hx, hz) / (2 * step);
        const c = this.groundColor(x, z, h, slope, prox);
        colors.set(c, (j * N + i) * 3);
      }
    // City + countryside content
    const out: CityOut = { buildings: [], trees: [], props: [], roads: [], areas: [] };
    this.city.tile(x0, z0, size, prox, out);
    this.city.countryside(x0, z0, size, prox, out);
    const sink = new PartSink();
    const dp: number[] = [], dc: number[] = [];
    const walks: number[] = [], lanes: number[] = [];
    const g = (x: number, z: number) => this.ground(x, z, prox);
    // Areas (plazas, parks)
    for (const a of out.areas) {
      const col = a.kind === "plaza" ? 0xd9ccb4 : a.kind === "park" ? 0x8db06a : 0xa9b98a;
      quadFill(a.pts, g, 0.1, col, dp, dc, req.lod === 2 ? 1 : 5);
    }
    // Roads with sidewalks, markings and crossings
    for (const r of out.roads) {
      roadRibbon(r, g, dp, dc, req.lod);
      if (req.lod < 2) {
        const len = Math.hypot(r.x1 - r.x0, r.z1 - r.z0);
        const ux = (r.x1 - r.x0) / len, uz = (r.z1 - r.z0) / len;
        for (const side of [-1, 1]) {
          const o = (r.width / 2 + 1.1) * side;
          walks.push(r.x0 - uz * o - x0, r.z0 + ux * o - z0, r.x1 - uz * o - x0, r.z1 + ux * o - z0, g(r.x0, r.z0));
        }
        if (r.kind !== "alley") lanes.push(r.x0 - x0, r.z0 - z0, r.x1 - x0, r.z1 - z0, g((r.x0 + r.x1) / 2, (r.z0 + r.z1) / 2), r.width);
      }
    }
    // Railway
    this.railway(req, x0, z0, size, prox, g, sink, dp, dc, walks);
    // Buildings, vegetation, props
    const blod = req.lod;
    for (const b of out.buildings) building(b, sink, blod);
    const treeStride = req.lod === 2 ? 3 : 1;
    for (let k = 0; k < out.trees.length; k += treeStride) tree(out.trees[k], sink, req.lod ? 1 : 0);
    if (req.lod < 2) for (const p of out.props) if (req.lod === 0 || p.kind === "lamp" || p.kind === "fountain" || p.kind === "statue") prop(p, sink, req.lod);
    // Pack parts relative to the tile origin.
    const parts: Partial<Record<PartKey, Float32Array>> = {};
    for (const [k, a] of sink.parts) {
      const f = new Float32Array(a.length);
      for (let q = 0; q < a.length; q += STRIDE) {
        f[q] = a[q] - x0;
        f[q + 1] = a[q + 1];
        f[q + 2] = a[q + 2] - z0;
        for (let m = 3; m < STRIDE; m++) f[q + m] = a[q + m];
      }
      parts[k] = f;
    }
    const detailPos = new Float32Array(dp.length);
    for (let q = 0; q < dp.length; q += 3) {
      detailPos[q] = dp[q] - x0;
      detailPos[q + 1] = dp[q + 1];
      detailPos[q + 2] = dp[q + 2] - z0;
    }
    const t1 = typeof performance !== "undefined" ? performance.now() : Date.now();
    return {
      key: tileKey(req.lod, req.tx, req.tz), tx: req.tx, tz: req.tz, lod: req.lod, size, x0, z0, grid,
      heights, normals, colors, detailPos, detailCol: new Float32Array(dc), parts,
      walks: new Float32Array(walks), lanes: new Float32Array(lanes),
      stats: { buildings: out.buildings.length, trees: out.trees.length, instances: sink.count(), ms: t1 - t0 },
    };
  }

  /** Painterly ground colour: shore sand, meadows, farm patchwork, rock, snow, town greens. */
  groundColor(x: number, z: number, h: number, slope: number, prox: RailProx): [number, number, number] {
    const w = this.world;
    const m = w.moisture(x, z);
    const n = fbm(x / 60, z / 60, 2, w.salt + 71) * 0.5;
    let col = mixc([0.55, 0.68, 0.38], [0.42, 0.6, 0.36], m + n * 0.3);
    const u = w.urbanity(x, z);
    if (u > 0) col = mixc(col, [0.6, 0.7, 0.45], Math.min(1, u * 1.5));
    // Farm patchwork outside towns.
    if (u === 0 && slope < 0.25 && h > 2 && h < 120) {
      const fc = 95;
      const wx = x + fbm(x / 300, z / 300, 2, w.salt + 73) * 40, wz = z + fbm(x / 300, z / 300, 2, w.salt + 74) * 40;
      const ci = Math.floor(wx / fc), cj = Math.floor(wz / fc);
      const hh = hash3(ci, cj, 5, w.salt);
      const crop = hh % 9;
      const field = 1 - w.forest(x, z) * 1.6;
      if (field > 0 && crop < 6) {
        const crops: [number, number, number][] = [[0.86, 0.75, 0.42], [0.55, 0.72, 0.35], [0.66, 0.6, 0.78], [0.62, 0.48, 0.34], [0.78, 0.8, 0.45], [0.5, 0.66, 0.32]];
        const ang = ((hh >>> 8) % 4) * 0.785;
        const stripe = 0.5 + 0.5 * Math.sin(((wx * Math.cos(ang) + wz * Math.sin(ang)) / 11) * Math.PI * 2);
        const cc = mixc(crops[crop], [crops[crop][0] * 0.85, crops[crop][1] * 0.85, crops[crop][2] * 0.85], stripe * 0.6);
        col = mixc(col, cc, Math.min(1, field * 1.4));
      }
    }
    const f = w.forest(x, z);
    if (u === 0) col = mixc(col, [0.33, 0.48, 0.3], f * 0.7);
    if (h < 1.8) col = mixc(col, [0.9, 0.84, 0.66], smoothstep(1.8, 0.4, h));
    if (h < -0.5) col = mixc([0.72, 0.7, 0.58], [0.45, 0.55, 0.55], smoothstep(-0.5, -6, h));
    if (slope > 0.55) col = mixc(col, [0.6, 0.57, 0.52], smoothstep(0.55, 0.9, slope));
    if (h > 210) col = mixc(col, [0.96, 0.96, 0.98], smoothstep(210, 250, h) * (1 - smoothstep(0.9, 1.4, slope)));
    // Ballast shoulders along rural track.
    const r = prox.nearest(x, z, 5);
    if (r && r.seg.flag === 0 && r.seg.urban < 0.3) col = mixc(col, [0.6, 0.55, 0.48], 1 - smoothstep(2.5, 5, r.d));
    return col;
  }

  private railway(req: TileRequest, x0: number, z0: number, size: number, prox: RailProx, g: (x: number, z: number) => number, sink: PartSink, dp: number[], dc: number[], walks: number[]) {
    const inTile = (x: number, z: number) => x >= x0 && x < x0 + size && z >= z0 && z < z0 + size;
    const far = req.lod === 2;
    const runs: { xs: ArrayLike<number>; zs: ArrayLike<number>; ys: ArrayLike<number>; flags: ArrayLike<number> | null; urban: ArrayLike<number> | null; k0: number; k1: number; edge?: RailEdge }[] = [];
    for (const e of prox.edges) {
      let start = -1;
      for (let k = 0; k < e.n - 1; k++) {
        const mx = (e.xs[k] + e.xs[k + 1]) / 2, mz = (e.zs[k] + e.zs[k + 1]) / 2;
        const ok = inTile(mx, mz) && k * SPACING >= JUNCTION_RADIUS - 1 && (k + 1) * SPACING <= e.length - JUNCTION_RADIUS + 1;
        if (ok && start < 0) start = k;
        if ((!ok || k === e.n - 2) && start >= 0) {
          runs.push({ xs: e.xs, zs: e.zs, ys: e.ys, flags: e.flags, urban: e.urban, k0: start, k1: ok ? k + 1 : k, edge: e });
          start = -1;
        }
      }
    }
    for (const node of this.rail.nodesNear(x0, z0, x0 + size, z0 + size)) {
      if (!inTile(node.x, node.z)) continue;
      const j = junction(this.rail, node);
      const seen = new Set<string>();
      for (const c of j.connectors) {
        const id = [c.from.edge.key, c.to.edge.key].sort().join("|");
        if (seen.has(id)) continue;
        seen.add(id);
        runs.push({ xs: c.xs, zs: c.zs, ys: c.ys, flags: null, urban: null, k0: 0, k1: c.n - 1 });
      }
      // Paved junction square under the points.
      if (node.settlement) discFill(node.x, node.z, JUNCTION_RADIUS + 6, g, 0.06, 0xcfc2aa, dp, dc);
    }
    for (const run of runs) {
      for (let k = run.k0; k < run.k1; k++) {
        const ax = run.xs[k], az = run.zs[k], bx = run.xs[k + 1], bz = run.zs[k + 1];
        const ay = run.ys[k], by = run.ys[k + 1];
        const flag = run.flags ? run.flags[k] : 0;
        const urban = run.urban ? run.urban[k] : 0.6;
        const len = Math.hypot(bx - ax, bz - az) || 1;
        const ux = (bx - ax) / len, uz = (bz - az) / len;
        const nx = -uz, nz = ux;
        const strip = (off0: number, off1: number, y0: number, y1: number, col: number) => {
          pushQuad(dp, dc, col,
            ax + nx * off0, ay + y0, az + nz * off0, ax + nx * off1, ay + y1, az + nz * off1,
            bx + nx * off1, by + y1, bz + nz * off1, bx + nx * off0, by + y0, bz + nz * off0);
        };
        if (flag === 2) {
          // Tunnel lining (seen from inside); the hill itself hides it from outside.
          strip(-3.2, -3.2, -0.4, 5.4, 0x4d4640);
          strip(3.2, 3.2, 5.4, -0.4, 0x4d4640);
          strip(-3.2, 3.2, 5.4, 5.4, 0x3f3a35);
          strip(-1.6, 1.6, -0.25, -0.25, 0x6b625a);
        } else if (urban > 0.3) {
          // Street-running: shared street surface, kerbs and sidewalks.
          strip(-6, 6, -0.32, -0.32, 0xb8ada0);
          if (!far) {
            strip(-9.3, -6, -0.2, -0.2, 0xddd2c0);
            strip(6, 9.3, -0.2, -0.2, 0xddd2c0);
            strip(-1.5, 1.5, -0.28, -0.28, 0x9d9287);
            if (k % 3 === 0) {
              walks.push(ax + nx * 7.6 - x0, az + nz * 7.6 - z0, bx + nx * 7.6 - x0, bz + nz * 7.6 - z0, ay - 0.2);
              walks.push(ax - nx * 7.6 - x0, az - nz * 7.6 - z0, bx - nx * 7.6 - x0, bz - nz * 7.6 - z0, ay - 0.2);
            }
          }
        } else if (!far) strip(-1.9, 1.9, -0.3, -0.3, 0x8a8077);
        if (flag === 1 && k % 2 === 0) {
          // Bridge deck, parapets and piers.
          const mx = (ax + bx) / 2, mz = (az + bz) / 2, my = (ay + by) / 2;
          const yaw = Math.atan2(ux, uz), pitch = -Math.atan2(by - ay, len);
          sink.add("box", mx, my - 1.4, mz, yaw, pitch, 5.6, 1.1, 4.2, 0xcdbfa6);
          if (!far) {
            sink.add("box", mx + nx * 2.75, my - 0.3, mz + nz * 2.75, yaw, pitch, 0.25, 1.0, 4.2, 0xe0d4be);
            sink.add("box", mx - nx * 2.75, my - 0.3, mz - nz * 2.75, yaw, pitch, 0.25, 1.0, 4.2, 0xe0d4be);
          }
          if (k % 12 === 0) {
            const gy = Math.min(this.world.baseHeight(mx, mz), my - 2);
            sink.add("box", mx, gy - 3, mz, yaw, 0, 3.6, my - 1.4 - gy + 3, 2.2, 0xc2b49b);
          }
        }
        if (far) continue;
        // Rails
        strip(-0.79, -0.66, 0.0, 0.0, 0x8c8f93);
        strip(0.66, 0.79, 0.0, 0.0, 0x8c8f93);
        if (req.lod === 0 && urban <= 0.3 && flag !== 2) {
          const yaw = Math.atan2(ux, uz);
          for (let q = 0; q < 2; q++) {
            const t = q / 2;
            sink.add("box", lerp(ax, bx, t), lerp(ay, by, t) - 0.22, lerp(az, bz, t), yaw, 0, 2.4, 0.16, 0.26, 0x6e5a4a);
          }
        }
        // Overhead line: poles every ~30 m and a contact wire.
        if (flag !== 2) {
          strip(-0.03, 0.03, 5.6, 5.6, 0x3b403f);
          if (run.edge && k % 15 === 0) {
            const side = urban > 0.3 ? 5.8 : 2.9;
            const px = ax + nx * side, pz = az + nz * side;
            const base = flag === 1 ? ay - 0.4 : Math.min(ay, g(px, pz)) - 0.2;
            sink.add("cyl", px, base, pz, 0, 0, 0.22, ay + 6 - base, 0.22, 0x4a5550);
            sink.add("box", ax + nx * side * 0.5, ay + 5.95, az + nz * side * 0.5, Math.atan2(nx, nz), 0, 0.06, 0.06, side, 0x4a5550);
          }
        }
      }
    }
    // Stops / stations owned by this tile.
    if (far) return;
    for (const e of prox.edges)
      for (const st of e.stops) {
        const k = Math.min(e.n - 1, Math.round(st.s / SPACING));
        const x = e.xs[k], z = e.zs[k], y = e.ys[k];
        if (!inTile(x, z)) continue;
        const k1 = Math.min(e.n - 1, k + 1), k0 = Math.max(0, k - 1);
        const ux0 = e.xs[k1] - e.xs[k0], uz0 = e.zs[k1] - e.zs[k0];
        const l = Math.hypot(ux0, uz0) || 1;
        const ux = ux0 / l, uz = uz0 / l, nx = -uz * st.side, nz = ux * st.side;
        const yaw = Math.atan2(ux, uz);
        const plen = st.kind === "hub" ? 44 : st.kind === "rural" ? 16 : 26;
        const px = x + nx * 3.1, pz = z + nz * 3.1;
        sink.add("box", px, y - 0.3, pz, yaw, 0, 2.8, 0.62, plen, 0xd8cdb8);
        sink.add("box", x + nx * 1.75, y + 0.3, z + nz * 1.75, yaw, 0, 0.2, 0.04, plen, 0xf0d36a);
        const sx = x + nx * 4.1, sz = z + nz * 4.1;
        if (st.kind === "rural") {
          sink.add("box", sx, y + 0.3, sz, yaw, 0, 1.4, 2.4, 3.2, 0x8a6a4a);
          sink.add("gable", sx, y + 2.7, sz, yaw, 0, 1.9, 0.9, 3.6, 0x6b5a50);
        } else if (st.kind === "hub") {
          for (let q = -2; q <= 2; q++) {
            sink.add("cyl", sx + ux * q * 9, y + 0.3, sz + uz * q * 9, 0, 0, 0.3, 4.2, 0.3, 0x3f5a54);
          }
          sink.add("box", x + nx * 2.2, y + 4.5, z + nz * 2.2, yaw, 0.12 * st.side, 5.6, 0.25, plen, 0x5d7a72);
          const bx = x + nx * 15, bz = z + nz * 15;
          building({ x: bx, z: bz, y: g(bx, bz), w: 26, d: 11, floors: 2, floorH: 4, yaw: Math.atan2(-nx, -nz), family: "station", roof: "hip", wall: 0xe9d9bb, trim: 0xf8f0e0, roofColor: 0x5f6e78, shutter: 0x4f7a8f, shop: false, plinth: Math.max(0.3, y - g(bx, bz)), seed: hash3(k, 1, 2, 3), district: "core" }, sink, req.lod);
        } else {
          // Covered urban / waterfront / historic stop.
          const roof = st.kind === "historic" ? 0x8f4b3d : 0x4f6f68;
          for (const q of [-3, 3]) sink.add("cyl", sx + ux * q, y + 0.3, sz + uz * q, 0, 0, 0.18, 2.8, 0.18, 0x3f4a48);
          sink.add("box", sx, y + 3.1, sz, yaw, 0.1 * st.side, 2.6, 0.18, 8, roof);
          sink.add("win", sx + nx * 1.1, y + 0.6, sz + nz * 1.1, Math.atan2(nx, nz) + Math.PI, 0, 7.6, 2.2, 1, 0x9fb8bd);
          prop({ kind: "bench", x: sx + nx * 0.2, z: sz + nz * 0.2, y: y + 0.3, yaw: Math.atan2(-nx, -nz), s: 1, color: 0x7a5a42 }, sink, 0);
          if (st.kind === "waterfront") sink.add("cyl", sx + ux * 6, y + 0.3, sz + uz * 6, 0, 0, 0.5, 1, 0.5, 0xe2dccd);
        }
        // Stop sign
        sink.add("cyl", px + ux * (plen / 2 - 1), y + 0.3, pz + uz * (plen / 2 - 1), 0, 0, 0.1, 3, 0.1, 0x3f4a48);
        sink.add("box", px + ux * (plen / 2 - 1), y + 3.2, pz + uz * (plen / 2 - 1), yaw + Math.PI / 2, 0, 1.4, 0.5, 0.08, 0x2e6b5e);
      }
  }
}

// --- mesh helpers --------------------------------------------------------------
const rgb = (c: number): [number, number, number] => [((c >> 16) & 255) / 255, ((c >> 8) & 255) / 255, (c & 255) / 255];
function mixc(a: [number, number, number], b: [number, number, number], t: number): [number, number, number] {
  const k = Math.max(0, Math.min(1, t));
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
}
function pushQuad(dp: number[], dc: number[], col: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number, dx: number, dy: number, dz: number) {
  dp.push(ax, ay, az, bx, by, bz, cx, cy, cz, ax, ay, az, cx, cy, cz, dx, dy, dz);
  const [r, g, b] = rgb(col);
  for (let k = 0; k < 6; k++) dc.push(r, g, b);
}
function quadFill(q: number[], g: (x: number, z: number) => number, lift: number, col: number, dp: number[], dc: number[], div: number) {
  if (q.length !== 8) return;
  const P = (a: number, b: number) => {
    const x = lerp(lerp(q[0], q[2], a), lerp(q[6], q[4], a), b), z = lerp(lerp(q[1], q[3], a), lerp(q[7], q[5], a), b);
    return [x, g(x, z) + lift, z];
  };
  for (let i = 0; i < div; i++)
    for (let j = 0; j < div; j++) {
      const a = P(i / div, j / div), b = P((i + 1) / div, j / div), c = P((i + 1) / div, (j + 1) / div), d = P(i / div, (j + 1) / div);
      // wind so the face points up
      pushQuad(dp, dc, col, a[0], a[1], a[2], d[0], d[1], d[2], c[0], c[1], c[2], b[0], b[1], b[2]);
    }
}
function discFill(cx: number, cz: number, r: number, g: (x: number, z: number) => number, lift: number, col: number, dp: number[], dc: number[]) {
  const n = 16;
  const cy = g(cx, cz) + lift;
  for (let k = 0; k < n; k++) {
    const a0 = (k / n) * Math.PI * 2, a1 = ((k + 1) / n) * Math.PI * 2;
    const x0 = cx + Math.cos(a0) * r, z0 = cz + Math.sin(a0) * r, x1 = cx + Math.cos(a1) * r, z1 = cz + Math.sin(a1) * r;
    pushQuad(dp, dc, col, cx, cy, cz, x1, g(x1, z1) + lift, z1, x0, g(x0, z0) + lift, z0, cx, cy, cz);
  }
}
function roadRibbon(r: RoadSeg, g: (x: number, z: number) => number, dp: number[], dc: number[], lod: number) {
  const len = Math.hypot(r.x1 - r.x0, r.z1 - r.z0);
  if (len < 0.5) return;
  const ux = (r.x1 - r.x0) / len, uz = (r.z1 - r.z0) / len, nx = -uz, nz = ux;
  const seg = Math.max(1, Math.ceil(len / (lod === 2 ? 30 : 6)));
  const walk = r.kind === "alley" ? 0 : 2.3;
  const lift = { avenue: 0.16, street: 0.15, lane: 0.14, alley: 0.13 }[r.kind];
  const asphalt = r.kind === "alley" ? 0xcdbfa8 : r.kind === "lane" ? 0x9a948c : 0x8f8a86;
  // extend slightly past vertices so intersections close up
  const ext = r.width / 2;
  for (let s = 0; s < seg; s++) {
    const t0 = -ext + ((len + 2 * ext) * s) / seg, t1 = -ext + ((len + 2 * ext) * (s + 1)) / seg;
    const ax = r.x0 + ux * t0, az = r.z0 + uz * t0, bx = r.x0 + ux * t1, bz = r.z0 + uz * t1;
    const ay = g(ax, az), by = g(bx, bz);
    const band = (o0: number, o1: number, l: number, col: number) =>
      pushQuad(dp, dc, col, ax + nx * o0, ay + l, az + nz * o0, ax + nx * o1, ay + l, az + nz * o1, bx + nx * o1, by + l, bz + nz * o1, bx + nx * o0, by + l, bz + nz * o0);
    if (walk && lod < 2) {
      band(r.width / 2, r.width / 2 + walk, lift - 0.02 + 0.12, 0xdcd1bf);
      band(-r.width / 2 - walk, -r.width / 2, lift - 0.02 + 0.12, 0xdcd1bf);
    }
    band(-r.width / 2, r.width / 2, lift, asphalt);
    if (lod === 0 && (r.kind === "avenue" || r.kind === "street") && s % 2 === 0 && t0 > ext && t1 < len - ext)
      band(-0.08, 0.08, lift + 0.01, 0xeee6d2);
  }
  // Zebra crossings at both ends.
  if (lod === 0 && r.kind !== "alley" && len > 30)
    for (const end of [ext + 1.5, len - ext - 3.5]) {
      for (let q = -r.width / 2 + 0.5; q < r.width / 2 - 0.4; q += 1.1) {
        const ax = r.x0 + ux * end + nx * q, az = r.z0 + uz * end + nz * q;
        const y = g(ax, az) + lift + 0.012;
        pushQuad(dp, dc, 0xf3eee2, ax, y, az, ax + nx * 0.55, y, az + nz * 0.55, ax + nx * 0.55 + ux * 2.2, y, az + nz * 0.55 + uz * 2.2, ax + ux * 2.2, y, az + uz * 2.2);
      }
    }
}
