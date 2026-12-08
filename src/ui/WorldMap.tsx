import { useEffect, useRef, useState } from "react";
import type { Game } from "../engine/Game";
import { lineNumber } from "../engine/Game";
import { REGION, TIER_NAMES } from "../world/world";
import type { Favorite } from "../engine/settings";

interface Props {
  game: Game;
  x: number;
  z: number;
  favorites: Favorite[];
  onClose: () => void;
  onTravel: (x: number, z: number) => void;
}
/**
 * A stylised map drawn entirely from the generator (no external map data):
 * landscape shading, water, towns, the tram network, stations and the tram.
 */
export function WorldMap({ game, x, z, favorites, onClose, onTravel }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [view, setView] = useState({ cx: x, cz: z, mpp: 12 });
  const [follow, setFollow] = useState(true);
  const [picked, setPicked] = useState<{ x: number; z: number; name: string; tier: string } | null>(null);
  const drag = useRef<{ x: number; y: number; cx: number; cz: number } | null>(null);
  const raster = useRef<{ key: string; img: ImageData | null; rows: number }>({ key: "", img: null, rows: 0 });
  const v = follow ? { ...view, cx: x, cz: z } : view;
  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    let frame = 0;
    const world = game.generator.world, rail = game.generator.rail;
    const draw = () => {
      const ctx = c.getContext("2d")!;
      const W = (c.width = c.clientWidth * devicePixelRatio), H = (c.height = c.clientHeight * devicePixelRatio);
      const dpr = devicePixelRatio;
      const mpp = v.mpp / dpr;
      const toS = (wx: number, wz: number) => [(wx - v.cx) / mpp + W / 2, (wz - v.cz) / mpp + H / 2];
      // Progressive terrain raster at 1/4 resolution.
      const RW = Math.ceil(W / 4), RH = Math.ceil(H / 4);
      const key = `${RW}x${RH}:${Math.round(v.cx)}:${Math.round(v.cz)}:${v.mpp}`;
      if (raster.current.key !== key) raster.current = { key, img: new ImageData(RW, RH), rows: 0 };
      const R = raster.current;
      const t0 = performance.now();
      while (R.rows < RH && performance.now() - t0 < 10) {
        const j = R.rows++;
        for (let i = 0; i < RW; i++) {
          const wx = v.cx + (i * 4 - W / 2) * mpp, wz = v.cz + (j * 4 - H / 2) * mpp;
          const h = world.baseHeight(wx, wz);
          let r: number, g: number, b: number;
          if (h < 0) {
            const d = Math.min(1, -h / 25);
            r = 150 - d * 40; g = 196 - d * 40; b = 196 - d * 25;
          } else {
            const u = world.urbanity(wx, wz);
            const shade = Math.min(1, h / 260);
            const hx = world.baseHeight(wx + mpp * 4, wz) - h;
            const light = Math.max(-0.25, Math.min(0.25, -hx / (mpp * 4) * 2));
            r = 196 + shade * 40 - 30 * world.forest(wx, wz); g = 210 + shade * 20 - 20 * world.forest(wx, wz); b = 160 + shade * 70;
            if (h > 210) { r = 245; g = 245; b = 245; }
            if (u > 0) { r = r * (1 - u) + 236 * u; g = g * (1 - u) + 200 * u; b = b * (1 - u) + 170 * u; }
            r *= 1 + light; g *= 1 + light; b *= 1 + light;
          }
          const o = (j * RW + i) * 4;
          R.img!.data[o] = r; R.img!.data[o + 1] = g; R.img!.data[o + 2] = b; R.img!.data[o + 3] = 255;
        }
      }
      const off = new OffscreenCanvas(RW, RH);
      off.getContext("2d")!.putImageData(R.img!, 0, 0);
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(off, 0, 0, W, H);
      // Network
      const x0 = v.cx - (W / 2) * mpp, x1 = v.cx + (W / 2) * mpp, z0 = v.cz - (H / 2) * mpp, z1 = v.cz + (H / 2) * mpp;
      const detailed = v.mpp < 14;
      const nodes = rail.nodesNear(x0 - REGION, z0 - REGION, x1 + REGION, z1 + REGION);
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      let drawnEdges = 0;
      for (const n of nodes)
        for (const m of rail.neighbours(n)) {
          if (m.key < n.key) continue;
          ctx.strokeStyle = "rgba(255,255,255,0.9)";
          ctx.lineWidth = 5 * dpr;
          const path = new Path2D();
          if (detailed && drawnEdges++ < 40) {
            const e = rail.edge(n, m);
            for (let k = 0; k < e.n; k += 8) {
              const [sx, sy] = toS(e.xs[k], e.zs[k]);
              if (k === 0) path.moveTo(sx, sy);
              else path.lineTo(sx, sy);
            }
          } else {
            const [ax, ay] = toS(n.x, n.z), [bx, by] = toS(m.x, m.z);
            path.moveTo(ax, ay);
            path.lineTo(bx, by);
          }
          ctx.stroke(path);
          const hue = (parseInt(lineNumber(n.key, m.key)) * 47) % 360;
          ctx.strokeStyle = `hsl(${hue} 45% 45%)`;
          ctx.lineWidth = 2.6 * dpr;
          ctx.stroke(path);
        }
      // Towns and stations
      ctx.textAlign = "center";
      for (const n of nodes) {
        const [sx, sy] = toS(n.x, n.z);
        if (sx < -50 || sy < -50 || sx > W + 50 || sy > H + 50) continue;
        const tier = n.settlement?.tier ?? 0;
        ctx.fillStyle = "#fffaf0";
        ctx.strokeStyle = "#394d43";
        ctx.lineWidth = 2 * dpr;
        ctx.beginPath();
        ctx.arc(sx, sy, (3 + tier * 0.9) * dpr, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        if (tier >= 1 || v.mpp < 10) {
          ctx.font = `${tier >= 6 ? 700 : 600} ${(10 + tier * 1.3) * dpr}px Georgia, serif`;
          ctx.fillStyle = "#2f3f37";
          ctx.strokeStyle = "rgba(255,250,240,0.85)";
          ctx.lineWidth = 3 * dpr;
          ctx.strokeText(n.name, sx, sy - (9 + tier) * dpr);
          ctx.fillText(n.name, sx, sy - (9 + tier) * dpr);
        }
      }
      for (const f of favorites) {
        const [ai, aj] = f.at.a.split(",").map(Number);
        const node = rail.node(ai, aj);
        if (!node) continue;
        const [sx, sy] = toS(node.x, node.z);
        ctx.fillStyle = "#d9705a";
        ctx.font = `${14 * dpr}px serif`;
        ctx.fillText("♥", sx + 10 * dpr, sy + 4 * dpr);
      }
      // Tram
      const [px, py] = toS(x, z);
      ctx.fillStyle = "#e9b54f";
      ctx.strokeStyle = "#394d43";
      ctx.lineWidth = 2.5 * dpr;
      ctx.beginPath();
      ctx.arc(px, py, 7 * dpr, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      // Scale bar
      const meters = v.mpp * 100;
      ctx.fillStyle = "#394d43";
      ctx.font = `${11 * dpr}px system-ui`;
      ctx.textAlign = "left";
      ctx.fillRect(16 * dpr, H - 22 * dpr, 100 * dpr, 3 * dpr);
      ctx.fillText(meters >= 1000 ? `${(meters / 1000).toFixed(1)} km` : `${Math.round(meters)} m`, 16 * dpr, H - 28 * dpr);
      if (R.rows < RH) frame = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(frame);
  }, [game, v.cx, v.cz, v.mpp, x, z, favorites]);
  const toWorld = (e: React.MouseEvent) => {
    const r = canvas.current!.getBoundingClientRect();
    return { wx: v.cx + (e.clientX - r.left - r.width / 2) * v.mpp, wz: v.cz + (e.clientY - r.top - r.height / 2) * v.mpp };
  };
  return (
    <div className="map-overlay" role="dialog" aria-label="World map">
      <div className="map-head">
        <div>
          <span className="eyebrow">MAP OF A WORLD GROWN FROM “{game.world.seed}”</span>
          <h2>Where the lines go</h2>
        </div>
        <div className="map-tools">
          <button onClick={() => setView({ ...v, mpp: Math.max(2, v.mpp / 1.6) })} aria-label="Zoom in">＋</button>
          <button onClick={() => setView({ ...v, mpp: Math.min(160, v.mpp * 1.6) })} aria-label="Zoom out">－</button>
          <button className={follow ? "active" : ""} onClick={() => setFollow(!follow)}>Follow tram</button>
          <button onClick={onClose}>Close (M)</button>
        </div>
      </div>
      <canvas
        ref={canvas}
        className="map-canvas"
        onMouseDown={(e) => {
          drag.current = { x: e.clientX, y: e.clientY, cx: v.cx, cz: v.cz };
        }}
        onMouseMove={(e) => {
          if (!drag.current) return;
          const dx = e.clientX - drag.current.x, dy = e.clientY - drag.current.y;
          if (Math.abs(dx) + Math.abs(dy) > 3) {
            setFollow(false);
            setView({ cx: drag.current.cx - dx * v.mpp, cz: drag.current.cz - dy * v.mpp, mpp: v.mpp });
          }
        }}
        onMouseUp={(e) => {
          const moved = drag.current && Math.abs(e.clientX - drag.current.x) + Math.abs(e.clientY - drag.current.y) > 3;
          drag.current = null;
          if (moved) return;
          const { wx, wz } = toWorld(e);
          const at = game.generator.world.settlementAt(wx, wz);
          setPicked({ x: wx, z: wz, name: at && at.d < 1.2 ? at.s.name : "Countryside", tier: at && at.d < 1.2 ? TIER_NAMES[at.s.tier] : "" });
        }}
        onMouseLeave={() => (drag.current = null)}
        onWheel={(e) => setView({ ...v, mpp: Math.min(160, Math.max(2, v.mpp * Math.exp(e.deltaY * 0.0012))) })}
      />
      {picked && (
        <div className="map-pick">
          <strong>{picked.name}</strong>
          <span>{picked.tier}</span>
          <button onClick={() => onTravel(picked.x, picked.z)}>Travel to the nearest station</button>
          <button onClick={() => setPicked(null)}>Dismiss</button>
        </div>
      )}
    </div>
  );
}
