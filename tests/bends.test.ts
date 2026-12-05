import { describe, expect, it } from 'vitest';
import { parseSong } from 'toneweft';
import { bendSpans, MIN_TICKS } from '../src/convert/bends.ts';
import { convert } from '../src/convert/toSong.ts';
import type { GpBeat, GpBendPoint, GpMasterBar, GpNote, GpScore } from '../src/gp/model.ts';

const point = (pos: number, semis: number): GpBendPoint => ({ pos, semis });
const total = (spans: { ticks: number }[]): number =>
  spans.reduce((sum, span) => sum + span.ticks, 0);

describe('bendSpans', () => {
  it('holds the start, then glides a fast full bend and holds its target', () => {
    const { start, spans } = bendSpans([[point(0, 0), point(0.1, 2), point(1, 2)]], 1920);
    expect(start).toEqual([0]);
    expect(spans).toEqual([
      { ticks: MIN_TICKS, semis: [0], glide: false },
      { ticks: 160, semis: [2], glide: true },
      { ticks: 1720, semis: [2], glide: false },
    ]);
    expect(total(spans)).toBe(1920);
  });

  it('writes a slow full bend as one long glide, not a staircase', () => {
    const { spans } = bendSpans([[point(0, 0), point(1, 2)]], 3840);
    expect(spans).toEqual([
      { ticks: MIN_TICKS, semis: [0], glide: false },
      { ticks: 3800, semis: [2], glide: true },
    ]);
  });

  it('keeps GP7 middle points on the same line as a straight rise', () => {
    const curved = bendSpans([[point(0, 0), point(0.5, 1), point(1, 2)]], 3840).spans;
    const straight = bendSpans([[point(0, 0), point(1, 2)]], 3840).spans;
    expect(curved[1]).toMatchObject({ semis: [1], glide: true });
    expect(curved[2]).toMatchObject({ semis: [2], glide: true });
    expect(curved[1].ticks + curved[2].ticks).toBe(straight[1].ticks);
    expect(total(curved)).toBe(3840);
  });

  it('goes up and back down for a bend and release, ending where it started', () => {
    const { start, spans } = bendSpans(
      [[point(0, 0), point(0.3, 2), point(0.7, 0), point(1, 0)]],
      1920,
    );
    expect(start).toEqual([0]);
    expect(Math.max(...spans.map((span) => span.semis[0]))).toBeGreaterThanOrEqual(1.99);
    expect(spans[spans.length - 1].semis).toEqual([0]);
    expect(total(spans)).toBe(1920);
  });

  it('starts a pre-bend and release at its bent pitch', () => {
    const { start, spans } = bendSpans(
      [[point(0, 2), point(0.5, 2), point(1, 0)]],
      1920,
    );
    expect(start).toEqual([2]);
    expect(spans[0]).toEqual({ ticks: 960, semis: [2], glide: false });
    expect(spans[spans.length - 1].semis).toEqual([0]);
  });

  it('keeps a quarter-tone curl at half a semitone', () => {
    const { spans } = bendSpans([[point(0, 0), point(0.5, 0.5), point(1, 0)]], 1920);
    expect(spans.map((span) => span.semis[0])).toContain(0.5);
    expect(spans[spans.length - 1].semis).toEqual([0]);
  });

  it('bends one voice while the other holds', () => {
    const { start, spans } = bendSpans(
      [[point(0, 0), point(0.5, 2), point(1, 2)], null],
      1920,
    );
    expect(start).toEqual([0, 0]);
    for (const span of spans) expect(span.semis[1]).toBe(0);
    expect(spans.some((span) => span.semis[0] === 2)).toBe(true);
  });

  it('merges a short span without leaving a token shorter than the minimum', () => {
    const { spans } = bendSpans([[point(0, 0), point(0.02, 2), point(1, 2)]], 1920);
    expect(spans).toEqual([
      { ticks: MIN_TICKS, semis: [0], glide: false },
      { ticks: 1880, semis: [2], glide: false },
    ]);
    for (const span of spans) expect(span.ticks).toBeGreaterThanOrEqual(MIN_TICKS);
  });

  it('holds a note with no bend for its whole duration', () => {
    const { start, spans } = bendSpans([null, null], 1920);
    expect(start).toEqual([0, 0]);
    expect(spans).toEqual([{ ticks: 1920, semis: [0, 0], glide: false }]);
  });
});

const bend = (points: GpBendPoint[]): GpNote['bend'] => ({ points });

const note = (
  midi: number,
  options: { bend?: GpNote['bend']; tieOrigin?: boolean; tieDestination?: boolean } = {},
): GpNote => ({
  midi,
  string: null,
  fret: null,
  tieOrigin: options.tieOrigin ?? false,
  tieDestination: options.tieDestination ?? false,
  bend: options.bend ?? null,
  slide: 0,
  hammer: false,
  dead: false,
  palmMute: false,
  ghost: false,
  accent: false,
  letRing: false,
});

