// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const SITE = 'https://prashantkumarchandra.in';
const HASH = Uint8Array.from({ length: 32 }, (_, i) => i);
const QUERY = Uint8Array.from([
  ...Buffer.from('30390201013031300d060960864801650304020105000420', 'hex'),
  ...HASH,
  ...[0x01, 0x01, 0x31],
]);
const queryWith = (index: number, byte: number) =>
  QUERY.map((original, i) => (i === index ? byte : original));
/** "Granted", then a stand-in for the token. */
const REPLY = Uint8Array.from([
  0x30,
  0x81,
  0x85,
  0x30,
  0x03,
  0x02,
  0x01,
  0x00,
  0x30,
  0x7e,
  ...new Uint8Array(126),
]);
/** "Rejection", which services send with a 200. */
const REJECTION = Uint8Array.from([0x30, 0x05, 0x30, 0x03, 0x02, 0x01, 0x02]);

const service = vi.fn<typeof fetch>();
const limiter = () => ({ limit: vi.fn(async () => ({ success: true })) });

function serviceAnswers(
  body: BodyInit | null = REPLY,
  init: ResponseInit = {}
): void {
  service.mockImplementation(
    async () =>
      new Response(body, {
        headers: { 'Content-Type': 'application/timestamp-reply' },
        ...init,
      })
  );
}

function ask({
  method = 'POST',
  path = '/api/timestamp',
  headers = {},
  body = QUERY as BodyInit | null,
}: {
  method?: string;
  path?: string;
  headers?: Record<string, string | null>;
  body?: BodyInit | null;
} = {}): Request {
  const all: Record<string, string | null> = {
    Origin: SITE,
    'Sec-Fetch-Site': 'same-origin',
    'Content-Type': 'application/timestamp-query',
    'CF-Connecting-IP': '203.0.113.7',
    ...headers,
  };
  return new Request(SITE + path, {
    method,
    headers: Object.entries(all).filter(
      (entry): entry is [string, string] => entry[1] !== null
    ),
    body: method === 'GET' ? null : body,
  });
}

