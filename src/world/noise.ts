/**
 * Deterministic, allocation-free hashing and 2D gradient noise.
 * Every function is pure: the same inputs always give the same output on every
 * machine (only 32-bit integer math and IEEE double arithmetic are used).
 */
export function hashString(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** Integer hash of up to three integer coordinates plus a salt. */
export function hash3(a: number, b: number, c: number, salt: number): number {
  let h = (salt ^ 0x9e3779b9) | 0;
  h = Math.imul(h ^ (a | 0), 0x85ebca6b);
  h = (h ^ (h >>> 13)) | 0;
  h = Math.imul(h ^ (b | 0), 0xc2b2ae35);
  h = (h ^ (h >>> 16)) | 0;
  h = Math.imul(h ^ (c | 0), 0x27d4eb2f);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  return h >>> 0;
}
export const unit = (h: number) => h / 4294967296;
export const hashUnit = (a: number, b: number, c: number, salt: number) => unit(hash3(a, b, c, salt));

/** Small fast PRNG (mulberry32) for local streams. */
export function rng(seed: number): () => number {
  let state = seed | 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
function grad(ix: number, iz: number, salt: number, dx: number, dz: number) {
  const h = hash3(ix, iz, 0, salt);
  const angle = (h / 4294967296) * Math.PI * 2;
  return Math.cos(angle) * dx + Math.sin(angle) * dz;
}
/** 2D gradient noise in roughly [-0.7, 0.7]. */
export function noise2(x: number, z: number, salt: number): number {
  const ix = Math.floor(x), iz = Math.floor(z);
  const fx = x - ix, fz = z - iz;
  const u = fade(fx), v = fade(fz);
  const a = grad(ix, iz, salt, fx, fz);
  const b = grad(ix + 1, iz, salt, fx - 1, fz);
  const c = grad(ix, iz + 1, salt, fx, fz - 1);
  const d = grad(ix + 1, iz + 1, salt, fx - 1, fz - 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
/** Fractal noise normalised to roughly [-1, 1]. */
export function fbm(x: number, z: number, octaves: number, salt: number): number {
  let sum = 0, amp = 1, norm = 0, f = 1;
  for (let i = 0; i < octaves; i++) {
    sum += noise2(x * f, z * f, salt + i * 1013) * amp;
    norm += amp;
    amp *= 0.5;
    f *= 2.03;
  }
  return (sum / norm) * 1.45;
}
/** Ridged fractal noise in [0, 1], sharp crests for mountain ranges. */
export function ridged(x: number, z: number, octaves: number, salt: number): number {
  let sum = 0, amp = 1, norm = 0, f = 1;
  for (let i = 0; i < octaves; i++) {
    const n = 1 - Math.abs(noise2(x * f, z * f, salt + i * 7919) * 1.4);
    sum += n * n * amp;
    norm += amp;
    amp *= 0.5;
    f *= 2.1;
  }
  return sum / norm;
}
export const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const smoothstep = (a: number, b: number, v: number) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
