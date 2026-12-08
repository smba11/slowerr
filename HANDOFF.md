# Handoff

State as of December 8, 2026, branch `claude/project-thread-ys5e7w`.

## Done

- Milestones M1 and M2 from [ROADMAP.md](ROADMAP.md) are implemented. The whole V0 `src/game` tree was replaced by `src/world`, `src/sim`, `src/render`, `src/audio`, `src/engine` and `src/ui`.
- Lint, typecheck, 20 tests and the production build pass. Browser screenshots were reviewed under SwiftShader. Details are in [VERIFICATION.md](VERIFICATION.md).

## Blockers

- **The push to GitHub was refused (HTTP 403)**, because the Claude GitHub app has no write access to `smba11/slowerr` from this session. The commits exist only locally until access is granted at https://claude.ai/connect-github. After that, run:
  ```sh
  git push -u origin claude/project-thread-ys5e7w
  ```
  Then open a PR to `main`. Vercel builds a preview for the branch automatically.

## Next steps (M3)

1. Profile on a real GPU. Open `/?debug`, then run `__slowerr.restoreStats()` and look at the stats panel. Record FPS for each quality preset in VERIFICATION.md.
2. If it is slow:
   - shrink `QUALITY` radii in `src/engine/settings.ts`
   - merge static parts per tile in `src/render/tiles.ts`
   - add far-building impostors
3. Catenary arms read a little heavy in close chase shots (`src/world/tile.ts`, overhead-line block). The chase camera avoids the 4.6–7.4 m wire band (`src/render/camera.ts`).
4. Add the props: traffic lights, smoke, flags, laundry.
5. Add drivable road vehicles (M4). Reuse the lane polylines that `Generator.tile` already emits for ambient traffic.

## Useful commands

```sh
npm ci && npm run check
npm run preview   # then open http://localhost:4173/?debug
```
