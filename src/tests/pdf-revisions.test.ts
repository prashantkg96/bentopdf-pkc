// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { scanPdfRevisions, extractRevision } from '@/js/utils/pdf-revisions';

const enc = (s: string) => new TextEncoder().encode(s);

describe('scanPdfRevisions', () => {
  it('rejects a non-PDF and a PDF with no %%EOF', () => {
    expect(scanPdfRevisions(enc('hello')).valid).toBe(false);
    expect(scanPdfRevisions(enc('%PDF-1.7\n1 0 obj<<>>endobj\n')).valid).toBe(
      false
    );
  });

  it('finds one revision in a single-save file', () => {
    const scan = scanPdfRevisions(enc('%PDF-1.7\nbody\n%%EOF\n'));
    expect(scan.valid).toBe(true);
    expect(scan.revisions).toHaveLength(1);
    expect(scan.revisions[0].isLatest).toBe(true);
  });

  it('finds every incremental revision and extracts the earliest', () => {
    const rev1 = '%PDF-1.4\noriginal content\n%%EOF\n';
    const rev2 = 'appended update\n%%EOF\n';
    const bytes = enc(rev1 + rev2);
    const scan = scanPdfRevisions(bytes);
    expect(scan.revisions).toHaveLength(2);
    expect(scan.revisions[0].isLatest).toBe(false);
    expect(scan.revisions[1].isLatest).toBe(true);

    const earliest = extractRevision(bytes, scan, 1)!;
    expect(earliest.byteLength).toBe(enc(rev1).byteLength);
    expect(new TextDecoder().decode(earliest)).toBe(rev1);

    const latest = extractRevision(bytes, scan, 2)!;
    expect(latest.byteLength).toBe(bytes.byteLength);

    expect(extractRevision(bytes, scan, 3)).toBeNull();
    expect(extractRevision(bytes, scan, 0)).toBeNull();
  });

  it('handles %%EOF with no trailing newline', () => {
    const scan = scanPdfRevisions(enc('%PDF-1.7\nx\n%%EOF'));
    expect(scan.revisions).toHaveLength(1);
    expect(scan.boundaries[0]).toBe(enc('%PDF-1.7\nx\n%%EOF').byteLength);
  });
});
