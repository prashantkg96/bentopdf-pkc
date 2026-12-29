import * as zga from 'zgapdfsigner';
import { validatePdfSignatures } from './validate-signature-pdf.js';

/** Same-origin address, answered by worker/timestamp-relay.js. */
const RELAY_PATH = 'api/timestamp';

/** The relay takes about one request a second from everybody together. */
const BUSY_RETRIES = 3;
const BUSY_WAIT_MS = 5_000;

const MESSAGES = {
  busy: 'Too many timestamps are being asked for right now. Please wait a minute and try again.',
  unavailable:
    "We couldn't get a timestamp from FreeTSA, the timestamp service. Please try again later.",
  unreachable:
    "We couldn't reach this site's server. Check your internet connection and try again.",
  unverified:
    "The answer from the timestamp service didn't match your PDF, so no file was saved. Please try again.",
  notAvailableHere: "Timestamps aren't available on this copy of the site.",
  locked:
    'This PDF is protected with a password. Remove the protection first, then add the timestamp.',
  unreadable: "We couldn't read this PDF. It may be damaged or empty.",
} as const;

/**
 * Adds an RFC 3161 document timestamp from FreeTSA. Only a SHA-256 hash of the
 * PDF leaves the browser. Every error thrown carries a message fit to show to
 * the visitor, with the original as its cause.
 */
export async function timestampPdf(pdfBytes: Uint8Array): Promise<Uint8Array> {
  const timestamped = await requestTimestamp(pdfBytes, BUSY_RETRIES);
  if (!(await isTimestampedNow(timestamped))) {
    throw new Error(MESSAGES.unverified);
  }
  return timestamped;
}

async function requestTimestamp(
  pdfBytes: Uint8Array,
  retriesLeft: number
): Promise<Uint8Array> {
  const relayUrl = new URL(
    import.meta.env.BASE_URL + RELAY_PATH,
    window.location.origin
  ).href;
  const signer = new zga.PdfSigner({ signdate: { url: relayUrl } });

  try {
    return new Uint8Array(await signer.sign(pdfBytes));
  } catch (error) {
    const message = explain(error);
    if (message !== MESSAGES.busy || retriesLeft === 0) {
      throw new Error(message, { cause: error });
    }
  } finally {
    restoreSharedRefs();
  }

  await new Promise((resolve) => setTimeout(resolve, BUSY_WAIT_MS));
  return requestTimestamp(pdfBytes, retriesLeft - 1);
}

/**
 * zgapdfsigner renumbers pdf-lib's object references, which are shared by every
 * document in the page, and puts them back only when signing succeeds. Left
 * renumbered after a failure, the next PDF would lose pages without a word.
 */
function restoreSharedRefs(): void {
  const { newRefs } = zga as unknown as {
    newRefs: { size: number; restoreAll(): void };
  };
  if (newRefs.size > 0) newRefs.restoreAll();
}

/**
 * zgapdfsigner embeds whatever token comes back without looking at it. This
 * checks that the token holds this document's hash and that its signature is
 * intact. Only the newest signature can cover the whole file.
 */
async function isTimestampedNow(pdfBytes: Uint8Array): Promise<boolean> {
  const signatures = await validatePdfSignatures(pdfBytes);
  return signatures.some(
    (signature) =>
      signature.isTimestamp &&
      signature.coverageStatus === 'full' &&
      signature.cryptoVerificationStatus === 'verified'
  );
}

function explain(error: unknown): string {
  const text = error instanceof Error ? error.message : '';

  // zgapdfsigner reports a refused request as "Fetch failed.<status>: <body>"
  const status = Number(/^Fetch failed\.(\d{3})/.exec(text)?.[1]);
  if (status === 429 || status === 503) return MESSAGES.busy;
  if (status === 404 || status === 405) return MESSAGES.notAvailableHere;
  if (status) return MESSAGES.unavailable;
  if (error instanceof TypeError && /fetch|network|load/i.test(text)) {
    return MESSAGES.unreachable;
  }
  // What node-forge says of a reply that is not a timestamp
  if (/\bDER\b|ASN\.1/.test(text)) return MESSAGES.unavailable;
  return /is encrypted/.test(text) ? MESSAGES.locked : MESSAGES.unreadable;
}
