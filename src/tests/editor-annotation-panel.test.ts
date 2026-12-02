import { describe, it, expect, beforeEach } from 'vitest';
import { autoOpenAnnotationStylePanel } from '../js/utils/editor-annotation-panel';

type Tool = { id: string; defaults?: unknown } | null;

function makeViewer() {
  let tool: Tool = null;
  let selected: string[] = [];
  const toolCbs: ((t: Tool) => void)[] = [];
  const stateCbs: ((s: unknown) => void)[] = [];
  let openPanel: string | null = null;
  const calls: string[] = [];

  const annotation = {
    getActiveTool: () => tool,
    getSelectedAnnotationIds: () => selected,
    onActiveToolChange: (cb: (t: Tool) => void) => {
      toolCbs.push(cb);
      return () => toolCbs.splice(toolCbs.indexOf(cb), 1);
    },
    onStateChange: (cb: (s: unknown) => void) => {
      stateCbs.push(cb);
      return () => stateCbs.splice(stateCbs.indexOf(cb), 1);
    },
  };
  const ui = {
    isSidebarOpen: (_p: string, _s: string, id: string) => openPanel === id,
    setActiveSidebar: (_p: string, _s: string, id: string) => {
      openPanel = id;
      calls.push(`open:${id}`);
    },
    getActiveSidebar: () => openPanel,
    closeSidebarSlot: () => {
      openPanel = null;
      calls.push('close');
    },
  };
  const registry = {
    getPlugin: (name: string) => ({
      provides: () => ({
        forDocument: () => (name === 'annotation' ? annotation : ui),
      }),
    }),
  };
  return {
    registry,
    calls,
    get panel() {
      return openPanel;
    },
    userClosesPanel() {
      openPanel = null;
    },
    userOpensThumbnails() {
      openPanel = 'sidebar';
    },
    pickTool(t: Tool) {
      tool = t;
      toolCbs.forEach((cb) => cb(t));
    },
    select(ids: string[]) {
      selected = ids;
      stateCbs.forEach((cb) => cb({}));
    },
    edit() {
      stateCbs.forEach((cb) => cb({}));
    },
    listeners: () => toolCbs.length + stateCbs.length,
  };
}

const pen = { id: 'ink', defaults: { type: 15, color: '#000' } };
const desktop = () => ({ matches: true });
const phone = () => ({ matches: false });

describe('PDF Editor annotation style panel auto-open', () => {
  let v: ReturnType<typeof makeViewer>;
  beforeEach(() => {
    v = makeViewer();
  });

  it('opens when a styled tool is picked, and closes when the tool is put down', () => {
    autoOpenAnnotationStylePanel(v.registry, 'doc', desktop);
    v.pickTool(pen);
    expect(v.panel).toBe('annotation-panel');
    v.pickTool(null);
    expect(v.panel).toBeNull();
  });

  it('opens when an existing annotation is selected', () => {
    autoOpenAnnotationStylePanel(v.registry, 'doc', desktop);
    v.select(['a1']);
    expect(v.panel).toBe('annotation-panel');
    v.select([]);
    expect(v.panel).toBeNull();
  });

  it('keeps the panel open from drawing through to selecting the new stroke', () => {
    autoOpenAnnotationStylePanel(v.registry, 'doc', desktop);
    v.pickTool(pen);
    v.select(['new-stroke']);
    v.pickTool(null);
    expect(v.panel).toBe('annotation-panel');
  });

  it('does not reopen a panel the user closed on every edit', () => {
    autoOpenAnnotationStylePanel(v.registry, 'doc', desktop);
    v.pickTool(pen);
    v.userClosesPanel();
    v.edit();
    v.edit();
    expect(v.panel).toBeNull();
    expect(v.calls.filter((c) => c.startsWith('open'))).toHaveLength(1);
  });

  it('ignores tools without style settings', () => {
    autoOpenAnnotationStylePanel(v.registry, 'doc', desktop);
    v.pickTool({ id: 'pointer' });
    expect(v.panel).toBeNull();
  });

  it('puts the thumbnails back when it is done, instead of closing them', () => {
    autoOpenAnnotationStylePanel(v.registry, 'doc', desktop);
    v.userOpensThumbnails();
    v.select(['a1']);
    expect(v.panel).toBe('annotation-panel');
    v.select([]);
    expect(v.panel).toBe('sidebar');
    expect(v.calls).not.toContain('close');
  });

  it('leaves the slot alone if the user switched it to something else meanwhile', () => {
    autoOpenAnnotationStylePanel(v.registry, 'doc', desktop);
    v.pickTool(pen);
    v.userOpensThumbnails();
    v.pickTool(null);
    expect(v.panel).toBe('sidebar');
    expect(v.calls).not.toContain('close');
  });

  it('stays out of the way on narrow screens', () => {
    autoOpenAnnotationStylePanel(v.registry, 'doc', phone);
    v.pickTool(pen);
    expect(v.panel).toBeNull();
  });

  it('removes its listeners when the document closes', () => {
    const off = autoOpenAnnotationStylePanel(v.registry, 'doc', desktop);
    expect(v.listeners()).toBe(2);
    off();
    expect(v.listeners()).toBe(0);
  });

  it('does nothing if the viewer has no annotation or ui plugin', () => {
    const off = autoOpenAnnotationStylePanel(
      { getPlugin: () => null },
      'doc',
      desktop
    );
    expect(() => off()).not.toThrow();
  });
});
