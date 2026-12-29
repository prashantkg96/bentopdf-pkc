import { PdfSigner } from 'zgapdfsigner';
import { validatePdfSignatures } from './validate-signature-pdf.js';

/** Same-origin address, answered by worker/timestamp-relay.js. */
const RELAY_PATH = 'api/timestamp';

const MESSAGES = {
  busy: 'The timestamp service is busy. Please wait a minute and try again.',
  unavailable:
    "FreeTSA, the timestamp service, didn't answer. Please try again later.",
  unreachable:
    "We couldn't reach this site's server. Check your internet connection and try again.",
  unverified:
    "The answer from the timestamp service didn't match your PDF, so no file was saved. Please try again.",
  notAvailableHere: "Timestamps aren't available on this copy of the site.",
} as const;

/**
 * Adds an RFC 3161 document timestamp from FreeTSA. Only a SHA-256 hash of the
 * PDF leaves the browser. Every error thrown for the timestamp request itself
 * carries a message fit to show to the visitor.
 */
export async function timestampPdf(pdfBytes: Uint8Array): Promise<Uint8Array> {
  const relayUrl = new URL(
    import.meta.env.BASE_URL + RELAY_PATH,
    window.location.origin
  ).href;
  const signer = new PdfSigner({ signdate: { url: relayUrl } });

  let timestamped: Uint8Array;
  try {
    timestamped = new Uint8Array(await signer.sign(pdfBytes));
  } catch (error) {
    throw explainRequestError(error);
  }

  if (!(await isTimestampedNow(timestamped))) {
    throw new Error(MESSAGES.unverified);
  }
  return timestamped;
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

function explainRequestError(error: unknown): unknown {
  if (!(error instanceof Error)) return error;
  const explain = (message: string) => new Error(message, { cause: error });

  // zgapdfsigner reports a refused request as "Fetch failed.<status>: <body>"
  const status = Number(/^Fetch failed\.(\d{3})/.exec(error.message)?.[1]);
  if (status === 429 || status === 503) return explain(MESSAGES.busy);
  if (status === 404 || status === 405) {
    return explain(MESSAGES.notAvailableHere);
  }
  if (status) return explain(MESSAGES.unavailable);
  if (error instanceof TypeError && /fetch|network|load/i.test(error.message)) {
    return explain(MESSAGES.unreachable);
  }
  return error;
}
