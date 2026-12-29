import { resolve } from 'node:path';
import { defineConfig } from 'vite';

// Multi-page build: every HTML entry below is emitted by `pnpm build`.
// The dev server serves any .html in the root without this list.
export default defineConfig({
  build: {
    rolldownOptions: {
      input: {
        main: resolve(import.meta.dirname, 'index.html'),
        preview: resolve(import.meta.dirname, 'preview.html'),
        uiPreview: resolve(import.meta.dirname, 'ui-preview.html'),
        docs: resolve(import.meta.dirname, 'docs.html'),
      },
    },
  },
});
