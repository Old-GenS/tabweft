// A little-endian byte reader for Guitar Pro 3-5 files, with the string kinds those files use.
// Every read checks the bounds and throws a readable error when the file ends early. Strings are
// Windows-1252, the code page Guitar Pro 3-5 wrote on Western systems.

const decoder = new TextDecoder('windows-1252');

export class BinaryReader {
  private readonly bytes: Uint8Array;
  private readonly view: DataView;
  pos = 0;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  get length(): number {
    return this.bytes.length;
  }

  private need(n: number): void {
    if (n < 0 || this.pos + n > this.bytes.length) {
      throw new Error(`the file ends early (wanted ${n} bytes at offset ${this.pos} of ${this.bytes.length})`);
    }
  }

  skip(n: number): void {
    this.need(n);
    this.pos += n;
  }

  u8(): number {
    this.need(1);
    return this.bytes[this.pos++];
  }

  i8(): number {
    this.need(1);
    return this.view.getInt8(this.pos++);
  }

  bool(): boolean {
    return this.u8() !== 0;
  }

  i16(): number {
    this.need(2);
    const v = this.view.getInt16(this.pos, true);
    this.pos += 2;
    return v;
  }

  i32(): number {
    this.need(4);
    const v = this.view.getInt32(this.pos, true);
    this.pos += 4;
    return v;
  }

  f64(): number {
    this.need(8);
    const v = this.view.getFloat64(this.pos, true);
    this.pos += 8;
    return v;
  }

  /** `n` raw bytes as text. */
  chars(n: number): string {
    this.need(n);
    const s = decoder.decode(this.bytes.subarray(this.pos, this.pos + n));
    this.pos += n;
    return s;
  }

  /** A fixed-size field: a length byte, then `size` bytes of which the first `length` are text. */
  byteSizeString(size: number): string {
    const len = this.u8();
    this.need(size);
    const s = decoder.decode(this.bytes.subarray(this.pos, this.pos + Math.min(len, size)));
    this.pos += size;
    return s;
  }

  /** An int32 length, then that many bytes of text. */
  intSizeString(): string {
    return this.chars(this.i32());
  }

  /** An int32 holding the field size (text length + 1), a length byte, then the text. */
  intByteSizeString(): string {
    const size = this.i32();
    if (size <= 0) return '';
    const len = this.u8();
    const field = this.chars(size - 1);
    return field.slice(0, len);
  }
}
