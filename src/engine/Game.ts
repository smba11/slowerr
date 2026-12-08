import * as THREE from "three";
import { Soundscape } from "../audio/soundscape";
import { Ambient } from "../render/ambient";
import { CameraRig, type VehiclePose } from "../render/camera";
import { Environment, SEASONS, WEATHERS, type Season, type Weather } from "../render/environment";
import { globals, PartLibrary } from "../render/parts";
import { TileManager } from "../render/tiles";
import { TramModel } from "../render/tramModel";
import { Water } from "../render/water";
import { emptySample, Journey, type JourneySave } from "../sim/journey";
import { createTramState, stepTram, tramLength, TRAMS, type TramState } from "../sim/tram";
import type { WorldConfig } from "../world/config";
import { hashString, rng } from "../world/noise";
import { junction, type Sample } from "../world/rail";
import { TIER_NAMES } from "../world/world";
import { districtName } from "../world/names";
import { Generator } from "../world/tile";
import { QUALITY, type Settings } from "./settings";

export interface RouteChoice {
  index: number;
  destination: string;
  direction: "left" | "ahead" | "right";
  degrees: number;
  tier: number;
}
export interface Telemetry {
  ready: boolean;
  loading: number;
  speed: number;
  allowed: number;
  distance: number;
  elapsed: number;
  fps: number;
  frameMs: number;
  place: string;
  district: string;
  tier: string;
  line: string;
  heading: string;
  nextNode: string;
  junctionDistance: number;
  options: RouteChoice[];
  choice: number | null;
  autoChoice: number;
  nextStop: string;
  nextStopDistance: number;
  stopName: string;
  dwell: number;
  hour: number;
  weather: Weather;
  season: Season;
  shot: string;
  tiles: number;
  instances: number;
  genMs: number;
  buildMs: number;
  drawCalls: number;
  triangles: number;
  walkers: number;
  cars: number;
  x: number;
  z: number;
  inTunnel: boolean;
  onBridge: boolean;
  heapMB: number;
}
export interface GameCallbacks {
  telemetry: (t: Telemetry) => void;
  error: (message: string) => void;
  notice: (message: string) => void;
  autosave: (journey: JourneySave | null, distance: number, elapsed: number, hour: number) => void;
}
const ORIGIN_GRID = 256;

