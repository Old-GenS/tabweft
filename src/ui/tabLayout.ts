// Pure layout for the tab view: turn the score model into rows of bars, note positions and labels.
// No DOM and no audio, so tests can check it in Node.

import type { GpBar, GpBeat, GpMasterBar, GpNote, GpScore } from '../gp/model.ts';

export const TAB_STRING_SPACING = 16;
export const TAB_LEFT_MARGIN = 30;
export const TAB_BAR_PADDING = 16;
const TAB_MIN_BAR_WIDTH = 110;
const TAB_LABEL_ROOM = 42;
const TAB_BOTTOM_ROOM = 24;
const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export interface TabStaff {
  track: number;
  staff: number;
  label: string;
}

export interface TabGlyph {
  x: number;
  y: number;
  text: string;
  small: boolean;
}

export type TabLabelKind =
  | 'bar'
  | 'section'
  | 'time'
  | 'ending'
  | 'bend'
  | 'pm'
  | 'string'
  | 'repeat';

export interface TabLabel {
  x: number;
  y: number;
  text: string;
  kind: TabLabelKind;
  anchor: 'start' | 'middle' | 'end';
}

export interface TabBarLine {
  /** The left bar line: plain, or the start of a repeat. */
  start: 'plain' | '|:';
  /** The right bar line: plain, or the end of a repeat. */
  end: 'plain' | ':|';
  repeatCount: number;
}

export interface TabBeat {
  /** Start tick in the bar. */
  tick: number;
  x: number;
}

export interface TabBar {
  /** The master-bar index in the score, 0-based. */
  master: number;
  x: number;
  width: number;
  /** The row this bar sits in. */
  row: number;
  /** The bar length in ticks, from its time signature. */
  ticks: number;
  /** Distinct beat positions in the bar, in tick and x order. */
  beats: TabBeat[];
  glyphs: TabGlyph[];
  labels: TabLabel[];
  line: TabBarLine;
}

export interface TabRow {
  y: number;
  height: number;
  /** The y of the highest string line. */
  top: number;
  /** The y of the lowest string line. */
  bottom: number;
  bars: TabBar[];
  names: TabLabel[];
}

export interface TabLayout {
  width: number;
  height: number;
  rows: TabRow[];
}

export interface TabCursorPosition {
  row: number;
  x: number;
  top: number;
  bottom: number;
}

/** Every staff with a tuning, in track order. */
export function tabStaves(score: GpScore): TabStaff[] {
  const staves: TabStaff[] = [];
  score.tracks.forEach((track, t) => {
    track.staves.forEach((staff, s) => {
      if (!staff.tuning) return;
      const suffix = track.staves.length > 1 ? ` (staff ${s + 1})` : '';
      staves.push({ track: t, staff: s, label: `${track.name || 'Track'}${suffix}` });
    });
  });
  return staves;
}

/** Natural width of a bar: room for its beat positions, but no narrower than the minimum. */
function naturalWidth(bar: GpBar | undefined): number {
  if (!bar) return TAB_MIN_BAR_WIDTH;
  const positions = new Set<number>();
  for (const voice of bar.voices) {
    let pos = 0;
    for (const beat of voice) {
      if (beat.grace) continue;
      positions.add(pos);
      pos += beat.ticks;
    }
  }
  return Math.max(TAB_MIN_BAR_WIDTH, 32 + 28 * positions.size);
}

function bendText(destination: number): string {
  if (destination === 1) return '½';
  if (destination === 2) return 'full';
  if (destination === 3) return '1½';
  if (destination === 4) return '2';
  return `${destination / 2}`;
}

function endingText(mask: number): string {
  const parts: string[] = [];
  for (let k = 0; k < 30; k += 1) if (mask & (1 << k)) parts.push(`${k + 1}.`);
  return parts.join('');
}

interface NoteAt {
  note: GpNote;
  beat: GpBeat;
  x: number;
  small: boolean;
}

