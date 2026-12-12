// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { analyzePdfForensics } from '@/js/utils/pdf-forensics';

const enc = (s: string) => new TextEncoder().encode(s);

describe('analyzePdfForensics', () => {
  it('rejects a non-PDF', () => {
    const r = analyzePdfForensics(enc('not a pdf at all'));
    expect(r.valid).toBe(false);
    expect(r.version).toBeNull();
  });

  it('reads version, objects and a single revision', () => {
    const pdf = [
      '%PDF-1.7',
      '1 0 obj<</Type/Catalog>>endobj',
      '2 0 obj<</Type/Page>>endobj',
      'trailer<</ID[<AABB><AABB>]>>',
      'startxref',
      '0',
      '%%EOF',
    ].join('\n');
    const r = analyzePdfForensics(enc(pdf));
    expect(r.valid).toBe(true);
    expect(r.version).toBe('1.7');
    expect(r.revisions).toBe(1);
    expect(r.incrementalUpdates).toBe(0);
    expect(r.counts.indirectObjects).toBe(2);
    expect(r.fileIds.original).toBe('AABB');
    expect(r.fileIds.current).toBe('AABB');
    expect(r.fileIds.changed).toBe(false);
  });

  it('flags incremental updates and a changed file id', () => {
    const pdf = [
      '%PDF-1.4',
      '1 0 obj<</Type/Catalog>>endobj',
      'trailer<</ID[<1111><1111>]>>',
      'startxref',
      '0',
      '%%EOF',
      '2 0 obj<</Type/Page>>endobj',
      'trailer<</ID[<1111><2222>]>>',
      'startxref',
      '50',
      '%%EOF',
    ].join('\n');
    const r = analyzePdfForensics(enc(pdf));
    expect(r.revisions).toBe(2);
    expect(r.incrementalUpdates).toBe(1);
    expect(r.fileIds.original).toBe('1111');
    expect(r.fileIds.current).toBe('2222');
    expect(r.fileIds.changed).toBe(true);
    expect(r.flags.some((f) => f.label === 'Modified after creation')).toBe(
      true
    );
  });

  it('warns about JavaScript, launch actions and embedded files', () => {
    const pdf = [
      '%PDF-1.6',
      '1 0 obj<</OpenAction<</S/JavaScript/JS(app.alert\\(1\\))>>>>endobj',
      '2 0 obj<</Type/Filespec/EF<</F 3 0 R>>>>endobj',
      '3 0 obj<</Type/EmbeddedFile>>stream\n...\nendstream endobj',
      '4 0 obj<</S/Launch/F(cmd.exe)>>endobj',
      'trailer<</Encrypt 9 0 R/ID[<AA><BB>]>>',
      '%%EOF',
    ].join('\n');
    const r = analyzePdfForensics(enc(pdf));
    expect(r.activeContent.javascript).toBe(true);
    expect(r.activeContent.openAction).toBe(true);
    expect(r.activeContent.launch).toBe(true);
    expect(r.activeContent.embeddedFiles).toBe(true);
    expect(r.encrypted).toBe(true);
    const labels = r.flags.map((f) => f.label);
    expect(labels).toContain('Contains JavaScript');
    expect(labels).toContain('Launch action');
    expect(labels).toContain('Embedded files');
    expect(
      r.flags.find((f) => f.label === 'Contains JavaScript')?.severity
    ).toBe('warning');
  });
});
