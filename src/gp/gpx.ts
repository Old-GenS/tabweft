// Reads Guitar Pro 6 files (.gpx): Arobas's BCFZ/BCFS container holding a GPIF score. The layout is
// not published; it was learned from real files and from alphaTab's GpxFileSystem (read, not
// copied) and is written up in docs/gpif.md. This module is pure: no DOM and no audio.
//
// A BCFS image starts with "BCFS", then 0x1000-byte sectors. A file entry sits at the start of a
// sector and lists the sectors that hold its bytes. A BCFZ file wraps that image in a simple
// back-reference bit stream. Either way the score is score.gpif, the same XML Guitar Pro 7 writes.

import type { GpScore } from './model.ts';
import { parseGpif } from './gpif.ts';

const BCFS = 'BCFS';
const BCFZ = 'BCFZ';
const SECTOR_SIZE = 0x1000;
const MAX_UNCOMPRESSED = 64 * 1024 * 1024;

/** True when the bytes start with a Guitar Pro 6 container header ("BCFZ" or "BCFS"). */
export function isGpx(bytes: Uint8Array): boolean {
  if (bytes.length < 4) return false;
  const magic = header(bytes, 0);
  return magic === BCFZ || magic === BCFS;
}

/**
 * Reads a BCFZ bit stream, whose bits run most-significant first within each byte. A one flag is a
 * back-reference: a 4-bit word size, then offset and size, each read least-significant bit first.
 * A zero flag is a literal run of up to three bytes, with its size read the same reversed way.
 */
function decompress(bytes: Uint8Array): Uint8Array {
  if (bytes.length < 8) throw new Error(`Guitar Pro 6 file ends early at offset ${bytes.length}`);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const expected = view.getInt32(4, true);
  if (expected < 4 || expected > MAX_UNCOMPRESSED) {
    throw new Error(`not a Guitar Pro 6 file (bad uncompressed length ${expected})`);
  }
  const reader = new BitReader(bytes.subarray(8), 8);
  let out = new Uint8Array(expected);
  let length = 0;
  let truncated = false;
  const ensure = (size: number) => {
    if (size <= out.length) return;
    if (size > MAX_UNCOMPRESSED + 0x8000) {
      throw new Error('not a Guitar Pro 6 file (compressed data is too large)');
    }
    let capacity = Math.max(0x1000, out.length);
    while (capacity < size) capacity *= 2;
    const grown = new Uint8Array(Math.min(capacity, MAX_UNCOMPRESSED + 0x8000));
    grown.set(out.subarray(0, length));
    out = grown;
  };
  try {
    while (length < expected) {
      if (reader.readBit() === 1) {
        const wordSize = reader.readBits(4);
        const offset = reader.readBitsReversed(wordSize);
        const size = reader.readBitsReversed(wordSize);
        if (offset === 0 || size === 0 || offset > length) {
          throw new Error(`not a Guitar Pro 6 file (bad back-reference at offset ${reader.offset})`);
        }
        ensure(length + size);
        // Copy one byte at a time, so a reference may overlap the bytes it is writing.
        const start = length - offset;
        for (let i = 0; i < size; i += 1) out[length + i] = out[start + i];
        length += size;
      } else {
        const size = reader.readBitsReversed(2);
        ensure(length + size);
        for (let i = 0; i < size; i += 1) {
          out[length] = reader.readByte();
          length += 1;
        }
      }
    }
  } catch (error) {
    // Guitar Pro's own writer sometimes leaves the stream a byte short of the announced length;
    // alphaTab accepts that, so the BCFS reader decides whether the image is complete.
    if (!(error instanceof EndOfReader)) throw error;
    truncated = true;
  }
  // A literal run or back-reference may overshoot the expected length; the extra bytes are padding.
  const image = out.subarray(0, Math.min(length, expected));
  if (header(image, 0) !== BCFS) {
    if (truncated) throw new Error(`Guitar Pro 6 file ends early at offset ${reader.offset}`);
    throw new Error('not a Guitar Pro 6 file (compressed data is not a BCFS image)');
  }
  return image;
}

/** The bit stream ended before the container did. */
class EndOfReader extends Error {}

class BitReader {
  private data: Uint8Array;
  private base: number;
  private byte = 0;
  private bit = 0;

  constructor(data: Uint8Array, base: number) {
    this.data = data;
    this.base = base;
  }

  /** The file offset at the next unread bit. */
  get offset(): number {
    return this.base + this.byte;
  }

