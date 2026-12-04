// PKC: My signatures (/toolkits/pdf-tools/my-signatures), reached from the
// profile menu. Add, rename, replace and delete the signatures saved to the
// account, without opening a PDF. Sign PDF offers the same ones in its
// signature list (src/js/logic/sign-pdf-page.ts), because both read and write
// /api/pdf/signatures and both make signatures with pdf.js's own
// SignatureExtractor (src/js/utils/signature-drawing.ts).
//
// Asked for on 2026-12-04; the plan is docs/PLAN-2026-12-my-signatures.md in
// the PKC_In repo.

import {
  AccountSignatureStorage,
  fetchSiteState,
  type QuotaState,
  type StoredSignature,
} from '../utils/account-signatures.js';
import {
  compress,
  fromDrawing,
  fromPicture,
  fromText,
  loadExtractor,
  pictureOf,
  pictureOfSaved,
  signatureSvg,
  PICTURE_TYPES,
  type DrawnLines,
  type ExtractorLike,
  type OutlineData,
} from '../utils/signature-drawing.js';

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface PageDeps {
  fetchImpl?: FetchLike;
  loadExtractor?: () => Promise<ExtractorLike>;
  /** Where "Sign in" goes; the main site's login, coming back here. */
  loginHref?: string;
}

export const MESSAGES = {
  loading: 'Loading your saved signatures…',
  off: 'Saved signatures are turned off on the dev site, so there is nothing to manage here. Sign PDF keeps signatures in this browser instead.',
  signedOut:
    'Sign in to keep up to 2 signatures on your account and use them in Sign PDF on any device.',
  listFailed: 'Could not load your signatures just now.',
  toolsFailed:
    'Could not load the signature tools. Check your connection and reload the page.',
  noneYet: 'None saved yet. Add one to use it in Sign PDF.',
  emptyDrawing: 'Draw your signature first.',
  emptyText: 'Type your name first.',
  emptyPicture: 'Choose a picture of your signature first.',
  noSignatureInPicture:
    'No signature found in that picture. Try one with dark ink on a plain, light background.',
  pictureUnreadable: 'That picture could not be opened. Try a PNG or JPEG.',
  nameNeeded: 'Give the signature a name.',
};

export function quotaLine(q: QuotaState): string {
  if (q.limit === null) {
    return q.used === 1 ? '1 saved, no limit.' : `${q.used} saved, no limit.`;
  }
  const line = `${q.used} of ${q.limit} saved.`;
  return q.used >= q.limit ? `${line} To add another, delete one first.` : line;
}

const $ = <T extends HTMLElement>(root: ParentNode, sel: string) =>
  root.querySelector(sel) as T;

type Tab = 'draw' | 'type' | 'upload';

