import * as THREE from "three";
import { globals } from "./parts";

export type Weather = "clear" | "cloudy" | "overcast" | "fog" | "lightRain" | "heavyRain" | "snow" | "storm";
export type Season = "spring" | "summer" | "autumn" | "winter";
export const WEATHERS: Weather[] = ["clear", "cloudy", "overcast", "fog", "lightRain", "heavyRain", "snow", "storm"];
export const SEASONS: Season[] = ["spring", "summer", "autumn", "winter"];
interface WeatherParams {
  cloud: number;
  fog: number;
  rain: number;
  snow: number;
  dim: number;
  wind: number;
}
const PARAMS: Record<Weather, WeatherParams> = {
  clear: { cloud: 0.15, fog: 0, rain: 0, snow: 0, dim: 0, wind: 0.3 },
  cloudy: { cloud: 0.55, fog: 0.05, rain: 0, snow: 0, dim: 0.15, wind: 0.5 },
  overcast: { cloud: 0.95, fog: 0.2, rain: 0, snow: 0, dim: 0.45, wind: 0.5 },
  fog: { cloud: 0.6, fog: 1, rain: 0, snow: 0, dim: 0.35, wind: 0.1 },
  lightRain: { cloud: 0.9, fog: 0.3, rain: 0.35, snow: 0, dim: 0.45, wind: 0.6 },
  heavyRain: { cloud: 1, fog: 0.5, rain: 1, snow: 0, dim: 0.6, wind: 0.9 },
  snow: { cloud: 0.9, fog: 0.4, rain: 0, snow: 1, dim: 0.35, wind: 0.4 },
  storm: { cloud: 1, fog: 0.45, rain: 1, snow: 0, dim: 0.72, wind: 1.3 },
};
const c = (h: string) => new THREE.Color(h);
const KEYS = [
  // [sun elevation degrees, zenith, horizon, sun colour, hemisphere sky, ground]
  { e: -18, top: c("#070b1d"), hor: c("#16203d"), sun: c("#6d7aa8"), sky: c("#26345e"), gnd: c("#151a24") },
  { e: -6, top: c("#26305e"), hor: c("#c88a8f"), sun: c("#ff9d6e"), sky: c("#5f5f8a"), gnd: c("#3a3438") },
  { e: 2, top: c("#5b7db8"), hor: c("#f7b98a"), sun: c("#ffb36b"), sky: c("#c9a89a"), gnd: c("#6c5a48") },
  { e: 12, top: c("#6f9ccf"), hor: c("#f3d6ac"), sun: c("#ffd9a0"), sky: c("#e9e0c8"), gnd: c("#8c8a6a") },
  { e: 35, top: c("#6aa3d8"), hor: c("#d4e6e6"), sun: c("#fff1d6"), sky: c("#f5f0d7"), gnd: c("#8c9d79") },
  { e: 90, top: c("#5d9ad6"), hor: c("#d0e5ea"), sun: c("#fffaf0"), sky: c("#f5f3e2"), gnd: c("#8c9d79") },
];

export interface EnvSnapshot {
  hour: number;
  sunElevation: number;
  night: number;
  weather: Weather;
  rain: number;
  snow: number;
  wind: number;
  cloud: number;
  fog: number;
  lightning: number;
}

