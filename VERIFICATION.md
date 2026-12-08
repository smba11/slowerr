# Verification — M1 + M2 (procedural world rewrite)

Verified December 8, 2026 in the cloud development container, on Node 22.23.

## Automated checks (all pass)

- `npm run lint`: no errors.
- `npx tsc -b`: no errors.
- `npm run build`: main bundle 396 kB (132 kB gzip), three.js chunk 493 kB (123 kB gzip).
- `npm test`: 20 of 20 pass.
  - `tests/world.test.ts` (11):
    - determinism across seeds
    - all geography presets
    - no overlapping settlements
    - rail grade, curvature and edge endpoints
    - junction connectors
    - tile seams and order independence
    - city depth in every quadrant around a town
    - no parcel overlaps; no buildings in water or on the track
    - bounded streaming set
    - street lattice coherence
  - `tests/sim.test.ts` (9):
    - a 90-minute auto journey with no stalls
    - curve lateral acceleration and top speed
    - jerk limit
    - manual mode and station stops
    - deterministic route choice
    - save/restore
    - bounded caches
    - many seeds
    - settings and save sanitising

## Browser checks

Production build served by `vite preview`, opened in headless Chromium through Playwright, at 1280 × 720. Rendering used **SwiftShader (software WebGL)** because the container has no GPU.

Seen working in screenshots:
- the title menu over a live world, and a running journey
- chase, cab, orbit and aerial cinematic cameras
- a city in every direction around the tram; a rural lake, fields and farms
- night with lit windows, street lamps and the headlight
- an autumn evening, heavy rain, and winter snow
- the world map with lines and towns
- the photo-mode panel

No page errors appeared in the console.

Scene size at the default quality preset: about 1.2–1.4 M triangles, about 350 draw calls, about 124 tiles and about 80k instances.

## Not verified

- **Frame rate on real hardware.** On SwiftShader the game ran at about 10 FPS, which says nothing about GPU performance. No 60 FPS claim is made.
- Real gamepads, touch devices, Firefox, Safari, and mobile GPUs.
- Long (1 h+) in-browser memory endurance. Bounded caches and tile disposal are covered by unit tests only.
- Audio output. It was not heard, only checked to start without errors.
- The Vercel deployment of this branch. It has not been pushed yet; see HANDOFF.md.
