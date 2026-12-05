// Reads Guitar Pro 3, 4 and 5 files (.gp3, .gp4, .gp5): Arobas's binary "FICHIER GUITAR PRO"
// format. The layout is not published; it was learned from real files and from open-source readers
// (alphaTab's Gp3To5Importer, PyGuitarPro, TuxGuitar) and is written up in docs/gp5.md. The
// versions share one layout with additions per version, so one reader branches on the version
// number (300, 400, 406, 500, 510). This module is pure: no DOM and no audio.
//
// The file is one stream: header, MIDI channels, master bars, tracks, then the bars, master bar
// by master bar and track by track. Everything not played (chord diagrams, beat text, page setup,
// RSE settings, colours) is read and skipped so the stream stays aligned.

import { BinaryReader } from './binary.ts';
import { normalizeBend, type GpBar, type GpBeat, type GpMasterBar, type GpNote, type GpScore, type GpTempo, type GpTrack } from './model.ts';

const PREFIX = 'FICHIER GUITAR PRO v';

// Beat duration byte: -2 whole, -1 half, 0 quarter, 1 eighth ... 4 sixty-fourth.
const DURATION_TICKS: Record<number, number> = { [-2]: 3840, [-1]: 1920, 0: 960, 1: 480, 2: 240, 3: 120, 4: 60 };
const DURATION_VALUES: Record<number, number> = { [-2]: 1, [-1]: 2, 0: 4, 1: 8, 2: 16, 3: 32, 4: 64 };

// A tuplet's number of notes, and the number of normal notes they take the time of.
const TUPLET_DEN: Record<number, number> = { 2: 3, 3: 2, 4: 6, 5: 4, 6: 4, 7: 4, 8: 12, 9: 8, 10: 8, 11: 8, 12: 8, 13: 8 };

const DYNAMICS = ['PPP', 'PPP', 'PP', 'P', 'MP', 'MF', 'F', 'FF', 'FFF'];

// GP4 slide codes as the GPIF slide flags the model uses.
const GP4_SLIDES: Record<number, number> = { 1: 1, 2: 2, 3: 4, 4: 8, [-1]: 16, [-2]: 32 };

// Safety limits against corrupt files; real scores stay far below them.
const MAX_BARS = 5000;
const MAX_TRACKS = 128;
const MAX_BEATS = 1000;
const MAX_POINTS = 100;

/** The version number of a Guitar Pro 3-5 file (e.g. 510 for v5.10), or null if it is not one. */
export function gp5Version(bytes: Uint8Array): number | null {
  if (bytes.length < 2) return null;
  const head = new TextDecoder('latin1').decode(bytes.subarray(1, 1 + Math.min(bytes[0], 30)));
  const m = head.startsWith(PREFIX) ? /^(\d+)\.(\d+)/.exec(head.slice(PREFIX.length)) : null;
  return m ? Number(m[1]) * 100 + Number(m[2]) : null;
}

interface Channel {
  program: number;
}

interface TrackState {
  track: GpTrack;
  /** Number of strings and the open-string pitches as stored, highest string first. */
  strings: number;
  topFirst: number[];
  /** The last note on each string (by stored index) in each voice, for ties. */
  last: (GpNote | undefined)[][];
  lastFret: number[][];
}

