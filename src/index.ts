// Tabweft's importer: read a Guitar Pro file and convert it to Toneweft song text.

import type { GpScore } from './gp/model.ts';
import { readGp7 } from './gp/gpif.ts';
import { isZip } from './gp/zip.ts';

export { convert } from './convert/toSong.ts';
export type { ConvertOptions, Conversion, TrackInfo } from './convert/toSong.ts';
export type * from './gp/model.ts';
export { parseGpif, readGp7 } from './gp/gpif.ts';

/** Which Guitar Pro format the bytes are, by their first bytes. */
export function detectFormat(bytes: Uint8Array): 'gp7' | 'gp6' | 'gp3-5' | 'unknown' {
  if (isZip(bytes)) return 'gp7';
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 32));
  if (head.startsWith('BCFZ') || head.startsWith('BCFS')) return 'gp6';
  if (head.slice(1).startsWith('FICHIER GUITAR PRO')) return 'gp3-5';
  return 'unknown';
}

/** Reads any supported Guitar Pro file. Throws with a readable message for unsupported ones. */
export async function readGuitarPro(bytes: Uint8Array): Promise<GpScore> {
  const format = detectFormat(bytes);
  if (format === 'gp7') return readGp7(bytes);
  if (format === 'gp6') throw new Error('Guitar Pro 6 files (.gpx) are not supported yet. Save the file as .gp from Guitar Pro 7 or 8.');
  if (format === 'gp3-5') throw new Error('Guitar Pro 3-5 files (.gp3, .gp4, .gp5) are not supported yet. Save the file as .gp from Guitar Pro 7 or 8.');
  throw new Error('This does not look like a Guitar Pro file.');
}
