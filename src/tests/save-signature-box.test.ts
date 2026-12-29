// PKC: Sign PDF keeps a signature only when "Save signature" is ticked, and the
// box starts unticked. The box lives in the viewer's own pdf.js, so this runs the
// viewer's SignatureManager with the viewer's own dialog, and will fail if a
// pdf.js upgrade brings the ticked box back.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  AccountSignatureStorage,
  withFallback,
  type SignatureStorageLike,
} from '../js/utils/account-signatures';

const viewer = resolve(process.cwd(), 'public/pdfjs-viewer');
const page = readFileSync(resolve(viewer, 'viewer.html'), 'utf8');
// Whichever file the viewer's page really loads.
const script = page.match(/<script src="(viewer[^"]*\.mjs)"/)?.[1] ?? '';
// A checkout on Windows ends its lines with \r\n; classSource() looks for \n.
const code = readFileSync(resolve(viewer, script), 'utf8').replaceAll(
  '\r\n',
  '\n'
);

/** One top-level class out of the viewer's bundle. */
function classSource(name: string): string {
  const from = code.indexOf(`\nclass ${name} {`);
  const to = code.indexOf('\n}\n', from);
  if (from < 0 || to < 0) throw new Error(`no ${name} in ${script}`);
  return code.slice(from, to + 2);
}

const SVG = 'http://www.w3.org/2000/svg';
const OUTLINE = {
  newCurves: [[0, 0, 1, 1]],
  areContours: false,
  thickness: 1,
  width: 10,
  height: 10,
};

function loadManager() {
  return new Function(
    'stopEvent',
    'SupportedImageMimeTypes',
    'SignatureExtractor',
    'DOMSVGFactory',
    'EditDescriptionDialog',
    'DEFAULT_HEIGHT_IN_PAGE',
    `${classSource('SignatureManager')}\nreturn SignatureManager;`
  )(
    () => {},
    ['image/png'],
    {
      compressSignature: async () => 'QUJD',
      processDrawnLines: () => ({
        outline: { viewBox: '0 0 1 1', toSVGPath: () => '' },
      }),
    },
    class {
      create = () => document.createElementNS(SVG, 'svg');
      createElement = (n: string) => document.createElementNS(SVG, n);
    },
    class {},
    40
  );
}

const el = <T extends HTMLElement>(id: string) =>
  document.getElementById(id) as T;
const box = () => el<HTMLInputElement>('addSignatureSaveCheckbox');

function openSignPdf(storage: SignatureStorageLike) {
  const parsed = new DOMParser().parseFromString(page, 'text/html');
  document.body.append(
    document.importNode(parsed.getElementById('addSignatureDialog')!, true)
  );
  const toolbar = document.createElement('div');
  const addNew = document.createElement('button');
  toolbar.append(addNew);
  document.body.append(toolbar);
  const description = el('addSignatureDescription');
  const dialog = el('addSignatureDialog');
  const Manager = loadManager();
  const manager = new Manager(
    {
      dialog,
      description,
      panels: el('addSignatureActionContainer'),
      typeButton: el('addSignatureTypeButton'),
      typeInput: el('addSignatureTypeInput'),
      drawButton: el('addSignatureDrawButton'),
      drawSVG: el('addSignatureDraw'),
      drawPlaceholder: el('addSignatureDrawPlaceholder'),
      drawThickness: el('addSignatureDrawThickness'),
      imageButton: el('addSignatureImageButton'),
      imageSVG: el('addSignatureImage'),
      imagePlaceholder: el('addSignatureImagePlaceholder'),
      imagePicker: el('addSignatureFilePicker'),
      imagePickerLink: el('addSignatureImageBrowse'),
      clearButton: el('clearSignatureButton'),
      saveContainer: el('addSignatureSaveContainer'),
      saveCheckbox: box(),
      errorBar: el('addSignatureError'),
      errorTitle: el('addSignatureErrorTitle'),
      errorDescription: el('addSignatureErrorDescription'),
      errorCloseButton: el('addSignatureErrorCloseButton'),
      cancelButton: el('addSignatureCancelButton'),
      addButton: el('addSignatureAddButton'),
    },
    {},
    addNew,
    {
      register() {},
      open: async () => {},
      closeIfActive: () => dialog.dispatchEvent(new Event('close')),
    },
    { get: async () => 'Signature' },
    storage,
    { _on() {}, dispatch() {} }
  );
  const placed = vi.fn();
  return {
    placed,
    open: () =>
      manager.open({
        uiManager: { removeEditListeners() {}, addEditListeners() {} },
        editor: {
          _drawId: 1,
          getFromText: () => OUTLINE,
          addSignature: placed,
          remove() {},
        },
      }),
    async typeAndAdd(name: string) {
      const before = placed.mock.calls.length;
      const input = el<HTMLInputElement>('addSignatureTypeInput');
      input.value = name;
      input.dispatchEvent(new Event('input'));
      el('addSignatureAddButton').click();
      await vi.waitFor(() => expect(placed.mock.calls.length).toBe(before + 1));
    },
  };
}

/** The account's storage as Sign PDF builds it, over a stand-in server. */
function signedIn(posts: unknown[], browser: SignatureStorageLike) {
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status });
  return withFallback(
    new AccountSignatureStorage(
      { name: 'Ada', email: 'ada@example.test', csrf: 'tok' },
      async (_url, init) => {
        if (init?.method !== 'POST') {
          return json({ results: [], limit: 2, used: 0 });
        }
        const sent = JSON.parse(String(init.body));
        posts.push(sent);
        return json({ ok: true, signature: { id: 's1', ...sent } }, 201);
      }
    ),
    browser
  );
}

function signedOut(kept: unknown[], full = false): SignatureStorageLike {
  return {
    getAll: async () => new Map(),
    isFull: async () => full,
    size: async () => kept.length,
    create: async (data) => String(kept.push(data)),
    delete: async () => true,
  };
}

describe('the Save signature box in Sign PDF', () => {
  let kept: unknown[];
  let posts: unknown[];
  beforeEach(() => {
    kept = [];
    posts = [];
    document.body.innerHTML = '';
  });

  for (const who of ['signed in', 'signed out'] as const) {
    const storage = () =>
      who === 'signed in' ? signedIn(posts, signedOut(kept)) : signedOut(kept);

    it(`starts unticked, and Add then keeps nothing (${who})`, async () => {
      const sign = openSignPdf(storage());
      await sign.open();
      expect(box().checked).toBe(false);
      await sign.typeAndAdd('Ada');
      expect(sign.placed).toHaveBeenCalledTimes(1);
      expect([posts, kept]).toEqual([[], []]);
    });

    it(`keeps one when ticked, then starts unticked again (${who})`, async () => {
      const sign = openSignPdf(storage());
      await sign.open();
      box().checked = true;
      await sign.typeAndAdd('Ada');
      const saved = [{ description: 'Ada', signatureData: 'QUJD' }];
      expect([posts, kept]).toEqual(
        who === 'signed in' ? [saved, []] : [[], saved]
      );
      await sign.open();
      expect(box().checked).toBe(false);
      await sign.typeAndAdd('Ada again');
      expect(posts.length + kept.length).toBe(1);
    });
  }

  it('has a name no browser has kept the ticked box under', () => {
    expect(script).not.toBe('viewer.mjs');
  });

  it('stays unticked and greyed when there is no room', async () => {
    const sign = openSignPdf(signedOut(kept, true));
    await sign.open();
    await sign.typeAndAdd('Ada');
    expect(box().checked).toBe(false);
    expect(box().disabled).toBe(true);
    expect(kept).toEqual([]);
  });
});
