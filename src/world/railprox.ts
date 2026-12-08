import { JUNCTION_RADIUS, junction, type Rail, type RailEdge } from "./rail";

/** Spatial hash of track centre-line segments around one tile, for clearance queries. */
export interface TrackSeg {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  y0: number;
  y1: number;
  /** 0 ground, 1 bridge, 2 tunnel */
  flag: number;
  urban: number;
  edge: string;
  /** True where frontage buildings line the track. */
  frontage: boolean;
}
const CELL = 24;
export class RailProx {
  readonly segs: TrackSeg[] = [];
  readonly edges: RailEdge[];
  private grid = new Map<number, number[]>();
  constructor(rail: Rail, readonly x0: number, readonly z0: number, readonly x1: number, readonly z1: number, pad: number) {
    this.edges = rail.edgesNear(x0, z0, x1, z1, pad);
    const bx0 = x0 - pad, bz0 = z0 - pad, bx1 = x1 + pad, bz1 = z1 + pad;
    for (const e of this.edges) {
      for (let k = 0; k < e.n - 1; k++) {
        const ax = e.xs[k], az = e.zs[k], cx = e.xs[k + 1], cz = e.zs[k + 1];
        if (Math.max(ax, cx) < bx0 || Math.min(ax, cx) > bx1 || Math.max(az, cz) < bz0 || Math.min(az, cz) > bz1) continue;
        const s = k * 2;
        const nearEnd = s < JUNCTION_RADIUS + 70 || s > e.length - JUNCTION_RADIUS - 70;
        const nearStop = e.stops.some((st) => Math.abs(st.s - s) < 34);
        this.add({
          x0: ax, z0: az, x1: cx, z1: cz, y0: e.ys[k], y1: e.ys[k + 1],
          flag: e.flags[k], urban: e.urban[k], edge: e.key,
          frontage: e.urban[k] > 0.3 && e.flags[k] === 0 && !nearEnd && !nearStop,
        });
      }
    }
    // Junction connectors near the tile.
    for (const node of rail.nodesNear(bx0 - JUNCTION_RADIUS, bz0 - JUNCTION_RADIUS, bx1 + JUNCTION_RADIUS, bz1 + JUNCTION_RADIUS)) {
      for (const c of junction(rail, node).connectors)
        for (let k = 0; k < c.n - 1; k++)
          this.add({ x0: c.xs[k], z0: c.zs[k], x1: c.xs[k + 1], z1: c.zs[k + 1], y0: c.ys[k], y1: c.ys[k + 1], flag: 0, urban: 0.5, edge: "j" + node.key, frontage: false });
    }
  }
  private add(seg: TrackSeg) {
    const id = this.segs.push(seg) - 1;
    const i0 = Math.floor(Math.min(seg.x0, seg.x1) / CELL), i1 = Math.floor(Math.max(seg.x0, seg.x1) / CELL);
    const j0 = Math.floor(Math.min(seg.z0, seg.z1) / CELL), j1 = Math.floor(Math.max(seg.z0, seg.z1) / CELL);
    for (let i = i0; i <= i1; i++)
      for (let j = j0; j <= j1; j++) {
        const key = i * 73856093 + j * 19349663;
        let list = this.grid.get(key);
        if (!list) this.grid.set(key, (list = []));
        list.push(id);
      }
  }
  /** Nearest track within `radius` (≤ 3 cells), or null. */
  nearest(x: number, z: number, radius: number, exceptEdge?: string): { d: number; seg: TrackSeg; y: number } | null {
    const r = Math.ceil(radius / CELL);
    const ci = Math.floor(x / CELL), cj = Math.floor(z / CELL);
    let best: { d: number; seg: TrackSeg; y: number } | null = null;
    for (let i = ci - r; i <= ci + r; i++)
      for (let j = cj - r; j <= cj + r; j++) {
        const list = this.grid.get(i * 73856093 + j * 19349663);
        if (!list) continue;
        for (const id of list) {
          const s = this.segs[id];
          if (exceptEdge && s.edge === exceptEdge) continue;
          const dx = s.x1 - s.x0, dz = s.z1 - s.z0;
          const l2 = dx * dx + dz * dz || 1;
          const t = Math.max(0, Math.min(1, ((x - s.x0) * dx + (z - s.z0) * dz) / l2));
          const d = Math.hypot(x - s.x0 - dx * t, z - s.z0 - dz * t);
          if (d < radius && (!best || d < best.d)) best = { d, seg: s, y: s.y0 + (s.y1 - s.y0) * t };
        }
      }
    return best;
  }
  /** Minimum clearance of a set of points (x,z pairs) from track. */
  clearance(pts: number[], radius: number, exceptEdge?: string): number {
    let m = radius;
    for (let k = 0; k < pts.length; k += 2) {
      const n = this.nearest(pts[k], pts[k + 1], radius, exceptEdge);
      if (n && n.d < m) m = n.d;
    }
    return m;
  }
}
