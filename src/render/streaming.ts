import { FAR_TILE, NEAR_TILE, type TileRequest } from "../world/tile";

export interface StreamBudget {
  nearRadius: number;
  midRadius: number;
  farRadius: number;
  shadows: boolean;
  /** Max milliseconds per frame spent turning finished tiles into meshes. */
  buildMs: number;
}
/**
 * The bounded active world: detailed 160 m tiles out to midRadius (full detail
 * inside nearRadius), 640 m silhouette tiles out to farRadius, skipping far
 * tiles that the detailed disc completely covers. Pure, so it can be tested.
 */
export function desiredTiles(fx: number, fz: number, budget: StreamBudget): Map<string, { req: TileRequest; d: number }> {
  const want = new Map<string, { req: TileRequest; d: number }>();
  const { nearRadius, midRadius, farRadius } = budget;
  const r = Math.ceil(midRadius / NEAR_TILE) + 1;
  const ci = Math.floor(fx / NEAR_TILE), cj = Math.floor(fz / NEAR_TILE);
  for (let i = ci - r; i <= ci + r; i++)
    for (let j = cj - r; j <= cj + r; j++) {
      const d = Math.hypot((i + 0.5) * NEAR_TILE - fx, (j + 0.5) * NEAR_TILE - fz);
      if (d > midRadius) continue;
      want.set(`n:${i}:${j}`, { req: { tx: i, tz: j, lod: d < nearRadius ? 0 : 1 }, d });
    }
  const rf = Math.ceil(farRadius / FAR_TILE) + 1;
  const fi = Math.floor(fx / FAR_TILE), fj = Math.floor(fz / FAR_TILE);
  for (let i = fi - rf; i <= fi + rf; i++)
    for (let j = fj - rf; j <= fj + rf; j++) {
      const nx = Math.max(i * FAR_TILE, Math.min(fx, (i + 1) * FAR_TILE)), nz = Math.max(j * FAR_TILE, Math.min(fz, (j + 1) * FAR_TILE));
      const d = Math.hypot(nx - fx, nz - fz);
      if (d > farRadius) continue;
      const corners = [[i, j], [i + 1, j], [i, j + 1], [i + 1, j + 1]].map(([a, b]) => Math.hypot(a * FAR_TILE - fx, b * FAR_TILE - fz));
      if (Math.max(...corners) < midRadius - 140) continue;
      want.set(`f:${i}:${j}`, { req: { tx: i, tz: j, lod: 2 }, d: d + 250 });
    }
  return want;
}
