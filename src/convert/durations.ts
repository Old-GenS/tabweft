// Guitar Pro allows any tuplet (5:4, 7:4, ...), so positions are snapped to a 20-tick grid (1/48 of a
// quarter note, under 10 ms at any usual tempo). Every multiple of 20 from 40 up can be written as
// Toneweft durations tied together.
import { splitDuration } from 'toneweft';

export const GRID = 20;
/** The shortest length that can be written: a /64 triplet. */
export const MIN_TICKS = 40;

const spelled = new Map<number, string[]>();

/** The duration tokens, longest first, that add up to `ticks`; remembered, since songs reuse a few lengths. */
export function spell(ticks: number): readonly string[] {
  let tokens = spelled.get(ticks);
  if (!tokens) spelled.set(ticks, tokens = splitDuration(ticks));
  return tokens;
}

/** Snaps a tick position to the grid. */
export function snap(ticks: number): number {
  return Math.round(ticks / GRID) * GRID;
}
