import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_WORLD, sanitizeWorld } from "../src/world/config";
import { World } from "../src/world/world";
import { Rail } from "../src/world/rail";
import { emptySample, Journey } from "../src/sim/journey";
import { createTramState, stepTram, TRAMS, type DriveInput } from "../src/sim/tram";
import { DEFAULT_SETTINGS, sanitizeSave, sanitizeSettings } from "../src/engine/settings";

const rail = (seed: string) => new Rail(new World(sanitizeWorld({ ...DEFAULT_WORLD, seed })));
const auto: DriveInput = { mode: "auto", cruise: 70, limit: 80, throttle: 0, stopAtStations: true };

test("an extended autodrive journey stays continuous, keeps moving and visits many places", () => {
  const r = rail("amberline");
  const j = new Journey(r);
  const st = createTramState();
  const a = emptySample(), b = emptySample();
  j.sample(a);
  let maxJump = 0, maxTurn = 0;
  const places = new Set<string>();
  for (let i = 0; i < 60 * 60 * 90; i++) {
    const ev = stepTram(st, j, TRAMS.modern, auto, 1 / 60);
    if ("junction" in ev && ev.junction) places.add(ev.junction);
    j.sample(b);
    assert.ok(Number.isFinite(b.x) && Number.isFinite(b.y) && Number.isFinite(b.z));
    maxJump = Math.max(maxJump, Math.hypot(b.x - a.x, b.z - a.z));
    if (!("reversed" in ev)) maxTurn = Math.max(maxTurn, Math.acos(Math.min(1, a.dx * b.dx + a.dz * b.dz)));
    Object.assign(a, b);
  }
  assert.ok(st.distance > 25000, `travelled ${st.distance.toFixed(0)} m in 90 min`);
  assert.ok(maxJump < TRAMS.modern.maxSpeed / 60 + 0.05, `no teleports (${maxJump})`);
  assert.ok(places.size > 8, `visited ${places.size} junctions`);
});

test("autodrive never exceeds the comfortable curve speed or the tram's top speed", () => {
  const j = new Journey(rail("clementine"));
  const st = createTramState();
  for (let i = 0; i < 60 * 60 * 30; i++) {
    stepTram(st, j, TRAMS.articulated, { ...auto, stopAtStations: false }, 1 / 60);
    const k = j.curvatureAt(j.pos);
    assert.ok(st.speed <= TRAMS.articulated.maxSpeed + 1e-6);
    if (k > 1e-3) assert.ok(st.speed * st.speed * k < 1.6, `lateral ${(st.speed * st.speed * k).toFixed(2)} m/s²`);
  }
});

test("acceleration and braking are smooth (jerk-limited) and stopping is gentle", () => {
  const j = new Journey(rail("amberline"));
  const st = createTramState();
  let prevA = 0, maxJerk = 0;
  for (let i = 0; i < 60 * 40; i++) {
    stepTram(st, j, TRAMS.heritage, { ...auto, mode: "cruise", cruise: i < 60 * 25 ? 40 : 0 }, 1 / 60);
    maxJerk = Math.max(maxJerk, Math.abs(st.accel - prevA) * 60);
    prevA = st.accel;
  }
  assert.ok(maxJerk <= 1.6 + 1e-6, `jerk ${maxJerk}`);
  assert.ok(st.speed < 0.5, "comes to rest");
});

test("manual mode follows the throttle and stations make autodrive stop and dwell", () => {
  const j = new Journey(rail("amberline"));
  const st = createTramState();
  for (let i = 0; i < 60 * 10; i++) stepTram(st, j, TRAMS.village, { ...auto, mode: "manual", throttle: 1 }, 1 / 60);
  assert.ok(st.speed > 4);
  for (let i = 0; i < 60 * 15; i++) stepTram(st, j, TRAMS.village, { ...auto, mode: "manual", throttle: -1 }, 1 / 60);
  assert.equal(st.speed, 0);
  const j2 = new Journey(rail("amberline"));
  const s2 = createTramState();
  let stops = 0;
  for (let i = 0; i < 60 * 60 * 20; i++) {
    const ev = stepTram(s2, j2, TRAMS.modern, auto, 1 / 60);
    if ("arrived" in ev) stops++;
  }
  assert.ok(stops >= 3, `${stops} station stops`);
});

