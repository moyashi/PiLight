// A frame on the Virtual Laser (the user, 2026-12-22): its moves have the laser off, so without help its window shows
// nothing. The window draws the frame's lines in red for as long as it runs, and the red dot on them.

/** The frame a tab's simulated laser is tracing: its lines, on the design where the job goes. */
export interface SimFrame {
  shapes: [number, number][][];
  /** a galvo card's: round and round until Stop. Otherwise once, with the head */
  loops: boolean;
}

/** One turn of a looping frame lasts about this long in the window, s. A real galvo is round in a blink: slower, the dot
 *  can be followed. */
const TURN = { perMm: 1 / 150, min: 1.5, max: 8 };

/** Where the dot of a looping frame is after `t` seconds: along each shape in turn, jumping to the next. */
export function dotAt(shapes: [number, number][][], t: number): [number, number] | null {
  const long = (a: [number, number], b: [number, number]) => Math.hypot(b[0] - a[0], b[1] - a[1]);
  const lens = shapes.map((s) => s.slice(1).reduce((n, p, i) => n + long(s[i], p), 0));
  const total = lens.reduce((a, b) => a + b, 0);
  if (!(total > 0)) return shapes[0]?.[0] ?? null;
  const turn = Math.min(TURN.max, Math.max(TURN.min, total * TURN.perMm));
  let left = ((t / turn) % 1) * total;
  for (let k = 0; k < shapes.length; k++) {
    if (left > lens[k]) { left -= lens[k]; continue; }
    for (let i = 1; i < shapes[k].length; i++) {
      const [a, b] = [shapes[k][i - 1], shapes[k][i]];
      const d = long(a, b);
      if (left <= d) return d > 0 ? [a[0] + ((b[0] - a[0]) * left) / d, a[1] + ((b[1] - a[1]) * left) / d] : a;
      left -= d;
    }
  }
  const last = shapes[shapes.length - 1];
  return last[last.length - 1];
}
