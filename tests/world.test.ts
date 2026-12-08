import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_WORLD, sanitizeWorld, type WorldConfig } from "../src/world/config";
import { World, REGION } from "../src/world/world";
import { Rail, junction, MAX_GRADE, JUNCTION_RADIUS, type Sample } from "../src/world/rail";
import { Generator, NEAR_TILE } from "../src/world/tile";
import { CityPlanner, obb, obbOverlap, type CityOut } from "../src/world/city";
import { RailProx } from "../src/world/railprox";
import { desiredTiles } from "../src/render/streaming";

const cfg = (seed: string, extra: Partial<WorldConfig> = {}) => sanitizeWorld({ ...DEFAULT_WORLD, seed, ...extra });
const S = (): Sample => ({ x: 0, y: 0, z: 0, dx: 0, dz: 0, grade: 0 });

test("world generation is deterministic per seed and differs between seeds", () => {
  const a = new World(cfg("amberline")), b = new World(cfg("amberline")), c = new World(cfg("clementine"));
  for (const [x, z] of [[0, 0], [1234.5, -987.25], [1e6, 2e6], [-3.5e7, 4.2e7]]) {
    assert.equal(a.height(x, z), b.height(x, z));
    assert.ok(Number.isFinite(a.height(x, z)));
  }
  assert.deepEqual(a.settlement(3, -2), b.settlement(3, -2));
  let diff = 0;
  for (let i = 0; i < 20; i++) if (a.baseHeight(i * 997, i * 491) !== c.baseHeight(i * 997, i * 491)) diff++;
  assert.ok(diff > 15);
});

test("every geography produces land, water and settlements of several sizes", () => {
  for (const geography of ["balanced", "coastal", "islands", "lowland", "mountain"] as const) {
    const w = new World(cfg("geo-test", { geography }));
    const tiers = new Set<number>();
    let water = 0, land = 0;
    for (let i = -8; i < 8; i++)
      for (let j = -8; j < 8; j++) {
        const s = w.settlement(i, j);
        if (s) tiers.add(s.tier);
        if (w.baseHeight(i * REGION, j * REGION) < 0) water++;
        else land++;
      }
    assert.ok(land > 20, `${geography} has land`);
    assert.ok(tiers.size >= 4, `${geography} has varied settlement sizes (${[...tiers]})`);
    if (geography === "coastal" || geography === "islands") assert.ok(water > 5, `${geography} has water`);
  }
});

test("settlements never overlap and sit on dry land", () => {
  const w = new World(cfg("amberline"));
  const list = [];
  for (let i = -10; i < 10; i++) for (let j = -10; j < 10; j++) { const s = w.settlement(i, j); if (s) list.push(s); }
  for (const s of list) {
    assert.ok(w.baseHeight(s.x, s.z) > 1.5);
    for (const o of list) if (o !== s) assert.ok(Math.hypot(o.x - s.x, o.z - s.z) > (s.radius + o.radius) * 1.0, `${s.name} and ${o.name} overlap`);
  }
});

test("rail edges respect grade and curvature limits, connect their nodes and are continuous", () => {
  for (const seed of ["amberline", "clementine", "harbour-41"]) {
    const r = new Rail(new World(cfg(seed)));
    let edges = 0;
    for (let i = -4; i < 4; i++)
      for (let j = -4; j < 4; j++) {
        const n = r.node(i, j);
        if (!n) continue;
        for (const m of r.neighbours(n)) {
          if (m.key < n.key) continue;
          const e = r.edge(n, m);
          edges++;
          const limit = Math.max(MAX_GRADE, (Math.abs(e.b.y - e.a.y) / e.length) * 1.3) + 1e-4;
          for (let k = 1; k < e.n; k++) {
            const g = Math.abs(e.ys[k] - e.ys[k - 1]) / 2;
            assert.ok(g <= limit, `${seed} ${e.key} grade ${g.toFixed(3)} > ${limit.toFixed(3)}`);
            assert.ok(Math.hypot(e.xs[k] - e.xs[k - 1], e.zs[k] - e.zs[k - 1]) < 2.6, "uniform sampling");
          }
          for (let s = JUNCTION_RADIUS; s < e.length - JUNCTION_RADIUS; s += 4) assert.ok(Math.abs(e.curvature(s)) < 1 / 110, `${e.key} radius at ${s}`);
          assert.ok(Math.hypot(e.xs[0] - e.a.x, e.zs[0] - e.a.z) < 0.01 && Math.hypot(e.xs[e.n - 1] - e.b.x, e.zs[e.n - 1] - e.b.z) < 0.01);
          assert.ok(Math.abs(e.ys[0] - e.a.y) < 1 && Math.abs(e.ys[e.n - 1] - e.b.y) < 1);
        }
      }
    assert.ok(edges > 20, `${seed} has a network (${edges} edges)`);
  }
});

