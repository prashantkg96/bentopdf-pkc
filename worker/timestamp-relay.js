/**
 * Relay for the Timestamp PDF tool.
 *
 * Timestamp services do not answer web pages (they send no CORS headers), so
 * the page asks this same-origin address and the Worker asks the service.
 *
 * What passes through is one RFC 3161 request holding a SHA-256 hash, never a
 * PDF, and the service's signed answer. Nothing is stored or logged here, and
 * nothing about the visitor is sent on.
 *
 * It must not become an open proxy, so: the destination is a constant, the
 * request must be byte for byte the one shape the tool sends, only this site's
 * own pages may call it, and both the visitor and the service are rate limited.
 */

export const TIMESTAMP_RELAY_PATH = '/api/timestamp';

export const TIMESTAMP_SERVICE_URL = 'https://freetsa.org/tsr';

const QUERY_TYPE = 'application/timestamp-query';
const REPLY_TYPE = 'application/timestamp-reply';
const MAX_REPLY_BYTES = 16 * 1024;
const SERVICE_TIMEOUT_MS = 15_000;
const QUERY_TIMEOUT_MS = 5_000;

// FreeTSA allows one request per second per address, and all of this site's
// visitors share Cloudflare's. This keeps to it within one running copy of the
// Worker; TIMESTAMP_SERVICE_LIMITER caps all the copies in one Cloudflare
// location. Nothing counts across locations.
const SERVICE_SPACING_MS = 1_000;
const MAX_QUEUE_MS = 5_000;

/**
 * The DER bytes around the hash in the only request zgapdfsigner builds:
 * TimeStampReq { version 1, messageImprint { SHA-256, <32 bytes> }, certReq TRUE }
 * It writes TRUE as 0x31, where strict DER has 0xff.
 */
const QUERY_PREFIX = Uint8Array.from([
  0x30, 0x39, 0x02, 0x01, 0x01, 0x30, 0x31, 0x30, 0x0d, 0x06, 0x09, 0x60, 0x86,
  0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x01, 0x05, 0x00, 0x04, 0x20,
]);
const HASH_BYTES = 32;
const QUERY_SUFFIX = Uint8Array.from([0x01, 0x01, 0x31]);
const QUERY_BYTES = QUERY_PREFIX.length + HASH_BYTES + QUERY_SUFFIX.length;

let nextServiceSlot = 0;

export async function handleTimestampRelay(request, env) {
  if (request.method !== 'POST') {
    return refuse(405, 'method_not_allowed', { Allow: 'POST' });
  }
  if (!isFromOwnPage(request)) return refuse(403, 'not_allowed');
  if (mediaType(request.headers) !== QUERY_TYPE) {
    return refuse(415, 'wrong_type');
  }
  if (
    !(await isWithinLimit(env.TIMESTAMP_VISITOR_LIMITER, visitorKey(request)))
  )
    return refuse(429, 'too_many_requests');

  const query = await readQuery(request);
  if (!query || !isTimestampQuery(query)) return refuse(400, 'bad_request');

  if (
    !(await isWithinLimit(env.TIMESTAMP_SERVICE_LIMITER, 'freetsa')) ||
    !(await waitForServiceSlot())
  ) {
    return refuse(503, 'busy');
  }

  return askService(query);
}

async function askService(query) {
  const signal = AbortSignal.timeout(SERVICE_TIMEOUT_MS);
  try {
    const answer = await fetch(TIMESTAMP_SERVICE_URL, {
      method: 'POST',
      headers: { 'Content-Type': QUERY_TYPE, Accept: REPLY_TYPE },
      body: query,
      redirect: 'manual',
      signal,
    });
    if (answer.status !== 200 || mediaType(answer.headers) !== REPLY_TYPE) {
      await answer.body?.cancel();
      return refuse(502, 'service_failed');
    }
    const reply = await readAtMost(answer.body, MAX_REPLY_BYTES);
    if (!reply || !isGranted(reply)) return refuse(502, 'service_failed');
    return new Response(reply, {
      headers: { ...RESPONSE_HEADERS, 'Content-Type': REPLY_TYPE },
    });
  } catch {
    return signal.aborted
      ? refuse(504, 'service_timeout')
      : refuse(502, 'service_failed');
  }
}

