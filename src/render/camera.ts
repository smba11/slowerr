import * as THREE from "three";

export type CameraMode = "chase" | "cab" | "cinematic" | "orbit" | "free";
export const CAMERA_MODES: CameraMode[] = ["chase", "cab", "cinematic", "orbit", "free"];
export interface CameraPrefs {
  fov: number;
  distance: number; // chase/orbit distance multiplier 0.5 … 2
  height: number; // chase height multiplier 0.5 … 2
  reducedMotion: boolean;
}
export interface VehiclePose {
  /** Render-space position of the vehicle front section (ground level). */
  pos: THREE.Vector3;
  forward: THREE.Vector3;
  speed: number;
  inTunnel: boolean;
  /** Point behind the vehicle along its path, for cinematic framing. */
  behind: THREE.Vector3;
  ahead: THREE.Vector3;
  length: number;
}
type Shot = "trackside" | "aerial" | "side" | "front" | "crane" | "street";
const SHOTS: Shot[] = ["trackside", "aerial", "side", "street", "front", "crane"];

/**
 * Camera director: smoothed chase, driver's cab, an automatic cinematic
 * director, a mouse orbit and a free-flying photo camera. All transitions are
 * damped; terrain is never entered (except along tunnel interiors).
 */
export class CameraRig {
  mode: CameraMode = "chase";
  private pos = new THREE.Vector3();
  private look = new THREE.Vector3();
  private desiredPos = new THREE.Vector3();
  private desiredLook = new THREE.Vector3();
  private init = false;
  private transition = 0;
  // orbit/free state
  yaw = 0;
  pitch = 0.35;
  zoom = 1;
  private freePos = new THREE.Vector3();
  private freeYaw = 0;
  private freePitch = -0.1;
  // cinematic state
  private shot: Shot = "aerial";
  private shotTime = 0;
  private shotIndex = 0;
  private anchor = new THREE.Vector3();
  private sideSign = 1;
  constructor(readonly camera: THREE.PerspectiveCamera, private ground: (x: number, z: number) => number) {}
  setMode(mode: CameraMode) {
    if (mode === this.mode) return;
    if (mode === "free") {
      this.freePos.copy(this.camera.position);
      const dir = new THREE.Vector3();
      this.camera.getWorldDirection(dir);
      this.freeYaw = Math.atan2(dir.x, dir.z);
      this.freePitch = Math.asin(THREE.MathUtils.clamp(dir.y, -0.99, 0.99));
    }
    if (mode === "cinematic") this.shotTime = 999;
    this.mode = mode;
    this.transition = 1;
  }
  rebase(delta: THREE.Vector3) {
    this.pos.sub(delta);
    this.look.sub(delta);
    this.freePos.sub(delta);
    this.anchor.sub(delta);
    this.camera.position.sub(delta);
  }
  /** Mouse drag for orbit / free look. */
  drag(dx: number, dy: number) {
    if (this.mode === "free") {
      this.freeYaw -= dx * 0.0035;
      this.freePitch = THREE.MathUtils.clamp(this.freePitch - dy * 0.0035, -1.45, 1.45);
    } else {
      if (this.mode !== "orbit") this.setMode("orbit");
      this.yaw -= dx * 0.005;
      this.pitch = THREE.MathUtils.clamp(this.pitch + dy * 0.004, -0.05, 1.45);
    }
  }
  wheel(delta: number) {
    this.zoom = THREE.MathUtils.clamp(this.zoom * Math.exp(delta * 0.001), 0.35, 12);
  }
  /** Free camera movement input (−1…1 each) in metres/second scale. */
  fly(dt: number, f: number, r: number, u: number, fast: boolean) {
    if (this.mode !== "free") return;
    const speed = (fast ? 60 : 16) * dt;
    const fwd = new THREE.Vector3(Math.sin(this.freeYaw) * Math.cos(this.freePitch), Math.sin(this.freePitch), Math.cos(this.freeYaw) * Math.cos(this.freePitch));
    const right = new THREE.Vector3(-Math.cos(this.freeYaw), 0, Math.sin(this.freeYaw));
    this.freePos.addScaledVector(fwd, f * speed).addScaledVector(right, r * speed);
    this.freePos.y += u * speed;
  }
  /** Lateral offset for trackside shots (smaller in streets so we stay out of buildings). */
  sideRoom = 7;
  update(dt: number, v: VehiclePose, prefs: CameraPrefs) {
    const cam = this.camera;
    const fwd = v.forward.clone().setY(0).normalize();
    const right = new THREE.Vector3(fwd.z, 0, -fwd.x);
    let fov = prefs.fov;
    let snap = 4;
    switch (this.mode) {
      case "cab": {
        this.desiredPos.copy(v.pos).addScaledVector(fwd, v.length * 0 + 0.2).setY(v.pos.y + 2.55);
        this.desiredLook.copy(this.desiredPos).addScaledVector(v.forward, 30).setY(this.desiredPos.y - 0.6 + v.forward.y * 30);
        fov = Math.max(prefs.fov, 64);
        snap = 30;
        break;
      }
      case "orbit": {
        const d = 16 * prefs.distance * this.zoom + v.length * 0.4;
        const baseYaw = Math.atan2(fwd.x, fwd.z) + Math.PI + this.yaw;
        this.desiredLook.copy(v.pos).addScaledVector(fwd, -v.length * 0.35).setY(v.pos.y + 2);
        this.desiredPos.set(
          this.desiredLook.x + Math.sin(baseYaw) * Math.cos(this.pitch) * d,
          this.desiredLook.y + Math.sin(this.pitch) * d,
          this.desiredLook.z + Math.cos(baseYaw) * Math.cos(this.pitch) * d,
        );
        snap = 10;
        break;
      }
      case "free": {
        this.desiredPos.copy(this.freePos);
        this.desiredLook.copy(this.freePos).add(new THREE.Vector3(Math.sin(this.freeYaw) * Math.cos(this.freePitch), Math.sin(this.freePitch), Math.cos(this.freeYaw) * Math.cos(this.freePitch)));
        snap = 40;
        break;
      }
      case "cinematic":
        this.cinematic(dt, v, fwd, right, prefs);
        snap = this.shot === "trackside" || this.shot === "street" ? 50 : 2.2;
        fov = this.shot === "trackside" ? prefs.fov * 0.7 : this.shot === "aerial" ? prefs.fov * 0.9 : prefs.fov;
        break;
      default: {
        const tunnel = v.inTunnel;
        const dist = (tunnel ? 9 : 15 + v.length * 0.35) * prefs.distance * this.zoom;
        let height = (tunnel ? 2.6 : 8) * prefs.height * Math.sqrt(this.zoom);
        // Never sit level with the overhead wire and its cantilever arms (5.6–6 m).
        if (!tunnel && height > 4.6 && height < 7.4) height = height < 6 ? 4.6 : 7.4;
        this.desiredPos.copy(v.pos).addScaledVector(fwd, -dist).addScaledVector(right, tunnel ? 0 : -1.6).setY(v.pos.y + height);
        this.desiredLook.copy(v.pos).addScaledVector(fwd, 8).setY(v.pos.y + 2.2);
        snap = 3.5;
      }
    }
    // Keep the camera out of the ground (unless following into a tunnel).
    if (this.mode !== "cab" && !(v.inTunnel && this.mode === "chase")) {
      const g = this.ground(this.desiredPos.x, this.desiredPos.z);
      if (this.desiredPos.y < g + 1.6) this.desiredPos.y = g + 1.6;
    }
    if (this.mode === "free") {
      const g = this.ground(this.freePos.x, this.freePos.z);
      if (this.freePos.y < g + 0.8) this.freePos.y = g + 0.8;
    }
    if (prefs.reducedMotion) snap = Math.min(snap, 6);
    if (!this.init) {
      this.pos.copy(this.desiredPos);
      this.look.copy(this.desiredLook);
      this.init = true;
    }
    // Damped follow; transitions between modes are eased over ~1s.
    this.transition = Math.max(0, this.transition - dt * 1.2);
    const rate = this.transition > 0 ? Math.min(snap, 3) : snap;
    const a = 1 - Math.exp(-dt * rate);
    this.pos.lerp(this.desiredPos, a);
    this.look.lerp(this.desiredLook, Math.min(1, a * 1.4));
    cam.position.copy(this.pos);
    cam.lookAt(this.look);
    const fovA = 1 - Math.exp(-dt * 3);
    cam.fov += (fov - cam.fov) * fovA;
    cam.updateProjectionMatrix();
  }
  private cinematic(dt: number, v: VehiclePose, fwd: THREE.Vector3, right: THREE.Vector3, prefs: CameraPrefs) {
    this.shotTime += dt;
    const dur = this.shot === "trackside" || this.shot === "street" ? 11 : 15;
    const passed = (this.shot === "trackside" || this.shot === "street") && this.anchor.distanceTo(v.pos) > 70 && this.shotTime > 4;
    if (this.shotTime > dur || passed) {
      this.shotIndex = (this.shotIndex + 1) % SHOTS.length;
      this.shot = SHOTS[this.shotIndex];
      if (prefs.reducedMotion && (this.shot === "crane" || this.shot === "trackside")) this.shot = "side";
      this.shotTime = 0;
      this.sideSign = -this.sideSign;
      // Fixed shots: place the camera ahead of the tram, beside the line.
      const ahead = Math.max(35, v.speed * 7);
      this.anchor.copy(v.ahead).addScaledVector(fwd, ahead - v.ahead.distanceTo(v.pos)).addScaledVector(right, this.sideSign * (this.shot === "street" ? this.sideRoom * 1.3 : this.sideRoom));
      this.anchor.y = this.ground(this.anchor.x, this.anchor.z) + (this.shot === "street" ? 1.7 : 1.2);
      this.init = false;
    }
    const t = this.shotTime;
    switch (this.shot) {
      case "trackside":
      case "street":
        this.desiredPos.copy(this.anchor);
        this.desiredLook.copy(v.pos).setY(v.pos.y + 2);
        break;
      case "aerial": {
        const ang = t * 0.05 + this.shotIndex;
        this.desiredLook.copy(v.pos).setY(v.pos.y);
        this.desiredPos.copy(v.pos).add(new THREE.Vector3(Math.sin(ang) * 70, 55, Math.cos(ang) * 70));
        break;
      }
      case "side":
        this.desiredPos.copy(v.pos).addScaledVector(right, Math.min(11, this.sideRoom + 1.5) * this.sideSign).addScaledVector(fwd, -v.length * 0.4).setY(v.pos.y + 2.4);
        this.desiredLook.copy(v.pos).addScaledVector(fwd, -v.length * 0.4).setY(v.pos.y + 2);
        break;
      case "front":
        this.desiredPos.copy(v.pos).addScaledVector(fwd, 18).addScaledVector(right, 4 * this.sideSign).setY(v.pos.y + 3.2);
        this.desiredLook.copy(v.pos).setY(v.pos.y + 1.8);
        break;
      case "crane": {
        const h = 4 + Math.min(1, t / dur) * 60;
        this.desiredPos.copy(v.pos).addScaledVector(fwd, -25 - t * 1.5).addScaledVector(right, 8 * this.sideSign).setY(v.pos.y + h);
        this.desiredLook.copy(v.pos).addScaledVector(fwd, 30).setY(v.pos.y);
        break;
      }
    }
  }
  get shotName() {
    return this.mode === "cinematic" ? this.shot : this.mode;
  }
}
