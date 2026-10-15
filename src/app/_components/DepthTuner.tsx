'use client';

import { useEffect, useState } from 'react';
import { DEPTH_DEFAULTS, applyDepthTuning, type DepthTuning } from '@/components/BentoGrid/core/depthTuning';

/*
 * /?tune: sliders for the depth board's knobs, applied live. The values
 * stay in this browser so a reload keeps them; "Copy" puts them on the
 * clipboard to paste back as new defaults.
 */

const STORE_KEY = 'bentOS.depthTuning';

const KNOBS: { key: keyof DepthTuning; label: string; min: number; max: number; step: number }[] = [
  { key: 'tilt', label: 'Tilt toward pointer (°)', min: 0, max: 8, step: 0.1 },
  { key: 'lean', label: 'Lean while panning', min: -3, max: 3, step: 0.1 },
  { key: 'perspective', label: 'Perspective (px, lower = stronger)', min: 500, max: 4000, step: 50 },
  { key: 'thick', label: 'Slab thickness', min: 0, max: 40, step: 1 },
  { key: 'lift', label: 'Hover lift', min: 0, max: 100, step: 1 },
  { key: 'shadow', label: 'Resting shadow', min: 0, max: 1, step: 0.05 },
  { key: 'recess', label: 'Rim shade', min: 0, max: 1, step: 0.05 },
  { key: 'falloff', label: 'Dark away from lamp', min: 0, max: 1, step: 0.05 },
  { key: 'reach', label: 'Lamp reach', min: 0, max: 1500, step: 10 },
  { key: 'lamp', label: 'Lamp height (lower = longer shadows)', min: 150, max: 2000, step: 10 },
];

function readSaved(): DepthTuning {
  try {
    return { ...DEPTH_DEFAULTS, ...JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}') };
  } catch {
    return { ...DEPTH_DEFAULTS };
  }
}

export function DepthTuner() {
  const [values, setValues] = useState<DepthTuning>(readSaved);
  const [open, setOpen] = useState(true);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    applyDepthTuning(values);
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(values));
    } catch {}
  }, [values]);

  const changed = (Object.keys(DEPTH_DEFAULTS) as (keyof DepthTuning)[]).filter((k) => values[k] !== DEPTH_DEFAULTS[k]);

  return (
    <div className="fixed bottom-4 left-4 z-50 w-72 rounded-xl bg-black/85 p-3 text-xs text-ash shadow-2xl backdrop-blur">
      <div className="flex items-center justify-between">
        <button onClick={() => setOpen((o) => !o)} className="font-crt text-lg leading-none text-rice">
          {open ? '▾' : '▸'} depth
        </button>
        <div className="flex gap-2">
          <button
            onClick={() => {
              navigator.clipboard?.writeText(JSON.stringify(values, null, 2)).then(() => setCopied(true));
              setTimeout(() => setCopied(false), 1200);
            }}
            className="text-rice hover:text-orange"
          >
            {copied ? 'Copied' : 'Copy'}
          </button>
          <button onClick={() => setValues({ ...DEPTH_DEFAULTS })} className="text-rice hover:text-orange">
            Reset
          </button>
        </div>
      </div>
      {open && (
        <div className="mt-2 flex flex-col gap-2">
          {KNOBS.map((knob) => (
            <label key={knob.key} className="flex flex-col gap-0.5">
              <span className="flex justify-between">
                <span className={changed.includes(knob.key) ? 'text-orange' : undefined}>{knob.label}</span>
                <span className="tabular-nums text-rice">{values[knob.key]}</span>
              </span>
              <input
                type="range"
                min={knob.min}
                max={knob.max}
                step={knob.step}
                value={values[knob.key]}
                onChange={(e) => setValues((v) => ({ ...v, [knob.key]: Number(e.target.value) }))}
                className="accent-orange"
              />
            </label>
          ))}
        </div>
      )}
    </div>
  );
}
