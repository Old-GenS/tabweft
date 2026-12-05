// Converts an imported Guitar Pro score into Toneweft song text. Toneweft parses that text and
// plays it, so the song format is the one boundary between the importer and the engine: a
// conversion can be read, checked with Toneweft's tools and saved as a .song file.
//
// What maps over: every track, staff and voice (each its own Toneweft track), notes and chords,
// rests, dotted notes and any tuplet (snapped to a 20-tick grid), ties, dynamics and accents as
// velocity, palm mutes and dead notes as staccato, bends and legato/shift slides as Toneweft
// bends (glides), repeats and alternate endings (unrolled), simile marks, a pickup bar, tempo and
// time-signature changes, drums by General MIDI number, grace notes (before or on their main beat,
// with a hammer or slide joining them), let-ring notes (as Toneweft rings), and bars longer than
// their time signature (played as extra bars of the same length). Vibrato, harmonics, tremolo
// picking and lyrics are not played.

import { INSTRUMENTS, midiName, PATCH_LOUDNESS, ROLE_RANGES, type PitchedRole, type Role, type StyleId } from 'toneweft';
import type { GpBeat, GpNote, GpScore, GpTrack } from '../gp/model.ts';
import { bendSpans, type BendSpan } from './bends.ts';
import { DURATIONS, MIN_TICKS, snap, spell } from './durations.ts';
import { drumName, isBassTrack, patchFor, soundChoicesFor } from './instruments.ts';
import { playOrder } from './repeats.ts';

export interface ConvertOptions {
  /** Toneweft style written into the song header; the player can switch styles later. */
  style?: StyleId;
  /** Tempo multiplier, e.g. 0.75 for practice at three-quarter speed. */
  speed?: number;
  /** Ids of output tracks to write at volume 0. */
  muted?: ReadonlySet<string>;
  /** Used as the title when the file has none. */
  fileName?: string;
  /** Track id -> bank instrument id from that track's Sound menu. */
  patches?: ReadonlyMap<string, string>;
  /** Track id -> a 0..1 multiplier on the track's loudness-matched default volume. */
  volumes?: ReadonlyMap<string, number>;
}

export interface TrackInfo {
  id: string;
  /** The Guitar Pro track's name, with staff or voice when a track was split. */
  name: string;
  patch: string;
  role: Role;
  notes: number;
  /** The bank instrument ids this track's Sound menu offers; empty means no menu. */
  sounds: string[];
  /** The track's gain before the page's volume slider, matched to its role's loudness (up to 4). */
  defaultVol: number;
}

/** Reference loudness of a lead part at the track level, before the master volume. */
const TARGET_LUFS = -27;
/** The most a track's gain can be: Toneweft's `vol.<style>=` goes up to 4 (+12 dB). */
const MAX_GAIN = 4;
/** How far each role sits under the lead's reference loudness. */
const ROLE_OFFSET: Record<Role, number> = {
  lead: 0, lead2: -4, counter: -4, pad: -4, chords: -2, bass: -5, arp: -4, drums: 0,
};

/**
 * The gain that brings a patch to its role's target, or the old default when it is unmeasured.
 * Above 1 it is written as `vol.<style>=`, since `vol=` stops at 1.
 */
function defaultVolume(patch: string, role: Role): number {
  const loudness = PATCH_LOUDNESS[patch];
  if (loudness === undefined) return role === 'drums' ? 0.7 : role === 'bass' ? 0.6 : 0.8;
  const target = TARGET_LUFS + ROLE_OFFSET[role];
  return Math.round(clamp(10 ** ((target - loudness) / 20), 0.05, MAX_GAIN) * 100) / 100;
}

export interface Conversion {
  text: string;
  tracks: TrackInfo[];
  /** For each written bar, the 1-based Guitar Pro bar it plays (repeats write a bar again). */
  barSource: number[];
  /** For each written bar, where it sits in a written bar split into several played bars. */
  barSpan: { part: number; parts: number }[];
  /** Section names by written bar (1-based), where a section starts. */
  sections: Map<number, string>;
  warnings: string[];
}

interface Event {
  start: number;
  rest: boolean;
  pitches: number[];
  /** One string per pitch, aligned with `pitches`; null for drums and notes without a string. */
  strings: (number | null)[];
  /** Per pitch: the note lets ring. */
  rings: boolean[];
  velocity: number;
  staccato: boolean;
  tieFrom: boolean;
  tieNext: boolean;
  /** One bend curve per voice, in the same order as the sorted `pitches`; null for no bend. */
  bends: (GpNote['bend'] | null)[];
  slide: boolean;
  glideNext: boolean;
}

