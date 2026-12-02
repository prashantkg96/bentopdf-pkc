// PKC: open the PDF Editor's annotation style panel (colour, opacity, stroke
// width, font...) on its own.
//
// The viewer ships the panel but only opens it from a small palette button in
// the annotation toolbar. So to change the colour of a pen stroke you had to
// draw, click the stroke, find that button, and open the panel by hand. This
// opens it as soon as a tool that has style settings is picked, or as soon as an
// existing annotation is selected.
//
// It closes the panel again only if it opened it, and only once no tool and no
// annotation are active. If someone closes the panel by hand while a tool is
// still active, it stays closed until the next tool or selection change.

const PLACEMENT = 'left';
const SLOT = 'main';
const PANEL_ID = 'annotation-panel';

// Below this width the 250px panel would cover most of the page.
const MIN_VIEWPORT = '(min-width: 768px)';

interface ToolLite {
  id?: string;
  defaults?: unknown;
}

interface AnnotationScopeLite {
  getActiveTool(): ToolLite | null;
  getSelectedAnnotationIds(): string[];
  onActiveToolChange(cb: (tool: ToolLite | null) => void): () => void;
  onStateChange(cb: (state: unknown) => void): () => void;
}

interface UiScopeLite {
  isSidebarOpen(placement: string, slot: string, id: string): boolean;
  setActiveSidebar(placement: string, slot: string, id: string): void;
  getActiveSidebar?(placement: string, slot: string): string | null;
  closeSidebarSlot(placement: string, slot: string): void;
}

interface PluginLite<T> {
  provides(): { forDocument(id: string): T } | undefined;
}

export interface RegistryLite {
  getPlugin(name: string): unknown;
}

function scopeFor<T>(registry: RegistryLite, name: string, docId: string) {
  try {
    const plugin = registry.getPlugin(name) as PluginLite<T> | null;
    return plugin?.provides()?.forDocument(docId) ?? null;
  } catch {
    return null;
  }
}

/** Has style settings worth showing (pen, highlight, shapes, text...). */
function isStyledTool(tool: ToolLite | null): boolean {
  return !!tool && tool.defaults != null;
}

/**
 * Wire the auto-open behaviour for one open document. Returns a function that
 * removes the listeners (call it when the document closes).
 */
export function autoOpenAnnotationStylePanel(
  registry: RegistryLite,
  docId: string,
  matchMedia: (q: string) => { matches: boolean } = (q) => window.matchMedia(q)
): () => void {
  const annotation = scopeFor<AnnotationScopeLite>(
    registry,
    'annotation',
    docId
  );
  const ui = scopeFor<UiScopeLite>(registry, 'ui', docId);
  if (!annotation || !ui) return () => {};

  let openedByUs = false;
  // The panel shares its slot with thumbnails/outline. Whatever was showing
  // there when we opened goes back when we close.
  let replaced: string | null = null;
  let selectionCount = annotation.getSelectedAnnotationIds().length;

  const isOpen = () => {
    try {
      return ui.isSidebarOpen(PLACEMENT, SLOT, PANEL_ID);
    } catch {
      return false;
    }
  };

  const open = () => {
    if (!matchMedia(MIN_VIEWPORT).matches || isOpen()) return;
    try {
      replaced = ui.getActiveSidebar?.(PLACEMENT, SLOT) ?? null;
    } catch {
      replaced = null;
    }
    ui.setActiveSidebar(PLACEMENT, SLOT, PANEL_ID);
    openedByUs = true;
  };

  const closeIfIdle = () => {
    if (!openedByUs) return;
    if (isStyledTool(annotation.getActiveTool())) return;
    if (annotation.getSelectedAnnotationIds().length > 0) return;
    openedByUs = false;
    const restore = replaced;
    replaced = null;
    // Only touch the slot if our panel is still the one showing there.
    if (!isOpen()) return;
    if (restore) ui.setActiveSidebar(PLACEMENT, SLOT, restore);
    else ui.closeSidebarSlot(PLACEMENT, SLOT);
  };

  const offTool = annotation.onActiveToolChange((tool) => {
    if (isStyledTool(tool)) open();
    else closeIfIdle();
  });

  // onStateChange fires on every annotation edit, so react only to the
  // selection going from none to some, or from some to none.
  const offState = annotation.onStateChange(() => {
    const count = annotation.getSelectedAnnotationIds().length;
    const before = selectionCount;
    selectionCount = count;
    if (before === 0 && count > 0) open();
    else if (before > 0 && count === 0) closeIfIdle();
  });

  return () => {
    offTool?.();
    offState?.();
  };
}
