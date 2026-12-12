// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { parseImageExif } from '@/js/utils/image-exif';

/**
 * Build a little-endian TIFF/EXIF block by hand:
 *   IFD0: Make="Canon", GPS-IFD pointer
 *   GPS IFD: LatRef "N", Lat 37°48'30", LonRef "E", Lon 122°25'12"
 */
function buildTiff(): Uint8Array {
  const buf = new ArrayBuffer(146);
  const v = new DataView(buf);
  const b = new Uint8Array(buf);
  const LE = true;

  // TIFF header
  b[0] = 0x49;
  b[1] = 0x49; // "II"
  v.setUint16(2, 42, LE);
  v.setUint32(4, 8, LE); // IFD0 at 8

  // IFD0 at 8: 2 entries
  v.setUint16(8, 2, LE);
  // entry Make (0x010F) ASCII count 6 -> offset 38
  v.setUint16(10, 0x010f, LE);
  v.setUint16(12, 2, LE);
  v.setUint32(14, 6, LE);
  v.setUint32(18, 38, LE);
  // entry GPS pointer (0x8825) LONG count 1 -> value 44
  v.setUint16(22, 0x8825, LE);
  v.setUint16(24, 4, LE);
  v.setUint32(26, 1, LE);
  v.setUint32(30, 44, LE);
  // next IFD = 0
  v.setUint32(34, 0, LE);

  // Make string "Canon\0" at 38
  for (let i = 0; i < 'Canon'.length; i++) b[38 + i] = 'Canon'.charCodeAt(i);
  b[43] = 0;

  // GPS IFD at 44: 4 entries
  v.setUint16(44, 4, LE);
  // 0x0001 LatRef ASCII count 2 inline "N\0"
  v.setUint16(46, 0x0001, LE);
  v.setUint16(48, 2, LE);
  v.setUint32(50, 2, LE);
  b[54] = 'N'.charCodeAt(0);
  b[55] = 0;
  // 0x0002 Lat RATIONAL count 3 -> offset 98
  v.setUint16(58, 0x0002, LE);
  v.setUint16(60, 5, LE);
  v.setUint32(62, 3, LE);
  v.setUint32(66, 98, LE);
  // 0x0003 LonRef ASCII count 2 inline "E\0"
  v.setUint16(70, 0x0003, LE);
  v.setUint16(72, 2, LE);
  v.setUint32(74, 2, LE);
  b[78] = 'E'.charCodeAt(0);
  b[79] = 0;
  // 0x0004 Lon RATIONAL count 3 -> offset 122
  v.setUint16(82, 0x0004, LE);
  v.setUint16(84, 5, LE);
  v.setUint32(86, 3, LE);
  v.setUint32(90, 122, LE);
  // next IFD = 0
  v.setUint32(94, 0, LE);

  // Lat rationals at 98: 37/1, 48/1, 3000/100
  v.setUint32(98, 37, LE);
  v.setUint32(102, 1, LE);
  v.setUint32(106, 48, LE);
  v.setUint32(110, 1, LE);
  v.setUint32(114, 3000, LE);
  v.setUint32(118, 100, LE);
  // Lon rationals at 122: 122/1, 25/1, 1200/100
  v.setUint32(122, 122, LE);
  v.setUint32(126, 1, LE);
  v.setUint32(130, 25, LE);
  v.setUint32(134, 1, LE);
  v.setUint32(138, 1200, LE);
  v.setUint32(142, 100, LE);

  return b;
}

function wrapJpeg(tiff: Uint8Array): Uint8Array {
  const exifHeader = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00]; // "Exif\0\0"
  const app1Len = 2 + exifHeader.length + tiff.length; // length field counts itself
  const out: number[] = [0xff, 0xd8, 0xff, 0xe1, app1Len >> 8, app1Len & 0xff];
  out.push(...exifHeader, ...tiff, 0xff, 0xd9);
  return new Uint8Array(out);
}

describe('parseImageExif', () => {
  it('returns unknown for a non-image', () => {
    const r = parseImageExif(new TextEncoder().encode('nope'));
    expect(r.format).toBe('unknown');
    expect(r.hasExif).toBe(false);
  });

  it('reads make and GPS from a JPEG', () => {
    const r = parseImageExif(wrapJpeg(buildTiff()));
    expect(r.format).toBe('jpeg');
    expect(r.hasExif).toBe(true);
    expect(r.tags.find((t) => t.name === 'Camera Make')?.value).toBe('Canon');
    expect(r.gps).not.toBeNull();
    expect(r.gps!.latitude).toBeCloseTo(37.808333, 5);
    expect(r.gps!.longitude).toBeCloseTo(122.42, 4);
    expect(r.gps!.latRef).toBe('N');
    expect(r.gps!.lonRef).toBe('E');
    expect(r.gps!.mapQuery).toBe(`${r.gps!.latitude},${r.gps!.longitude}`);
  });

  it('negates latitude for a southern reference', () => {
    const tiff = buildTiff();
    tiff[54] = 'S'.charCodeAt(0); // LatRef "S"
    const r = parseImageExif(wrapJpeg(tiff));
    expect(r.gps!.latitude).toBeLessThan(0);
    expect(r.gps!.latRef).toBe('S');
  });

  it('reads EXIF from a raw TIFF with no JPEG wrapper', () => {
    const r = parseImageExif(buildTiff());
    expect(r.format).toBe('tiff');
    expect(r.hasExif).toBe(true);
    expect(r.tags.find((t) => t.name === 'Camera Make')?.value).toBe('Canon');
  });

  it('reports a JPEG with no EXIF without throwing', () => {
    const r = parseImageExif(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]));
    expect(r.format).toBe('jpeg');
    expect(r.hasExif).toBe(false);
    expect(r.gps).toBeNull();
  });
});