export class Game {
  readonly scene = new THREE.Scene();
  readonly renderer: THREE.WebGLRenderer;
  readonly camera = new THREE.PerspectiveCamera(50, 1, 0.3, 8000);
  readonly generator: Generator;
  readonly journey: Journey;
  private rig: CameraRig;
  private parts = new PartLibrary();
  private tiles: TileManager;
  private env: Environment;
  private water = new Water();
  private ambient: Ambient;
  private tram!: TramModel;
  readonly audio = new Soundscape();
  private state: TramState = createTramState();
  private settings: Settings;
  private origin = new THREE.Vector2(); // world metres of render origin
  private frameId = 0;
  private last = 0;
  private acc = 0;
  private reportT = 0;
  private frames = 0;
  private frameMsAvg = 16;
  private disposed = false;
  private lost = false;
  private hour: number;
  private weather: Weather = "clear";
  private weatherTimer = 0;
  private weatherRng: () => number;
  private ready = false;
  private paused = false;
  private throttle = 0;
  private flyInput = { f: 0, r: 0, u: 0, fast: false };
  private announced = "";
  private lastDoors = 0;
  private boardedAt = "";
  private resizeObs: ResizeObserver;
  private tmp: Sample = emptySample();
  private tmp2: Sample = emptySample();
  private photo = false;
  constructor(private host: HTMLElement, readonly world: WorldConfig, settings: Settings, start: JourneySave | null, startHour: number | null, private cb: GameCallbacks) {
    this.settings = { ...settings };
    this.hour = startHour ?? settings.hour;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.domElement.setAttribute("aria-label", "A tram travelling through an endless procedurally generated world");
    this.renderer.domElement.addEventListener("webglcontextlost", this.contextLost);
    host.append(this.renderer.domElement);
    this.generator = new Generator(world);
    this.journey = new Journey(this.generator.rail, start ?? undefined);
    this.weatherRng = rng(hashString(world.seed + ":weather"));
    this.env = new Environment(this.scene);
    this.env.onThunder = (s) => this.audio.thunder(s);
    const q = QUALITY[settings.quality];
    this.tiles = new TileManager(this.parts, world, this.budget(settings));
    void q;
    this.scene.add(this.tiles.root, this.water.mesh);
    this.ambient = new Ambient((x, z) => this.generator.world.baseHeight(x, z) < -1.2);
    this.scene.add(this.ambient.root);
    this.rig = new CameraRig(this.camera, (x, z) => this.generator.world.height(x + this.origin.x, z + this.origin.y));
    this.rig.setMode(settings.camera);
    this.buildTram();
    this.journey.sample(this.tmp);
    this.rebase(this.tmp.x, this.tmp.z);
    this.applySettings(settings);
    this.resizeObs = new ResizeObserver(this.resize);
    this.resizeObs.observe(host);
    this.resize();
    document.addEventListener("visibilitychange", this.visibility);
    // Automation hook for visual regression scripts (?debug in the URL).
    if (new URLSearchParams(location.search).has("debug")) (globalThis as unknown as { __slowerr: Game }).__slowerr = this;
    this.frameId = requestAnimationFrame(this.frame);
  }
  /** Debug/automation: orbit camera angles. */
  debugOrbit(yaw: number, pitch: number, zoom: number) {
    this.rig.setMode("orbit");
    this.rig.yaw = yaw;
    this.rig.pitch = pitch;
    this.rig.zoom = zoom;
  }
  private budget(s: Settings) {
    const q = QUALITY[s.quality];
    return { nearRadius: q.near * Math.min(1.2, s.drawDistance), midRadius: q.mid * s.drawDistance, farRadius: q.far * s.drawDistance, shadows: s.shadows !== "off", buildMs: q.buildMs };
  }
  private buildTram() {
    this.tram?.dispose();
    this.tram = new TramModel(TRAMS[this.settings.tram]);
    this.scene.add(this.tram.root);
  }
  applySettings(s: Settings) {
    const prev = this.settings;
    this.settings = { ...s };
    const q = QUALITY[s.quality];
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, q.pixelRatio) * s.renderScale);
    this.renderer.shadowMap.enabled = s.shadows !== "off";
    const size = s.shadows === "high" ? q.shadowMap : Math.min(2048, q.shadowMap / 2);
    if (this.env.sun.shadow.mapSize.x !== size) {
      this.env.sun.shadow.map?.dispose();
      this.env.sun.shadow.map = null;
      this.env.sun.shadow.mapSize.set(size, size);
    }
    const b = this.budget(s);
    const shadowChange = this.tiles.budget.shadows !== b.shadows;
    this.tiles.budget = b;
    if (shadowChange) this.tiles.setShadows(b.shadows);
    if (prev.shadows !== s.shadows)
      this.scene.traverse((o) => {
        if (o instanceof THREE.Mesh) for (const m of Array.isArray(o.material) ? o.material : [o.material]) m.needsUpdate = true;
      });
    this.camera.far = b.farRadius * 1.25 + 500;
    this.camera.updateProjectionMatrix();
    if (prev.tram !== s.tram) this.buildTram();
    this.rig.setMode(s.camera);
    this.ambient.population = s.population;
    this.ambient.traffic = s.traffic;
    this.audio.setMix({ master: s.master, vehicle: s.vehicle, ambience: s.ambience, effects: s.effects, announcements: s.announcements });
    if (s.timeMode === "fixed") this.hour = s.hour;
  }
  setPaused(p: boolean) {
    this.paused = p;
    if (p) this.acc = 0;
  }
  setPhoto(on: boolean) {
    this.photo = on;
  }
  setHour(h: number) {
    this.hour = ((h % 24) + 24) % 24;
  }
  setThrottle(t: number) {
    this.throttle = t;
  }
  setFly(f: number, r: number, u: number, fast: boolean) {
    this.flyInput = { f, r, u, fast };
  }
  drag(dx: number, dy: number) {
    this.rig.drag(dx, this.settings.invertY ? -dy : dy);
  }
  wheel(d: number) {
    this.rig.wheel(d);
  }
  chooseRoute(index: number | null) {
    this.journey.choice = index;
  }
  async startAudio() {
    await this.audio.start();
    this.audio.setMix({ master: this.settings.master, vehicle: this.settings.vehicle, ambience: this.settings.ambience, effects: this.settings.effects, announcements: this.settings.announcements });
  }
  bell() {
    void this.startAudio().then(() => this.audio.bell());
  }
  /** Teleport the tram to a saved place (favourites, map). */
  teleport(save: JourneySave) {
    const fresh = new Journey(this.generator.rail, save);
    this.journey.leg = fresh.leg;
    this.journey.pos = fresh.pos;
    this.journey.choice = null;
    this.state.speed = 0;
    this.state.dwell = 0;
    this.ready = false;
    this.journey.sample(this.tmp);
    this.rebase(this.tmp.x, this.tmp.z);
  }
  /** Jump to the nearest station of a map location. */
  teleportNear(x: number, z: number) {
    const rail = this.generator.rail;
    const nodes = rail.nodesNear(x - 3000, z - 3000, x + 3000, z + 3000).filter((n) => rail.neighbours(n).length > 0);
    nodes.sort((a, b) => Math.hypot(a.x - x, a.z - z) - Math.hypot(b.x - x, b.z - z));
    const n = nodes[0];
    if (!n) return false;
    const end = junction(rail, n).ends[0];
    this.teleport({ a: end.edge.a.key, b: end.edge.b.key, dir: end.atA ? 1 : -1, pos: 40 });
    return true;
  }
  save(): JourneySave | null {
    return this.journey.save();
  }
  /** Render a still at a higher pixel ratio and return a PNG data URL. */
  capture(scale = 2): string {
    const pr = this.renderer.getPixelRatio();
    this.renderer.setPixelRatio(Math.min(4, pr * scale));
    this.resize();
    this.renderer.render(this.scene, this.camera);
    const url = this.renderer.domElement.toDataURL("image/png");
    this.renderer.setPixelRatio(pr);
    this.resize();
    return url;
  }
  private rebase(x: number, z: number) {
    const ox = Math.round(x / ORIGIN_GRID) * ORIGIN_GRID, oz = Math.round(z / ORIGIN_GRID) * ORIGIN_GRID;
    const delta = new THREE.Vector3(ox - this.origin.x, 0, oz - this.origin.y);
    this.origin.set(ox, oz);
    this.tiles.rebase(ox, oz);
    this.rig.rebase(delta);
  }
  private resize = () => {
    const w = this.host.clientWidth, h = this.host.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  };
  private contextLost = (e: Event) => {
    e.preventDefault();
    this.lost = true;
    cancelAnimationFrame(this.frameId);
    this.cb.error("The graphics context was interrupted. Reload to continue your journey — your progress is saved.");
  };
  private visibility = () => {
    cancelAnimationFrame(this.frameId);
    this.last = 0;
    this.acc = 0;
    if (!document.hidden && !this.disposed && !this.lost) this.frameId = requestAnimationFrame(this.frame);
  };
  private season(): Season {
    if (this.settings.season !== "auto") return this.settings.season;
    const m = new Date().getMonth();
    return SEASONS[Math.floor(((m + 10) % 12) / 3)];
  }
  private frame = (now: number) => {
    if (this.disposed || this.lost) return;
    const dt = this.last ? Math.min((now - this.last) / 1000, 0.1) : 1 / 60;
    this.last = now;
    this.frameMsAvg = this.frameMsAvg * 0.95 + dt * 1000 * 0.05;
    const s = this.settings;
    globals.uTime.value += dt;
    // Time of day
    if (!this.paused || this.photo) {
      if (s.timeMode === "cycle") this.hour = (this.hour + (dt * 24) / (s.dayMinutes * 60)) % 24;
      else if (s.timeMode === "realtime") {
        const d = new Date();
        this.hour = d.getHours() + d.getMinutes() / 60 + d.getSeconds() / 3600;
      }
    }
    // Weather
    const season = this.season();
    if (s.weather === "auto") {
      this.weatherTimer -= dt;
      if (this.weatherTimer <= 0) {
        this.weatherTimer = 150 + this.weatherRng() * 240;
        const table: Weather[] =
          season === "winter" ? ["clear", "cloudy", "overcast", "snow", "snow", "fog"] : season === "autumn" ? ["clear", "cloudy", "overcast", "fog", "lightRain", "heavyRain", "storm"] : ["clear", "clear", "clear", "cloudy", "cloudy", "lightRain", "overcast", "storm"];
        this.weather = table[Math.floor(this.weatherRng() * table.length)];
      }
    } else this.weather = s.weather;
    const weather = s.weatherEffects ? this.weather : this.weather === "fog" ? "cloudy" : this.weather;
    // Simulation (fixed step) once the immediate surroundings are ready.
    const spec = TRAMS[s.tram];
    const input = { mode: s.mode, cruise: s.cruise, limit: s.limit, throttle: this.throttle, stopAtStations: s.stopAtStations };
    if (!this.paused && this.ready) {
      this.acc += dt;
      let steps = 0;
      while (this.acc >= 1 / 60 && steps++ < 8) {
        const ev = stepTram(this.state, this.journey, spec, input, 1 / 60);
        if ("junction" in ev && ev.junction) this.cb.notice(`Through ${ev.junction}`);
        if ("reversed" in ev && ev.reversed) this.cb.notice("End of the line — the driver changes ends.");
        if ("arrived" in ev && ev.arrived) this.cb.notice(`Arrived at ${ev.arrived}`);
        this.acc -= 1 / 60;
      }
    }
    // Tram pose
    this.journey.sample(this.tmp);
    const p = this.tmp;
    if (Math.hypot(p.x - this.origin.x, p.z - this.origin.y) > ORIGIN_GRID * 2) this.rebase(p.x, p.z);
    let offset = 0;
    const gap = 0.6;
    const sec = this.tram.sections;
    for (let i = 0; i < sec.length; i++) {
      const L = sec[i].length;
      const fr = this.journey.sampleBehind(offset + Math.min(1.8, L * 0.25), this.tmp2);
      const fx = fr.x, fy = fr.y, fz = fr.z;
      const rr = this.journey.sampleBehind(offset + L - Math.min(1.8, L * 0.25), this.tmp2);
      const cx = (fx + rr.x) / 2, cy = (fy + rr.y) / 2, cz = (fz + rr.z) / 2;
      const g = sec[i].group;
      g.position.set(cx - this.origin.x, cy + 0.12, cz - this.origin.y);
      g.rotation.set(0, 0, 0);
      g.rotation.order = "YXZ";
      g.rotation.y = Math.atan2(fx - rr.x, fz - rr.z);
      g.rotation.x = -Math.atan2(fy - rr.y, Math.hypot(fx - rr.x, fz - rr.z));
      offset += L + gap;
    }
    this.journey.sample(this.tmp);
    const flag = this.journey.flag();
    const doorSide = 0;
    this.tram.animate(this.state.doors, this.state.distance, doorSide);
    this.tram.root.visible = s.camera !== "cab" || this.photo;
    // Camera
    const len = tramLength(spec);
    const posR = new THREE.Vector3(p.x - this.origin.x, p.y, p.z - this.origin.y);
    const ahead = this.journey.sampleAhead(30, this.tmp2);
    const aheadR = new THREE.Vector3(ahead.x - this.origin.x, ahead.y, ahead.z - this.origin.y);
    const back = this.journey.sampleBehind(len, emptySample());
    const pose: VehiclePose = {
      pos: posR,
      forward: new THREE.Vector3(p.dx, p.grade, p.dz).normalize(),
      speed: this.state.speed,
      inTunnel: flag === 2,
      behind: new THREE.Vector3(back.x - this.origin.x, back.y, back.z - this.origin.y),
      ahead: aheadR,
      length: len,
    };
    if (this.rig.mode !== s.camera && !this.photo && this.rig.mode !== "orbit") this.rig.setMode(s.camera);
    if (this.photo && this.rig.mode !== "free") this.rig.setMode("free");
    this.rig.sideRoom = this.journey.urbanity() > 0.3 ? 4.6 : 8;
    this.rig.fly(dt, this.flyInput.f, this.flyInput.r, this.flyInput.u, this.flyInput.fast);
    this.rig.update(dt, pose, { fov: s.fov, distance: s.camDistance, height: s.camHeight, reducedMotion: s.reducedMotion });
    // Streaming: predict ahead along the line.
    const lead = Math.min(260, this.state.speed * 14);
    const pred = this.journey.sampleAhead(lead, this.tmp2);
    const camW = new THREE.Vector3(this.camera.position.x + this.origin.x, 0, this.camera.position.z + this.origin.y);
    const focusX = this.rig.mode === "free" ? camW.x : pred.x, focusZ = this.rig.mode === "free" ? camW.z : pred.z;
    const nearReady = this.tiles.update(focusX, focusZ, this.rig.mode === "free" ? camW.x : p.x, this.rig.mode === "free" ? camW.z : p.z);
    if (!this.ready && nearReady) this.ready = true;
    // Environment
    const q = QUALITY[s.quality];
    this.env.setSeason(season);
    this.env.update(dt, this.hour, weather, season, posR, this.camera.position, this.tiles.budget.farRadius, s.shadows === "high" ? q.shadowBox : q.shadowBox * 0.75);
    this.water.update(this.camera.position.x, this.camera.position.z, this.origin.x, this.origin.y);
    // Ambient life and passengers
    this.ambient.sync(this.tiles.live.values());
    const stops = this.journey.stopsAhead();
    const nextStop = stops[0];
    if (nextStop && nextStop.distance < 160 && s.stopAtStations && s.mode === "auto") {
      const at = this.journey.sampleAhead(nextStop.distance, emptySample());
      const side = nextStop.stop.side * (this.journey.leg.kind === "edge" ? this.journey.leg.dir : 1);
      const nx = -at.dz * side, nz = at.dx * side;
      const pts = [];
      const r = rng(hashString(nextStop.stop.name));
      for (let k = 0; k < 3 + Math.floor(r() * 5 * s.population); k++) {
        const along = (r() - 0.5) * 16;
        pts.push({ x: at.x + nx * (3.2 + r() * 0.8) + at.dx * along - this.origin.x, y: at.y + 0.3, z: at.z + nz * (3.2 + r() * 0.8) + at.dz * along - this.origin.y });
      }
      this.ambient.setPlatform(pts);
    }
    if (this.state.dwell > 0 && this.state.doors > 0.5 && this.boardedAt !== this.state.stopName) {
      this.boardedAt = this.state.stopName;
      const nx = -p.dz, nz = p.dx;
      const side = (stops[0]?.stop.side ?? 1) * (this.journey.leg.kind === "edge" ? this.journey.leg.dir : 1);
      this.ambient.board({ x: p.x + nx * side * 1.4 - this.origin.x, y: p.y + 0.3, z: p.z + nz * side * 1.4 - this.origin.y }, { x: nx * side, z: nz * side });
    }
    if (this.state.dwell === 0 && this.boardedAt) {
      this.boardedAt = "";
      this.ambient.setPlatform(null);
    }
    this.ambient.update(dt, globals.uTime.value, this.origin, this.env.snapshot.night, this.env.snapshot.rain, posR);
    // Sounds
    if (this.state.doors > 0.05 && this.lastDoors <= 0.05) this.audio.doors(true);
    if (this.state.doors < 0.95 && this.lastDoors >= 0.95) this.audio.doors(false);
    this.lastDoors = this.state.doors;
    const world = this.generator.world;
    const urban = this.journey.urbanity();
    this.audio.update(dt, {
      speed: this.state.speed, accel: this.state.accel, urban: Math.min(1, urban * 1.3), water: world.waterNear(p.x, p.z, 120) ? 1 : 0,
      forest: world.forest(p.x, p.z), night: this.env.snapshot.night, rain: this.env.snapshot.rain, wind: this.env.snapshot.wind,
      tunnel: flag === 2, interior: s.camera === "cab", distance: this.state.distance,
    });
    if (nextStop && nextStop.distance < 300 && this.announced !== nextStop.stop.name && s.stopAtStations && s.mode === "auto") {
      this.announced = nextStop.stop.name;
      this.audio.announce(`Next stop: ${nextStop.stop.name}.`);
    }
    // Destination sign
    const nextNode = this.journey.nextNode();
    const from = this.journey.prevNode();
    this.tram.setSign(lineNumber(from.key, nextNode.key), nextNode.name);
    this.renderer.render(this.scene, this.camera);
    // Telemetry at 4 Hz (React never sees per-frame state).
    this.frames++;
    this.reportT += dt;
    if (this.reportT >= 0.25) {
      this.report(p, flag, nextStop);
      this.reportT = 0;
      this.frames = 0;
    }
    this.frameId = requestAnimationFrame(this.frame);
  };
  private autosaveT = 0;
  private report(p: Sample, flag: number, nextStop: ReturnType<Journey["stopsAhead"]>[number] | undefined) {
    const world = this.generator.world;
    const d = world.districtAt(p.x, p.z);
    const s = d.settlement;
    const up = this.journey.leg.kind === "edge" ? this.journey.upcoming() : null;
    const options: RouteChoice[] = (up?.options ?? []).map((o) => ({ index: o.index, destination: o.destination, direction: o.direction, degrees: Math.round(o.turnDegrees), tier: o.connector.to.other.settlement?.tier ?? 0 }));
    const info = this.renderer.info;
    const heading = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][(Math.round(((Math.atan2(p.dx, -p.dz) * 180) / Math.PI + 360) / 45) % 8 + 8) % 8];
    const total = this.tiles.desired(p.x, p.z).size;
    const mem = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
    this.cb.telemetry({
      ready: this.ready,
      loading: Math.min(1, this.tiles.live.size / Math.max(1, total)),
      speed: this.state.speed,
      allowed: this.state.allowed,
      distance: this.state.distance,
      elapsed: this.state.elapsed,
      fps: this.frameMsAvg > 0 ? 1000 / this.frameMsAvg : 0,
      frameMs: this.frameMsAvg,
      place: s ? s.name : "Open countryside",
      district: s && d.d < 1.05 ? districtName(d.kind, s.hash + Math.floor(d.d * 4) + (Math.round(Math.atan2(p.z - s.z, p.x - s.x) * 2) & 7)) : flag === 1 ? "On the viaduct" : flag === 2 ? "In the tunnel" : world.forest(p.x, p.z) > 0.5 ? "Through the woods" : "Fields and hedgerows",
      tier: s ? TIER_NAMES[s.tier] : "",
      line: `${lineNumber(this.journey.prevNode().key, this.journey.nextNode().key)} · ${this.journey.prevNode().name} – ${this.journey.nextNode().name}`,
      heading,
      nextNode: this.journey.nextNode().name,
      junctionDistance: this.journey.leg.kind === "edge" ? this.journey.remaining() : 0,
      options,
      choice: this.journey.choice,
      autoChoice: up ? this.journey.autoChoice(up.options) : -1,
      nextStop: nextStop?.stop.name ?? "",
      nextStopDistance: nextStop?.distance ?? Infinity,
      stopName: this.state.stopName,
      dwell: this.state.dwell,
      hour: this.hour,
      weather: this.weather,
      season: this.season(),
      shot: this.rig.shotName,
      tiles: this.tiles.live.size,
      instances: this.tiles.instanceCount(),
      genMs: this.tiles.stats.genMs,
      buildMs: this.tiles.stats.buildMs,
      drawCalls: info.render.calls,
      triangles: info.render.triangles,
      walkers: this.ambient.stats.walkers,
      cars: this.ambient.stats.cars,
      x: p.x,
      z: p.z,
      inTunnel: flag === 2,
      onBridge: flag === 1,
      heapMB: mem ? mem.usedJSHeapSize / 1048576 : 0,
    });
    this.autosaveT += 0.25;
    if (this.autosaveT > 10) {
      this.autosaveT = 0;
      this.cb.autosave(this.journey.save(), this.state.distance, this.state.elapsed, this.hour);
    }
  }
  get distance() {
    return this.state.distance;
  }
  get elapsed() {
    return this.state.elapsed;
  }
  restoreStats(distance: number, elapsed: number) {
    this.state.distance = distance;
    this.state.elapsed = elapsed;
  }
  get currentHour() {
    return this.hour;
  }
  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.frameId);
    this.resizeObs.disconnect();
    document.removeEventListener("visibilitychange", this.visibility);
    this.renderer.domElement.removeEventListener("webglcontextlost", this.contextLost);
    this.tiles.dispose();
    this.ambient.dispose();
    this.tram.dispose();
    this.env.dispose();
    this.water.dispose();
    this.parts.dispose();
    this.audio.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
export const WEATHER_NAMES: Record<Weather, string> = { clear: "Clear", cloudy: "Fair clouds", overcast: "Overcast", fog: "Fog", lightRain: "Light rain", heavyRain: "Heavy rain", snow: "Snow", storm: "Storm" };
export { WEATHERS };
/** Stable two-digit line number for a pair of nodes. */
export function lineNumber(a: string, b: string) {
  const k = a < b ? a + b : b + a;
  return String((hashString(k) % 89) + 1).padStart(2, "0");
}