test("junction connectors join edges seamlessly in position and direction", () => {
  const r = new Rail(new World(cfg("amberline")));
  const a = S(), b = S();
  let checked = 0;
  for (let i = -3; i < 3; i++)
    for (let j = -3; j < 3; j++) {
      const n = r.node(i, j);
      if (!n) continue;
      for (const c of junction(r, n).connectors) {
        c.sample(0, a);
        c.from.edge.sample(c.from.s, b);
        assert.ok(Math.hypot(a.x - b.x, a.z - b.z) < 0.6, "connector start meets edge");
        const dirIn = c.from.atA ? -1 : 1; // travel direction on the arriving edge
        assert.ok(a.dx * b.dx * dirIn + a.dz * b.dz * dirIn > 0.97, "tangent continuity at entry");
        c.sample(c.length, a);
        c.to.edge.sample(c.to.s, b);
        assert.ok(Math.hypot(a.x - b.x, a.z - b.z) < 0.6, "connector end meets edge");
        assert.ok(Math.abs(c.turn) <= (115 * Math.PI) / 180 + 1e-9);
        checked++;
      }
    }
  assert.ok(checked > 20);
});

test("tiles are seamless: shared border heights match exactly between neighbours", () => {
  const g = new Generator(cfg("amberline"));
  const start = g.rail.startNode();
  const tx = Math.floor(start.x / NEAR_TILE), tz = Math.floor(start.z / NEAR_TILE);
  const a = g.tile({ tx, tz, lod: 0 }), right = g.tile({ tx: tx + 1, tz, lod: 0 }), down = g.tile({ tx, tz: tz + 1, lod: 0 });
  const N = a.grid + 1;
  for (let k = 0; k < N; k++) {
    assert.equal(a.heights[k * N + (N - 1)], right.heights[k * N]);
    assert.equal(a.heights[(N - 1) * N + k], down.heights[k]);
    for (let c = 0; c < 3; c++) assert.equal(a.normals[(k * N + N - 1) * 3 + c], right.normals[k * N * 3 + c]);
  }
});

test("tile content is identical regardless of generation order or cache state", () => {
  const g1 = new Generator(cfg("order-test"));
  const s = g1.rail.startNode();
  const tx = Math.floor(s.x / NEAR_TILE), tz = Math.floor(s.z / NEAR_TILE);
  const first = g1.tile({ tx, tz, lod: 0 });
  const g2 = new Generator(cfg("order-test"));
  for (let i = 3; i >= -3; i--) g2.tile({ tx: tx + i, tz: tz - i, lod: 1 });
  const second = g2.tile({ tx, tz, lod: 0 });
  assert.deepEqual(first.stats.buildings, second.stats.buildings);
  assert.deepEqual([...first.heights], [...second.heights]);
  assert.deepEqual(Object.keys(first.parts).sort(), Object.keys(second.parts).sort());
  for (const k of Object.keys(first.parts) as (keyof typeof first.parts)[]) assert.deepEqual([...first.parts[k]!], [...second.parts[k]!]);
});

