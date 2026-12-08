import { useCallback, useEffect, useRef, useState } from "react";
import { Game, WEATHER_NAMES, type Telemetry } from "../engine/Game";
import {
  clearSave, loadSave, loadSettings, sanitizeSettings, storeSave, storeSettings,
  type Favorite, type SaveGame, type Settings,
} from "../engine/settings";
import { CAMERA_MODES, type CameraMode } from "../render/camera";
import { SEASONS, WEATHERS } from "../render/environment";
import { TRAMS, TRAM_KINDS, type DriveMode } from "../sim/tram";
import { DEFAULT_WORLD, GEOGRAPHIES, sanitizeWorld, type WorldConfig } from "../world/config";
import { Icon } from "./Icon";
import { WorldMap } from "./WorldMap";

const CAMERA_NAMES: Record<CameraMode, string> = { chase: "Chase", cab: "Driver's cab", cinematic: "Cinematic", orbit: "Orbit", free: "Free camera" };
const MODE_NAMES: Record<DriveMode, string> = { auto: "Autodrive", cruise: "Cruise", manual: "Manual" };
const GEO_NAMES = { balanced: "Balanced", coastal: "Coastal", islands: "Islands", lowland: "Lowlands", mountain: "Mountains" };
const SEASON_NAMES = { spring: "Spring", summer: "Summer", autumn: "Autumn", winter: "Winter" };
type Panel = null | "settings" | "world" | "vehicle" | "controls" | "credits";
const RANDOM_WORDS = ["marigold", "lantern", "harbour", "juniper", "pebble", "saffron", "willow", "biscuit", "meadow", "copper", "tidepool", "clementine", "nimbus", "fernhill", "sparrow"];
const randomSeed = () => `${RANDOM_WORDS[Math.floor(Math.random() * RANDOM_WORDS.length)]}-${Math.floor(Math.random() * 900 + 100)}`;
const fmtHour = (h: number) => `${String(Math.floor(h)).padStart(2, "0")}:${String(Math.floor((h % 1) * 60)).padStart(2, "0")}`;
const EMPTY: Telemetry = {
  ready: false, loading: 0, speed: 0, allowed: 0, distance: 0, elapsed: 0, fps: 0, frameMs: 0, place: "", district: "", tier: "", line: "", heading: "N",
  nextNode: "", junctionDistance: 0, options: [], choice: null, autoChoice: -1, nextStop: "", nextStopDistance: Infinity, stopName: "", dwell: 0, hour: 12,
  weather: "clear", season: "summer", shot: "", tiles: 0, instances: 0, genMs: 0, buildMs: 0, drawCalls: 0, triangles: 0, walkers: 0, cars: 0, x: 0, z: 0,
  inTunnel: false, onBridge: false, heapMB: 0,
};

