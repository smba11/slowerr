import * as THREE from "three";
import { STRIDE, type PartKey } from "../world/architecture";

/**
 * Shared unit geometries and stylised materials for instanced parts.
 * Materials expose a handful of global uniforms (time, night, seasons, wind,
 * far-field cut-out) so the whole world re-lights without touching instances.
 */
export const globals = {
  uTime: { value: 0 },
  uNight: { value: 0 },
  uAutumn: { value: 0 },
  uWinter: { value: 0 },
  uSpring: { value: 0 },
  uWind: { value: 0.4 },
  uWet: { value: 0 },
  uCenter: { value: new THREE.Vector2() },
  uCut: { value: 0 },
};

function unitBox() {
  const g = new THREE.BoxGeometry(1, 1, 1);
  g.translate(0, 0.5, 0);
  return g;
}
function gable() {
  // Prism: base 1×1 at y=0, ridge along z at y=1.
  const v = [
    -0.5, 0, -0.5, 0.5, 0, -0.5, 0, 1, -0.5,
    0.5, 0, 0.5, -0.5, 0, 0.5, 0, 1, 0.5,
    -0.5, 0, 0.5, -0.5, 0, -0.5, 0, 1, -0.5, -0.5, 0, 0.5, 0, 1, -0.5, 0, 1, 0.5,
    0.5, 0, -0.5, 0.5, 0, 0.5, 0, 1, 0.5, 0.5, 0, -0.5, 0, 1, 0.5, 0, 1, -0.5,
  ];
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(v, 3));
  g.computeVertexNormals();
  return g;
}
function hip() {
  // Hip roof: ridge from z=-0.22 to 0.22 at y=1.
  const r = 0.22;
  const A = [-0.5, 0, -0.5], B = [0.5, 0, -0.5], C = [0.5, 0, 0.5], D = [-0.5, 0, 0.5], E = [0, 1, -r], F = [0, 1, r];
  const tris = [A, E, B, C, F, D, D, F, E, D, E, A, B, E, F, B, F, C];
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(tris.flat(), 3));
  g.computeVertexNormals();
  return g;
}
function pyramid() {
  const g = new THREE.ConeGeometry(0.7071, 1, 4, 1);
  g.rotateY(Math.PI / 4);
  g.translate(0, 0.5, 0);
  return g;
}
function cyl() {
  const g = new THREE.CylinderGeometry(0.5, 0.5, 1, 10, 1);
  g.translate(0, 0.5, 0);
  return g;
}
function cone() {
  const g = new THREE.ConeGeometry(0.5, 1, 9, 1);
  g.translate(0, 0.5, 0);
  return g;
}
function blob(detail: number) {
  // Slightly irregular icosphere: lumpy canopies read as foliage, not balls.
  const g = new THREE.IcosahedronGeometry(0.5, detail);
  const p = g.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const n = 1 + 0.12 * Math.sin(x * 9.1 + y * 4.3) + 0.1 * Math.sin(z * 7.7 - y * 5.1);
    p.setXYZ(i, x * n, y * n * (y < 0 ? 0.75 : 1), z * n);
  }
  g.computeVertexNormals();
  return g;
}
function plane() {
  const g = new THREE.PlaneGeometry(1, 1);
  g.translate(0, 0.5, 0);
  return g;
}

