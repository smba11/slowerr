# slowerr. — technical roadmap

An endless, seeded, procedural world explored by tram. Relaxing, no missions, free, browser-only, no backend, no sign-in.
Original code and art only: nothing from Slow Roads or Townscaper is reproduced.

Status markers: **[x]** done and verified as described in [VERIFICATION.md](VERIFICATION.md) · **[~]** implemented, only partly verified · **[ ]** not started.

## M1 — Engine, world pipeline and rail network (this PR)

World generation is hierarchical and deterministic. Every stage is a pure function of the seed and the coordinates:

seed → regions (2.4 km planning cells) → landscape (continents, hills, ridged mountains, rivers, coasts) → settlements (one per cell, 7 tiers) → city boundary (warped radius) → districts / neighbourhoods → street lattice → rail graph → blocks → parcels → buildings → vegetation → props → ambient life.

- [x] Noise, hashing and seeded RNG (`src/world/noise.ts`)
- [x] Landscape: coasts, islands, lakes, rivers, mountains, fields and forests; 5 geography presets
- [x] Settlements in 7 tiers: hamlet, village, small town, market town, town, city, metropolis. Each has generated place names and districts.
- [x] Rail graph between settlements and rural waypoints:
  - grade-limited (5%), curve-smoothed, resampled every 2 m
  - bridges, tunnels and cuttings
  - stops by kind: hub, urban, historic, waterfront, rural
- [x] Junctions with Bézier connectors, route choice (manual or automatic) and reversal at termini
- [x] City generator:
  - warped street lattice with avenues, streets, lanes and alleys
  - blocks and parcels with overlap, water, slope and track-clearance checks
  - plazas with civic buildings, parks, boulevard frontage, farms and forest edges
- [x] Architecture kit: 8 building families and roof types, façade details, shops, landmarks; 6 tree types; props
- [x] Tile streaming:
  - near tiles 160 m (LOD 0 and 1), far tiles 640 m (LOD 2)
  - web-worker pool, per-frame build budget, hysteresis disposal, floating origin
- [x] Instanced rendering of all small parts. The shader handles wind, seasons, snow, painted AO and lit windows.
- [~] Performance: measured only on a software GPU (see VERIFICATION). Quality presets exist but are untuned on real hardware.

## M2 — Tram, cameras, environment and UI (this PR)

- [x] Fixed-step tram physics: jerk-limited, curve speed limits, station dwell, auto / cruise / manual modes
- [x] 4 trams: heritage, modern, village, long articulated. Articulated bodies follow the track; doors and wheels animate.
- [x] Cameras: chase, cab, cinematic director (6 shot types), orbit and free fly
- [x] Shader sky, sun and moon, stars, clouds, day/night; weather (clear, cloudy, rain, storm, fog, snow); 4 seasons
- [x] Synthesized WebAudio soundscape (motor, rails, squeal, city, wind, rain, water, birds, crickets, bell, doors, thunder) and optional spoken stop announcements
- [x] Ambient life: pedestrians, platform boarding, cars and buses with signals and queueing, birds, boats
- [x] UI: title menu over a live world, HUD, junction chooser, stop banner, settings (graphics, world, audio, camera, controls), world map built from the generator, photo mode with 1×/2×/3× capture
- [x] Saving: local autosave and resume, favourites, postcards; settings in localStorage
- [~] Input: keyboard and mouse verified. Gamepad polling is implemented but not tested with real hardware.

## M3 — Polish and performance (next)

- [ ] Real-GPU profiling pass on an integrated and a discrete GPU. Record FPS, frame time and memory per quality preset.
- [ ] Trim triangles and draw calls for LOD 1 and 2, merge static parts per tile, and use impostors for far buildings.
- [ ] Browser memory endurance run (1 h+) and a heap-growth check
- [ ] Firefox, Safari and mobile checks; touch controls
- [ ] Traffic-light props, chimney smoke, flags, laundry lines, more landmark types
- [ ] Accessibility pass: reduced motion, colour contrast, screen-reader labels on all controls

## M4 — More ways to wander (later)

- [ ] Drivable road vehicles: car, vintage car, bus, bicycle. They share the street graph already used by ambient traffic.
- [ ] Shareable seed + location links
- [ ] Optional offline / PWA install
