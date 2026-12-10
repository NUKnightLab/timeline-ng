import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { fileURLToPath } from 'url';

const root = fileURLToPath(new URL('.', import.meta.url));

/*
 * A tile is a folder of static files with no network at runtime, so the build
 * must produce few, plainly-named files: one JS bundle (no lazy chunks, which
 * would be extra resources to upload), and relative URLs. The output dir is
 * set by scripts/build-template.mjs. The result is ./template, which
 * bin/timeline-ng-tile.mjs copies and adds data.json, fonts and the manifest to.
 */
export default defineConfig({
  plugins: [svelte()],
  resolve: {
    alias: {
      '@knight-lab/timeline-ng-core': `${root}../core/src/index.ts`,
      '@knight-lab/timeline-ng/styles.css': `${root}../player/src/styles/base.css`,
      '@knight-lab/timeline-ng': `${root}../player/src/index.ts`,
    },
  },
  // A tile has no network at runtime, so drop the code that fetches live cards.
  define: { __TL_REMOTE_CARDS__: 'false' },
  base: './',
  publicDir: false,
  build: {
    emptyOutDir: true,
    modulePreload: false,
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
});
