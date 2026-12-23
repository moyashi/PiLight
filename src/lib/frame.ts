import { itemBox, unionBox } from "./geom";
import type { Doc, FinishAt, Machine, Pt } from "./types";
import { workArea } from "./workArea";

/** What Frame traces: the box round the job, a rubber band stretched round it all, or the outline: the outer edge of
 *  each shape by itself (LightBurn's contour framing; the user named it, 2026-12-22). In Rust that one is `silhouette`. */
export type FrameMode = "box" | "band" | "outline";

/** A galvo jumps from shape to shape at once; a head on rails would take minutes over a page of text (the user,
 *  2026-12-22). */
export const canOutline = (m: Pick<Machine, "motion"> | null | undefined) => m?.motion === "galvo";

/** The frame this laser does: one that can't outline uses the rubber band instead. */
export const frameModeOn = (mode: FrameMode, m: Pick<Machine, "motion"> | null | undefined): FrameMode => (mode === "outline" && !canOutline(m) ? "band" : mode);

/** The mode after this one, as the button left of Frame goes through them. */
export function nextFrameMode(mode: FrameMode, m: Pick<Machine, "motion"> | null | undefined): FrameMode {
  const all: FrameMode[] = canOutline(m) ? ["box", "band", "outline"] : ["box", "band"];
  return all[(all.indexOf(frameModeOn(mode, m)) + 1) % all.length];
}

/** The red dot held at the middle of the field (the user, 2026-12-23): the cards light it only while they trace, so it's a frame
 *  too small to see as one, traced slowly so the card isn't flooded with moves. Flat: the field's middle, whatever a rotary is set to. */
export function redDotFrame(m: Machine): { path: [number, number][]; machine: Machine } {
  const r = 0.1, x = m.bedW / 2, y = m.bedH / 2;
  const machine: Machine = { ...m, rotary: { ...m.rotary, enabled: false } };
  if (m.galvo) machine.galvo = { ...m.galvo, frameSpeed: 50 };
  return { path: [[x - r, y], [x, y - r], [x + r, y], [x, y + r], [x - r, y]], machine };
}

/** An outline frame as G-code (galvos that take it, and the Virtual Laser): each shape reached with G0 and the beam
 *  off, whatever the frame's power. `shapes` are machine coordinates, `feed` mm/min. */
export function shapeMoves(shapes: [number, number][][], feed: number, m: Machine, laserOn: boolean): string[] {
  const at = ([x, y]: [number, number]) => `X${x.toFixed(3)} Y${y.toFixed(3)}`;
  return shapes.flatMap((s) => {
    const moves = frameMoves(s.map((p) => `G1 ${at(p)} F${feed}`), m, laserOn);
    return laserOn ? moves : ["M5", `G0 ${at(s[0])}`, ...moves.slice(2)];
  });
}

/** GRBL lasers can frame with a faint beam (Device Settings ▸ "Frame with the laser on low"): the user asked for 1–2 %;
 *  more than this would burn, so the field stops here. */
export const FRAME_POWER_MAX = 5;

/** the low-power frame's power, in % of full power (1 % unless set; never above FRAME_POWER_MAX) */
export function framePowerPct(m: Machine): number {
  const p = m.framePower;
  return typeof p === "number" && isFinite(p) && p > 0 ? Math.min(p, FRAME_POWER_MAX) : 1;
}

/** Turns a frame's moves (each "G1 … F…") into a low-power frame: the head goes to the first point with the laser
 *  off (G0), the beam comes on at the frame power, traces the rest, and goes off again. Laser-off framing (the
 *  default, and always for an AI assistant) keeps the moves as they are, after an M5. */
export function frameMoves(moves: string[], m: Machine, laserOn: boolean): string[] {
  if (!laserOn || !moves.length) return ["M5", ...moves];
  const s = Math.max(1, Math.round((m.sMax * framePowerPct(m)) / 100));
  const first = moves[0].replace(/^G1 /, "G0 ").replace(/ F[\d.]+$/, "");
  return ["M5", first, `${m.dynamicPower ? "M4" : "M3"} S${s}`, ...moves.slice(1), "M5"];
}

/** A galvo's rotary frame (the user, 2026-12-11: "All rotary jobs should frame and start at 0 rather than the
 *  center"): the object is put where the burn starts, and a galvo burns its rotary jobs in strips on the field's
 *  middle line, beginning with the design's top edge. The strips are cut from the job turned half round about the
 *  field's middle (Rust `galvo_rotary::turned_round`, so the burn rolls toward the front), so the frame is turned the
 *  same way and moved to start on that line, running back from it as the burn does; what runs past the field's edge
 *  (the rest of the way round) is held at the edge. Other lasers' loops come back as they are. `all`: every shape of the
 *  frame, when `loop` is only one of them. */
