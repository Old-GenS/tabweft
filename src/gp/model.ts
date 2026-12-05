// The imported score: what Tabweft keeps from a Guitar Pro file. It is format-neutral, so a later
// GP5 or GP6 reader can fill the same model, and it holds only what the converter plays and the
// tab view draws.

export interface GpScore {
  title: string;
  artist: string;
  album: string;
  /** "Music by", when the file names a composer separately from the artist. */
  music: string;
  /** Tempo changes in quarter notes per minute, by master-bar index (0-based). */
  tempos: GpTempo[];
  /** The first bar is a pickup (anacrusis): shorter than its time signature. */
  anacrusis: boolean;
  masterBars: GpMasterBar[];
  tracks: GpTrack[];
}

export interface GpTempo {
  bar: number;
  /** Where in the bar the change happens, 0 to 1. */
  position: number;
  bpm: number;
  linear: boolean;
}

export interface GpMasterBar {
  num: number;
  den: number;
  repeatStart: boolean;
  /** How many times the repeat plays in all, on the bar that closes it; 0 when none closes here. */
  repeatCount: number;
  /** Bit k set: the bar belongs to ending k + 1 of a repeat. 0 for a normal bar. */
  alternateEndings: number;
  section: string;
  /** Key signature: sharps (positive) or flats (negative), and whether it is minor. */
  accidentals: number;
  minor: boolean;
}

export interface GpTrack {
  name: string;
  /** Guitar Pro's instrument type, e.g. `electricGuitar`, `steelGuitar`, `drumKit`. */
  type: string;
  /** The General MIDI program of the track's first sound, or null when the file has none. */
  program: number | null;
  drums: boolean;
  staves: GpStaff[];
}

export interface GpStaff {
  /** Open-string MIDI pitches, lowest string first, or null for a non-fretted staff. */
  tuning: number[] | null;
  capo: number;
  /** One bar per master bar. */
  bars: GpBar[];
}

export interface GpBar {
  /** Each voice that has beats, in voice order. Empty voices are left out. */
  voices: GpBeat[][];
}

export interface GpBeat {
  /** Length in ticks, 960 to a quarter note; may be fractional for tuplets such as 7:4. */
  ticks: number;
  /** The written rhythm: note value (1 whole, 2 half, 4 quarter ... 128), dots, and tuplet. */
  rhythm: { value: number; dots: number; tuplet: { num: number; den: number } | null };
  /** A grace note: it takes no time of its own in the bar. */
  grace: boolean;
  /**
   * For a grace beat, true when it plays on the beat (taking time from its main note), false when
   * it plays before the beat (taking time from the note before). False for ordinary beats.
   */
  graceOnBeat: boolean;
  /** Dynamic marking, `PPP` to `FFF`. */
  dynamic: string;
  notes: GpNote[];
}

/** One point of a bend curve: where in the note (0 to 1) and how far from the fretted pitch. */
export interface GpBendPoint {
  pos: number;
  /** Semitone offset from the fretted pitch; may be fractional. */
  semis: number;
}

/** A bend curve through the note's own written duration. */
export interface GpBend {
  /** Sorted by pos; always at least two points, the first at 0 and the last at 1. */
  points: GpBendPoint[];
}

export interface GpNote {
  /** Sounding MIDI pitch (for drums, the General MIDI percussion number). */
  midi: number;
  /**
   * The string, 0 the lowest, an index into the staff's tuning; null for drums and notes without a
   * string.
   */
  string: number | null;
  /**
   * The fret as written, counted from the capo (pitch = tuning[string] + capo + fret); null when
   * string is null.
   */
  fret: number | null;
  tieOrigin: boolean;
  tieDestination: boolean;
  /** The note's bend curve, or null when it has none (or a bend that never leaves 0). */
  bend: GpBend | null;
  /** Slide flags from the file: 1 shift slide, 2 legato slide, 4 slide out down, 8 out up. */
  slide: number;
  hammer: boolean;
  dead: boolean;
  palmMute: boolean;
  ghost: boolean;
  accent: boolean;
  /** The note keeps sounding until its string is played again. */
  letRing: boolean;
}

/**
 * Builds a stored bend from the points a file gives: points are sorted, clamped to the note, and
 * extended to pos 0 and 1 with the nearest value. A bend whose points are all 0 is no bend.
 */
export function normalizeBend(points: GpBendPoint[]): GpBend | null {
  if (points.length === 0 || points.every((point) => point.semis === 0)) return null;
  const sorted = points
    .map((point) => ({ pos: Math.min(1, Math.max(0, point.pos)), semis: point.semis }))
    .sort((a, b) => a.pos - b.pos);
  if (sorted[0].pos !== 0) sorted.unshift({ pos: 0, semis: sorted[0].semis });
  if (sorted[sorted.length - 1].pos !== 1) {
    sorted.push({ pos: 1, semis: sorted[sorted.length - 1].semis });
  }
  return { points: sorted };
}
