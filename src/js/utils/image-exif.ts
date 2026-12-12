/**
 * Read EXIF / TIFF metadata out of an image — read-only.
 *
 * Phones and cameras stamp photos with a lot a person may not realise is there:
 * make and model, the exact capture time, lens, and often GPS coordinates. This
 * surfaces what the file already contains so a person can see it (and strip it
 * elsewhere if they choose). It parses JPEG (APP1/Exif), raw TIFF, and the PNG
 * `eXIf` chunk.
 *
 * It reads bytes only. It never looks a location up and never fetches anything:
 * GPS is returned as a plain "lat,lon" string the UI turns into a map link the
 * person can click if they want to. Nothing here identifies or tracks anyone.
 *
 * DOM-free so it can be unit-tested.
 */

export interface ExifTag {
  tag: number;
  name: string;
  value: string;
}

export interface ExifGps {
  latitude: number;
  longitude: number;
  altitude: number | null;
  latRef: string;
  lonRef: string;
  /** "lat,lon" — the UI builds a map link from this ON CLICK, never before. */
  mapQuery: string;
}

export type ImageExifFormat = 'jpeg' | 'tiff' | 'png' | 'unknown';

export interface ExifResult {
  format: ImageExifFormat;
  hasExif: boolean;
  tags: ExifTag[];
  gps: ExifGps | null;
  warnings: string[];
}

const TAG_NAMES: Record<number, string> = {
  0x010f: 'Camera Make',
  0x0110: 'Camera Model',
  0x0131: 'Software',
  0x0132: 'Date/Time',
  0x0112: 'Orientation',
  0x011a: 'X Resolution',
  0x011b: 'Y Resolution',
  0x013b: 'Artist',
  0x8298: 'Copyright',
  0x9003: 'Date Taken',
  0x9004: 'Date Digitized',
  0x829a: 'Exposure Time',
  0x829d: 'F Number',
  0x8827: 'ISO',
  0x920a: 'Focal Length',
  0xa002: 'Image Width',
  0xa003: 'Image Height',
  0xa433: 'Lens Make',
  0xa434: 'Lens Model',
};

const ORIENTATION: Record<number, string> = {
  1: 'Normal',
  2: 'Mirrored horizontally',
  3: 'Rotated 180°',
  4: 'Mirrored vertically',
  5: 'Mirrored + rotated 90° CCW',
  6: 'Rotated 90° CW',
  7: 'Mirrored + rotated 90° CW',
  8: 'Rotated 90° CCW',
};

const TYPE_SIZE: Record<number, number> = {
  1: 1,
  2: 1,
  3: 2,
  4: 4,
  5: 8,
  6: 1,
  7: 1,
  8: 2,
  9: 4,
  10: 8,
  11: 4,
  12: 8,
};

interface IfdEntry {
  tag: number;
  type: number;
  count: number;
  /** For inline values, the byte offset of the value field. */
  valueOffset: number;
}

/** A thin reader over the TIFF block with a fixed base (TIFF header offset). */
class TiffReader {
  readonly view: DataView;
  readonly base: number;
  readonly little: boolean;

  constructor(view: DataView, base: number, little: boolean) {
    this.view = view;
    this.base = base;
    this.little = little;
  }

  u16(abs: number): number {
    return this.view.getUint16(abs, this.little);
  }
  u32(abs: number): number {
    return this.view.getUint32(abs, this.little);
  }
  i32(abs: number): number {
    return this.view.getInt32(abs, this.little);
  }
}

function readAscii(r: TiffReader, entry: IfdEntry): string {
  const size = entry.count; // ASCII: 1 byte each
  const start =
    size <= 4 ? entry.valueOffset : r.base + r.u32(entry.valueOffset);
  let s = '';
  for (let i = 0; i < size; i++) {
    const c = r.view.getUint8(start + i);
    if (c === 0) break;
    s += String.fromCharCode(c);
  }
  return s.trim();
}

