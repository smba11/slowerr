import { rng } from "./noise";
import type { BuildingSpec, PropSpec, TreeSpec } from "./city";

/**
 * Converts building / tree / prop specs into GPU instance records grouped by
 * part type. Every part is a shared unit mesh (see render/parts.ts) placed with
 * position, yaw, pitch and scale plus a colour — structural variety comes from
 * composing parts, not from unique meshes.
 */
export const STRIDE = 9; // x, y, z, yaw, pitch, sx, sy, sz, rgb
export type PartKey =
  | "box" | "gable" | "hip" | "pyramid" | "cyl" | "cone" | "ico" | "win" | "winLit" | "lamp"
  | "leaf" | "needle" | "bloom" | "trunk" | "water";
export class PartSink {
  readonly parts = new Map<PartKey, number[]>();
  add(key: PartKey, x: number, y: number, z: number, yaw: number, pitch: number, sx: number, sy: number, sz: number, color: number) {
    let a = this.parts.get(key);
    if (!a) this.parts.set(key, (a = []));
    a.push(x, y, z, yaw, pitch, sx, sy, sz, color);
  }
  count() {
    let n = 0;
    for (const a of this.parts.values()) n += a.length / STRIDE;
    return n;
  }
}
const shade = (c: number, f: number) => {
  const r = Math.min(255, Math.round(((c >> 16) & 255) * f)), g = Math.min(255, Math.round(((c >> 8) & 255) * f)), b = Math.min(255, Math.round((c & 255) * f));
  return (r << 16) | (g << 8) | b;
};
const mix = (a: number, b: number, t: number) => {
  const r = ((a >> 16) & 255) * (1 - t) + ((b >> 16) & 255) * t;
  const g = ((a >> 8) & 255) * (1 - t) + ((b >> 8) & 255) * t;
  const bl = (a & 255) * (1 - t) + (b & 255) * t;
  return (Math.round(r) << 16) | (Math.round(g) << 8) | Math.round(bl);
};
const STONE = 0xbfb3a0, WOOD = 0x6e4c3a, GLASS = 0x5d7282, DARK = 0x3e4a48, AWNINGS = [0xd9705a, 0x6f9c94, 0xe7c25d, 0x8a7bb0, 0x5a8a5f, 0xc8574d];
const FLOWERS = [0xe58fa0, 0xf2c65c, 0xb59ce0, 0xf08c6c, 0xffffff, 0xe85b6b];

