import {
  Connector,
  JUNCTION_RADIUS,
  junction,
  type EdgeEnd,
  type Junction,
  type Rail,
  type RailEdge,
  type RailNode,
  type Sample,
  type Stop,
} from "../world/rail";
import { hash3, hashString } from "../world/noise";

/**
 * A position on the tram network: a sequence of legs (edge runs and junction
 * connectors). Only the current leg and a few previous ones are retained, so
 * memory stays constant no matter how far the tram travels.
 */
export type Leg =
  | { kind: "edge"; edge: RailEdge; dir: 1 | -1; length: number }
  | { kind: "conn"; conn: Connector; length: number };

export interface RouteOption {
  index: number;
  connector: Connector;
  destination: string;
  direction: "left" | "ahead" | "right";
  turnDegrees: number;
}
export interface JourneySave {
  a: string;
  b: string;
  dir: 1 | -1;
  pos: number;
}
export const emptySample = (): Sample => ({ x: 0, y: 0, z: 0, dx: 0, dz: 1, grade: 0 });

export class Journey {
  leg!: Leg;
  pos = 0;
  private history: Leg[] = [];
  /** Player-selected option at the next junction (index into options), or null for automatic. */
  choice: number | null = null;
  private visits = 0;
  constructor(readonly rail: Rail, start?: JourneySave) {
    if (start && this.restore(start)) return;
    const node = rail.startNode();
    const j = junction(rail, node);
    // Leave on the line heading toward the largest neighbouring settlement.
    const end = [...j.ends].sort((p, q) => (q.other.settlement?.tier ?? 0) - (p.other.settlement?.tier ?? 0))[0];
    this.setLeg(edgeLegFrom(end));
    this.pos = Math.min(60, this.leg.length * 0.2);
  }
  private restore(save: JourneySave): boolean {
    const [ai, aj] = save.a.split(",").map(Number), [bi, bj] = save.b.split(",").map(Number);
    if (![ai, aj, bi, bj].every(Number.isFinite)) return false;
    const a = this.rail.node(ai, aj), b = this.rail.node(bi, bj);
    if (!a || !b || !this.rail.linked(ai, aj, bi, bj)) return false;
    const edge = this.rail.edge(a, b);
    const length = edge.length - 2 * JUNCTION_RADIUS;
    this.setLeg({ kind: "edge", edge, dir: save.dir === -1 ? -1 : 1, length });
    this.pos = Math.min(Math.max(0, save.pos || 0), length - 1);
    return true;
  }
  save(): JourneySave | null {
    if (this.leg.kind !== "edge") return null;
    return { a: this.leg.edge.a.key, b: this.leg.edge.b.key, dir: this.leg.dir, pos: this.pos };
  }
  private setLeg(leg: Leg) {
    if (this.leg) {
      this.history.unshift(this.leg);
      if (this.history.length > 4) this.history.pop();
    }
    this.leg = leg;
  }
  /** Node at the end of the current edge leg. */
  nextNode(): RailNode {
    if (this.leg.kind === "conn") return this.leg.conn.to.other; // after the connector, next node is the far end
    return this.leg.dir > 0 ? this.leg.edge.b : this.leg.edge.a;
  }
  prevNode(): RailNode {
    if (this.leg.kind === "conn") return this.leg.conn.from.other;
    return this.leg.dir > 0 ? this.leg.edge.a : this.leg.edge.b;
  }
  /** Junction the tram will cross next and the movements available there. */
  upcoming(): { junction: Junction; options: RouteOption[]; arriving: EdgeEnd } | null {
    if (this.leg.kind !== "edge") return null;
    const node = this.nextNode();
    const j = junction(this.rail, node);
    const arriving = j.ends.find((e) => e.edge.key === (this.leg as { edge: RailEdge }).edge.key);
    if (!arriving) return null;
    const options = j.connectors
      .filter((c) => c.from === arriving)
      .sort((p, q) => p.turn - q.turn)
      .map((connector, index) => {
        const deg = (connector.turn * 180) / Math.PI;
        return {
          index,
          connector,
          destination: connector.to.other.name,
          direction: (deg > 20 ? "left" : deg < -20 ? "right" : "ahead") as RouteOption["direction"],
          turnDegrees: deg,
        };
      });
    return { junction: j, options, arriving };
  }
  /** Deterministic automatic pick: prefers gentle turns and larger towns. */
  autoChoice(options: RouteOption[]): number {
    if (!options.length) return -1;
    const leg = this.leg as { edge: RailEdge };
    const h = hash3(hashString(leg.edge.key), this.visits, 0, this.rail.world.salt);
    let total = 0;
    const weights = options.map((o) => {
      const w = (Math.cos(o.connector.turn) + 1.3) * (1 + (o.connector.to.other.settlement?.tier ?? 0) * 0.25);
      total += w;
      return w;
    });
    let r = (h / 4294967296) * total;
    for (let k = 0; k < weights.length; k++) if ((r -= weights[k]) <= 0) return k;
    return weights.length - 1;
  }
  /** Change ends at a terminus: continue back along the same line. */
  reverse() {
    if (this.leg.kind !== "edge") return;
    const leg = this.leg;
    this.history = [];
    const pos = leg.length - this.pos;
    this.leg = { kind: "edge", edge: leg.edge, dir: leg.dir > 0 ? -1 : 1, length: leg.length };
    this.pos = Math.max(0, pos);
    this.choice = null;
  }
  remaining() {
    return this.leg.length - this.pos;
  }
  /** Advance by ds metres (ds ≥ 0). Returns events crossed for UI/audio. */
  advance(ds: number): { junction?: string; reversed?: boolean } {
    const events: { junction?: string; reversed?: boolean } = {};
    this.pos += ds;
    let guard = 0;
    while (this.pos >= this.leg.length && guard++ < 8) {
      const over = this.pos - this.leg.length;
      if (this.leg.kind === "edge") {
        const up = this.upcoming();
        const opts = up?.options ?? [];
        if (!opts.length) {
          // Terminal: reverse onto the same line.
          const e = this.leg.edge;
          this.setLeg({ kind: "edge", edge: e, dir: this.leg.dir > 0 ? -1 : 1, length: this.leg.length });
          this.pos = 0;
          events.reversed = true;
          break;
        }
        const pick = this.choice !== null && this.choice < opts.length ? this.choice : this.autoChoice(opts);
        this.choice = null;
        this.visits++;
        events.junction = up!.junction.node.name;
        this.setLeg({ kind: "conn", conn: opts[pick].connector, length: opts[pick].connector.length });
      } else {
        this.setLeg(edgeLegFrom(this.leg.conn.to));
      }
      this.pos = over;
    }
    return events;
  }
  sample(out: Sample): Sample {
    return sampleLeg(this.leg, this.pos, out);
  }
  /** Sample `back` metres behind the current position (for articulated cars and history). */
  sampleBehind(back: number, out: Sample): Sample {
    let p = this.pos - back;
    if (p >= 0) return sampleLeg(this.leg, p, out);
    for (const leg of this.history) {
      p += leg.length;
      if (p >= 0) return sampleLeg(leg, p, out);
    }
    // Beyond retained history (e.g. just after reversing) extend along the edge itself.
    if (!this.history.length && this.leg.kind === "edge") return sampleLeg(this.leg, Math.max(-JUNCTION_RADIUS, this.pos - back), out);
    return sampleLeg(this.history[this.history.length - 1] ?? this.leg, 0, out);
  }
  /** Sample ahead within the current and the (predicted) next leg. */
  sampleAhead(ahead: number, out: Sample): Sample {
    const p = this.pos + ahead;
    if (p <= this.leg.length) return sampleLeg(this.leg, p, out);
    const next = this.predictNext();
    if (!next) return sampleLeg(this.leg, this.leg.length, out);
    return sampleLeg(next, Math.min(next.length, p - this.leg.length), out);
  }
  predictNext(): Leg | null {
    if (this.leg.kind === "conn") return edgeLegFrom(this.leg.conn.to);
    const up = this.upcoming();
    if (!up || !up.options.length) return null;
    const pick = this.choice !== null && this.choice < up.options.length ? this.choice : this.autoChoice(up.options);
    const c = up.options[pick].connector;
    return { kind: "conn", conn: c, length: c.length };
  }
  /** Curvature (1/m) of the current leg at local distance p. */
  curvatureAt(p: number): number {
    const leg = this.leg;
    if (p > leg.length) {
      const next = this.predictNext();
      if (next?.kind === "conn") return next.conn.curvature(p - leg.length);
      if (next?.kind === "edge") return Math.abs(next.edge.curvature(next.dir > 0 ? JUNCTION_RADIUS + p - leg.length : next.edge.length - JUNCTION_RADIUS - (p - leg.length)));
      return 0;
    }
    if (leg.kind === "conn") return leg.conn.curvature(p);
    const s = leg.dir > 0 ? JUNCTION_RADIUS + p : leg.edge.length - JUNCTION_RADIUS - p;
    return Math.abs(leg.edge.curvature(s));
  }
  /** Stops ahead on the current edge leg, as distances from the current position. */
  stopsAhead(): { stop: Stop; distance: number }[] {
    const leg = this.leg;
    if (leg.kind !== "edge") return [];
    const out: { stop: Stop; distance: number }[] = [];
    for (const stop of leg.edge.stops) {
      const local = leg.dir > 0 ? stop.s - JUNCTION_RADIUS : leg.edge.length - JUNCTION_RADIUS - stop.s;
      const d = local - this.pos;
      if (d > -1) out.push({ stop, distance: d });
    }
    return out.sort((p, q) => p.distance - q.distance);
  }
  urbanity(): number {
    const leg = this.leg;
    if (leg.kind === "conn") return leg.conn.to.edge.urbanAt(leg.conn.to.s);
    const s = leg.dir > 0 ? JUNCTION_RADIUS + this.pos : leg.edge.length - JUNCTION_RADIUS - this.pos;
    return leg.edge.urbanAt(s);
  }
  flag(): number {
    const leg = this.leg;
    if (leg.kind === "conn") return 0;
    const s = leg.dir > 0 ? JUNCTION_RADIUS + this.pos : leg.edge.length - JUNCTION_RADIUS - this.pos;
    return leg.edge.flagAt(s);
  }
}
export function edgeLegFrom(end: EdgeEnd): Leg {
  return { kind: "edge", edge: end.edge, dir: end.atA ? 1 : -1, length: end.edge.length - 2 * JUNCTION_RADIUS };
}
export function sampleLeg(leg: Leg, p: number, out: Sample): Sample {
  if (leg.kind === "conn") return leg.conn.sample(p, out);
  const e = leg.edge;
  if (leg.dir > 0) return e.sample(JUNCTION_RADIUS + p, out);
  e.sample(e.length - JUNCTION_RADIUS - p, out);
  out.dx = -out.dx;
  out.dz = -out.dz;
  out.grade = -out.grade;
  return out;
}