export function galvoRotaryLoop(loop: [number, number][], m: Machine, all = loop): [number, number][] {
  const r = m.rotary;
  if (!r?.enabled || m.motion !== "galvo" || !loop.length) return loop;
  const turned = (l: [number, number][]) => l.map(([x, y]) => [m.bedW - x, m.bedH - y] as [number, number]);
  const across = !!r.frontToBack; // the way round runs along the field's X
  const i = across ? 0 : 1;
  // the design's start, after the half turn: the loop's far edge
  const start = turned(all).reduce((v, p) => Math.max(v, p[i]), -Infinity);
  const line = (across ? m.bedW : m.bedH) / 2;
  const edge = across ? m.bedW : m.bedH;
  return turned(loop).map((p) => {
    const q: [number, number] = [p[0], p[1]];
    q[i] = Math.min(edge, Math.max(0, p[i] - start + line));
    return q;
  });
}

/** The same for the shapes of an outline frame, without those wholly past the field's edge (further round the object). */
export function galvoRotaryShapes(shapes: [number, number][][], m: Machine): [number, number][][] {
  if (!m.rotary?.enabled || m.motion !== "galvo") return shapes;
  const all = shapes.flat();
  const i = m.rotary.frontToBack ? 0 : 1;
  return shapes.map((s) => galvoRotaryLoop(s, m, all)).filter((s) => s.some((p) => p[i] > 0));
}

/** A laser's finish position (Device Settings ▸ "Return to finish position"). Unset: its zero, as PiLight's jobs have
 *  always ended; a Ruida is left to do as its own settings say. The Rust side: `Machine::rest_at`. */
export const finishOf = (m: Pick<Machine, "finishAt" | "controller">): FinishAt => m.finishAt ?? { on: m.controller !== "ruida", x: 0, y: 0 };

/** Where the head goes after a G-code frame (machine coordinates), or null to stay where it ended. Started from the
 *  head or a user origin: back where it was; placed as on the design: the finish position. `mode` is the frame's Start
 *  From, `head` where the head is now (null: not known), `user` the user origin. */
export function frameEnd(m: Machine, mode: string | undefined, head: [number, number] | null, user: [number, number]): [number, number] | null {
  if (mode === "current") return head;
  if (mode === "user") return head ?? user;
  const f = finishOf(m);
  // on a rotary the Y (or A) turns the object: it stays as the frame left it
  if (!f.on || m.rotary?.enabled) return null;
  const [x0, y0] = m.origin === "center" ? [-m.bedW / 2, -m.bedH / 2] : [0, 0];
  const held = (v: number, lo: number, len: number) => Math.min(lo + len, Math.max(lo, v));
  return [held(f.x, x0, m.bedW), held(f.y, y0, m.bedH)];
}

/** The point of the design that lands on the head (Start From: Current position) or the user origin, or null when jobs
 *  go where they're drawn. From the shapes' boxes, as `plan::place` does from the burns: a picture's white edges count
 *  here and not there. */
export function jobOrigin(doc: Doc, m: Machine): Pt | null {
  const sf = m.startFrom;
  if (!sf || sf.mode === "absolute") return null;
  const burning = new Set(doc.layers.filter((l) => l.enabled && [l, ...(l.subs ?? [])].some((x) => x.enabled && x.mode !== "tool")).map((l) => l.id));
  const { w, h } = workArea(m);
  // what lies wholly off the work area isn't burned
  const b = unionBox(doc.items.filter((i) => {
    if (!burning.has(i.layerId)) return false;
    const x = itemBox(i);
    return x.maxX >= 0 && x.minX <= w && x.maxY >= 0 && x.minY <= h;
  }));
  if (!b) return null;
  const a = Math.min(8, sf.anchor);
  return { x: b.minX + ((b.maxX - b.minX) * (a % 3)) / 2, y: b.minY + ((b.maxY - b.minY) * Math.floor(a / 3)) / 2 };
}

/** Where the head is on the design (PiLight#86, 2026-12-21): with Start From Current position or User origin the job
 *  isn't where it's drawn, so the head is drawn where it is over the design, not on the bed. Running, the job is
 *  where the head was when it was sent; idle, a job would start right at the head, so it's on the job's start point. */
export function headOnDesign(st: { x: number; y: number; state: string }, origin: Pt | null, m: Machine | null, s: { progress: { running: boolean } | null; framing: boolean; runFrom: Pt | null }): Pt {
  const sf = m?.startFrom;
  if (!origin || !sf || sf.mode === "absolute") return { x: st.x, y: st.y };
  const busy = !!s.progress?.running || s.framing || st.state === "Run" || st.state === "Hold";
  const target = sf.mode === "user" ? { x: sf.userX, y: sf.userY } : busy && s.runFrom ? s.runFrom : { x: st.x, y: st.y };
  return { x: st.x - (target.x - origin.x), y: st.y - (target.y - origin.y) };
}

