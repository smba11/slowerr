# Architecture

## Layers

1. **World (`src/world`)** is pure TypeScript with no Three.js. Everything is a function of `(WorldConfig, x, z)`, so it can run in workers and in tests.
   - `noise.ts`: hashing, mulberry32 RNG, value/gradient noise, fbm and ridged noise.
   - `world.ts`: the `World` class. 2.4 km regions; continent / hills / mountain / river height field; one settlement per region with tier 1–7, radius 80–700 m, a flattened plateau and a name; districts, urbanity, moisture and forest masks.
   - `rail.ts`: the `Rail` graph.
     - Nodes are settlements or rural waypoints, one per region.
     - Edges link neighbouring regions with probability from `railComplexity`. Each edge is a terrain-aware Catmull-Rom curve, resampled every 2 m. Its vertical profile is grade-limited to 5%. Each sample is flagged ground, bridge or tunnel.
     - Stops are placed along edges.
     - Junctions trim edges 34 m from the node. Bézier connectors join every pair of edges whose turn is at most 115°.
     - Edges and junctions are LRU-cached.
   - `railprox.ts`: a spatial hash of track segments, for clearance tests and street-running.
   - `city.ts`: the `CityPlanner`.
     - Lays out a warped street lattice per settlement; blocks are lattice cells.
     - Core blocks are split by alleys. Parcels go along block edges, rejected for overlap, water, slope or track.
     - Also places plazas, parks, boulevard frontage, farms and forests.
   - `architecture.ts`: turns building, tree and prop specs into instanced *parts* (stride 9: position, yaw, pitch, scale, colour).
   - `tile.ts`: the `Generator` builds one tile.
     - A height and colour grid with normals.
     - A detail mesh for roads, sidewalks, track bed and platforms.
     - Instanced parts, plus walk and lane polylines for ambient life.
     - Tiles are 160 m near (LOD 0/1) and 640 m far (LOD 2).

2. **Simulation (`src/sim`)** is pure and runs at a fixed 60 Hz step.
   - `journey.ts`: position along a chain of legs (edge or connector). It provides sampling ahead and behind for articulated cars, route options, auto choice, reverse, and save/restore.
   - `tram.ts`: tram kinds and jerk-limited longitudinal dynamics. Speed is capped on curves at 1.05 m/s² lateral. It handles station dwell and termini, and emits events.

3. **Render (`src/render`)**
   - `tiles.ts`: the `TileManager`.
     - A worker pool (`tileWorker.ts`) builds tiles. Typed arrays are transferred back.
     - Each frame has a build budget. `streaming.ts` decides the desired set of tiles, with hysteresis.
     - Floating origin rebases on a 256 m grid. Far tiles discard fragments inside the near disc.
   - `parts.ts`: unit geometries and Lambert materials patched with shared uniforms (time, night, seasons, wind, wetness). These drive foliage sway, autumn colours, snow on roofs, painted AO and lit windows.
   - `environment.ts`: sky dome shader, sun and moon, stars, clouds, fog, rain and snow particles, lightning.
   - `water.ts`: the sea and lake plane.
   - `tramModel.ts`: articulated tram meshes and the destination sign.
   - `camera.ts`: the camera director.
   - `ambient.ts`: pedestrians, traffic, birds and boats, fed from tile walk/lane data.

4. **Engine (`src/engine`)**
   - `Game.ts` owns the renderer and the frame loop: sim → pose → camera → streaming → environment → ambient → audio. It reports telemetry to the UI at 4 Hz.
   - `settings.ts`: settings, quality presets and the versioned save format, all sanitised on load.

5. **UI (`src/ui`)**: React. The UI only calls `Game` methods and reads telemetry; it never touches Three.js.

## Rules

- Generation and simulation must stay deterministic and free of rendering imports. Tests run them directly in Node.
- Caches are bounded (LRU). Tiles are disposed when out of range.
- Positions sent to the GPU are tile-local. The world origin moves with the tram.
