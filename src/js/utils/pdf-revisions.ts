/**
 * Recover earlier revisions of a PDF — read-only.
 *
 * A PDF can be saved by *appending* changes (an "incremental update") rather
 * than rewriting the file. Every save ends with a `%%EOF` marker, and the bytes
 * of every earlier version are still physically present before it. This is why
 * "redacting" a PDF by drawing a black box and saving often leaks: the original
 * text survives in an earlier revision.
 *
 * This finds those revision boundaries and lets the caller slice the file at
 * each one, producing the exact earlier version as its own valid PDF. It reads
 * only what the file already contains — no network, nothing added.
 *
 * DOM-free so it can be unit-tested.
 */

export interface PdfRevision {
  /** 1-based index, 1 = the earliest saved version. */
  index: number;
  /** Byte length of the file truncated at this revision's `%%EOF`. */
  byteLength: number;
  /** True for the final revision (the file as it is today). */
  isLatest: boolean;
}

export interface PdfRevisionScan {
  valid: boolean;
  /** Byte offset just past each `%%EOF` (end of each saved revision). */
  boundaries: number[];
  revisions: PdfRevision[];
}

const EOF = [0x25, 0x25, 0x45, 0x4f, 0x46]; // "%%EOF"

/** Every byte offset just past an `%%EOF` marker, in order. */
function findEofOffsets(bytes: Uint8Array): number[] {
  const offsets: number[] = [];
  const last = bytes.length - EOF.length;
  for (let i = 0; i <= last; i++) {
    let hit = true;
    for (let j = 0; j < EOF.length; j++) {
      if (bytes[i + j] !== EOF[j]) {
        hit = false;
        break;
      }
    }
    if (hit) {
      // Include a trailing CR/LF so each slice ends like a real save would.
      let end = i + EOF.length;
      if (bytes[end] === 0x0d) end++;
      if (bytes[end] === 0x0a) end++;
      offsets.push(end);
      i = end - 1;
    }
  }
  return offsets;
}

/**
 * Scan a PDF for its saved revisions. `valid` is false when the file has no PDF
 * header or no `%%EOF` marker at all.
 */
export function scanPdfRevisions(bytes: Uint8Array): PdfRevisionScan {
  const header = bytes.subarray(0, 5);
  const isPdf =
    header[0] === 0x25 && // %
    header[1] === 0x50 && // P
    header[2] === 0x44 && // D
    header[3] === 0x46 && // F
    header[4] === 0x2d; // -

  const boundaries = findEofOffsets(bytes);
  if (!isPdf || boundaries.length === 0) {
    return { valid: false, boundaries: [], revisions: [] };
  }

  const revisions: PdfRevision[] = boundaries.map((offset, i) => ({
    index: i + 1,
    byteLength: offset,
    isLatest: i === boundaries.length - 1,
  }));

  return { valid: true, boundaries, revisions };
}

/**
 * Return the bytes of a single revision (1-based), i.e. the file truncated at
 * that revision's `%%EOF`. Returns null for an out-of-range index.
 */
export function extractRevision(
  bytes: Uint8Array,
  scan: PdfRevisionScan,
  index: number
): Uint8Array | null {
  if (index < 1 || index > scan.boundaries.length) return null;
  return bytes.slice(0, scan.boundaries[index - 1]);
}
