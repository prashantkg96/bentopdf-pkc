import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'fs';
import { join, resolve } from 'path';
import {
  initMySignatures,
  quotaLine,
  MESSAGES,
} from '../js/logic/my-signatures-page';
import type { ExtractorLike } from '../js/utils/signature-drawing';

// The page's own markup, so a renamed id in the HTML fails here.
const html = readFileSync(
  join(resolve(__dirname, '../..'), 'src/pages/my-signatures.html'),
  'utf8'
);
const body = html
  .slice(html.indexOf('<body'), html.indexOf('{{> footer }}'))
  .replace(/^<body[^>]*>/, '')
  .replace('{{> navbar }}', '');

/** A stand-in for pdf.js's SignatureExtractor: the outlines survive a round trip. */
const extractor: ExtractorLike = {
  processDrawnLines: ({ lines, areContours }) =>
    lines.curves.length
      ? {
          outline: { viewBox: '0 0 1 1', toSVGPath: () => 'M0 0L1 1' },
          newCurves: lines.curves.map((c) => Array.from(c.points)),
          areContours,
          thickness: lines.thickness ?? 0,
          width: lines.width,
          height: lines.height,
        }
      : null,
  extractContoursFromText: (text) =>
    text
      ? {
          outline: { viewBox: '0 0 1 1', toSVGPath: () => 'M0 0Z' },
          newCurves: [[text.length, 0, 1, 1]],
          areContours: true,
          thickness: 0,
          width: 300,
          height: 100,
        }
      : null,
  process: () => null,
  compressSignature: async (a) => btoa(JSON.stringify(a)),
  decompressSignature: async (d) => JSON.parse(atob(d)),
};
const dataFor = (text: string) =>
  btoa(
    JSON.stringify({
      outlines: [[text.length, 0, 1, 1]],
      areContours: true,
      thickness: 0,
      width: 300,
      height: 100,
    })
  );

type Row = { id: string; description: string; signatureData: string };

