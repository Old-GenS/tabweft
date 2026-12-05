// Reads Guitar Pro 7 and 8 files: a zip holding Content/score.gpif, an XML score. The layout is
// not published by Arobas; it was learned from real files and from open-source readers (alphaTab's
// GpifParser, TuxGuitar). This module is pure: no DOM and no audio.
//
// The score links its parts by id: master bars list one bar id per staff of every track, a bar
// lists voice ids, a voice lists beat ids, a beat lists note ids and points at a rhythm.

import { normalizeBend, type GpBar, type GpBeat, type GpMasterBar, type GpNote, type GpScore, type GpStaff, type GpTempo, type GpTrack } from './model.ts';
import { child, children, ids, parseXml, text, type XmlElement } from './xml.ts';
import { isZip, readZipEntry } from './zip.ts';

const NOTE_VALUES: Record<string, number> = {
  Whole: 3840, Half: 1920, Quarter: 960, Eighth: 480, '16th': 240, '32nd': 120, '64th': 60,
  '128th': 30, '256th': 15,
};

// The written note value: 1 whole, 2 half, 4 quarter ... 256.
const NOTE_VALUE_NUMBERS: Record<string, number> = {
  Whole: 1, Half: 2, Quarter: 4, Eighth: 8, '16th': 16, '32nd': 32, '64th': 64,
  '128th': 128, '256th': 256,
};

// A tempo's reference unit: 1 eighth, 2 quarter, 3 dotted quarter, 4 half, 5 dotted half.
const TEMPO_REFERENCE = [1, 0.5, 1, 1.5, 2, 3];

const STEPS: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

// GP6 drum notes name an Element and a Variation instead of an articulation index into the kit.
// Element names follow alphaTab's GP6 mapping; each entry is the General MIDI drum for variation
// 0, 1 and 2 (a missing variation uses 0). Where GP6 has no separate GM drum, variations share the
// element's main hit.
const GP6_DRUMS: number[][] = [
  [36, 36, 36], // kick
  [38, 37, 37], // snare, rim shot, side stick
  [56, 56, 56], // cowbell low
  [56, 56, 56], // cowbell medium
  [56, 56, 56], // cowbell high
  [43, 43, 43], // tom very low
  [45, 45, 45], // tom low
  [47, 47, 47], // tom medium
  [48, 48, 48], // tom high
  [50, 50, 50], // tom very high
  [42, 46, 46], // hi-hat closed, half open, open
  [44, 44, 44], // pedal hi-hat
  [57, 57, 57], // crash medium
  [49, 49, 49], // crash high
  [55, 55, 55], // splash
  [51, 51, 53], // ride middle, edge, bell
  [52, 52, 52], // china
];

/** GP6 names a drum kit with an Instrument ref such as d-kit; alphaTab treats those as drums. */
function isDrumInstrument(ref: string): boolean {
  return /^(d-kit|drum-?kit|drums?|percussion)(\d+)?$/i.test(ref);
}

/** Reads a .gp file (Guitar Pro 7 or 8) into a score. */
export async function readGp7(bytes: Uint8Array): Promise<GpScore> {
  if (!isZip(bytes)) throw new Error('not a Guitar Pro 7/8 file (expected a zip archive)');
  const gpif = await readZipEntry(bytes, 'Content/score.gpif');
  if (!gpif) throw new Error('not a Guitar Pro 7/8 file (no Content/score.gpif)');
  return parseGpif(new TextDecoder().decode(gpif));
}

/** A property's value element inside a `<Properties>` list, by its name attribute. */
function property(props: XmlElement | undefined, name: string): XmlElement | undefined {
  return children(props, 'Property').find((p) => p.attrs.name === name);
}

function int(value: string, fallback = 0): number {
  const n = parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
}

function float(value: string, fallback = 0): number {
  const n = parseFloat(value);
  return Number.isFinite(n) ? n : fallback;
}

