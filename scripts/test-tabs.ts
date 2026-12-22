// Checks laser tabs' state (src/lib/store.ts, src/lib/tabs.ts): each tab keeps its own design, undo, laser and
// job; a background tab's laser events change only that tab, without anyone redrawing the wrong one; a job being
// got ready holds its tab in front; closing a tab. Run with `npm run test-tabs` (bundled by esbuild, run by node).
import {
  addTab, commit, freshTab, getState, holdTab, inTab, moveTab, setState, subscribeStore, switchTab, tabHeld, tabLocal, tabOfSession, tabState, undo,
} from "../src/lib/store";
import { cantClose, closeLaserTab, newLaserTab, tabForNewLaser, tabLabels } from "../src/lib/tabs";
import { setSimOpen, simTab } from "../src/lib/simLink";
import type { Item, Machine } from "../src/lib/types";

let failed = 0;
let checks = 0;
function check(ok: unknown, what: string) {
  checks++;
  if (!ok) {
    failed++;
    console.error(`✗ ${what}`);
  }
}

const laser = (id: string, name: string) => ({ id, name, bedW: 400, bedH: 400 }) as unknown as Machine;
const square = (id: string): Item => ({ kind: "vector", id, layerId: getState().doc.layers[0].id, name: id, paths: [] }) as unknown as Item;

// a module's own per-tab state (as the job log keeps its current job)
let mine = "first tab's";
tabLocal({ save: () => mine, load: (v) => { mine = v ?? "fresh"; } });

// tab 1: a laser, a design with one shape, connected as connection 101
const t1 = getState().tabId;
setState({ machine: laser("acmer", "Acmer S1"), connected: true, session: 101 });
commit({ ...getState().doc, items: [square("a")] });
check(getState().dirty && getState().doc.items.length === 1, "tab 1 has its shape");

// tab 2: a new tab, no laser picked, empty, not connected
const t2 = newLaserTab()!;
check(t2 && getState().tabId === t2 && getState().tabs.join() === [t1, t2].join(), "a new tab comes to the front, after the first");
let s = getState();
check(s.doc.items.length === 0 && !s.dirty && !s.connected && s.session === 0 && s.machine === null, "a new tab: empty, no laser picked, not connected");
check(mine === "fresh", "a module's per-tab state starts afresh in a new tab");
undo();
check(getState().doc.items.length === 0, "undo in the new tab doesn't bring back the first tab's design");
setState({ machine: laser("sim", "Virtual Laser"), connected: true, session: 202, connKind: "virtual" });
commit({ ...getState().doc, items: [square("b"), square("c")] });
mine = "second tab's";

// back to tab 1: everything as it was
check(switchTab(t1), "switch back to tab 1");
s = getState();
check(s.doc.items.map((i) => i.id).join() === "a" && s.machine?.id === "acmer" && s.session === 101, "tab 1's design, laser and connection come back");
check(mine === "first tab's", "a module's per-tab state comes back");
undo();
check(getState().doc.items.length === 0, "tab 1's undo is its own");
check(tabState(t2)!.doc.items.length === 2, "tab 2's design waits in the back");

// connections → tabs
check(tabOfSession(101) === t1 && tabOfSession(202) === t2 && tabOfSession(0) === undefined && tabOfSession(999) === undefined, "each connection's tab");

// a background tab's laser event: changes that tab only, and nobody redraws in the middle
let draws = 0;
let wrong = 0;
const stop = subscribeStore(() => {
  draws++;
  if (getState().tabId !== t1 || getState().session !== 101) wrong++;
});
const r = inTab(t2, () => {
  setState({ progress: { running: true, byTime: false, estimateS: 0, sent: 50, acked: 40, total: 100, errors: 0, elapsedS: 3 } as never });
  setState({ toast: { text: "from tab 2", kind: "info" } });
  check(getState().tabId === t2 && getState().session === 202, "inside, tab 2's state is in place");
  check(mine === "second tab's", "inside, tab 2's module state is in place");
  return "done";
});
stop();
check(r === "done", "inTab gives back what it ran");
check(draws === 1 && wrong === 0, `one redraw after, never in the middle (${draws} draws, ${wrong} wrong)`);
check(!getState().progress && tabState(t2)!.progress?.acked === 40, "the progress went to tab 2, not the front tab");
check(getState().toast?.text === "from tab 2", "what it did to the app's state (a toast) stays");
check(mine === "first tab's" && getState().tabId === t1, "the front tab is back as it was");
check(getState().tabsSeq > 0, "the tab bar hears of it");

// labels
const labels = tabLabels();
check(labels.length === 2 && labels[1].running && labels[1].pct === 40 && labels[1].laser === "Virtual Laser" && labels[0].file === "Untitled", "labels say laser, running and %");

