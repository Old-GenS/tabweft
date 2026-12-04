// Converts an imported Guitar Pro score into Toneweft song text. Toneweft parses that text and
// plays it, so the song format is the one boundary between the importer and the engine: a
// conversion can be read, checked with Toneweft's tools and saved as a .song file.
//
// What maps over: every track, staff and voice (each its own Toneweft track), notes and chords,
// rests, dotted notes and any tuplet (snapped to a 20-tick grid), ties, dynamics and accents as
// velocity, palm mutes and dead notes as staccato, bends and legato/shift slides as Toneweft
// bends (glides), repeats and alternate endings (unrolled), simile marks, a pickup bar, tempo and
// time-signature changes, and drums by General MIDI number. Grace notes, vibrato, harmonics,
// let-ring, tremolo picking and lyrics are not played.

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
  /** Section names by written bar (1-based), where a section starts. */
  sections: Map<number, string>;
  warnings: string[];
}

interface Event {
  start: number;
  rest: boolean;
  pitches: number[];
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
  const lengths = order.map((m, b) => (b === 0 && pickup ? pickupTicks : barTicks(score.masterBars[m].num, score.masterBars[m].den)));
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

  let graceSkipped = 0;
  let drumsDropped = 0;
  let folded = 0;
  let overflow = 0;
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

    // Events per written bar, with starts in exact (unsnapped) ticks.
    const bars: Event[][] = order.map((m, b) => {
      const beats: GpBeat[] = staff.bars[m]?.voices[lane.voice] ?? [];
      const events: Event[] = [];
      let pos = 0;
      for (const beat of beats) {
        if (beat.grace) {
          if (beat.notes.length) graceSkipped += 1;
          continue;
        }
        const event: Event = {
          start: pos, rest: true, pitches: [], velocity: 100, staccato: false, tieFrom: false,
          tieNext: false, bends: [], slide: false, glideNext: false,
        };
        if (beat.notes.length) {
          let entries: { pitch: number; bend: GpNote['bend'] | null }[];
          if (drums) {
            const mapped = beat.notes.map((n) => (drumName(n.midi) ? n.midi : null));
            drumsDropped += mapped.filter((p) => p === null).length;
            entries = mapped
              .filter((p): p is number => p !== null)
              .map((pitch) => ({ pitch, bend: null }));
          } else {
            entries = beat.notes.map((n) => ({ pitch: n.midi + shift, bend: n.bend }));
          }
          if (entries.length) {
            // Sort voices low to high. A fold or a unison that lands two voices on one pitch keeps
            // the first note's bend and drops the others' silently.
            entries = [...entries].sort((a, b) => a.pitch - b.pitch);
            const voices: { pitch: number; bend: GpNote['bend'] | null }[] = [];
            for (const entry of entries) {
              if (voices.length && voices[voices.length - 1].pitch === entry.pitch) continue;
              voices.push(entry);
            }
            const n0 = beat.notes[0];
            let velocity = DYNAMICS[beat.dynamic] ?? 88;
            if (beat.notes.some((n) => n.accent)) velocity += 15;
            if (beat.notes.every((n) => n.ghost)) velocity -= 30;
            if (beat.notes.every((n) => n.dead)) velocity -= 20;
            Object.assign(event, {
              rest: false,
              pitches: voices.map((voice) => voice.pitch),
              velocity: clamp(Math.round(velocity), 1, 127),
              staccato: beat.notes.some((n) => n.palmMute || n.dead),
              tieFrom: !drums && beat.notes.every((n) => n.tieDestination),
              bends: voices.map((voice) => voice.bend),
              slide: !drums && beat.notes.length === 1 && (n0.slide & 3) !== 0,
            });
          }
        }
        events.push(event);
        pos += beat.ticks;
      }
      if (pos > lengths[b] + 1) overflow += 1;
      return events;
    });