const RESPONSE_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
};

function refuse(status, error, headers = {}) {
  return Response.json(
    { error },
    { status, headers: { ...RESPONSE_HEADERS, ...headers } }
  );
}

/**
 * Browsers send Origin on every POST, and Sec-Fetch-Site where supported. The
 * main site's Worker forwards both, and keeps the public host in the URL.
 */
function isFromOwnPage(request) {
  const fetchSite = request.headers.get('Sec-Fetch-Site');
  return (
    request.headers.get('Origin') === new URL(request.url).origin &&
    (fetchSite === null || fetchSite === 'same-origin')
  );
}

function mediaType(headers) {
  return (headers.get('Content-Type') ?? '').split(';')[0].trim().toLowerCase();
}

/** An IPv6 visitor holds a whole /64, so the limit counts that. */
function visitorKey(request) {
  const address = request.headers.get('CF-Connecting-IP') ?? 'unknown';
  if (!address.includes(':')) return address;
  const [start, end] = address
    .split('::')
    .map((half) => half.split(':').filter(Boolean));
  const zeros = end ? 8 - start.length - end.length : 0;
  return [...start, ...Array(Math.max(zeros, 0)).fill('0'), ...(end ?? [])]
    .slice(0, 4)
    .join(':');
}

/** Refuses when the limiter is missing or fails: the limit is part of the deal. */
async function isWithinLimit(limiter, key) {
  try {
    return (await limiter.limit({ key })).success === true;
  } catch {
    return false;
  }
}

async function waitForServiceSlot() {
  const now = Date.now();
  const slot = Math.max(now, nextServiceSlot);
  if (slot - now > MAX_QUEUE_MS) return false;
  nextServiceSlot = slot + SERVICE_SPACING_MS;
  if (slot > now) {
    await new Promise((resolve) => setTimeout(resolve, slot - now));
  }
  return true;
}

function isTimestampQuery(bytes) {
  return (
    bytes.length === QUERY_BYTES &&
    QUERY_PREFIX.every((byte, i) => bytes[i] === byte) &&
    QUERY_SUFFIX.every(
      (byte, i) => bytes[QUERY_PREFIX.length + HASH_BYTES + i] === byte
    )
  );
}

/**
 * TimeStampResp { PKIStatusInfo { status 0, ... }, token }. The service also
 * uses 200 to say no; without a token there is nothing to pass on.
 */
function isGranted(reply) {
  const lengthBytes = reply[1] > 0x80 ? reply[1] & 0x7f : 0;
  const status = reply.subarray(2 + lengthBytes);
  return (
    status.length > 2 + status[1] &&
    reply[0] === 0x30 &&
    status[0] === 0x30 &&
    status[2] === 0x02 &&
    status[3] === 0x01 &&
    status[4] === 0x00
  );
}

/** The request's body, or null if it is too long, too slow or cut off. */
async function readQuery(request) {
  const reading = readAtMost(request.body, QUERY_BYTES).catch(() => null);
  let timer;
  const tooSlow = new Promise((resolve) => {
    timer = setTimeout(resolve, QUERY_TIMEOUT_MS, null);
  });
  const query = await Promise.race([reading, tooSlow]);
  clearTimeout(timer);
  return query;
}

/** The whole body, or null as soon as it passes the limit. */
async function readAtMost(body, limit) {
  if (!body) return null;
  const bytes = new Uint8Array(limit);
  let length = 0;
  const reader = body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return bytes.slice(0, length);
    if (length + value.byteLength > limit) {
      await reader.cancel();
      return null;
    }
    bytes.set(value, length);
    length += value.byteLength;
  }
}