const DYNAMICS: Record<string, number> = { PPP: 40, PP: 52, P: 64, MP: 76, MF: 88, F: 100, FF: 112, FFF: 124 };

const MAJOR_KEYS = ['Cb', 'Gb', 'Db', 'Ab', 'Eb', 'Bb', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#'];
const MINOR_KEYS = ['Ab', 'Eb', 'Bb', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#', 'G#', 'D#', 'A#'];

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

function slug(name: string): string {
  return name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

/** A track id that is also a valid Toneweft layer name: lowercase, and starting with a letter. */
function trackId(name: string): string {
  const id = slug(name) || 'track';
  return /^[a-z]/.test(id) ? id : `track-${id}`;
}

/** How many octaves a bank patch sounds away from the written note (a plucked string at -1). */
function patchOctave(patch: string): number {
  const p = INSTRUMENTS[patch] as { kind?: string; string?: { octave?: number } } | undefined;
  return p && p.kind === 'synth' ? (p.string?.octave ?? 0) : 0;
}

function barTicks(num: number, den: number): number {
  return (num * 3840) / den;
}

function emptyEvent(start = 0): Event {
  return {
    start, rest: true, pitches: [], strings: [], rings: [], velocity: 100, staccato: false,
    tieFrom: false, tieNext: false, bends: [], slide: false, glideNext: false,
  };
}

function copyEvent(event: Event): Event {
  return {
    ...event,
    pitches: [...event.pitches],
    strings: [...event.strings],
    rings: [...event.rings],
    bends: [...event.bends],
  };
}

export function convert(score: GpScore, options: ConvertOptions = {}): Conversion {
  const style = options.style ?? 'studio';
  const speed = options.speed ?? 1;
  const warnings: string[] = [];
  const order = playOrder(score.masterBars);
  if (order.length === 0) throw new Error('the score has no bars');

  // A pickup is as long as the longest voice in the first bar, when that is shorter than the bar
  // and a single Toneweft duration can spell it.
  const first = score.masterBars[order[0]];
  let pickup: string | null = null;
  let pickupTicks = 0;
  if (score.anacrusis) {
    let longest = 0;
    for (const t of score.tracks) for (const s of t.staves) for (const v of s.bars[order[0]]?.voices ?? []) {
      longest = Math.max(longest, v.filter((b) => !b.grace).reduce((sum, b) => sum + b.ticks, 0));
    }
    const ticks = snap(longest);
    if (ticks > 0 && ticks < barTicks(first.num, first.den) && DURATIONS.has(ticks)) {
      pickup = DURATIONS.get(ticks)!;
      pickupTicks = ticks;
    } else {
      warnings.push('The pickup bar could not be spelled, so it plays as a full bar.');
    }
  }
  // The written tempo at a master bar, after the speed multiplier.
  const tempoAt = (m: number) => {
    let bpm = score.tempos[0]?.bpm ?? 120;
    for (const t of score.tempos) if (t.bar <= m) bpm = t.bpm;
    return Math.round(clamp(bpm * speed, 20, 400) * 100) / 100;
  };

  // Each staff of each track, and each voice used in it, becomes one output lane.
  interface Lane { track: GpTrack; staff: number; voice: number; name: string; }
  const lanes: Lane[] = [];
  for (const track of score.tracks) {
    track.staves.forEach((staff, s) => {
      // Only voices with notes become lanes; a voice of rests alone is left out.
      const voices = Math.max(0, ...staff.bars.map((bar) => bar.voices.length));
      const sounding: number[] = [];
      for (let v = 0; v < voices; v += 1) {
        if (staff.bars.some((bar) => bar.voices[v]?.some((beat) => beat.notes.length > 0))) sounding.push(v);
      }
      for (const v of sounding) {
        const parts = [track.name || 'Track'];
        if (track.staves.length > 1) parts.push(`staff ${s + 1}`);
        if (sounding.length > 1) parts.push(`voice ${v + 1}`);
        lanes.push({ track, staff: s, voice: v, name: parts.join(' ') });
      }
    });
  }

  // A bar longer than its time signature plays as several bars of the same time signature, one
  // after another. Its written notes are the longest non-grace voice of any lane.
  const neededAt = new Map<number, number>();
  for (const m of new Set(order)) {
    let longest = 0;
    for (const lane of lanes) {
      const beats = lane.track.staves[lane.staff].bars[m]?.voices[lane.voice] ?? [];
      longest = Math.max(longest, beats.filter((beat) => !beat.grace)
        .reduce((sum, beat) => sum + beat.ticks, 0));
    }
    neededAt.set(m, snap(longest));
  }
  interface PlayedBar {
    master: number;
    part: number;
    parts: number;
    length: number;
    /** The lane-independent length the written bar needs, snapped to the grid. */
    needed: number;
  }
  const played: PlayedBar[] = [];
  let overflowParts = 0;
  order.forEach((m, b) => {
    const length = b === 0 && pickup ? pickupTicks : barTicks(score.masterBars[m].num, score.masterBars[m].den);
    const needed = neededAt.get(m) ?? 0;
    // A pickup is never split: it is short by design, not overfull.
    const pickupBar = b === 0 && score.anacrusis;
    const parts = pickupBar ? 1
      : needed >= length + MIN_TICKS ? Math.ceil(needed / length) : 1;
    if (parts > 1) overflowParts ||= parts;
    for (let part = 0; part < parts; part += 1) {
      played.push({ master: m, part, parts, length, needed });
    }
  });
  const lengths = played.map((bar) => bar.length);
  const barSource = played.map((bar) => bar.master + 1);
  const barSpan = played.map((bar) => ({ part: bar.part, parts: bar.parts }));

  let graceSkipped = 0;
  let drumsDropped = 0;
  let folded = 0;
  const usedIds = new Set<string>();
  const trackInfos: TrackInfo[] = [];
  const trackTexts: string[] = [];
  let leadTaken = false;

  for (const lane of lanes) {
    const staff = lane.track.staves[lane.staff];
    const drums = lane.track.drums;
    // The id (and its layer) comes from the lane's name alone, never from the chosen sound or
    // volume, so it stays the same as the user changes them.
    const baseId = trackId(lane.name);
    let id = baseId;
    for (let k = 2; usedIds.has(id); k += 1) id = `${baseId}-${k}`;
    const defaultPatch = patchFor(lane.track);
    const sounds = soundChoicesFor(lane.track);
    const wanted = options.patches?.get(id);
    const patch = wanted !== undefined && sounds.includes(wanted) ? wanted : defaultPatch;
    const shift = -12 * patchOctave(patch);

    // A written bar's events, with starts in exact (unsnapped) ticks and grace notes placed
    // around their main beat.
    const makeEvent = (beat: GpBeat, start: number): Event => {
      const event = emptyEvent(start);
      if (!beat.notes.length) return event;
      let entries: { pitch: number; bend: GpNote['bend'] | null; string: number | null; ring: boolean }[];
      if (drums) {
        const mapped = beat.notes.map((note) => (drumName(note.midi) ? note.midi : null));
        drumsDropped += mapped.filter((pitch) => pitch === null).length;
        entries = mapped
          .filter((pitch): pitch is number => pitch !== null)
          .map((pitch) => ({ pitch, bend: null, string: null, ring: false }));
      } else {
        entries = beat.notes.map((note) => ({
          pitch: note.midi + shift, bend: note.bend, string: note.string, ring: note.letRing,
        }));
      }
      if (!entries.length) return event;
      // Sort voices low to high. A fold or a unison that lands two voices on one pitch keeps
      // the first note's bend and drops the others' silently.
      entries = [...entries].sort((a, b) => a.pitch - b.pitch);
      const voices: typeof entries = [];
      for (const entry of entries) {
        if (voices.length && voices[voices.length - 1].pitch === entry.pitch) continue;
        voices.push(entry);
      }
      const n0 = beat.notes[0];
      let velocity = DYNAMICS[beat.dynamic] ?? 88;
      if (beat.notes.some((note) => note.accent)) velocity += 15;
      if (beat.notes.every((note) => note.ghost)) velocity -= 30;
      if (beat.notes.every((note) => note.dead)) velocity -= 20;
      Object.assign(event, {
        rest: false,
        pitches: voices.map((voice) => voice.pitch),
        strings: voices.map((voice) => voice.string),
        rings: voices.map((voice) => voice.ring),
        velocity: clamp(Math.round(velocity), 1, 127),
        staccato: beat.notes.some((note) => note.palmMute || note.dead),
        tieFrom: !drums && beat.notes.every((note) => note.tieDestination),
        bends: voices.map((voice) => voice.bend),
        slide: !drums && beat.notes.length === 1 && (n0.slide & 3) !== 0,
      });
      return event;
    };

    const laneNeededAt = new Map<number, number>();
    const laneNeeded = (master: number): number => {
      if (!laneNeededAt.has(master)) {
        const beats = staff.bars[master]?.voices[lane.voice] ?? [];
        laneNeededAt.set(master, snap(beats.filter((beat) => !beat.grace)
          .reduce((sum, beat) => sum + beat.ticks, 0)));
      }
      return laneNeededAt.get(master)!;
    };

    const rawCache = new Map<number, Event[]>();
    const rawFor = (master: number): Event[] => {
      const cached = rawCache.get(master);
      if (cached) return cached;
      const beats: GpBeat[] = staff.bars[master]?.voices[lane.voice] ?? [];
      const events: Event[] = [];
      let pos = 0;
      let pending: GpBeat[] = [];
      for (const beat of beats) {
        if (beat.grace) {
          if (beat.notes.length) pending.push(beat);
          continue;
        }
        const event = makeEvent(beat, pos);
        if (pending.length) {
          // A grace before a tie destination has no attack of its own to ornament.
          if (event.tieFrom) {
            graceSkipped += pending.length;
          } else {
            const items = pending.map((graceBeat) => ({
              beat: graceBeat,
              ticks: snap(clamp(3840 / Math.max(1, graceBeat.rhythm.value), MIN_TICKS, 120)),
            }));
            const previous = events[events.length - 1];
            const previousLength = previous ? pos - previous.start : 0;
            const wantsBefore = !pending.some((graceBeat) => graceBeat.graceOnBeat);
            let before = wantsBefore && previous !== undefined && previousLength >= MIN_TICKS;
            let kept = items;
            if (before) {
              kept = items
                .map((item) => ({ ...item, ticks: Math.min(item.ticks, Math.floor(previousLength / 2)) }))
                .filter((item) => item.ticks >= MIN_TICKS);
              const total = kept.reduce((sum, item) => sum + item.ticks, 0);
              if (!kept.length || total + MIN_TICKS > previousLength) before = false;
            }
            if (!before) {
              kept = items
                .map((item) => ({ ...item, ticks: Math.min(item.ticks, Math.floor(beat.ticks / 2)) }))
                .filter((item) => item.ticks >= MIN_TICKS);
              while (kept.length
                && kept.reduce((sum, item) => sum + item.ticks, 0) + MIN_TICKS > beat.ticks) {
                kept.pop();
              }
            }
            graceSkipped += pending.length - kept.length;
            const total = kept.reduce((sum, item) => sum + item.ticks, 0);
            let at = before ? pos - total : pos;
            const placed: { event: Event; beat: GpBeat }[] = [];
            for (const item of kept) {
              const grace = makeEvent(item.beat, at);
              grace.velocity = clamp(
                Math.round((DYNAMICS[item.beat.dynamic] ?? event.velocity) - 10), 1, 127,
              );
              placed.push({ event: grace, beat: item.beat });
              events.push(grace);
              at += item.ticks;
            }
            if (!before) event.start = pos + total;
            // The last grace can join its main note with a slide or hammer mark.
            const chain = [...placed, { event, beat }];
            for (let i = 0; i + 1 < chain.length; i += 1) {
              const from = chain[i];
              const to = chain[i + 1].event;
              const note = from.beat.notes[0];
              if (from.beat.notes.length === 1 && to.pitches.length === 1 && note
                && (note.hammer || (note.slide & 2) !== 0)) from.event.glideNext = true;
            }
          }
          pending = [];
        }
        events.push(event);
        pos += beat.ticks;
      }
      graceSkipped += pending.length;
      rawCache.set(master, events);
      return events;
    };

    interface PartLayout {
      events: Event[];
      durations: number[];
    }
    const normalPart = (raw: Event[], length: number): PartLayout => {
      const kept: Event[] = [];
      let last = -MIN_TICKS;
      for (const source of raw) {
        const event = copyEvent(source);
        const start = Math.max(snap(event.start), last + MIN_TICKS);
        if (start > length - MIN_TICKS) break;
        event.start = start;
        kept.push(event);
        last = start;
      }
      if (kept.length === 0 || kept[0].start > 0) kept.unshift(emptyEvent());
      const durations = kept.map((event, i) =>
        (i + 1 < kept.length ? kept[i + 1].start : length) - event.start);
      // A last event shorter than the minimum joins the one before it.
      while (durations.length > 1 && durations[durations.length - 1] < MIN_TICKS) {
        durations[durations.length - 2] += durations.pop()!;
        kept.pop();
      }
      return { events: kept, durations };
    };

    const overfullParts = (raw: Event[], length: number, parts: number, needed: number): PartLayout[] => {
      const snapped: Event[] = [];
      let last = -MIN_TICKS;
      for (const source of raw) {
        const event = copyEvent(source);
        const start = Math.max(snap(event.start), last + MIN_TICKS);
        event.start = start;
        snapped.push(event);
        last = start;
      }
      const lists: Event[][] = Array.from({ length: parts }, () => []);
      for (let i = 0; i < snapped.length; i += 1) {
        const event = snapped[i];
        const end = i + 1 < snapped.length
          ? snapped[i + 1].start
          : Math.max(needed, event.start + MIN_TICKS);
        const part = Math.min(parts - 1, Math.floor(event.start / length));
        const boundary = (part + 1) * length;
        const piece = copyEvent(event);
        piece.start = event.start - part * length;
        if (end > boundary) {
          if (drums) {
            // A drum hit is cut at the boundary; the next part starts with a rest.
            piece.tieNext = false;
          } else {
            piece.tieNext = true;
            if (part + 1 < parts) {
              const destination = copyEvent(event);
              destination.start = 0;
              destination.tieFrom = true;
              destination.tieNext = false;
              destination.staccato = false;
              destination.bends = event.bends.map(() => null);
              destination.rings = event.rings.map(() => false);
              destination.slide = false;
              destination.glideNext = false;
              lists[part + 1].push(destination);
            }
          }
        }
        lists[part].push(piece);
      }
      return lists.map((list) => {
        list.sort((a, b) => a.start - b.start);
        if (list.length === 0 || list[0].start > 0) list.unshift(emptyEvent());
        const durations = list.map((event, i) =>
          (i + 1 < list.length ? list[i + 1].start : length) - event.start);
        while (durations.length > 1 && durations[durations.length - 1] < MIN_TICKS) {
          durations[durations.length - 2] += durations.pop()!;
          list.pop();
        }
        return { events: list, durations };
      });
    };

    const bars: Event[][] = [];
    const durations: number[][] = [];
    const written: number[] = [];
    for (let b = 0; b < played.length;) {
      const bar = played[b];
      if (bar.parts === 1) {
        const layout = normalPart(rawFor(bar.master), bar.length);
        bars.push(layout.events);
        durations.push(layout.durations);
        written.push(laneNeeded(bar.master));
        b += 1;
      } else {
        const layouts = overfullParts(rawFor(bar.master), bar.length, bar.parts, laneNeeded(bar.master));
        for (let part = 0; part < bar.parts; part += 1) {
          bars.push(layouts[part].events);
          durations.push(layouts[part].durations);
          written.push(Math.max(0, laneNeeded(bar.master) - part * bar.length));
        }
        b += bar.parts;
      }
    }
    // A voice that ends before the bar line: give the last note its written length and rest after.
    bars.forEach((events, b) => {
      const writtenHere = written[b];
      const last = events.length - 1;
      const lastEnd = events[last].start + durations[b][last];
      if (!events[last].rest && writtenHere > events[last].start + MIN_TICKS - 1
        && lastEnd - writtenHere >= MIN_TICKS) {
        durations[b][last] = writtenHere - events[last].start;
        events.push(emptyEvent(writtenHere));
        durations[b].push(lastEnd - writtenHere);
      }
    });

    const flat = bars.flat();
    const flatDurations = durations.flat();
    if (flat.every((e) => e.rest)) continue;

    // Role and range: the bass plays as bass, the first melodic part that fits the lead range as
    // lead, the rest as chords (or arp when they run higher).
    let role: Role;
    if (drums) role = 'drums';
    else {
      // The role comes from the written register, before the chosen sound's octave shift, so
      // switching a track's sound never changes its role or volume target.
      const all = flat.flatMap((e) => e.pitches.map((pitch) => pitch - shift));
      const lo = Math.min(...all);
      const hi = Math.max(...all);
      if (isBassTrack(lane.track)) role = 'bass';
      else if (!leadTaken && lo >= ROLE_RANGES.lead[0] && hi <= ROLE_RANGES.lead[1]) {
        role = 'lead';
        leadTaken = true;
      } else if (hi <= ROLE_RANGES.chords[1]) role = 'chords';
      else role = 'arp';
      const [rlo, rhi] = ROLE_RANGES[role as PitchedRole];
      flat.forEach((e, index) => {
        if (e.rest) return;
        const foldedVoices: {
          pitch: number; bend: GpNote['bend'] | null; string: number | null; ring: boolean;
        }[] = [];
        e.pitches.forEach((pitch, voice) => {
          let q = pitch;
          while (q < rlo) q += 12;
          while (q > rhi) q -= 12;
          if (q !== pitch) folded += 1;
          if (foldedVoices.some((candidate) => candidate.pitch === q)) return;
          foldedVoices.push({
            pitch: q, bend: e.bends[voice], string: e.strings[voice], ring: e.rings[voice],
          });
        });
        foldedVoices.sort((a, b) => a.pitch - b.pitch);
        e.pitches = foldedVoices.map((voice) => voice.pitch);
        e.bends = foldedVoices.map((voice) => voice.bend);
        e.strings = foldedVoices.map((voice) => voice.string);
        e.rings = foldedVoices.map((voice) => voice.ring);
        // A bend that leaves the role's range is dropped, but its note still plays.
        e.bends = e.bends.map((bend, voice) => {
          if (!bend) return null;
          const { start, spans } = bendSpans([bend.points], flatDurations[index]);
          const values = [start[0], ...spans.map((span) => span.semis[0])];
          const top = e.pitches[voice] + Math.max(...values);
          const bottom = e.pitches[voice] + Math.min(...values);
          return top > rhi || bottom < rlo ? null : bend;
        });
      });
    }

    // Ties join a note to the one before it when it repeats the same pitches; slides glide into
    // the next note in the same bar when both are single notes.
    for (let i = 1; i < flat.length; i += 1) {
      const e = flat[i];
      const prev = flat[i - 1];
      if (e.tieFrom && !prev.rest && prev.pitches.join() === e.pitches.join()) prev.tieNext = true;
    }
    for (const events of bars) {
      for (let i = 0; i + 1 < events.length; i += 1) {
        const e = events[i];
        const next = events[i + 1];
        if (e.slide && !e.tieNext && !e.bends.some((bend) => bend !== null) && !next.rest && e.pitches.length === 1 && next.pitches.length === 1
          && next.pitches[0] !== e.pitches[0]) e.glideNext = true;
      }
    }

    interface Chain {
      start: number[];
      spans: BendSpan[];
    }
    const chainByEvent = new Map<Event, Chain | null>();
    const flatIndex = new Map<Event, number>();
    const hasCents = (values: number[]) =>
      values.some((value) => Math.abs(value - Math.round(value)) > 1e-9);
    for (let i = 0; i < flat.length; i += 1) {
      const e = flat[i];
      const d = flatDurations[i];
      flatIndex.set(e, i);
      if (e.rest || drums) {
        chainByEvent.set(e, null);
        continue;
      }
      const tied = e.tieFrom && i > 0 && flat[i - 1].tieNext;
      const anyBend = e.bends.some((bend) => bend !== null);
      let chain: Chain;
      if (tied && !anyBend) {
        // A tie destination with no bend keeps the values its origin ended on.
        const prev = chainByEvent.get(flat[i - 1]);
        const held = prev?.spans.at(-1)?.semis ?? e.pitches.map(() => 0);
        chain = { start: held.slice(), spans: [{ ticks: d, semis: held.slice(), glide: false }] };
      } else {
        const result = bendSpans(e.bends.map((bend) => (bend ? bend.points : null)), d);
        chain = { start: result.start, spans: result.spans };
        // Cents are not allowed on a note's first token, so a note that starts bent by a
        // fraction of a semitone starts at the nearest whole tone and steps to its exact value.
        if (!tied && anyBend && hasCents(chain.start) && chain.spans[0].ticks >= 2 * MIN_TICKS) {
          const first = chain.spans[0];
          chain = {
            start: chain.start,
            spans: [
              { ticks: MIN_TICKS, semis: chain.start.map((value) => Math.round(value)), glide: false },
              { ticks: first.ticks - MIN_TICKS, semis: chain.start.slice(), glide: false },
              ...chain.spans.slice(1),
            ],
          };
        }
      }
      chainByEvent.set(e, chain);
    }

    // Where each event starts, for a let-ring note's reach to the next attack on its string.
    const startOf = new Map<Event, number>();
    let songTick = 0;
    for (let i = 0; i < flat.length; i += 1) {
      startOf.set(flat[i], songTick);
      songTick += flatDurations[i];
    }
    const ringEnds = new Map<Event, number>();
    for (let i = 0; i < flat.length; i += 1) {
      const e = flat[i];
      if (e.rest || drums || e.staccato || !e.rings.some((ring) => ring)) continue;
      const strings = new Set<number>();
      let pitchMatch = false;
      e.rings.forEach((ring, voice) => {
        if (!ring) return;
        if (e.strings[voice] !== null) strings.add(e.strings[voice]!);
        else pitchMatch = true;
      });
      let next: number | null = null;
      for (let j = i + 1; j < flat.length; j += 1) {
        const other = flat[j];
        // A tie or bend continuation is the same note still sounding, not a new attack.
        if (other.rest || other.tieFrom) continue;
        let plays = other.strings.some((string) => string !== null && strings.has(string));
        if (!plays && pitchMatch) {
          plays = e.rings.some((ring, voice) => {
            if (!ring || e.strings[voice] !== null) return false;
            const pitch = e.pitches[voice];
            return other.pitches.some((candidate, otherVoice) =>
              candidate === pitch && other.strings[otherVoice] === null);
          });
        }
        if (plays) {
          next = j;
          break;
        }
      }
      const start = startOf.get(e)!;
      const distance = next === null ? songTick - start : startOf.get(flat[next])! - start;
      const ring = Math.min(
        Math.max(distance, flatDurations[i]), 3840, Math.max(0, songTick - start),
      );
      ringEnds.set(e, start + ring);
    }

    usedIds.add(id);

    let velocity = 100;
    const name = (pitches: number[]) => {
      const names = drums ? pitches.map((p) => drumName(p)!) : pitches.map((p) => midiName(p));
      const unique = [...new Set(names)];
      return unique.length === 1 ? unique[0] : `[${unique.join(' ')}]`;
    };
    const tokenTicks = (token: string): number => {
      for (const [ticks, text] of DURATIONS) if (text === token) return ticks;
      throw new Error(`unknown duration token ${token}`);
    };
    const pitchName = (value: number, cents: boolean): string => {
      if (!cents) return midiName(Math.round(value));
      const n = Math.round(value);
      const c = Math.round((value - n) * 100);
      if (c === 0) return midiName(n);
      return `${midiName(n)}${c > 0 ? '+' : ''}${c}c`;
    };
    const chordName = (values: number[], cents: boolean): string =>
      `[${[...values].sort((a, b) => a - b).map((value) => pitchName(value, cents)).join(' ')}]`;
    const sameValues = (a: number[], b: number[] | undefined): boolean =>
      b !== undefined && a.length === b.length && a.every((value, i) => value === b[i]);
    // A ring on the event's last token, when it reaches further than that token's own length.
    const ringMark = (event: Event, tokenStart: number, ownTicks: number): string => {
      const end = ringEnds.get(event);
      if (end === undefined) return '';
      const reach = end - (startOf.get(event)! + tokenStart);
      let best = 0;
      let text = '';
      for (const [ticks, token] of DURATIONS) {
        if (ticks <= reach && ticks > best) {
          best = ticks;
          text = token;
        }
      }
      return best > ownTicks ? `=${text}` : '';
    };
    const barTexts = bars.map((events, b) => {
      const tokens: string[] = [];
      events.forEach((e, i) => {
        const d = durations[b][i];
        if (e.rest) {
          for (const t of spell(d)) tokens.push(`r${t}`);
          return;
        }
        if (e.velocity !== velocity) {
          tokens.push(`v=${e.velocity}`);
          velocity = e.velocity;
        }
        if (drums) {
          const toks = spell(d);
          toks.forEach((t, k) => {
            const lastToken = k === toks.length - 1;
            const staccato = e.staccato && toks.length === 1 && !e.tieNext ? "'" : '';
            const end = !lastToken ? '~' : e.tieNext ? '~' : '';
            tokens.push(`${name(e.pitches)}${t}${staccato}${end}`);
          });
          return;
        }
        const chain = chainByEvent.get(e);
        if (!chain) {
          const toks = spell(d);
          let tokenStart = 0;
          toks.forEach((t, k) => {
            const own = tokenTicks(t);
            const ring = k === toks.length - 1 ? ringMark(e, tokenStart, own) : '';
            tokens.push(`${name(e.pitches)}${t}${ring}`);
            tokenStart += own;
          });
          return;
        }
        const anyBend = e.bends.some((bend) => bend !== null);
        const isChord = e.pitches.length > 1;
        // Plain chords keep the old spelling: one name per pitch, no repeats.
        const plainChord = isChord && !anyBend
          && chain.spans.every((span) => span.semis.every((value) => value === 0));
        const index = flatIndex.get(e) ?? 0;
        const tiedFrom = e.tieFrom && index > 0 && flat[index - 1].tieNext;
        const nextStart = e.tieNext ? chainByEvent.get(flat[index + 1])?.start : undefined;
        let from = chain.start;
        let tokenStartAll = 0;
        chain.spans.forEach((span, j) => {
          const toks = spell(span.ticks);
          let done = 0;
          toks.forEach((t, k) => {
            const tokenStart = tokenStartAll;
            const own = tokenTicks(t);
            done += own;
            tokenStartAll += own;
            let semis = span.semis;
            if (span.glide && span.ticks > 0) {
              const share = done / span.ticks;
              semis = span.semis.map((end, voice) =>
                Math.round((from[voice] + (end - from[voice]) * share) * 100) / 100);
            }
            const values = e.pitches.map((base, voice) => base + semis[voice]);
            const firstToken = j === 0 && k === 0;
            const allowCents = !firstToken || tiedFrom;
            let note: string;
            if (!isChord) note = pitchName(values[0], allowCents);
            else if (plainChord) note = name(e.pitches);
            else note = chordName(values, allowCents);
            const staccato = e.staccato && chain.spans.length === 1 && toks.length === 1 && !e.tieNext
              ? "'"
              : '';
            let end = '';
            if (k < toks.length - 1) {
              end = span.glide ? '^^' : '~';
            } else if (j + 1 < chain.spans.length) {
              const nextSpan = chain.spans[j + 1];
              if (nextSpan.glide) end = '^^';
              else if (sameValues(span.semis, nextSpan.semis)) end = '~';
              else end = '^';
            } else if (e.tieNext) {
              end = sameValues(span.semis, nextStart) ? '~' : '^';
            } else if (e.glideNext) {
              end = '^';
            }
            const lastToken = j + 1 === chain.spans.length && k === toks.length - 1;
            const ring = lastToken ? ringMark(e, tokenStart, own) : '';
            tokens.push(`${note}${t}${ring}${staccato}${end}`);
          });
          from = span.semis;
        });
      });
      return tokens.join(' ');
    });

    const lines: string[] = [];
    for (let i = 0; i < barTexts.length; i += 4) lines.push(`| ${barTexts.slice(i, i + 4).join(' | ')} |`);
    const defaultVol = defaultVolume(patch, role);
    const multiplier = options.volumes?.get(id) ?? 1;
    const gain = options.muted?.has(id)
      ? 0
      : Math.round(clamp(defaultVol * multiplier, 0, MAX_GAIN) * 100) / 100;
    const volText = gain <= 1 ? `vol=${gain}` : `vol=1 vol.${style}=${gain}`;
    trackTexts.push([
      `track ${id} role=${role} layer=${id} inst=bank:${patch} ${volText}`,
      ...lines,
      '',
    ].join('\n'));
    trackInfos.push({
      id,
      name: lane.name,
      patch,
      role,
      notes: flat.filter((e) => !e.rest && !e.tieFrom).length,
      sounds,
      defaultVol,
    });
  }

  if (trackTexts.length === 0) throw new Error('the score has no notes to play');

  if (score.tempos.some((t) => t.linear)) warnings.push('Gradual tempo changes play as steps.');
  const directives: string[] = [];
  played.forEach((bar, b) => {
    if (b === 0 || bar.part !== 0) return;
    const m = bar.master;
    const prev = played[b - 1].master;
    const parts: string[] = [];
    if (tempoAt(m) !== tempoAt(prev)) parts.push(`tempo=${tempoAt(m)}`);
    const mb = score.masterBars[m];
    const pb = score.masterBars[prev];
    if (mb.num !== pb.num || mb.den !== pb.den) parts.push(`time=${mb.num}/${mb.den}`);
    if (parts.length) directives.push(`@bar ${b + 1} ${parts.join(' ')}`);
  });

  const sections = new Map<number, string>();
  played.forEach((bar, b) => {
    if (bar.part !== 0) return;
    const m = bar.master;
    const s = score.masterBars[m].section;
    const prev = b > 0 ? played[b - 1].master : -1;
    if (s && (b === 0 || prev !== m - 1 || score.masterBars[prev].section !== s)) {
      sections.set(b + 1, s);
    }
  });

  const key = `${(first.minor ? MINOR_KEYS : MAJOR_KEYS)[clamp(first.accidentals, -7, 7) + 7]} ${first.minor ? 'minor' : 'major'}`;
  const title = oneLine(score.title) || oneLine((options.fileName ?? 'Untitled').replace(/\.[^.]+$/, '')) || 'Untitled';
  const header = [
    `# Converted by Tabweft from ${oneLine(options.fileName ?? 'a Guitar Pro file')}.`,
    '# source and category are required by the song format; they are placeholders for an import.',
    `title: ${title}`,
    `composer: ${oneLine(score.artist) || oneLine(score.music) || 'Unknown'}`,
    'year: unknown',
    'source: original',
    'category: originals',
    `style: ${style}`,
    `key: ${key}`,
    `tempo: ${tempoAt(order[0])}`,
    `time: ${first.num}/${first.den}`,
    ...(pickup ? [`pickup: ${pickup}`] : []),
  ];

  if (graceSkipped) warnings.push(`${graceSkipped} grace note${graceSkipped === 1 ? ' is' : 's are'} not played.`);
  if (drumsDropped) warnings.push(`${drumsDropped} drum hit${drumsDropped === 1 ? ' has' : 's have'} no matching Toneweft drum and ${drumsDropped === 1 ? 'is' : 'are'} not played.`);
  if (folded) warnings.push(`${folded} note${folded === 1 ? ' was' : 's were'} moved by an octave to fit the instrument's range.`);
  const overflow = played.filter((bar) => bar.parts > 1 && bar.part === 0).length;
  if (overflow) {
    warnings.push(overflow === 1
      ? `1 bar is longer than its time signature and plays as ${overflowParts} bars.`
      : `${overflow} bars are longer than the time signature and play as extra bars.`);
  }

  const text = [...header, '', ...directives, ...(directives.length ? [''] : []), ...trackTexts].join('\n');
  return { text, tracks: trackInfos, barSource, barSpan, sections, warnings };
}
