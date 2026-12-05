import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readGuitarPro } from '../src/index.ts';
import type { GpBeat, GpMasterBar, GpNote, GpScore } from '../src/gp/model.ts';
import {
  cursorAt, layoutTab, RHYTHM_BAND, tabStaves, type TabBar, type TabGlyph, type TabLayout,
} from '../src/ui/tabLayout.ts';

const demo = new Uint8Array(readFileSync(new URL('../public/demo.gp', import.meta.url)));
const score = await readGuitarPro(demo);
const layout = layoutTab(score, 0, 0, 700);

const bar = (of: TabLayout, master: number): TabBar => {
  const found = of.rows.flatMap((row) => row.bars).find((candidate) => candidate.master === master);
  if (!found) throw new Error(`bar ${master} is not in the layout`);
  return found;
};

const glyphWidth = (glyph: TabGlyph): number => Math.max(
  10, glyph.text.length * (glyph.small ? 6.8 : 8.6) + 4,
);

/** Fails when two fret boxes in a bar collide; boxes on different strings are 16 px apart. */
function expectNoOverlap(of: TabLayout): void {
  for (const row of of.rows) {
    for (const item of row.bars) {
      const { glyphs } = item;
      for (let i = 0; i < glyphs.length; i += 1) {
        for (let j = i + 1; j < glyphs.length; j += 1) {
          const a = glyphs[i];
          const b = glyphs[j];
          if (Math.abs(a.y - b.y) >= 15) continue;
          const gap = Math.abs(a.x - b.x) - (glyphWidth(a) + glyphWidth(b)) / 2;
          expect(gap, `${a.text} and ${b.text} in bar ${item.master + 1}`).toBeGreaterThan(0);
        }
      }
    }
  }
}

const note = (fret: number, string: number, extra: Partial<GpNote> = {}): GpNote => ({
  midi: 40 + fret,
  string,
  fret,
  tieOrigin: false,
  tieDestination: false,
  bend: null,
  slide: 0,
  hammer: false,
  dead: false,
  palmMute: false,
  ghost: false,
  accent: false,
  letRing: false,
  ...extra,
});

const beat = (
  ticks: number,
  value: number,
  notes: GpNote[],
  extra: Partial<GpBeat> = {},
): GpBeat => ({
  ticks,
  rhythm: { value, dots: 0, tuplet: null },
  grace: false,
  graceOnBeat: false,
  dynamic: 'MF',
  notes,
  ...extra,
});

const masterBar = (num = 4, den = 4): GpMasterBar => ({
  num,
  den,
  repeatStart: false,
  repeatCount: 0,
  alternateEndings: 0,
  section: '',
  accidentals: 0,
  minor: false,
});

const voiceScore = (bars: GpBeat[][][], num = 4, den = 4): GpScore => ({
  title: '',
  artist: '',
  album: '',
  music: '',
  tempos: [],
  anacrusis: false,
  masterBars: bars.map(() => masterBar(num, den)),
  tracks: [{
    name: 'Test',
    type: 'electricGuitar',
    program: 27,
    drums: false,
    staves: [{
      tuning: [40, 45, 50, 55, 59, 64],
      capo: 0,
      bars: bars.map((voices) => ({ voices })),
    }],
  }],
});

const rhythmScore = (bars: GpBeat[][], num = 4, den = 4): GpScore =>
  voiceScore(bars.map((beats) => [beats]), num, den);

