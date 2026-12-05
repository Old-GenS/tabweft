// Pure layout for the tab view: turn the score model into rows of bars, note positions and labels.
// No DOM and no audio, so tests can check it in Node.

import type { GpBar, GpBeat, GpMasterBar, GpNote, GpScore } from '../gp/model.ts';

export const TAB_STRING_SPACING = 16;
export const TAB_LEFT_MARGIN = 30;
export const TAB_BAR_PADDING = 16;
const TAB_MIN_BAR_WIDTH = 110;
const TAB_LABEL_ROOM = 78;
const TAB_BOTTOM_ROOM = 60;
export const RHYTHM_BAND = 36;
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

/** One drawn part of a bend: a curve, a dashed hold, or an arrowhead. */
export type TabBendShape =
  | {
    kind: 'curve';
    x1: number;
    y1: number;
    cx: number;
    cy: number;
    x2: number;
    y2: number;
    direction: 'up' | 'down';
  }
  | { kind: 'hold'; x1: number; x2: number; y: number }
  | {
    kind: 'arrow';
    x: number;
    y: number;
    direction: 'up' | 'down';
    vertical: boolean;
    /** For a pre-bend: the glyph top the vertical arrow starts at. */
    from?: number;
  };

export interface TabStem {
  x: number;
  y1: number;
  y2: number;
}

export interface TabBeam {
  x1: number;
  x2: number;
  y: number;
  level: number;
  stub: boolean;
}

export interface TabFlag {
  x: number;
  y: number;
  level: number;
}

export interface TabDot {
  x: number;
  y: number;
}

export interface TabRest {
  kind: 'whole' | 'half' | 'quarter' | 'eighth' | '16th' | '32nd' | '64th' | '128th';
  x: number;
  y: number;
  beams: number;
  dots: number;
}

export interface TabTuplet {
  x1: number;
  x2: number;
  y: number;
  num: number;
  bracket: boolean;
}

