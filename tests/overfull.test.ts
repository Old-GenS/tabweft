import { describe, expect, it } from 'vitest';
import { parseSong } from 'toneweft';
import { convert } from '../src/convert/toSong.ts';
import type { GpBeat, GpMasterBar, GpNote, GpScore } from '../src/gp/model.ts';

const note = (midi: number, extra: Partial<GpNote> = {}): GpNote => ({
  midi,
  string: null,
  fret: null,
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

const beat = (ticks: number, notes: GpNote[], extra: Partial<GpBeat> = {}): GpBeat => ({
  ticks,
  rhythm: { value: Math.max(1, Math.round(3840 / ticks)), dots: 0, tuplet: null },
  grace: false,
  graceOnBeat: false,
  dynamic: 'MF',
  notes,
  ...extra,
});

const quarter = (midi: number, extra: Partial<GpNote> = {}): GpBeat =>
  beat(960, [note(midi, extra)]);

const masterBar = (extra: Partial<GpMasterBar> = {}): GpMasterBar => ({
  num: 4,
  den: 4,
  repeatStart: false,
  repeatCount: 0,
  alternateEndings: 0,
  section: '',
  accidentals: 0,
  minor: false,
  ...extra,
});

interface ScoreOptions {
  tuning?: number[] | null;
  drums?: boolean;
  bars?: Partial<GpMasterBar>[];
  tempos?: GpScore['tempos'];
  anacrusis?: boolean;
}

const makeScore = (bars: GpBeat[][][], options: ScoreOptions = {}): GpScore => {
  const tuning = options.tuning === undefined ? [40, 45, 50, 55, 59, 64] : options.tuning;
  return {
    title: 'Test',
    artist: '',
    album: '',
    music: '',
    tempos: options.tempos ?? [{ bar: 0, position: 0, bpm: 120, linear: false }],
    anacrusis: options.anacrusis ?? false,
    masterBars: bars.map((_, i) => masterBar(options.bars?.[i])),
    tracks: [{
      name: 'Guitar',
      type: options.drums ? 'drumKit' : 'electricGuitar',
      program: options.drums ? null : 27,
      drums: options.drums ?? false,
      staves: [{
        tuning,
        capo: 0,
        bars: bars.map((voices) => ({ voices })),
      }],
    }],
  };
};

const voices = (beats: GpBeat[]): GpBeat[][] => [beats];
const single = (beats: GpBeat[]): GpBeat[][][] => [voices(beats)];

const barsOf = (text: string): string =>
  text.split('\n').filter((line) => line.startsWith('|')).join(' ');

const parses = (text: string) => {
  const parsed = parseSong(text);
  expect(parsed.ok ? [] : parsed.errors).toEqual([]);
  if (!parsed.ok) throw new Error('the song did not parse');
  return parsed.song;
};

describe('overfull bars', () => {
  it('plays twelve quarter notes as three bars and keeps every note', () => {
    const result = convert(makeScore(single(Array.from({ length: 12 }, (_, i) => quarter(60 + (i % 4))))));
    expect(result.barSource).toEqual([1, 1, 1]);
    expect(result.barSpan).toEqual([
      { part: 0, parts: 3 }, { part: 1, parts: 3 }, { part: 2, parts: 3 },
    ]);
    expect(result.warnings).toEqual(['1 bar is longer than its time signature and plays as 3 bars.']);
    const song = parses(result.text);
    expect(song.tracks[0].notes).toHaveLength(12);
  });

  it('ties a half note across a part boundary', () => {
    const result = convert(makeScore(single([
      quarter(60), quarter(62), quarter(64), beat(1920, [note(65)]), quarter(67),
    ])));
    expect(result.barSpan.map((span) => span.parts)).toEqual([2, 2]);
    expect(result.text).toMatch(/F5\/4~/);
    const song = parses(result.text);
    // The split pieces are one sounding note.
    expect(song.tracks[0].notes.filter((n) => n.pitches[0] === 77)).toHaveLength(1);
  });

  it('keeps a tempo change and a section on the first part', () => {
    const bars = [
      [Array.from({ length: 4 }, () => quarter(60))],
      [Array.from({ length: 6 }, () => quarter(62))],
    ];
    const result = convert(makeScore(bars, {
      tempos: [
        { bar: 0, position: 0, bpm: 120, linear: false },
        { bar: 1, position: 0, bpm: 90, linear: false },
      ],
      bars: [{}, { section: 'B' }],
    }));
    expect(result.barSource).toEqual([1, 2, 2]);
    expect(result.text).toContain('@bar 2 tempo=90');
    expect(result.text).not.toContain('@bar 3 tempo=90');
    expect(result.sections.get(2)).toBe('B');
    expect(result.sections.has(3)).toBe(false);
  });

  it('numbers a following bar after the extra parts', () => {
    const result = convert(makeScore([
      voices(Array.from({ length: 8 }, () => quarter(60))),
      voices([quarter(64)]),
    ], { bars: [{}, { section: 'After' }] }));
    expect(result.barSource).toEqual([1, 1, 2]);
    expect(result.sections.get(3)).toBe('After');
    parses(result.text);
  });

  it('never splits a pickup bar', () => {
    const result = convert(makeScore([
      voices([quarter(60), quarter(62), quarter(64)]),
      voices(Array.from({ length: 6 }, () => quarter(65))),
    ], { anacrusis: true }));
    expect(result.barSpan[0]).toEqual({ part: 0, parts: 1 });
    expect(result.barSpan.filter((span) => span.parts > 1)).toHaveLength(2);
    parses(result.text);
  });
});

describe('grace notes', () => {
  const graceBeat = (midi: number, extra: Partial<GpBeat> = {}): GpBeat =>
    beat(240, [note(midi)], { grace: true, ...extra });

  it('shortens the previous note and lands just before the main beat', () => {
    const result = convert(makeScore(single([
      quarter(60), graceBeat(62), quarter(64), beat(1920, []),
    ])));
    const song = parses(result.text);
    const before = song.tracks[0].notes.filter((n) => n.pitches[0] === 72);
    expect(before.reduce((sum, n) => sum + n.ticks, 0)).toBe(840);
    const grace = song.tracks[0].notes.find((n) => n.pitches[0] === 74)!;
    const main = song.tracks[0].notes.find((n) => n.pitches[0] === 76)!;
    expect(main.tick - grace.tick).toBe(120);
    expect(grace.velocity).toBe(78);
  });

  it('plays a first-in-bar grace on the beat', () => {
    const result = convert(makeScore(single([
      graceBeat(62), quarter(64), beat(2880, []),
    ])));
    const song = parses(result.text);
    const grace = song.tracks[0].notes.find((n) => n.pitches[0] === 74)!;
    const main = song.tracks[0].notes.find((n) => n.pitches[0] === 76)!;
    expect(grace.tick).toBe(0);
    expect(main.tick).toBe(120);
    expect(main.ticks).toBe(840);
  });

  it('delays the main note for an on-beat grace', () => {
    const result = convert(makeScore(single([
      quarter(60), graceBeat(62, { graceOnBeat: true }), quarter(64), beat(1920, []),
    ])));
    const song = parses(result.text);
    const grace = song.tracks[0].notes.find((n) => n.pitches[0] === 74)!;
    const main = song.tracks[0].notes.find((n) => n.pitches[0] === 76)!;
    expect(grace.tick).toBe(960);
    expect(main.tick).toBe(1080);
    expect(main.ticks).toBe(840);
  });

  it('joins a hammer grace to its main note with ^', () => {
    const grace = graceBeat(62);
    grace.notes[0].hammer = true;
    const result = convert(makeScore(single([quarter(60), grace, quarter(64), beat(1920, [])])));
    expect(result.text).toContain('D5/32^');
    parses(result.text);
  });

  it('plays two graces before one note in order', () => {
    const result = convert(makeScore(single([
      quarter(60), graceBeat(62), graceBeat(63), quarter(64), beat(1920, []),
    ])));
    const song = parses(result.text);
    const before = song.tracks[0].notes.filter((n) => n.pitches[0] === 72);
    expect(before.reduce((sum, n) => sum + n.ticks, 0)).toBe(720);
    const first = song.tracks[0].notes.find((n) => n.pitches[0] === 74)!;
    const second = song.tracks[0].notes.find((n) => n.pitches[0] === 75)!;
    const main = song.tracks[0].notes.find((n) => n.pitches[0] === 76)!;
    expect(main.tick - second.tick).toBe(120);
    expect(second.tick - first.tick).toBe(120);
  });

  it('plays a grace on a drum track', () => {
    const grace = beat(240, [note(38)], { grace: true });
    const result = convert(makeScore(single([
      beat(960, [note(38)]), grace, beat(960, [note(38)]), beat(1920, [note(38)]),
    ]), { tuning: null, drums: true }));
    expect(result.warnings).toEqual([]);
    const song = parses(result.text);
    expect(song.tracks[0].notes.length).toBeGreaterThanOrEqual(3);
  });
});

describe('let ring', () => {
  it('rings each string until that string is played again', () => {
    const ring = (string: number, midi: number): GpBeat =>
      beat(480, [note(midi, { string, fret: 0, letRing: true })]);
    const result = convert(makeScore(single([
      ring(0, 40), ring(1, 45), ring(2, 50),
      beat(960, [note(43, { string: 3, fret: 0 })]),
      beat(480, [note(40, { string: 0, fret: 0 })]),
      beat(480, [note(45, { string: 1, fret: 0 })]),
      beat(480, [note(50, { string: 2, fret: 0 })]),
      beat(960, []),
    ])));
    expect(result.text).toContain('E3/8=/2');
    expect(result.text).toContain('A3/8=/2');
    expect(result.text).toContain('D4/8=/2');
    parses(result.text);
  });

  it('writes no ring when the string is played again right away', () => {
    const result = convert(makeScore(single([
      beat(960, [note(40, { string: 0, fret: 0, letRing: true })]),
      beat(960, [note(42, { string: 0, fret: 2 })]),
      beat(1920, []),
    ])));
    expect(barsOf(result.text)).not.toMatch(/=\//);
    parses(result.text);
  });

  it('plays a palm-muted let-ring note staccato without a ring', () => {
    const result = convert(makeScore(single([
      beat(960, [note(40, { string: 0, fret: 0, letRing: true, palmMute: true })]),
      beat(2880, []),
    ])));
    expect(result.text).toContain("E3/4'");
    expect(barsOf(result.text)).not.toMatch(/=\//);
    parses(result.text);
  });
});
