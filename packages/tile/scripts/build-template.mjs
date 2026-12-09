/*
 * Build the player into ./template, the part of a tile that doesn't depend on
 * the timeline. bin/timeline-ng-tile.mjs copies it, so the published CLI
 * needs no bundler: all the Vite work happens here, once, at package build.
 *
 * Fonts are NOT shipped (6 MB): the CLI downloads the ones a timeline needs at
 * build time. This script only writes lib/fonts.json, the list of slices (URL,
 * weight, unicode-range, SHA-256) taken from the repo's font manifest.
 */
import { build } from 'vite';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const template = path.join(pkgRoot, 'template');

await build({
  root: pkgRoot,
  configFile: path.join(pkgRoot, 'vite.config.ts'),
  logLevel: 'warn',
  build: { outDir: template },
});

const manifest = JSON.parse(await readFile(path.resolve(pkgRoot, '../../scripts/fonts/manifest.json'), 'utf8'));
const fonts = {};
for (const [id, set] of Object.entries(manifest.sets)) {
  fonts[id] = Object.fromEntries(Object.entries(set.families).map(([family, r]) => [
    family,
    r.faces.map(({ script, url, weight, style, unicodeRange, sha256 }) => ({ script, url, weight, style, unicodeRange, sha256 })),
  ]));
}
await writeFile(path.join(pkgRoot, 'lib/fonts.json'), JSON.stringify(fonts));
console.log(`template → ${template}, lib/fonts.json (${Object.keys(fonts).length} sets)`);