export class Environment {
  readonly sun = new THREE.DirectionalLight("#fff1d6", 2.4);
  readonly hemi = new THREE.HemisphereLight("#f5f0d7", "#8c9d79", 1.6);
  readonly fog = new THREE.Fog("#d4e6e6", 200, 3000);
  private sky: THREE.Mesh;
  private skyMat: THREE.ShaderMaterial;
  private clouds: THREE.InstancedMesh;
  private cloudMat: THREE.MeshLambertMaterial;
  private cloudSeeds: { x: number; z: number; y: number; s: number }[] = [];
  private rain: THREE.LineSegments;
  private snow: THREE.Points;
  private stars: THREE.Points;
  private moon: THREE.Mesh;
  private current: WeatherParams = { ...PARAMS.clear };
  private lightningT = 0;
  private flash = 0;
  wet = 0;
  snapshot: EnvSnapshot = { hour: 12, sunElevation: 45, night: 0, weather: "clear", rain: 0, snow: 0, wind: 0.3, cloud: 0, fog: 0, lightning: 0 };
  onThunder?: (strength: number) => void;
  constructor(readonly scene: THREE.Scene) {
    scene.fog = this.fog;
    this.sun.castShadow = true;
    this.sun.shadow.bias = -0.0005;
    this.sun.shadow.normalBias = 0.4;
    scene.add(this.sun, this.sun.target, this.hemi);
    this.skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        top: { value: new THREE.Color() },
        hor: { value: new THREE.Color() },
        sunDir: { value: new THREE.Vector3(0, 1, 0) },
        sunCol: { value: new THREE.Color() },
        night: { value: 0 },
        cloud: { value: 0 },
      },
      vertexShader: `varying vec3 vDir; void main(){ vDir = normalize(position); vec4 p = projectionMatrix * modelViewMatrix * vec4(position,1.0); gl_Position = p.xyww; }`,
      fragmentShader: `uniform vec3 top; uniform vec3 hor; uniform vec3 sunDir; uniform vec3 sunCol; uniform float night; uniform float cloud; varying vec3 vDir;
      void main(){
        vec3 d = normalize(vDir);
        float h = max(d.y, -0.1);
        vec3 col = mix(hor, top, pow(smoothstep(-0.02, 0.65, h), 0.8));
        float s = max(dot(d, normalize(sunDir)), 0.0);
        col += sunCol * (pow(s, 900.0) * 3.0 * (1.0 - cloud * 0.9) + pow(s, 10.0) * 0.28 + pow(s, 3.0) * 0.08 * (1.0 - night));
        // painterly horizon haze band
        col = mix(col, hor * 1.04, exp(-abs(d.y) * 18.0) * 0.45);
        col = mix(col, vec3(dot(col, vec3(0.33))) * 0.95 + 0.04, cloud * 0.55);
        gl_FragColor = vec4(col, 1.0);
      }`,
    });
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), this.skyMat);
    this.sky.frustumCulled = false;
    this.sky.renderOrder = -10;
    scene.add(this.sky);
    // Clouds: soft clustered puffs drifting with the wind.
    this.cloudMat = new THREE.MeshLambertMaterial({ color: 0xffffff, transparent: true, opacity: 0.92, fog: false, emissive: new THREE.Color(0x404850) });
    const geo = new THREE.IcosahedronGeometry(1, 2);
    const CL = 70;
    this.clouds = new THREE.InstancedMesh(geo, this.cloudMat, CL * 5);
    this.clouds.frustumCulled = false;
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < CL; i++) this.cloudSeeds.push({ x: (rnd() - 0.5) * 5000, z: (rnd() - 0.5) * 5000, y: 420 + rnd() * 220, s: 50 + rnd() * 90 });
    scene.add(this.clouds);
    // Rain streaks and snowflakes around the camera, animated on the GPU.
    const RN = 4000;
    const rp = new Float32Array(RN * 6);
    for (let i = 0; i < RN; i++) {
      const x = (rnd() - 0.5) * 70, y = rnd() * 40, z = (rnd() - 0.5) * 70;
      rp.set([x, y, z, x, y - 0.9, z], i * 6);
    }
    const rg = new THREE.BufferGeometry();
    rg.setAttribute("position", new THREE.BufferAttribute(rp, 3));
    const precipVert = (fall: string) => `uniform float uTime; uniform vec3 uCam; uniform float uAmount; varying float vA;
      void main(){ vec3 p = position; float id = fract(sin(dot(position.xz, vec2(12.9,78.2))) * 437.5);
        if (id > uAmount) { gl_Position = vec4(2.0,2.0,2.0,1.0); return; }
        ${fall}
        p.x = mod(p.x - uCam.x + 35.0, 70.0) - 35.0 + uCam.x; p.z = mod(p.z - uCam.z + 35.0, 70.0) - 35.0 + uCam.z;
        vA = 1.0 - smoothstep(10.0, 35.0, distance(p.xz, uCam.xz));
        gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0); gl_PointSize = 3.0 * (30.0 / max(1.0, -(viewMatrix * vec4(p,1.0)).z) ); }`;
    const rainMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: { uTime: globals.uTime, uCam: { value: new THREE.Vector3() }, uAmount: { value: 0 } },
      vertexShader: precipVert(`float fallY = mod(p.y - uTime * 22.0 - uCam.y + 20.0, 40.0) + uCam.y - 20.0; p.y = fallY; p.x += (position.y - p.y) * 0.0;`),
      fragmentShader: `varying float vA; void main(){ gl_FragColor = vec4(0.78,0.84,0.9, 0.45 * vA); }`,
    });
    this.rain = new THREE.LineSegments(rg, rainMat);
    this.rain.frustumCulled = false;
    scene.add(this.rain);
    const sp = new Float32Array(RN * 3);
    for (let i = 0; i < RN; i++) sp.set([(rnd() - 0.5) * 70, rnd() * 40, (rnd() - 0.5) * 70], i * 3);
    const sg = new THREE.BufferGeometry();
    sg.setAttribute("position", new THREE.BufferAttribute(sp, 3));
    const snowMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: { uTime: globals.uTime, uCam: { value: new THREE.Vector3() }, uAmount: { value: 0 } },
      vertexShader: precipVert(`p.y = mod(p.y - uTime * 1.6 - uCam.y + 20.0, 40.0) + uCam.y - 20.0; p.x += sin(uTime * 0.8 + position.z) * 0.8; p.z += cos(uTime * 0.6 + position.x) * 0.8;`),
      fragmentShader: `varying float vA; void main(){ vec2 q = gl_PointCoord - 0.5; if (dot(q,q) > 0.25) discard; gl_FragColor = vec4(1.0,1.0,1.0, 0.9 * vA); }`,
    });
    this.snow = new THREE.Points(sg, snowMat);
    this.snow.frustumCulled = false;
    scene.add(this.snow);
    // Stars and moon.
    const stp = new Float32Array(1500 * 3);
    for (let i = 0; i < 1500; i++) {
      const u = rnd() * 2 - 1, a = rnd() * Math.PI * 2, r = Math.sqrt(1 - u * u);
      stp.set([r * Math.cos(a) * 8000, Math.abs(u) * 8000, r * Math.sin(a) * 8000], i * 3);
    }
    const stg = new THREE.BufferGeometry();
    stg.setAttribute("position", new THREE.BufferAttribute(stp, 3));
    this.stars = new THREE.Points(stg, new THREE.PointsMaterial({ color: 0xfff6e0, size: 2.2, sizeAttenuation: false, transparent: true, opacity: 0, fog: false, depthWrite: false }));
    this.stars.frustumCulled = false;
    scene.add(this.stars);
    this.moon = new THREE.Mesh(new THREE.SphereGeometry(110, 24, 12), new THREE.MeshBasicMaterial({ color: 0xf4efdc, fog: false, transparent: true, opacity: 0 }));
    this.moon.frustumCulled = false;
    scene.add(this.moon);
  }

  /** hour 0–24, target weather, season, focus in render coords, camera in render coords. */
  update(dt: number, hour: number, weather: Weather, season: Season, focus: THREE.Vector3, cam: THREE.Vector3, farRadius: number, shadowBox: number) {
    // Smoothly blend toward the selected weather.
    const target = PARAMS[season === "winter" && (weather === "lightRain" || weather === "heavyRain") ? "snow" : weather];
    const k = 1 - Math.exp(-dt / 6);
    for (const key of Object.keys(target) as (keyof WeatherParams)[]) this.current[key] += (target[key] - this.current[key]) * k;
    const w = this.current;
    this.wet += ((w.rain > 0.2 ? 1 : 0) - this.wet) * (1 - Math.exp(-dt / (w.rain > 0.2 ? 25 : 90)));
    // Sun path: rises in the east at 6, sets in the west at 18.
    const dayAngle = ((hour - 6) / 24) * Math.PI * 2;
    const elevation = Math.sin(dayAngle) * 62 - 4;
    const elevRad = (elevation * Math.PI) / 180;
    const az = dayAngle * 0.5 + 0.7;
    const dir = new THREE.Vector3(Math.cos(az) * Math.cos(elevRad), Math.sin(elevRad), Math.sin(az) * Math.cos(elevRad));
    // Interpolate colour keys by elevation.
    let i = 0;
    while (i < KEYS.length - 2 && elevation > KEYS[i + 1].e) i++;
    const a = KEYS[i], b = KEYS[i + 1];
    const t = THREE.MathUtils.clamp((elevation - a.e) / (b.e - a.e), 0, 1);
    const top = a.top.clone().lerp(b.top, t), hor = a.hor.clone().lerp(b.hor, t);
    const sunCol = a.sun.clone().lerp(b.sun, t);
    const grey = new THREE.Color(0.62, 0.66, 0.7).multiplyScalar(elevation > 0 ? 1 : 0.25 + 0.6 * Math.max(0, (elevation + 12) / 12));
    top.lerp(grey, w.cloud * 0.6);
    hor.lerp(grey.clone().multiplyScalar(1.08), w.cloud * 0.5);
    const night = THREE.MathUtils.smoothstep(-elevation, -2, 10);
    // Lightning
    this.flash = Math.max(0, this.flash - dt * 4);
    if (weather === "storm") {
      this.lightningT -= dt;
      if (this.lightningT <= 0) {
        this.lightningT = 6 + Math.random() * 14;
        this.flash = 1;
        const strength = 0.5 + Math.random() * 0.5;
        setTimeout(() => this.onThunder?.(strength), 600 + Math.random() * 2200);
      }
    }
    const flash = this.flash * (Math.random() > 0.3 ? 1 : 0.4);
    this.skyMat.uniforms.top.value.copy(top).lerp(new THREE.Color(0.8, 0.82, 0.95), flash * 0.5);
    this.skyMat.uniforms.hor.value.copy(hor).lerp(new THREE.Color(0.85, 0.86, 0.95), flash * 0.5);
    this.skyMat.uniforms.sunDir.value.copy(dir);
    this.skyMat.uniforms.sunCol.value.copy(sunCol).multiplyScalar(Math.max(0, 1 - night) * (1 - w.cloud * 0.6));
    this.skyMat.uniforms.night.value = night;
    this.skyMat.uniforms.cloud.value = w.cloud;
    this.sky.position.copy(cam);
    this.sky.scale.setScalar(9000);
    // Lighting
    const dayLight = THREE.MathUtils.smoothstep(elevation, -3, 12);
    const moonLight = night * 0.35;
    this.sun.color.copy(night > 0.5 ? new THREE.Color("#9fb0d8") : sunCol);
    this.sun.intensity = (dayLight * 2.6 + moonLight) * (1 - w.dim * 0.75);
    const lightDir = night > 0.5 ? dir.clone().negate().setY(Math.abs(dir.y) + 0.4).normalize() : dir.clone().setY(Math.max(0.08, dir.y));
    this.sun.position.copy(focus).addScaledVector(lightDir, 300);
    this.sun.target.position.copy(focus);
    const cam2 = this.sun.shadow.camera;
    if (cam2.right !== shadowBox) {
      Object.assign(cam2, { left: -shadowBox, right: shadowBox, top: shadowBox, bottom: -shadowBox, near: 10, far: 700 });
      cam2.updateProjectionMatrix();
    }
    this.hemi.color.copy(a.sky.clone().lerp(b.sky, t)).lerp(new THREE.Color(0.7, 0.72, 0.76), w.cloud * 0.5);
    this.hemi.groundColor.copy(a.gnd.clone().lerp(b.gnd, t));
    this.hemi.intensity = (0.55 + 1.25 * dayLight) * (1 - w.dim * 0.35) + flash * 2.5 + night * 0.25;
    // Fog follows horizon colour; weather pulls it in.
    const fogFar = THREE.MathUtils.lerp(farRadius * 0.98, 260, w.fog) * (1 - w.rain * 0.35);
    this.fog.color.copy(hor);
    this.fog.near = THREE.MathUtils.lerp(farRadius * 0.25, 10, w.fog);
    this.fog.far = Math.max(this.fog.near + 80, fogFar);
    // Clouds
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
    const drift = globals.uTime.value * (4 + w.wind * 10);
    const count = Math.round(this.cloudSeeds.length * Math.min(1, 0.15 + w.cloud * 0.95));
    let n = 0;
    for (let ci = 0; ci < this.cloudSeeds.length; ci++) {
      const cs = this.cloudSeeds[ci];
      const visible = ci < count;
      const x = ((cs.x + drift - cam.x) % 5000 + 7500) % 5000 - 2500 + cam.x;
      const z = ((cs.z - cam.z) % 5000 + 7500) % 5000 - 2500 + cam.z;
      for (let k2 = 0; k2 < 5; k2++) {
        const sc = visible ? cs.s * (k2 === 0 ? 1 : 0.55 + ((k2 * 37) % 10) / 20) * (0.8 + w.cloud * 0.5) : 0.0001;
        p.set(x + (k2 - 2) * cs.s * 0.7, cs.y + (k2 % 2) * 12 - w.cloud * 120, z + ((k2 * 53) % 7 - 3) * cs.s * 0.2);
        s.set(sc * 1.3, sc * 0.45, sc);
        m.compose(p, q, s);
        this.clouds.setMatrixAt(n++, m);
      }
    }
    this.clouds.instanceMatrix.needsUpdate = true;
    const cloudCol = new THREE.Color(1, 1, 1).lerp(new THREE.Color(0.55, 0.58, 0.62), w.dim).lerp(new THREE.Color(1, 0.75, 0.6), (1 - Math.abs(t - 0.5) * 2) * (i === 2 ? 0.6 : 0));
    this.cloudMat.color.copy(cloudCol).multiplyScalar(0.35 + 0.65 * dayLight);
    this.cloudMat.emissive.copy(hor).multiplyScalar(0.3 + flash);
    // Precipitation
    const rm = this.rain.material as THREE.ShaderMaterial, sm = this.snow.material as THREE.ShaderMaterial;
    rm.uniforms.uCam.value.copy(cam);
    sm.uniforms.uCam.value.copy(cam);
    rm.uniforms.uAmount.value = w.rain;
    sm.uniforms.uAmount.value = w.snow;
    this.rain.visible = w.rain > 0.02;
    this.snow.visible = w.snow > 0.02;
    // Stars/moon
    (this.stars.material as THREE.PointsMaterial).opacity = night * (1 - w.cloud * 0.9);
    this.stars.position.copy(cam);
    const moonDir = dir.clone().negate();
    moonDir.y = Math.abs(moonDir.y) * 0.8 + 0.25;
    this.moon.position.copy(cam).addScaledVector(moonDir.normalize(), 7000);
    (this.moon.material as THREE.MeshBasicMaterial).opacity = night * (1 - w.cloud * 0.8);
    // Global uniforms for materials.
    globals.uNight.value = Math.min(1, night * 1.1 + w.dim * 0.25);
    globals.uWind.value = w.wind;
    globals.uWet.value = this.wet;
    this.snapshot = { hour, sunElevation: elevation, night, weather, rain: w.rain, snow: w.snow, wind: w.wind, cloud: w.cloud, fog: w.fog, lightning: flash };
  }
  setSeason(season: Season, blend = 1) {
    globals.uSpring.value = season === "spring" ? blend : 0;
    globals.uAutumn.value = season === "autumn" ? blend : 0;
    globals.uWinter.value = season === "winter" ? blend : 0;
  }
  dispose() {
    for (const o of [this.sky, this.clouds, this.rain, this.snow, this.stars, this.moon]) {
      (o as THREE.Mesh).geometry.dispose();
      const mat = (o as THREE.Mesh).material as THREE.Material;
      mat.dispose();
    }
  }
}
