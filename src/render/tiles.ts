import * as THREE from "three";
import type { WorldConfig } from "../world/config";
import { FAR_TILE, Generator, NEAR_TILE, tileKey, type TileData, type TileRequest } from "../world/tile";
import type { PartKey } from "../world/architecture";
import { globals, patchCommon, type PartLibrary } from "./parts";

export interface StreamBudget {
  nearRadius: number;
  midRadius: number;
  farRadius: number;
  shadows: boolean;
  /** Max milliseconds per frame spent turning finished tiles into meshes. */
  buildMs: number;
}
export interface LiveTile {
  key: string;
  data: TileData;
  group: THREE.Group;
  lod: number;
}

/**
 * Streams tiles around the player: decides what is needed (with prediction
 * along the direction of travel), farms generation out to web workers, turns
 * results into meshes within a per-frame time budget, and disposes tiles that
 * fall out of range. Memory is bounded by the radii, not by distance travelled.
 */
export class TileManager {
  readonly root = new THREE.Group();
  readonly live = new Map<string, LiveTile>();
  private requested = new Map<string, number>();
  private ready: TileData[] = [];
  private workers: Worker[] = [];
  private nextWorker = 0;
  private gen = 0;
  private fallback: Generator | null = null;
  private terrainNear: THREE.Material;
  private terrainFar: THREE.Material;
  private detailNear: THREE.Material;
  private detailFar: THREE.Material;
  private idCounter = 0;
  private maxInFlight: number;
  origin = new THREE.Vector2();
  stats = { generated: 0, built: 0, disposed: 0, genMs: 0, buildMs: 0 };
  constructor(private parts: PartLibrary, config: WorldConfig, public budget: StreamBudget) {
    this.terrainNear = terrainMaterial(false);
    this.terrainFar = terrainMaterial(true);
    this.detailNear = detailMaterial(false);
    this.detailFar = detailMaterial(true);
    const n = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 4) - 1));
    try {
      for (let i = 0; i < n; i++) {
        const w = new Worker(new URL("./tileWorker.ts", import.meta.url), { type: "module" });
        w.onmessage = this.onMessage;
        w.postMessage({ type: "init", config });
        this.workers.push(w);
      }
    } catch {
      this.workers = [];
      this.fallback = new Generator(config);
    }
    this.maxInFlight = Math.max(2, this.workers.length * 2);
  }
  private onMessage = (e: MessageEvent) => {
    const m = e.data;
    if (m.gen !== this.gen) return;
    if (m.type === "tile") {
      this.ready.push(m.data as TileData);
      this.stats.genMs = this.stats.genMs * 0.9 + (m.data as TileData).stats.ms * 0.1;
    } else if (m.type === "error") {
      console.warn("Tile generation failed", m.message);
    }
  };
  /** Needed tiles for a focus point, nearest first. */
  desired(fx: number, fz: number): Map<string, { req: TileRequest; d: number }> {
    const want = new Map<string, { req: TileRequest; d: number }>();
    const { nearRadius, midRadius, farRadius } = this.budget;
    const r = Math.ceil(midRadius / NEAR_TILE) + 1;
    const ci = Math.floor(fx / NEAR_TILE), cj = Math.floor(fz / NEAR_TILE);
    for (let i = ci - r; i <= ci + r; i++)
      for (let j = cj - r; j <= cj + r; j++) {
        const d = Math.hypot((i + 0.5) * NEAR_TILE - fx, (j + 0.5) * NEAR_TILE - fz);
        if (d > midRadius) continue;
        const lod = d < nearRadius ? 0 : 1;
        const req = { tx: i, tz: j, lod };
        want.set(`n:${i}:${j}`, { req, d });
      }
    const rf = Math.ceil(farRadius / FAR_TILE) + 1;
    const fi = Math.floor(fx / FAR_TILE), fj = Math.floor(fz / FAR_TILE);
    for (let i = fi - rf; i <= fi + rf; i++)
      for (let j = fj - rf; j <= fj + rf; j++) {
        // distance from focus to nearest point of the far tile
        const nx = Math.max(i * FAR_TILE, Math.min(fx, (i + 1) * FAR_TILE)), nz = Math.max(j * FAR_TILE, Math.min(fz, (j + 1) * FAR_TILE));
        const d = Math.hypot(nx - fx, nz - fz);
        if (d > farRadius) continue;
        // Entirely inside the detailed disc? then it would be fully cut away.
        const corners = [[i, j], [i + 1, j], [i, j + 1], [i + 1, j + 1]].map(([a, b]) => Math.hypot(a * FAR_TILE - fx, b * FAR_TILE - fz));
        if (Math.max(...corners) < midRadius - 140) continue;
        want.set(`f:${i}:${j}`, { req: { tx: i, tz: j, lod: 2 }, d: d + 250 });
      }
    return want;
  }
  /** Per-frame update. fx/fz is the (predicted) focus in world metres. Returns true when the immediate area is ready. */
  update(fx: number, fz: number, px: number, pz: number) {
    const want = this.desired(fx, fz);
    // Request missing tiles, nearest first.
    const missing = [...want.entries()]
      .filter(([slot, w]) => {
        const live = this.live.get(slot);
        return (!live || live.lod !== w.req.lod) && !this.requested.has(tileKey(w.req.lod, w.req.tx, w.req.tz));
      })
      .sort((a, b) => a[1].d - b[1].d);
    for (const [, w] of missing) {
      if (this.requested.size >= this.maxInFlight) break;
      this.request(w.req);
    }
    // Build finished tiles within the frame budget.
    const t0 = performance.now();
    this.ready.sort((a, b) => this.prio(a, fx, fz) - this.prio(b, fx, fz));
    while (this.ready.length && performance.now() - t0 < this.budget.buildMs) {
      const data = this.ready.shift()!;
      this.requested.delete(data.key);
      const slot = (data.lod === 2 ? "f:" : "n:") + data.tx + ":" + data.tz;
      const w = want.get(slot);
      if (!w || w.req.lod !== data.lod) continue; // no longer wanted
      const old = this.live.get(slot);
      const tile = this.build(data);
      this.live.set(slot, tile);
      if (old) this.disposeTile(old);
    }
    // Drop tiles out of range (with hysteresis).
    for (const [slot, tile] of this.live) {
      if (want.has(slot)) continue;
      const size = tile.data.size;
      const cx = tile.data.x0 + size / 2, cz = tile.data.z0 + size / 2;
      const d = Math.hypot(cx - fx, cz - fz);
      const lim = (tile.lod === 2 ? this.budget.farRadius + FAR_TILE : this.budget.midRadius + NEAR_TILE * 0.7);
      if (d > lim || (tile.lod === 2 && d < this.budget.midRadius)) {
        this.disposeTile(tile);
        this.live.delete(slot);
      }
    }
    globals.uCut.value = Math.max(0, this.budget.midRadius - 150);
    globals.uCenter.value.set(fx - this.origin.x, fz - this.origin.y);
    void px;
    void pz;
    return this.readyAround(px, pz, 200);
  }
  private prio(t: TileData, fx: number, fz: number) {
    return Math.hypot(t.x0 + t.size / 2 - fx, t.z0 + t.size / 2 - fz) + (t.lod === 2 ? 400 : 0);
  }
  readyAround(x: number, z: number, r: number) {
    const ci = Math.floor(x / NEAR_TILE), cj = Math.floor(z / NEAR_TILE);
    const k = Math.ceil(r / NEAR_TILE);
    for (let i = ci - k; i <= ci + k; i++)
      for (let j = cj - k; j <= cj + k; j++) {
        if (Math.hypot((i + 0.5) * NEAR_TILE - x, (j + 0.5) * NEAR_TILE - z) > r) continue;
        if (!this.live.has(`n:${i}:${j}`)) return false;
      }
    return true;
  }
  private request(req: TileRequest) {
    const key = tileKey(req.lod, req.tx, req.tz);
    this.requested.set(key, performance.now());
    const id = ++this.idCounter;
    if (this.workers.length) {
      this.workers[this.nextWorker++ % this.workers.length].postMessage({ type: "tile", id, gen: this.gen, req });
    } else {
      const g = this.gen;
      setTimeout(() => {
        if (g !== this.gen || !this.fallback) return;
        this.ready.push(this.fallback.tile(req));
      }, 0);
    }
  }
  /** Re-anchor all tiles to a new floating origin. */
  rebase(ox: number, oz: number) {
    this.origin.set(ox, oz);
    for (const t of this.live.values()) t.group.position.set(t.data.x0 - ox, 0, t.data.z0 - oz);
  }
  private build(data: TileData): LiveTile {
    const t0 = performance.now();
    const far = data.lod === 2;
    const group = new THREE.Group();
    group.position.set(data.x0 - this.origin.x, 0, data.z0 - this.origin.y);
    group.name = data.key;
    // Terrain
    const N = data.grid + 1, step = data.size / data.grid;
    const pos = new Float32Array(N * N * 3);
    for (let j = 0; j < N; j++)
      for (let i = 0; i < N; i++) {
        const o = (j * N + i) * 3;
        pos[o] = i * step;
        pos[o + 1] = data.heights[j * N + i] - (far ? 1.6 : 0);
        pos[o + 2] = j * step;
      }
    const idx: number[] = [];
    for (let j = 0; j < data.grid; j++)
      for (let i = 0; i < data.grid; i++) {
        const a = j * N + i, b = a + 1, c = a + N, d = c + 1;
        // alternate diagonals for a less regular look
        if ((i + j) & 1) idx.push(a, c, b, b, c, d);
        else idx.push(a, c, d, a, d, b);
      }
    const tg = new THREE.BufferGeometry();
    tg.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    tg.setAttribute("normal", new THREE.BufferAttribute(data.normals, 3));
    tg.setAttribute("color", new THREE.BufferAttribute(data.colors, 3));
    tg.setIndex(idx);
    tg.computeBoundingSphere();
    const terrain = new THREE.Mesh(tg, far ? this.terrainFar : this.terrainNear);
    terrain.receiveShadow = this.budget.shadows && !far;
    terrain.userData.owned = true;
    group.add(terrain);
    if (data.detailPos.length) {
      const dg = new THREE.BufferGeometry();
      dg.setAttribute("position", new THREE.BufferAttribute(data.detailPos, 3));
      dg.setAttribute("color", new THREE.BufferAttribute(data.detailCol, 3));
      dg.computeVertexNormals();
      dg.computeBoundingSphere();
      const details = new THREE.Mesh(dg, far ? this.detailFar : this.detailNear);
      details.receiveShadow = this.budget.shadows && !far;
      details.userData.owned = true;
      group.add(details);
    }
    for (const [key, arr] of Object.entries(data.parts) as [PartKey, Float32Array][]) {
      if (!arr || !arr.length) continue;
      const mesh = this.parts.mesh(key, arr, far, this.budget.shadows && data.lod === 0);
      mesh.userData.instanced = true;
      group.add(mesh);
    }
    this.root.add(group);
    this.stats.built++;
    this.stats.buildMs = this.stats.buildMs * 0.9 + (performance.now() - t0) * 0.1;
    return { key: data.key, data, group, lod: data.lod };
  }
  private disposeTile(t: LiveTile) {
    t.group.removeFromParent();
    t.group.traverse((o) => {
      if (o instanceof THREE.InstancedMesh) o.dispose();
      else if (o instanceof THREE.Mesh && o.userData.owned) o.geometry.dispose();
    });
    this.stats.disposed++;
  }
  /** Change world: discard everything and start again. */
  reset(config: WorldConfig) {
    this.gen++;
    for (const t of this.live.values()) this.disposeTile(t);
    this.live.clear();
    this.requested.clear();
    this.ready = [];
    for (const w of this.workers) w.postMessage({ type: "init", config });
    if (this.fallback) this.fallback = new Generator(config);
  }
  setShadows(on: boolean) {
    this.budget.shadows = on;
    for (const t of this.live.values())
      t.group.traverse((o) => {
        if (o instanceof THREE.Mesh) {
          o.receiveShadow = on && t.lod < 2;
          if (o instanceof THREE.InstancedMesh) o.castShadow = on && t.lod === 0;
        }
      });
  }
  instanceCount() {
    let n = 0;
    for (const t of this.live.values()) n += t.data.stats.instances;
    return n;
  }
  dispose() {
    for (const t of this.live.values()) this.disposeTile(t);
    this.live.clear();
    for (const w of this.workers) w.terminate();
    this.terrainNear.dispose();
    this.terrainFar.dispose();
    this.detailNear.dispose();
    this.detailFar.dispose();
  }
}