export interface TabRhythm {
  stems: TabStem[];
  beams: TabBeam[];
  flags: TabFlag[];
  dots: TabDot[];
  rests: TabRest[];
  tuplets: TabTuplet[];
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
  bends: TabBendShape[];
  /** The first rhythm voice's marks. */
  rhythm: TabRhythm;
  /** The second rhythm voice's marks, one band lower, or null when the bar has one voice. */
  rhythm2: TabRhythm | null;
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

interface NoteView {
  note: GpNote;
  text: string;
  width: number;
}

interface BeatView {
  beat: GpBeat;
  tick: number;
  small: boolean;
  notes: NoteView[];
}

interface Slot {
  tick: number;
  width: number;
  widest: number;
}

interface BarMetrics {
  ticks: number;
  slots: Slot[];
  leftExtra: number;
  rightExtra: number;
  natural: number;
}

/** The wide-fret width rule used by `tab.ts`; keep the two in step. */
function glyphWidth(text: string, small: boolean): number {
  return Math.max(10, text.length * (small ? 6.8 : 8.6) + 4);
}

function beatViews(voice: GpBeat[], strings: number): BeatView[] {
  let pos = 0;
  const views: BeatView[] = voice.map((beat) => {
    const tick = pos;
    if (!beat.grace) pos += beat.ticks;
    return { beat, tick, small: beat.grace, notes: [] };
  });
  const refs: { view: BeatView; note: GpNote }[] = [];
  for (const view of views) {
    for (const note of view.beat.notes) {
      if (note.string === null || note.fret === null) continue;
      if (note.string < 0 || note.string >= strings) continue;
      refs.push({ view, note });
    }
  }
  const nextOnString = new Map<GpNote, GpNote>();
  const lastOnString = new Map<number, GpNote>();
  for (const { note } of refs) {
    const previous = lastOnString.get(note.string!);
    if (previous) nextOnString.set(previous, note);
    lastOnString.set(note.string!, note);
  }
  for (const { view, note } of refs) {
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
    view.notes.push({ note, text, width: glyphWidth(text, view.small) });
  }
  return views;
}

/** The positions, slot widths and natural width of one bar. */
function barMetrics(
  bar: GpBar | undefined,
  masterBar: GpMasterBar | undefined,
  strings: number,
): BarMetrics {
  const ticks = masterBar ? (3840 * masterBar.num) / masterBar.den : 3840;
  const byTick = new Map<number, number>();
  const graceBefore = new Set<number>();
  // A bent note needs room to the right for its arrows: one stretch per rise, hold or fall.
  const bendNeed = new Map<number, number>();
  for (const voice of bar?.voices ?? []) {
    const views = beatViews(voice, strings);
    for (const view of views) {
      if (view.small) continue;
      let widest = byTick.get(view.tick) ?? 10;
      for (const note of view.notes) widest = Math.max(widest, note.width);
      byTick.set(view.tick, widest);
      for (const note of view.notes) {
        if (!note.note.bend) continue;
        const need = note.width / 2 + 2 + 24 * bendRuns(note.note.bend.points) + 6;
        bendNeed.set(view.tick, Math.max(bendNeed.get(view.tick) ?? 0, need));
      }
    }
    // A grace note sits 9 px left of the note it ornaments, so its main note's slot needs room.
    for (let i = 0; i < views.length; i += 1) {
      if (!views[i].small) continue;
      const main = views.slice(i + 1).find((view) => !view.small);
      if (main) graceBefore.add(main.tick);
    }
  }
  const ticksInOrder = [...byTick.keys()].sort((a, b) => a - b);
  const slots: Slot[] = ticksInOrder.map((tick, index) => {
    const next = index + 1 < ticksInOrder.length ? ticksInOrder[index + 1] : ticks;
    const gap = Math.max(0, next - tick);
    const widest = byTick.get(tick) ?? 10;
    return {
      tick,
      widest,
      width: Math.max(
        widest + 8, 18 + 10 * Math.log2(Math.max(1, gap / 120)), bendNeed.get(tick) ?? 0,
      ),
    };
  });
  let leftExtra = masterBar?.repeatStart ? 10 : 0;
  const rightExtra = masterBar && masterBar.repeatCount > 0 ? 10 : 0;
  if (slots.length && graceBefore.has(slots[0].tick)) leftExtra += 12;
  for (let i = 1; i < slots.length; i += 1) {
    if (graceBefore.has(slots[i].tick)) slots[i - 1].width += 12;
  }
  const total = slots.reduce((sum, slot) => sum + slot.width, 0);
  return {
    ticks,
    slots,
    leftExtra,
    rightExtra,
    natural: Math.max(
      TAB_MIN_BAR_WIDTH, total + 2 * TAB_BAR_PADDING + leftExtra + rightExtra,
    ),
  };
}

/** How many arrows and holds a bend draws: runs of rising, falling or held-bent values. */
function bendRuns(points: { pos: number; semis: number }[]): number {
  let runs = Math.abs(points[0]?.semis ?? 0) > 1e-9 ? 1 : 0;
  let last = 0;
  for (let i = 1; i < points.length; i += 1) {
    const change = points[i].semis - points[i - 1].semis;
    const kind = change > 1e-9 ? 1 : change < -1e-9 ? -1 : Math.abs(points[i].semis) > 1e-9 ? 2 : 0;
    if (kind !== 0 && kind !== last) runs += 1;
    last = kind;
  }
  return Math.max(1, runs);
}

/** Width of a 12 px monospace label. */
const LABEL_CHAR = 7.4;

/**
 * Puts bend amount labels in one row on up to three lines above the strings. Every label stays
 * centred on its tip; a label takes the lowest line where it clears the labels already there, or,
 * when all three are crowded, the line whose last label ends furthest left.
 */
function spreadBendLabels(bars: TabBar[], top: number): void {
  const labels = bars.flatMap((bar) => bar.labels.filter((label) => label.kind === 'bend'))
    .sort((a, b) => a.x - b.x);
  const rightEdge = [-Infinity, -Infinity, -Infinity];
  for (const label of labels) {
    const half = (label.text.length * LABEL_CHAR) / 2;
    let level = rightEdge.findIndex((edge) => label.x - half >= edge + 3);
    if (level < 0) {
      level = rightEdge.indexOf(Math.min(...rightEdge));
    }
    label.y = top - 30 - 12 * level;
    rightEdge[level] = Math.max(rightEdge[level], label.x + half);
  }
}

/** The natural width of a bar, used to group bars into rows before any row is stretched. */
function naturalWidth(
  bar: GpBar | undefined,
  masterBar: GpMasterBar | undefined,
  strings: number,
): number {
  return barMetrics(bar, masterBar, strings).natural;
}

const BEND_AMOUNTS: Record<string, string> = {
  '0.25': '¼', '0.5': '½', '0.75': '¾', '1': 'full', '1.5': '1½', '2': '2',
};

function bendText(destination: number): string {
  const semis = Math.abs(destination);
  const wholeTones = semis / 2;
  const exact = BEND_AMOUNTS[String(wholeTones)];
  if (exact) return exact;
  const whole = Math.floor(wholeTones);
  const fraction = wholeTones - whole;
  const suffix = Math.abs(fraction - 0.5) < 1e-9 ? '½'
    : Math.abs(fraction - 0.25) < 1e-9 ? '¼'
      : Math.abs(fraction - 0.75) < 1e-9 ? '¾'
        : '';
  return `${whole || ''}${suffix}`;
}

function endingText(mask: number): string {
  const parts: string[] = [];
  for (let k = 0; k < 30; k += 1) if (mask & (1 << k)) parts.push(`${k + 1}.`);
  return parts.join('');
}

/** How many beams a written value gets; an eighth has one. */
function beamCount(value: number): number {
  if (value < 8) return 0;
  return Math.round(Math.log2(value / 8)) + 1;
}

function restKind(value: number): TabRest['kind'] {
  if (value <= 1) return 'whole';
  if (value <= 2) return 'half';
  if (value <= 4) return 'quarter';
  if (value <= 8) return 'eighth';
  if (value <= 16) return '16th';
  if (value <= 32) return '32nd';
  if (value <= 64) return '64th';
  return '128th';
}

/** Lays out one staff as tablature at the given width, in CSS pixels. */
export function layoutTab(score: GpScore, track: number, staff: number, width: number): TabLayout {
  const source = score.tracks[track]?.staves[staff];
  const tuning = source?.tuning;
  if (!source || !tuning) return { width, height: 0, rows: [] };

  const strings = tuning.length;
  const contentWidth = Math.max(0, width - TAB_LEFT_MARGIN);
  const baseRowHeight = TAB_LABEL_ROOM + (strings - 1) * TAB_STRING_SPACING + TAB_BOTTOM_ROOM;

  // Split the bars into rows, keeping their natural widths until the row is stretched.
  const groups: { master: number; natural: number }[][] = [];
  let group: { master: number; natural: number }[] = [];
  let groupWidth = 0;
  const flush = () => {
    if (group.length) groups.push(group);
    group = [];
    groupWidth = 0;
  };
  score.masterBars.forEach((masterBar, m) => {
    const natural = naturalWidth(source.bars[m], masterBar, strings);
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
    // A single bar wider than the content shrinks no further than its fixed-size fret glyphs allow;
    // a bar that still cannot fit keeps its natural width (and is clipped by the tab view).
    let scale = isLast || total === 0 ? 1 : contentWidth / total;
    if (total > contentWidth && bars.length === 1) {
      const metrics = barMetrics(
        source.bars[bars[0].master], score.masterBars[bars[0].master], strings,
      );
      const room = Math.max(
        0, ...metrics.slots.map((slot) => (slot.widest + 2) / Math.max(1, slot.width)),
      );
      scale = Math.min(1, Math.max(contentWidth / total, room));
    }
    const top = rowY + TAB_LABEL_ROOM;
    const bottom = top + (strings - 1) * TAB_STRING_SPACING;
    // A bar with a second voice that has notes needs a band below the first; the row grows for it.
    const secondBand = bars.some(({ master }) =>
      (source.bars[master]?.voices ?? [])
        .filter((voice) => voice.some((beat) => beat.notes.length > 0)).length > 1);
    const height = baseRowHeight + (secondBand ? RHYTHM_BAND : 0);
    let x = TAB_LEFT_MARGIN;
    const laidOut = bars.map(({ master, natural }) => {
      const barWidth = natural * scale;
      const masterBar = score.masterBars[master];
      const bar = layoutBar(
        score, master, source.bars[master], masterBar, tuning, x, barWidth, rowIndex, top, bottom,
        secondBand,
      );
      x += barWidth;
      return bar;
    });
    spreadBendLabels(laidOut, top);
    const names: TabLabel[] = tuning.map((midi, i) => ({
      x: TAB_LEFT_MARGIN - 6,
      y: top + (strings - 1 - i) * TAB_STRING_SPACING + 4.5,
      text: NOTE_NAMES[((midi % 12) + 12) % 12],
      kind: 'string',
      anchor: 'end',
    }));
    rows.push({ y: rowY, height, top, bottom, bars: laidOut, names });
    rowY += height;
  });

  return { width, height: rowY, rows };
}

function layoutBar(
  score: GpScore,
  master: number,
  bar: GpBar | undefined,
  masterBar: GpMasterBar | undefined,
  tuning: number[],
  x: number,
  width: number,
  row: number,
  top: number,
  bottom: number,
  secondBand: boolean,
): TabBar {
  const strings = tuning.length;
  const metrics = barMetrics(bar, masterBar, strings);
  const ticks = metrics.ticks;
  const scale = width / metrics.natural;
  const pad = TAB_BAR_PADDING * scale;
  const rightEdge = x + width - pad;
  const slotX = new Map<number, { start: number; width: number; widest: number; x: number }>();
  let cursor = x + pad + metrics.leftExtra * scale;
  for (const slot of metrics.slots) {
    const slotWidth = slot.width * scale;
    slotX.set(slot.tick, {
      start: cursor,
      width: slotWidth,
      widest: slot.widest,
      x: cursor + slot.widest / 2,
    });
    cursor += slotWidth;
  }

  const voices = (bar?.voices ?? []).map((voice) => beatViews(voice, strings));
  const glyphs: TabGlyph[] = [];
  const labels: TabLabel[] = [];
  const bends: TabBendShape[] = [];
  const pmAt = new Set<number>();

  for (const views of voices) {
    // The next written position in this voice, or the bar end, for the bend's horizontal reach.
    const nextX = new Map<BeatView, number>();
    for (let i = 0; i < views.length; i += 1) {
      const next = views.slice(i + 1).find((view) => !view.small);
      nextX.set(views[i], next ? slotX.get(next.tick)?.x ?? rightEdge : rightEdge);
    }

    for (const view of views) {
      const position = slotX.get(view.tick);
      if (!position) continue;
      const noteX = position.x - (view.small ? 9 : 0);
      const seenBendLabels = new Set<string>();
      for (const { note, text } of view.notes) {
        const y = top + (strings - 1 - note.string!) * TAB_STRING_SPACING;
        glyphs.push({ x: noteX, y, text, small: view.small });
        if (!note.bend) continue;

        const points = note.bend.points;
        const peak = Math.max(...points.map((point) => Math.abs(point.semis)));
        const glyphTop = y - 8;
        const tipY = top - 24;
        const boxWidth = glyphWidth(text, view.small);
        const startX = noteX + boxWidth / 2 + 2;
        const reach = Math.min(120, Math.max(14, (nextX.get(view) ?? rightEdge) - noteX - 8));
        const endX = startX + reach;
        const pointX = (pos: number) => startX + pos * (endX - startX);
        const pointY = (semis: number) => glyphTop + (tipY - glyphTop) * (Math.abs(semis) / peak);
        const addLabel = (atX: number, semis: number) => {
          if (Math.abs(semis) < 1e-9) return;
          const label = bendText(semis);
          const key = `${label}@${Math.round(atX * 10)}`;
          if (!label || seenBendLabels.has(key)) return;
          seenBendLabels.add(key);
          labels.push({ x: atX, y: top - 30, text: label, kind: 'bend', anchor: 'middle' });
        };

        const shaped = points.map((point) => ({
          x: pointX(point.pos),
          y: pointY(point.semis),
          semis: point.semis,
        }));
        if (Math.abs(shaped[0].semis) > 1e-9) {
          bends.push({
            kind: 'arrow', x: noteX, y: shaped[0].y, direction: 'up', vertical: true,
            from: glyphTop,
          });
          addLabel(noteX, shaped[0].semis);
        }
        let i = 0;
        while (i < shaped.length - 1) {
          const from = shaped[i];
          let j = i + 1;
          if (shaped[j].semis > from.semis + 1e-9) {
            while (j + 1 < shaped.length && shaped[j + 1].semis > shaped[j].semis + 1e-9) j += 1;
            const to = shaped[j];
            bends.push({
              kind: 'curve', x1: from.x, y1: from.y, cx: to.x, cy: from.y,
              x2: to.x, y2: to.y, direction: 'up',
            });
            bends.push({ kind: 'arrow', x: to.x, y: to.y, direction: 'up', vertical: false });
            addLabel(to.x, to.semis);
          } else if (shaped[j].semis < from.semis - 1e-9) {
            while (j + 1 < shaped.length && shaped[j + 1].semis < shaped[j].semis - 1e-9) j += 1;
            const to = shaped[j];
            bends.push({
              kind: 'curve', x1: from.x, y1: from.y, cx: to.x, cy: from.y,
              x2: to.x, y2: to.y, direction: 'down',
            });
            bends.push({ kind: 'arrow', x: to.x, y: to.y, direction: 'down', vertical: false });
            if (Math.abs(to.semis) > 1e-9) addLabel(to.x, to.semis);
          } else if (Math.abs(from.semis) > 1e-9) {
            bends.push({ kind: 'hold', x1: from.x, x2: shaped[j].x, y: from.y });
          }
          i = j;
        }
      }
    }

    for (const view of views) {
      if (!view.beat.notes.some((note) => note.palmMute)) continue;
      const position = slotX.get(view.tick);
      if (!position) continue;
      const key = Math.round(position.x * 10);
      if (pmAt.has(key)) continue;
      pmAt.add(key);
      labels.push({
        x: position.x,
        y: bottom + 54 + (secondBand ? RHYTHM_BAND : 0),
        text: 'PM',
        kind: 'pm',
        anchor: 'middle',
      });
    }
  }

  // The first two voices with notes get rhythm marks, the second one band lower; a voice of only
  // rests is not marked (unless the bar has no notes at all). A third or later voice is not marked.
  const withNotes = voices.filter((views) => views.some((view) => view.beat.notes.length > 0));
  const rhythmVoices = withNotes.length ? withNotes : voices.filter((views) => views.length > 0);
  const rhythm = layoutRhythm(rhythmVoices[0] ?? [], masterBar, slotX, bottom);
  const rhythm2 = rhythmVoices[1]
    ? layoutRhythm(rhythmVoices[1], masterBar, slotX, bottom + RHYTHM_BAND)
    : null;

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
      x: x + 2, y: top - 66, text: masterBar.section, kind: 'section', anchor: 'start',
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

  const beats = [...new Set(metrics.slots.map((slot) => slot.tick))]
    .sort((a, b) => a - b)
    .map((tick) => ({ tick, x: slotX.get(tick)!.x }));

  return {
    master, x, width, row, ticks, beats, glyphs, labels, bends, rhythm, rhythm2, line,
  };
}

function layoutRhythm(
  views: BeatView[],
  masterBar: GpMasterBar | undefined,
  slotX: Map<number, { x: number }>,
  bottom: number,
): TabRhythm {
  const stems: TabStem[] = [];
  const beams: TabBeam[] = [];
  const flags: TabFlag[] = [];
  const dots: TabDot[] = [];
  const rests: TabRest[] = [];
  const tuplets: TabTuplet[] = [];

  const beats = views
    .filter((view) => !view.small)
    .map((view) => ({
      view,
      tick: view.tick,
      x: slotX.get(view.tick)?.x ?? 0,
      rhythm: view.beat.rhythm,
      rest: view.beat.notes.length === 0,
    }));
  if (beats.length === 0) return { stems, beams, flags, dots, rests, tuplets };

  const beamOf = new Map<number, number>();
  const compound = masterBar !== undefined
    && masterBar.den === 8 && masterBar.num > 3 && masterBar.num % 3 === 0;
  const groupSize = compound ? 1440 : 960;
  const groupKey: string[] = beats.map((beat) => `m${Math.floor(beat.tick / groupSize)}`);
  const tupletGroupOf = new Map<number, number>();

  // A tuplet lasts until its beats add up to `den` plain beats of the first written value.
  for (let i = 0; i < beats.length; i += 1) {
    const tuplet = beats[i].rhythm.tuplet;
    if (!tuplet) continue;
    const target = (tuplet.den * 3840) / Math.max(1, beats[i].rhythm.value);
    let sum = beats[i].view.beat.ticks;
    let j = i + 1;
    const groupId = i;
    tupletGroupOf.set(i, groupId);
    groupKey[i] = `t${groupId}`;
    while (
      j < beats.length
      && sum < target - 1e-9
      && beats[j].rhythm.tuplet?.num === tuplet.num
      && beats[j].rhythm.tuplet?.den === tuplet.den
    ) {
      sum += beats[j].view.beat.ticks;
      tupletGroupOf.set(j, groupId);
      groupKey[j] = `t${groupId}`;
      j += 1;
    }
    i = j - 1;
  }

  // Beams: runs of consecutive short, non-rest beats in one metric (or tuplet) group.
  const runs: number[][] = [];
  let run: number[] = [];
  for (let i = 0; i < beats.length; i += 1) {
    const beat = beats[i];
    const short = beamCount(beat.rhythm.value) > 0;
    const sameGroup = run.length > 0 && groupKey[run[run.length - 1]] === groupKey[i];
    if (!beat.rest && short && (run.length === 0 || sameGroup)) {
      run.push(i);
      continue;
    }
    if (run.length) runs.push(run);
    run = [];
    if (!beat.rest && short) run.push(i);
  }
  if (run.length) runs.push(run);
  runs.forEach((indices, runId) => {
    if (indices.length < 2) return;
    for (const index of indices) beamOf.set(index, runId);
    const levels = Math.max(...indices.map((index) => beamCount(beats[index].rhythm.value)));
    for (let level = 1; level <= levels; level += 1) {
      const y = bottom + 31 - (level - 1) * 5;
      let i = 0;
      while (i < indices.length) {
        if (beamCount(beats[indices[i]].rhythm.value) < level) {
          i += 1;
          continue;
        }
        let j = i;
        while (j + 1 < indices.length && beamCount(beats[indices[j + 1]].rhythm.value) >= level) {
          j += 1;
        }
        if (j > i) {
          beams.push({
            x1: beats[indices[i]].x, x2: beats[indices[j]].x, y, level, stub: false,
          });
        } else {
          const before = i > 0 ? beamCount(beats[indices[i - 1]].rhythm.value) : 0;
          const after = j + 1 < indices.length
            ? beamCount(beats[indices[j + 1]].rhythm.value) : 0;
          if (beamCount(beats[indices[i]].rhythm.value) > before
            && beamCount(beats[indices[i]].rhythm.value) > after) {
            const centre = (beats[indices[0]].x + beats[indices[indices.length - 1]].x) / 2;
            const direction = beats[indices[i]].x <= centre ? 1 : -1;
            beams.push({
              x1: beats[indices[i]].x,
              x2: beats[indices[i]].x + 7 * direction,
              y,
              level,
              stub: true,
            });
          }
        }
        i = j + 1;
      }
    }
  });

  for (let i = 0; i < beats.length; i += 1) {
    const beat = beats[i];
    const value = beat.rhythm.value;
    const count = beamCount(value);
    if (beat.rest) {
      rests.push({
        kind: restKind(value), x: beat.x, y: bottom + 20, beams: count, dots: beat.rhythm.dots,
      });
      for (let dot = 0; dot < beat.rhythm.dots; dot += 1) {
        dots.push({ x: beat.x + 5 + 4 * dot, y: bottom + 20 });
      }
      continue;
    }
    if (value !== 1) {
      const y2 = value === 2 ? bottom + 20 : bottom + 31;
      stems.push({ x: beat.x, y1: bottom + 9, y2 });
      for (let dot = 0; dot < beat.rhythm.dots; dot += 1) {
        dots.push({ x: beat.x + 5 + 4 * dot, y: y2 });
      }
    } else {
      for (let dot = 0; dot < beat.rhythm.dots; dot += 1) {
        dots.push({ x: beat.x + 5 + 4 * dot, y: bottom + 20 });
      }
    }
    if (count > 0 && !beamOf.has(i)) {
      for (let level = 1; level <= count; level += 1) {
        flags.push({ x: beat.x, y: bottom + 31, level });
      }
    }
  }

  for (const [index, groupId] of tupletGroupOf) {
    if (index !== groupId) continue;
    let last = index;
    while (tupletGroupOf.get(last + 1) === groupId) last += 1;
    const group = beats.slice(index, last + 1);
    const runId = beamOf.get(index);
    const beamedTogether = runId !== undefined
      && group.every((beat) => beamOf.get(beats.indexOf(beat)) === runId)
      && group.length > 1;
    tuplets.push({
      x1: group[0].x - 5,
      x2: group[group.length - 1].x + 5,
      y: bottom + 40,
      num: group[0].rhythm.tuplet?.num ?? 3,
      bracket: !beamedTogether,
    });
  }

  return { stems, beams, flags, dots, rests, tuplets };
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
