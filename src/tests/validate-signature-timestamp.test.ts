import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, it, expect } from 'vitest';
import forge from 'node-forge';
import { validatePdfSignatures } from '@/js/logic/validate-signature-pdf';
import { timestampToken } from './helpers/timestamp-token';

const RANGE_PLACEHOLDER = '{{RANGE}}';
const RANGE_WIDTH = 64;
const HEX_LENGTH = 8192;
const HEAD =
  '%PDF-1.7\n1 0 obj\n<< /Type /DocTimeStamp /Filter /Adobe.PPKLite ' +
  `/SubFilter /ETSI.RFC3161 ${RANGE_PLACEHOLDER} /Contents `;
const TAIL = ' >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n';

function sha256(content: string): string {
  const md = forge.md.sha256.create();
  md.update(content);
  return md.digest().bytes();
}

function buildTimestampedPdf(
  imprintFor: (signedContent: string) => string = sha256,
  imprintOid: string = forge.pki.oids.sha256
): Uint8Array {
  const headLength = HEAD.length - RANGE_PLACEHOLDER.length + RANGE_WIDTH;
  const gapLength = HEX_LENGTH + 2;
  const byteRange = [0, headLength, headLength + gapLength, TAIL.length];
  const head = HEAD.replace(
    RANGE_PLACEHOLDER,
    `/ByteRange [${byteRange.join(' ')}]`.padEnd(RANGE_WIDTH)
  );
  const hex = forge.util
    .bytesToHex(
      forge.asn1
        .toDer(timestampToken(imprintFor(head + TAIL), imprintOid))
        .getBytes()
    )
    .padEnd(HEX_LENGTH, '0');
  return new TextEncoder().encode(`${head}<${hex}>${TAIL}`);
}

describe('document timestamps (RFC 3161)', () => {
  it('verifies an intact document timestamp', async () => {
    const [result] = await validatePdfSignatures(buildTimestampedPdf());

    expect(result.isTimestamp).toBe(true);
    expect(result.cryptoVerificationStatus).toBe('verified');
    expect(result.coverageStatus).toBe('full');
    expect(result.isValid).toBe(true);
    expect(result.usesInsecureDigest).toBeFalsy();
    expect(result.algorithms.imprint).toBe('SHA-256');
    expect(result.signerName).toBe('Test TSA');
    expect(result.signatureDate?.toISOString()).toBe(
      '2026-01-02T03:04:05.000Z'
    );
  });

  it.each([
    ['SHA-1', forge.md.sha1, forge.pki.oids.sha1],
    ['MD5', forge.md.md5, forge.pki.oids.md5],
  ])('treats a %s messageImprint as insecure', async (name, algorithm, id) => {
    const imprintFor = (content: string) => {
      const md = algorithm.create();
      md.update(content);
      return md.digest().bytes();
    };

    const [result] = await validatePdfSignatures(
      buildTimestampedPdf(imprintFor, id)
    );

    expect(result.cryptoVerificationStatus).toBe('verified');
    expect(result.usesInsecureDigest).toBe(true);
    expect(result.isValid).toBe(false);
    expect(result.algorithms.imprint).toBe(name);
  });

  it('fails when the document no longer matches the timestamped hash', async () => {
    const pdfBytes = buildTimestampedPdf();
    // Rename /Adobe.PPKLite to /Adobe.QPKLite: still a valid PDF, new bytes
    const at = new TextDecoder('latin1').decode(pdfBytes).indexOf('PPKLite');
    pdfBytes[at] = 'Q'.charCodeAt(0);

    const [result] = await validatePdfSignatures(pdfBytes);

    expect(result.isValid).toBe(false);
    expect(result.cryptoVerificationStatus).toBe('failed');
    expect(result.errorMessage).toMatch(/modified after timestamping/);
  });

  it('fails when the token holds the hash of a different document', async () => {
    const [result] = await validatePdfSignatures(
      buildTimestampedPdf(() => sha256('some other document'))
    );

    expect(result.isValid).toBe(false);
    expect(result.cryptoVerificationStatus).toBe('failed');
  });

  it('fails when the TSTInfo was altered after the TSA signed it', async () => {
    const pdfBytes = buildTimestampedPdf();
    const text = new TextDecoder('latin1').decode(pdfBytes);
    // GeneralizedTime 20260102030405Z, hex-encoded inside /Contents
    const timeHex = forge.util.bytesToHex('20260102030405Z');
    const at = text.indexOf(timeHex);
    expect(at).toBeGreaterThan(0);
    pdfBytes[at + 1] = pdfBytes[at + 1] === 0x31 ? 0x32 : 0x31;

    const [result] = await validatePdfSignatures(pdfBytes);

    expect(result.isValid).toBe(false);
    expect(result.cryptoVerificationStatus).toBe('failed');
  });
});

/**
 * A timestamp shaped like FreeTSA's: a P-384 key signing with SHA-512, whose
 * certificate an RSA authority issued. Made with `openssl ts` and throwaway
 * keys on 2026-12-29.
 */
describe('document timestamps signed with an elliptic-curve key', () => {
  const fixture = (name: string) =>
    fs.readFileSync(path.resolve(__dirname, 'fixtures', name));
  const pdf = () => new Uint8Array(fixture('timestamp-ecdsa.pdf'));

  it('verifies an intact one', async () => {
    const [result] = await validatePdfSignatures(pdf());

    expect(result.errorMessage).toBeUndefined();
    expect(result.cryptoVerificationStatus).toBe('verified');
    expect(result.isValid).toBe(true);
    expect(result.signerName).toBe('local tsa');
    expect(result.isTrusted).toBe(false);
  });

  it('trusts it when given the certificate of its authority', async () => {
    const authority = forge.pki.certificateFromPem(
      fixture('timestamp-ecdsa-ca.pem').toString()
    );
    const [result] = await validatePdfSignatures(pdf(), authority);

    expect(result.isTrusted).toBe(true);
  });

  it('fails when the PDF was changed', async () => {
    const changed = pdf();
    changed[8] ^= 1;
    const [result] = await validatePdfSignatures(changed);

    expect(result.cryptoVerificationStatus).toBe('failed');
  });

  it('fails when the signature was changed', async () => {
    const changed = pdf();
    const text = new TextDecoder('latin1').decode(changed);
    // The ECDSA signature is the last value in the token, before the padding
    const padding = /0{200,}>/.exec(text)!.index;
    changed[padding - 20] = text[padding - 20] === 'a' ? 98 : 97;
    const [result] = await validatePdfSignatures(changed);

    expect(result.cryptoVerificationStatus).toBe('failed');
  });

  it('never verifies against the key that stands in while parsing', async () => {
    // Relabel ecdsa-with-SHA512 as RSA with SHA-512: no RSA key may match
    const changed = pdf();
    const text = new TextDecoder('latin1').decode(changed);
    const at = text.lastIndexOf('06082a8648ce3d040304');
    expect(at).toBeGreaterThan(0);
    changed.set(new TextEncoder().encode('06082a864886f70d010d'), at);
    const [result] = await validatePdfSignatures(changed);

    expect(result.cryptoVerificationStatus).not.toBe('verified');
  });
});
