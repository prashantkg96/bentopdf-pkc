import { MarkdownEditor } from '../utils/markdown-editor.js';

// The editor's imports (mermaid 12, KaTeX) can finish loading after
// DOMContentLoaded has fired, so don't rely on catching that event.
const whenReady = (start: () => void) => {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
};

whenReady(() => {
  const container = document.getElementById('markdown-editor-container');

  if (!container) {
    console.error('Markdown editor container not found');
    return;
  }

  const editor = new MarkdownEditor(container, {});

  console.log('Markdown editor initialized');

  const backButton = document.getElementById('back-to-tools');
  if (backButton) {
    backButton.addEventListener('click', () => {
      window.location.href = import.meta.env.BASE_URL;
    });
  }
});