const beat = (ticks: number, notes: GpNote[]): GpBeat => ({
  ticks,
  rhythm: { value: 4, dots: 0, tuplet: null },
  grace: false,
  graceOnBeat: false,
  dynamic: 'MF',
  notes,
});

const masterBar: GpMasterBar = {
  num: 4,
  den: 4,
  repeatStart: false,
  repeatCount: 0,
  alternateEndings: 0,
  section: '',
  accidentals: 0,
  minor: false,
};

const score = (beats: GpBeat[]): GpScore => ({
  title: 'Bend test',
  artist: '',
  album: '',
  music: '',
  tempos: [{ bar: 0, position: 0, bpm: 120, linear: false }],
  anacrusis: false,
  masterBars: [masterBar],
  tracks: [{
    name: 'Guitar',
    type: 'electricGuitar',
    program: 27,
    drums: false,
    staves: [{ tuning: [60], capo: 0, bars: [{ voices: [beats] }] }],
  }],
});

const guitarLine = (text: string): string =>
  text.split('\n').find((line) => line.startsWith('|')) ?? '';

const parses = (text: string): void => {
  const parsed = parseSong(text);
  expect(parsed.ok ? [] : parsed.errors).toEqual([]);
};

describe('bend conversion', () => {
  it('writes a slow bend with ^^ glides', () => {
    const result = convert(score([
      beat(3840, [note(60, { bend: bend([point(0, 0), point(1, 2)]) })]),
    ]));
    expect(guitarLine(result.text)).toMatch(/\/64t\^\^/);
    expect(guitarLine(result.text)).not.toContain(' C#4/4 ');
    parses(result.text);
  });

  it('writes a quarter-tone bend with cents', () => {
    const result = convert(score([
      beat(1920, [note(60, { bend: bend([point(0, 0), point(0.5, 0.5), point(1, 0.5)]) })]),
      beat(1920, []),
    ]));
    expect(guitarLine(result.text)).toMatch(/[+-]\d+c\//);
    expect(guitarLine(result.text)).toContain('50c');
    parses(result.text);
  });

  it('holds a bend across a tie without an unbent token between', () => {
    const result = convert(score([
      beat(960, [note(60, { tieOrigin: true, bend: bend([point(0, 0), point(1, 2)]) })]),
      beat(960, [note(60, { tieDestination: true })]),
      beat(1920, []),
    ]));
    const line = guitarLine(result.text);
    expect(line).toMatch(/\/32t~ D4\/4/);
    expect(line).not.toMatch(/\/32t~ D4\/4\^/);
    parses(result.text);
    const parsed = parseSong(result.text);
    if (parsed.ok) expect(parsed.song.tracks[0].notes).toHaveLength(1);
  });

  it('continues a tie into a destination that holds the same bend', () => {
    const result = convert(score([
      beat(960, [note(60, { tieOrigin: true, bend: bend([point(0, 0), point(1, 2)]) })]),
      beat(960, [note(60, { tieDestination: true, bend: bend([point(0, 2), point(1, 2)]) })]),
      beat(1920, []),
    ]));
    expect(guitarLine(result.text)).toMatch(/\/32t~ D4\/4/);
    parses(result.text);
    const parsed = parseSong(result.text);
    if (parsed.ok) expect(parsed.song.tracks[0].notes).toHaveLength(1);
  });

  it('bends one note of a chord, keeping the chord tokens the same size', () => {
    const result = convert(score([
      beat(1920, [note(60, { bend: bend([point(0, 0), point(1, 2)]) }), note(64)]),
      beat(1920, []),
    ]));
    expect(result.warnings).not.toContain('1 bend on chords is not played.');
    expect(guitarLine(result.text)).toMatch(/\[C4 E4\]\/64t\^\^/);
    expect(guitarLine(result.text)).toMatch(/\[[^\]]+ [^\]]+\]/);
    parses(result.text);
  });

  it('writes a unison bend target without deduplicating it', () => {
    const result = convert(score([
      beat(1920, [note(69, { bend: bend([point(0, 0), point(1, 2)]) }), note(71)]),
      beat(1920, []),
    ]));
    expect(guitarLine(result.text)).toContain('[B4 B4]');
    parses(result.text);
  });
});

describe('bendSpans snapping', () => {
  it('keeps a point value exact when its position snaps to the grid', () => {
    // 0.3 of a quarter note is 288 ticks, which snaps to 280: the held part must still be 2.
    const { spans } = bendSpans([[{ pos: 0, semis: 0 }, { pos: 0.3, semis: 2 }, { pos: 1, semis: 2 }]], 960);
    expect(spans).toEqual([
      { ticks: 40, semis: [0], glide: false },
      { ticks: 240, semis: [2], glide: true },
      { ticks: 680, semis: [2], glide: false },
    ]);
  });
});
