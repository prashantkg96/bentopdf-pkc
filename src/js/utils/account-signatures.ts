// PKC: saved signatures on the visitor's account, for Sign PDF.
//
// pdf.js keeps "saved signatures" in this browser's localStorage (up to 5).
// When someone is signed in to the main site, this replaces that storage with
// the account API (/api/pdf/signatures, in the PKC_In Worker on this same
// origin), so their signatures follow them to any device. An ordinary account
// keeps 2; admins and accounts holding the "pdf-signatures" grant have no limit.
// The server decides the limit and reports it with the list.
//
// Signed-out visitors, or a failed account lookup, keep pdf.js's own
// browser-only storage exactly as before.
//
// The viewer asks for its storage through window.parent.pkcCreateSignatureStorage
// (a one-line hook in public/pdfjs-viewer/viewer.mjs), and pdf.js's own UI does
// the rest: the "Save signature" checkbox decides whether a new signature is
// stored, each saved signature has a delete button, and the checkbox is
// disabled with a warning once the limit is reached.

export interface StoredSignature {
  description: string;
  signatureData: string;
}

/** The subset of pdf.js's SignatureStorage that its SignatureManager calls. */
export interface SignatureStorageLike {
  getAll(): Promise<Map<string, StoredSignature>>;
  isFull(): Promise<boolean>;
  size(): Promise<number>;
  create(data: StoredSignature): Promise<string | null>;
  delete(uuid: string): Promise<boolean>;
}

