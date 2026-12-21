// Ready-made parametric shapes (LightBurn's "Draw Shapes", and then some).
// Each shape is defined in a unit box, normalized so its visible outline fills
// the box you drag out, and regenerated whenever it is resized or edited.
import type { CurveNode, Path, Pt } from "./types";
import { ellipseNodes, flattenNodes, roundPath, withNodes } from "./bezier";
import { t } from "./i18n";

export type LibType =
  | "triangle" | "rtriangle" | "diamond" | "arrow" | "darrow" | "cross" | "gear"
  | "heart" | "shield" | "speech" | "crescent" | "ring" | "spiral"
  | "trapezoid" | "tag" | "scallop";

export interface LibShape {
  type: LibType;
  name: string;
  /** default integer parameter (gear teeth, spiral turns) */
  sides?: number;
  sidesLabel?: string;
  /** default ratio parameter (arrow shaft, cross arm, gear root, ring hole) */
  inner?: number;
  innerLabel?: string;
  /** straight-edged, so corners can take a radius */
  roundable: boolean;
}

export const LIBRARY: LibShape[] = [
  { type: "triangle", name: t("Triangle"), roundable: true },
  { type: "rtriangle", name: t("Right triangle"), roundable: true },
  { type: "diamond", name: t("Diamond"), roundable: true },
  { type: "trapezoid", name: t("Trapezoid"), inner: 0.6, innerLabel: t("Top width"), roundable: true },
  { type: "arrow", name: t("Arrow"), inner: 0.4, innerLabel: t("Shaft width"), roundable: true },
  { type: "darrow", name: t("Double arrow"), inner: 0.4, innerLabel: t("Shaft width"), roundable: true },
  { type: "cross", name: t("Cross"), inner: 0.34, innerLabel: t("Arm width"), roundable: true },
  { type: "speech", name: t("Speech bubble"), roundable: true },
  { type: "tag", name: t("Gift tag"), inner: 0.4, innerLabel: t("Hole size"), roundable: true },
  { type: "gear", name: t("Gear"), sides: 12, sidesLabel: t("Teeth"), inner: 0.8, innerLabel: t("Root depth"), roundable: true },
  { type: "heart", name: t("Heart"), roundable: false },
  { type: "shield", name: t("Shield"), roundable: false },
  { type: "crescent", name: t("Crescent"), roundable: false },
  { type: "ring", name: t("Ring / washer"), inner: 0.55, innerLabel: t("Hole size"), roundable: false },
  { type: "scallop", name: t("Scalloped circle"), sides: 12, sidesLabel: t("Scallops"), roundable: false },
  { type: "spiral", name: t("Spiral"), sides: 3, sidesLabel: t("Turns"), roundable: false },
];

export const libInfo = (t: string) => LIBRARY.find((l) => l.type === t);
export const isLibType = (t: string): t is LibType => !!libInfo(t);

const P = (x: number, y: number): Pt => ({ x, y });
const poly = (pts: Pt[]): Path => ({ closed: true, pts });

