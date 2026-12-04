import { describe, it, expect, vi } from 'vitest';
import {
  AccountSignatureStorage,
  fetchAccount,
  fetchSiteState,
  SIGNATURES_OFF_NOTE,
  quotaNote,
  limitMessage,
  keepLimitMessage,
  withFallback,
  type SignatureStorageLike,
  type StoredSignature,
} from '../js/utils/account-signatures';

const DATA = 'eJzLSM3JyVcozy/KSQEAGgQEXQ==';

/** A stand-in for /api/pdf/signatures: 2 per account unless `limit` is null. */
function fakeServer(opts: { limit?: number | null; csrf?: string } = {}) {
  const limit = opts.limit === undefined ? 2 : opts.limit;
  let csrf = opts.csrf ?? 'tok';
  const rows: { id: string; description: string; signatureData: string }[] = [];
  let n = 0;
  const calls: string[] = [];
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  const fetchImpl = vi.fn(async (url: string, init: RequestInit = {}) => {
    const method = init.method || 'GET';
    calls.push(`${method} ${url}`);
    if (url === '/api/me') {
      return json({ user: { name: 'Ada', email: 'ada@example.test' }, csrf });
    }
    if (method === 'GET' && url === '/api/pdf/signatures') {
      return json({ results: rows, limit, used: rows.length });
    }
    const sent = (init.headers as Record<string, string>)['X-CSRF-Token'];
    if (sent !== csrf) return json({ error: 'stale', csrfStale: true }, 403);
    const del = url.match(/^\/api\/pdf\/signatures\/([^/]+)\/delete$/);
    if (del) {
      const i = rows.findIndex((r) => r.id === decodeURIComponent(del[1]));
      if (i < 0) return json({ error: 'gone' }, 404);
      rows.splice(i, 1);
      return json({ ok: true });
    }
    const body = JSON.parse(String(init.body));
    if (limit !== null && rows.length >= limit) {
      return json({ error: 'full', used: rows.length, limit }, 409);
    }
    const row = { id: `s${++n}`, ...body };
    rows.push(row);
    return json({ ok: true, signature: row }, 201);
  });
  return {
    fetchImpl,
    rows,
    calls,
    rotateCsrf: (v: string) => (csrf = v),
  };
}

const account = { name: 'Ada', email: 'ada@example.test', csrf: 'tok' };
const sig = (d: string): StoredSignature => ({
  description: d,
  signatureData: DATA,
});

describe('saved signatures switched off on the site (dev)', () => {
  const me = (body: unknown) => async () =>
    new Response(JSON.stringify(body), { status: 200 });

  it('reads pdfSignaturesOff from /api/me, signed out and signed in', async () => {
    expect(
      await fetchSiteState(me({ user: null, pdfSignaturesOff: true }))
    ).toEqual({
      account: null,
      signaturesOff: true,
    });
    const inState = await fetchSiteState(
      me({
        user: { name: 'Ada', email: 'a@x.test' },
        csrf: 't',
        pdfSignaturesOff: true,
      })
    );
    expect(inState.signaturesOff).toBe(true);
    expect(inState.account?.name).toBe('Ada');
  });

  it('is on when /api/me says nothing (production), or fails', async () => {
    expect((await fetchSiteState(me({ user: null }))).signaturesOff).toBe(
      false
    );
    expect(
      (await fetchSiteState(async () => Promise.reject(new Error('offline'))))
        .signaturesOff
    ).toBe(false);
  });

  it('the note says so, signed in or out, and nothing about signing in', () => {
    expect(quotaNote(null, null, true)).toBe(SIGNATURES_OFF_NOTE);
    expect(quotaNote(account, { used: 1, limit: 2 }, true)).toBe(
      SIGNATURES_OFF_NOTE
    );
    expect(SIGNATURES_OFF_NOTE).toMatch(/turned off on the dev site/);
  });
});

