import { beforeEach, describe, expect, it, vi } from 'vitest';

// Files passed from one tool page to another (js/wrong-file.ts) are deleted by
// the next page that loads. The flag that says files are waiting must outlast
// them: a page closed while it was picking files up used to leave them for good,
// because the flag had gone first and nothing looked again.

const FLAG = 'pkc-handoff';
const pdf = () => new File(['x'], 'bank.pdf', { type: 'application/pdf' });

/** One-record IndexedDB: `finish: false` is a page closed before it finished. */
function fakeDb(record: unknown, { finish = true } = {}) {
  const box = {
    record,
    flagWhenDeleted: null as string | null,
    deleteAsked: false,
  };
  const later = (f: () => void) => setTimeout(f, 0);
  const store = {
    get: () => ({ result: box.record }),
    delete: () => {
      box.deleteAsked = true;
      if (!finish) return;
      box.flagWhenDeleted = localStorage.getItem(FLAG);
      box.record = undefined;
    },
  };
  const db = {
    close: () => {},
    transaction: () => {
      const tx = { objectStore: () => store, oncomplete: () => {} };
      if (finish) later(() => tx.oncomplete());
      return tx;
    },
  };
  vi.stubGlobal('indexedDB', {
    open: () => {
      const req = { result: db, onsuccess: () => {} };
      later(() => req.onsuccess());
      return req;
    },
  });
  return box;
}

const flag = () => localStorage.getItem(FLAG);
const settle = () => new Promise((r) => setTimeout(r, 30));

async function openPage(slug: string) {
  window.history.replaceState({}, '', `/${slug}.html`);
  vi.resetModules();
  await import('@/js/wrong-file');
}

beforeEach(() => {
  localStorage.clear();
  document.body.innerHTML = '';
  localStorage.setItem(FLAG, 'merge-pdf');
});

const waiting = () => ({ to: 'merge-pdf', files: [pdf()], at: Date.now() });

describe('files passed between tools', () => {
  it('are deleted by the next page, whichever it is, and then the flag', async () => {
    const box = fakeDb(waiting());
    await openPage('split-pdf');
    await vi.waitFor(() => expect(flag()).toBeNull());
    expect(box.record).toBeUndefined();
    expect(box.flagWhenDeleted).toBe('merge-pdf');
  });

  it('are still looked for when the page was closed while picking them up', async () => {
    const closed = fakeDb(waiting(), { finish: false });
    await openPage('merge-pdf');
    await vi.waitFor(() => expect(closed.deleteAsked).toBe(true));
    await settle();
    expect(closed.record).toBeDefined();
    expect(flag()).toBe('merge-pdf');

    const next = fakeDb(closed.record);
    await openPage('split-pdf');
    await vi.waitFor(() => expect(flag()).toBeNull());
    expect(next.record).toBeUndefined();
  });

  it('a flag with no files behind it is taken down', async () => {
    fakeDb(undefined);
    await openPage('merge-pdf');
    await vi.waitFor(() => expect(flag()).toBeNull());
  });
});
