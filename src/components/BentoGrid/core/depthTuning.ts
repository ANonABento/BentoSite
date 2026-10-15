/**
 * Depth mode's knobs. The CSS ones are `--depth-*` variables on :root
 * (defaults in globals.css); the motion ones are read by useBoardDepth each
 * frame. /?tune opens a panel that dials them live.
 */
export interface DepthTuning {
  /** Degrees the tray tilts toward the pointer at the window's edge. */
  tilt: number;
  /** How far the tray leans while it's being panned (negative leans the other way). */
  lean: number;
  perspective: number;
  thick: number;
  lift: number;
  shadow: number;
  recess: number;
  falloff: number;
  reach: number;
  lamp: number;
}

export const DEPTH_DEFAULTS: DepthTuning = {
  tilt: 3,
  lean: 1,
  perspective: 1500,
  thick: 10,
  lift: 30,
  shadow: 0.6,
  recess: 0.35,
  falloff: 0.5,
  reach: 320,
  lamp: 700,
};

/** Live values; useBoardDepth reads the motion ones from here. */
export const depthTuning: DepthTuning = { ...DEPTH_DEFAULTS };

/** The CSS knobs, and their units. */
const CSS_KNOBS: Partial<Record<keyof DepthTuning, string>> = {
  perspective: 'px',
  thick: '',
  lift: '',
  shadow: '',
  recess: '',
  falloff: '',
  reach: '',
  lamp: '',
};

export function applyDepthTuning(values: DepthTuning) {
  Object.assign(depthTuning, values);
  const root = document.documentElement.style;
  for (const [key, unit] of Object.entries(CSS_KNOBS)) {
    root.setProperty(`--depth-${key}`, `${values[key as keyof DepthTuning]}${unit}`);
  }
}