describe('tab layout', () => {
  it('lists the fretted staves and skips drums', () => {
    expect(tabStaves(score).map((staff) => staff.label)).toEqual(['Clean Guitar', 'Bass']);
  });

  it('keeps every stretched row inside the width', () => {
    for (const width of [700, 320]) {
      const narrow = layoutTab(score, 0, 0, width);
      for (const row of narrow.rows) {
        for (const item of row.bars) {
          expect(item.x).toBeGreaterThanOrEqual(28);
          expect(item.x + item.width).toBeLessThanOrEqual(width + 0.5);
        }
      }
    }
  });

  it('puts bar 1 fret 0 on the lowest string line', () => {
    const first = bar(layout, 0);
    const row = layout.rows[first.row];
    expect(first.glyphs[0]).toMatchObject({ text: '0', y: row.bottom });
  });

  it('draws the bar 5 chord on one x', () => {
    const chord = bar(layout, 4).glyphs.slice(0, 4);
    expect(chord).toHaveLength(4);
    expect(new Set(chord.map((glyph) => glyph.x)).size).toBe(1);
  });

  it('writes the tie destination in parentheses', () => {
    expect(bar(layout, 3).glyphs.some((glyph) => glyph.text === '(0)')).toBe(true);
  });

  it('draws full bends as curves and a release with a down arrow', () => {
    expect(bar(layout, 1).labels.some((label) => label.kind === 'bend' && label.text === 'full'))
      .toBe(true);
    const sixth = bar(layout, 5);
    expect(sixth.labels.filter((label) => label.kind === 'bend').map((label) => label.text))
      .toEqual(['full', 'full']);
    expect(sixth.bends.some((shape) => shape.kind === 'curve' && shape.direction === 'up'))
      .toBe(true);
    expect(sixth.bends.some((shape) => shape.kind === 'curve' && shape.direction === 'down'))
      .toBe(true);
    expect(sixth.bends.some((shape) => shape.kind === 'arrow' && shape.direction === 'down'))
      .toBe(true);
    expect(bar(layout, 0).labels.some((label) => label.kind === 'pm' && label.text === 'PM'))
      .toBe(true);
    expect(bar(layout, 0).line.start).toBe('|:');
  });

  it('keeps bend labels off the bar-number line', () => {
    for (const row of layout.rows) {
      for (const item of row.bars) {
        const barLabels = item.labels.filter((label) => label.kind === 'bar');
        const bendLabels = item.labels.filter((label) => label.kind === 'bend');
        for (const bend of bendLabels) {
          for (const number of barLabels) expect(bend.y).not.toBe(number.y);
        }
      }
    }
  });

  it('marks the repeat end and its first ending', () => {
    const fourth = bar(layout, 3);
    expect(fourth.line.end).toBe(':|');
    expect(fourth.labels.some((label) => label.kind === 'ending' && label.text === '1.'))
      .toBe(true);
  });

  it('puts the first glyph right of the repeat dots', () => {
    const first = bar(layout, 0);
    const leftmost = Math.min(...first.glyphs.map((glyph) => glyph.x - glyphWidth(glyph) / 2));
    expect(leftmost).toBeGreaterThan(first.x + 9);
  });

  it('puts the cursor on beats and inside the bar at its end', () => {
    const first = bar(layout, 0);
    expect(cursorAt(layout, 0, 0)?.x).toBe(first.beats[0].x);
    const end = cursorAt(layout, 0, 0.999);
    expect(end).not.toBeNull();
    expect(end!.x).toBeGreaterThan(first.beats[first.beats.length - 1].x);
    expect(end!.x).toBeLessThan(first.x + first.width);
  });

  it('needs more rows at a narrow width', () => {
    expect(layoutTab(score, 0, 0, 320).rows.length).toBeGreaterThan(layout.rows.length);
  });

  it('never overlaps glyphs on the demo at 700 and 320 px', () => {
    expectNoOverlap(layout);
    expectNoOverlap(layoutTab(score, 0, 0, 320));
  });

  it('never overlaps glyphs in a dense score', () => {
    const dense: GpBeat[] = [];
    for (let i = 0; i < 32; i += 1) {
      if (i === 8) {
        dense.push(beat(120, 8, [note(7, 1)], { grace: true }));
      }
      const chord = i === 0
        ? [note(12, 0, { hammer: true }), note(10, 1, { tieDestination: true })]
        : [note(12 + (i % 2), 0, { hammer: true })];
      dense.push(beat(120, 32, chord));
    }
    const denseScore = rhythmScore([
      [beat(3840, 1, [note(0, 0)])],
      dense,
    ]);
    for (const width of [700, 320]) {
      const denseLayout = layoutTab(denseScore, 0, 0, width);
      expectNoOverlap(denseLayout);
      for (const row of denseLayout.rows) {
        expect(row.top - 54).toBeGreaterThanOrEqual(row.y);
        expect(row.bottom + 54).toBeLessThanOrEqual(row.y + row.height);
      }
    }
  });
});

