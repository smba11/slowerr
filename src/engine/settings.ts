import type { CameraMode } from "../render/camera";
import { CAMERA_MODES } from "../render/camera";
import type { Season, Weather } from "../render/environment";
import { SEASONS, WEATHERS } from "../render/environment";
import type { DriveMode, TramKind } from "../sim/tram";
import { TRAM_KINDS } from "../sim/tram";
import { sanitizeWorld, type WorldConfig } from "../world/config";
import type { JourneySave } from "../sim/journey";

export type Quality = "low" | "balanced" | "high" | "ultra";
export type TimeMode = "cycle" | "realtime" | "fixed";
export interface Settings {
  // Driving
  mode: DriveMode;
  cruise: number; // km/h
  limit: number; // km/h
  stopAtStations: boolean;
  tram: TramKind;
  // Camera
  camera: CameraMode;
  fov: number;
  camDistance: number;
  camHeight: number;
  // Environment
  timeMode: TimeMode;
  hour: number;
  dayMinutes: number; // real minutes per in-game day in cycle mode
  weather: Weather | "auto";
  season: Season | "auto";
  // Graphics
  quality: Quality;
  drawDistance: number; // 0.6 … 1.6
  shadows: "off" | "low" | "high";
  renderScale: number; // 0.5 … 1
  weatherEffects: boolean;
  population: number; // 0 … 1.5
  traffic: number; // 0 … 1.5
  // Audio
  master: number;
  vehicle: number;
  ambience: number;
  effects: number;
  announcements: boolean;
  // Interface & accessibility
  hud: "full" | "minimal";
  units: "kmh" | "mph";
  reducedMotion: boolean;
  showStats: boolean;
  invertY: boolean;
}
export const DEFAULT_SETTINGS: Settings = {
  mode: "auto",
  cruise: 45,
  limit: 70,
  stopAtStations: true,
  tram: "heritage",
  camera: "chase",
  fov: 50,
  camDistance: 1,
  camHeight: 1,
  timeMode: "cycle",
  hour: 16.5,
  dayMinutes: 40,
  weather: "auto",
  season: "summer",
  quality: "balanced",
  drawDistance: 1,
  shadows: "low",
  renderScale: 1,
  weatherEffects: true,
  population: 1,
  traffic: 1,
  master: 0.8,
  vehicle: 0.8,
  ambience: 0.7,
  effects: 0.8,
  announcements: false,
  hud: "full",
  units: "kmh",
  reducedMotion: false,
  showStats: false,
  invertY: false,
};
export const QUALITY: Record<Quality, { near: number; mid: number; far: number; pixelRatio: number; shadowMap: number; shadowBox: number; buildMs: number }> = {
  low: { near: 200, mid: 420, far: 1700, pixelRatio: 1, shadowMap: 1024, shadowBox: 70, buildMs: 4 },
  balanced: { near: 280, mid: 600, far: 2600, pixelRatio: 1.25, shadowMap: 2048, shadowBox: 90, buildMs: 6 },
  high: { near: 360, mid: 780, far: 3400, pixelRatio: 1.75, shadowMap: 2048, shadowBox: 110, buildMs: 8 },
  ultra: { near: 460, mid: 980, far: 4400, pixelRatio: 2, shadowMap: 4096, shadowBox: 140, buildMs: 10 },
};
export function sanitizeSettings(input: unknown): Settings {
  const s = { ...DEFAULT_SETTINGS, ...(typeof input === "object" && input ? (input as Partial<Settings>) : {}) };
  const num = (v: unknown, d: number, lo: number, hi: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
  const one = <T,>(v: unknown, list: readonly T[], d: T) => (list.includes(v as T) ? (v as T) : d);
  const bool = (v: unknown, d: boolean) => (typeof v === "boolean" ? v : d);
  const D = DEFAULT_SETTINGS;
  return {
    mode: one(s.mode, ["auto", "cruise", "manual"] as const, D.mode),
    cruise: num(s.cruise, D.cruise, 0, 90),
    limit: num(s.limit, D.limit, 10, 90),
    stopAtStations: bool(s.stopAtStations, D.stopAtStations),
    tram: one(s.tram, TRAM_KINDS, D.tram),
    camera: one(s.camera, CAMERA_MODES, D.camera),
    fov: num(s.fov, D.fov, 30, 90),
    camDistance: num(s.camDistance, 1, 0.5, 2.5),
    camHeight: num(s.camHeight, 1, 0.4, 2.5),
    timeMode: one(s.timeMode, ["cycle", "realtime", "fixed"] as const, D.timeMode),
    hour: num(s.hour, D.hour, 0, 24),
    dayMinutes: num(s.dayMinutes, D.dayMinutes, 2, 240),
    weather: one(s.weather, ["auto", ...WEATHERS] as const, D.weather),
    season: one(s.season, ["auto", ...SEASONS] as const, D.season),
    quality: one(s.quality, ["low", "balanced", "high", "ultra"] as const, D.quality),
    drawDistance: num(s.drawDistance, 1, 0.6, 1.6),
    shadows: one(s.shadows, ["off", "low", "high"] as const, D.shadows),
    renderScale: num(s.renderScale, 1, 0.5, 1),
    weatherEffects: bool(s.weatherEffects, true),
    population: num(s.population, 1, 0, 1.5),
    traffic: num(s.traffic, 1, 0, 1.5),
    master: num(s.master, D.master, 0, 1),
    vehicle: num(s.vehicle, D.vehicle, 0, 1),
    ambience: num(s.ambience, D.ambience, 0, 1),
    effects: num(s.effects, D.effects, 0, 1),
    announcements: bool(s.announcements, D.announcements),
    hud: one(s.hud, ["full", "minimal"] as const, D.hud),
    units: one(s.units, ["kmh", "mph"] as const, D.units),
    reducedMotion: bool(s.reducedMotion, false),
    showStats: bool(s.showStats, false),
    invertY: bool(s.invertY, false),
  };
}

export interface Favorite {
  name: string;
  at: JourneySave;
  savedAt: number;
}
export interface Postcard {
  place: string;
  seed: string;
  hour: number;
  weather: string;
  takenAt: number;
}
export interface SaveGame {
  version: 2;
  world: WorldConfig;
  journey: JourneySave | null;
  distance: number;
  elapsed: number;
  hour: number;
  favorites: Favorite[];
  postcards: Postcard[];
}
const SETTINGS_KEY = "slowerr:settings:v2";
const SAVE_KEY = "slowerr:save:v2";
export function loadSettings(): Settings {
  try {
    return sanitizeSettings(JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}"));
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}
export function storeSettings(s: Settings) {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
  } catch {
    /* storage may be unavailable */
  }
}
export function loadSave(): SaveGame | null {
  try {
    const raw = JSON.parse(localStorage.getItem(SAVE_KEY) || "null");
    return sanitizeSave(raw);
  } catch {
    return null;
  }
}
export function sanitizeSave(raw: unknown): SaveGame | null {
  if (!raw || typeof raw !== "object" || (raw as SaveGame).version !== 2) return null;
  const r = raw as SaveGame;
  const j = r.journey;
  const journey =
    j && typeof j.a === "string" && typeof j.b === "string" && (j.dir === 1 || j.dir === -1) && Number.isFinite(j.pos) ? { a: j.a, b: j.b, dir: j.dir, pos: j.pos } : null;
  return {
    version: 2,
    world: sanitizeWorld(r.world),
    journey,
    distance: Number.isFinite(r.distance) ? r.distance : 0,
    elapsed: Number.isFinite(r.elapsed) ? r.elapsed : 0,
    hour: Number.isFinite(r.hour) ? ((r.hour % 24) + 24) % 24 : DEFAULT_SETTINGS.hour,
    favorites: Array.isArray(r.favorites) ? r.favorites.filter((f) => f && typeof f.name === "string" && f.at).slice(0, 50) : [],
    postcards: Array.isArray(r.postcards) ? r.postcards.slice(-40) : [],
  };
}
export function storeSave(s: SaveGame) {
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify(s));
  } catch {
    /* storage may be unavailable */
  }
}
export function clearSave() {
  try {
    localStorage.removeItem(SAVE_KEY);
  } catch {
    /* ignore */
  }
}