// a job being got ready holds the tab
let release!: () => void;
const job = holdTab(() => new Promise<void>((res) => (release = res)));
check(tabHeld() && !switchTab(t2) && getState().tabId === t1, "no switching while a job is got ready");
check(newLaserTab() === null, "no new tab while a job is got ready");
release();
await job;
check(!tabHeld() && switchTab(t2) && getState().tabId === t2, "switching works again once it has gone");

// closing: not a tab with a job running; the last one never
check(cantClose(t2) !== null, "a tab with a job running can't close");
check(!(await closeLaserTab(t2)) && getState().tabs.length === 2, "…and doesn't");
setState({ progress: null, connected: false });
check(await closeLaserTab(t2), "an idle tab closes");
check(getState().tabs.join() === t1 && getState().tabId === t1 && getState().session === 101 && getState().doc.items.length === 0, "its neighbor comes to the front, as it was");
check(!(await closeLaserTab(t1)), "the last tab doesn't close");

// a new tab from a fresh state (freshTab) is independent of the one it came from
const t3 = addTab(freshTab(null, "virtual", ""))!;
check(getState().machine === null && getState().pages.length === 1 && getState().pages[0].id !== tabState(t1)!.pages[0].id, "a fresh tab has its own page");
switchTab(t1);
void t3;

// the camera: each tab its own choice; a new tab starts with its laser's camera
setState({ cameraDevice: "photo", cameraCalibs: { acmer: { source: "usb-cam-1" } as never } });
const t4 = addTab(freshTab(getState().machine, "virtual", ""))!;
check(getState().cameraDevice === "usb-cam-1", "a new tab takes its laser's camera");
setState({ cameraDevice: "xtool-far" });
switchTab(t1);
check(getState().cameraDevice === "photo" && tabState(t4)!.cameraDevice === "xtool-far", "each tab keeps its camera");

// dragging a tab moves it in the bar; nothing else changes
const order = [...getState().tabs];
check(moveTab(t1, order.length - 1) && getState().tabs.join() === [...order.filter((x) => x !== t1), t1].join(), "a dragged tab moves to the end");
check(getState().tabId === t1 && getState().cameraDevice === "photo", "the tab in front stays in front, as it was");
check(!moveTab(t1, 99) && moveTab(t1, 0) && getState().tabs[0] === t1, "past the end stays put; back to the start");

// the Virtual Laser window shows the front tab's laser, if it's being simulated and open there; else it's hidden
const sim = (id: string, session: number) => setState({ machine: laser(id, id), connected: true, connKind: "virtual", session });
setState({ machine: laser("acmer", "Acmer S1"), connected: true, connKind: "serial", session: 101 });
setSimOpen(true);
check(simTab() === null, "a laser connected itself is never shown");
check(!tabLabels().find((l) => l.id === t1)!.simulated, "nor labeled as simulated");
switchTab(t4);
setState({ machine: laser("co2", "CO2"), connected: false, connKind: "virtual" });
setSimOpen(true);
check(simTab() === null, "nor one that isn't being simulated");
sim("co2", 404);
check(simTab() === t4 && tabLabels().find((l) => l.id === t4)!.simulated, "any laser being simulated is, and its tab says so");
switchTab(t1);
check(simTab() === null, "another tab in front: hidden");
switchTab(t3);
sim("fiber", 303);
check(simTab() === null, "simulated, but the window not opened there");
setSimOpen(true);
check(simTab() === t3, "another tab's laser shows with its own tab");
setSimOpen(false);
check(simTab() === null, "closed there: hidden");
switchTab(t4);
check(simTab() === t4, "…but not for the other tab's");
switchTab(t1);

// a new laser doesn't take the place of a connected one
const n = getState().tabs.length;
check(tabForNewLaser() && getState().tabs.length === n + 1 && !getState().connected, "a laser connected in front: the new laser gets a tab of its own");
check(tabForNewLaser() && getState().tabs.length === n + 1, "nothing connected: the tab in front will do");
check(tabState(t1)!.connected && tabState(t1)!.session === 101, "the connected one stays connected in its tab");

