// Turns a note's bend curves into the chain Toneweft can play: a hold at the note start, then one
// span per straight part of the curve. Toneweft glides linearly between bend points and keeps
// cents, so the chain follows the curve the file draws. Pure: no DOM and no audio.

import type { GpBendPoint } from '../gp/model.ts';

export interface BendSpan {
  /** Length in ticks, a multiple of GRID and at least MIN_TICKS. */
  ticks: number;
  /** Semitones from each voice's fretted pitch at the END of the span, rounded to 0.01. */
  semis: number[];
  /** True when the span glides (^^) from the previous values to `semis`; false when it holds. */
  glide: boolean;
}

export const GRID = 20;
export const MIN_TICKS = 40;

/** Rounds a bend value to hundredths of a semitone, the precision the song format writes. */
function roundValue(value: number): number {
  return Math.round(value * 100) / 100;
}

function snap(at: number): number {
  return Math.round(at / GRID) * GRID;
}

function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

function equalValues(a: number[], b: number[]): boolean {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

/** One voice's value at `ticks` through the note. Points outside the curve hold its end value. */
function valueAt(points: GpBendPoint[] | null, ticks: number, durationTicks: number): number {
  if (!points || points.length === 0) return 0;
  if (points.length === 1) return roundValue(points[0].semis);
  const pos = durationTicks > 0 ? ticks / durationTicks : 0;
  if (pos <= points[0].pos) return roundValue(points[0].semis);
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1];
    const b = points[i];
    if (pos <= b.pos) {
      if (b.pos === a.pos) return roundValue(b.semis);
      const share = (pos - a.pos) / (b.pos - a.pos);
      return roundValue(a.semis + share * (b.semis - a.semis));
    }
  }
  return roundValue(points[points.length - 1].semis);
}

/** The values of every voice at `ticks`. */
function valuesAt(
  voices: (GpBendPoint[] | null)[],
  ticks: number,
  durationTicks: number,
): number[] {
  return voices.map((points) => valueAt(points, ticks, durationTicks));
}

/** Merges adjacent holds that end on the same values. Glides stay separate. */
function mergeHolds(spans: BendSpan[]): BendSpan[] {
  const out: BendSpan[] = [];
  for (const span of spans) {
    const prev = out[out.length - 1];
    if (prev && !prev.glide && !span.glide && equalValues(prev.semis, span.semis)) {
      prev.ticks += span.ticks;
    } else {
      out.push({ ticks: span.ticks, semis: span.semis.slice(), glide: span.glide });
    }
  }
  return out;
}

/**
 * The origin token cannot glide into the note, so a first span that glides gets a short hold at
 * the note start in front of it. When the glide is too short to follow that hold, the whole span
 * becomes the hold plus an instant step at its old end.
 */
function holdFirstSpan(spans: BendSpan[], start: number[]): BendSpan[] {
  const first = spans[0];
  if (!first || !first.glide) return spans;
  if (first.ticks >= 2 * MIN_TICKS) {
    return [
      { ticks: MIN_TICKS, semis: start.slice(), glide: false },
      { ticks: first.ticks - MIN_TICKS, semis: first.semis.slice(), glide: true },
      ...spans.slice(1),
    ];
  }
  if (first.ticks > MIN_TICKS) {
    return [
      { ticks: MIN_TICKS, semis: start.slice(), glide: false },
      { ticks: first.ticks - MIN_TICKS, semis: first.semis.slice(), glide: false },
      ...spans.slice(1),
    ];
  }
  // Too short to split into two legal lengths: keep the note's attack and drop the tiny glide.
  return [{ ticks: first.ticks, semis: start.slice(), glide: false }, ...spans.slice(1)];
}

/**
 * Spans shorter than MIN_TICKS join their neighbour. A short glide that joins a hold becomes an
 * instant step at that hold's start, since the hold now starts on the glide's target.
 */
function mergeShortSpans(spans: BendSpan[]): BendSpan[] {
  const out = spans.map((span) => ({
    ticks: span.ticks,
    semis: span.semis.slice(),
    glide: span.glide,
  }));
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i < out.length; i += 1) {
      if (out[i].ticks >= MIN_TICKS) continue;
      if (out.length === 1) break;
      if (i === out.length - 1) {
        const short = out.pop()!;
        const prev = out[out.length - 1];
        prev.ticks += short.ticks;
        prev.semis = short.semis;
      } else {
        const short = out[i];
        const next = out[i + 1];
        next.ticks += short.ticks;
        out.splice(i, 1);
      }
      changed = true;
      break;
    }
  }
  return out;
}

/**
 * The bend chain for one note: each voice's value at the note start, and the spans whose lengths
 * add up to the note duration. A null voice stays at 0 throughout.
 */
export function bendSpans(
  voices: (GpBendPoint[] | null)[],
  durationTicks: number,
): { start: number[]; spans: BendSpan[] } {
  const duration = Math.max(0, durationTicks);
  // Snap the points themselves, so a boundary lands exactly on a point and keeps its value.
  voices = voices.map((points) =>
    points && duration > 0
      ? points.map((point) => ({
        pos: clamp(snap(point.pos * duration), 0, duration) / duration,
        semis: point.semis,
      }))
      : points);
  const start = valuesAt(voices, 0, duration);
  if (duration === 0) {
    return { start, spans: [] };
  }

  const boundaries = new Set<number>([0, duration]);
  for (const points of voices) {
    if (!points) continue;
    for (const point of points) {
      boundaries.add(clamp(snap(point.pos * duration), 0, duration));
    }
  }
  const sorted = [...boundaries].sort((a, b) => a - b);
  const spans: BendSpan[] = [];
  let from = valuesAt(voices, sorted[0], duration);
  for (let i = 1; i < sorted.length; i += 1) {
    const to = valuesAt(voices, sorted[i], duration);
    const ticks = sorted[i] - sorted[i - 1];
    if (ticks > 0) {
      spans.push({ ticks, semis: to, glide: !equalValues(from, to) });
      from = to;
    }
  }
  if (spans.length === 0) spans.push({ ticks: duration, semis: start.slice(), glide: false });

  let out = mergeHolds(spans);
  for (let pass = 0; pass < 8; pass += 1) {
    if (out[0]?.glide) out = holdFirstSpan(out, start);
    out = mergeShortSpans(out);
    out = mergeHolds(out);
    if (!out[0]?.glide && out.every((span) => span.ticks >= MIN_TICKS)) break;
  }
  return { start, spans: out };
}
