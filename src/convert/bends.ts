// Turns a bend curve into the chain boundaries Toneweft can play. Toneweft bends only to whole
// semitones, and each bend point glides for at most 0.1 s before holding, so a slow rise is written
// as a step per semitone and a fast one as a single step. Pure: no DOM and no audio.

import type { GpBendPoint } from '../gp/model.ts';

export interface BendStep {
  /** Ticks from the note's start. */
  at: number;
  /** Whole semitones from the fretted pitch. */
  semis: number;
}

const GRID = 20;
/** A boundary this close to the one before it is merged into it. */
const MIN_GAP = 40;
/** Toneweft glides for at most this long per bend point. */
const GLIDE_SECONDS = 0.1;

/** Rounds a bend value, keeping a quarter-tone-ish value out of the way of a real bend. */
function roundBend(value: number, largest: number): number {
  if (largest < 0.75) return Math.round(value);
  const magnitude = Math.abs(value);
  const fraction = magnitude - Math.floor(magnitude);
  // A value near a half rounds away from zero, so a real bend keeps its direction and size.
  if (Math.abs(fraction - 0.5) <= 0.25) return Math.sign(value) * Math.ceil(magnitude);
  return Math.round(value);
}

function snap(at: number): number {
  return Math.round(at / GRID) * GRID;
}

/**
 * The bend chain for one note: boundaries in ticks from its start, with the whole-semitone pitch
 * each one glides to. The first boundary is at 0. A bend whose largest value is under a whole
 * semitone is a quarter-tone curl: one semitone at its peak, held to the note's end.
 */
export function bendSteps(
  points: GpBendPoint[],
  durationTicks: number,
  ticksPerSecond: number,
): BendStep[] {
  if (points.length === 0 || durationTicks <= 0) return [{ at: 0, semis: 0 }];
  const sorted = [...points].sort((a, b) => a.pos - b.pos);
  const largest = Math.max(...sorted.map((point) => Math.abs(point.semis)));
  const start = roundBend(sorted[0].semis, largest);
  const steps: BendStep[] = [{ at: 0, semis: start }];

  if (largest > 0 && largest < 0.75) {
    let peak = 0;
    for (let i = 1; i < sorted.length; i += 1) {
      if (Math.abs(sorted[i].semis) > Math.abs(sorted[peak].semis)) peak = i;
    }
    const semis = sorted[peak].semis >= 0 ? 1 : -1;
    if (sorted[peak].pos > 0) steps.push({ at: sorted[peak].pos * durationTicks, semis });
    else steps[0] = { at: 0, semis };
  } else {
    for (let i = 1; i < sorted.length; i += 1) {
      const a = sorted[i - 1];
      const b = sorted[i];
      if (a.semis === b.semis) continue;
      const segmentTicks = (b.pos - a.pos) * durationTicks;
      if (segmentTicks < GLIDE_SECONDS * ticksPerSecond) {
        // Too fast to hear as a glide: jump to the target where the segment starts.
        steps.push({ at: a.pos * durationTicks, semis: roundBend(b.semis, largest) });
        continue;
      }
      const from = roundBend(a.semis, largest);
      const to = roundBend(b.semis, largest);
      if (to > from) {
        for (let k = from + 1; k <= to; k += 1) {
          addCrossing(k - 0.5, k);
        }
      } else if (to < from) {
        for (let k = from - 1; k >= to; k -= 1) {
          addCrossing(k + 0.5, k);
        }
      }
      function addCrossing(target: number, semis: number): void {
        const share = (target - a.semis) / (b.semis - a.semis);
        if (share < 0 || share > 1) return;
        const pos = a.pos + share * (b.pos - a.pos);
        steps.push({ at: pos * durationTicks, semis });
      }
    }
  }

  // Snap to the grid, merge boundaries that land on top of each other, and drop repeats.
  const snapped = steps
    .map((step) => ({ at: Math.min(durationTicks, Math.max(0, snap(step.at))), semis: step.semis }))
    .sort((a, b) => a.at - b.at);
  const merged: BendStep[] = [];
  for (const step of snapped) {
    if (merged.length && step.at - merged[merged.length - 1].at < MIN_GAP) {
      // Merge into the earlier boundary, keeping the later value.
      merged[merged.length - 1] = { at: merged[merged.length - 1].at, semis: step.semis };
    } else {
      merged.push(step);
    }
  }
  const out: BendStep[] = [];
  for (const step of merged) {
    if (out.length && out[out.length - 1].semis === step.semis) continue;
    if (step.at >= durationTicks && out.length) continue;
    out.push(step);
  }
  if (out.length === 0 || out[0].at !== 0) out.unshift({ at: 0, semis: start });
  return out;
}