export class PartLibrary {
  readonly geometries = new Map<PartKey, THREE.BufferGeometry>();
  private near = new Map<PartKey, THREE.Material>();
  private far = new Map<PartKey, THREE.Material>();
  readonly all: THREE.Material[] = [];
  constructor() {
    const box = unitBox();
    this.geometries.set("box", box);
    this.geometries.set("gable", gable());
    this.geometries.set("hip", hip());
    this.geometries.set("pyramid", pyramid());
    this.geometries.set("cyl", cyl());
    this.geometries.set("cone", cone());
    this.geometries.set("ico", blob(0));
    this.geometries.set("win", plane());
    this.geometries.set("winLit", plane());
    this.geometries.set("lamp", new THREE.IcosahedronGeometry(0.5, 1));
    this.geometries.set("leaf", blob(1));
    this.geometries.set("bloom", blob(1));
    this.geometries.set("needle", cone());
    this.geometries.set("trunk", cyl());
    this.geometries.set("water", cyl());
    for (const far of [false, true])
      for (const key of this.geometries.keys()) {
        const m = makeMaterial(key, far);
        this.all.push(m);
        (far ? this.far : this.near).set(key, m);
      }
  }
  material(key: PartKey, far: boolean) {
    return (far ? this.far : this.near).get(key)!;
  }
  /** Build an InstancedMesh from packed instance records. */
  mesh(key: PartKey, data: Float32Array, far: boolean, shadows: boolean): THREE.InstancedMesh {
    const count = data.length / STRIDE;
    const mesh = new THREE.InstancedMesh(this.geometries.get(key)!, this.material(key, far), count);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(0, 0, 0, "YXZ"), p = new THREE.Vector3(), s = new THREE.Vector3();
    const color = new THREE.Color();
    const colors = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const o = i * STRIDE;
      p.set(data[o], data[o + 1], data[o + 2]);
      e.set(data[o + 4], data[o + 3], 0);
      q.setFromEuler(e);
      s.set(data[o + 5], data[o + 6], data[o + 7]);
      m.compose(p, q, s);
      mesh.setMatrixAt(i, m);
      color.setHex(data[o + 8]);
      colors[i * 3] = color.r;
      colors[i * 3 + 1] = color.g;
      colors[i * 3 + 2] = color.b;
    }
    mesh.instanceColor = new THREE.InstancedBufferAttribute(colors, 3);
    mesh.instanceMatrix.needsUpdate = true;
    mesh.castShadow = shadows && key !== "win" && key !== "winLit" && key !== "water" && key !== "lamp";
    mesh.receiveShadow = shadows;
    mesh.computeBoundingSphere();
    mesh.computeBoundingBox();
    return mesh;
  }
  dispose() {
    for (const g of this.geometries.values()) g.dispose();
    for (const m of this.all) m.dispose();
  }
}