export function App() {
  const host = useRef<HTMLDivElement>(null);
  const game = useRef<Game | null>(null);
  const [settings, setSettings] = useState<Settings>(loadSettings);
  const [save, setSave] = useState<SaveGame | null>(loadSave);
  const urlSeed = new URLSearchParams(location.search).get("seed")?.slice(0, 64);
  const [world, setWorld] = useState<WorldConfig>(() => sanitizeWorld(urlSeed ? { ...(loadSave()?.world ?? DEFAULT_WORLD), seed: urlSeed } : loadSave()?.world ?? DEFAULT_WORLD));
  const [worldDraft, setWorldDraft] = useState<WorldConfig>(world);
  const [worldKey, setWorldKey] = useState(0);
  const [t, setT] = useState<Telemetry>(EMPTY);
  const [menu, setMenu] = useState(true);
  const [panel, setPanel] = useState<Panel>(null);
  const [tab, setTab] = useState("drive");
  const [mapOpen, setMapOpen] = useState(false);
  const [photo, setPhoto] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [paused, setPaused] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [favorites, setFavorites] = useState<Favorite[]>(() => loadSave()?.favorites ?? []);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const tRef = useRef(t);
  tRef.current = t;
  const update = useCallback((patch: Partial<Settings>) => setSettings((s) => sanitizeSettings({ ...s, ...patch })), []);

  // Create the game for the current world (and on "new world").
  useEffect(() => {
    if (!host.current) return;
    let alive = true;
    const resume = save && save.world.seed === world.seed && JSON.stringify(save.world) === JSON.stringify(world) ? save : null;
    try {
      const g = new Game(host.current, world, settingsRef.current, resume?.journey ?? null, resume?.hour ?? null, {
        telemetry: (tel) => alive && setT(tel),
        error: (m) => alive && setError(m),
        notice: (m) => alive && setNotice(m),
        autosave: (journey, distance, elapsed, hour) => {
          setFavorites((fav) => {
            const s: SaveGame = { version: 2, world, journey, distance, elapsed, hour, favorites: fav, postcards: loadSave()?.postcards ?? [] };
            storeSave(s);
            return fav;
          });
        },
      });
      if (resume) g.restoreStats(resume.distance, resume.elapsed);
      game.current = g;
    } catch (e) {
      queueMicrotask(() => alive && setError(`Your browser could not start the 3D world. Try enabling hardware acceleration and reloading. ${e instanceof Error ? e.message : ""}`));
    }
    const url = new URL(location.href);
    url.searchParams.set("seed", world.seed);
    history.replaceState(null, "", url);
    return () => {
      alive = false;
      game.current?.dispose();
      game.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [worldKey]);
  // Push settings to the game and persist.
  useEffect(() => {
    const g = game.current;
    // On the title screen the world keeps rolling under a cinematic camera.
    g?.applySettings(menu ? { ...settings, camera: "cinematic", mode: "auto" } : settings);
    storeSettings(settings);
  }, [settings, menu]);
  const dialogOpen = panel !== null;
  useEffect(() => {
    game.current?.setPaused((paused || (dialogOpen && !menu)) && !photo);
  }, [paused, dialogOpen, menu, photo]);
  useEffect(() => {
    game.current?.setPhoto(photo);
  }, [photo]);
  useEffect(() => {
    if (!notice) return;
    const id = setTimeout(() => setNotice(""), 3200);
    return () => clearTimeout(id);
  }, [notice]);

  const persist = useCallback(
    (fav: Favorite[]) => {
      const g = game.current;
      storeSave({ version: 2, world, journey: g?.save() ?? null, distance: g?.distance ?? 0, elapsed: g?.elapsed ?? 0, hour: g?.currentHour ?? 12, favorites: fav, postcards: loadSave()?.postcards ?? [] });
    },
    [world],
  );
  const addFavorite = useCallback(() => {
    const at = game.current?.save();
    if (!at) return setNotice("Favourites can be saved between junctions.");
    const name = tRef.current.district ? `${tRef.current.place} · ${tRef.current.district}` : tRef.current.place;
    setFavorites((f) => {
      const next = [...f, { name, at, savedAt: Date.now() }].slice(-50);
      persist(next);
      return next;
    });
    setNotice(`Saved “${name}” to favourites.`);
  }, [persist]);
  const pickRoute = useCallback((dir: -1 | 1) => {
    const opts = tRef.current.options;
    if (opts.length < 2) return;
    const cur = tRef.current.choice ?? tRef.current.autoChoice;
    const next = Math.max(0, Math.min(opts.length - 1, cur + dir));
    game.current?.chooseRoute(next);
  }, []);
  const startJourney = (fresh: boolean) => {
    void game.current?.startAudio();
    if (fresh) {
      clearSave();
      setSave(null);
    }
    setMenu(false);
    setPanel(null);
  };
  const capture = (scale: number) => {
    const g = game.current;
    if (!g) return;
    const url = g.capture(scale);
    const a = document.createElement("a");
    a.href = url;
    a.download = `slowerr-${world.seed}-${t.place.replace(/\s+/g, "-").toLowerCase()}-${fmtHour(t.hour).replace(":", "")}.png`;
    a.click();
    const s = loadSave();
    if (s) {
      s.postcards = [...s.postcards, { place: `${t.place} · ${t.district}`, seed: world.seed, hour: t.hour, weather: t.weather, takenAt: Date.now() }].slice(-40);
      storeSave(s);
    }
    setNotice("Postcard saved to your downloads.");
  };

  // Keyboard, mouse and gamepad input.
  useEffect(() => {
    const keys = new Set<string>();
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLElement && e.target.closest("input,select,textarea")) return;
      const k = e.key.toLowerCase();
      if (e.type === "keyup") {
        keys.delete(k);
        return;
      }
      if ([" ", "arrowup", "arrowdown", "arrowleft", "arrowright", "tab"].includes(k)) e.preventDefault();
      if (keys.has(k)) return;
      keys.add(k);
      const s = settingsRef.current;
      if (k === "escape") {
        if (photo) setPhoto(false);
        else if (mapOpen) setMapOpen(false);
        else if (panel) setPanel(null);
        else setMenu((m) => !m);
        return;
      }
      if (menu) return;
      if (photo) {
        if (k === "p") setPhoto(false);
        return;
      }
      if (k === " ") setPaused((p) => !p);
      else if (k === "c") update({ camera: CAMERA_MODES[(CAMERA_MODES.indexOf(s.camera) + 1) % 4] });
      else if (k >= "1" && k <= "5") update({ camera: CAMERA_MODES[Number(k) - 1] });
      else if (k === "m") setMapOpen((o) => !o);
      else if (k === "p") setPhoto(true);
      else if (k === "h") setHidden((h) => !h);
      else if (k === "b") game.current?.bell();
      else if (k === "f") addFavorite();
      else if (k === "tab") update({ mode: s.mode === "auto" ? "cruise" : s.mode === "cruise" ? "manual" : "auto" });
      else if (k === "q" || k === "arrowleft") pickRoute(-1);
      else if (k === "e" || k === "arrowright") pickRoute(1);
      else if (k === "r") game.current?.chooseRoute(null);
      else if ((k === "w" || k === "arrowup") && s.mode !== "manual") update({ cruise: s.cruise + 5 });
      else if ((k === "s" || k === "arrowdown") && s.mode !== "manual") update({ cruise: s.cruise - 5 });
    };
    const tick = setInterval(() => {
      const g = game.current;
      if (!g) return;
      const s = settingsRef.current;
      const has = (...k: string[]) => k.some((x) => keys.has(x));
      if (photo) {
        g.setFly((has("w", "arrowup") ? 1 : 0) - (has("s", "arrowdown") ? 1 : 0), (has("d", "arrowright") ? 1 : 0) - (has("a", "arrowleft") ? 1 : 0), (has("e") ? 1 : 0) - (has("q") ? 1 : 0), has("shift"));
      } else {
        g.setFly(0, 0, 0, false);
        if (s.mode === "manual") g.setThrottle((has("w", "arrowup") ? 1 : 0) - (has("s", "arrowdown") ? 1 : 0));
      }
      // Gamepad (standard mapping)
      const pad = navigator.getGamepads?.().find((p) => p);
      if (pad) {
        const ax = (i: number) => (Math.abs(pad.axes[i] ?? 0) > 0.15 ? pad.axes[i] : 0);
        const btn = (i: number) => pad.buttons[i]?.pressed;
        if (s.mode === "manual") g.setThrottle(-ax(1) + (pad.buttons[7]?.value ?? 0) - (pad.buttons[6]?.value ?? 0));
        else if (ax(1)) update({ cruise: s.cruise - ax(1) * 1.5 });
        if (ax(2) || ax(3)) g.drag(ax(2) * 14, ax(3) * 10);
        const prev = padPrev.current;
        const edge = (i: number) => btn(i) && !prev[i];
        if (edge(0)) g.bell();
        if (edge(1)) update({ camera: CAMERA_MODES[(CAMERA_MODES.indexOf(s.camera) + 1) % 4] });
        if (edge(2)) setPaused((p) => !p);
        if (edge(3)) setMapOpen((o) => !o);
        if (edge(14)) pickRoute(-1);
        if (edge(15)) pickRoute(1);
        if (edge(4) || edge(5)) update({ mode: s.mode === "auto" ? "cruise" : s.mode === "cruise" ? "manual" : "auto" });
        padPrev.current = pad.buttons.map((b) => b.pressed);
      }
    }, 50);
    const blur = () => keys.clear();
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKey);
    window.addEventListener("blur", blur);
    return () => {
      clearInterval(tick);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKey);
      window.removeEventListener("blur", blur);
    };
  }, [menu, photo, mapOpen, panel, update, addFavorite, pickRoute]);
  const padPrev = useRef<boolean[]>([]);
  const pointer = useRef<{ x: number; y: number } | null>(null);

  const speedUnit = settings.units === "mph" ? "mph" : "km/h";
  const toUnit = (kmh: number) => (settings.units === "mph" ? kmh * 0.621371 : kmh);
  const showJunction = !menu && !photo && t.options.length > 1 && t.junctionDistance < 450;
  const chosen = t.choice ?? t.autoChoice;
  const loadingVisible = !t.ready;

  return (
    <main className={`experience ${settings.reducedMotion ? "reduced-motion" : ""}`}>
      <div
        className="world"
        ref={host}
        onPointerDown={(e) => {
          pointer.current = { x: e.clientX, y: e.clientY };
          (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (!pointer.current) return;
          game.current?.drag(e.clientX - pointer.current.x, e.clientY - pointer.current.y);
          pointer.current = { x: e.clientX, y: e.clientY };
        }}
        onPointerUp={() => (pointer.current = null)}
        onWheel={(e) => game.current?.wheel(e.deltaY)}
      />
      <div className="paper-grain" />
      {loadingVisible && !error && (
        <div className="loading">
          <span className="loading-mark"><Icon name="tram" size={28} /></span>
          <span>Growing the world from “{world.seed}”… {Math.round(t.loading * 100)}%</span>
        </div>
      )}
      {menu && (
        <div className="title-screen">
          <div className="title-card">
            <span className="wordmark big">slowerr<span className="brand-dot">.</span></span>
            <p className="tagline">An endless tram ride through towns, cities and countryside that grow as you go.</p>
            <div className="menu-buttons">
              {save?.journey && JSON.stringify(save.world) === JSON.stringify(world) ? (
                <>
                  <button className="primary" onClick={() => startJourney(false)}>Continue journey <small>{(save.distance / 1000).toFixed(1)} km travelled</small></button>
                  <button onClick={() => { startJourney(true); setWorldKey((k) => k + 1); }}>Start a fresh journey</button>
                </>
              ) : (
                <button className="primary" onClick={() => startJourney(false)}>Start journey</button>
              )}
              <button onClick={() => { setWorldDraft(world); setPanel("world"); }}>New world…</button>
              <button onClick={() => setPanel("vehicle")}>Choose tram · <small>{TRAMS[settings.tram].name}</small></button>
              <button onClick={() => { setTab("drive"); setPanel("settings"); }}>Settings</button>
              <div className="menu-row">
                <button onClick={() => setPanel("controls")}>Controls</button>
                <button onClick={() => setPanel("credits")}>About</button>
              </div>
            </div>
            <div className="seed-line">World seed <strong>{world.seed}</strong> · {GEO_NAMES[world.geography]}</div>
          </div>
        </div>
      )}
      {!menu && !hidden && !photo && (
        <>
          <header className="topbar">
            <div className="place-card">
              <span className="eyebrow">{t.tier ? t.tier.toUpperCase() : "BETWEEN TOWNS"}</span>
              <h1>{t.place}</h1>
              <p>{t.district}</p>
              {settings.hud === "full" && <div className="line-chip"><Icon name="tram" size={14} /> {t.line}</div>}
            </div>
            <div className="top-actions">
              <button className="icon-button" title="Map (M)" aria-label="Open map" onClick={() => setMapOpen(true)}><Icon name="arrow" /></button>
              <button className="icon-button" title="Photo mode (P)" aria-label="Photo mode" onClick={() => setPhoto(true)}><Icon name="camera" /></button>
              <button className="icon-button" title="Save this place as a favourite (F)" aria-label="Save favourite" onClick={addFavorite}><Icon name="leaf" /></button>
              <button className="icon-button" title="Hide interface (H)" aria-label="Hide interface" onClick={() => setHidden(true)}><Icon name="eye" /></button>
              <button className="settings-button" onClick={() => { setTab("drive"); setPanel("settings"); }}><Icon name="settings" size={18} /><span>Settings</span></button>
              <button className="icon-button" title="Menu (Esc)" aria-label="Menu" onClick={() => setMenu(true)}><Icon name="minus" /></button>
            </div>
          </header>
          {settings.hud === "full" && (
            <aside className="env-chip">
              <Icon name="sun" size={15} /> {fmtHour(t.hour)} · {WEATHER_NAMES[t.weather]} · {SEASON_NAMES[t.season]} · heading {t.heading}
            </aside>
          )}
          {t.dwell > 0 ? (
            <div className="stop-banner"><span className="eyebrow">NOW STANDING AT</span><strong>{t.stopName}</strong></div>
          ) : (
            t.nextStop && t.nextStopDistance < 600 && settings.stopAtStations && settings.mode === "auto" && (
              <div className="stop-banner soft"><span className="eyebrow">NEXT STOP</span><strong>{t.nextStop}</strong><span>{Math.round(t.nextStopDistance)} m</span></div>
            )
          )}
          {showJunction && (
            <div className="junction" role="group" aria-label="Choose your route">
              <span className="eyebrow">JUNCTION AT {t.nextNode.toUpperCase()} · {Math.round(t.junctionDistance)} m</span>
              <div className="junction-options">
                {t.options.map((o) => (
                  <button key={o.index} className={`route ${o.index === chosen ? "chosen" : ""}`} onClick={() => game.current?.chooseRoute(o.index)}>
                    <span className={`arrow ${o.direction}`} style={{ transform: `rotate(${-o.degrees}deg)` }}>↑</span>
                    <span><strong>{o.destination}</strong><small>{o.direction === "ahead" ? "Straight on" : o.direction === "left" ? "Bear left" : "Bear right"}{o.tier >= 5 ? " · city" : o.tier >= 3 ? " · town" : ""}</small></span>
                  </button>
                ))}
              </div>
              <small className="hint">{t.choice === null ? "The tram will choose for you · Q/E to pick" : "Your choice · R for automatic"}</small>
            </div>
          )}
          <section className="bottom-ui" aria-label="Tram controls">
            <div className="journey-stats">
              <span className="eyebrow">A LITTLE FURTHER</span>
              <div className="distance-value">{(t.distance / 1000).toFixed(2)}<span>km wandered</span></div>
              <div className="elapsed">{Math.floor(t.elapsed / 3600)}h {String(Math.floor((t.elapsed % 3600) / 60)).padStart(2, "0")}m <span>of taking it slow</span></div>
            </div>
            <div className="control-dock">
              <button className="play-button" onClick={() => setPaused((p) => !p)} aria-label={paused ? "Resume journey" : "Pause journey"} title="Pause / resume (Space)">
                <Icon name={paused ? "play" : "pause"} size={22} />
              </button>
              <div className="speed-readout" aria-live="off">
                <strong>{Math.round(toUnit(t.speed * 3.6)).toString().padStart(2, "0")}</strong>
                <span>{speedUnit}<small>{settings.mode === "manual" ? "manual" : `cruise ${Math.round(toUnit(settings.cruise))} · limit ${Math.round(toUnit(Math.min(settings.limit, t.allowed * 3.6 || settings.limit)))}`}</small></span>
              </div>
              {settings.mode !== "manual" ? (
                <input className="cruise" type="range" min={0} max={90} step={1} value={settings.cruise} aria-label="Cruise speed" onChange={(e) => update({ cruise: Number(e.target.value) })} />
              ) : (
                <div className="manual-hint">Hold W to power, S to brake</div>
              )}
              <div className="mode-switch" role="radiogroup" aria-label="Driving mode">
                {(["auto", "cruise", "manual"] as DriveMode[]).map((m) => (
                  <button key={m} role="radio" aria-checked={settings.mode === m} className={settings.mode === m ? "on" : ""} onClick={() => update({ mode: m })}>{MODE_NAMES[m]}</button>
                ))}
              </div>
              <button className="icon-button" title={`Camera: ${CAMERA_NAMES[settings.camera]} (C)`} onClick={() => update({ camera: CAMERA_MODES[(CAMERA_MODES.indexOf(settings.camera) + 1) % 4] })}><Icon name="camera" /></button>
              <button className="icon-button" title="Ring the bell (B)" onClick={() => game.current?.bell()}><Icon name="bell" /></button>
            </div>
          </section>
          {settings.showStats && (
            <div className="stats">
              {t.fps.toFixed(0)} fps · {t.frameMs.toFixed(1)} ms · {t.drawCalls} calls · {(t.triangles / 1000).toFixed(0)}k tris · {t.tiles} tiles · {(t.instances / 1000).toFixed(1)}k inst · gen {t.genMs.toFixed(0)} ms · build {t.buildMs.toFixed(1)} ms · {t.walkers} people · {t.cars} vehicles{t.heapMB ? ` · ${t.heapMB.toFixed(0)} MB` : ""} · {CAMERA_NAMES[settings.camera]}
            </div>
          )}
        </>
      )}
      {!menu && hidden && !photo && <button className="restore-ui" onClick={() => setHidden(false)}>Show interface (H)</button>}
      {notice && <div className="toast" role="status">{notice}</div>}
      {paused && !menu && !photo && !panel && <div className="paused-label">Paused · Space to continue</div>}
      {photo && (
        <div className="photo-panel">
          <span className="eyebrow">PHOTO MODE · WASD to fly, Q/E height, Shift faster, drag to look</span>
          <label>Time {fmtHour(t.hour)}<input type="range" min={0} max={24} step={0.05} value={t.hour} onChange={(e) => game.current?.setHour(Number(e.target.value))} /></label>
          <label>Weather<select value={settings.weather} onChange={(e) => update({ weather: e.target.value as Settings["weather"] })}><option value="auto">Changing</option>{WEATHERS.map((w) => <option key={w} value={w}>{WEATHER_NAMES[w]}</option>)}</select></label>
          <label>Season<select value={settings.season} onChange={(e) => update({ season: e.target.value as Settings["season"] })}><option value="auto">By calendar</option>{SEASONS.map((s) => <option key={s} value={s}>{SEASON_NAMES[s]}</option>)}</select></label>
          <label>Field of view {settings.fov}°<input type="range" min={30} max={90} value={settings.fov} onChange={(e) => update({ fov: Number(e.target.value) })} /></label>
          <div className="photo-actions">
            <button onClick={() => capture(1)}>Capture</button>
            <button onClick={() => capture(2)}>Capture 2×</button>
            <button onClick={() => capture(3)}>Capture 3×</button>
            <button onClick={() => setPhoto(false)}>Done (P)</button>
          </div>
        </div>
      )}
      {mapOpen && game.current && (
        <WorldMap game={game.current} x={t.x} z={t.z} favorites={favorites} onClose={() => setMapOpen(false)} onTravel={(x, z) => { if (game.current?.teleportNear(x, z)) { setMapOpen(false); setNotice("Hopping over to the nearest station…"); } }} />
      )}
      {panel && (
        <div className="dialog-backdrop" onClick={(e) => e.target === e.currentTarget && setPanel(null)}>
          <div className="dialog" role="dialog" aria-modal="true">
            <button className="dialog-close" onClick={() => setPanel(null)} aria-label="Close"><Icon name="close" /></button>
            {panel === "settings" && <SettingsPanel settings={settings} update={update} tab={tab} setTab={setTab} favorites={favorites} onFavorite={(f) => { game.current?.teleport(f.at); setPanel(null); }} onRemoveFavorite={(i) => setFavorites((fs) => { const n = fs.filter((_, k) => k !== i); persist(n); return n; })} />}
            {panel === "world" && (
              <div className="panel-body">
                <span className="eyebrow">NEW WORLD</span>
                <h2>Grow a different world</h2>
                <label>Seed<div className="seed-row"><input value={worldDraft.seed} maxLength={64} onChange={(e) => setWorldDraft({ ...worldDraft, seed: e.target.value })} /><button onClick={() => setWorldDraft({ ...worldDraft, seed: randomSeed() })}>Surprise me</button></div></label>
                <label>Geography<select value={worldDraft.geography} onChange={(e) => setWorldDraft({ ...worldDraft, geography: e.target.value as WorldConfig["geography"] })}>{GEOGRAPHIES.map((g) => <option key={g} value={g}>{GEO_NAMES[g]}</option>)}</select></label>
                <Slider label="Building density" value={worldDraft.buildingDensity} min={0.4} max={1.6} step={0.05} onChange={(v) => setWorldDraft({ ...worldDraft, buildingDensity: v })} />
                <Slider label="Tram network complexity" value={worldDraft.railComplexity} min={0} max={1} step={0.05} onChange={(v) => setWorldDraft({ ...worldDraft, railComplexity: v })} />
                <Slider label="Vegetation" value={worldDraft.vegetation} min={0} max={1.6} step={0.05} onChange={(v) => setWorldDraft({ ...worldDraft, vegetation: v })} />
                <div className="panel-actions">
                  <button className="primary" onClick={() => { const w = sanitizeWorld(worldDraft); clearSave(); setSave(null); setWorld(w); setWorldKey((k) => k + 1); setPanel(null); setNotice(`A new world grows from “${w.seed}”.`); }}>Grow this world</button>
                </div>
              </div>
            )}
            {panel === "vehicle" && (
              <div className="panel-body">
                <span className="eyebrow">YOUR TRAM</span>
                <h2>Choose a tram</h2>
                <div className="tram-cards">
                  {TRAM_KINDS.map((k) => (
                    <button key={k} className={`tram-card ${settings.tram === k ? "on" : ""}`} onClick={() => update({ tram: k })}>
                      <span className="swatch" style={{ background: `linear-gradient(90deg, ${TRAMS[k].livery[0]} 0 60%, ${TRAMS[k].livery[1]} 60% 80%, ${TRAMS[k].livery[2]} 80%)` }} />
                      <strong>{TRAMS[k].name}</strong>
                      <small>{TRAMS[k].sections.length} section{TRAMS[k].sections.length > 1 ? "s" : ""} · up to {Math.round(TRAMS[k].maxSpeed * 3.6)} km/h</small>
                    </button>
                  ))}
                </div>
                <p className="fine">Road vehicles (car, bus, bicycle) are on the roadmap; for now the city's own cars and buses share the streets with you.</p>
              </div>
            )}
            {panel === "controls" && (
              <div className="panel-body">
                <span className="eyebrow">CONTROLS</span>
                <h2>Ways to ride</h2>
                <dl className="keys">
                  <dt>W / S · ↑ / ↓</dt><dd>Cruise speed up/down (Autodrive, Cruise) · power/brake (Manual)</dd>
                  <dt>Tab</dt><dd>Cycle Autodrive → Cruise → Manual</dd>
                  <dt>Q / E · ← / →</dt><dd>Choose a route at the next junction · R returns to automatic</dd>
                  <dt>Space</dt><dd>Pause / resume</dd>
                  <dt>C · 1–5</dt><dd>Cycle camera · chase, cab, cinematic, orbit, free</dd>
                  <dt>Mouse drag · wheel</dt><dd>Orbit around the tram · zoom</dd>
                  <dt>M</dt><dd>Map (drag to pan, wheel to zoom, click a place to travel)</dd>
                  <dt>P</dt><dd>Photo mode (WASD to fly, Q/E height, Shift faster)</dd>
                  <dt>B · F · H</dt><dd>Bell · save favourite · hide interface</dd>
                  <dt>Esc</dt><dd>Menu</dd>
                  <dt>Gamepad</dt><dd>Left stick speed · right stick orbit · A bell · B camera · X pause · Y map · D-pad route · bumpers drive mode</dd>
                </dl>
              </div>
            )}
            {panel === "credits" && (
              <div className="panel-body">
                <span className="eyebrow">ABOUT</span>
                <h2>slowerr.</h2>
                <p>A relaxing, endless tram journey. Every town, street, building, tree and tram line is generated in your browser from the world seed — there is no server, account or download.</p>
                <p>All art, sound and code are original and procedural: buildings are composed from simple parts, sounds are synthesised live, and spoken announcements (optional) use your browser's own voice.</p>
                <p className="fine">Built with TypeScript, React, Vite and three.js.</p>
              </div>
            )}
          </div>
        </div>
      )}
      {error && <div className="error-card" role="alert"><strong>Something went wrong</strong><p>{error}</p><button onClick={() => location.reload()}>Reload</button></div>}
    </main>
  );
}

