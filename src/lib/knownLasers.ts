// Facts about particular lasers that their manufacturers' LightBurn files leave out (a LightBurn
// device file doesn't say what kind of laser source it is, so PiLight would guess diode).
// Applied when a manufacturer's file is imported, to manufacturers' files saved before, and to lasers
// already on the user's list. Add a line per model, by maker and model name.
import type { Machine } from "./types";

const KNOWN: { maker: string; model: RegExp; facts: Partial<Machine> }[] = [
  // a 55 W CO2 laser (the user, 2026-12-03); Bambu's file only calls it "Laser 55W"
  { maker: "Bambu Lab", model: /^R1\b/i, facts: { kind: "co2" } },
  // a 5 W UV galvo with no power setting: speed, frequency and Q-pulse only (the user, 2026-12-04)
  { maker: "ComMarker", model: /^Omni 1\b/i, facts: { kind: "uv", fixedPower: true } },
  // every Aliencell (X1, X1 Lite, E1) runs on PiLight's Aliencell driver (the user, 2026-12-08: they share one
  // protocol): Aliencell's own connection on Wi-Fi, GRBL on USB. Moves ones made from Aliencell's LightBurn files or
  // saved as plain GRBL before.
  { maker: "Aliencell", model: /^(X1|E1)\b/i, facts: { controller: "grbl", family: "aliencell" } },
  // WeCreat's Lumos lasers move the beam with mirrors but take G-code, so their LightBurn files look like a gantry's
  // (imported as "Diode 50 W, gantry" before 2026-12-23)
  { maker: "WeCreat", model: /^Lumos Fiber\b/i, facts: { kind: "fiber", motion: "galvo" } },
  { maker: "WeCreat", model: /^Lumos\b/i, facts: { motion: "galvo" } },
];

/** What's known about this manufacturer and model that its file doesn't say (nothing if it's not listed). */
export function knownFacts(m: { maker?: string; model?: string } | null | undefined): Partial<Machine> {
  if (!m?.maker || !m.model) return {};
  const k = KNOWN.find((x) => x.maker.toLowerCase() === m.maker!.toLowerCase() && x.model.test(m.model!.trim()));
  return k ? { ...k.facts } : {};
}

/** The same for a file that only has one name with both in it ("WeCreat Lumos Fiber 50W"). */
export function knownFactsByName(name: string): Partial<Machine> {
  const n = name.trim();
  const maker = KNOWN.find((x) => n.toLowerCase().startsWith(x.maker.toLowerCase() + " "))?.maker;
  return maker ? knownFacts({ maker, model: n.slice(maker.length) }) : {};
}