describe('tab rhythm', () => {
  const rhythmBar = (beats: GpBeat[], num = 4, den = 4): TabBar => {
    const of = layoutTab(rhythmScore([beats], num, den), 0, 0, 700);
    return bar(of, 0);
  };
  const eighth = (fret = 0): GpBeat => beat(480, 8, [note(fret, 0)]);

  it('draws four full stems without beams for four quarters', () => {
    const quarters = rhythmBar([0, 1, 2, 3].map((fret) => beat(960, 4, [note(fret, 0)])));
    expect(quarters.rhythm.stems).toHaveLength(4);
    expect(quarters.rhythm.beams).toHaveLength(0);
    expect(quarters.rhythm.flags).toHaveLength(0);
  });

  it('beams eighths in pairs in 4/4', () => {
    const eighths = rhythmBar(Array.from({ length: 8 }, (_, i) => eighth(i % 4)));
    expect(eighths.rhythm.stems).toHaveLength(8);
    expect(eighths.rhythm.beams.filter((beam) => beam.level === 1)).toHaveLength(4);
    expect(eighths.rhythm.flags).toHaveLength(0);
  });

  it('beams eighths in threes in 6/8', () => {
    const sixEight = rhythmBar(Array.from({ length: 6 }, (_, i) => eighth(i % 4)), 6, 8);
    expect(sixEight.rhythm.beams.filter((beam) => beam.level === 1)).toHaveLength(2);
  });

  it('marks a triplet group once', () => {
    const triplet = (fret: number): GpBeat => beat(
      320,
      8,
      [note(fret, 0)],
      { rhythm: { value: 8, dots: 0, tuplet: { num: 3, den: 2 } } },
    );
    const barOfTriplets = rhythmBar([triplet(0), triplet(1), triplet(2)]);
    expect(barOfTriplets.rhythm.tuplets).toHaveLength(1);
    expect(barOfTriplets.rhythm.tuplets[0]).toMatchObject({ num: 3, bracket: false });
    expect(barOfTriplets.rhythm.beams.filter((beam) => beam.level === 1)).toHaveLength(1);
  });

  it('draws a rest and lets it break the beam', () => {
    const withRest = rhythmBar([
      eighth(0),
      eighth(1),
      beat(480, 8, []),
      eighth(2),
    ]);
    expect(withRest.rhythm.rests).toHaveLength(1);
    expect(withRest.rhythm.beams.filter((beam) => beam.level === 1)).toHaveLength(1);
    expect(withRest.rhythm.flags.length).toBeGreaterThan(0);
  });

  it('draws the second voice in a band below the first', () => {
    const quarters = [0, 1, 2, 3].map((fret) => beat(960, 4, [note(fret, 0)]));
    const second = [
      beat(1920, 2, [note(5, 1)]),
      beat(960, 4, [note(6, 1)]),
      beat(960, 4, [note(7, 1)]),
    ];
    const two = layoutTab(voiceScore([[quarters, second]]), 0, 0, 700);
    const one = layoutTab(voiceScore([[quarters]]), 0, 0, 700);
    const twoBar = bar(two, 0);
    expect(twoBar.rhythm2).not.toBeNull();
    expect(twoBar.rhythm2!.stems).toHaveLength(3);
    for (const stem of twoBar.rhythm2!.stems) {
      const first = twoBar.rhythm.stems.find((candidate) => candidate.x === stem.x);
      expect(first).toBeDefined();
      expect(stem.y1 - first!.y1).toBe(RHYTHM_BAND);
    }
    expect(two.rows[0].height - one.rows[0].height).toBe(RHYTHM_BAND);
  });

  it('does not mark a second voice that has only rests', () => {
    const quarters = [0, 1, 2, 3].map((fret) => beat(960, 4, [note(fret, 0)]));
    const rests = [0, 1, 2, 3].map(() => beat(960, 4, []));
    const laid = layoutTab(voiceScore([[quarters, rests]]), 0, 0, 700);
    const one = layoutTab(voiceScore([[quarters]]), 0, 0, 700);
    expect(bar(laid, 0).rhythm2).toBeNull();
    expect(bar(laid, 0).rhythm.rests).toHaveLength(0);
    expect(laid.rows[0].height).toBe(one.rows[0].height);
  });

  it('gives a one-voice bar no second band and no extra height', () => {
    const one = layoutTab(rhythmScore([[beat(3840, 1, [note(0, 0)])]]), 0, 0, 700);
    for (const row of one.rows) {
      for (const item of row.bars) expect(item.rhythm2).toBeNull();
      expect(row.height).toBe((row.top - row.y) + (row.bottom - row.top) + 60);
    }
  });
});