function Slider({ label, value, min, max, step, onChange, fmt }: { label: string; value: number; min: number; max: number; step: number; onChange: (v: number) => void; fmt?: (v: number) => string }) {
  return (
    <label className="slider">
      <span>{label}<em>{fmt ? fmt(value) : value.toFixed(step < 1 ? 2 : 0)}</em></span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
    </label>
  );
}
function Toggle({ label, value, onChange }: { label: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="toggle">
      <span>{label}</span>
      <input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}
function Choice<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <label className="choice">
      <span>{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value as T)}>{options.map(([v, n]) => <option key={v} value={v}>{n}</option>)}</select>
    </label>
  );
}
function SettingsPanel({ settings: s, update, tab, setTab, favorites, onFavorite, onRemoveFavorite }: { settings: Settings; update: (p: Partial<Settings>) => void; tab: string; setTab: (t: string) => void; favorites: Favorite[]; onFavorite: (f: Favorite) => void; onRemoveFavorite: (i: number) => void }) {
  const tabs: [string, string][] = [["drive", "Driving"], ["camera", "Camera"], ["environment", "Time & weather"], ["graphics", "Graphics"], ["audio", "Audio"], ["access", "Accessibility"], ["places", "Favourites"]];
  return (
    <div className="panel-body settings">
      <span className="eyebrow">SETTINGS · SAVED ON THIS DEVICE</span>
      <nav className="tabs">{tabs.map(([k, n]) => <button key={k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{n}</button>)}</nav>
      {tab === "drive" && (
        <>
          <Choice label="Driving mode" value={s.mode} options={[["auto", "Autodrive — stops, curves and junctions handled"], ["cruise", "Cruise — hold a speed, you pick routes"], ["manual", "Manual — power and brake yourself"]]} onChange={(mode) => update({ mode })} />
          <Slider label="Cruise speed (km/h)" value={s.cruise} min={0} max={90} step={1} onChange={(cruise) => update({ cruise })} />
          <Slider label="Speed limit (km/h)" value={s.limit} min={10} max={90} step={1} onChange={(limit) => update({ limit })} />
          <Toggle label="Stop at stations (Autodrive)" value={s.stopAtStations} onChange={(stopAtStations) => update({ stopAtStations })} />
          <Choice label="Tram" value={s.tram} options={TRAM_KINDS.map((k) => [k, TRAMS[k].name])} onChange={(tram) => update({ tram })} />
        </>
      )}
      {tab === "camera" && (
        <>
          <Choice label="Camera" value={s.camera} options={CAMERA_MODES.map((c) => [c, CAMERA_NAMES[c]])} onChange={(camera) => update({ camera })} />
          <Slider label="Field of view" value={s.fov} min={30} max={90} step={1} onChange={(fov) => update({ fov })} fmt={(v) => `${v}°`} />
          <Slider label="Chase distance" value={s.camDistance} min={0.5} max={2.5} step={0.05} onChange={(camDistance) => update({ camDistance })} />
          <Slider label="Chase height" value={s.camHeight} min={0.4} max={2.5} step={0.05} onChange={(camHeight) => update({ camHeight })} />
          <Toggle label="Invert vertical look" value={s.invertY} onChange={(invertY) => update({ invertY })} />
        </>
      )}
      {tab === "environment" && (
        <>
          <Choice label="Time" value={s.timeMode} options={[["cycle", "Day/night cycle"], ["realtime", "Match my clock"], ["fixed", "Fixed time"]]} onChange={(timeMode) => update({ timeMode })} />
          {s.timeMode === "fixed" && <Slider label="Time of day" value={s.hour} min={0} max={24} step={0.25} onChange={(hour) => update({ hour })} fmt={fmtHour} />}
          {s.timeMode === "cycle" && <Slider label="Minutes per day" value={s.dayMinutes} min={2} max={240} step={1} onChange={(dayMinutes) => update({ dayMinutes })} />}
          <Choice label="Weather" value={s.weather} options={[["auto", "Changing naturally"], ...WEATHERS.map((w) => [w, WEATHER_NAMES[w]] as [typeof w, string])]} onChange={(weather) => update({ weather })} />
          <Choice label="Season" value={s.season} options={[["auto", "Follow the calendar"], ...SEASONS.map((x) => [x, SEASON_NAMES[x]] as [typeof x, string])]} onChange={(season) => update({ season })} />
          <Toggle label="Weather effects (rain, snow, fog)" value={s.weatherEffects} onChange={(weatherEffects) => update({ weatherEffects })} />
        </>
      )}
      {tab === "graphics" && (
        <>
          <Choice label="Quality preset" value={s.quality} options={[["low", "Low — integrated graphics"], ["balanced", "Balanced"], ["high", "High"], ["ultra", "Ultra"]]} onChange={(quality) => update({ quality })} />
          <Slider label="Draw distance" value={s.drawDistance} min={0.6} max={1.6} step={0.05} onChange={(drawDistance) => update({ drawDistance })} fmt={(v) => `${Math.round(v * 100)}%`} />
          <Choice label="Shadows" value={s.shadows} options={[["off", "Off"], ["low", "Soft"], ["high", "Detailed"]]} onChange={(shadows) => update({ shadows })} />
          <Slider label="Render scale" value={s.renderScale} min={0.5} max={1} step={0.05} onChange={(renderScale) => update({ renderScale })} fmt={(v) => `${Math.round(v * 100)}%`} />
          <Slider label="Pedestrians" value={s.population} min={0} max={1.5} step={0.05} onChange={(population) => update({ population })} fmt={(v) => `${Math.round(v * 100)}%`} />
          <Slider label="Traffic" value={s.traffic} min={0} max={1.5} step={0.05} onChange={(traffic) => update({ traffic })} fmt={(v) => `${Math.round(v * 100)}%`} />
          <Toggle label="Show performance stats" value={s.showStats} onChange={(showStats) => update({ showStats })} />
          <p className="fine">Building density, vegetation and network complexity are part of the world itself — change them under New world.</p>
        </>
      )}
      {tab === "audio" && (
        <>
          <Slider label="Master" value={s.master} min={0} max={1} step={0.05} onChange={(master) => update({ master })} fmt={(v) => `${Math.round(v * 100)}%`} />
          <Slider label="Tram" value={s.vehicle} min={0} max={1} step={0.05} onChange={(vehicle) => update({ vehicle })} fmt={(v) => `${Math.round(v * 100)}%`} />
          <Slider label="Ambience" value={s.ambience} min={0} max={1} step={0.05} onChange={(ambience) => update({ ambience })} fmt={(v) => `${Math.round(v * 100)}%`} />
          <Slider label="Bells, doors and chimes" value={s.effects} min={0} max={1} step={0.05} onChange={(effects) => update({ effects })} fmt={(v) => `${Math.round(v * 100)}%`} />
          <Toggle label="Spoken stop announcements" value={s.announcements} onChange={(announcements) => update({ announcements })} />
        </>
      )}
      {tab === "access" && (
        <>
          <Toggle label="Reduced motion (gentler cameras, no crane shots)" value={s.reducedMotion} onChange={(reducedMotion) => update({ reducedMotion })} />
          <Choice label="Interface" value={s.hud} options={[["full", "Full"], ["minimal", "Minimal"]]} onChange={(hud) => update({ hud })} />
          <Choice label="Units" value={s.units} options={[["kmh", "km/h"], ["mph", "mph"]]} onChange={(units) => update({ units })} />
        </>
      )}
      {tab === "places" && (
        <div className="favorites">
          {favorites.length === 0 && <p className="fine">Press F (or the leaf button) to remember a place. Favourites are saved on this device.</p>}
          {favorites.map((f, i) => (
            <div key={f.savedAt + ":" + i} className="fav">
              <span>{f.name}</span>
              <button onClick={() => onFavorite(f)}>Travel</button>
              <button onClick={() => onRemoveFavorite(i)} aria-label="Remove">✕</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