/** Parses the text of a score.gpif file. */
export function parseGpif(xml: string): GpScore {
  const root = parseXml(xml);
  if (root.name !== 'GPIF') throw new Error(`not a GPIF score (root is <${root.name}>)`);
  const score = child(root, 'Score');
  const masterTrack = child(root, 'MasterTrack');

  const byId = (section: string, tag: string) => {
    const map = new Map<string, XmlElement>();
    for (const el of children(child(root, section), tag)) map.set(el.attrs.id, el);
    return map;
  };
  const bars = byId('Bars', 'Bar');
  const voices = byId('Voices', 'Voice');
  const beats = byId('Beats', 'Beat');
  const notes = byId('Notes', 'Note');
  const rhythms = byId('Rhythms', 'Rhythm');

  const tempos: GpTempo[] = [];
  for (const a of children(child(masterTrack, 'Automations'), 'Automation')) {
    if (text(a, 'Type') !== 'Tempo') continue;
    const parts = text(a, 'Value').split(/\s+/);
    const reference = parts.length > 1 ? int(parts[1], 2) : 2;
    const unit = reference >= 1 && reference <= 5 ? TEMPO_REFERENCE[reference] : 1;
    tempos.push({
      bar: int(text(a, 'Bar')),
      position: float(text(a, 'Position')),
      bpm: float(parts[0], 120) * unit,
      linear: text(a, 'Linear').toLowerCase() === 'true',
    });
  }
  tempos.sort((a, b) => a.bar - b.bar || a.position - b.position);

  // Tracks in the order the master track lists them; that is the order of the bar ids.
  const trackEls = byId('Tracks', 'Track');
  const order = ids(child(masterTrack, 'Tracks'));
  const trackList = (order.length ? order.map((id) => trackEls.get(id)) : [...trackEls.values()])
    .filter((t): t is XmlElement => t !== undefined);
  const tracks = trackList.map(readTrack);

  const masterBars: GpMasterBar[] = [];
  const barIdsPerMaster: string[][] = [];
  for (const mb of children(child(root, 'MasterBars'), 'MasterBar')) {
    const [num, den] = text(mb, 'Time').split('/').map((x) => int(x, 4));
    const repeat = child(mb, 'Repeat');
    let alternateEndings = 0;
    for (const e of ids(child(mb, 'AlternateEndings'))) {
      const k = int(e);
      if (k >= 1 && k <= 30) alternateEndings |= 1 << (k - 1);
    }
    const section = child(mb, 'Section');
    const key = child(mb, 'Key');
    masterBars.push({
      num: num || 4,
      den: den || 4,
      repeatStart: repeat?.attrs.start?.toLowerCase() === 'true',
      repeatCount: repeat?.attrs.end?.toLowerCase() === 'true' ? Math.max(2, int(repeat.attrs.count ?? '2', 2)) : 0,
      alternateEndings,
      section: [text(section, 'Letter'), text(section, 'Text')].filter(Boolean).join(' '),
      accidentals: int(text(key, 'AccidentalCount')),
      minor: text(key, 'Mode').toLowerCase() === 'minor',
    });
    barIdsPerMaster.push(ids(child(mb, 'Bars')));
  }

  // Fill every staff with one bar per master bar, walking the bar ids staff by staff.
  for (const [m, barIds] of barIdsPerMaster.entries()) {
    let k = 0;
    for (const [t, track] of tracks.entries()) {
      for (const staff of track.staves) {
        const barEl = bars.get(barIds[k] ?? '-1');
        k += 1;
        staff.bars.push(barEl ? readBar(barEl, trackList[t], track, staff, m) : { voices: [] });
      }
    }
  }

  return {
    title: text(score, 'Title'),
    artist: text(score, 'Artist'),
    album: text(score, 'Album'),
    music: text(score, 'Music') || text(score, 'WordsAndMusic'),
    tempos,
    anacrusis: child(masterTrack, 'Anacrusis') !== undefined,
    masterBars,
    tracks,
  };

  function readBar(barEl: XmlElement, trackEl: XmlElement, track: GpTrack, staff: GpStaff, m: number): GpBar {
    // A simile mark repeats the previous bar (Simple) or the bar two back (the double kind).
    const simile = text(barEl, 'SimileMark');
    if (simile === 'Simple' && m >= 1) return staff.bars[m - 1];
    if ((simile === 'FirstOfDouble' || simile === 'SecondOfDouble') && m >= 2) return staff.bars[m - 2];
    const out: GpBar = { voices: [] };
    for (const voiceId of ids(child(barEl, 'Voices'))) {
      const voice = voices.get(voiceId);
      if (!voice) continue;
      const list: GpBeat[] = [];
      for (const beatId of ids(child(voice, 'Beats'))) {
        const beat = beats.get(beatId);
        if (beat) list.push(readBeat(beat, trackEl, track, staff));
      }
      if (list.length) out.voices.push(list);
    }
    return out;
  }

  function readBeat(beat: XmlElement, trackEl: XmlElement, track: GpTrack, staff: GpStaff): GpBeat {
    const rhythm = rhythms.get(child(beat, 'Rhythm')?.attrs.ref ?? '');
    const value = NOTE_VALUE_NUMBERS[text(rhythm, 'NoteValue')] ?? 4;
    let ticks = NOTE_VALUES[text(rhythm, 'NoteValue')] ?? 960;
    const dots = int(child(rhythm, 'AugmentationDot')?.attrs.count ?? '0');
    if (dots === 1) ticks *= 1.5;
    else if (dots >= 2) ticks *= 1.75;
    const tupletEl = child(rhythm, 'PrimaryTuplet');
    let tuplet: GpBeat['rhythm']['tuplet'] = null;
    if (tupletEl) {
      const num = int(tupletEl.attrs.num ?? '1', 1);
      const den = int(tupletEl.attrs.den ?? '1', 1);
      if (num > 0 && den > 0) {
        ticks = (ticks * den) / num;
        if (num !== 1 || den !== 1) tuplet = { num, den };
      }
    }
    const noteList: GpNote[] = [];
    for (const noteId of ids(child(beat, 'Notes'))) {
      const note = notes.get(noteId);
      const read = note ? readNote(note, trackEl, track, staff) : null;
      if (read) noteList.push(read);
    }
    const grace = child(beat, 'GraceNotes');
    return {
      ticks,
      rhythm: { value, dots, tuplet },
      grace: grace !== undefined,
      graceOnBeat: grace !== undefined && text(beat, 'GraceNotes') === 'OnBeat',
      dynamic: text(beat, 'Dynamic') || 'MF',
      notes: noteList,
    };
  }

  function readNote(note: XmlElement, trackEl: XmlElement, track: GpTrack, staff: GpStaff): GpNote | null {
    const props = child(note, 'Properties');
    const midi = notePitch(note, props, trackEl, track, staff);
    if (midi === null) return null;
    // Keep the written string and fret for the tab view. Drums and notes without a string in the
    // staff's tuning have none.
    const stringProp = property(props, 'String');
    const fretProp = property(props, 'Fret');
    let string: number | null = null;
    let fret: number | null = null;
    if (!track.drums && staff.tuning && stringProp && fretProp) {
      const index = int(text(stringProp, 'String'), -1);
      if (index >= 0 && index < staff.tuning.length) {
        string = index;
        fret = int(text(fretProp, 'Fret'));
      }
    }
    const tie = child(note, 'Tie');
    const enabled = (name: string) => child(property(props, name), 'Enable') !== undefined;
    const value = (name: string) => {
      const p = property(props, name);
      return p ? float(text(p, 'Float')) : null;
    };
    let bend: GpNote['bend'] = null;
    if (property(props, 'Bended')) {
      // GPIF bend values are in hundredths of a whole tone: 100 is a full bend, two semitones.
      // Offsets are percentages of the note; a missing offset keeps the value at its usual place.
      const semis = (v: number | null) => (v === null ? 0 : v / 50);
      const pos = (name: string, fallback: number) => {
        const offset = value(name);
        return (offset === null ? fallback : offset) / 100;
      };
      const points = [{ pos: pos('BendOriginOffset', 0), semis: semis(value('BendOriginValue')) }];
      const middle = value('BendMiddleValue');
      if (middle !== null) {
        const first = value('BendMiddleOffset1');
        const second = value('BendMiddleOffset2');
        if (first === null && second === null) {
          points.push({ pos: 0.5, semis: semis(middle) });
        } else {
          if (first !== null) points.push({ pos: first / 100, semis: semis(middle) });
          if (second !== null) points.push({ pos: second / 100, semis: semis(middle) });
        }
      }
      points.push({ pos: pos('BendDestinationOffset', 100), semis: semis(value('BendDestinationValue')) });
      bend = normalizeBend(points);
    }
    const accent = int(text(note, 'Accent'));
    return {
      midi,
      string,
      fret,
      tieOrigin: tie?.attrs.origin?.toLowerCase() === 'true',
      tieDestination: tie?.attrs.destination?.toLowerCase() === 'true',
      bend,
      slide: int(text(property(props, 'Slide'), 'Flags')),
      hammer: enabled('HopoOrigin'),
      dead: enabled('Muted'),
      palmMute: enabled('PalmMuted'),
      ghost: text(note, 'AntiAccent').toLowerCase() === 'normal',
      // Accent flags: 1 staccato, 4 heavy accent, 8 accent, 16 tenuto.
      accent: (accent & 0x0c) !== 0,
      letRing: child(note, 'LetRing') !== undefined,
    };
  }

  function notePitch(note: XmlElement, props: XmlElement | undefined, trackEl: XmlElement, track: GpTrack, staff: GpStaff): number | null {
    if (track.drums) {
      // A GP7 drum note points at an articulation of the drum kit; its output MIDI number is the
      // drum. GP6 instead gives each note an Element and Variation, which the table maps.
      const index = int(text(note, 'InstrumentArticulation'), -1);
      const articulations = children(child(trackEl, 'InstrumentSet', ), 'Elements')
        .flatMap((els) => children(els, 'Element'))
        .flatMap((el) => children(child(el, 'Articulations'), 'Articulation'));
      const art = articulations[index];
      if (art) {
        const midi = int(text(art, 'OutputMidiNumber'), -1);
        if (midi >= 0) return midi;
      }
      const element = int(text(property(props, 'Element'), 'Element'), -1);
      const variation = int(text(property(props, 'Variation'), 'Variation'), -1);
      const row = element >= 0 ? GP6_DRUMS[element] : undefined;
      if (row) return row[variation >= 0 && variation < row.length ? variation : 0];
      const midi = property(props, 'Midi');
      return midi ? int(text(midi, 'Number'), -1) : null;
    }
    const fret = property(props, 'Fret');
    const string = property(props, 'String');
    if (fret && string && staff.tuning) {
      const open = staff.tuning[int(text(string, 'String'))];
      if (open !== undefined) return open + staff.capo + int(text(fret, 'Fret'));
    }
    const midi = property(props, 'Midi');
    if (midi) return int(text(midi, 'Number'));
    const concert = child(property(props, 'ConcertPitch'), 'Pitch');
    if (concert) {
      const step = STEPS[text(concert, 'Step')];
      if (step === undefined) return null;
      const acc = text(concert, 'Accidental');
      const shift = acc === '#' ? 1 : acc === 'b' ? -1 : acc === 'x' ? 2 : acc === 'bb' ? -2 : 0;
      // GPIF octaves run one above scientific pitch: its C4 is MIDI 48.
      return int(text(concert, 'Octave')) * 12 + step + shift;
    }
    const tone = property(props, 'Tone');
    const octave = property(props, 'Octave');
    if (tone && octave) return int(text(octave, 'Number')) * 12 + int(text(tone, 'Step'));
    return null;
  }
}

