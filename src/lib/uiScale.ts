// Preferences ▸ Text and interface size: everything PiLight draws, larger or smaller. The web view's own page zoom does
// it (`set_ui_scale` in main.rs), not CSS: the page then simply gets fewer pixels to lay itself out in, so its mouse
// positions, its measurements and its layout all stay in one and the same unit. The menus are the system's, and keep its size.
import { invoke } from "@tauri-apps/api/core";

/** The sizes to choose from, in %. */
export const UI_SCALES = [90, 100, 110, 125, 150, 175, 200] as const;

/** A saved size, made usable: 100 when it isn't one of the choices. */
export const cleanScale = (v: unknown): number => ((UI_SCALES as readonly unknown[]).includes(v) ? (v as number) : 100);

let scale = 1;
/** Screen units (points on macOS) per pixel of the page. */
export const uiScale = () => scale;

/** The size in use, without setting it: for the Virtual Laser's window, where the main one sets it. */
export function noteUiScale(percent: number) {
  scale = cleanScale(percent) / 100;
}
/** Show every PiLight window at this size, in %. */
export function applyUiScale(percent: number) {
  noteUiScale(percent);
  invoke("set_ui_scale", { scale }).catch(() => {});
}

/** Screen pixels per pixel of the page, for drawing on a canvas. Windows' web view counts its zoom in devicePixelRatio;
 *  WebKit (macOS and Linux) doesn't, and a canvas would come out blurred. */
export const pixelRatio = () => (window.devicePixelRatio || 1) * (/Win/.test(navigator.platform) ? 1 : scale);