/** Raw unit-space geometry (not yet normalized). */
function raw(type: LibType, sides: number, inner: number): Path[] {
  const t = Math.min(0.95, Math.max(0.05, inner));
  switch (type) {
    case "triangle": return [poly([P(0.5, 0), P(1, 1), P(0, 1)])];
    case "rtriangle": return [poly([P(0, 0), P(1, 1), P(0, 1)])];
    case "diamond": return [poly([P(0.5, 0), P(1, 0.5), P(0.5, 1), P(0, 0.5)])];
    case "arrow": {
      const a = 0.5 - t / 2, b = 0.5 + t / 2;
      return [poly([P(0, a), P(0.6, a), P(0.6, 0), P(1, 0.5), P(0.6, 1), P(0.6, b), P(0, b)])];
    }
    case "darrow": {
      const a = 0.5 - t / 2, b = 0.5 + t / 2;
      return [poly([P(0, 0.5), P(0.3, 0), P(0.3, a), P(0.7, a), P(0.7, 0), P(1, 0.5), P(0.7, 1), P(0.7, b), P(0.3, b), P(0.3, 1)])];
    }
    case "cross": {
      const a = 0.5 - t / 2, b = 0.5 + t / 2;
      return [poly([P(a, 0), P(b, 0), P(b, a), P(1, a), P(1, b), P(b, b), P(b, 1), P(a, 1), P(a, b), P(0, b), P(0, a), P(a, a)])];
    }
    case "trapezoid": {
      const a = 0.5 - t / 2, b = 0.5 + t / 2;
      return [poly([P(a, 0), P(b, 0), P(1, 1), P(0, 1)])];
    }
    case "tag": {
      // a luggage / gift tag pointing left, with a hole for the string
      const r = 0.25 * t;
      return [poly([P(0.3, 0), P(1, 0), P(1, 1), P(0.3, 1), P(0, 0.5)]), withNodes(ellipseNodes(0.24, 0.5, r, r), true)];
    }
    case "scallop": {
      // round bumps meeting in small notches, like a coaster or a badge
      const n = Math.max(3, Math.min(64, Math.round(sides)));
      const steps = n * 24, depth = Math.min(0.12, 1.2 / n);
      const pts: Pt[] = [];
      for (let i = 0; i < steps; i++) {
        let a = (i / steps) * Math.PI * 2; const b = Math.abs(Math.cos((n * a) / 2));
        const r = 0.5 - depth + depth * Math.sqrt(b); // a bump at the top, notches between
        a -= Math.PI / 2;
        pts.push(P(0.5 + r * Math.cos(a), 0.5 + r * Math.sin(a)));
      }
      return [poly(pts)];
    }
    case "speech":
      return [poly([P(0, 0), P(1, 0), P(1, 0.75), P(0.42, 0.75), P(0.2, 1), P(0.25, 0.75), P(0, 0.75)])];
    case "gear": {
      const n = Math.max(3, Math.round(sides));
      const ro = 0.5, rr = 0.5 * Math.min(0.95, Math.max(0.4, t));
      const pts: Pt[] = [];
      for (let k = 0; k < n; k++) {
        const a = (k / n) * Math.PI * 2 - Math.PI / 2, p = (Math.PI * 2) / n;
        for (const [r, f] of [[rr, 0], [ro, 0.2], [ro, 0.45], [rr, 0.65]] as const)
          pts.push(P(0.5 + r * Math.cos(a + f * p), 0.5 + r * Math.sin(a + f * p)));
      }
      return [poly(pts), withNodes(ellipseNodes(0.5, 0.5, rr * 0.3, rr * 0.3), true)];
    }
    case "heart": {
      const nodes: CurveNode[] = [
        { x: 0.5, y: 0.3, in: P(0.5, 0.1), out: P(0.5, 0.1) },
        { x: 0.05, y: 0.2, in: P(0.2, 0), out: P(-0.1, 0.45), smooth: true },
        { x: 0.5, y: 1, in: P(0.25, 0.72), out: P(0.75, 0.72) },
        { x: 0.95, y: 0.2, in: P(1.1, 0.45), out: P(0.8, 0), smooth: true },
      ];
      return [withNodes(nodes, true)];
    }
    case "shield": {
      const nodes: CurveNode[] = [
        { x: 0, y: 0 },
        { x: 1, y: 0 },
        { x: 1, y: 0.45, out: P(1, 0.78) },
        { x: 0.5, y: 1, in: P(0.82, 0.9), out: P(0.18, 0.9) },
        { x: 0, y: 0.45, in: P(0, 0.78) },
      ];
      return [withNodes(nodes, true)];
    }
    case "crescent": {
      const k = 0.5522847498 * 0.5;
      const nodes: CurveNode[] = [
        { x: 0.5, y: 0, in: P(0.15, 0.3), out: P(0.5 - k, 0) },
        { x: 0, y: 0.5, in: P(0, 0.5 - k), out: P(0, 0.5 + k), smooth: true },
        { x: 0.5, y: 1, in: P(0.5 - k, 1), out: P(0.15, 0.7) },
      ];
      return [withNodes(nodes, true)];
    }
    case "ring":
      return [withNodes(ellipseNodes(0.5, 0.5, 0.5, 0.5), true), withNodes(ellipseNodes(0.5, 0.5, 0.5 * t, 0.5 * t), true)];
    case "spiral": {
      const turns = Math.max(1, Math.min(30, sides));
      const steps = Math.ceil(turns * 72);
      const pts: Pt[] = [];
      for (let i = 0; i <= steps; i++) {
        const a = (i / steps) * turns * Math.PI * 2, r = (0.5 * i) / steps;
        pts.push(P(0.5 + r * Math.cos(a), 0.5 + r * Math.sin(a)));
      }
      return [{ closed: false, pts }];
    }
  }
}

/** Library shape fitted to a box (mm), with optional rounded corners. */
export function libraryPaths(type: LibType, x: number, y: number, w: number, h: number, sides: number, inner: number, radius: number, radii?: Record<number, number>, cove = false, coves?: Record<number, boolean>): Path[] {
  const paths = raw(type, sides, inner);
  // normalize on the visible outline so the drawn box is the shape's real size
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of paths) for (const q of p.nodes ? flattenNodes(p.nodes, p.closed, 0.002) : p.pts) {
    x0 = Math.min(x0, q.x); y0 = Math.min(y0, q.y); x1 = Math.max(x1, q.x); y1 = Math.max(y1, q.y);
  }
  const sx = w / (x1 - x0 || 1), sy = h / (y1 - y0 || 1);
  const f = (q: Pt): Pt => ({ x: x + (q.x - x0) * sx, y: y + (q.y - y0) * sy });
  return paths.map((p, i) => {
    if (p.nodes) return withNodes(p.nodes.map((n) => ({ ...n, ...f(n), in: n.in && f(n.in), out: n.out && f(n.out) })), p.closed);
    const pts = p.pts.map(f);
    // fillets go on the outline only (e.g. not the gear's axle hole)
    if (p.closed && i === 0 && libInfo(type)?.roundable) return roundPath({ closed: true, pts }, radius, radii, cove, coves);
    return { closed: p.closed, pts };
  });
}

/** SVG path data for a 24×24 toolbar icon, generated from the shape itself. */
export function iconPath(type: LibType): string {
  const info = libInfo(type)!;
  const paths = libraryPaths(type, 2, 2, 20, 20, info.sides ?? 6, info.inner ?? 0.45, 0);
  return paths
    .map((p) => {
      const pts = p.pts;
      return pts.map((q, i) => `${i ? "L" : "M"}${q.x.toFixed(2)} ${q.y.toFixed(2)}`).join("") + (p.closed ? "Z" : "");
    })
    .join("");
}
