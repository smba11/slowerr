import { rng } from "./noise";
const START = ["Am", "Bel", "Cor", "Dun", "El", "Fen", "Gal", "Har", "Iv", "Jun", "Kel", "Lor", "Mar", "Nor", "Ol", "Pen", "Quel", "Ros", "Sal", "Tam", "Ul", "Ver", "Wil", "Yar", "Zen", "Bri", "Cal", "Fal", "Mira", "Sor", "Lun", "Ash", "Cle", "Dor", "Ember", "Gold", "Hollow", "Lark", "Mead", "Pine", "Sea", "Thorn", "Wren"];
const MID = ["a", "e", "i", "o", "en", "ar", "il", "or", "an", "el", "", "", "", ""];
const END = ["ford", "mouth", "haven", "by", "wick", "ton", "mere", "dale", "port", "brook", "stead", "holm", "ville", "court", "gate", "field", "bridge", "cliff", "worth", "ness", "bay", "moor", "hill", "lea"];
const DISTRICT = {
  core: ["Old Town", "Cathedral Quarter", "Market Square", "Clocktower", "Guild Row", "Lantern Lane"],
  dense: ["Arcade District", "Canal Quarter", "Theatre Row", "Tiled Terraces", "Upper Town", "Bookbinders"],
  residential: ["Orchard Rise", "Linden Park", "Garden Terraces", "Rosewalk", "Bellflower Hill", "Kite Hill"],
  suburb: ["Meadow Loop", "Willow End", "Cedar Crescent", "Foxglove Fields", "Hazel Close", "Apple Lane"],
  harbor: ["Harbourside", "Saltworks", "Ropewalk", "Fish Market", "Lighthouse Point", "Boatyards"],
  waterfront: ["Promenade", "Riverside", "Lido", "Esplanade", "Quayside", "Boathouse Row"],
  hillside: ["Upper Steps", "Belvedere", "Windmill Hill", "Stairway Quarter", "High Gardens"],
  village: ["Village Green", "Chapel End", "Millpond", "Church Row"],
} as const;
export type DistrictKind = keyof typeof DISTRICT;
export function placeName(seedHash: number, i: number, j: number): string {
  const r = rng(seedHash ^ Math.imul(i, 73856093) ^ Math.imul(j, 19349663));
  const pick = <T,>(a: readonly T[]) => a[Math.floor(r() * a.length)];
  const name = pick(START) + pick(MID) + pick(END);
  return name.charAt(0).toUpperCase() + name.slice(1).toLowerCase();
}
export function districtName(kind: DistrictKind, h: number): string {
  const list = DISTRICT[kind];
  return list[h % list.length];
}
