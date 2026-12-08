export type Geography = "balanced" | "coastal" | "islands" | "lowland" | "mountain";
export interface WorldConfig {
  seed: string;
  geography: Geography;
  /** Multiplier for parcels filled and building height (0.4 – 1.6). */
  buildingDensity: number;
  /** 0 = sparse lines, 1 = dense interconnected network. */
  railComplexity: number;
  /** Multiplier for trees, hedges and flowers (0 – 1.6). */
  vegetation: number;
}
export const DEFAULT_WORLD: WorldConfig = {
  seed: "amberline",
  geography: "balanced",
  buildingDensity: 1,
  railComplexity: 0.6,
  vegetation: 1,
};
export const GEOGRAPHIES: Geography[] = ["balanced", "coastal", "islands", "lowland", "mountain"];
export function sanitizeWorld(input: Partial<WorldConfig> | undefined): WorldConfig {
  const c = { ...DEFAULT_WORLD, ...(input ?? {}) };
  const num = (v: unknown, d: number, lo: number, hi: number) =>
    typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d;
  return {
    seed: typeof c.seed === "string" && c.seed.trim() ? c.seed.trim().slice(0, 64) : DEFAULT_WORLD.seed,
    geography: GEOGRAPHIES.includes(c.geography) ? c.geography : "balanced",
    buildingDensity: num(c.buildingDensity, 1, 0.4, 1.6),
    railComplexity: num(c.railComplexity, 0.6, 0, 1),
    vegetation: num(c.vegetation, 1, 0, 1.6),
  };
}
