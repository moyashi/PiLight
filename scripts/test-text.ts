// Checks the AI's add_text and edit_text tools, horizontal and vertical: what they store in the text's settings,
// and where each letter is drawn (vertical text: upright letters down columns, left to right, or right to left for
// Chinese, Japanese or Korean; alignment = top / middle / bottom). Tauri's calls and the drawing canvas are stood in
// for: the canvas records each fillText, and tracing a picture gives back its frame. Run with `npm run test-text`.
type Drawn = { ch: string; x: number; y: number; align: string };
let drawn: Drawn[] = [];
const PNG = "iVBORw0KGgo=";
const read: string[] = [];
const fontPx = (font: string) => Number(/(\d+(?:\.\d+)?)px/.exec(font)?.[1] ?? 10);
let canvases: { font: string; width: number; height: number }[] = [];
function fakeCanvas() {
  const ctx: any = {
    font: "10px sans-serif",
    textAlign: "start",
    textBaseline: "alphabetic",
    fillStyle: "#000",
    fillRect() {},
    measureText(t: string) { return { width: Array.from(t).length * fontPx(ctx.font) * 0.6 }; },
    fillText(t: string, x: number, y: number) {
      if (ctx.fillStyle !== "#000") return;
      // a whole line is drawn at once when there's no letter spacing: split it as measureText would
      let at = x;
      for (const ch of Array.from(t)) { drawn.push({ ch, x: at, y, align: ctx.textAlign }); at += fontPx(ctx.font) * 0.6; }
    },
  };
  const c = { width: 0, height: 0, getContext: () => ctx, toDataURL: () => { canvases.push({ font: ctx.font, width: c.width, height: c.height }); return "data:image/png;base64,"; } };
  return c;
}
const invoke = async (cmd: string, a: any) => {
  if (cmd === "trace_png") return [{ closed: true, pts: [{ x: a.x, y: a.y }, { x: a.x + a.w, y: a.y }, { x: a.x + a.w, y: a.y + a.h }, { x: a.x, y: a.y + a.h }] }];
  if (cmd === "fit_curves") return a.paths;
  if (cmd === "read_file_b64") { read.push(a.path); return PNG; }
  if (cmd === "import_image") return { id: "img1", w: 400, h: 200 };
  return null;
};
Object.assign(globalThis, {
  // pictures never load here: they're kept as they came
  Image: class { onerror?: () => void; set src(_: string) { setTimeout(() => this.onerror?.()); } },
  document: { createElement: () => fakeCanvas() },
  window: Object.assign(globalThis, {
    __TAURI_INTERNALS__: { invoke, transformCallback: () => 1, metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } } },
  }),
});

let failed = 0;
let checks = 0;
function check(ok: unknown, what: string) {
  checks++;
  if (!ok) { failed++; console.error(`✗ ${what}`); }
}
const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;

