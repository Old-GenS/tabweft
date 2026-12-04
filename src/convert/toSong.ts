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
import { bendSteps } from './bends.ts';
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
  /** The note's bend curve, or null. */
  bend: GpNote['bend'];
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
  // The written tempo at a master bar, after the speed multiplier. A bend's 0.1 s rule needs it.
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
  let chordBends = 0;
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
          tieNext: false, bend: null, slide: false, glideNext: false,
        };
        if (beat.notes.length) {
          let pitches = beat.notes.map((n) => n.midi);
          if (drums) {
            const mapped = pitches.map((p) => (drumName(p) ? p : null));
            drumsDropped += mapped.filter((p) => p === null).length;
            pitches = mapped.filter((p): p is number => p !== null);
          } else {
            pitches = pitches.map((p) => p + shift);
          }
          if (!drums && beat.notes.length > 1) {
            chordBends += beat.notes.filter((n) => n.bend !== null).length;
          }
          if (pitches.length) {
            const n0 = beat.notes[0];
            let velocity = DYNAMICS[beat.dynamic] ?? 88;
            if (beat.notes.some((n) => n.accent)) velocity += 15;
            if (beat.notes.every((n) => n.ghost)) velocity -= 30;
            if (beat.notes.every((n) => n.dead)) velocity -= 20;
            Object.assign(event, {
              rest: false,
              pitches: [...new Set(pitches)].sort((a, b) => a - b),
              velocity: clamp(Math.round(velocity), 1, 127),
              staccato: beat.notes.some((n) => n.palmMute || n.dead),
              tieFrom: !drums && beat.notes.every((n) => n.tieDestination),
              bend: !drums && beat.notes.length === 1 ? n0.bend : null,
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
        kept.unshift({ start: 0, rest: true, pitches: [], velocity: 100, staccato: false, tieFrom: false, tieNext: false, bend: null, slide: false, glideNext: false });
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
        events.push({ start: written, rest: true, pitches: [], velocity: 100, staccato: false, tieFrom: false, tieNext: false, bend: null, slide: false, glideNext: false });
        durations[b].push(lastEnd - written);
      }
    });

    const flat = bars.flat();
    const flatDurations = durations.flat();
    const flatBars: number[] = [];
    bars.forEach((events, b) => events.forEach(() => flatBars.push(b)));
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
      flat.forEach((e, i) => {
        if (e.rest) return;
        e.pitches = [...new Set(e.pitches.map((p) => {
          let q = p;
          while (q < rlo) q += 12;
          while (q > rhi) q -= 12;
          if (q !== p) folded += 1;
          return q;
        }))].sort((a, b) => a - b);
        if (e.bend && e.pitches.length === 1) {
          const bpm = tempoAt(order[flatBars[i]]);
          const steps = bendSteps(e.bend.points, flatDurations[i], (bpm / 60) * 960);
          const top = e.pitches[0] + Math.max(...steps.map((step) => step.semis));
          const bottom = e.pitches[0] + Math.min(...steps.map((step) => step.semis));
          if (top > rhi || bottom < rlo) e.bend = null;
        }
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
        if (e.slide && !e.tieNext && !e.bend && !next.rest && e.pitches.length === 1 && next.pitches.length === 1
          && next.pitches[0] !== e.pitches[0]) e.glideNext = true;
      }
    }

    interface ChainSpan { pitch: number; ticks: number }
    const spanByEvent = new Map<Event, ChainSpan[] | null>();
    for (let i = 0; i < flat.length; i += 1) {
      const e = flat[i];
      const d = flatDurations[i];
      if (e.rest) {
        spanByEvent.set(e, []);
        continue;
      }
      if (drums || e.pitches.length !== 1) {
        spanByEvent.set(e, null);
        continue;
      }
      let spans: ChainSpan[] = [];
      if (e.bend) {
        const bpm = tempoAt(order[flatBars[i]]);
        const steps = bendSteps(e.bend.points, d, (bpm / 60) * 960);
        for (let j = 0; j < steps.length; j += 1) {
          const start = steps[j].at;
          const end = j + 1 < steps.length ? steps[j + 1].at : d;
          if (end <= start) continue;
          spans.push({ pitch: e.pitches[0] + steps[j].semis, ticks: end - start });
        }
        // A last step too short to spell joins the step before it.
        while (spans.length > 1 && spans[spans.length - 1].ticks < MIN_TICKS) {
          const last = spans.pop()!;
          spans[spans.length - 1].ticks += last.ticks;
        }
      }
      if (spans.length === 0) {
        // A tie destination with no bend of its own holds the pitch its tie origin ended on.
        const held = e.tieFrom && i > 0 && flat[i - 1].tieNext
          ? spanByEvent.get(flat[i - 1])?.at(-1)?.pitch
          : undefined;
        spans = [{ pitch: held ?? e.pitches[0], ticks: d }];
      }
      spanByEvent.set(e, spans);
    }
    const nextSpanPitch = new Map<Event, number>();
    for (let i = 0; i + 1 < flat.length; i += 1) {
      if (!flat[i].tieNext) continue;
      const next = spanByEvent.get(flat[i + 1]);
      if (next?.length) nextSpanPitch.set(flat[i], next[0].pitch);
    }

    usedIds.add(id);

    let velocity = 100;
    const name = (pitches: number[]) => {
      const names = drums ? pitches.map((p) => drumName(p)!) : pitches.map((p) => midiName(p));
      const unique = [...new Set(names)];
      return unique.length === 1 ? unique[0] : `[${unique.join(' ')}]`;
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
        if (drums || e.pitches.length > 1) {
          const toks = spell(d);
          toks.forEach((t, k) => {
            const lastToken = k === toks.length - 1;
            const staccato = e.staccato && toks.length === 1 && !e.tieNext ? "'" : '';
            const end = drums ? '' : !lastToken ? '~' : e.tieNext ? '~' : e.glideNext ? '^' : '';
            tokens.push(`${name(e.pitches)}${t}${staccato}${end}`);
          });
          return;
        }
        // A single note is a chain of spans: one per bend step, or the held or written pitch.
        const spans = spanByEvent.get(e) ?? [{ pitch: e.pitches[0], ticks: d }];
        spans.forEach((span, j) => {
          const toks = spell(span.ticks);
          let nextPitch: number | undefined;
          if (j + 1 < spans.length) nextPitch = spans[j + 1].pitch;
          else if (e.tieNext) nextPitch = nextSpanPitch.get(e);
          toks.forEach((t, k) => {
            const lastToken = k === toks.length - 1;
            const staccato = e.staccato && spans.length === 1 && toks.length === 1 && !e.tieNext
              ? "'"
              : '';
            let end = '';
            if (!lastToken) end = '~';
            else if (j + 1 < spans.length) end = nextPitch === span.pitch ? '~' : '^';
            else if (e.tieNext) end = nextPitch === undefined || nextPitch === span.pitch ? '~' : '^';
            else if (e.glideNext) end = '^';
            tokens.push(`${midiName(span.pitch)}${t}${staccato}${end}`);
          });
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
  if (chordBends) warnings.push(`${chordBends} bend${chordBends === 1 ? ' on chords is' : 's on chords are'} not played.`);
  if (drumsDropped) warnings.push(`${drumsDropped} drum hit${drumsDropped === 1 ? ' has' : 's have'} no matching Toneweft drum and ${drumsDropped === 1 ? 'is' : 'are'} not played.`);
  if (folded) warnings.push(`${folded} note${folded === 1 ? ' was' : 's were'} moved by an octave to fit the instrument's range.`);
  if (overflow) warnings.push(`${overflow} bar${overflow === 1 ? ' has' : 's have'} more notes than fit; the extra ones are cut.`);

  const text = [...header, '', ...directives, ...(directives.length ? [''] : []), ...trackTexts].join('\n');
  return { text, tracks: trackInfos, barSource: order.map((m) => m + 1), sections, warnings };
}
