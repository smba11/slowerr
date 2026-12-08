# slowerr.

**Take the scenic route.** An endless, seeded, procedural world explored by tram: hamlets, villages, market towns and cities joined by a branching rail network across coasts, rivers, hills and forests. There are no missions and no score. It is free and runs entirely in the browser, with no backend, no sign-in, no API keys and no external assets.

[Play](https://slowerr.vercel.app/) · [Roadmap](ROADMAP.md) · [Architecture](ARCHITECTURE.md) · [Verification](VERIFICATION.md) · [Handoff](HANDOFF.md)

## Run

Requires Node.js 22.12+.

```sh
npm ci
npm run dev        # development server
npm run check      # lint + tests + production build
npm run preview    # serve dist/
```

Add `?debug` to the URL to expose the running game as `globalThis.__slowerr` for inspection.

## Controls

| Input | Action |
| --- | --- |
| W / S, ↑ / ↓ | Faster / slower (cruise) or throttle / brake (manual) |
| Tab | Switch autodrive / cruise / manual |
| Q / E | Choose the left / right branch at the next junction |
| R | Let autodrive choose the next junction again |
| Space | Pause |
| C, 1–5 | Cycle chase / cab / cinematic / orbit, or pick chase, cab, cinematic, orbit, free |
| Drag, wheel | Look around, zoom |
| M | World map (click a place to travel there) |
| P | Photo mode (time, weather, season, field of view, 1–3× capture) |
| F | Save a favourite place |
| B | Bell |
| H | Hide the interface |
| Esc | Menu |
| Gamepad | Left stick speed, right stick look, A bell, B camera, X pause, Y map, D-pad route, bumpers drive mode (untested on hardware) |

Everything is saved locally: settings, your journey (auto-saved every 10 s), favourites and postcards.

## Project map

```text
src/world/     # pure, deterministic generation: noise, terrain, settlements, rail graph,
               # city planner, architecture kit, tile builder (runs in web workers)
src/sim/       # pure simulation: journey along the rail graph, tram physics
src/render/    # Three.js: tile streaming, instanced parts, sky/weather, water, tram model, cameras, ambient life
src/audio/     # synthesized WebAudio soundscape
src/engine/    # Game loop, settings and save format
src/ui/        # React menus, HUD, map, settings
tests/         # node:test suites for the world and the simulation
```

## Deploy

The static build (`dist/`) is deployed by Vercel from this repository (`vercel.json`). It needs no environment variables or integrations, and it works on any static host.