function terrainMaterial(far: boolean) {
  const m = new THREE.MeshLambertMaterial({ vertexColors: true });
  m.onBeforeCompile = (shader) => {
    patchCommon(shader, { far, instanced: false });
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <color_fragment>",
      `#include <color_fragment>
  vec3 c = diffuseColor.rgb;
  float n1 = sin(vWorldPos.x * 0.21 + sin(vWorldPos.z * 0.13) * 2.0) * sin(vWorldPos.z * 0.17 + sin(vWorldPos.x * 0.11) * 2.0);
  float n2 = sin(vWorldPos.x * 0.9 + vWorldPos.z * 0.7) * sin(vWorldPos.z * 1.1 - vWorldPos.x * 0.5);
  c *= 0.94 + 0.05 * n1 + 0.025 * n2;
  float grassy = smoothstep(0.05, 0.25, c.g - c.b) * smoothstep(0.7, 0.9, vWorldNormal.y);
  c = mix(c, c * vec3(1.18, 0.98, 0.72), uAutumn * grassy * 0.6);
  c = mix(c, vec3(0.94, 0.96, 0.99), uWinter * smoothstep(0.55, 0.85, vWorldNormal.y) * step(0.6, vWorldPos.y) * 0.92);
  c = mix(c, c * 0.78, uWet * 0.35);
  diffuseColor.rgb = c;`,
    );
  };
  m.customProgramCacheKey = () => `terrain:${far}`;
  return m;
}
function detailMaterial(far: boolean) {
  const m = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  m.onBeforeCompile = (shader) => {
    patchCommon(shader, { far, instanced: false });
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <color_fragment>",
      `#include <color_fragment>
  vec3 c = diffuseColor.rgb;
  c *= 0.95 + 0.05 * sin(vWorldPos.x * 1.3) * sin(vWorldPos.z * 1.7);
  c = mix(c, vec3(0.93, 0.95, 0.98), uWinter * 0.55 * smoothstep(0.6, 0.9, vWorldNormal.y));
  c = mix(c, c * 0.72, uWet * 0.5);
  diffuseColor.rgb = c;`,
    );
  };
  m.customProgramCacheKey = () => `detail:${far}`;
  return m;
}