describe('saved signatures on the account', () => {
  it('reads who is signed in, and treats signed-out as null', async () => {
    const s = fakeServer();
    expect(await fetchAccount(s.fetchImpl)).toEqual({
      name: 'Ada',
      email: 'ada@example.test',
      csrf: 'tok',
    });
    const out = async () =>
      new Response(JSON.stringify({ user: null }), { status: 200 });
    expect(await fetchAccount(out)).toBeNull();
    expect(
      await fetchAccount(async () => Promise.reject(new Error('offline')))
    ).toBeNull();
  });

  it('saves two, then reports full, as the server says', async () => {
    const s = fakeServer();
    const seen: unknown[] = [];
    const st = new AccountSignatureStorage(account, s.fetchImpl, (q) =>
      seen.push(q)
    );
    expect(await st.isFull()).toBe(false);
    expect(await st.create(sig('Full name'))).toBe('s1');
    expect(await st.create(sig('Initials'))).toBe('s2');
    expect(await st.isFull()).toBe(true);
    expect(await st.create(sig('Third'))).toBeNull();
    expect(s.rows).toHaveLength(2);
    expect(seen.at(-1)).toEqual({ used: 2, limit: 2 });
    expect([...(await st.getAll()).values()].map((v) => v.description)).toEqual(
      ['Full name', 'Initials']
    );
  });

  it('deleting frees a slot, on the server too', async () => {
    const s = fakeServer();
    const st = new AccountSignatureStorage(account, s.fetchImpl);
    await st.create(sig('A'));
    await st.create(sig('B'));
    expect(await st.delete('s1')).toBe(true);
    expect(s.rows.map((r) => r.id)).toEqual(['s2']);
    expect(await st.isFull()).toBe(false);
    expect(await st.delete('nope')).toBe(false);
  });

  it('a signature already deleted on another device still disappears here', async () => {
    const s = fakeServer();
    const st = new AccountSignatureStorage(account, s.fetchImpl);
    await st.create(sig('A'));
    s.rows.length = 0;
    expect(await st.delete('s1')).toBe(true);
    expect(await st.size()).toBe(0);
  });

  it('an unlimited account is never full', async () => {
    const s = fakeServer({ limit: null });
    const st = new AccountSignatureStorage(account, s.fetchImpl);
    for (let i = 0; i < 6; i++) await st.create(sig(`S${i}`));
    expect(await st.isFull()).toBe(false);
    expect(await st.size()).toBe(6);
  });

  it('a stale CSRF token is refreshed once and the save goes through', async () => {
    const s = fakeServer();
    s.rotateCsrf('fresh');
    const st = new AccountSignatureStorage(account, s.fetchImpl);
    expect(await st.create(sig('A'))).toBe('s1');
    expect(s.calls.filter((c) => c === 'GET /api/me')).toHaveLength(1);
  });

  it('when another device filled the account meanwhile, it takes the server view', async () => {
    const s = fakeServer();
    const st = new AccountSignatureStorage(account, s.fetchImpl);
    await st.getAll();
    s.rows.push(
      { id: 'x1', description: 'Elsewhere 1', signatureData: DATA },
      { id: 'x2', description: 'Elsewhere 2', signatureData: DATA }
    );
    expect(await st.create(sig('Here'))).toBeNull();
    expect(await st.size()).toBe(2);
    expect(await st.isFull()).toBe(true);
  });

  it('falls back to browser storage if the account cannot be reached', async () => {
    const browser: SignatureStorageLike = {
      getAll: async () => new Map([['local', sig('In this browser')]]),
      isFull: async () => false,
      size: async () => 1,
      create: async () => 'local2',
      delete: async () => true,
    };
    const broken = new AccountSignatureStorage(account, async () => {
      throw new Error('offline');
    });
    const onFallback = vi.fn();
    const st = withFallback(broken, browser, onFallback);
    expect([...(await st.getAll()).keys()]).toEqual(['local']);
    expect(await st.create(sig('x'))).toBe('local2');
    expect(onFallback).toHaveBeenCalledTimes(1);
  });

  it('never calls fetch with itself as `this` (the browser throws Illegal invocation)', async () => {
    const s = fakeServer();
    const strict = function (this: unknown, url: string, init?: RequestInit) {
      if (this !== undefined && this !== globalThis) {
        throw new TypeError('Illegal invocation');
      }
      return s.fetchImpl(url, init);
    };
    const st = new AccountSignatureStorage(account, strict);
    expect(await st.create(sig('A'))).toBe('s1');
    expect(await st.delete('s1')).toBe(true);
  });

  it('says where signatures go', () => {
    expect(quotaNote(null, null)).toMatch(/^Sign in to keep up to 2/);
    expect(quotaNote(account, { used: 1, limit: 2 })).toMatch(/1 of 2 saved/);
    expect(quotaNote(account, { used: 7, limit: null })).toMatch(
      /7 saved, no limit/
    );
    expect(limitMessage(2)).toMatch(/limit of 2 signatures/);
  });

  it('keeps the account limit in the warning when pdf.js translates late', async () => {
    const el = document.createElement('span');
    el.setAttribute(
      'data-l10n-id',
      'pdfjs-editor-add-signature-save-warning-message'
    );
    document.body.append(el);
    keepLimitMessage(el, 2);
    expect(el.hasAttribute('data-l10n-id')).toBe(false);
    expect(el.textContent).toBe(limitMessage(2));

    // pdf.js's in-flight translation lands after ours.
    el.textContent = 'You’ve reached the limit of 5 saved signatures.';
    await new Promise((r) => setTimeout(r, 0));
    expect(el.textContent).toBe(limitMessage(2));

    // A later quota (another limit) still wins, with a single observer.
    keepLimitMessage(el, 3);
    expect(el.textContent).toBe(limitMessage(3));
    el.textContent = '5';
    await new Promise((r) => setTimeout(r, 0));
    expect(el.textContent).toBe(limitMessage(3));
    el.remove();
  });
});