function readTrack(el: XmlElement): GpTrack {
  const set = child(el, 'InstrumentSet');
  const type = text(set, 'Type');
  const program = (() => {
    const sound = child(child(el, 'Sounds'), 'Sound');
    const p = text(sound, 'MIDI', 'Program') || text(el, 'GeneralMidi', 'Program');
    return p === '' ? null : int(p);
  })();
  // GP7 keeps the channel in MidiConnection; GP6 keeps it in GeneralMidi. Both may mark percussion.
  const channel = int(
    text(el, 'MidiConnection', 'PrimaryChannel') || text(el, 'GeneralMidi', 'PrimaryChannel'),
    -1,
  );
  const generalMidi = child(el, 'GeneralMidi');
  const instrumentRef = child(el, 'Instrument')?.attrs.ref ?? '';
  const drums = type === 'drumKit'
    || channel === 9
    || generalMidi?.attrs.table === 'Percussion'
    || isDrumInstrument(instrumentRef);
  // GP7 keeps tuning and capo on each staff; GP6-style files keep them on the track.
  const staffEls = children(child(el, 'Staves'), 'Staff');
  const propsList = staffEls.length ? staffEls.map((s) => child(s, 'Properties')) : [child(el, 'Properties')];
  const staves: GpStaff[] = propsList.map((props) => {
    const pitches = text(property(props, 'Tuning'), 'Pitches');
    const tuning = drums || !pitches ? null : pitches.split(/\s+/).map((p) => int(p));
    return { tuning, capo: int(text(property(props, 'CapoFret'), 'Fret')), bars: [] };
  });
  return { name: text(el, 'Name') || text(el, 'ShortName'), type, program, drums, staves };
}