/** lod 0: full detail, 1: massing + roof + windows on front, 2: massing + roof only. */
export function building(b: BuildingSpec, sink: PartSink, lod: number) {
  const r = rng(b.seed);
  const c = Math.cos(b.yaw), s = Math.sin(b.yaw);
  const P = (lx: number, lz: number): [number, number] => [b.x + lx * c + lz * s, b.z - lx * s + lz * c];
  const add = (key: PartKey, lx: number, y: number, lz: number, yaw: number, pitch: number, sx: number, sy: number, sz: number, col: number) => {
    const [x, z] = P(lx, lz);
    sink.add(key, x, y, z, b.yaw + yaw, pitch, sx, sy, sz, col);
  };
  const H = b.floors * b.floorH;
  const y0 = b.y + b.plinth;
  const { w, d } = b;
  // Foundation reaching down to the lowest ground point keeps hillside buildings grounded.
  add("box", 0, b.y - 0.4, 0, 0, 0, w + 0.3, b.plinth + 0.75, d + 0.3, STONE);
  if (b.family === "church" || b.family === "civic") return landmark(b, add, y0, H, lod);
  if (b.family === "market") {
    for (const lx of [-w / 2 + 0.4, 0, w / 2 - 0.4])
      for (const lz of [-d / 2 + 0.4, d / 2 - 0.4]) add("cyl", lx, y0, lz, 0, 0, 0.45, 4, 0.45, b.trim);
    add("box", 0, y0 + 4, 0, 0, 0, w + 0.4, 0.5, d + 0.4, b.trim);
    add("gable", 0, y0 + 4.5, 0, Math.PI / 2, 0, d + 1, 2.6, w + 1, b.roofColor);
    if (lod === 0) for (let k = 0; k < 4; k++) add("box", (k - 1.5) * (w / 4.5), y0, 0, 0, 0, 2, 1, 1.2, AWNINGS[k % AWNINGS.length]);
    return;
  }
  const modern = b.family === "modern";
  // Main body; townhouses get a slightly recessed upper storey cornice line.
  add("box", 0, y0, 0, 0, 0, w, H, d, b.wall);
  if (lod < 2 && !modern) {
    add("box", 0, y0 + b.floorH - 0.15, 0, 0, 0, w + 0.2, 0.25, d + 0.2, b.trim);
    add("box", 0, y0 + H - 0.25, 0, 0, 0, w + 0.35, 0.35, d + 0.35, b.trim);
  }
  // Roof
  let roofTop = y0 + H;
  const over = 0.45;
  switch (b.roof) {
    case "gable": {
      const rh = Math.min(w, d) * 0.42;
      add("gable", 0, y0 + H, 0, Math.PI / 2, 0, d + over * 2, rh, w + over * 2, b.roofColor);
      roofTop += rh;
      break;
    }
    case "gableSide":
    case "steep": {
      const rh = b.roof === "steep" ? w * 0.75 : Math.min(w, d) * 0.45;
      add("gable", 0, y0 + H, 0, 0, 0, w + over * 2, rh, d + over * 2, b.roofColor);
      roofTop += rh;
      if (lod === 0 && b.roof === "steep" && d > 8) {
        // Dormers on the long roof slopes.
        for (const side of [-1, 1]) {
          add("box", side * w * 0.18, y0 + H + rh * 0.18, d * 0.12 * 0, 0, 0, 1.4, 1.3, 1.6, b.wall);
          add("gable", side * w * 0.18, y0 + H + rh * 0.18 + 1.3, 0, 0, 0, 1.7, 0.8, 1.8, b.roofColor);
        }
      }
      break;
    }
    case "hip": {
      const rh = Math.min(w, d) * 0.38;
      add("hip", 0, y0 + H, 0, w >= d ? Math.PI / 2 : 0, 0, w >= d ? d + over * 2 : w + over * 2, rh, w >= d ? w + over * 2 : d + over * 2, b.roofColor);
      roofTop += rh;
      break;
    }
    case "mansard": {
      add("box", 0, y0 + H, 0, 0, 0, w - 0.6, 2.4, d - 0.6, shade(b.roofColor, 0.85));
      add("hip", 0, y0 + H + 2.4, 0, w >= d ? Math.PI / 2 : 0, 0, (w >= d ? d : w) - 0.4, 1.4, (w >= d ? w : d) - 0.4, b.roofColor);
      if (lod === 0)
        for (let k = 0; k < Math.floor(w / 3); k++) add("win", -w / 2 + 1.5 + k * 3, y0 + H + 0.8, d / 2 - 0.28, 0, -0.35, 0.9, 1.1, 1, GLASS);
      roofTop += 3.8;
      break;
    }
    case "flat": {
      if (lod < 2) {
        add("box", 0, y0 + H, d / 2 - 0.15, 0, 0, w, 0.7, 0.3, b.trim);
        add("box", 0, y0 + H, -d / 2 + 0.15, 0, 0, w, 0.7, 0.3, b.trim);
        add("box", w / 2 - 0.15, y0 + H, 0, 0, 0, 0.3, 0.7, d, b.trim);
        add("box", -w / 2 + 0.15, y0 + H, 0, 0, 0, 0.3, 0.7, d, b.trim);
      }
      if (lod === 0) {
        if (r() < 0.5) add("box", (r() - 0.5) * w * 0.4, y0 + H, (r() - 0.5) * d * 0.4, 0, 0, 2.4, 2.2, 2.4, shade(b.wall, 0.9));
        if (r() < 0.35) for (let k = 0; k < 3; k++) add("leaf", (r() - 0.5) * w * 0.6, y0 + H + 0.5, (r() - 0.5) * d * 0.6, 0, 0, 1.4, 1, 1.4, 0x7a9a5c);
        if (r() < 0.25) add("cyl", w * 0.25, y0 + H, -d * 0.2, 0, 0, 1.6, 2.6, 1.6, 0x8c8f8a);
      }
      break;
    }
  }
  if (lod === 2) return;
  // Chimneys
  if (lod === 0 && b.roof !== "flat" && (b.family === "cottage" || b.family === "townhouse" || b.family === "farmhouse" || b.family === "villa" || b.family === "hillside")) {
    const n = 1 + (r() < 0.4 ? 1 : 0);
    for (let k = 0; k < n; k++) add("box", (k ? -1 : 1) * w * 0.28, y0 + H, (r() - 0.5) * d * 0.3, 0, 0, 0.7, (roofTop - y0 - H) * 0.9 + 0.8, 0.7, shade(b.trim, 0.8));
  }
  // Façades: windows, shutters, window boxes, balconies, doors and shop fronts.
  const bays = Math.max(1, Math.floor(w / (modern ? 3.4 : 2.7)));
  const shutters = lod === 0 && ["townhouse", "cottage", "farmhouse", "hillside", "villa", "harbor", "hotel"].includes(b.family);
  const balconies = lod === 0 && ["apartment", "hotel", "modern"].includes(b.family);
  const winLitChance = 0.38;
  const groundStart = b.shop ? 1 : 0;
  const facade = (sideYaw: number, depthOff: number, along: number, nBays: number, isFront: boolean) => {
    const bp = along / nBays;
    for (let f = isFront ? groundStart : 0; f < b.floors; f++) {
      const wy = y0 + f * b.floorH + b.floorH * 0.28;
      if (modern) {
        add(r() < winLitChance ? "winLit" : "win", 0, wy, depthOff, sideYaw, 0, along * 0.9, b.floorH * 0.55, 1, GLASS);
        continue;
      }
      for (let k = 0; k < nBays; k++) {
        const lx = -along / 2 + bp * (k + 0.5);
        if (isFront && f === 0 && k === Math.floor(nBays / 2) && !b.shop) continue; // door bay
        const ww = b.family === "warehouse" ? 1.8 : 1.05, wh = b.family === "warehouse" ? 1.1 : 1.45;
        const [px, pz] = rot(lx, depthOff + 0.03, sideYaw);
        add(r() < winLitChance ? "winLit" : "win", px, wy + (b.family === "warehouse" ? b.floorH * 0.35 : 0), pz, sideYaw, 0, ww, wh, 1, GLASS);
        if (shutters && (isFront || r() < 0.5)) {
          for (const sd of [-1, 1]) {
            const [qx, qz] = rot(lx + sd * (ww / 2 + 0.28), depthOff + 0.08, sideYaw);
            add("box", qx, wy - 0.05, qz, sideYaw, 0, 0.5, wh + 0.1, 0.08, b.shutter);
          }
        }
        if (lod === 0 && isFront && f >= 1 && r() < (b.family === "apartment" ? 0.2 : 0.32)) {
          const [qx, qz] = rot(lx, depthOff + 0.25, sideYaw);
          add("box", qx, wy - 0.32, qz, sideYaw, 0, ww + 0.3, 0.28, 0.4, WOOD);
          for (let q = 0; q < 3; q++) {
            const [fx, fz] = rot(lx + (q - 1) * 0.38, depthOff + 0.3, sideYaw);
            add("ico", fx, wy - 0.02, fz, 0, 0, 0.42, 0.3, 0.42, FLOWERS[Math.floor(r() * FLOWERS.length)]);
          }
        }
        if (balconies && isFront && f >= 1 && (k + f) % 2 === 0) {
          const [qx, qz] = rot(lx, depthOff + 0.6, sideYaw);
          add("box", qx, wy - 0.45, qz, sideYaw, 0, ww + 1.2, 0.15, 1.2, b.trim);
          const [rx, rz] = rot(lx, depthOff + 1.15, sideYaw);
          add("box", rx, wy - 0.3, rz, sideYaw, 0, ww + 1.2, 0.85, 0.06, DARK);
        }
      }
    }
  };
  facade(0, d / 2, w, bays, true);
  if (lod === 0) {
    facade(Math.PI, -d / 2, w, bays, false);
    if (d > 7.5 && b.family !== "townhouse") {
      const sb = Math.max(1, Math.floor(d / 3.2));
      facade(Math.PI / 2, w / 2, d, sb, false);
      facade(-Math.PI / 2, w / 2, d, sb, false);
    }
  }
  // Door and step
  if (!b.shop) {
    const door = b.family === "warehouse" || b.family === "barn" ? [3.2, 3.4] : [1.2, 2.25];
    add("box", 0, y0, d / 2 - 0.05, 0, 0, door[0], door[1], 0.18, b.family === "barn" ? shade(b.wall, 0.6) : WOOD);
    add("box", 0, y0 + door[1], d / 2, 0, 0, door[0] + 0.3, 0.18, 0.26, b.trim);
    if (lod === 0 && b.family !== "barn") add("box", 0, y0 - 0.25, d / 2 + 0.4, 0, 0, door[0] + 0.8, 0.25, 0.8, STONE);
  } else {
    const aw = AWNINGS[Math.floor(r() * AWNINGS.length)];
    add("win", 0, y0 + 0.35, d / 2 + 0.03, 0, 0, w * 0.8, 2.2, 1, r() < 0.6 ? 0x8fa6ad : 0x7b8f84);
    add("box", 0, y0 + 2.75, d / 2 + 0.05, 0, 0, w * 0.86, 0.55, 0.12, mix(b.trim, aw, 0.15));
    if (lod === 0) {
      add("box", 0, y0 + 2.4, d / 2 + 0.75, 0, 0.42, w * 0.85, 0.1, 1.6, aw);
      if (b.family === "cafe" || r() < 0.3)
        for (let k = -1; k <= 1; k += 2) {
          const [tx, tz] = [k * w * 0.25, d / 2 + 2.2];
          add("cyl", tx, y0 - 0.3, tz, 0, 0, 0.7, 0.75, 0.7, 0xf2ead8);
          add("box", tx + 0.7, y0 - 0.3, tz, 0, 0, 0.45, 0.45, 0.45, aw);
          add("box", tx - 0.7, y0 - 0.3, tz, 0, 0, 0.45, 0.45, 0.45, aw);
        }
    }
  }
}
function rot(lx: number, lz: number, yaw: number): [number, number] {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return [lx * c + lz * s, -lx * s + lz * c];
}
function landmark(
  b: BuildingSpec,
  add: (key: PartKey, lx: number, y: number, lz: number, yaw: number, pitch: number, sx: number, sy: number, sz: number, col: number) => void,
  y0: number, H: number, lod: number,
) {
  const { w, d } = b;
  if (b.family === "church") {
    add("box", 0, y0, -1, 0, 0, w, H * 0.85, d - 2, b.wall);
    add("gable", 0, y0 + H * 0.85, -1, 0, 0, w + 0.8, w * 0.6, d - 1, b.roofColor);
    // Bell tower at the front with a slender spire.
    const tw = Math.min(5.5, w * 0.45);
    add("box", 0, y0, d / 2 - tw / 2, 0, 0, tw, H + 9, tw, b.wall);
    add("box", 0, y0 + H + 9, d / 2 - tw / 2, 0, 0, tw + 0.5, 0.6, tw + 0.5, b.trim);
    add("pyramid", 0, y0 + H + 9.6, d / 2 - tw / 2, 0, 0, tw, 11, tw, b.roofColor);
    if (lod < 2) {
      add("cyl", 0, y0 + H + 5.5, d / 2 + 0.03, 0, Math.PI / 2, 1.8, 0.1, 1.8, 0xf6efe0);
      add("win", 0, y0 + H * 0.45, d / 2 + 0.03, 0, 0, 1.6, 3.2, 1, 0x7a6a9a);
      add("box", 0, y0, d / 2 + 0.05, 0, 0, 2, 3.4, 0.2, WOOD);
      for (let k = 0; k < 4; k++)
        for (const sd of [-1, 1]) add("win", sd * (w / 2 + 0.03), y0 + 2.5, -d / 2 + 3 + k * ((d - 6) / 3), (sd * Math.PI) / 2, 0, 1.2, 3.6, 1, 0x7a8aa0);
    }
  } else {
    add("box", 0, y0, -1, 0, 0, w + 4, H, d - 2, b.wall);
    add("hip", 0, y0 + H, -1, 0, 0, w + 4.6, 3, d - 1.4, b.roofColor);
    add("box", 0, y0 + H + 1, -1, 0, 0, 3.6, 7, 3.6, b.trim);
    add("pyramid", 0, y0 + H + 8, -1, 0, 0, 4, 4, 4, b.roofColor);
    if (lod < 2) {
      add("cyl", 0, y0 + H + 5, 0.85, 0, Math.PI / 2, 2.2, 0.1, 2.2, 0xfaf4ea);
      for (let k = 0; k < 6; k++) add("cyl", -w / 2 + (k * w) / 5, y0, d / 2 + 1.6, 0, 0, 0.8, H - 0.6, 0.8, 0xf6efe0);
      add("gable", 0, y0 + H - 0.6, d / 2 + 1.2, Math.PI / 2, 0, 3.4, 2.2, w + 1.2, b.trim);
      for (let f = 0; f < b.floors; f++)
        for (let k = 0; k < 5; k++) add("win", -w / 2 - 1 + (k + 0.5) * ((w + 2) / 5), y0 + f * b.floorH + 1.1, d / 2 - 0.97, 0, 0, 1.3, 2, 1, GLASS);
    }
  }
}