/** Reads a Guitar Pro 3, 4 or 5 file into a score. */
export function readGp5(bytes: Uint8Array): GpScore {
  const found = gp5Version(bytes);
  if (found === null) throw new Error('not a Guitar Pro 3-5 file');
  const version = found;
  if (version < 300 || version >= 600) throw new Error(`unsupported Guitar Pro version ${version / 100}`);
  const r = new BinaryReader(bytes);
  r.skip(31);
  const gp4 = version >= 400;
  const gp5 = version >= 500;
  const gp510 = version >= 510;

  // Score information.
  const title = r.intByteSizeString();
  r.intByteSizeString(); // subtitle
  const artist = r.intByteSizeString();
  const album = r.intByteSizeString();
  const words = r.intByteSizeString();
  const music = gp5 ? r.intByteSizeString() : words;
  r.intByteSizeString(); // copyright
  r.intByteSizeString(); // tabbed by
  r.intByteSizeString(); // instructions
  const noticeLines = r.i32();
  if (noticeLines < 0 || noticeLines > 1000) throw new Error('bad notice line count');
  for (let i = 0; i < noticeLines; i += 1) r.intByteSizeString();

  if (!gp5) r.u8(); // triplet feel for the whole song
  if (gp4) {
    r.i32(); // lyrics track
    for (let i = 0; i < 5; i += 1) {
      r.i32(); // start bar
      r.intSizeString();
    }
  }
  if (gp510) r.skip(19); // RSE master volume, effect and equalizer
  if (gp5) {
    r.skip(28); // page size and margins
    r.i16(); // header/footer visibility flags
    for (let i = 0; i < 10; i += 1) r.intByteSizeString(); // header/footer templates
    r.intByteSizeString(); // tempo name
  }
  const startTempo = r.i32();
  if (gp510) r.u8(); // hide tempo
  let accidentals = 0;
  if (gp5) {
    accidentals = r.i8();
    r.skip(3);
  } else {
    accidentals = r.i32();
  }
  if (gp4) r.u8(); // octave

  // 4 ports x 16 MIDI channels.
  const channels: Channel[] = [];
  for (let i = 0; i < 64; i += 1) {
    channels.push({ program: r.i32() });
    r.skip(8); // volume, balance, chorus, reverb, phaser, tremolo, 2 blanks
  }
  if (gp5) r.skip(19 * 2 + 4); // bar numbers of the coda, segno, fine and jump directions

  const barCount = r.i32();
  const trackCount = r.i32();
  if (barCount < 1 || barCount > MAX_BARS) throw new Error(`bad bar count ${barCount}`);
  if (trackCount < 1 || trackCount > MAX_TRACKS) throw new Error(`bad track count ${trackCount}`);

  // Master bars.
  const masterBars: GpMasterBar[] = [];
  let num = 4;
  let den = 4;
  let minor = false;
  for (let m = 0; m < barCount; m += 1) {
    if (gp5 && m > 0) r.u8(); // blank between master bars
    const flags = r.u8();
    if (flags & 0x01) num = r.i8();
    if (flags & 0x02) den = r.i8();
    const bar: GpMasterBar = {
      num, den, repeatStart: (flags & 0x04) !== 0, repeatCount: 0, alternateEndings: 0, section: '',
      accidentals, minor,
    };
    if (flags & 0x08) {
      // GP5 stores the total number of plays; GP3 and GP4 store the number of repeats.
      const count = r.i8() + (gp5 ? 0 : 1);
      bar.repeatCount = Math.max(2, count);
    }
    if (flags & 0x10 && !gp5) {
      bar.alternateEndings = gp3AlternateEnding(masterBars, r.u8());
    }
    if (flags & 0x20) {
      bar.section = r.intByteSizeString().trim();
      r.skip(4); // colour
    }
    if (flags & 0x40) {
      accidentals = r.i8();
      minor = r.u8() === 1;
      bar.accidentals = accidentals;
      bar.minor = minor;
    }
    if (gp5) {
      if (flags & 0x03) r.skip(4); // beam grouping
      const endings = r.u8(); // a bit per ending; written even when the flag is clear
      if (flags & 0x10) bar.alternateEndings = endings;
      r.u8(); // triplet feel
    }
    bar.num = num > 0 ? num : 4;
    bar.den = den > 0 ? den : 4;
    masterBars.push(bar);
  }

  // Tracks.
  const states: TrackState[] = [];
  for (let t = 0; t < trackCount; t += 1) {
    if (gp5 && t === 0) r.u8(); // blank before the first track
    const flags = r.u8();
    const name = r.byteSizeString(40).trim();
    const strings = r.i32();
    const topFirst: number[] = [];
    for (let i = 0; i < 7; i += 1) {
      const pitch = r.i32();
      if (i < strings) topFirst.push(pitch);
    }
    const port = r.i32() - 1;
    const channel = r.i32() - 1;
    r.i32(); // effect channel
    r.i32(); // number of frets
    const capo = r.i32();
    r.skip(4); // colour
    if (gp5) {
      r.skip(5); // staff display, MIDI auto settings, auto accentuation, bank, human playing
      r.skip(4 + 4 + 4 + 10 + 1 + 1); // clef mode and settings with no known use
      r.skip(16); // RSE instrument
      if (gp510) {
        r.skip(4); // RSE equalizer
        r.intByteSizeString(); // RSE effect
        r.intByteSizeString(); // RSE effect category
      }
    }
    const info = port >= 0 && port < 4 && channel >= 0 && channel < 16 ? channels[port * 16 + channel] : undefined;
    const drums = (flags & 0x01) !== 0 || channel === 9;
    const program = info && info.program >= 0 && info.program < 128 ? info.program : null;
    const tuning = drums || topFirst.length === 0 ? null : [...topFirst].reverse();
    const track: GpTrack = {
      name, type: drums ? 'drumKit' : '', program, drums,
      staves: [{ tuning, capo: capo > 0 && capo < 30 ? capo : 0, bars: [] }],
    };
    states.push({
      track, strings: topFirst.length, topFirst,
      last: [[], []], lastFret: [[], []],
    });
  }

  // Bars: for each master bar, each track.
  const tempos: GpTempo[] = [];
  if (startTempo > 0) tempos.push({ bar: 0, position: 0, bpm: startTempo, linear: false });
  for (let m = 0; m < barCount; m += 1) {
    const length = (3840 * masterBars[m].num) / masterBars[m].den;
    for (const state of states) {
      if (gp5) r.u8(); // blank before each bar
      const voices: { beats: GpBeat[]; empty: boolean }[] = [];
      for (let v = 0; v < (gp5 ? 2 : 1); v += 1) voices.push(readVoice(state, v, m, length));
      const bar: GpBar = { voices: [] };
      if (!voices[0].empty || (voices[1] && !voices[1].empty)) bar.voices.push(voices[0].empty ? [] : voices[0].beats);
      if (voices[1] && !voices[1].empty) bar.voices.push(voices[1].beats);
      state.track.staves[0].bars.push(bar);
    }
  }

  // Tempo changes come from every track's mix tables; keep one per place.
  const seen = new Set<string>();
  const uniqueTempos = tempos
    .sort((a, b) => a.bar - b.bar || a.position - b.position)
    .filter((t) => {
      const key = `${t.bar}:${t.position}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });

  return {
    title: title.trim(), artist: artist.trim(), album: album.trim(), music: music.trim(),
    tempos: uniqueTempos, anacrusis: false, masterBars, tracks: states.map((s) => s.track),
  };

  function readVoice(state: TrackState, v: number, m: number, length: number): { beats: GpBeat[]; empty: boolean } {
    const count = r.i32();
    if (count < 0 || count > MAX_BEATS) throw new Error(`bad beat count ${count} in bar ${m + 1}`);
    const beats: GpBeat[] = [];
    let empty = true;
    let pos = 0;
    for (let i = 0; i < count; i += 1) {
      const read = readBeat(state, v, m, pos / length);
      if (!read.empty) empty = false;
      if (read.grace) beats.push(read.grace);
      beats.push(read.beat);
      pos += read.beat.ticks;
    }
    return { beats, empty };
  }

  function readBeat(state: TrackState, v: number, m: number, position: number): { beat: GpBeat; grace: GpBeat | null; empty: boolean } {
    const flags = r.u8();
    // Status: 0 an empty placeholder beat, 2 a rest.
    const empty = (flags & 0x40) !== 0 && (r.u8() & 0x02) === 0;
    const duration = r.i8();
    let ticks = DURATION_TICKS[duration] ?? 960;
    const dots = flags & 0x01 ? 1 : 0;
    if (dots) ticks *= 1.5;
    let tuplet: GpBeat['rhythm']['tuplet'] = null;
    if (flags & 0x20) {
      const n = r.i32();
      const d = TUPLET_DEN[n];
      if (d) {
        ticks = (ticks * d) / n;
        tuplet = { num: n, den: d };
      }
    }
    if (flags & 0x02) skipChord();
    if (flags & 0x04) r.intByteSizeString(); // beat text
    if (flags & 0x08) skipBeatEffects();
    if (flags & 0x10) {
      const tempo = readMixTable();
      if (tempo > 0) tempos.push({ bar: m, position: Math.min(1, position), bpm: tempo, linear: false });
    }
    const beat: GpBeat = {
      ticks,
      rhythm: { value: DURATION_VALUES[duration] ?? 4, dots, tuplet },
      grace: false,
      graceOnBeat: false,
      dynamic: 'F',
      notes: [],
    };
    let grace: GpBeat | null = null;
    const stringFlags = r.u8();
    // Bit 6 is the highest string, bit 0 the seventh from the top.
    for (let bit = 6; bit >= 0; bit -= 1) {
      if (!(stringFlags & (1 << bit))) continue;
      const s = 6 - bit;
      const read = readNote(state, v, s);
      if (!read) continue;
      if (read.dynamic) beat.dynamic = read.dynamic;
      if (read.note && s < state.strings) beat.notes.push(read.note);
      if (read.grace && s < state.strings) {
        grace ??= {
          ticks: 120,
          rhythm: { value: DURATION_VALUES[read.grace.duration] ?? 8, dots: 0, tuplet: null },
          grace: true,
          // GP3 and GP4 have no on-beat flag; their graces play before the beat.
          graceOnBeat: read.grace.onBeat,
          dynamic: read.grace.dynamic,
          notes: [],
        };
        grace.notes.push(read.grace.note);
        grace.graceOnBeat ||= read.grace.onBeat;
      }
    }
    if (gp5) {
      const flags2 = r.i16();
      if (flags2 & 0x800) r.u8(); // break secondary beams
    }
    // Lowest string first, like the GPIF reader.
    beat.notes.reverse();
    grace?.notes.reverse();
    return { beat, grace, empty: empty && beat.notes.length === 0 };
  }

  function readNote(state: TrackState, v: number, s: number): {
    note: GpNote | null; dynamic: string | null;
    grace: { note: GpNote; dynamic: string; duration: number; onBeat: boolean } | null;
  } | null {
    const flags = r.u8();
    let type = 0;
    if (flags & 0x20) type = r.u8(); // 1 normal, 2 tie, 3 dead
    if (flags & 0x01 && !gp5) r.skip(2); // own duration and tuplet
    let dynamic: string | null = null;
    if (flags & 0x10) dynamic = DYNAMICS[r.i8()] ?? 'F';
    let fret: number | null = null;
    if (flags & 0x20) fret = r.i8();
    if (flags & 0x80) r.skip(2); // fingering
    if (gp5) {
      if (flags & 0x01) r.f64(); // duration percent
      r.u8(); // flags: swap accidentals
    }
    const note: GpNote = {
      midi: 0, string: null, fret: null, tieOrigin: false, tieDestination: type === 2, bend: null,
      slide: 0, hammer: false, dead: type === 3, palmMute: false,
      ghost: (flags & 0x04) !== 0, accent: (flags & 0x42) !== 0, letRing: false,
    };
    let grace: { note: GpNote; dynamic: string; duration: number; onBeat: boolean } | null = null;
    if (flags & 0x08) grace = readNoteEffects(state, note);
    if (fret === null) return { note: null, dynamic, grace };

    const known = s < state.strings;
    if (note.tieDestination && known) {
      // A tied note continues the previous note on its string; take that note's fret.
      const previous = state.last[v][s];
      if (previous) previous.tieOrigin = true;
      fret = state.lastFret[v][s] ?? fret;
    }
    if (fret < 0 && !state.track.drums) {
      note.dead = true;
      fret = 0;
    }
    note.midi = pitchOf(state, s, fret);
    // The model indexes strings from the lowest; GP3-5 stores them from the highest. A drum note
    // has no string, and its stored fret is the General MIDI drum number.
    if (!state.track.drums && known) {
      note.string = state.strings - 1 - s;
      note.fret = fret;
    }
    if (known) {
      state.last[v][s] = note;
      state.lastFret[v][s] = fret;
    }
    if (grace) {
      const graceFret = grace.note.midi;
      grace.note.midi = pitchOf(state, s, graceFret);
      if (!state.track.drums && known) {
        grace.note.string = state.strings - 1 - s;
        grace.note.fret = graceFret;
      }
    }
    return { note, dynamic, grace };
  }

  function pitchOf(state: TrackState, s: number, fret: number): number {
    if (state.track.drums) return fret; // the fret of a drum note is its General MIDI drum
    const open = state.topFirst[s] ?? 0;
    return open + state.track.staves[0].capo + fret;
  }

  function readNoteEffects(state: TrackState, note: GpNote): {
    note: GpNote; dynamic: string; duration: number; onBeat: boolean;
  } | null {
    const flags = r.u8();
    const flags2 = gp4 ? r.u8() : 0;
    if (flags & 0x01) note.bend = readBend();
    let grace: { note: GpNote; dynamic: string; duration: number; onBeat: boolean } | null = null;
    if (flags & 0x10) {
      // A grace note before the beat: fret, dynamic, transition, duration, and in GP5 flags.
      const fret = r.i8();
      const dynamic = DYNAMICS[r.i8()] ?? 'F';
      const transition = r.i8();
      const duration = r.i8();
      const graceFlags = gp5 ? r.u8() : 0;
      grace = {
        dynamic,
        duration,
        onBeat: gp5 && (graceFlags & 0x02) !== 0,
        note: {
          midi: state.track.drums ? fret : Math.max(0, fret), string: null, fret: null,
          tieOrigin: false, tieDestination: false,
          bend: null, slide: transition === 1 ? 2 : 0, hammer: transition === 3,
          dead: (graceFlags & 0x01) !== 0 || (fret < 0 && !state.track.drums),
          palmMute: false, ghost: false, accent: false, letRing: false,
        },
      };
    }
    if (flags2 & 0x04) r.u8(); // tremolo picking speed
    if (flags2 & 0x08) {
      const type = r.i8();
      note.slide = gp5 ? type & 0x3f : GP4_SLIDES[type] ?? 0;
    } else if (!gp4 && flags & 0x04) {
      note.slide = 1; // GP3 has one slide kind
    }
    if (flags2 & 0x10) {
      // Harmonic: a type, and in GP5 extra bytes for artificial (3) and tapped (1) harmonics.
      const type = r.u8();
      if (gp5 && type === 2) r.skip(3);
      if (gp5 && type === 3) r.skip(1);
    }
    if (flags2 & 0x20) r.skip(2); // trill fret and speed
    note.hammer = (flags & 0x02) !== 0;
    note.palmMute = (flags2 & 0x02) !== 0;
    note.letRing = (flags & 0x08) !== 0;
    return grace;
  }

  /** A bend: type, value, then points (position 0-60, value in hundredths of a whole tone). */
  function readBend(): GpNote['bend'] {
    r.u8();
    r.i32();
    const count = r.i32();
    if (count < 0 || count > MAX_POINTS) throw new Error(`bad bend point count ${count}`);
    const points = [];
    for (let i = 0; i < count; i += 1) {
      const position = r.i32();
      points.push({ pos: position / 60, semis: r.i32() / 50 }); // 100 is a whole tone
      r.u8(); // vibrato
    }
    return normalizeBend(points);
  }

  function skipBeatEffects(): void {
    const flags = r.u8();
    const flags2 = gp4 ? r.u8() : 0;
    if (flags & 0x20) {
      r.i8(); // tap, slap or pop (GP3: 0 means a tremolo bar)
      if (!gp4) r.i32(); // GP3 tremolo bar value
    }
    if (flags2 & 0x04) readBend(); // tremolo bar, same layout as a bend
    if (flags & 0x40) r.skip(2); // stroke up and down speeds
    if (flags2 & 0x02) r.i8(); // pick stroke
  }

  /** Reads a mix table change and returns its tempo, or -1 when it does not change the tempo. */
  function readMixTable(): number {
    r.i8(); // instrument
    if (gp5) r.skip(16); // RSE instrument
    const values = [r.i8(), r.i8(), r.i8(), r.i8(), r.i8(), r.i8()]; // volume ... tremolo
    if (gp5) r.intByteSizeString(); // tempo name
    const tempo = r.i32();
    for (const value of values) if (value >= 0) r.u8(); // transition length
    if (tempo >= 0) {
      r.u8(); // transition length
      if (gp510) r.u8(); // hide tempo
    }
    if (gp4) r.u8(); // which changes apply to all tracks
    if (gp5) r.i8(); // wah
    if (gp510) {
      r.intByteSizeString(); // RSE effect
      r.intByteSizeString(); // RSE effect category
    }
    return tempo;
  }

  function skipChord(): void {
    if (gp5) {
      r.skip(107);
      return;
    }
    if (r.u8() !== 0) {
      r.skip(gp4 ? 106 : 124);
      return;
    }
    // The old chord format: a name, a first fret, and the frets when the first fret is set.
    r.intByteSizeString();
    if (r.i32() > 0) r.skip(4 * (version >= 406 ? 7 : 6));
  }
}

/**
 * GP3 and GP4 store an alternate ending as the ending's number; it covers that ending and every
 * lower one that no earlier bar of the same repeat has taken.
 */
function gp3AlternateEnding(previous: GpMasterBar[], number: number): number {
  let taken = 0;
  for (let i = previous.length - 1; i >= 0; i -= 1) {
    const bar = previous[i];
    if (bar.repeatCount > 0 && i !== previous.length - 1) break;
    taken |= bar.alternateEndings;
    if (bar.repeatStart) break;
  }
  let mask = 0;
  for (let k = 0; k < Math.min(number, 30); k += 1) if (!(taken & (1 << k))) mask |= 1 << k;
  return mask;
}
