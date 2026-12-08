import * as THREE from "three";
import type { LiveTile } from "./tiles";

/**
 * Lightweight, bounded ambient life around the player: pedestrians on
 * sidewalks, cars and buses on streets (lane following, signals, queuing),
 * passengers at stops, birds and boats. Everything is local; nothing outside
 * the detailed tiles is simulated.
 */
interface Seg { x0: number; z0: number; x1: number; z1: number; y: number; len: number; w: number }
interface Walker { seg: number; t: number; dir: number; speed: number; phase: number; color: number; idle: number }
interface Car { seg: number; t: number; dir: number; speed: number; v: number; color: number; bus: boolean; wait: number }
interface Passenger { x: number; z: number; y: number; tx: number; tz: number; state: 0 | 1 | 2; t: number; color: number }
const CLOTHES = [0xc8574d, 0x4f7a8f, 0xe7c25d, 0x6f9c94, 0x8a7bb0, 0xf2ead8, 0x5a8a5f, 0xd98c5f, 0x3e4a62, 0xb85c7a];
const SKIN = [0xf1d1b5, 0xd9a983, 0xb07a55, 0x8a5a3c, 0xf5dcc6];
const CARS = [0xd9705a, 0x6f9c94, 0xe7c25d, 0xf2ead8, 0x4f7a8f, 0x8fae7a, 0xb0604e, 0x5b6f8a, 0xe2a3b5];
export class Ambient {
  readonly root = new THREE.Group();
  private walkSegs: Seg[] = [];
  private laneSegs: Seg[] = [];
  private walkers: Walker[] = [];
  private cars: Car[] = [];
  private passengers: Passenger[] = [];
  private ends = new Map<string, number[]>();
  private signature = "";
  private bodies: THREE.InstancedMesh;
  private heads: THREE.InstancedMesh;
  private carBodies: THREE.InstancedMesh;
  private carTops: THREE.InstancedMesh;
  private birds: THREE.InstancedMesh;
  private boats: THREE.InstancedMesh;
  private boatSpots: { x: number; z: number; yaw: number }[] = [];
  private boatAnchor = new THREE.Vector2(1e9, 1e9);
  private mats: THREE.Material[] = [];
  private geos: THREE.BufferGeometry[] = [];
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private e = new THREE.Euler();
  private p = new THREE.Vector3();
  private s = new THREE.Vector3();
  private c = new THREE.Color();
  population = 1;
  traffic = 1;
  stats = { walkers: 0, cars: 0 };
  constructor(private isWater: (x: number, z: number) => boolean) {
    const mk = (geo: THREE.BufferGeometry, n: number, shadow = false) => {
      const mat = new THREE.MeshLambertMaterial({ color: 0xffffff });
      this.mats.push(mat);
      this.geos.push(geo);
      const mesh = new THREE.InstancedMesh(geo, mat, n);
      mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(n * 3).fill(1), 3);
      mesh.count = 0;
      mesh.frustumCulled = false;
      mesh.castShadow = shadow;
      this.root.add(mesh);
      return mesh;
    };
    const body = new THREE.CapsuleGeometry(0.22, 0.95, 3, 8);
    body.translate(0, 0.72, 0);
    const head = new THREE.SphereGeometry(0.15, 8, 6);
    head.translate(0, 1.55, 0);
    this.bodies = mk(body, 700, true);
    this.heads = mk(head, 700);
    const cb = new THREE.BoxGeometry(1, 1, 1);
    cb.translate(0, 0.5, 0);
    const ct = new THREE.BoxGeometry(1, 1, 1);
    ct.translate(0, 0.5, 0);
    this.carBodies = mk(cb, 260, true);
    this.carTops = mk(ct, 260);
    const bird = new THREE.BufferGeometry();
    bird.setAttribute("position", new THREE.Float32BufferAttribute([0, 0, 0.3, -0.9, 0.15, -0.1, 0, 0, -0.2, 0, 0, 0.3, 0, 0, -0.2, 0.9, 0.15, -0.1], 3));
    bird.computeVertexNormals();
    this.birds = mk(bird, 40);
    (this.birds.material as THREE.MeshLambertMaterial).side = THREE.DoubleSide;
    const boat = new THREE.BoxGeometry(2.2, 0.9, 6);
    boat.translate(0, 0.2, 0);
    this.boats = mk(boat, 16, true);
  }
  /** Rebuild path networks when the set of detailed tiles changes. */
  sync(tiles: Iterable<LiveTile>) {
    const near = [...tiles].filter((t) => t.lod === 0);
    const sig = near.map((t) => t.key).sort().join(",");
    if (sig === this.signature) return;
    this.signature = sig;
    const oldWalk = this.walkSegs, oldLane = this.laneSegs;
    this.walkSegs = [];
    this.laneSegs = [];
    for (const t of near) {
      const w = t.data.walks, l = t.data.lanes;
      for (let i = 0; i < w.length; i += 5) {
        const x0 = w[i] + t.data.x0, z0 = w[i + 1] + t.data.z0, x1 = w[i + 2] + t.data.x0, z1 = w[i + 3] + t.data.z0;
        const len = Math.hypot(x1 - x0, z1 - z0);
        if (len > 2) this.walkSegs.push({ x0, z0, x1, z1, y: w[i + 4], len, w: 0 });
      }
      for (let i = 0; i < l.length; i += 6) {
        const x0 = l[i] + t.data.x0, z0 = l[i + 1] + t.data.z0, x1 = l[i + 2] + t.data.x0, z1 = l[i + 3] + t.data.z0;
        const len = Math.hypot(x1 - x0, z1 - z0);
        if (len > 4) this.laneSegs.push({ x0, z0, x1, z1, y: l[i + 4], len, w: l[i + 5] });
      }
    }
    this.ends.clear();
    this.laneSegs.forEach((s, i) => {
      for (const [x, z] of [[s.x0, s.z0], [s.x1, s.z1]]) {
        const k = `${Math.round(x / 4)},${Math.round(z / 4)}`;
        const list = this.ends.get(k) ?? [];
        list.push(i);
        this.ends.set(k, list);
      }
    });
    // Re-seat agents whose segments disappeared; keep the rest moving smoothly.
    const remap = (old: Seg[], next: Seg[], seg: number) => {
      const o = old[seg];
      if (!o) return -1;
      return next.findIndex((n) => Math.abs(n.x0 - o.x0) < 0.01 && Math.abs(n.z0 - o.z0) < 0.01 && Math.abs(n.x1 - o.x1) < 0.01);
    };
    this.walkers = this.walkers.map((w) => ({ ...w, seg: remap(oldWalk, this.walkSegs, w.seg) })).filter((w) => w.seg >= 0);
    this.cars = this.cars.map((c) => ({ ...c, seg: remap(oldLane, this.laneSegs, c.seg) })).filter((c) => c.seg >= 0);
    const wantW = Math.min(700, Math.round(this.walkSegs.length * 0.9 * this.population));
    let h = this.walkers.length * 7919 + 1;
    const rnd = () => ((h = (h * 16807) % 2147483647) / 2147483647);
    while (this.walkers.length < wantW && this.walkSegs.length)
      this.walkers.push({ seg: Math.floor(rnd() * this.walkSegs.length), t: rnd(), dir: rnd() < 0.5 ? 1 : -1, speed: 1 + rnd() * 0.6, phase: rnd() * 6, color: Math.floor(rnd() * 1000), idle: 0 });
    const wantC = Math.min(260, Math.round(this.laneSegs.length * 0.45 * this.traffic));
    while (this.cars.length < wantC && this.laneSegs.length)
      this.cars.push({ seg: Math.floor(rnd() * this.laneSegs.length), t: rnd(), dir: rnd() < 0.5 ? 1 : -1, speed: 7 + rnd() * 5, v: 0, color: Math.floor(rnd() * 1000), bus: rnd() < 0.07, wait: 0 });
    this.walkers.length = Math.min(this.walkers.length, wantW);
    this.cars.length = Math.min(this.cars.length, wantC);
  }
  /** Passengers waiting at the platform ahead (render coords supplied by the game). */
  setPlatform(points: { x: number; y: number; z: number }[] | null) {
    if (!points) {
      this.passengers = this.passengers.filter((p) => p.state === 2);
      return;
    }
    if (this.passengers.some((p) => p.state === 0)) return;
    this.passengers = points.map((p, i) => ({ ...p, tx: p.x, tz: p.z, state: 0, t: 0, color: i * 97 + 13 }));
  }
  /** Doors open: waiting passengers walk to the door point and board; others alight. */
  board(door: { x: number; y: number; z: number }, away: { x: number; z: number }) {
    for (const p of this.passengers) if (p.state === 0) {
      p.state = 1;
      p.tx = door.x;
      p.tz = door.z;
    }
    if (!this.passengers.some((p) => p.state === 2))
      for (let k = 0; k < 3; k++)
        this.passengers.push({ x: door.x, y: door.y, z: door.z, tx: door.x + away.x * (6 + k * 2) + (k - 1) * 2, tz: door.z + away.z * (6 + k * 2), state: 2, t: 0, color: k * 211 + 5 });
  }
  update(dt: number, time: number, origin: THREE.Vector2, night: number, rain: number, focus: THREE.Vector3) {
    const busy = (1 - night * 0.7) * (1 - rain * 0.5);
    // Pedestrians
    let n = 0;
    for (const w of this.walkers) {
      const s = this.walkSegs[w.seg];
      if (!s) continue;
      if (w.idle > 0) w.idle -= dt;
      else w.t += (w.dir * w.speed * dt) / s.len;
      if (w.t > 1 || w.t < 0) {
        w.dir = -w.dir;
        w.t = Math.min(1, Math.max(0, w.t));
        if ((w.color + Math.floor(time)) % 5 === 0) w.idle = 2 + (w.color % 5);
      }
      if ((w.color % 100) / 100 > busy + 0.15) continue;
      const x = s.x0 + (s.x1 - s.x0) * w.t - origin.x, z = s.z0 + (s.z1 - s.z0) * w.t - origin.y;
      if (Math.abs(x - focus.x) > 260 || Math.abs(z - focus.z) > 260) continue;
      const yaw = Math.atan2((s.x1 - s.x0) * w.dir, (s.z1 - s.z0) * w.dir);
      const bob = w.idle > 0 ? 0 : Math.abs(Math.sin(time * 6 * w.speed + w.phase)) * 0.06;
      this.place(this.bodies, n, x, s.y + bob, z, yaw, 1, 0.9 + (w.color % 7) * 0.03, 1, CLOTHES[w.color % CLOTHES.length]);
      this.place(this.heads, n, x, s.y + bob + (w.color % 7) * 0.03, z, yaw, 1, 1, 1, SKIN[w.color % SKIN.length]);
      n++;
    }
    // Platform passengers
    for (const p of this.passengers) {
      p.t += dt;
      const dx = p.tx - p.x, dz = p.tz - p.z, d = Math.hypot(dx, dz);
      if (p.state !== 0 && d > 0.2) {
        p.x += (dx / d) * Math.min(d, 1.3 * dt);
        p.z += (dz / d) * Math.min(d, 1.3 * dt);
      }
      if (p.state === 1 && d < 0.3) continue; // boarded
      if (p.state === 2 && p.t > 12) continue;
      if (n >= 699) break;
      const yaw = d > 0.2 ? Math.atan2(dx, dz) : (p.color % 6);
      this.place(this.bodies, n, p.x, p.y, p.z, yaw, 1, 0.95, 1, CLOTHES[p.color % CLOTHES.length]);
      this.place(this.heads, n, p.x, p.y, p.z, yaw, 1, 1, 1, SKIN[p.color % SKIN.length]);
      n++;
    }
    this.passengers = this.passengers.filter((p) => !(p.state === 1 && Math.hypot(p.tx - p.x, p.tz - p.z) < 0.3) && !(p.state === 2 && p.t > 12));
    this.bodies.count = this.heads.count = n;
    this.stats.walkers = n;
    this.bodies.instanceMatrix.needsUpdate = this.heads.instanceMatrix.needsUpdate = true;
    this.bodies.instanceColor!.needsUpdate = this.heads.instanceColor!.needsUpdate = true;
    // Traffic: lane following, simple signals and queuing.
    const occupancy = new Map<number, number[]>();
    this.cars.forEach((c, i) => {
      const list = occupancy.get(c.seg) ?? [];
      list.push(i);
      occupancy.set(c.seg, list);
    });
    let m = 0;
    for (const c of this.cars) {
      const s = this.laneSegs[c.seg];
      if (!s) continue;
      const len = c.bus ? 9 : 4.2;
      // Car ahead on same lane & direction?
      let gap = Infinity;
      for (const j of occupancy.get(c.seg) ?? []) {
        const o = this.cars[j];
        if (o === c || o.dir !== c.dir) continue;
        const d = (o.t - c.t) * c.dir * s.len;
        if (d > 0 && d < gap) gap = d;
      }
      // Signal at the lane end: alternate by orientation.
      const endT = c.dir > 0 ? 1 : 0;
      const toEnd = Math.abs(endT - c.t) * s.len;
      const ex = c.dir > 0 ? s.x1 : s.x0, ez = c.dir > 0 ? s.z1 : s.z0;
      const node = this.ends.get(`${Math.round(ex / 4)},${Math.round(ez / 4)}`);
      const ang = Math.abs(Math.atan2(s.z1 - s.z0, s.x1 - s.x0)) % Math.PI;
      const axis = ang > Math.PI / 4 && ang < (3 * Math.PI) / 4 ? 1 : 0;
      const phase = Math.floor((time + (Math.round(ex) & 15)) / 14) % 2;
      const red = !!node && node.length >= 3 && phase !== axis;
      let target = c.speed * (0.6 + 0.4 * busy);
      if (gap < 14) target = Math.min(target, Math.max(0, (gap - len - 2) * 0.8));
      if (red && toEnd < 14) target = Math.min(target, Math.max(0, (toEnd - 4) * 0.7));
      c.v += Math.max(-6 * dt, Math.min(2.5 * dt, target - c.v));
      c.t += (c.dir * c.v * dt) / s.len;
      if (c.t > 1 || c.t < 0) {
        // Continue onto another lane meeting this end (deterministic), else turn round.
        const options = (node ?? []).filter((k) => k !== c.seg);
        if (options.length) {
          const next = options[(c.color + Math.floor(time / 30)) % options.length];
          const ns = this.laneSegs[next];
          const startAt0 = Math.hypot(ns.x0 - ex, ns.z0 - ez) < Math.hypot(ns.x1 - ex, ns.z1 - ez);
          c.seg = next;
          c.dir = startAt0 ? 1 : -1;
          c.t = startAt0 ? 0 : 1;
        } else {
          c.dir = -c.dir;
          c.t = Math.min(1, Math.max(0, c.t));
        }
      }
      const s2 = this.laneSegs[c.seg];
      const off = s2.w * 0.24 * c.dir;
      const ux = (s2.x1 - s2.x0) / s2.len, uz = (s2.z1 - s2.z0) / s2.len;
      const x = s2.x0 + (s2.x1 - s2.x0) * c.t - uz * off - origin.x, z = s2.z0 + (s2.z1 - s2.z0) * c.t + ux * off - origin.y;
      if (Math.abs(x - focus.x) > 300 || Math.abs(z - focus.z) > 300) continue;
      const yaw = Math.atan2(ux * c.dir, uz * c.dir);
      const col = c.bus ? 0x3f7f78 : CARS[c.color % CARS.length];
      this.place(this.carBodies, m, x, s2.y + 0.25, z, yaw, c.bus ? 2.5 : 1.75, c.bus ? 2.6 : 0.8, len, col);
      this.place(this.carTops, m, x, s2.y + (c.bus ? 2.85 : 1.05), z, yaw, c.bus ? 2.4 : 1.5, c.bus ? 0.2 : 0.62, c.bus ? len - 0.4 : 2.2, c.bus ? 0xf2ead8 : 0x55636b);
      m++;
    }
    this.carBodies.count = this.carTops.count = m;
    this.stats.cars = m;
    this.carBodies.instanceMatrix.needsUpdate = this.carTops.instanceMatrix.needsUpdate = true;
    this.carBodies.instanceColor!.needsUpdate = this.carTops.instanceColor!.needsUpdate = true;
    // Birds wheel overhead in daylight.
    let b = 0;
    if (night < 0.6 && rain < 0.5)
      for (let k = 0; k < 28; k++) {
        const flock = k < 14 ? 0 : 1;
        const a = time * (0.12 + flock * 0.05) + k * 0.23 + flock * 3;
        const r = 45 + (k % 5) * 7 + flock * 30;
        const x = focus.x + Math.cos(a) * r + Math.sin(time * 0.05 + flock) * 60, z = focus.z + Math.sin(a) * r;
        const y = focus.y + 32 + flock * 18 + Math.sin(time + k) * 2;
        const flap = 0.4 + Math.abs(Math.sin(time * 9 + k)) * 0.8;
        this.place(this.birds, b++, x, y, z, a + Math.PI, 0.6, flap, 0.6, 0x3e4a48);
      }
    this.birds.count = b;
    this.birds.instanceMatrix.needsUpdate = true;
    this.birds.instanceColor!.needsUpdate = true;
    // Boats bob gently on nearby open water.
    const wx = focus.x + origin.x, wz = focus.z + origin.y;
    if (Math.hypot(wx - this.boatAnchor.x, wz - this.boatAnchor.y) > 150) {
      this.boatAnchor.set(wx, wz);
      this.boatSpots = [];
      for (let k = 0; k < 40 && this.boatSpots.length < 16; k++) {
        const gx = Math.round(wx / 60) * 60 + ((k * 7) % 13 - 6) * 60, gz = Math.round(wz / 60) * 60 + ((k * 11) % 13 - 6) * 60;
        if (this.isWater(gx, gz) && this.isWater(gx + 8, gz) && this.isWater(gx, gz + 8)) this.boatSpots.push({ x: gx, z: gz, yaw: (gx * 0.013 + gz * 0.007) % 6.28 });
      }
    }
    let bt = 0;
    for (const s of this.boatSpots) {
      const drift = Math.sin(time * 0.05 + s.x) * 6;
      this.place(this.boats, bt++, s.x - origin.x + drift, Math.sin(time * 1.2 + s.z) * 0.12, s.z - origin.y, s.yaw + Math.sin(time * 0.3 + s.x) * 0.05, 1, 1, 1, CARS[Math.abs(Math.round(s.x)) % CARS.length]);
    }
    this.boats.count = bt;
    this.boats.instanceMatrix.needsUpdate = true;
    this.boats.instanceColor!.needsUpdate = true;
  }
  private place(mesh: THREE.InstancedMesh, i: number, x: number, y: number, z: number, yaw: number, sx: number, sy: number, sz: number, col: number) {
    this.e.set(0, yaw, 0);
    this.q.setFromEuler(this.e);
    this.p.set(x, y, z);
    this.s.set(sx, sy, sz);
    this.m.compose(this.p, this.q, this.s);
    mesh.setMatrixAt(i, this.m);
    mesh.setColorAt(i, this.c.setHex(col));
  }
  dispose() {
    this.mats.forEach((m) => m.dispose());
    this.geos.forEach((g) => g.dispose());
    this.root.removeFromParent();
  }
}