/** The page, wired to the elements in src/pages/my-signatures.html. */
export async function initMySignatures(
  root: HTMLElement,
  deps: PageDeps = {}
): Promise<void> {
  const fetchImpl: FetchLike =
    deps.fetchImpl ?? ((input, init) => fetch(input, init));
  const getExtractor = deps.loadExtractor ?? loadExtractor;
  const status = $<HTMLParagraphElement>(root, '#sig-status');
  const signIn = $<HTMLAnchorElement>(root, '#sig-signin');
  const manage = $<HTMLDivElement>(root, '#sig-manage');
  const list = $<HTMLUListElement>(root, '#sig-list');
  const addBtn = $<HTMLButtonElement>(root, '#sig-add');
  const retryBtn = $<HTMLButtonElement>(root, '#sig-retry');
  const editor = $<HTMLElement>(root, '#sig-editor');

  const say = (text: string) => (status.textContent = text);

  const { account, signaturesOff } = await fetchSiteState(fetchImpl);
  if (signaturesOff) {
    say(MESSAGES.off);
    return;
  }
  if (!account) {
    say(MESSAGES.signedOut);
    signIn.href =
      deps.loginHref ??
      `/login?next=${encodeURIComponent(window.location.pathname)}`;
    signIn.hidden = false;
    return;
  }

  const store = new AccountSignatureStorage(account, fetchImpl);
  const extractorReady: Promise<ExtractorLike | null> = getExtractor().catch(
    (err): null => {
      console.warn('[my-signatures] pdf.js did not load', err);
      return null;
    }
  );

  const showQuota = () => {
    const q = store.quota;
    addBtn.disabled = q.limit !== null && q.used >= q.limit;
    say(q.used === 0 ? MESSAGES.noneYet : quotaLine(q));
  };

  // ── The list ──────────────────────────────────────────────────────────
  async function render() {
    const map = await store.getAll();
    list.replaceChildren();
    for (const [id, sig] of map) list.append(row(id, sig));
    showQuota();
  }

  function row(id: string, sig: StoredSignature): HTMLLIElement {
    const li = document.createElement('li');
    li.className =
      'flex flex-col sm:flex-row sm:items-center gap-3 p-3 rounded-lg border border-gray-700 bg-gray-900';
    li.dataset.id = id;

    const paper = document.createElement('div');
    paper.className =
      'pkc-paper pkc-sig-ink rounded-md h-20 sm:w-48 shrink-0 flex items-center justify-center p-2';
    li.append(paper);
    void extractorReady.then(async (ex) => {
      const pic = ex ? await pictureOfSaved(ex, sig.signatureData) : null;
      if (pic) paper.replaceChildren(signatureSvg(pic, sig.description));
      else paper.textContent = '…';
    });

    const body = document.createElement('div');
    body.className = 'flex-1 min-w-0';
    const name = document.createElement('p');
    name.className = 'sig-name font-semibold text-white break-words';
    name.textContent = sig.description || 'Signature';
    const msg = document.createElement('p');
    msg.className = 'sig-row-msg text-sm text-gray-400';
    msg.setAttribute('role', 'status');
    body.append(name, msg);
    li.append(body);

    const actions = document.createElement('div');
    actions.className = 'sig-actions flex flex-wrap gap-2';
    actions.append(
      button('Rename', () => startRename(li, id, sig)),
      button('Replace', () => openEditor({ id, sig })),
      button('Delete', () => confirmDelete(li, id, sig), 'danger')
    );
    li.append(actions);
    return li;
  }

  function button(
    label: string,
    onClick: () => void,
    kind: 'plain' | 'danger' | 'primary' = 'plain'
  ): HTMLButtonElement {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.className =
      kind === 'primary'
        ? 'btn-gradient px-3 py-1.5 rounded-lg text-sm font-semibold text-white'
        : kind === 'danger'
          ? 'px-3 py-1.5 rounded-lg text-sm font-semibold border border-red-500 text-red-400 hover:bg-red-500/10'
          : 'px-3 py-1.5 rounded-lg text-sm font-semibold border border-gray-600 text-gray-200 hover:bg-gray-700';
    b.addEventListener('click', onClick);
    return b;
  }

  function startRename(li: HTMLLIElement, id: string, sig: StoredSignature) {
    const name = $<HTMLParagraphElement>(li, '.sig-name');
    const actions = $<HTMLDivElement>(li, '.sig-actions');
    const msg = $<HTMLParagraphElement>(li, '.sig-row-msg');
    const input = document.createElement('input');
    input.type = 'text';
    input.maxLength = 120;
    input.value = sig.description;
    input.setAttribute('aria-label', 'New name');
    input.className =
      'w-full bg-gray-700 border border-gray-600 text-white rounded-lg p-2';
    name.replaceWith(input);
    const save = async (): Promise<void> => {
      const value = input.value.trim();
      if (!value) {
        msg.textContent = MESSAGES.nameNeeded;
        return;
      }
      if (value === sig.description) return void render();
      saveBtn.disabled = true;
      const r = await store.update(id, { description: value });
      if (r.ok) return void render();
      saveBtn.disabled = false;
      msg.textContent = r.error ?? '';
    };
    const saveBtn = button('Save', save, 'primary');
    actions.replaceChildren(
      saveBtn,
      button('Cancel', () => void render())
    );
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') void save();
      if (e.key === 'Escape') void render();
    });
    input.focus();
    input.select();
  }

  function confirmDelete(li: HTMLLIElement, id: string, sig: StoredSignature) {
    const actions = $<HTMLDivElement>(li, '.sig-actions');
    const msg = $<HTMLParagraphElement>(li, '.sig-row-msg');
    msg.textContent = `Delete “${sig.description || 'Signature'}”? Sign PDF will no longer offer it.`;
    const yes = button(
      'Delete',
      async () => {
        yes.disabled = true;
        const r = await store.remove(id);
        if (r.ok) return void render();
        yes.disabled = false;
        msg.textContent = r.error ?? '';
      },
      'danger'
    );
    actions.replaceChildren(
      yes,
      button('Keep', () => void render())
    );
    yes.focus();
  }

  // ── The editor: add, or replace one ───────────────────────────────────
  const title = $<HTMLHeadingElement>(editor, '#sig-editor-title');
  const nameInput = $<HTMLInputElement>(editor, '#sig-name');
  const errorLine = $<HTMLParagraphElement>(editor, '#sig-editor-error');
  const saveBtn = $<HTMLButtonElement>(editor, '#sig-save');
  const cancelBtn = $<HTMLButtonElement>(editor, '#sig-cancel');
  const typeInput = $<HTMLInputElement>(editor, '#sig-type');
  const fileInput = $<HTMLInputElement>(editor, '#sig-file');
  const picturePreview = $<HTMLDivElement>(editor, '#sig-picture-preview');
  const drawPad = new DrawPad(
    $<SVGSVGElement & HTMLElement>(editor, '#sig-draw'),
    $<HTMLInputElement>(editor, '#sig-thickness'),
    $<HTMLButtonElement>(editor, '#sig-clear'),
    $<HTMLElement>(editor, '#sig-draw-hint')
  );
  let tab: Tab = 'draw';
  let replacing: { id: string; sig: StoredSignature } | null = null;
  let picture: OutlineData | null = null;
  let pictureName = '';

  const tabs = [...editor.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  function showTab(next: Tab) {
    tab = next;
    errorLine.textContent = '';
    for (const t of tabs) {
      const on = t.dataset.tab === next;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      t.classList.toggle('sig-tab-on', on);
      const panel = $<HTMLElement>(
        editor,
        `#${t.getAttribute('aria-controls')}`
      );
      panel.hidden = !on;
    }
  }
  for (const t of tabs) {
    t.addEventListener('click', () => showTab(t.dataset.tab as Tab));
    t.addEventListener('keydown', (e) => {
      const i = tabs.indexOf(t);
      const j =
        e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : -9;
      if (j === -9) return;
      const next = tabs[(j + tabs.length) % tabs.length];
      next.focus();
      showTab(next.dataset.tab as Tab);
    });
  }

  function openEditor(target: { id: string; sig: StoredSignature } | null) {
    replacing = target;
    title.textContent = target
      ? `Replace “${target.sig.description || 'Signature'}”`
      : 'Add a signature';
    saveBtn.textContent = target ? 'Replace' : 'Save';
    nameInput.value = target ? target.sig.description : '';
    errorLine.textContent = '';
    drawPad.clear();
    typeInput.value = '';
    fileInput.value = '';
    picture = null;
    pictureName = '';
    picturePreview.replaceChildren();
    picturePreview.hidden = true;
    showTab('draw');
    editor.hidden = false;
    addBtn.hidden = true;
    // One scroll, to the editor; focusing its heading must not start another.
    editor.scrollIntoView?.({ block: 'nearest' });
    title.focus({ preventScroll: true });
  }

  function closeEditor() {
    editor.hidden = true;
    addBtn.hidden = false;
    replacing = null;
  }

  fileInput.addEventListener('change', async () => {
    errorLine.textContent = '';
    picture = null;
    picturePreview.replaceChildren();
    picturePreview.hidden = true;
    const file = fileInput.files?.[0];
    if (!file) return;
    if (file.type && !PICTURE_TYPES.includes(file.type)) {
      errorLine.textContent = MESSAGES.pictureUnreadable;
      return;
    }
    const ex = await extractorReady;
    if (!ex) return void (errorLine.textContent = MESSAGES.toolsFailed);
    try {
      picture = await fromPicture(ex, file);
    } catch {
      errorLine.textContent = MESSAGES.pictureUnreadable;
      return;
    }
    if (!picture) {
      errorLine.textContent = MESSAGES.noSignatureInPicture;
      return;
    }
    pictureName = file.name.replace(/\.[a-z0-9]+$/i, '');
    picturePreview.append(signatureSvg(pictureOf(picture), 'Your signature'));
    picturePreview.hidden = false;
  });

  /** The signature on the open tab, as pdf.js outlines, or why there is none. */
  function currentOutline(
    ex: ExtractorLike
  ): { o: OutlineData; name: string } | { error: string } {
    if (tab === 'draw') {
      const o = fromDrawing(ex, drawPad.lines());
      return o ? { o, name: 'Signature' } : { error: MESSAGES.emptyDrawing };
    }
    if (tab === 'type') {
      const o = fromText(ex, typeInput.value);
      return o
        ? { o, name: typeInput.value.trim() }
        : { error: MESSAGES.emptyText };
    }
    return picture
      ? { o: picture, name: pictureName || 'Signature' }
      : { error: MESSAGES.emptyPicture };
  }

  saveBtn.addEventListener('click', async () => {
    errorLine.textContent = '';
    const ex = await extractorReady;
    if (!ex) return void (errorLine.textContent = MESSAGES.toolsFailed);
    const got = currentOutline(ex);
    if ('error' in got) return void (errorLine.textContent = got.error);
    saveBtn.disabled = true;
    try {
      const signatureData = await compress(ex, got.o);
      const description = (nameInput.value.trim() || got.name).slice(0, 120);
      const r = replacing
        ? await store.update(replacing.id, {
            signatureData,
            ...(description !== replacing.sig.description
              ? { description }
              : {}),
          })
        : await store.save({ description, signatureData });
      if (!r.ok) {
        errorLine.textContent = r.error ?? '';
        return;
      }
      closeEditor();
      await render();
    } catch (err) {
      console.warn('[my-signatures] save failed', err);
      errorLine.textContent =
        'Could not reach your account just now. Try again in a moment.';
    } finally {
      saveBtn.disabled = false;
    }
  });
  cancelBtn.addEventListener('click', closeEditor);
  addBtn.addEventListener('click', () => openEditor(null));

  // ── First load ───────────────────────────────────────────────────────
  async function load() {
    say(MESSAGES.loading);
    retryBtn.hidden = true;
    try {
      await store.reload();
      manage.hidden = false;
      await render();
    } catch (err) {
      console.warn('[my-signatures] list failed', err);
      say(MESSAGES.listFailed);
      retryBtn.hidden = false;
    }
  }
  retryBtn.addEventListener('click', () => void load());
  await load();
}