// a LightBurn project keeps its name (issue 132): on its tab, as the name Save suggests, and after a crash
{
  const LB = '<LightBurnProject><CutSetting type="Cut"><index Value="0"/><name Value="C00"/></CutSetting><Shape Type="Rect" CutIndex="0" W="20" H="10" Cr="0"><XForm>1 0 0 1 50 50</XForm></Shape></LightBurnProject>';
  let suggested = "", saveTo: string | null = null, kept = "", asked = "", opened: string | string[] | null = "/Users/me/Designs/Sign.lbrn2", text = LB, connects = 0, waiting: string[] = [];
  const sent: string[] = [];
  const invoke = async (cmd: string, args: Record<string, never> = {}) => {
    if (cmd === "connect") connects++;
    if (cmd === "send_line") sent.push((args as { line: string }).line);
    if (cmd === "read_text_file") return text;
    if (cmd === "take_open_files") return waiting.splice(0);
    if (cmd === "plugin:dialog|save") return (suggested = (args as { options?: { defaultPath?: string } }).options?.defaultPath ?? ""), saveTo;
    if (cmd === "appdata_save") return void ((args as { name?: string }).name === "autosave.pilight" && (kept = (args as { json: string }).json));
    if (cmd === "appdata_load") return kept;
    if (cmd === "plugin:dialog|open") return opened;
    if (cmd.startsWith("plugin:dialog|")) return (asked = JSON.stringify(args)), "Recover";
    return null;
  };
  Object.assign(globalThis, { window: Object.assign(globalThis, { __TAURI_INTERNALS__: { invoke, transformCallback: () => 1, metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } } } }) });
  // the Move pane's Z buttons: + is always more room, by Reverse Z; only where Motorized Z is on and GRBL takes the jog
  const { canJogZ, zLine, startLines, unlockIfHomingFails, homingAlarm } = await import("../src/lib/actions/laser");
  // on connecting: unlock a locked laser, then home if it's set to (PiLight#62)
  const lines = (homeOnConnect: boolean, state?: string) => startLines({ homeOnConnect }, state).join(" ");
  check(lines(true, "Alarm") === "$X $H" && lines(true, "Idle") === "$X $H" && lines(true) === "$X $H", "a laser that homes is unlocked first, then homed");
  check(lines(false, "Alarm") === "$X" && lines(false, "Alarm:1") === "$X" && lines(false, "Idle") === "" && startLines(null, undefined).length === 0, "a locked laser that doesn't home is only unlocked; others get nothing");
  // homing on connecting fails (ALARM:9): unlocked once, so the laser can still be used; otherwise nothing is sent
  check(["ALARM:8 — x", "ALARM:9 — x", "ALARM:14 — x"].every(homingAlarm) && !["ALARM:1 — x", "ALARM:3 — x", "error:9 — x"].some(homingAlarm), "which alarms are homing's");
  {
    const was = getState(), say = (text: string) => setState((s) => ({ console: [...s.console, { dir: "error" as const, text }] }));
    setState({ connected: true, session: 777 });
    say("ALARM:9 — from before");
    const before = getState().console.at(-1);
    await unlockIfHomingFails(777, before, 2, 20);
    check(sent.length === 0, "an alarm from before the homing isn't its failure");
    setTimeout(() => say("ALARM:9 — Homing failed"), 5);
    await unlockIfHomingFails(777, before, 2, 200);
    check(sent.join() === "$X", `a failed homing on connecting is unlocked once (${sent.join()})`);
    await unlockIfHomingFails(778, before, 2, 20);
    check(sent.length === 1, "nothing goes to another connection");
    setState({ connected: was.connected, session: was.session, console: was.console });
  }
  const zm = { ...laser("z", "Z"), controller: "grbl", family: "", motion: "gantry", zAxis: true, zReverse: false } as Machine;
  check(zLine(zm, 1) === "$J=G91 G21 Z1.000 F600" && zLine(zm, -0.1) === "$J=G91 G21 Z-0.100 F600", "Z up and down");
  check(zLine({ ...zm, zReverse: true }, 1) === "$J=G91 G21 Z-1.000 F600", "Reverse Z turns the buttons round");
  check(canJogZ(zm) && !canJogZ({ ...zm, zAxis: false }) && !canJogZ({ ...zm, motion: "galvo" }) && !canJogZ({ ...zm, controller: "ruida" }) && !canJogZ(null), "Z buttons only with a motorized Z on GRBL");
  const { openLightBurn } = await import("../src/lib/actions/lightburn");
  const { autosaveTick, offerRecovery, saveProject } = await import("../src/lib/actions/project");
  const front = () => tabLabels().find((l) => l.id === getState().tabId)!;
  switchTab(newLaserTab()!);
  check(front().file === "Untitled", "a new tab is Untitled");
  await openLightBurn("/Users/me/Designs/Coaster v1.2.lbrn2");
  check(getState().doc.items.length === 1 && front().file === "Coaster v1.2" && front().dirty && getState().projectPath === null, `an opened LightBurn project keeps its name, unsaved (${front().file})`);
  check(!(await saveProject()) && suggested === "Coaster v1.2.pilight" && front().file === "Coaster v1.2", `Save suggests it, and canceling keeps it (${suggested})`);
  await autosaveTick();
  const tab = JSON.parse(kept).tabs.find((x: { projectName?: string }) => x.projectName);
  check(tab?.projectName === "Coaster v1.2" && tab.project && !tab.projectPath, "the autosave remembers the name");
  saveTo = "/Users/me/Designs/Other.pilight";
  check((await saveProject()) && front().file === "Other" && getState().projectName === null, "once saved, the file's name is the design's");
  kept = JSON.stringify({ app: "PiLight", kind: "tabs", savedAt: 1, front: 0, tabs: [tab] });
  await offerRecovery();
  check(asked.includes("Coaster v1.2") && front().file === "Coaster v1.2", `recovered after a crash, it still has its name (${front().file}; ${asked.slice(0, 120)})`);
  // opening or importing a project: a new tab with the same laser, unsaved work left alone in its own, nothing asked
  // (the user, 2026-12-22)
  const { importLightBurnDialog, openProject, openRecent, openWaitingFiles } = await import("../src/lib/actions/project");
  setState({ machines: [laser("co2", "CO2"), laser("fiber", "Fiber")] });
  // Preferences ▸ connect automatically on: a project that opens still doesn't connect (the user, 2026-12-22)
  const { getPrefs, setPrefs } = await import("../src/lib/prefs");
  const prefsWere = getPrefs();
  setPrefs({ ...prefsWere, autoConnect: true });
  const PI = JSON.stringify({ app: "PiLight", version: 1, machineId: "gone", doc: { ...getState().doc, items: [square("theirs")] }, images: {} });
  const BOX = "/Users/me/Designs/Box.pilight", LBOX = "/Users/me/Designs/Box.lbrn2";
  const doubleClick = async () => {
    waiting = [`${opened}`.replace("Box", "Box ")];
    openWaitingFiles();
    await new Promise((r) => setTimeout(r, 50));
  };
  for (const [how, file, act] of [
    ["Open Project", BOX, openProject],
    ["Open Recent", BOX, () => openRecent(BOX)],
    ["Open Project with a LightBurn file", LBOX, openProject],
    ["Import LightBurn Project", LBOX, importLightBurnDialog],
    ["a double-clicked project", BOX, doubleClick],
  ] as [string, string, () => Promise<void>][]) {
    switchTab(newLaserTab()!);
    const work = getState().tabId, had = getState().tabs.length;
    commit({ ...getState().doc, items: [square("mywork")] });
    setState({ machine: laser("fiber", "Fiber"), connected: true });
    opened = file; text = file === LBOX ? LB : PI; asked = "";
    await act();
    const kept = tabState(work)!;
    check(asked === "" && getState().tabId !== work && getState().tabs.length === had + 1 && front().file.trim() === "Box", `${how}: opens in a new tab, nothing asked`);
    check(front().laser === "Fiber" && !getState().connected, `${how}: with the same laser, not connected (${front().laser})`);
    check(kept.dirty && kept.connected && kept.doc.items.length === 1 && kept.doc.items[0].id === "mywork", `${how}: the unsaved design and its connection stay in their own tab`);
  }
  // no file picked: nothing happens
  opened = null;
  const n0 = getState().tabs.length;
  await openProject();
  await importLightBurnDialog();
  check(getState().tabs.length === n0, "no file picked: no new tab");
  opened = ["/a/One.lbrn2", "/a/Two.lbrn2"]; text = LB;
  await importLightBurnDialog();
  check(getState().tabs.length === n0 + 2 && ["One", "Two"].every((f) => tabLabels().some((l) => l.file === f)), "two LightBurn files picked at once: a tab each");
  const n1 = getState().tabs.length;
  // a project made for a laser on the list gets that one; an empty tab is used, and keeps a laser connected there
  opened = BOX; text = PI.replace('"gone"', '"co2"');
  await openProject();
  check(front().laser === "CO2" && getState().tabs.length === n1 + 1, "a project made for another laser on the list gets that one");
  switchTab(newLaserTab()!);
  setState({ machine: laser("fiber", "Fiber"), connected: true });
  const empty = getState().tabId;
  await openProject();
  check(getState().tabId === empty && front().file === "Box" && front().laser === "Fiber" && getState().connected, "an empty tab is used, and a laser connected there stays");
  await new Promise((r) => setTimeout(r, 50));
  check(getPrefs().autoConnect && connects === 0, `no project connects its laser by opening (${connects})`);
  setPrefs(prefsWere);
}

if (failed) {
  console.error(`${failed} tab check(s) failed.`);
  process.exit(1);
}
console.log(`All ${checks} laser tab checks passed.`);