(async () => {
  const S = await import("../src/lib/store");
  const { runTool } = await import("../src/lib/mcp");
  const item = (id: string) => S.getState().doc.items.find((i) => i.id === id) as any;
  const add = async (a: Record<string, unknown>) => {
    drawn = [];
    const r = (await runTool("add_text", { x: 10, y: 10, size: 10, ...a })) as { id: string };
    return { id: r.id, drawn: drawn.slice() };
  };
  const at = (d: Drawn[], ch: string) => d.find((g) => g.ch === ch)!;

  // horizontal (the default): no orientation stored, letters along a line
  {
    const { id, drawn: d } = await add({ text: "AB" });
    check(item(id).text.orientation === undefined, "horizontal text stores no orientation");
    check(near(at(d, "A").y, at(d, "B").y) && at(d, "B").x > at(d, "A").x, "horizontal letters go left to right on one line");
  }

  // vertical: stored, letters upright one under the other, lines as columns left to right
  {
    const { id, drawn: d } = await add({ text: "AB\nCDE", orientation: "vertical" });
    check(item(id).text.orientation === "vertical", "add_text stores orientation vertical");
    check(d.length === 5 && d.every((g) => g.align === "center"), "vertical text draws each letter on its own, centered in its column");
    check(near(at(d, "A").x, at(d, "B").x) && at(d, "B").y > at(d, "A").y, "vertical letters go down a column");
    check(at(d, "C").x > at(d, "A").x, "vertical columns go left to right");
    check(near(at(d, "A").y, at(d, "C").y), "vertical text aligned left starts its columns at the top");
  }

  // vertical alignment: center = middle, right = bottom
  {
    const mid = (await add({ text: "AB\nCDE", orientation: "vertical", align: "center" })).drawn;
    const bot = (await add({ text: "AB\nCDE", orientation: "vertical", align: "right" })).drawn;
    const step = at(mid, "D").y - at(mid, "C").y;
    check(near(at(mid, "A").y - at(mid, "C").y, step / 2), "align center puts a shorter column in the middle");
    check(near(at(bot, "B").y, at(bot, "E").y), "align right puts a shorter column at the bottom");
  }

  // Chinese: columns right to left
  {
    const { drawn: d } = await add({ text: "开门\n营业中", orientation: "vertical" });
    check(at(d, "开").x > at(d, "营").x, "Chinese vertical text runs its columns right to left");
    check(near(at(d, "开").y, at(d, "营").y), "Chinese columns start at the top too");
  }

  // how finely it's drawn: small text as finely as large, a big block of small text only as much as the canvas holds
  {
    const { densityFor, textToPaths } = await import("../src/lib/actions/text");
    const small = { size: 3, font: "Arial", bold: false, italic: false };
    const width = async (content: string, size = 3) => {
      canvases = [];
      await textToPaths({ ...small, size, content } as any, 0, 0);
      return canvases[canvases.length - 1];
    };
    const one = await width("AB");
    check(near(fontPx(one.font), 450), "3 mm text is drawn at 150 px per mm");
    check(near(fontPx((await width("AB", 50)).font), 1200), "50 mm text is drawn 1200 px high");
    const block = await width(Array(14).fill("M".repeat(55)).join("\n"));
    check(block.width * block.height <= 16e6 && block.width <= 16000 && fontPx(block.font) >= 120, "a block of 3 mm text fits the canvas, no coarser than it was");
    check(densityFor(3, 150, 60000, 40000) === 40 && densityFor(100, 12, 40000, 9000) === 12, "never coarser than text was before");
    const guide = { closed: false, pts: [{ x: 0, y: 0 }, { x: 500, y: 0 }] };
    const tall = async (size: number) => {
      const p = await textToPaths({ ...small, size, content: "A", onPath: { guide, offset: 0, spacing: 0, lift: 0, flip: false } } as any, 0, 0);
      const ys = p.flatMap((q) => q.pts.map((t) => t.y));
      return Math.max(...ys) - Math.min(...ys);
    };
    const [t10, t20] = [await tall(10), await tall(20)];
    check(t20 > t10 * 1.8, `text on a path changes size (${t10} → ${t20})`);
  }

  // something that isn't "vertical" stays horizontal
  {
    const { id } = await add({ text: "AB", orientation: "sideways" });
    check(item(id).text.orientation === undefined, "an unknown orientation is left out");
  }

  // edit_text switches it either way
  {
    const { id } = await add({ text: "AB" });
    await runTool("edit_text", { id, orientation: "vertical" });
    check(item(id).text.orientation === "vertical", "edit_text turns a text vertical");
    await runTool("edit_text", { id, orientation: "horizontal" });
    check(item(id).text.orientation === undefined, "edit_text turns it back to horizontal");
    await runTool("edit_text", { id, size: 12 });
    check(item(id).text.orientation === undefined && item(id).text.size === 12, "edit_text without orientation leaves it alone");
  }

  // pictures: placed and sized as asked, only on image layers, only from a full path on this computer
  {
    const before = S.getState().doc.items.length;
    const r = (await runTool("add_picture", { path: "/tmp/a b.png", x: 5, y: 7, width: 40 })) as { id: string; layer_id: string };
    const p = item(r.id);
    check(read.join() === "/tmp/a b.png" && p.kind === "image" && p.name === "a b.png", "add_picture reads the file");
    check(near(p.x, 5) && near(p.y, 7) && near(p.w, 40) && near(p.h, 20), "add_picture places it and keeps its proportions");
    check(S.getState().doc.layers.find((l) => l.id === r.layer_id)?.mode === "image", "add_picture uses an image layer");
    const q = item(((await runTool("add_picture", { data: "data:image/png;base64," + PNG, x: 50, y: 60, anchor: "center", width: 30, height: 30 })) as { id: string }).id);
    check(near(q.x, 35) && near(q.y, 45) && near(q.w, 30) && near(q.h, 30) && read.length === 1, "add_picture takes data, centered, both sizes");
    check(S.getState().doc.items.length === before + 2, "one object each");
    const line = S.getState().doc.layers.find((l) => l.mode !== "image")!;
    const bad: [Record<string, unknown>, string][] = [
      [{}, "nothing given"], [{ path: "/a.png", data: PNG }, "both given"], [{ path: "a.png" }, "not a full path"], [{ path: "/etc/passwd" }, "not a picture"],
      [{ path: "\\\\server\\share\\a.png" }, "a network path"], [{ path: "//server/share/a.png" }, "a network path with slashes"], [{ data: "aGVsbG8=" }, "data that isn't a picture"],
      [{ path: "/a.png", layer_id: line.id }, "a layer that isn't for pictures"], [{ path: "/a.png", width: 0 }, "no width"],
    ];
    for (const [args, what] of bad) check(await runTool("add_picture", args).then(() => false, () => true), `add_picture refuses ${what}`);
    check(read.length === 1 && S.getState().doc.items.length === before + 2, "what's refused isn't read or added");
  }

  // the tool list offers it on both tools
  {
    const tools = (await import("../src/lib/mcpTools.json")).default as { name: string; inputSchema: { properties: Record<string, { enum?: string[] }> } }[];
    for (const n of ["add_text", "edit_text"]) {
      const o = tools.find((t) => t.name === n)?.inputSchema.properties.orientation;
      check(o && o.enum?.join() === "horizontal,vertical", `${n} lists orientation horizontal / vertical`);
    }
  }

  // the font list draws what's in view and loads typefaces in turn, so hundreds don't freeze the window (issue 127)
  {
    const { FONT_ROW, rowsInView, scrollToRow, loadInTurn } = await import("../src/lib/fontList");
    check(rowsInView(0, 300, 700).join() === "0,15" && rowsInView(350 * FONT_ROW, 300, 700).join() === "346,365", "font list: only the rows in view, and a few more");
    check(rowsInView(699 * FONT_ROW, 300, 700)[1] === 700 && rowsInView(9e5, 300, 3).join() === "3,3" && rowsInView(0, 300, 0).join() === "0,0", "font list: its end, and an empty one");
    check(scrollToRow(20, 0, 300) === 21 * FONT_ROW - 300 && scrollToRow(2, 500, 300) === 2 * FONT_ROW && scrollToRow(3, 0, 300) === 0, "font list: the arrow keys keep the row in view");
    let clock = 0;
    const queue: (() => void)[] = [], loaded: string[] = [], batches: number[] = [];
    const opts = { now: () => clock, later: (f: () => void) => { queue.push(f); return () => void queue.splice(queue.indexOf(f), 1); } };
    const slow = (f: string) => { clock += 4; loaded.push(f); };
    const names = Array.from({ length: 10 }, (_, k) => `f${k}`);
    loadInTurn(names, slow, (b) => batches.push(b.length), opts);
    check(loaded.length === 0, "font list: nothing is loaded before the names show");
    while (queue.length) queue.shift()!();
    check(batches.join() === "3,3,3,1" && loaded.join() === names.join(), `font list: a few at a time, then a pause (${batches})`);
    batches.length = 0;
    loadInTurn(names.slice(0, 3), () => { clock += 500; }, (b) => batches.push(b.length), opts);
    while (queue.length) queue.shift()!();
    check(batches.join() === "1,1,1", "font list: a slow font is a batch of its own");
    batches.length = 0;
    const stop = loadInTurn(names, slow, (b) => batches.push(b.length), opts);
    queue.shift()!(); stop();
    check(batches.length === 1 && queue.length === 0, "font list: scrolling on or closing it stops the rest");
  }

  if (failed) { console.error(`${failed} of ${checks} text checks failed.`); process.exit(1); }
  console.log(`All ${checks} text checks passed.`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
