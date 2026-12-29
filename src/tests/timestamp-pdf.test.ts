import * as fs from 'node:fs';
import * as path from 'node:path';
import forge from 'node-forge';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { timestampPdf } from '@/js/logic/timestamp-pdf';
import { validatePdfSignatures } from '@/js/logic/validate-signature-pdf';
import { handleTimestampRelay } from '../../worker/timestamp-relay.js';
import { timestampReply } from './helpers/timestamp-token';

const RELAY_URL = `${window.location.origin}/api/timestamp`;
const samplePdf = () =>
  new Uint8Array(
    fs.readFileSync(path.resolve(__dirname, './fixtures/sample.pdf'))
  );
const latin1 = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => String.fromCharCode(byte)).join('');

const allow = { limit: async () => ({ success: true }) };
const env = {
  TIMESTAMP_VISITOR_LIMITER: allow,
  TIMESTAMP_SERVICE_LIMITER: allow,
};

/** What the browser sent, and what FreeTSA was asked. */
let sent: { url: string; body: Uint8Array }[];
let freeTsa: (query: Uint8Array) => Response;

const signs = (hash: string) =>
  new Response(timestampReply(hash), {
    headers: { 'Content-Type': 'application/timestamp-reply' },
  });

describe('timestampPdf, with the real signer and the real relay', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    sent = [];
    freeTsa = (query) => signs(latin1(query.slice(24, 56)));
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if (url === 'https://freetsa.org/tsr') {
        return freeTsa(init.body as Uint8Array);
      }
      sent.push({ url, body: init.body as Uint8Array });
      return handleTimestampRelay(
        new Request(url, {
          ...init,
          body: Uint8Array.from(init.body as Uint8Array),
          headers: {
            ...(init.headers as Record<string, string>),
            Origin: window.location.origin,
          },
        }),
        env
      );
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('adds a timestamp that matches the document', async () => {
    const original = samplePdf();
    const result = await timestampPdf(original);

    const [signature, ...others] = await validatePdfSignatures(result);
    expect(others).toEqual([]);
    expect(signature.isTimestamp).toBe(true);
    expect(signature.cryptoVerificationStatus).toBe('verified');
    expect(signature.coverageStatus).toBe('full');
    expect(signature.signerName).toBe('Test TSA');
    expect(original).toEqual(samplePdf());
  });

  it('sends only the hash, once, to this site', async () => {
    const result = await timestampPdf(samplePdf());

    expect(sent.map(({ url }) => url)).toEqual([RELAY_URL]);
    expect(sent[0].body).toHaveLength(59);
    const text = latin1(result);
    const range = /\/ByteRange \[(\d+) (\d+) (\d+) (\d+)\s*\]/
      .exec(text)!
      .slice(1)
      .map(Number);
    const md = forge.md.sha256.create();
    md.update(text.slice(0, range[1]) + text.slice(range[2]));
    expect(latin1(sent[0].body.slice(24, 56))).toBe(md.digest().bytes());
  });

  it('timestamps a PDF that already has a timestamp', async () => {
    const once = await timestampPdf(samplePdf());
    const twice = await timestampPdf(once);

    const signatures = await validatePdfSignatures(twice);
    expect(signatures.map((s) => s.cryptoVerificationStatus)).toEqual([
      'verified',
      'verified',
    ]);
  });

  it('saves nothing when the answer is for another document', async () => {
    freeTsa = () => signs('\x00'.repeat(32));

    await expect(timestampPdf(samplePdf())).rejects.toThrow(
      "didn't match your PDF"
    );
  });

  it('says so when FreeTSA fails', async () => {
    freeTsa = () => new Response('oops', { status: 500 });

    await expect(timestampPdf(samplePdf())).rejects.toThrow(
      "couldn't get a timestamp from FreeTSA"
    );
  });

  it.each([
    [403, "couldn't get a timestamp"],
    [504, "couldn't get a timestamp"],
    [404, "aren't available on this copy"],
    [405, "aren't available on this copy"],
  ])('explains a %i from the relay', async (status, message) => {
    vi.stubGlobal('fetch', async () => new Response('{}', { status }));

    await expect(timestampPdf(samplePdf())).rejects.toThrow(message);
  });

  it.each(['Failed to fetch', 'Load failed', 'NetworkError when attempting'])(
    'explains a lost connection ("%s")',
    async (text) => {
      vi.stubGlobal('fetch', async () => {
        throw new TypeError(text);
      });

      await expect(timestampPdf(samplePdf())).rejects.toThrow(
        'Check your internet connection'
      );
    }
  );

  it('explains an answer that is not a timestamp', async () => {
    vi.stubGlobal('fetch', async () => new Response('<html>'));

    await expect(timestampPdf(samplePdf())).rejects.toThrow(
      "couldn't get a timestamp"
    );
  });

  it('explains a PDF it cannot read, and asks for nothing', async () => {
    const locked = await PDFDocument.create();
    locked.addPage();
    locked.context.trailerInfo.Encrypt = locked.context.register(
      locked.context.obj({ Filter: 'Standard' })
    );
    await expect(timestampPdf(await locked.save())).rejects.toThrow(
      'protected with a password'
    );
    await expect(timestampPdf(new Uint8Array([1, 2, 3]))).rejects.toThrow(
      "couldn't timestamp this PDF"
    );
    expect(sent).toEqual([]);
  });

  describe('when the relay is busy', () => {
    const relay = () => globalThis.fetch;
    beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout'] }));
    afterEach(() => void vi.useRealTimers());

    /** Refuses the first requests, then lets the real relay answer. */
    function busyFor(times: number, status = 503): { asked: () => number } {
      const real = relay();
      let asked = 0;
      vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
        if (url !== RELAY_URL) return real(url, init);
        asked += 1;
        return asked > times ? real(url, init) : new Response('{}', { status });
      });
      return { asked: () => asked };
    }

    it.each([429, 503])('waits and tries again after a %i', async (status) => {
      const { asked } = busyFor(3, status);
      const result = timestampPdf(samplePdf());
      await vi.waitFor(() => expect(asked()).toBe(1));
      await vi.advanceTimersByTimeAsync(4_000);
      expect(asked()).toBe(1);
      await vi.runAllTimersAsync();

      const [signature] = await validatePdfSignatures(await result);
      expect(signature.cryptoVerificationStatus).toBe('verified');
      expect(asked()).toBe(4);
    });

    it('gives up after three more tries', async () => {
      const { asked } = busyFor(99);
      const result = expect(timestampPdf(samplePdf())).rejects.toThrow(
        'Please wait a minute'
      );
      await vi.runAllTimersAsync();
      await result;
      expect(asked()).toBe(4);
    });
  });

  it('writes the same PDF after an earlier try failed', async () => {
    const original = await pdfWithNumberingGaps();
    // Read as text: pdf-lib shares the references in question with the signer
    const layout = async () =>
      latin1(await timestampPdf(original)).match(/\d+ 0 (obj|R)\b/g);
    const expected = await layout();

    const { fetch } = globalThis;
    vi.stubGlobal('fetch', async () => new Response('{}', { status: 502 }));
    await expect(timestampPdf(original)).rejects.toThrow();
    vi.stubGlobal('fetch', fetch);

    expect(await layout()).toEqual(expected);
  });
});

/** Object numbers with holes in them, as in many edited files. */
async function pdfWithNumberingGaps(): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  for (let i = 0; i < 5; i++) {
    pdf.context.delete(pdf.context.register(pdf.context.obj({})));
  }
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= 6; i++) pdf.addPage().drawText(`${i}`, { font });
  return pdf.save({ useObjectStreams: false });
}