/** Lays out one staff as tablature at the given width, in CSS pixels. */
export function layoutTab(score: GpScore, track: number, staff: number, width: number): TabLayout {
  const source = score.tracks[track]?.staves[staff];
  const tuning = source?.tuning;
  if (!source || !tuning) return { width, height: 0, rows: [] };

  const strings = tuning.length;
  const contentWidth = Math.max(0, width - TAB_LEFT_MARGIN);
  const rowHeight = TAB_LABEL_ROOM + (strings - 1) * TAB_STRING_SPACING + TAB_BOTTOM_ROOM;

  // Split the bars into rows, keeping their natural widths until the row is stretched.
  const groups: { master: number; natural: number }[][] = [];
  let group: { master: number; natural: number }[] = [];
  let groupWidth = 0;
  const flush = () => {
    if (group.length) groups.push(group);
    group = [];
    groupWidth = 0;
  };
  score.masterBars.forEach((_, m) => {
    const natural = naturalWidth(source.bars[m]);
    if (group.length === 0) {
      group.push({ master: m, natural });
      groupWidth = natural;
      return;
    }
    if (groupWidth + natural <= contentWidth) {
      group.push({ master: m, natural });
      groupWidth += natural;
      return;
    }
    flush();
    group.push({ master: m, natural });
    groupWidth = natural;
  });
  flush();

  const rows: TabRow[] = [];
  let rowY = 0;
  groups.forEach((bars, rowIndex) => {
    const isLast = rowIndex === groups.length - 1;
    const total = bars.reduce((sum, bar) => sum + bar.natural, 0);
    const scale = isLast || total === 0 ? 1 : contentWidth / total;
    const top = rowY + TAB_LABEL_ROOM;
    const bottom = top + (strings - 1) * TAB_STRING_SPACING;
    let x = TAB_LEFT_MARGIN;
    const laidOut = bars.map(({ master, natural }) => {
      const barWidth = natural * scale;
      const bar = layoutBar(
        score, master, source.bars[master], tuning, x, barWidth, rowIndex, top, bottom,
      );
      x += barWidth;
      return bar;
    });
    const names: TabLabel[] = tuning.map((midi, i) => ({
      x: TAB_LEFT_MARGIN - 6,
      y: top + (strings - 1 - i) * TAB_STRING_SPACING + 4.5,
      text: NOTE_NAMES[((midi % 12) + 12) % 12],
      kind: 'string',
      anchor: 'end',
    }));
    rows.push({ y: rowY, height: rowHeight, top, bottom, bars: laidOut, names });
    rowY += rowHeight;
  });

  return { width, height: rowY, rows };
}