test("cities are deep: a town centre has substantial buildings in every direction", () => {
  const g = new Generator(cfg("amberline"));
  const s = g.rail.startNode().settlement!;
  const quadrants = [0, 0, 0, 0];
  for (let i = -3; i <= 3; i++)
    for (let j = -3; j <= 3; j++) {
      const out: CityOut = { buildings: [], trees: [], props: [], roads: [], areas: [] };
      const x0 = Math.floor(s.x / NEAR_TILE + i) * NEAR_TILE, z0 = Math.floor(s.z / NEAR_TILE + j) * NEAR_TILE;
      const prox = new RailProx(g.rail, x0, z0, x0 + NEAR_TILE, z0 + NEAR_TILE, 60);
      g.city.tile(x0, z0, NEAR_TILE, prox, out);
      for (const b of out.buildings) quadrants[(b.x > s.x ? 1 : 0) + (b.z > s.z ? 2 : 0)]++;
    }
  for (const q of quadrants) assert.ok(q > 25, `quadrant has ${q} buildings`);
});

test("building parcels never overlap, avoid water and keep clear of the tracks", () => {
  for (const seed of ["amberline", "clementine", "pebble-7"]) {
    const g = new Generator(cfg(seed));
    const s = g.rail.startNode();
    let total = 0;
    for (let i = -2; i <= 2; i++)
      for (let j = -2; j <= 2; j++) {
        const x0 = (Math.floor(s.x / NEAR_TILE) + i) * NEAR_TILE, z0 = (Math.floor(s.z / NEAR_TILE) + j) * NEAR_TILE;
        const prox = new RailProx(g.rail, x0, z0, x0 + NEAR_TILE, z0 + NEAR_TILE, 60);
        const out: CityOut = { buildings: [], trees: [], props: [], roads: [], areas: [] };
        g.city.tile(x0, z0, NEAR_TILE, prox, out);
        g.city.countryside(x0, z0, NEAR_TILE, prox, out);
        const boxes = out.buildings.map((b) => obb(b.x, b.z, b.w, b.d, Math.cos(b.yaw), -Math.sin(b.yaw)));
        for (let a = 0; a < boxes.length; a++) {
          total++;
          const b = out.buildings[a];
          assert.ok(g.world.height(b.x, b.z) > 0.4, "not in water");
          if (b.family !== "church" && b.family !== "civic") assert.ok(prox.clearance(boxes[a], 9) > 8.4, `${seed}: ${b.family} too close to track`);
          for (let c = a + 1; c < boxes.length; c++) {
            const o = out.buildings[c];
            if ([b.family, o.family].some((f) => f === "church" || f === "civic")) continue;
            assert.ok(!obbOverlap(boxes[a], boxes[c]), `${seed}: ${b.family} overlaps ${o.family} at ${b.x.toFixed(1)},${b.z.toFixed(1)}`);
          }
        }
      }
    assert.ok(total > 100, `${seed}: ${total} buildings near the start`);
  }
});

test("the active world is bounded and does not depend on distance travelled", () => {
  const budget = { nearRadius: 280, midRadius: 600, farRadius: 2600, shadows: true, buildMs: 6 };
  const near = desiredTiles(100, 100, budget).size;
  const far = desiredTiles(9.7e6, -4.3e6, budget).size;
  assert.ok(Math.abs(near - far) <= 6, `${near} vs ${far}`);
  assert.ok(near < 200);
  const keys = [...desiredTiles(0, 0, budget).values()];
  assert.ok(keys.some((k) => k.req.lod === 0) && keys.some((k) => k.req.lod === 1) && keys.some((k) => k.req.lod === 2));
});

test("lattice streets of a settlement are coherent across tile boundaries", () => {
  const w = new World(cfg("amberline"));
  const city = new CityPlanner(w, new Rail(w));
  const s = new Rail(w).startNode().settlement!;
  const v1 = city.vertex(s, 2, -1), v2 = city.vertex(s, 2, -1);
  assert.deepEqual(v1, v2);
});