test("route choices are honoured and automatic choices are deterministic", () => {
  const run = (pick: number | null) => {
    const j = new Journey(rail("amberline"));
    const st = createTramState();
    const visited: string[] = [];
    for (let i = 0; i < 60 * 60 * 15 && visited.length < 4; i++) {
      if (pick !== null && j.leg.kind === "edge" && j.choice === null) {
        const up = j.upcoming();
        if (up && up.options.length > 1) j.choice = Math.min(pick, up.options.length - 1);
      }
      const ev = stepTram(st, j, TRAMS.modern, { ...auto, stopAtStations: false }, 1 / 60);
      if ("junction" in ev && ev.junction) visited.push(j.nextNode().name);
    }
    return visited.join(">");
  };
  assert.equal(run(null), run(null));
  assert.notEqual(run(0), run(5));
});

test("journeys save and restore to the same position", () => {
  const r = rail("amberline");
  const j = new Journey(r);
  const st = createTramState();
  for (let i = 0; i < 60 * 120; i++) stepTram(st, j, TRAMS.modern, auto, 1 / 60);
  while (j.leg.kind !== "edge") stepTram(st, j, TRAMS.modern, auto, 1 / 60);
  const save = j.save()!;
  const k = new Journey(r, save);
  const a = j.sample(emptySample()), b = k.sample(emptySample());
  assert.ok(Math.hypot(a.x - b.x, a.z - b.z) < 1e-6);
  const restored = new Journey(rail("amberline"), JSON.parse(JSON.stringify(save)));
  assert.ok(Math.hypot(restored.sample(emptySample()).x - a.x, restored.sample(emptySample()).z - a.z) < 1e-6);
});

test("long journeys keep memory bounded (caches have fixed limits)", () => {
  const r = rail("bounded");
  const j = new Journey(r);
  const st = createTramState();
  for (let i = 0; i < 60 * 60 * 60; i++) stepTram(st, j, TRAMS.articulated, { ...auto, stopAtStations: false }, 1 / 60);
  const caches = r as unknown as { edges: { size: number }; nodes: { size: number } };
  assert.ok(caches.edges.size <= 160 && caches.nodes.size <= 4096);
  assert.ok(st.distance > 40000);
});

test("many seeds produce a startable, connected network", () => {
  for (const seed of ["a", "b", "seaside", "mountain-pass", "lantern-5", "x".repeat(60)]) {
    const j = new Journey(rail(seed));
    const st = createTramState();
    for (let i = 0; i < 60 * 600; i++) stepTram(st, j, TRAMS.modern, { ...auto, stopAtStations: false }, 1 / 60);
    assert.ok(st.distance > 3000, `${seed}: ${st.distance}`);
  }
});

test("settings and saves are sanitised", () => {
  const s = sanitizeSettings({ cruise: 9999, quality: "bogus", fov: -4, mode: "manual", tram: "nope" });
  assert.equal(s.cruise, 90);
  assert.equal(s.quality, DEFAULT_SETTINGS.quality);
  assert.equal(s.fov, 30);
  assert.equal(s.mode, "manual");
  assert.equal(s.tram, DEFAULT_SETTINGS.tram);
  assert.equal(sanitizeSave({ version: 1 }), null);
  const save = sanitizeSave({ version: 2, world: { seed: "  hi  " }, journey: { a: "1,2", b: "2,2", dir: 3, pos: 5 }, distance: 10, elapsed: 3, hour: 30, favorites: [null], postcards: [] });
  assert.equal(save?.world.seed, "hi");
  assert.equal(save?.journey, null);
  assert.equal(save?.hour, 6);
});
