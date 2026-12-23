import { FAMILIES, INSTRUMENTS, parseSong, patchOctave } from 'toneweft';
import { describe, expect, it } from 'vitest';
import { convert } from '../src/convert/toSong.ts';
import {
  GUITAR_SOUNDS, patchFor, soundChoicesFor, soundGroupsFor,
} from '../src/convert/instruments.ts';
import type { GpBeat, GpMasterBar, GpNote, GpScore, GpTrack } from '../src/gp/model.ts';

const track = (extra: Partial<GpTrack> = {}): GpTrack => ({
  name: 'Track',
  type: '',
  program: null,
  drums: false,
  staves: [],
  ...extra,
});

const note = (midi: number): GpNote => ({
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
});

const beat = (ticks: number, notes: GpNote[]): GpBeat => ({
  ticks,
  rhythm: { value: Math.max(1, Math.round(3840 / ticks)), dots: 0, tuplet: null },
  grace: false,
  graceOnBeat: false,
  dynamic: 'MF',
  notes,
});

const masterBar = (): GpMasterBar => ({
  num: 4,
  den: 4,
  repeatStart: false,
  repeatCount: 0,
  alternateEndings: 0,
  section: '',
  accidentals: 0,
  minor: false,
});

const score = (extra: Partial<GpTrack>, midi: number): GpScore => ({
  title: 'Test',
  artist: '',
  album: '',
  music: '',
  tempos: [{ bar: 0, position: 0, bpm: 120, linear: false }],
  anacrusis: false,
  masterBars: [masterBar()],
  tracks: [{
    name: 'Track',
    type: 'electricGuitar',
    program: 27,
    drums: false,
    staves: [{
      tuning: [40, 45, 50, 55, 59, 64],
      capo: 0,
      bars: [{ voices: [[beat(3840, [note(midi)])]] }],
    }],
    ...extra,
  }],
});

describe('patchOctave', () => {
  it('uses the string octave for a plucked patch and the loudest oscillator otherwise', () => {
    expect(patchOctave(INSTRUMENTS['clean-electric'])).toBe(-1);
    expect(patchOctave(INSTRUMENTS['clean-guitar'])).toBe(-1);
    expect(patchOctave(INSTRUMENTS['string-bass'])).toBe(-1);
    expect(patchOctave(INSTRUMENTS['guitar-wall'])).toBe(0);
    expect(patchOctave(INSTRUMENTS['saw-lead'])).toBe(0);
    expect(patchOctave(INSTRUMENTS['studio-kit'])).toBe(0);
    expect(patchOctave(INSTRUMENTS['glockenspiel'])).toBe(1);
  });

  it('uses the octave of a measured patch', () => {
    expect(patchOctave(INSTRUMENTS['nylon-guitar'])).toBe(-1);
    expect(patchOctave(INSTRUMENTS['xylophone'])).toBe(1);
    expect(patchOctave(INSTRUMENTS['grand-piano'])).toBe(0);
    expect(patchOctave(INSTRUMENTS['concert-harp'])).toBe(0);
  });
});

describe('patchFor', () => {
  it('maps distortion guitar to guitar wall and overdriven guitar to crunch', () => {
    expect(patchFor(track({ program: 30 }))).toBe('guitar-wall');
    expect(patchFor(track({ program: 29 }))).toBe('crunch-guitar');
  });

  it('offers power chords in the guitar list', () => {
    expect(GUITAR_SOUNDS).toContain('power-chords');
    expect(GUITAR_SOUNDS.indexOf('power-chords')).toBe(GUITAR_SOUNDS.indexOf('guitar-wall') + 1);
  });
});

describe('soundGroupsFor', () => {
  const drums = track({ name: 'Drums', type: 'drumKit', drums: true });
  const guitar = track({ name: 'Guitar', type: 'electricGuitar', program: 27 });
  const bass = track({ name: 'Bass', type: 'electricBass', program: 34 });
  const piano = track({ name: 'Piano', type: 'piano', program: 0 });
  const tracks = [drums, guitar, bass, piano];

  it('gives a drum track every kit', () => {
    expect(soundGroupsFor(drums)).toEqual([
      { label: 'Kits', ids: Object.keys(FAMILIES.kits) },
    ]);
  });

  it('puts the guitar and bass short lists first', () => {
    expect(soundGroupsFor(guitar)[0]).toEqual({ label: 'Guitars', ids: GUITAR_SOUNDS });
    expect(soundGroupsFor(bass)[0].label).toBe('Basses');
    expect(soundGroupsFor(piano)[0].label).toBe('Keys & plucks');
  });

  it('lists every id once and only ids the bank has', () => {
    for (const candidate of tracks) {
      const groups = soundGroupsFor(candidate);
      const ids = soundChoicesFor(candidate);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids).toEqual([...new Set(groups.flatMap((group) => group.ids))]);
      for (const group of groups) for (const id of group.ids) expect(INSTRUMENTS[id]).toBeDefined();
    }
  });

  it('includes every track\'s automatic patch', () => {
    for (const candidate of tracks) {
      expect(soundChoicesFor(candidate)).toContain(patchFor(candidate));
    }
  });
});

describe('converter sounds', () => {
  it('writes a GM-27 guitar an octave higher than the sounding pitch', () => {
    const result = convert(score({}, 52));
    expect(result.text).toContain('E4');
    expect(result.text).not.toContain('E3');
    expect(parseSong(result.text).ok).toBe(true);
  });

  it('writes a crunch-guitar track the same way as before', () => {
    const result = convert(score({}, 52), {
      patches: new Map([['track', 'crunch-guitar']]),
    });
    expect(result.text).toContain('inst=bank:crunch-guitar');
    expect(result.text).toContain('E4');
    expect(parseSong(result.text).ok).toBe(true);
  });

  it('converts a piano track with a chosen warm pad', () => {
    const result = convert(score({ type: 'piano', program: 0 }, 60), {
      patches: new Map([['track', 'warm-pad']]),
    });
    expect(result.text).toContain('inst=bank:warm-pad');
    expect(parseSong(result.text).ok).toBe(true);
  });

  it('writes a chosen kit on a drum track', () => {
    const result = convert(score({ type: 'drumKit', drums: true, program: null }, 38), {
      patches: new Map([['track', 'rock-kit']]),
    });
    expect(result.text).toContain('inst=bank:rock-kit');
    expect(parseSong(result.text).ok).toBe(true);
  });

  it('ignores an id outside the track\'s choices', () => {
    const result = convert(score({ type: 'drumKit', drums: true, program: null }, 38), {
      patches: new Map([['track', 'grand-piano']]),
    });
    expect(result.text).toContain('inst=bank:studio-kit');
  });
});