function layoutBar(
  score: GpScore,
  master: number,
  bar: GpBar | undefined,
  tuning: number[],
  x: number,
  width: number,
  row: number,
  top: number,
  bottom: number,
): TabBar {
  const masterBar: GpMasterBar | undefined = score.masterBars[master];
  const ticks = masterBar ? (3840 * masterBar.num) / masterBar.den : 3840;
  const strings = tuning.length;
  const start = x + TAB_BAR_PADDING;
  const span = Math.max(0, width - 2 * TAB_BAR_PADDING);
  const beatX = (tick: number) => start + (tick / ticks) * span;
  const positions = new Set<number>();
  const glyphs: TabGlyph[] = [];
  const labels: TabLabel[] = [];
  const pmAt = new Set<number>();

  for (const voice of bar?.voices ?? []) {
    let pos = 0;
    const beats: { beat: GpBeat; beatX: number; small: boolean }[] = [];
    for (const beat of voice) {
      if (!beat.grace) positions.add(pos);
      const small = beat.grace;
      beats.push({ beat, beatX: beatX(pos) - (small ? 9 : 0), small });
      if (!small) pos += beat.ticks;
    }

    // The next note on the same string in this voice, for hammer-on, pull-off and slide marks.
    const notes: NoteAt[] = [];
    for (const entry of beats) {
      for (const note of entry.beat.notes) {
        if (note.string === null || note.fret === null) continue;
        if (note.string < 0 || note.string >= strings) continue;
        notes.push({ note, beat: entry.beat, x: entry.beatX, small: entry.small });
      }
    }
    const nextOnString = new Map<GpNote, GpNote>();
    const lastOnString = new Map<number, GpNote>();
    for (const item of notes) {
      const previous = lastOnString.get(item.note.string!);
      if (previous) nextOnString.set(previous, item.note);
      lastOnString.set(item.note.string!, item.note);
    }

    for (const item of notes) {
      const { note, x: noteX } = item;
      const y = top + (strings - 1 - note.string!) * TAB_STRING_SPACING;
      let text = `${note.fret}`;
      if (note.dead) text = 'x';
      else if (note.tieDestination || note.ghost) text = `(${note.fret})`;
      const next = nextOnString.get(note);
      if (next && next.fret !== null && !note.dead) {
        const difference = next.fret - note.fret!;
        if (note.hammer) {
          if (difference > 0) text += 'h';
          else if (difference < 0) text += 'p';
        }
        if ((note.slide & 3) !== 0) {
          if (difference > 0) text += '/';
          else if (difference < 0) text += '\\';
        }
      }
      glyphs.push({ x: noteX, y, text, small: item.small });
      if (note.bend) {
        const points = note.bend.points;
        const peak = Math.max(...points.map((point) => Math.abs(point.semis)));
        let text = bendText(peak);
        if (Math.abs(points[0].semis) > 1e-9) text = `pre ${text}`;
        if (Math.abs(points[points.length - 1].semis) < peak - 1e-9) text += ' rel';
        labels.push({ x: noteX, y: top - 9, text, kind: 'bend', anchor: 'middle' });
      }
    }

    for (const entry of beats) {
      if (!entry.beat.notes.some((note) => note.palmMute)) continue;
      const key = Math.round(entry.beatX * 10);
      if (pmAt.has(key)) continue;
      pmAt.add(key);
      labels.push({ x: entry.beatX, y: bottom + 18, text: 'PM', kind: 'pm', anchor: 'middle' });
    }
  }

  const line: TabBarLine = {
    start: masterBar?.repeatStart ? '|:' : 'plain',
    end: masterBar && masterBar.repeatCount > 0 ? ':|' : 'plain',
    repeatCount: masterBar?.repeatCount ?? 0,
  };
  const barLabels: TabLabel[] = [
    { x: x + 2, y: top - 9, text: `${master + 1}`, kind: 'bar', anchor: 'start' },
  ];
  if (masterBar?.section) {
    barLabels.push({
      x: x + 2, y: top - 26, text: masterBar.section, kind: 'section', anchor: 'start',
    });
  }
  const previous = master > 0 ? score.masterBars[master - 1] : undefined;
  if (!previous || previous.num !== masterBar?.num || previous.den !== masterBar?.den) {
    const time = masterBar ? `${masterBar.num}/${masterBar.den}` : '4/4';
    barLabels.push({ x: x + 28, y: top - 9, text: time, kind: 'time', anchor: 'start' });
  }
  if (masterBar?.alternateEndings) {
    const text = endingText(masterBar.alternateEndings);
    if (text) barLabels.push({ x: x + 66, y: top - 9, text, kind: 'ending', anchor: 'start' });
  }
  if (line.repeatCount > 2) {
    barLabels.push({
      x: x + width - 4,
      y: top - 9,
      text: `×${line.repeatCount}`,
      kind: 'repeat',
      anchor: 'end',
    });
  }
  labels.push(...barLabels);

  const beats = [...positions]
    .sort((a, b) => a - b)
    .map((tick) => ({ tick, x: beatX(tick) }));

  return { master, x, width, row, ticks, beats, glyphs, labels, line };
}

/** The cursor for written bar index `master` at `fraction` (0 to 1) through it. */
export function cursorAt(
  layout: TabLayout,
  master: number,
  fraction: number,
): TabCursorPosition | null {
  for (let rowIndex = 0; rowIndex < layout.rows.length; rowIndex += 1) {
    const row = layout.rows[rowIndex];
    const bar = row.bars.find((candidate) => candidate.master === master);
    if (!bar) continue;
    const f = Math.min(1, Math.max(0, fraction));
    const target = f * bar.ticks;
    const left = bar.x + TAB_BAR_PADDING;
    const right = bar.x + bar.width - TAB_BAR_PADDING;
    const points = bar.beats.filter((beat) => beat.tick <= bar.ticks);
    if (points.length === 0 || points[0].tick > 0) points.unshift({ tick: 0, x: left });
    if (points[points.length - 1].tick < bar.ticks) points.push({ tick: bar.ticks, x: right });
    let x = points[0].x;
    for (let i = 1; i < points.length; i += 1) {
      const before = points[i - 1];
      const after = points[i];
      if (target <= before.tick) {
        x = before.x;
        break;
      }
      if (target <= after.tick) {
        const share = after.tick === before.tick
          ? 1
          : (target - before.tick) / (after.tick - before.tick);
        x = before.x + (after.x - before.x) * share;
        break;
      }
      x = after.x;
    }
    return { row: rowIndex, x, top: row.top, bottom: row.bottom };
  }
  return null;
}
