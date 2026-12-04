import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readGuitarPro } from '../src/index.ts';
import { cursorAt, layoutTab, tabStaves, type TabBar, type TabLayout } from '../src/ui/tabLayout.ts';

const demo = new Uint8Array(readFileSync(new URL('../public/demo.gp', import.meta.url)));
const score = await readGuitarPro(demo);
const layout = layoutTab(score, 0, 0, 700);

const bar = (of: TabLayout, master: number): TabBar => {
  const found = of.rows.flatMap((row) => row.bars).find((candidate) => candidate.master === master);
  if (!found) throw new Error(`bar ${master} is not in the layout`);
  return found;
};

describe('tab layout', () => {
  it('lists the fretted staves and skips drums', () => {
    expect(tabStaves(score).map((staff) => staff.label)).toEqual(['Clean Guitar', 'Bass']);
  });

  it('keeps every stretched row inside the width', () => {
    for (const row of layout.rows) {
      for (const item of row.bars) {
        expect(item.x).toBeGreaterThanOrEqual(28);
        expect(item.x + item.width).toBeLessThanOrEqual(700.5);
      }
    }
  });

  it('puts bar 1 fret 0 on the lowest string line', () => {
    const first = bar(layout, 0);
    const row = layout.rows[first.row];
    expect(first.glyphs[0]).toMatchObject({ text: '0', y: row.bottom });
  });

  it('draws the bar 5 chord on one x', () => {
    const chord = bar(layout, 4).glyphs;
    expect(chord).toHaveLength(4);
    expect(new Set(chord.map((glyph) => glyph.x)).size).toBe(1);
  });

  it('writes the tie destination in parentheses', () => {
    expect(bar(layout, 3).glyphs.some((glyph) => glyph.text === '(0)')).toBe(true);
  });

  it('labels the bend and palm mutes, and marks the repeat start', () => {
    expect(bar(layout, 1).labels.some((label) => label.kind === 'bend' && label.text === 'full'))
      .toBe(true);
    expect(bar(layout, 5).labels.filter((label) => label.kind === 'bend').map((label) => label.text))
      .toEqual(['full', 'full rel']);
    expect(bar(layout, 0).labels.some((label) => label.kind === 'pm' && label.text === 'PM'))
      .toBe(true);
    expect(bar(layout, 0).line.start).toBe('|:');
  });

  it('marks the repeat end and its first ending', () => {
    const fourth = bar(layout, 3);
    expect(fourth.line.end).toBe(':|');
    expect(fourth.labels.some((label) => label.kind === 'ending' && label.text === '1.'))
      .toBe(true);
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
});