describe('tab bend labels', () => {
  it('keeps crowded labels on their tips when a wide bar wraps', () => {
    const bent = (fret: number): GpBeat => beat(960, 4, [note(fret, 0, {
      bend: { points: [{ pos: 0, semis: 0 }, { pos: 1, semis: 2 }] },
    })]);
    const of = layoutTab(voiceScore([[[bent(0), bent(1), bent(2)]]]), 0, 0, 60);
    const pieces = of.rows.flatMap((row) => row.bars).filter((item) => item.master === 0);
    expect(pieces.length).toBeGreaterThan(1);
    const labels = pieces.flatMap((item) => item.labels.filter((label) => label.kind === 'bend'));
    expect(labels).toHaveLength(3);
    for (const label of labels) {
      const item = pieces.find((candidate) => candidate.labels.includes(label))!;
      expect(item.bends.some((shape) => shape.kind === 'arrow' && shape.x === label.x)).toBe(true);
    }
  });
});

describe('wide bars and marks', () => {
  const overfull = (): GpScore => rhythmScore([
    Array.from({ length: 12 }, (_, i) => beat(960, 4, [note(i % 4, 0)])),
  ]);

  it('wraps a wide bar into pieces that fit and cover it', () => {
    const wide = layoutTab(overfull(), 0, 0, 320);
    const pieces = wide.rows.flatMap((row) => row.bars).filter((item) => item.master === 0);
    expect(pieces.length).toBeGreaterThan(1);
    for (const item of pieces) {
      expect(item.x + item.width).toBeLessThanOrEqual(320.5);
      expect(item.piece).toBeGreaterThanOrEqual(0);
      expect(item.pieces).toBe(pieces.length);
    }
    expect(pieces[0].fromTick).toBe(0);
    expect(pieces[pieces.length - 1].toTick).toBeGreaterThanOrEqual(3840);
    for (let i = 1; i < pieces.length; i += 1) {
      expect(pieces[i].fromTick).toBe(pieces[i - 1].toTick);
    }
  });

  it('puts the bar number and overfull label only on the first piece', () => {
    const wide = layoutTab(overfull(), 0, 0, 320);
    const pieces = wide.rows.flatMap((row) => row.bars).filter((item) => item.master === 0);
    expect(pieces.filter((item) => item.labels.some((label) => label.kind === 'bar')))
      .toHaveLength(1);
    expect(pieces[0].labels.some((label) => label.kind === 'overfull' && label.text === 'overfull'))
      .toBe(true);
    expect(pieces.slice(1).some((item) =>
      item.labels.some((label) => label.kind === 'overfull'))).toBe(false);
  });

  it('moves the cursor into the piece that holds its tick', () => {
    const wide = layoutTab(overfull(), 0, 0, 320);
    const pieces = wide.rows.flatMap((row) => row.bars).filter((item) => item.master === 0);
    const span = pieces[pieces.length - 1].toTick;
    for (const fraction of [0, 0.25, 0.5, 0.75, 0.99]) {
      const at = cursorAt(wide, 0, fraction)!;
      const tick = fraction * span;
      const expected = pieces.find((item) => tick >= item.fromTick && tick < item.toTick)
        ?? pieces[pieces.length - 1];
      expect(at.row).toBe(expected.row);
      expect(at.x).toBeGreaterThanOrEqual(expected.x - 0.5);
      expect(at.x).toBeLessThanOrEqual(expected.x + expected.width + 0.5);
    }
  });

  it('labels each let-ring run', () => {
    const ringing = rhythmScore([[
      beat(960, 4, [note(0, 0, { letRing: true })]),
      beat(960, 4, [note(2, 0, { letRing: true })]),
      beat(960, 4, [note(3, 0)]),
      beat(960, 4, [note(5, 0, { letRing: true })]),
    ]]);
    const item = bar(layoutTab(ringing, 0, 0, 700), 0);
    const labels = item.labels.filter((label) => label.kind === 'letring');
    expect(labels).toHaveLength(2);
    expect(labels.every((label) => label.text === 'let ring')).toBe(true);
  });
});