describe('timestamp relay', () => {
  let env: {
    ASSETS: { fetch: ReturnType<typeof vi.fn> };
    TIMESTAMP_VISITOR_LIMITER?: ReturnType<typeof limiter>;
    TIMESTAMP_SERVICE_LIMITER?: ReturnType<typeof limiter>;
  };
  let worker: {
    fetch(request: Request, env: unknown): Promise<Response>;
  };

  beforeEach(async () => {
    vi.resetModules(); // the queue for the service lives in the module
    vi.stubGlobal('fetch', service);
    service.mockReset();
    serviceAnswers();
    env = {
      ASSETS: { fetch: vi.fn(async () => new Response('', { status: 404 })) },
      TIMESTAMP_VISITOR_LIMITER: limiter(),
      TIMESTAMP_SERVICE_LIMITER: limiter(),
    };
    worker = (await import('../../worker/index.js')).default;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const expectRefused = async (request: Request, status: number) => {
    const response = await worker.fetch(request, env);
    expect(response.status).toBe(status);
    expect(service).not.toHaveBeenCalled();
  };

  it('passes the request to FreeTSA and the answer back', async () => {
    const response = await worker.fetch(ask(), env);

    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe(
      'application/timestamp-reply'
    );
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(REPLY);
    expect(service).toHaveBeenCalledOnce();
    const [url, init] = service.mock.calls[0];
    expect(url).toBe('https://freetsa.org/tsr');
    expect(init!.body).toEqual(QUERY);
  });

  it('sends nothing about the visitor on', async () => {
    await worker.fetch(
      ask({ headers: { Cookie: 'a=b', 'User-Agent': 'Someone' } }),
      env
    );

    expect(service.mock.calls[0][1]!.headers).toEqual({
      'Content-Type': 'application/timestamp-query',
      Accept: 'application/timestamp-reply',
    });
  });

  it('takes no address from the request', async () => {
    await worker.fetch(
      ask({ path: '/api/timestamp?url=https://evil.example/' }),
      env
    );

    expect(service.mock.calls[0][0]).toBe('https://freetsa.org/tsr');
  });

  it('writes nothing to the log', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map(
      (name) => vi.spyOn(console, name)
    );
    await worker.fetch(ask(), env);
    service.mockRejectedValue(new Error('down'));
    await worker.fetch(ask(), env);

    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });

  it('leaves every other path to the files', async () => {
    for (const path of ['/nothing-here', '/api/timestamp/', '/api']) {
      const request = ask({ path });
      expect((await worker.fetch(request, env)).status).toBe(404);
      expect(env.ASSETS.fetch).toHaveBeenLastCalledWith(request);
    }
    expect(service).not.toHaveBeenCalled();
  });

  it.each([
    ['GET', 405, ask({ method: 'GET' })],
    ['no Origin', 403, ask({ headers: { Origin: null } })],
    ['another site', 403, ask({ headers: { Origin: 'https://evil.example' } })],
    ['"null" Origin', 403, ask({ headers: { Origin: 'null' } })],
    [
      'another subdomain',
      403,
      ask({ headers: { 'Sec-Fetch-Site': 'same-site' } }),
    ],
    ['another type', 415, ask({ headers: { 'Content-Type': 'text/plain' } })],
    ['no body', 400, ask({ body: null })],
    ['one byte short', 400, ask({ body: QUERY.slice(0, -1) })],
    ['one byte long', 400, ask({ body: Uint8Array.from([...QUERY, 0]) })],
    ['a large body', 400, ask({ body: new Uint8Array(1_000_000) })],
    ['a PDF', 400, ask({ body: '%PDF-1.7'.padEnd(QUERY.length) })],
    ['another hash type', 400, ask({ body: queryWith(16, 0x04) })],
    ['no certificate asked', 400, ask({ body: queryWith(58, 0x00) })],
  ])('refuses %s', (_name, status, request) => expectRefused(request, status));

  it('refuses a body that breaks off or never comes', async () => {
    vi.useFakeTimers();
    const streamed = (start: (c: ReadableStreamDefaultController) => void) =>
      new Request(ask(), {
        body: new ReadableStream({ start }),
        duplex: 'half',
      } as RequestInit);

    await expectRefused(
      streamed((stream) => stream.error(new Error('gone'))),
      400
    );
    const stalled = expectRefused(
      streamed(() => {}),
      400
    );
    await vi.advanceTimersByTimeAsync(5_000);
    await stalled;
  });

  it('works in a browser without Sec-Fetch-Site', async () => {
    const response = await worker.fetch(
      ask({ headers: { 'Sec-Fetch-Site': null } }),
      env
    );
    expect(response.status).toBe(200);
  });

  it('limits each visitor, an IPv6 one by /64', async () => {
    const { limit } = env.TIMESTAMP_VISITOR_LIMITER!;
    await worker.fetch(ask({ body: null }), env);
    for (const address of [
      '2001:db8:1:2:3:4:5:6',
      '2001:db8:1:2:ffff::1',
      '2001:db8::1',
    ]) {
      const headers = { 'CF-Connecting-IP': address };
      await worker.fetch(ask({ body: null, headers }), env);
    }
    expect(limit.mock.calls.flat()).toEqual([
      { key: '203.0.113.7' },
      { key: '2001:db8:1:2' },
      { key: '2001:db8:1:2' },
      { key: '2001:db8:0:0' },
    ]);

    limit.mockResolvedValue({ success: false });
    await expectRefused(ask(), 429);
  });

  it('limits the calls to the service', async () => {
    env.TIMESTAMP_SERVICE_LIMITER!.limit.mockResolvedValue({ success: false });
    await expectRefused(ask(), 503);
  });

  it('refuses rather than run without its limits', async () => {
    delete env.TIMESTAMP_VISITOR_LIMITER;
    await expectRefused(ask(), 429);
    env.TIMESTAMP_VISITOR_LIMITER = limiter();
    env.TIMESTAMP_SERVICE_LIMITER!.limit.mockRejectedValue(new Error('down'));
    await expectRefused(ask(), 503);
  });

  it('asks the service once a second, and turns away a long queue', async () => {
    vi.useFakeTimers();
    const answers = Array.from({ length: 8 }, () => worker.fetch(ask(), env));

    await vi.advanceTimersByTimeAsync(0);
    expect(service).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(999);
    expect(service).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(service).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(10_000);

    const statuses = (await Promise.all(answers)).map((a) => a.status);
    expect(statuses).toEqual([200, 200, 200, 200, 200, 200, 503, 503]);
  });

  it.each([
    ['an error status', () => serviceAnswers('no', { status: 500 })],
    [
      'a redirect',
      () =>
        serviceAnswers(null, {
          status: 302,
          headers: { Location: 'https://evil.example/' },
        }),
    ],
    [
      'a web page',
      () => serviceAnswers('<p>', { headers: { 'Content-Type': 'text/html' } }),
    ],
    ['an oversized answer', () => serviceAnswers(new Uint8Array(16_385))],
    ['a refusal', () => serviceAnswers(REJECTION)],
    [
      '"granted" without a timestamp',
      () => serviceAnswers(REJECTION.map((byte, i) => (i === 6 ? 0 : byte))),
    ],
    ['an answer of another shape', () => serviceAnswers('0'.repeat(200))],
    ['an empty answer', () => serviceAnswers('')],
    ['no connection', () => service.mockRejectedValue(new TypeError('x'))],
  ])('passes on nothing from %s', async (_name, arrange) => {
    arrange();
    const response = await worker.fetch(ask(), env);

    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: 'service_failed' });
    expect(service.mock.calls[0][1]!.redirect).toBe('manual');
  });

  it('gives up on a service that does not answer', async () => {
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      expect(ms).toBe(15_000);
      return AbortSignal.abort();
    });
    service.mockImplementation(async (_url, init) => {
      init!.signal!.throwIfAborted();
      return new Response();
    });

    expect((await worker.fetch(ask(), env)).status).toBe(504);
  });
});
