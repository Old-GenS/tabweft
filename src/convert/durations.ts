// Spelling tick lengths as Toneweft duration tokens. A Toneweft duration is /1 to /64, optionally
// dotted (.), double-dotted (..) or a triplet (t); a length no single token covers is written as
// several tokens tied together. Guitar Pro allows any tuplet (5:4, 7:4, ...), so positions are
// first snapped to a 20-tick grid (1/48 of a quarter note, under 10 ms at any usual tempo), and
// every multiple of 20 from 40 up can be spelled.

export const GRID = 20;
/** The shortest length that can be written: a /64 triplet. */
export const MIN_TICKS = 40;

/** Every single-token duration: ticks to its text, e.g. 960 -> '/4', 1440 -> '/4.'. */
export const DURATIONS: ReadonlyMap<number, string> = (() => {
  const map = new Map<number, string>();
  for (const base of [1, 2, 4, 8, 16, 32, 64]) {
    const ticks = 3840 / base;
    const forms: [number, string][] = [[1, ''], [1.5, '.'], [1.75, '..'], [2 / 3, 't']];
    for (const [factor, suffix] of forms) {
      const t = ticks * factor;
      // Keep the plainest spelling when two forms land on the same length.
      if (Number.isInteger(t) && !map.has(t)) map.set(t, `/${base}${suffix}`);
    }
  }
  return map;
})();

const sizes = [...DURATIONS.keys()].sort((a, b) => b - a);
// best[u] = the fewest tokens that spell u grid units, and the first (largest) token to use.
const count: number[] = [0];
const first: number[] = [0];

function grow(units: number): void {
  for (let u = count.length; u <= units; u += 1) {
    let bestCount = Infinity;
    let bestFirst = 0;
    for (const s of sizes) {
      const su = s / GRID;
      if (!Number.isInteger(su) || su > u) continue;
      const c = count[u - su] + 1;
      if (c < bestCount) {
        bestCount = c;
        bestFirst = s;
      }
    }
    count.push(bestCount);
    first.push(bestFirst);
  }
}

/** The duration tokens, largest first, whose lengths add up to `ticks` (a multiple of 20, >= 40). */
export function spell(ticks: number): string[] {
  if (ticks % GRID !== 0 || ticks < MIN_TICKS) throw new Error(`cannot spell ${ticks} ticks`);
  const units = ticks / GRID;
  grow(units);
  if (!Number.isFinite(count[units])) throw new Error(`cannot spell ${ticks} ticks`);
  const out: string[] = [];
  for (let u = units; u > 0; ) {
    const s = first[u];
    out.push(DURATIONS.get(s)!);
    u -= s / GRID;
  }
  return out;
}

/** Snaps a tick position to the grid. */
export function snap(ticks: number): number {
  return Math.round(ticks / GRID) * GRID;
}