  readBit(): number {
    if (this.byte >= this.data.length) {
      throw new EndOfReader(`Guitar Pro 6 file ends early at offset ${this.offset}`);
    }
    const value = (this.data[this.byte] >> (7 - this.bit)) & 1;
    this.bit += 1;
    if (this.bit === 8) {
      this.bit = 0;
      this.byte += 1;
    }
    return value;
  }

  /** Bits read most-significant first, as a binary number. */
  readBits(count: number): number {
    let value = 0;
    for (let i = 0; i < count; i += 1) value = (value << 1) | this.readBit();
    return value;
  }

  /** Bits read least-significant first, as a binary number. */
  readBitsReversed(count: number): number {
    let value = 0;
    for (let i = 0; i < count; i += 1) value |= this.readBit() << i;
    return value;
  }

  readByte(): number {
    return this.readBits(8);
  }
}

function header(bytes: Uint8Array, at: number): string {
  let text = '';
  for (let i = 0; i < 4 && at + i < bytes.length; i += 1) text += String.fromCharCode(bytes[at + i]);
  return text;
}

function int32(view: DataView, offset: number, what: string): number {
  if (offset < 0 || offset + 4 > view.byteLength) {
    throw new Error(`Guitar Pro 6 file ends early at offset ${offset + 4} (${what})`);
  }
  return view.getInt32(offset, true);
}

/** Reads every file in a BCFZ/BCFS container, by name. */
export function readGpxFiles(bytes: Uint8Array): Map<string, Uint8Array> {
  if (!isGpx(bytes)) throw new Error('not a Guitar Pro 6 file');
  const image = header(bytes, 0) === BCFZ ? decompress(bytes) : bytes;
  if (header(image, 0) !== BCFS) throw new Error('not a Guitar Pro 6 file (container is not BCFS)');
  // The header is not part of a sector, so sector n starts at image offset 4 + n * 0x1000.
  const body = image.subarray(4);
  const view = new DataView(body.buffer, body.byteOffset, body.byteLength);
  const files = new Map<string, Uint8Array>();
  let offset = SECTOR_SIZE;
  while (offset + 4 <= body.length) {
    if (int32(view, offset, 'sector type') !== 2) {
      offset += SECTOR_SIZE;
      continue;
    }
    if (offset + 0x94 + 4 > body.length) {
      throw new Error(`Guitar Pro 6 file ends early at offset ${offset + 0x94 + 4} (file entry)`);
    }
    let name = '';
    for (let i = 0; i < 127 && offset + 4 + i < body.length; i += 1) {
      const code = body[offset + 4 + i];
      if (code === 0) break;
      name += String.fromCharCode(code);
    }
    const fileSize = int32(view, offset + 0x8c, `file entry '${name}' size`);
    if (fileSize < 0 || fileSize > body.length) {
      throw new Error(`not a Guitar Pro 6 file (file entry '${name}' has bad size ${fileSize})`);
    }
    const sectors: number[] = [];
    let pointer = offset + 0x94;
    for (;;) {
      const sector = int32(view, pointer, `file entry '${name}' sector list`);
      pointer += 4;
      if (sector === 0) break;
      const sectorOffset = sector * SECTOR_SIZE;
      if (sector < 0 || sectorOffset >= body.length) {
        throw new Error(`not a Guitar Pro 6 file (file entry '${name}' points past the container)`);
      }
      sectors.push(sector);
    }
    const data = new Uint8Array(fileSize);
    let written = 0;
    for (const sector of sectors) {
      if (written >= fileSize) break;
      const start = sector * SECTOR_SIZE;
      const take = Math.min(SECTOR_SIZE, body.length - start, fileSize - written);
      data.set(body.subarray(start, start + take), written);
      written += take;
    }
    if (written < fileSize) {
      throw new Error(`Guitar Pro 6 file ends early at offset ${body.length} (file entry '${name}')`);
    }
    files.set(name, data);
    // The next entry follows the furthest sector this one uses.
    const last = sectors.length ? Math.max(...sectors) : offset / SECTOR_SIZE;
    offset = Math.max(offset, last * SECTOR_SIZE) + SECTOR_SIZE;
  }
  return files;
}

/** Reads a Guitar Pro 6 file (.gpx) into a score. */
export function readGp6(bytes: Uint8Array): GpScore {
  if (!isGpx(bytes)) throw new Error('not a Guitar Pro 6 file');
  const files = readGpxFiles(bytes);
  const gpif = files.get('score.gpif');
  if (!gpif) throw new Error('not a Guitar Pro 6 file (no score.gpif)');
  return parseGpif(new TextDecoder().decode(gpif));
}