export function tree(t: TreeSpec, sink: PartSink, lod: number) {
  const { x, y, z } = t;
  const s = t.scale;
  const r = rng(Math.round(x * 13.1) ^ Math.round(z * 7.7));
  const greens = [0x6f9a5a, 0x7fa860, 0x5f8c56, 0x8fb069, 0x6a9468];
  const g = greens[Math.floor(t.tint * greens.length) % greens.length];
  const trunk = (h: number, rad: number, col = 0x7a5b45) => sink.add("trunk", x, y - 0.2, z, 0, 0, rad, h + 0.2, rad, col);
  switch (t.kind) {
    case "conifer": {
      const h = 7 + s * 6;
      trunk(h * 0.3, 0.45 * s);
      const layers = lod ? 2 : 3;
      for (let k = 0; k < layers; k++) {
        const f = k / layers;
        sink.add("needle", x, y + h * (0.18 + f * 0.5), z, r() * 6, 0, (4.4 - f * 2.6) * s, h * 0.42, (4.4 - f * 2.6) * s, k ? 0x4f7a5a : 0x46705a);
      }
      return;
    }
    case "poplar": {
      const h = 9 + s * 5;
      trunk(h * 0.35, 0.4 * s);
      sink.add("leaf", x, y + h * 0.58, z, 0, 0, 2.6 * s, h * 0.8, 2.6 * s, mix(g, 0x9ab86a, 0.3));
      return;
    }
    case "bush": {
      sink.add("leaf", x, y + 0.6 * s, z, 0, 0, 2.2 * s, 1.5 * s, 2 * s, g);
      if (!lod) sink.add("leaf", x + 0.7 * s, y + 0.5 * s, z + 0.4 * s, 0, 0, 1.5 * s, 1.1 * s, 1.5 * s, mix(g, 0x9ab86a, 0.25));
      return;
    }
    case "birch": {
      const h = 6 + s * 4;
      trunk(h * 0.75, 0.25 * s, 0xe8e4da);
      sink.add("leaf", x, y + h * 0.72, z, 0, 0, 2.8 * s, 3.6 * s, 2.8 * s, mix(g, 0xb5c46a, 0.35));
      if (!lod) sink.add("leaf", x + 0.8, y + h * 0.5, z - 0.5, 0, 0, 2 * s, 2.4 * s, 2 * s, mix(g, 0xb5c46a, 0.25));
      return;
    }
    default: {
      const bloom = t.kind === "blossom";
      const h = (bloom ? 4.5 : 6) + s * 3.5;
      trunk(h * 0.45, 0.38 * s);
      const key: PartKey = bloom ? "bloom" : "leaf";
      const base = bloom ? [0xf2b8c6, 0xf6d0dc, 0xeaa6b8][Math.floor(t.tint * 3) % 3] : g;
      // A clump of overlapping, irregular canopy lobes rather than one sphere.
      const lobes = lod ? 2 : 4;
      for (let k = 0; k < lobes; k++) {
        const a = r() * Math.PI * 2, rr = k ? 1.3 * s : 0;
        const sc = (k ? 2.6 : 3.4) * s * (bloom ? 0.9 : 1);
        sink.add(key, x + Math.cos(a) * rr, y + h * 0.62 + (k ? r() * 1.4 - 0.4 : 0.6) * s, z + Math.sin(a) * rr, r() * 6, 0, sc * (0.9 + r() * 0.25), sc * 0.8, sc * (0.9 + r() * 0.25), k ? mix(base, 0xffffff, 0.06 * k) : base);
      }
    }
  }
}

