import * as fs from 'node:fs';
import * as path from 'node:path';
import forge from 'node-forge';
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
      "FreeTSA, the timestamp service, didn't answer"
    );
  });

  it.each([
    [429, 'busy'],
    [503, 'busy'],
    [504, "didn't answer"],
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
});
