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
  /** A grace note: it takes no time of its own in the bar. */
  grace: boolean;
  /** Dynamic marking, `PPP` to `FFF`. */
  dynamic: string;
  notes: GpNote[];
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
  /** Bend in semitones: from, optional middle, to. */
  bend: { origin: number; middle: number | null; destination: number } | null;
  /** Slide flags from the file: 1 shift slide, 2 legato slide, 4 slide out down, 8 out up. */
  slide: number;
  hammer: boolean;
  dead: boolean;
  palmMute: boolean;
  ghost: boolean;
  accent: boolean;
}