export function prop(p: PropSpec, sink: PartSink, lod: number) {
  const { x, y, z, yaw } = p;
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const at = (lx: number, lz: number): [number, number] => [x + lx * c + lz * s, z - lx * s + lz * c];
  switch (p.kind) {
    case "lamp": {
      sink.add("cyl", x, y, z, 0, 0, 0.16, 4.3, 0.16, p.color);
      if (lod === 0) sink.add("box", x, y + 4.2, z, yaw, 0, 0.12, 0.12, 0.9, p.color);
      const [lx, lz] = at(0, 0.4);
      sink.add("lamp", lx, y + 4.0, lz, 0, 0, 0.5, 0.55, 0.5, 0xfff1c9);
      return;
    }
    case "bench":
      sink.add("box", x, y + 0.42, z, yaw, 0, 1.8, 0.1, 0.55, p.color);
      if (lod === 0) {
        const [bx, bz] = at(0, -0.25);
        sink.add("box", bx, y + 0.5, bz, yaw, 0, 1.8, 0.5, 0.08, p.color);
        sink.add("box", x, y, z, yaw, 0, 1.5, 0.42, 0.4, 0x4a4f4c);
      }
      return;
    case "fountain":
      sink.add("cyl", x, y - 0.2, z, 0, 0, 7 * p.s, 0.75, 7 * p.s, p.color);
      sink.add("water", x, y + 0.45, z, 0, 0, 6.4 * p.s, 0.1, 6.4 * p.s, 0x8cc6c4);
      sink.add("cyl", x, y, z, 0, 0, 1.1 * p.s, 2.4 * p.s, 1.1 * p.s, p.color);
      sink.add("cyl", x, y + 2.4 * p.s, z, 0, 0, 2.6 * p.s, 0.3, 2.6 * p.s, p.color);
      return;
    case "pond":
      sink.add("cyl", x, y - 0.25, z, 0, 0, p.s * 2 + 0.8, 0.4, p.s * 1.5 + 0.8, 0xcfc4ad);
      sink.add("water", x, y + 0.1, z, yaw, 0, p.s * 2, 0.08, p.s * 1.5, 0x86bdb6);
      return;
    case "statue":
      sink.add("box", x, y - 0.2, z, yaw, 0, 3, 2.4, 3, 0xd8cdb8);
      sink.add("box", x, y + 2.2, z, yaw, 0, 1.1, 2.6, 0.8, 0x7d8f86);
      sink.add("ico", x, y + 5.2, z, 0, 0, 0.9, 1, 0.9, 0x7d8f86);
      return;
    case "stall": {
      sink.add("box", x, y, z, yaw, 0, 2.6, 1, 1.4, 0x9a7356);
      sink.add("box", x, y + 2.3, z, yaw, 0.25, 3, 0.12, 2, p.color);
      if (lod === 0) for (const sx of [-1.2, 1.2]) {
        const [px, pz] = at(sx, -0.6);
        sink.add("box", px, y, pz, yaw, 0, 0.1, 2.3, 0.1, 0x6e4c3a);
      }
      if (lod === 0) for (let k = 0; k < 4; k++) {
        const [px, pz] = at(-0.9 + k * 0.6, 0.2);
        sink.add("ico", px, y + 1.15, pz, 0, 0, 0.45, 0.3, 0.45, FLOWERS[k]);
      }
      return;
    }
    case "parasol":
      sink.add("cyl", x, y, z, 0, 0, 0.08, 2.3, 0.08, 0xf2ead8);
      sink.add("cone", x, y + 2.1, z, 0, 0, 3, 0.7, 3, p.color);
      sink.add("cyl", x, y, z, 0, 0, 0.9, 0.75, 0.9, 0xf2ead8);
      return;
    case "hedge":
      sink.add("box", x, y - 0.1, z, yaw, 0, Math.max(1, p.s), 1.1, 0.9, p.color);
      return;
    case "fence":
      sink.add("box", x, y + 0.7, z, yaw, 0, p.s, 0.12, 0.08, p.color);
      sink.add("box", x, y + 0.35, z, yaw, 0, p.s, 0.12, 0.08, p.color);
      return;
    case "flowerbed":
      sink.add("box", x, y - 0.1, z, yaw, 0, 3, 0.35, 1.6, 0x7a5f48);
      if (lod === 0) for (let k = 0; k < 5; k++) {
        const [px, pz] = at(-1.2 + k * 0.6, (k % 2) * 0.4 - 0.2);
        sink.add("ico", px, y + 0.35, pz, 0, 0, 0.55, 0.4, 0.55, mix(p.color, 0xffffff, (k % 3) * 0.15));
      }
      return;
    case "boat": {
      sink.add("box", x, y, z, yaw, 0, 2.4, 0.9, 6, p.color);
      sink.add("box", x, y + 0.9, z, yaw, 0, 1.6, 1.1, 2, 0xf2ead8);
      return;
    }
    default:
      sink.add("box", x, y, z, yaw, 0, 0.5, 1, 0.5, p.color);
  }
}