/**
 * The drawing area, recording strokes exactly as pdf.js's draw tab does: whole
 * pixel points in the area's own coordinates, one curve per stroke, with the
 * area's size and the pen thickness alongside.
 */
export class DrawPad {
  private drawn: DrawnLines | null = null;
  private path: SVGPathElement | null = null;
  private d = '';

  constructor(
    private svg: SVGSVGElement,
    private thickness: HTMLInputElement,
    clearBtn: HTMLButtonElement,
    private hint: HTMLElement
  ) {
    let pointer = NaN;
    let points: number[] = [];
    const at = (e: PointerEvent) => {
      const r = svg.getBoundingClientRect();
      return [Math.round(e.clientX - r.left), Math.round(e.clientY - r.top)];
    };
    svg.addEventListener('pointerdown', (e) => {
      if (!isNaN(pointer) && pointer !== e.pointerId) return;
      pointer = e.pointerId;
      e.preventDefault();
      svg.setPointerCapture?.(e.pointerId);
      const { width, height } = svg.getBoundingClientRect();
      if (!this.drawn) {
        this.drawn = {
          width,
          height,
          thickness: parseInt(thickness.value, 10) || 1,
          curves: [],
        };
        this.path = document.createElementNS(
          'http://www.w3.org/2000/svg',
          'path'
        );
        this.path.setAttribute('fill', 'none');
        this.path.setAttribute('stroke', 'currentColor');
        this.path.setAttribute('stroke-linecap', 'round');
        this.path.setAttribute('stroke-linejoin', 'round');
        this.path.setAttribute('stroke-width', String(this.drawn.thickness));
        svg.append(this.path);
        hint.hidden = true;
      }
      const [x, y] = at(e);
      points = [x, y];
      this.drawn.curves.push({ points });
      this.d += `M ${x} ${y}`;
      this.path!.setAttribute('d', this.d);
    });
    svg.addEventListener('pointermove', (e) => {
      if (e.pointerId !== pointer || !this.drawn) return;
      e.preventDefault();
      const [x, y] = at(e);
      const { width, height } = this.drawn;
      if (
        x < 0 ||
        y < 0 ||
        x > width ||
        y > height ||
        (x === points.at(-2) && y === points.at(-1))
      ) {
        return;
      }
      if (points.length >= 4) {
        const [x1, y1, x2, y2] = points.slice(-4);
        this.d += `C${(x1 + 5 * x2) / 6} ${(y1 + 5 * y2) / 6} ${(5 * x2 + x) / 6} ${(5 * y2 + y) / 6} ${(x2 + x) / 2} ${(y2 + y) / 2}`;
      } else {
        this.d += `L${x} ${y}`;
      }
      points.push(x, y);
      this.path!.setAttribute('d', this.d);
    });
    const end = (e: PointerEvent) => {
      if (e.pointerId !== pointer) return;
      pointer = NaN;
      svg.releasePointerCapture?.(e.pointerId);
      if (points.length === 2 && this.path) {
        this.d += `L${points[0]} ${points[1]}`;
        this.path.setAttribute('d', this.d);
      }
    };
    svg.addEventListener('pointerup', end);
    svg.addEventListener('pointercancel', end);
    svg.addEventListener('contextmenu', (e) => e.preventDefault());
    thickness.addEventListener('input', () => {
      const t = parseInt(thickness.value, 10) || 1;
      if (this.drawn) this.drawn.thickness = t;
      this.path?.setAttribute('stroke-width', String(t));
    });
    clearBtn.addEventListener('click', () => this.clear());
  }

  clear() {
    this.drawn = null;
    this.d = '';
    this.path?.remove();
    this.path = null;
    this.hint.hidden = false;
  }

  lines(): DrawnLines {
    return (
      this.drawn ?? {
        width: 0,
        height: 0,
        thickness: parseInt(this.thickness.value, 10) || 1,
        curves: [],
      }
    );
  }
}

const pageRoot = document.getElementById('my-signatures');
if (pageRoot) void initMySignatures(pageRoot);