function readNumbers(r: TiffReader, entry: IfdEntry): number[] {
  const unit = TYPE_SIZE[entry.type] || 0;
  if (!unit) return [];
  const total = unit * entry.count;
  const start =
    total <= 4 ? entry.valueOffset : r.base + r.u32(entry.valueOffset);
  const out: number[] = [];
  for (let i = 0; i < entry.count; i++) {
    const at = start + i * unit;
    switch (entry.type) {
      case 1:
      case 6:
      case 7:
        out.push(r.view.getUint8(at));
        break;
      case 3:
        out.push(r.u16(at));
        break;
      case 4:
        out.push(r.u32(at));
        break;
      case 9:
        out.push(r.i32(at));
        break;
      case 5: {
        const n = r.u32(at);
        const d = r.u32(at + 4);
        out.push(d === 0 ? 0 : n / d);
        break;
      }
      case 10: {
        const n = r.i32(at);
        const d = r.i32(at + 4);
        out.push(d === 0 ? 0 : n / d);
        break;
      }
      default:
        break;
    }
  }
  return out;
}

/** Read one IFD at absolute offset `ifdAbs`; returns entries and next-IFD offset. */
function readIfd(
  r: TiffReader,
  ifdAbs: number,
  limit: number
): { entries: IfdEntry[]; next: number } {
  const entries: IfdEntry[] = [];
  if (ifdAbs + 2 > limit) return { entries, next: 0 };
  const count = r.u16(ifdAbs);
  let p = ifdAbs + 2;
  for (let i = 0; i < count; i++) {
    if (p + 12 > limit) break;
    entries.push({
      tag: r.u16(p),
      type: r.u16(p + 2),
      count: r.u32(p + 4),
      valueOffset: p + 8,
    });
    p += 12;
  }
  const next = p + 4 <= limit ? r.u32(p) : 0;
  return { entries, next };
}

function formatValue(r: TiffReader, entry: IfdEntry): string {
  if (entry.type === 2) return readAscii(r, entry);
  const nums = readNumbers(r, entry);
  if (nums.length === 0) return '';
  if (entry.tag === 0x0112) return ORIENTATION[nums[0]] || String(nums[0]);
  if (entry.tag === 0x829d) return `f/${nums[0]}`;
  if (entry.tag === 0x920a) return `${nums[0]} mm`;
  if (entry.tag === 0x829a) {
    const v = nums[0];
    return v > 0 && v < 1 ? `1/${Math.round(1 / v)} s` : `${v} s`;
  }
  return nums.map((n) => (Number.isInteger(n) ? n : +n.toFixed(4))).join(', ');
}

function dmsToDecimal(parts: number[], ref: string): number | null {
  if (parts.length < 3) return null;
  const [d, m, s] = parts;
  let dec = d + m / 60 + s / 3600;
  if (ref === 'S' || ref === 'W') dec = -dec;
  return +dec.toFixed(6);
}

function parseGps(
  r: TiffReader,
  gpsIfdAbs: number,
  limit: number
): ExifGps | null {
  const { entries } = readIfd(r, gpsIfdAbs, limit);
  const byTag = new Map<number, IfdEntry>();
  for (const e of entries) byTag.set(e.tag, e);

  const latRef = byTag.has(0x0001) ? readAscii(r, byTag.get(0x0001)!) : '';
  const lonRef = byTag.has(0x0003) ? readAscii(r, byTag.get(0x0003)!) : '';
  const latParts = byTag.has(0x0002) ? readNumbers(r, byTag.get(0x0002)!) : [];
  const lonParts = byTag.has(0x0004) ? readNumbers(r, byTag.get(0x0004)!) : [];

  const latitude = dmsToDecimal(latParts, latRef || 'N');
  const longitude = dmsToDecimal(lonParts, lonRef || 'E');
  if (latitude === null || longitude === null) return null;

  let altitude: number | null = null;
  if (byTag.has(0x0006)) {
    const a = readNumbers(r, byTag.get(0x0006)!);
    if (a.length) {
      const ref = byTag.has(0x0005) ? readNumbers(r, byTag.get(0x0005)!)[0] : 0;
      altitude = +(ref === 1 ? -a[0] : a[0]).toFixed(1);
    }
  }

  return {
    latitude,
    longitude,
    altitude,
    latRef: latRef || (latitude < 0 ? 'S' : 'N'),
    lonRef: lonRef || (longitude < 0 ? 'W' : 'E'),
    mapQuery: `${latitude},${longitude}`,
  };
}

