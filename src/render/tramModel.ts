import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { TramSpec } from "../sim/tram";
import { globals } from "./parts";

/**
 * Procedural articulated tram. Each body section is one merged, vertex-coloured
 * mesh plus a glass mesh; doors and wheelsets are separate so they can animate.
 */
export interface TramSection {
  group: THREE.Group;
  length: number;
  doors: { mesh: THREE.Mesh; side: number; closedZ: number; dir: number }[];
  wheels: THREE.Mesh[];
}
export class TramModel {
  readonly root = new THREE.Group();
  readonly sections: TramSection[] = [];
  readonly headlight: THREE.SpotLight;
  private sign: THREE.Mesh;
  private signCanvas: HTMLCanvasElement;
  private signTexture: THREE.CanvasTexture;
  private bodyMat: THREE.MeshLambertMaterial;
  private glassMat: THREE.MeshLambertMaterial;
  private lightMat: THREE.MeshBasicMaterial;
  private owned: THREE.BufferGeometry[] = [];
  private lastSign = "";
  constructor(readonly spec: TramSpec) {
    this.bodyMat = new THREE.MeshLambertMaterial({ vertexColors: true });
    this.glassMat = new THREE.MeshLambertMaterial({ color: 0x5b7380, emissive: new THREE.Color(0xffe0a8), emissiveIntensity: 0, transparent: true, opacity: 0.72 });
    this.lightMat = new THREE.MeshBasicMaterial({ color: 0xfff3c4 });
    const [main, accent, light] = spec.livery.map((c) => new THREE.Color(c));
    const heritage = spec.kind === "heritage" || spec.kind === "village";
    spec.sections.forEach((len, si) => {
      const first = si === 0, last = si === spec.sections.length - 1;
      const parts: THREE.BufferGeometry[] = [];
      const glass: THREE.BufferGeometry[] = [];
      const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number, col: THREE.Color, list = parts, rotX = 0) => {
        const g = new THREE.BoxGeometry(sx, sy, sz);
        if (rotX) g.rotateX(rotX);
        g.translate(x, y, z);
        const n = g.attributes.position.count;
        const colors = new Float32Array(n * 3);
        for (let i = 0; i < n; i++) colors.set([col.r, col.g, col.b], i * 3);
        g.setAttribute("color", new THREE.BufferAttribute(colors, 3));
        list.push(g);
      };
      const W = heritage ? 2.3 : 2.4;
      const floor = heritage ? 0.95 : 0.4;
      const winBottom = floor + 1.05, winTop = floor + 2.25, roof = floor + 2.75;
      const dark = new THREE.Color("#3e4a48"), steel = new THREE.Color("#6b7473");
      // Underframe and skirts
      box(0, floor - 0.2, 0, W - 0.1, 0.4, len - 0.2, dark);
      // Lower body, belt line, window pillars, roof
      box(0, (floor + winBottom) / 2, 0, W, winBottom - floor, len, main);
      box(0, winBottom + 0.05, 0, W + 0.04, 0.12, len + 0.02, light);
      box(0, (winTop + roof) / 2, 0, W, roof - winTop, len, accent);
      box(0, roof + 0.08, 0, W - 0.25, 0.16, len - 0.3, light);
      if (heritage) {
        box(0, roof + 0.32, 0, W * 0.5, 0.32, len * 0.8, accent); // clerestory
        box(0, roof + 0.5, 0, W * 0.6, 0.06, len * 0.82, light);
      }
      const bays = Math.max(2, Math.round(len / 1.6));
      for (let b = 0; b <= bays; b++) {
        const z = -len / 2 + (b * len) / bays;
        for (const sd of [-1, 1]) box((sd * W) / 2, (winBottom + winTop) / 2, z, 0.06, winTop - winBottom, 0.16, accent);
      }
      for (const sd of [-1, 1]) box((sd * W) / 2, (winBottom + winTop) / 2, 0, 0.03, winTop - winBottom - 0.05, len - 0.1, main, glass);
      // Ends: cab front on first/last, bellows between sections.
      for (const end of [-1, 1]) {
        const isCab = (end === 1 && first) || (end === -1 && last);
        const z = (end * len) / 2;
        if (isCab) {
          box(0, (floor + winBottom) / 2, z + end * 0.05, W, winBottom - floor, 0.14, main);
          box(0, (winBottom + winTop) / 2, z + end * 0.06, W - 0.1, winTop - winBottom, 0.06, main, glass);
          box(0, (winTop + roof) / 2, z + end * 0.05, W, roof - winTop, 0.12, accent);
          for (const x of [-0.75, 0.75]) box(x, floor + 0.55, z + end * 0.12, 0.32, 0.22, 0.06, light);
          box(0, floor + 0.15, z + end * 0.25, W * 0.8, 0.2, 0.3, dark); // bumper
          box(0, winTop + 0.24, z + end * 0.08, 1.4, 0.3, 0.05, new THREE.Color("#2d3a36"));
        } else {
          box(0, (floor + roof) / 2, z, W - 0.15, roof - floor - 0.1, 0.12, accent);
        }
      }
      // Interior: floor, seats and handrails visible through the glass.
      box(0, floor + 0.02, 0, W - 0.2, 0.04, len - 0.4, new THREE.Color("#8a7a68"));
      for (let r = 0; r < Math.floor(len / 1.7); r++) {
        const z = -len / 2 + 1 + r * 1.7;
        for (const sd of [-1, 1]) {
          box(sd * 0.7, floor + 0.45, z, 0.8, 0.12, 0.6, new THREE.Color(heritage ? "#8a5a3c" : "#3f6f8a"));
          box(sd * 0.7, floor + 0.8, z - 0.27, 0.8, 0.6, 0.08, new THREE.Color(heritage ? "#8a5a3c" : "#3f6f8a"));
        }
      }
      box(0, roof - 0.35, 0, 0.04, 0.04, len - 0.6, new THREE.Color("#d8c27a"));
      if (first) {
        box(0, floor + 0.9, len / 2 - 0.7, 1.2, 0.5, 0.5, new THREE.Color("#4b4f52")); // driver console
        box(0.4, floor + 1.18, len / 2 - 0.6, 0.3, 0.05, 0.25, new THREE.Color("#c9b27a"));
      }
      // Roof equipment
      if (first && heritage) {
        // Trolley pole
        const g = new THREE.CylinderGeometry(0.04, 0.04, 5.2, 6);
        g.rotateX(-1.1);
        g.translate(0, roof + 0.6 + 2.3, -0.8);
        const n = g.attributes.position.count;
        const colors = new Float32Array(n * 3);
        for (let i = 0; i < n; i++) colors.set([0.3, 0.33, 0.32], i * 3);
        g.setAttribute("color", new THREE.BufferAttribute(colors, 3));
        parts.push(g);
        box(0, roof + 0.55, 0.6, 0.5, 0.2, 0.9, steel);
      } else if (si === Math.floor((spec.sections.length - 1) / 2)) {
        // Pantograph
        box(0, roof + 0.3, 0, 1.2, 0.3, 1.6, steel);
        box(0, roof + 1.1, 0.35, 0.06, 1.4, 0.06, dark, parts, -0.5);
        box(0, roof + 1.1, -0.35, 0.06, 1.4, 0.06, dark, parts, 0.5);
        box(0, roof + 1.78, 0, 1.4, 0.06, 0.3, steel);
      } else box(0, roof + 0.3, 0, 1.4, 0.35, Math.min(2.4, len * 0.3), steel);
      const merged = mergeGeometries(parts)!;
      const mergedGlass = mergeGeometries(glass)!;
      parts.forEach((p) => p.dispose());
      glass.forEach((p) => p.dispose());
      this.owned.push(merged, mergedGlass);
      const group = new THREE.Group();
      const body = new THREE.Mesh(merged, this.bodyMat);
      body.castShadow = true;
      body.receiveShadow = true;
      group.add(body, new THREE.Mesh(mergedGlass, this.glassMat));
      // Doors (separate so they can slide).
      const doors: TramSection["doors"] = [];
      const doorGeo = new THREE.BoxGeometry(0.06, winTop - floor - 0.1, 0.62);
      doorGeo.translate(0, (winTop + floor) / 2, 0);
      this.owned.push(doorGeo);
      const doorMat = new THREE.MeshLambertMaterial({ color: accent });
      const doorZs = len > 8 ? [-len * 0.28, len * 0.28] : [len * 0.25];
      for (const dz of doorZs)
        for (const sd of [-1, 1])
          for (const leaf of [-1, 1]) {
            const m = new THREE.Mesh(doorGeo, doorMat);
            m.position.set((sd * W) / 2 + sd * 0.04, 0, dz + leaf * 0.31);
            doors.push({ mesh: m, side: sd, closedZ: dz + leaf * 0.31, dir: leaf });
            group.add(m);
          }
      // Bogies with wheels
      const wheels: THREE.Mesh[] = [];
      const wheelGeo = new THREE.CylinderGeometry(0.36, 0.36, 0.12, 12);
      wheelGeo.rotateZ(Math.PI / 2);
      this.owned.push(wheelGeo);
      const wheelMat = new THREE.MeshLambertMaterial({ color: 0x2f3533 });
      const bogieZ = len > 6 ? [len / 2 - 1.8, -len / 2 + 1.8] : [0];
      for (const bz of bogieZ) {
        const frame = new THREE.Mesh(new THREE.BoxGeometry(2.0, 0.35, 2.2), wheelMat);
        this.owned.push(frame.geometry);
        frame.position.set(0, 0.5, bz);
        group.add(frame);
        for (const wz of [-0.7, 0.7])
          for (const wx of [-0.72, 0.72]) {
            const wm = new THREE.Mesh(wheelGeo, wheelMat);
            wm.position.set(wx, 0.36, bz + wz);
            wheels.push(wm);
            group.add(wm);
          }
      }
      this.root.add(group);
      this.sections.push({ group, length: len, doors, wheels });
    });
    // Destination sign on the leading cab.
    this.signCanvas = document.createElement("canvas");
    this.signCanvas.width = 512;
    this.signCanvas.height = 96;
    this.signTexture = new THREE.CanvasTexture(this.signCanvas);
    this.signTexture.colorSpace = THREE.SRGBColorSpace;
    const signMat = new THREE.MeshBasicMaterial({ map: this.signTexture });
    const signGeo = new THREE.PlaneGeometry(1.35, 0.26);
    this.owned.push(signGeo);
    this.sign = new THREE.Mesh(signGeo, signMat);
    const firstLen = spec.sections[0];
    const floor0 = heritage ? 0.95 : 0.4;
    this.sign.position.set(0, floor0 + 2.49, firstLen / 2 + 0.115);
    this.sections[0].group.add(this.sign);
    this.setSign("Slowerr", "Scenic route");
    // Headlights
    this.headlight = new THREE.SpotLight(0xfff0c8, 0, 70, 0.5, 0.6, 1.2);
    this.headlight.position.set(0, floor0 + 0.6, firstLen / 2 + 0.2);
    this.headlight.target.position.set(0, 0, firstLen / 2 + 20);
    this.sections[0].group.add(this.headlight, this.headlight.target);
    for (const x of [-0.75, 0.75]) {
      const l = new THREE.Mesh(new THREE.CircleGeometry(0.12, 12), this.lightMat);
      this.owned.push(l.geometry);
      l.position.set(x, floor0 + 0.55, firstLen / 2 + 0.16);
      this.sections[0].group.add(l);
    }
  }
  setSign(line: string, destination: string) {
    const text = `${line}|${destination}`;
    if (text === this.lastSign) return;
    this.lastSign = text;
    const ctx = this.signCanvas.getContext("2d")!;
    ctx.fillStyle = "#1d2422";
    ctx.fillRect(0, 0, 512, 96);
    ctx.fillStyle = "#ffbf47";
    ctx.font = "bold 42px 'Segoe UI', Arial, sans-serif";
    ctx.textBaseline = "middle";
    ctx.fillText(line, 16, 50);
    ctx.textAlign = "right";
    ctx.font = "bold 36px 'Segoe UI', Arial, sans-serif";
    ctx.fillText(destination.slice(0, 18), 496, 50);
    this.signTexture.needsUpdate = true;
  }
  /** Animate doors (0 closed … 1 open), wheels by distance, lights by night factor. */
  animate(doors: number, distance: number, side: number) {
    const night = globals.uNight.value;
    this.glassMat.emissiveIntensity = night * 0.55;
    this.headlight.intensity = night * 40;
    this.lightMat.color.setRGB(1, 0.95, 0.75).multiplyScalar(0.6 + night * 0.8);
    const rot = distance / 0.36;
    for (const s of this.sections) {
      for (const w of s.wheels) w.rotation.x = rot;
      for (const d of s.doors) {
        const open = d.side === side || side === 0 ? doors : 0;
        d.mesh.position.z = d.closedZ + d.dir * open * 0.58;
        d.mesh.position.x = (d.side * 2.4) / 2 + d.side * (0.04 + open * 0.08);
      }
    }
  }
  dispose() {
    this.owned.forEach((g) => g.dispose());
    this.bodyMat.dispose();
    this.glassMat.dispose();
    this.lightMat.dispose();
    this.signTexture.dispose();
    (this.sign.material as THREE.Material).dispose();
    this.root.traverse((o) => {
      if (o instanceof THREE.Mesh && o.material !== this.bodyMat && o.material !== this.glassMat && o.material !== this.lightMat) (o.material as THREE.Material).dispose?.();
    });
    this.root.removeFromParent();
  }
}