    // Snap every bar to the grid: starts on 20-tick steps, nothing shorter than 40 ticks, a rest
    // filling any space the voice leaves at the end, and nothing past the bar line.
    const durations: number[][] = bars.map((events, b) => {
      const length = lengths[b];
      const kept: Event[] = [];
      let last = -MIN_TICKS;
      for (const e of events) {
        const start = Math.max(snap(e.start), last + MIN_TICKS);
        if (start > length - MIN_TICKS) break;
        e.start = start;
        kept.push(e);
        last = start;
      }
      if (kept.length === 0 || kept[0].start > 0) {
        kept.unshift({ start: 0, rest: true, pitches: [], velocity: 100, staccato: false, tieFrom: false, tieNext: false, bends: [], slide: false, glideNext: false });
      }
      events.length = 0;
      events.push(...kept);
      const out = kept.map((e, i) => (i + 1 < kept.length ? kept[i + 1].start : length) - e.start);
      // A last event shorter than the minimum joins the one before it.
      while (out.length > 1 && out[out.length - 1] < MIN_TICKS) {
        out[out.length - 2] += out.pop()!;
        kept.pop();
      }
      return out;
    });
    // A voice that ends before the bar line: give the last note its written length and rest after.
    bars.forEach((events, b) => {
      const source = staff.bars[order[b]]?.voices[lane.voice] ?? [];
      const written = snap(source.filter((x) => !x.grace).reduce((sum, x) => sum + x.ticks, 0));
      const last = events.length - 1;
      const lastEnd = events[last].start + durations[b][last];
      if (!events[last].rest && written > events[last].start + MIN_TICKS - 1 && lastEnd - written >= MIN_TICKS) {
        durations[b][last] = written - events[last].start;
        events.push({ start: written, rest: true, pitches: [], velocity: 100, staccato: false, tieFrom: false, tieNext: false, bends: [], slide: false, glideNext: false });
        durations[b].push(lastEnd - written);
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
        const foldedVoices: { pitch: number; bend: GpNote['bend'] | null }[] = [];
        e.pitches.forEach((pitch, voice) => {
          let q = pitch;
          while (q < rlo) q += 12;
          while (q > rhi) q -= 12;
          if (q !== pitch) folded += 1;
          if (foldedVoices.some((candidate) => candidate.pitch === q)) return;
          foldedVoices.push({ pitch: q, bend: e.bends[voice] });
        });
        foldedVoices.sort((a, b) => a.pitch - b.pitch);
        e.pitches = foldedVoices.map((voice) => voice.pitch);
        e.bends = foldedVoices.map((voice) => voice.bend);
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
          for (const t of spell(d)) tokens.push(`${name(e.pitches)}${t}`);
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
        chain.spans.forEach((span, j) => {
          const toks = spell(span.ticks);
          let done = 0;
          toks.forEach((t, k) => {
            done += tokenTicks(t);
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
            tokens.push(`${note}${t}${staccato}${end}`);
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
  order.forEach((m, b) => {
    if (b === 0) return;
    const prev = order[b - 1];
    const parts: string[] = [];
    if (tempoAt(m) !== tempoAt(prev)) parts.push(`tempo=${tempoAt(m)}`);
    const mb = score.masterBars[m];
    const pb = score.masterBars[prev];
    if (mb.num !== pb.num || mb.den !== pb.den) parts.push(`time=${mb.num}/${mb.den}`);
    if (parts.length) directives.push(`@bar ${b + 1} ${parts.join(' ')}`);
  });

  const sections = new Map<number, string>();
  order.forEach((m, b) => {
    const s = score.masterBars[m].section;
    if (s && (b === 0 || order[b - 1] !== m - 1 || score.masterBars[order[b - 1]].section !== s)) sections.set(b + 1, s);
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
  if (overflow) warnings.push(`${overflow} bar${overflow === 1 ? ' has' : 's have'} more notes than fit; the extra ones are cut.`);

  const text = [...header, '', ...directives, ...(directives.length ? [''] : []), ...trackTexts].join('\n');
  return { text, tracks: trackInfos, barSource: order.map((m) => m + 1), sections, warnings };
}