/** Parse a TIFF block starting at `base`. Fills tags + gps into `result`. */
function parseTiff(
  view: DataView,
  base: number,
  limit: number,
  result: ExifResult
): void {
  if (base + 8 > limit) {
    result.warnings.push('EXIF block is truncated.');
    return;
  }
  const b0 = view.getUint8(base);
  const b1 = view.getUint8(base + 1);
  let little: boolean;
  if (b0 === 0x49 && b1 === 0x49) little = true;
  else if (b0 === 0x4d && b1 === 0x4d) little = false;
  else {
    result.warnings.push('EXIF block has no valid byte-order mark.');
    return;
  }
  const r = new TiffReader(view, base, little);
  const ifd0Rel = r.u32(base + 4);
  const ifd0Abs = base + ifd0Rel;

  result.hasExif = true;

  const collect = (entries: IfdEntry[]) => {
    for (const e of entries) {
      if (e.tag === 0x8769 || e.tag === 0x8825) continue; // sub-IFD pointers
      const name = TAG_NAMES[e.tag];
      if (!name) continue;
      const value = formatValue(r, e);
      if (value !== '') result.tags.push({ tag: e.tag, name, value });
    }
  };

  const { entries: ifd0 } = readIfd(r, ifd0Abs, limit);
  collect(ifd0);

  const exifPtr = ifd0.find((e) => e.tag === 0x8769);
  if (exifPtr) {
    const sub = base + readNumbers(r, exifPtr)[0];
    const { entries: exifEntries } = readIfd(r, sub, limit);
    collect(exifEntries);
  }

  const gpsPtr = ifd0.find((e) => e.tag === 0x8825);
  if (gpsPtr) {
    const gpsAbs = base + readNumbers(r, gpsPtr)[0];
    try {
      result.gps = parseGps(r, gpsAbs, limit);
    } catch {
      result.warnings.push('Could not read the GPS block.');
    }
  }
}

function findJpegExif(bytes: Uint8Array): { offset: number } | null {
  // Walk JPEG markers looking for APP1 with an "Exif\0\0" header.
  let p = 2; // past SOI (FFD8)
  while (p + 4 < bytes.length) {
    if (bytes[p] !== 0xff) break;
    const marker = bytes[p + 1];
    if (marker === 0xd9 || marker === 0xda) break; // EOI / start of scan
    const len = (bytes[p + 2] << 8) | bytes[p + 3];
    if (len < 2) break;
    if (marker === 0xe1) {
      const h = p + 4;
      if (
        bytes[h] === 0x45 && // E
        bytes[h + 1] === 0x78 && // x
        bytes[h + 2] === 0x69 && // i
        bytes[h + 3] === 0x66 && // f
        bytes[h + 4] === 0x00 &&
        bytes[h + 5] === 0x00
      ) {
        return { offset: h + 6 }; // TIFF header starts here
      }
    }
    p += 2 + len;
  }
  return null;
}

function findPngExif(bytes: Uint8Array): { offset: number } | null {
  // PNG chunks: [len:4][type:4][data:len][crc:4], starting after the 8-byte sig.
  let p = 8;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  while (p + 8 <= bytes.length) {
    const len = dv.getUint32(p);
    const type = String.fromCharCode(
      bytes[p + 4],
      bytes[p + 5],
      bytes[p + 6],
      bytes[p + 7]
    );
    const dataStart = p + 8;
    if (type === 'eXIf') return { offset: dataStart };
    if (type === 'IEND') break;
    p = dataStart + len + 4;
  }
  return null;
}

/** Parse EXIF/TIFF metadata from an image. Never throws. */
export function parseImageExif(bytes: Uint8Array): ExifResult {
  const result: ExifResult = {
    format: 'unknown',
    hasExif: false,
    tags: [],
    gps: null,
    warnings: [],
  };

  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  try {
    if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8) {
      result.format = 'jpeg';
      const found = findJpegExif(bytes);
      if (found) parseTiff(dv, found.offset, bytes.length, result);
    } else if (
      bytes.length >= 8 &&
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47
    ) {
      result.format = 'png';
      const found = findPngExif(bytes);
      if (found) parseTiff(dv, found.offset, bytes.length, result);
    } else if (
      bytes.length >= 8 &&
      ((bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a) ||
        (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[3] === 0x2a))
    ) {
      result.format = 'tiff';
      parseTiff(dv, 0, bytes.length, result);
    }
  } catch {
    result.warnings.push('The image metadata could not be fully parsed.');
  }

  return result;
}
