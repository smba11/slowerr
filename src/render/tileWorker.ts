/// <reference lib="webworker" />
import { Generator, type TileData } from "../world/tile";

let gen: Generator | null = null;
self.onmessage = (e: MessageEvent) => {
  const m = e.data;
  if (m.type === "init") gen = new Generator(m.config);
  else if (m.type === "tile" && gen) {
    try {
      const data: TileData = gen.tile(m.req);
      const buffers: Transferable[] = [data.heights.buffer, data.normals.buffer, data.colors.buffer, data.detailPos.buffer, data.detailCol.buffer, data.walks.buffer, data.lanes.buffer];
      for (const a of Object.values(data.parts)) if (a) buffers.push(a.buffer);
      (self as unknown as Worker).postMessage({ type: "tile", id: m.id, gen: m.gen, data }, buffers);
    } catch (err) {
      (self as unknown as Worker).postMessage({ type: "error", id: m.id, gen: m.gen, message: String(err) });
    }
  }
};
