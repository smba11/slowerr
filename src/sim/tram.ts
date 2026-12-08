import type { Journey } from "./journey";

export type DriveMode = "auto" | "cruise" | "manual";
export type TramKind = "heritage" | "modern" | "village" | "articulated";
export interface TramSpec {
  kind: TramKind;
  name: string;
  /** Lengths of each body section, front to back (metres). */
  sections: number[];
  maxSpeed: number; // m/s
  accel: number; // m/s²
  brake: number; // comfortable service braking, m/s²
  livery: [string, string, string];
}
export const TRAMS: Record<TramKind, TramSpec> = {
  heritage: { kind: "heritage", name: "Heritage four-wheeler", sections: [10.5], maxSpeed: 48 / 3.6, accel: 0.75, brake: 1.0, livery: ["#e9b54f", "#c58235", "#f4e4bd"] },
  modern: { kind: "modern", name: "Low-floor city tram", sections: [9, 7, 9], maxSpeed: 70 / 3.6, accel: 1.1, brake: 1.2, livery: ["#e8efe9", "#3f7f78", "#d6dfda"] },
  village: { kind: "village", name: "Village runabout", sections: [7.4], maxSpeed: 42 / 3.6, accel: 0.8, brake: 1.0, livery: ["#d97a5b", "#9a4b3a", "#f4e4bd"] },
  articulated: { kind: "articulated", name: "Articulated express", sections: [8.5, 6, 6, 8.5], maxSpeed: 80 / 3.6, accel: 1.0, brake: 1.1, livery: ["#5d7fb8", "#2f4a73", "#e9eef5"] },
};
export const TRAM_KINDS = Object.keys(TRAMS) as TramKind[];
export const tramLength = (spec: TramSpec) => spec.sections.reduce((a, b) => a + b, 0) + (spec.sections.length - 1) * 0.6;

export interface DriveInput {
  mode: DriveMode;
  /** Cruise target in km/h. */
  cruise: number;
  /** User speed limit in km/h (applies in all modes). */
  limit: number;
  /** Manual throttle −1 (brake) … +1 (power). */
  throttle: number;
  stopAtStations: boolean;
}
export interface TramState {
  speed: number; // m/s
  accel: number; // smoothed m/s²
  distance: number;
  elapsed: number;
  /** Seconds left standing at a platform. */
  dwell: number;
  /** 0 closed … 1 open. */
  doors: number;
  stopName: string;
  lastStopS: string;
  /** Speed the autopilot currently allows (m/s), for the HUD. */
  allowed: number;
  junctionsCrossed: number;
  reverseAfterDwell: boolean;
}
export const createTramState = (): TramState => ({
  speed: 0,
  accel: 0,
  distance: 0,
  elapsed: 0,
  dwell: 0,
  doors: 0,
  stopName: "",
  lastStopS: "",
  allowed: 0,
  junctionsCrossed: 0,
  reverseAfterDwell: false,
});
const LATERAL = 1.05; // comfortable lateral acceleration, m/s²
const DWELL = 11;

/** Fixed-step tram dynamics on the network. Pure apart from mutating state/journey. */
export function stepTram(state: TramState, journey: Journey, spec: TramSpec, input: DriveInput, dt: number) {
  if (!(dt > 0) || !Number.isFinite(dt)) return {};
  state.elapsed += dt;
  const userLimit = Math.max(0, Math.min(spec.maxSpeed, (Number.isFinite(input.limit) ? input.limit : 50) / 3.6));
  // Station dwell: doors open, wait, doors close.
  if (state.dwell > 0) {
    state.dwell = Math.max(0, state.dwell - dt);
    state.doors = state.dwell > 2.2 ? Math.min(1, state.doors + dt / 1.4) : Math.max(0, state.doors - dt / 1.8);
    state.speed = 0;
    state.accel = 0;
    if (state.dwell === 0) {
      state.stopName = "";
      if (state.reverseAfterDwell) {
        state.reverseAfterDwell = false;
        journey.reverse();
        return { reversed: true };
      }
    }
    return {};
  }
  const urban = journey.urbanity();
  const context = urban > 0.18 ? 42 / 3.6 : 72 / 3.6;
  let allowed = Math.min(userLimit, context);
  const b = spec.brake * 0.8;
  // Curves ahead (also respected in cruise mode, as any tram driver would).
  if (input.mode !== "manual") {
    const horizon = (state.speed * state.speed) / (2 * b) + 30;
    for (let d = 0; d <= horizon; d += 6) {
      const k = journey.curvatureAt(journey.pos + d);
      if (k > 1e-4) allowed = Math.min(allowed, Math.sqrt(Math.sqrt(LATERAL / k) ** 2 + 2 * b * d));
    }
  }
  // Terminal ahead: always stop.
  const up = journey.leg.kind === "edge" ? journey.upcoming() : null;
  let stopIn = Infinity;
  let stopName = "";
  if (up && up.options.length === 0) {
    stopIn = journey.remaining() - 2;
    stopName = `${up.junction.node.name} terminus`;
  }
  if (input.stopAtStations && input.mode === "auto") {
    for (const { stop, distance } of journey.stopsAhead()) {
      if (stop.name === state.lastStopS) continue;
      if (distance < stopIn) {
        stopIn = distance;
        stopName = stop.name;
      }
      break;
    }
  }
  if (stopIn < Infinity) {
    allowed = Math.min(allowed, Math.sqrt(2 * b * Math.max(0, stopIn - 0.3)));
    if (stopIn < 1.2 && state.speed < 0.6) {
      state.speed = 0;
      state.dwell = DWELL;
      state.stopName = stopName;
      state.reverseAfterDwell = stopName.endsWith("terminus");
      state.lastStopS = state.reverseAfterDwell ? "" : stopName;
      return { arrived: stopName };
    }
  }
  state.allowed = allowed;
  let target: number;
  let a: number;
  if (input.mode === "manual") {
    const t = Math.max(-1, Math.min(1, input.throttle || 0));
    a = t >= 0 ? t * spec.accel : t * spec.brake * 1.5;
    if (state.speed >= userLimit && a > 0) a = 0;
    if (stopIn < Infinity && state.speed > allowed) a = Math.min(a, -spec.brake);
  } else {
    target = input.mode === "cruise" ? Math.min(allowed, Math.max(0, input.cruise / 3.6)) : Math.min(allowed, input.cruise / 3.6);
    const diff = target - state.speed;
    a = diff > 0 ? Math.min(spec.accel, diff * 1.2) : Math.max(-spec.brake * 1.4, diff * 1.6);
  }
  // Jerk-limited acceleration for smooth starts and stops.
  const jerk = 1.6 * dt;
  state.accel += Math.max(-jerk, Math.min(jerk, a - state.accel));
  const v0 = state.speed;
  state.speed = Math.max(0, Math.min(spec.maxSpeed, v0 + state.accel * dt));
  if (state.speed === 0 && state.accel < 0) state.accel = 0;
  const ds = (v0 + state.speed) * 0.5 * dt;
  state.distance += ds;
  const ev = journey.advance(ds);
  if (ev.junction) state.junctionsCrossed++;
  if (ev.reversed) state.lastStopS = "";
  return ev;
}