/** Shader snippets shared by all world materials. */
const FAR_CUT_VERT = `
#ifdef FAR_CUT
  vec4 cutCenterW = modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
  vCutD = distance(cutCenterW.xz, uCenter);
#endif`;
export function patchCommon(shader: THREE.WebGLProgramParametersWithUniforms, opts: { far: boolean; instanced: boolean }) {
  Object.assign(shader.uniforms, globals);
  const head = `uniform float uTime; uniform float uNight; uniform float uAutumn; uniform float uWinter; uniform float uSpring; uniform float uWind; uniform float uWet; uniform vec2 uCenter; uniform float uCut;
varying float vCutD; varying vec3 vWorldPos; varying vec3 vLocal; varying vec3 vWorldNormal; varying vec3 vInstanceCol;\n`;
  shader.vertexShader = head + (opts.far ? "#define FAR_CUT\n" : "") + shader.vertexShader;
  shader.fragmentShader = head + (opts.far ? "#define FAR_CUT\n" : "") + shader.fragmentShader;
  shader.vertexShader = shader.vertexShader.replace(
    "#include <worldpos_vertex>",
    `#include <worldpos_vertex>
  vLocal = position;
  #ifdef USE_INSTANCING
    vec4 wp = modelMatrix * instanceMatrix * vec4(transformed, 1.0);
    vWorldNormal = normalize(mat3(modelMatrix * instanceMatrix) * objectNormal);
  #else
    vec4 wp = modelMatrix * vec4(transformed, 1.0);
    vWorldNormal = normalize(mat3(modelMatrix) * objectNormal);
  #endif
  vWorldPos = wp.xyz;
  #ifdef USE_INSTANCING_COLOR
    vInstanceCol = instanceColor;
  #else
    vInstanceCol = vec3(1.0);
  #endif
  vCutD = 1e9;
  ${opts.instanced ? FAR_CUT_VERT : "#ifdef FAR_CUT\n vCutD = distance(wp.xz, uCenter);\n #endif"}`,
  );
  shader.fragmentShader = shader.fragmentShader.replace(
    "void main() {",
    `void main() {
  #ifdef FAR_CUT
    if (vCutD < uCut) discard;
  #endif`,
  );
}
function makeMaterial(key: PartKey, far: boolean): THREE.Material {
  const foliage = key === "leaf" || key === "bloom" || key === "needle";
  const m = new THREE.MeshLambertMaterial({ color: 0xffffff, side: key === "win" || key === "winLit" ? THREE.DoubleSide : THREE.FrontSide });
  if (key === "water") Object.assign(m, { transparent: true, opacity: 0.85 });
  m.onBeforeCompile = (shader) => {
    patchCommon(shader, { far, instanced: true });
    if (foliage) {
      // Wind sway increases with height inside the canopy.
      shader.vertexShader = shader.vertexShader.replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
  vec4 iw = instanceMatrix * vec4(0.0,0.0,0.0,1.0);
  float sway = sin(uTime * 1.3 + iw.x * 0.21 + iw.z * 0.17) * 0.06 + sin(uTime * 2.7 + iw.z * 0.4) * 0.025;
  transformed.x += sway * (position.y + 0.5) * (0.4 + uWind);
  transformed.z += sway * 0.6 * (position.y + 0.5) * (0.4 + uWind);`,
      );
    }
    let frag = `
  vec3 base = diffuseColor.rgb;`;
    if (key === "leaf" || key === "bloom") {
      frag += `
  float rnd = fract(sin(dot(floor(vWorldPos.xz * 0.35), vec2(12.9898, 78.233))) * 43758.5453);
  ${key === "bloom" ? "base = mix(mix(vec3(0.45,0.62,0.36), base, uSpring), base, 0.0);" : "base = mix(base, base * vec3(1.06,1.1,0.95), uSpring * 0.5);"}
  vec3 autumn = mix(vec3(0.86,0.45,0.2), vec3(0.93,0.7,0.28), rnd);
  autumn = mix(autumn, vec3(0.7,0.28,0.18), step(0.8, rnd));
  base = mix(base, autumn, uAutumn * 0.85);
  base = mix(base, vec3(0.55,0.5,0.46), uWinter * 0.75);
  base = mix(base, vec3(0.95,0.97,1.0), uWinter * smoothstep(0.3, 0.9, vWorldNormal.y) * 0.8);`;
    } else if (key === "needle") {
      frag += `
  base = mix(base, vec3(0.95,0.97,1.0), uWinter * smoothstep(0.2, 0.8, vWorldNormal.y) * 0.85);`;
    } else if (key === "gable" || key === "hip" || key === "pyramid") {
      frag += `
  base = mix(base, vec3(0.96,0.97,1.0), uWinter * smoothstep(0.35, 0.8, vWorldNormal.y) * 0.9);
  base *= 0.92 + 0.08 * sin(vWorldPos.y * 6.2832 * 2.2);`;
    } else if (key === "box" || key === "cyl" || key === "trunk") {
      // Soft painted ambient occlusion toward the ground and gentle plaster variation.
      frag += `
  float ao = mix(0.78, 1.0, smoothstep(0.0, 0.35, vLocal.y + ${key === "box" ? "0.0" : "0.0"}));
  float grain = 0.96 + 0.04 * sin(vWorldPos.x * 1.7 + vWorldPos.z * 2.3 + vWorldPos.y * 3.1);
  base *= ao * grain;
  base = mix(base, base * 0.8, uWet * 0.4);`;
    }
    frag += `
  diffuseColor.rgb = base;`;
    shader.fragmentShader = shader.fragmentShader.replace("#include <color_fragment>", "#include <color_fragment>" + frag);
    if (key === "winLit" || key === "lamp") {
      shader.fragmentShader = shader.fragmentShader.replace(
        "#include <emissivemap_fragment>",
        `#include <emissivemap_fragment>
  totalEmissiveRadiance += ${key === "lamp" ? "vec3(1.0,0.86,0.55) * (0.15 + 1.6 * uNight)" : "vec3(1.0,0.74,0.4) * 1.1 * uNight"};`,
      );
    }
    if (key === "win") {
      shader.fragmentShader = shader.fragmentShader.replace(
        "#include <emissivemap_fragment>",
        `#include <emissivemap_fragment>
  totalEmissiveRadiance += vec3(0.25,0.3,0.36) * 0.15 * (1.0 - uNight);`,
      );
    }
  };
  m.customProgramCacheKey = () => `${key}:${far}`;
  return m;
}