function fakeServer(
  opts: {
    signedIn?: boolean;
    off?: boolean;
    limit?: number | null;
    rows?: Row[];
  } = {}
) {
  const limit = opts.limit === undefined ? 2 : opts.limit;
  const rows: Row[] = opts.rows ?? [];
  const state = { listFails: false };
  let n = 100;
  const calls: string[] = [];
  const json = (b: unknown, status = 200) =>
    new Response(JSON.stringify(b), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  const fetchImpl = vi.fn(async (url: string, init: RequestInit = {}) => {
    const method = init.method || 'GET';
    calls.push(`${method} ${url}`);
    if (url === '/api/me') {
      return json({
        user:
          opts.signedIn === false ? null : { name: 'Ada', email: 'a@x.test' },
        csrf: 'tok',
        ...(opts.off ? { pdfSignaturesOff: true } : {}),
      });
    }
    if (method === 'GET') {
      if (state.listFails) return json({ error: 'Database error' }, 500);
      return json({ results: rows, limit, used: rows.length });
    }
    const del = url.match(/^\/api\/pdf\/signatures\/([^/]+)\/delete$/);
    if (del) {
      const i = rows.findIndex((r) => r.id === del[1]);
      if (i < 0) return json({ error: 'gone' }, 404);
      rows.splice(i, 1);
      return json({ ok: true });
    }
    const b = JSON.parse(String(init.body));
    const upd = url.match(/^\/api\/pdf\/signatures\/([^/]+)$/);
    if (upd) {
      const r = rows.find((x) => x.id === upd[1]);
      if (!r) return json({ error: 'That signature no longer exists.' }, 404);
      if (b.description !== undefined) r.description = b.description;
      if (b.signatureData !== undefined) r.signatureData = b.signatureData;
      return json({ ok: true, signature: r });
    }
    if (limit !== null && rows.length >= limit) {
      return json(
        { error: `You've saved ${rows.length} of ${limit} signatures.` },
        409
      );
    }
    const row = { id: `s${++n}`, ...b };
    rows.push(row);
    return json({ ok: true, signature: row }, 201);
  });
  return { fetchImpl, rows, calls, state };
}

const settle = async () => {
  for (let i = 0; i < 12; i++) await new Promise((r) => setTimeout(r, 0));
};
const el = <T extends HTMLElement>(sel: string) =>
  document.querySelector(sel) as T;
const status = () => el('#sig-status').textContent!.trim();
const names = () =>
  [...document.querySelectorAll('#sig-list .sig-name')].map(
    (n) => n.textContent
  );
const rowOf = (name: string) =>
  [...document.querySelectorAll<HTMLLIElement>('#sig-list li')].find(
    (li) => li.querySelector('.sig-name')?.textContent === name
  )!;
const buttonIn = (root: ParentNode, label: string) =>
  [...root.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => b.textContent === label
  )!;

async function open(server: ReturnType<typeof fakeServer>) {
  document.body.innerHTML = body;
  await initMySignatures(el('#my-signatures'), {
    fetchImpl: server.fetchImpl,
    loadExtractor: async () => extractor,
    loginHref: '/login?next=%2Ftoolkits%2Fpdf-tools%2Fmy-signatures',
  });
  await settle();
}

const two = (): Row[] => [
  { id: 'a', description: 'Full signature', signatureData: dataFor('Ada L') },
  { id: 'b', description: 'Initials', signatureData: dataFor('AL') },
];

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('My signatures: who can use it', () => {
  it('signed out: says why, offers Sign in coming back here, shows no list', async () => {
    const s = fakeServer({ signedIn: false });
    await open(s);
    expect(status()).toBe(MESSAGES.signedOut);
    const a = el<HTMLAnchorElement>('#sig-signin');
    expect(a.hidden).toBe(false);
    expect(a.getAttribute('href')).toBe(
      '/login?next=%2Ftoolkits%2Fpdf-tools%2Fmy-signatures'
    );
    expect(el('#sig-manage').hidden).toBe(true);
    expect(s.calls).toEqual(['GET /api/me']);
  });

  it('the dev site: says signatures are off there, and asks the API nothing', async () => {
    const s = fakeServer({ off: true });
    await open(s);
    expect(status()).toBe(MESSAGES.off);
    expect(el('#sig-manage').hidden).toBe(true);
    expect(el('#sig-signin').hidden).toBe(true);
    expect(s.calls).toEqual(['GET /api/me']);
  });

  it('a failed list says so with Try again, which then works', async () => {
    const s = fakeServer({ rows: two() });
    s.state.listFails = true;
    await open(s);
    expect(status()).toBe(MESSAGES.listFailed);
    expect(el('#sig-retry').hidden).toBe(false);
    s.state.listFails = false;
    el<HTMLButtonElement>('#sig-retry').click();
    await settle();
    expect(names()).toEqual(['Full signature', 'Initials']);
    expect(el('#sig-retry').hidden).toBe(true);
  });
});

describe('My signatures: the list', () => {
  it('shows each with its drawing, and the count; Add is off at the limit', async () => {
    await open(fakeServer({ rows: two() }));
    expect(names()).toEqual(['Full signature', 'Initials']);
    expect(document.querySelectorAll('#sig-list svg path')).toHaveLength(2);
    expect(status()).toBe('2 of 2 saved. To add another, delete one first.');
    expect(el<HTMLButtonElement>('#sig-add').disabled).toBe(true);
  });

  it('none yet: invites the first, Add on', async () => {
    await open(fakeServer());
    expect(status()).toBe(MESSAGES.noneYet);
    expect(el<HTMLButtonElement>('#sig-add').disabled).toBe(false);
  });

  it('no limit: says so', async () => {
    await open(fakeServer({ limit: null, rows: two() }));
    expect(status()).toBe('2 saved, no limit.');
  });

  it('quota lines', () => {
    expect(quotaLine({ used: 1, limit: 2 })).toBe('1 of 2 saved.');
    expect(quotaLine({ used: 1, limit: null })).toBe('1 saved, no limit.');
  });
});

describe('My signatures: rename and delete', () => {
  it('renames in place, on the server too', async () => {
    const s = fakeServer({ rows: two() });
    await open(s);
    buttonIn(rowOf('Initials'), 'Rename').click();
    const input =
      rowOf('Full signature').parentElement!.querySelector<HTMLInputElement>(
        'li input'
      )!;
    expect(input.value).toBe('Initials');
    input.value = '  PK  ';
    buttonIn(input.closest('li')!, 'Save').click();
    await settle();
    expect(names()).toEqual(['Full signature', 'PK']);
    expect(s.rows[1].description).toBe('PK');
    expect(s.rows[1].signatureData).toBe(dataFor('AL'));
  });

  it('an empty name is refused before anything is sent; Cancel puts it back', async () => {
    const s = fakeServer({ rows: two() });
    await open(s);
    buttonIn(rowOf('Initials'), 'Rename').click();
    const li = document.querySelectorAll<HTMLLIElement>('#sig-list li')[1];
    li.querySelector<HTMLInputElement>('input')!.value = '   ';
    buttonIn(li, 'Save').click();
    await settle();
    expect(li.querySelector('.sig-row-msg')!.textContent).toBe(
      MESSAGES.nameNeeded
    );
    expect(s.calls.filter((c) => c.startsWith('POST'))).toEqual([]);
    buttonIn(li, 'Cancel').click();
    await settle();
    expect(names()).toEqual(['Full signature', 'Initials']);
  });

  it('deletes only after a second Delete; Keep changes nothing', async () => {
    const s = fakeServer({ rows: two() });
    await open(s);
    buttonIn(rowOf('Full signature'), 'Delete').click();
    let li = document.querySelector<HTMLLIElement>('#sig-list li')!;
    expect(li.querySelector('.sig-row-msg')!.textContent).toMatch(
      /^Delete “Full signature”\?/
    );
    buttonIn(li, 'Keep').click();
    await settle();
    expect(s.rows).toHaveLength(2);
    buttonIn(rowOf('Full signature'), 'Delete').click();
    li = document.querySelector<HTMLLIElement>('#sig-list li')!;
    buttonIn(li, 'Delete').click();
    await settle();
    expect(names()).toEqual(['Initials']);
    expect(s.rows.map((r) => r.id)).toEqual(['b']);
    expect(status()).toBe('1 of 2 saved.');
    expect(el<HTMLButtonElement>('#sig-add').disabled).toBe(false);
  });

  it('a signature deleted on another device meanwhile: rename says so and it leaves the list', async () => {
    const s = fakeServer({ rows: two() });
    await open(s);
    s.rows.splice(1, 1);
    buttonIn(rowOf('Initials'), 'Rename').click();
    const li = document.querySelectorAll<HTMLLIElement>('#sig-list li')[1];
    li.querySelector<HTMLInputElement>('input')!.value = 'New';
    buttonIn(li, 'Save').click();
    await settle();
    expect(li.querySelector('.sig-row-msg')!.textContent).toMatch(
      /was deleted, perhaps on another device/
    );
  });
});

describe('My signatures: add and replace', () => {
  it('adds a typed one, named after the text unless a name is given', async () => {
    const s = fakeServer();
    await open(s);
    el<HTMLButtonElement>('#sig-add').click();
    expect(el('#sig-editor').hidden).toBe(false);
    expect(el('#sig-editor-title').textContent).toBe('Add a signature');
    el<HTMLButtonElement>('#sig-tab-type').click();
    expect(el('#sig-panel-type').hidden).toBe(false);
    expect(el('#sig-panel-draw').hidden).toBe(true);
    el<HTMLInputElement>('#sig-type').value = 'Ada Lovelace';
    el<HTMLButtonElement>('#sig-save').click();
    await settle();
    expect(s.rows.map((r) => r.description)).toEqual(['Ada Lovelace']);
    expect(JSON.parse(atob(s.rows[0].signatureData))).toMatchObject({
      areContours: true,
      outlines: [[12, 0, 1, 1]],
    });
    expect(el('#sig-editor').hidden).toBe(true);
    expect(names()).toEqual(['Ada Lovelace']);

    el<HTMLButtonElement>('#sig-add').click();
    el<HTMLButtonElement>('#sig-tab-type').click();
    el<HTMLInputElement>('#sig-type').value = 'AL';
    el<HTMLInputElement>('#sig-name').value = 'Initials';
    el<HTMLButtonElement>('#sig-save').click();
    await settle();
    expect(names()).toEqual(['Ada Lovelace', 'Initials']);
    expect(el<HTMLButtonElement>('#sig-add').disabled).toBe(true);
  });

  it('says what is missing instead of saving nothing', async () => {
    const s = fakeServer();
    await open(s);
    el<HTMLButtonElement>('#sig-add').click();
    el<HTMLButtonElement>('#sig-save').click();
    await settle();
    expect(el('#sig-editor-error').textContent).toBe(MESSAGES.emptyDrawing);
    el<HTMLButtonElement>('#sig-tab-type').click();
    el<HTMLButtonElement>('#sig-save').click();
    await settle();
    expect(el('#sig-editor-error').textContent).toBe(MESSAGES.emptyText);
    el<HTMLButtonElement>('#sig-tab-upload').click();
    el<HTMLButtonElement>('#sig-save').click();
    await settle();
    expect(el('#sig-editor-error').textContent).toBe(MESSAGES.emptyPicture);
    expect(s.calls.filter((c) => c.startsWith('POST'))).toEqual([]);
  });

  it('replaces the drawing, keeping its place and name, even at the limit', async () => {
    const s = fakeServer({ rows: two() });
    await open(s);
    buttonIn(rowOf('Initials'), 'Replace').click();
    expect(el('#sig-editor-title').textContent).toBe('Replace “Initials”');
    expect(el('#sig-save').textContent).toBe('Replace');
    expect(el<HTMLInputElement>('#sig-name').value).toBe('Initials');
    el<HTMLButtonElement>('#sig-tab-type').click();
    el<HTMLInputElement>('#sig-type').value = 'PKC';
    el<HTMLButtonElement>('#sig-save').click();
    await settle();
    expect(s.rows.map((r) => r.id)).toEqual(['a', 'b']);
    expect(s.rows[1].description).toBe('Initials');
    expect(JSON.parse(atob(s.rows[1].signatureData)).outlines).toEqual([
      [3, 0, 1, 1],
    ]);
    const update = s.fetchImpl.mock.calls.find(
      ([url]) => url === '/api/pdf/signatures/b'
    )!;
    expect(Object.keys(JSON.parse(String(update[1]!.body)))).toEqual([
      'signatureData',
    ]);
    expect(names()).toEqual(['Full signature', 'Initials']);
  });

  it('the server’s refusal is shown, and the editor stays open', async () => {
    const s = fakeServer({ rows: [two()[0]] });
    await open(s);
    s.rows.push(two()[1]); // another device filled the account meanwhile
    el<HTMLButtonElement>('#sig-add').click();
    el<HTMLButtonElement>('#sig-tab-type').click();
    el<HTMLInputElement>('#sig-type').value = 'Third';
    el<HTMLButtonElement>('#sig-save').click();
    await settle();
    expect(el('#sig-editor-error').textContent).toMatch(
      /saved 2 of 2 signatures\. Delete one/
    );
    expect(el('#sig-editor').hidden).toBe(false);
    expect(s.rows).toHaveLength(2);
  });

  it('Cancel closes the editor without saving', async () => {
    const s = fakeServer();
    await open(s);
    el<HTMLButtonElement>('#sig-add').click();
    el<HTMLButtonElement>('#sig-cancel').click();
    expect(el('#sig-editor').hidden).toBe(true);
    expect(el('#sig-add').hidden).toBe(false);
    expect(s.rows).toHaveLength(0);
  });
});
