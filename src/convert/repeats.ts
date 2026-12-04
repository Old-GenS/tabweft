// Unrolls repeats and alternate endings into the order bars are played. Toneweft plays bars
// straight through, so a repeated section is written out in full.

import type { GpMasterBar } from '../gp/model.ts';

/** The master-bar indexes in playing order. */
export function playOrder(bars: readonly GpMasterBar[]): number[] {
  const out: number[] = [];
  let start = 0;
  let pass = 1;
  let i = 0;
  // A malformed file could loop forever; no real score plays a bar more than a few dozen times.
  const limit = bars.length * 64 + 64;
  while (i < bars.length && out.length < limit) {
    const bar = bars[i];
    if (bar.repeatStart && i !== start) {
      start = i;
      pass = 1;
    }
    if (bar.alternateEndings !== 0 && (bar.alternateEndings & (1 << (pass - 1))) === 0) {
      i += 1;
      continue;
    }
    out.push(i);
    if (bar.repeatCount > 0) {
      if (pass < bar.repeatCount) {
        pass += 1;
        i = start;
        continue;
      }
      pass = 1;
      start = i + 1;
    } else if (bar.alternateEndings !== 0 && bars[i + 1]?.alternateEndings === 0) {
      // The last ending has no closing repeat: the section is over.
      pass = 1;
      start = i + 1;
    }
    i += 1;
  }
  return out;
}