export interface Account {
  name: string;
  email: string;
  csrf: string;
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export const SIGNATURES_URL = '/api/pdf/signatures';
const ME_URL = '/api/me';

/**
 * The line shown where saved signatures are switched off: the main site's dev
 * Worker says so on /api/me (`pdfSignaturesOff`), and its API refuses too.
 */
export const SIGNATURES_OFF_NOTE =
  'Saved signatures are turned off on the dev site. Signatures you save stay in this browser only.';

export interface SiteState {
  /** The signed-in account, or null when signed out or the lookup fails. */
  account: Account | null;
  /** True where the site has switched account signatures off (dev). */
  signaturesOff: boolean;
}

/** One /api/me read: who is signed in, and whether saved signatures are on. */
export async function fetchSiteState(
  fetchImpl: FetchLike = fetch
): Promise<SiteState> {
  try {
    const res = await fetchImpl(ME_URL, {
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return { account: null, signaturesOff: false };
    const me = await res.json();
    const signaturesOff = !!(me && me.pdfSignaturesOff === true);
    if (!me || !me.user || typeof me.csrf !== 'string') {
      return { account: null, signaturesOff };
    }
    return {
      account: {
        name: String(me.user.name || me.user.email || 'your account'),
        email: String(me.user.email || ''),
        csrf: me.csrf,
      },
      signaturesOff,
    };
  } catch {
    return { account: null, signaturesOff: false };
  }
}

/** The signed-in account, or null when signed out or the lookup fails. */
export async function fetchAccount(
  fetchImpl: FetchLike = fetch
): Promise<Account | null> {
  return (await fetchSiteState(fetchImpl)).account;
}

export interface QuotaState {
  used: number;
  /** null = no limit */
  limit: number | null;
}

/**
 * Account-backed storage. `onChange` hears the count after every load, save
 * and delete, so the page can say "1 of 2 saved".
 */
export class AccountSignatureStorage implements SignatureStorageLike {
  private signatures: Map<string, StoredSignature> | null = null;
  private limit: number | null = null;
  private loading: Promise<Map<string, StoredSignature>> | null = null;
  // Never call the passed-in function as `this.something(...)`: the browser's
  // fetch throws "Illegal invocation" when `this` is not the window.
  private readonly fetchImpl: FetchLike;

  constructor(
    private account: Account,
    fetchFn: FetchLike = (input, init) => fetch(input, init),
    private onChange: (q: QuotaState) => void = () => {},
    private refreshCsrf: () => Promise<string | null> = async () =>
      (await fetchAccount(fetchFn))?.csrf ?? null
  ) {
    this.fetchImpl = (input, init) => fetchFn(input, init);
  }

  private notify() {
    this.onChange({ used: this.signatures?.size ?? 0, limit: this.limit });
  }

  async getAll(): Promise<Map<string, StoredSignature>> {
    if (this.signatures) return this.signatures;
    this.loading ||= (async () => {
      const res = await this.fetchImpl(SIGNATURES_URL, {
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) throw new Error(`signatures list: HTTP ${res.status}`);
      const body = await res.json();
      const map = new Map<string, StoredSignature>();
      for (const r of body.results || []) {
        if (
          r &&
          typeof r.id === 'string' &&
          typeof r.signatureData === 'string'
        ) {
          map.set(r.id, {
            description: String(r.description || ''),
            signatureData: r.signatureData,
          });
        }
      }
      this.limit = typeof body.limit === 'number' ? body.limit : null;
      this.signatures = map;
      this.notify();
      return map;
    })().finally(() => {
      this.loading = null;
    });
    return this.loading;
  }

  async size(): Promise<number> {
    return (await this.getAll()).size;
  }

  async isFull(): Promise<boolean> {
    const n = await this.size();
    return this.limit !== null && n >= this.limit;
  }

  /** POST with this session's CSRF token, refreshing it once if it went stale. */
  private async write(path: string, body?: unknown): Promise<Response> {
    const send = () =>
      this.fetchImpl(path, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': this.account.csrf,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    let res = await send();
    if (res.status === 403) {
      const stale = await res
        .clone()
        .json()
        .then((b) => !!b?.csrfStale)
        .catch(() => false);
      const fresh = stale ? await this.refreshCsrf() : null;
      if (fresh) {
        this.account = { ...this.account, csrf: fresh };
        res = await send();
      }
    }
    return res;
  }

  async create(data: StoredSignature): Promise<string | null> {
    const map = await this.getAll();
    if (await this.isFull()) return null;
    const res = await this.write(SIGNATURES_URL, {
      description: data.description,
      signatureData: data.signatureData,
    });
    if (res.status === 409) {
      // Another tab or device filled the quota meanwhile: take the server's view.
      this.signatures = null;
      await this.getAll().catch((): void => undefined);
      return null;
    }
    if (!res.ok) {
      console.warn('[signatures] could not save to the account:', res.status);
      return null;
    }
    const saved = (await res.json())?.signature;
    if (!saved || typeof saved.id !== 'string') return null;
    map.set(saved.id, {
      description: String(saved.description ?? data.description),
      signatureData: data.signatureData,
    });
    this.notify();
    return saved.id;
  }

  async delete(uuid: string): Promise<boolean> {
    const map = await this.getAll();
    if (!map.has(uuid)) return false;
    const res = await this.write(
      `${SIGNATURES_URL}/${encodeURIComponent(uuid)}/delete`
    );
    // 404: already deleted elsewhere. Either way it is gone from the account.
    if (!res.ok && res.status !== 404) {
      console.warn(
        '[signatures] could not delete from the account:',
        res.status
      );
      return false;
    }
    map.delete(uuid);
    this.notify();
    return true;
  }
}

/**
 * Use `primary` until it fails once (offline, session expired mid-visit), then
 * `fallback` (pdf.js's browser storage) for the rest of the visit, so the
 * signature dialog keeps working instead of throwing inside pdf.js.
 */
export function withFallback(
  primary: SignatureStorageLike,
  fallback: SignatureStorageLike,
  onFallback: (err: unknown) => void = () => {}
): SignatureStorageLike {
  let failed = false;
  const use =
    <K extends keyof SignatureStorageLike>(k: K) =>
    async (...args: Parameters<SignatureStorageLike[K]>) => {
      if (!failed) {
        try {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          return await (primary[k] as any)(...args);
        } catch (err) {
          failed = true;
          onFallback(err);
        }
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return (fallback[k] as any)(...args);
    };
  return {
    getAll: use('getAll'),
    isFull: use('isFull'),
    size: use('size'),
    create: use('create'),
    delete: use('delete'),
  } as SignatureStorageLike;
}

/** The pdf.js "limit reached" line, which otherwise says "5". */
export function limitMessage(limit: number): string {
  return `You’ve reached the limit of ${limit} signatures saved to your account. Remove one to save another.`;
}

const keptLimitText = new WeakMap<Element, string>();

/**
 * Make pdf.js's "limit reached" element say the account's limit, and keep it
 * saying so. pdf.js translates its dialogs asynchronously: when the quota
 * arrives while that translation is still in flight (the usual case on page
 * load), the translation lands afterwards and puts "5" back over our text.
 */
export function keepLimitMessage(el: Element, limit: number): void {
  el.removeAttribute('data-l10n-id');
  const restore = () => {
    const text = keptLimitText.get(el);
    if (text !== undefined && el.textContent !== text) el.textContent = text;
  };
  if (!keptLimitText.has(el)) {
    const Observer = el.ownerDocument.defaultView?.MutationObserver;
    new (Observer ?? MutationObserver)(restore).observe(el, {
      childList: true,
      characterData: true,
      subtree: true,
    });
  }
  keptLimitText.set(el, limitMessage(limit));
  restore();
}

/** The status line under the viewer. */
export function quotaNote(
  account: Account | null,
  q: QuotaState | null,
  signaturesOff = false
): string {
  if (signaturesOff) return SIGNATURES_OFF_NOTE;
  if (!account) {
    return 'Sign in to keep up to 2 signatures on your account and use them on any device. Signed out, saved signatures stay in this browser only.';
  }
  if (!q) return `Signed in as ${account.name}. Loading your saved signatures…`;
  if (q.limit === null) {
    return `Signed in as ${account.name}: signatures you save are kept on your account (${q.used} saved, no limit).`;
  }
  const room =
    q.used >= q.limit
      ? ' To save another, delete one from the signature list.'
      : '';
  return `Signed in as ${account.name}: signatures you save are kept on your account (${q.used} of ${q.limit} saved).${room}`;
}
