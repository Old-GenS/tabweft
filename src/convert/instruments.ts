// Chooses a Toneweft bank instrument for a Guitar Pro track and lists the sounds a track
// can be switched to. The choice uses the track's General MIDI program first and Guitar Pro's
// instrument type second.

import { FAMILIES, INSTRUMENTS } from 'toneweft';
import type { GpTrack } from '../gp/model.ts';

/** One labelled group of bank instrument ids in a track's Sound menu. */
export interface SoundGroup {
  label: string;
  ids: string[];
}

/** The bank instrument id for a track (used as `inst=bank:<id>`). */
export function patchFor(track: GpTrack): string {
  if (track.drums) return 'studio-kit';
  const p = track.program;
  if (p !== null) {
    if (p <= 3) return 'grand-piano';
    if (p <= 5) return 'fm-rhodes';
    if (p <= 7) return 'grand-piano';
    if (p === 9) return 'glockenspiel';
    if (p === 10) return 'music-box';
    if (p <= 15) return 'fm-bells';
    if (p <= 23) return 'analog-synth';
    if (p === 24) return 'nylon-guitar';
    if (p === 25) return 'acoustic-guitar';
    if (p <= 27) return 'clean-electric';
    if (p === 28) return 'muted-pluck';
    if (p === 29) return 'crunch-guitar';
    if (p === 30) return 'guitar-wall';
    if (p === 31) return 'clean-guitar';
    if (p === 32) return 'string-bass';
    if (p === 33) return 'round-bass';
    if (p === 34) return 'pick-bass';
    if (p === 35) return 'warm-bass';
    if (p <= 37) return 'pick-bass';
    if (p <= 39) return 'synth-bass';
    if (p <= 44) return 'string-section';
    if (p === 45) return 'pizzicato';
    if (p === 46) return 'concert-harp';
    if (p === 47) return 'string-section';
    if (p <= 51) return 'string-section';
    if (p <= 54) return 'choir-aah';
    if (p <= 63) return 'fm-brass';
    if (p === 68 || p === 69) return 'oboe';
    if (p <= 71) return 'woodwind';
    if (p === 73) return 'concert-flute';
    if (p <= 79) return 'woodwind';
    if (p <= 87) return 'saw-lead';
    if (p <= 95) return 'warm-pad';
  }
  const type = track.type.toLowerCase();
  if (type.includes('bass')) return 'pick-bass';
  if (type.includes('nylon')) return 'nylon-guitar';
  if (type.includes('steel') || type.includes('acoustic')) return 'acoustic-guitar';
  if (type.includes('guitar') || type.includes('banjo') || type.includes('ukulele') || type.includes('mandolin')) return 'clean-electric';
  if (type.includes('piano')) return 'grand-piano';
  return 'clean-electric';
}

/** True when the track should play in the bass role. */
export function isBassTrack(track: GpTrack): boolean {
  const p = track.program;
  return (p !== null && p >= 32 && p <= 39) || track.type.toLowerCase().includes('bass');
}

/** True when the track is a guitar by General MIDI program or by Guitar Pro's instrument type. */
export function isGuitarTrack(track: GpTrack): boolean {
  const p = track.program;
  if (p !== null && p >= 24 && p <= 31) return true;
  const type = track.type.toLowerCase();
  return ['guitar', 'banjo', 'ukulele', 'mandolin'].some((word) => type.includes(word));
}

/** The bank instruments a guitar track can be switched to, in menu order. */
export const GUITAR_SOUNDS: string[] = [
  'clean-electric',
  'clean-guitar',
  'crunch-guitar',
  'guitar-wall',
  'power-chords',
  'fuzz-lead',
  'shimmer-guitar',
  'acoustic-guitar',
  'plugged-acoustic',
  'nylon-guitar',
  'guitar',
].filter((id) => id in INSTRUMENTS);

/** The bank instruments a bass track can be switched to, in menu order. */
export const BASS_SOUNDS: string[] = [
  'pick-bass',
  'round-bass',
  'warm-bass',
  'string-bass',
  'synth-bass',
  'dx-bass',
  'sub-bass',
  'triangle-bass',
].filter((id) => id in INSTRUMENTS);

/** The family groups below a track's short list, minus ids already shown in an earlier group. */
const FAMILY_GROUPS: { label: string; family: Record<string, unknown> }[] = [
  { label: 'Leads', family: FAMILIES.leads },
  { label: 'Keys & plucks', family: FAMILIES.keys },
  { label: 'Pads & strings', family: FAMILIES.pads },
  { label: 'Basses', family: FAMILIES.basses },
];

/** The ids of one family that exist in the bank and have not been shown yet. */
function familyIds(family: Record<string, unknown>, shown: Set<string>): string[] {
  return Object.keys(family).filter((id) => id in INSTRUMENTS && !shown.has(id));
}

/** The family groups, each minus the ids shown before it. Empty groups are left out. */
function familyGroups(shown: Set<string>): SoundGroup[] {
  const groups: SoundGroup[] = [];
  for (const { label, family } of FAMILY_GROUPS) {
    const ids = familyIds(family, shown);
    if (!ids.length) continue;
    groups.push({ label, ids });
    for (const id of ids) shown.add(id);
  }
  return groups;
}

/** Puts a track's automatic patch in its groups if no group already holds it. */
function includeAutomatic(groups: SoundGroup[], patch: string): SoundGroup[] {
  if (groups.some((group) => group.ids.includes(patch))) return groups;
  groups[0]?.ids.push(patch);
  return groups;
}

/**
 * The Sound menu's groups for a track: every kit for drums, its short guitar or bass list and then
 * Toneweft's families for a guitar or bass, and Toneweft's families for any other pitched track,
 * with the family holding its automatic patch first. Every id appears once.
 */
export function soundGroupsFor(track: GpTrack): SoundGroup[] {
  const automatic = patchFor(track);
  if (track.drums) {
    const ids = Object.keys(FAMILIES.kits).filter((id) => id in INSTRUMENTS);
    return ids.length ? [{ label: 'Kits', ids }] : [];
  }
  if (isBassTrack(track)) {
    const shown = new Set(BASS_SOUNDS);
    const groups = [
      { label: 'Basses', ids: [...BASS_SOUNDS] },
      ...familyGroups(shown).map((group) =>
        (group.label === 'Basses' ? { ...group, label: 'More basses' } : group)),
    ];
    return includeAutomatic(groups, automatic);
  }
  if (GUITAR_SOUNDS.includes(automatic) || isGuitarTrack(track)) {
    const shown = new Set(GUITAR_SOUNDS);
    const groups = [
      { label: 'Guitars', ids: [...GUITAR_SOUNDS] },
      ...familyGroups(shown),
    ];
    return includeAutomatic(groups, automatic);
  }
  const groups = familyGroups(new Set());
  // The family with the track's automatic sound leads the menu.
  const first = groups.findIndex((group) => group.ids.includes(automatic));
  if (first > 0) groups.unshift(groups.splice(first, 1)[0]);
  return includeAutomatic(groups, automatic);
}

/** The flattened, de-duplicated bank instruments a track's Sound menu offers. */
export function soundChoicesFor(track: GpTrack): string[] {
  return [...new Set(soundGroupsFor(track).flatMap((group) => group.ids))];
}

/** The display name of a bank instrument: its own name, or a title-cased id as a fallback. */
export function soundName(id: string): string {
  const patch = INSTRUMENTS[id];
  if (patch?.name) return patch.name;
  return id
    .split('-')
    .filter(Boolean)
    .map((word) => word[0].toUpperCase() + word.slice(1))
    .join(' ');
}
