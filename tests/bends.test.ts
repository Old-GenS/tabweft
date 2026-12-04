import { describe, expect, it } from 'vitest';
import { parseSong } from 'toneweft';
import { bendSteps } from '../src/convert/bends.ts';
import { convert } from '../src/convert/toSong.ts';
import type { GpBeat, GpBendPoint, GpMasterBar, GpNote, GpScore } from '../src/gp/model.ts';

const point = (pos: number, semis: number): GpBendPoint => ({ pos, semis });

describe('bendSteps', () => {
  it('steps a fast full bend early and keeps the first boundary at the note start', () => {
    const steps = bendSteps([point(0, 0), point(0.1, 2), point(1, 2)], 1920, 1600);
    expect(steps[0]).toEqual({ at: 0, semis: 0 });
    expect(steps.slice(1).every((step) => step.at < 480)).toBe(true);
    expect(steps.map((step) => step.semis)).toEqual([0, 1, 2]);
  });

  it('steps a slow full bend through the middle of the rise', () => {
    const steps = bendSteps([point(0, 0), point(1, 2)], 3840, 1600);
    expect(steps).toEqual([
      { at: 0, semis: 0 },
      { at: 960, semis: 1 },
      { at: 2880, semis: 2 },
    ]);
  });

  it('writes GP7 middle points as the same chain as a straight rise', () => {
    const curved = bendSteps([point(0, 0), point(0.5, 1), point(1, 2)], 3840, 1600);
    const straight = bendSteps([point(0, 0), point(1, 2)], 3840, 1600);
    expect(curved).toEqual(straight);
  });

  it('goes up and back down for a bend and release', () => {
    const steps = bendSteps(
      [point(0, 0), point(0.3, 2), point(0.7, 0), point(1, 0)],
      1920,
      1600,
    );
    expect(steps.map((step) => step.semis)).toEqual([0, 1, 2, 1, 0]);
    expect(steps[steps.length - 1].semis).toBe(0);
  });

  it('starts a pre-bend and release at the bent pitch', () => {
    const steps = bendSteps(
      [point(0, 2), point(0.5, 2), point(1, 0)],
      1920,
      1600,
    );
    expect(steps[0]).toEqual({ at: 0, semis: 2 });
    expect(steps[steps.length - 1].semis).toBe(0);
  });

  it('plays a quarter-tone curl as one semitone at its peak', () => {
    const steps = bendSteps([point(0, 0), point(0.5, 0.5), point(1, 0)], 1920, 1600);
    expect(steps).toEqual([
      { at: 0, semis: 0 },
      { at: 960, semis: 1 },
    ]);
  });

  it('snaps boundaries to the 20-tick grid and merges those closer than 40 ticks', () => {
    const steps = bendSteps([point(0, 0), point(0.1, 8), point(1, 8)], 2000, 1600);
    for (const step of steps) expect(step.at % 20).toBe(0);
    for (let i = 1; i < steps.length; i += 1) {
      expect(steps[i].at - steps[i - 1].at).toBeGreaterThanOrEqual(40);
    }
    expect(steps[steps.length - 1].semis).toBe(8);
  });

  it('jumps a segment shorter than 0.1 s straight to its target', () => {
    const steps = bendSteps([point(0, 0), point(0.15, 2), point(1, 2)], 200, 1600);
    expect(steps).toEqual([{ at: 0, semis: 2 }]);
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
});

const beat = (ticks: number, notes: GpNote[]): GpBeat => ({
  ticks,
  grace: false,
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

describe('bend conversion', () => {
  it('holds a bend across a tie without an unbent token between', () => {
    const result = convert(score([
      beat(960, [note(60, { tieOrigin: true, bend: bend([point(0, 0), point(1, 2)]) })]),
      beat(960, [note(60, { tieDestination: true })]),
      beat(1920, []),
    ]));
    expect(guitarLine(result.text)).toContain('C4/16^ C#4/8^ D4/16~ D4/4 r/2');
    const parsed = parseSong(result.text);
    expect(parsed.ok ? [] : parsed.errors).toEqual([]);
    if (parsed.ok) expect(parsed.song.tracks[0].notes).toHaveLength(1);
  });

  it('continues a tie into a destination that holds the same bend', () => {
    const result = convert(score([
      beat(960, [note(60, { tieOrigin: true, bend: bend([point(0, 0), point(1, 2)]) })]),
      beat(960, [note(60, { tieDestination: true, bend: bend([point(0, 2), point(1, 2)]) })]),
      beat(1920, []),
    ]));
    expect(guitarLine(result.text)).toContain('C4/16^ C#4/8^ D4/16~ D4/4 r/2');
    const parsed = parseSong(result.text);
    expect(parsed.ok ? [] : parsed.errors).toEqual([]);
    if (parsed.ok) expect(parsed.song.tracks[0].notes).toHaveLength(1);
  });

  it('leaves a chord unbent and counts the bend in the warning', () => {
    const result = convert(score([
      beat(960, [note(60, { bend: bend([point(0, 0), point(1, 2)]) }), note(64)]),
      beat(2880, []),
    ]));
    expect(result.warnings).toContain('1 bend on chords is not played.');
    expect(guitarLine(result.text)).toContain('[C4 E4]/4');
    expect(guitarLine(result.text)).not.toContain('^');
  });
});
