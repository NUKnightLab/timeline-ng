#!/usr/bin/env node
/*
 * Build a timeline into a webtile source directory.
 *
 *   node scripts/build-tile.mjs <timeline.json> [outDir]
 *
 * The output is what `atile publish -s <dir>` (or Blastile's "Watch tile dir")
 * expects: index.html, one JS bundle, one CSS file, data.json, the font files
 * the timeline's pairing needs, and manifest.json. A tile can make no network
 * request at runtime, so this script also refuses to finish if the output
 * still names a remote URL it would try to load.
 *
 * First slice only: remote media becomes a link-out card (not bundled). See docs/roadmap.md, "Publish a timeline as
 * a webtile".
 */
import { build } from 'vite';
import { readFile, writeFile, mkdir, copyFile, readdir, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { makeLinkCard } from './lib/linkcards.mjs';
import { bundleImage, isBundleable } from './lib/images.mjs';

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fontsDir = path.resolve(pkgRoot, '../embed/public/fonts');

const args = process.argv.slice(2);
const bundleImages = !args.includes('--no-bundle-images');
const [inputArg, outArg] = args.filter(a => !a.startsWith('--'));
if (!inputArg) {
  console.error('usage: build-tile.mjs <timeline.json> [outDir] [--no-bundle-images]');
  process.exit(2);
}
const input = path.resolve(inputArg);
const outDir = path.resolve(outArg ?? path.join(pkgRoot, 'dist'));

const plain = html => (html ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
const timeline = JSON.parse(await readFile(input, 'utf8'));

const isRemote = url => /^(https?:)?\/\//i.test(url ?? '');
let dropped = 0;

/* The pairing's @font-face CSS plus every .woff2 it names, copied verbatim. */
const pairing = timeline.settings?.fontPairing ?? 'georgia-helvetica';
const fontCss = path.join(fontsDir, `${pairing}.css`);
const haveFonts = existsSync(fontCss);

await build({
  root: pkgRoot,
  configFile: path.join(pkgRoot, 'vite.config.ts'),
  logLevel: 'warn',
  build: { outDir },
});

/*
 * Remote media can't load inside a tile. Each item becomes a link-out card
 * (title + thumbnail looked up now, at build time; see lib/linkcards.mjs).
 * Raw markup is kept unless it needs the network.
 */
let carded = 0;
let bundled = 0;
const warn = (what, url, why) => console.warn(`  ${what}: ${url}${why ? ` (${why})` : ''}`);

/* Backgrounds live on slides (title included) as well as in settings. An image
   is bundled; anything else (a color is untouched) has nothing to link to. */
for (const slide of [timeline.title, ...(timeline.events ?? []), timeline.settings]) {
  const bg = slide?.background;
  if (!bg?.url || bg.blobRef || !isRemote(bg.url)) continue;
  try {
    if (!bundleImages || !isBundleable(bg.url)) throw new Error(bundleImages ? 'not an image URL' : 'bundling off');
    const img = await bundleImage(bg.url, outDir);
    console.log(`  background bundled: ${bg.url.slice(0, 80)} → ${img.path} (${(img.bytes / 1024).toFixed(0)} KiB)`);
    bg.url = img.path;
    bundled++;
  } catch (e) {
    warn('dropping background', bg.url, e.message);
    delete bg.url;
    dropped++;
  }
}

for (const slide of [timeline.title, ...(timeline.events ?? [])]) {
  const m = slide?.media;
  if (!m || m.blobRef) continue;
  const url = m.url?.trim();
  if (!url) continue;
  if (url.startsWith('<')) {
    /* Plain markup (a pull-quote) is fine as it is. Markup that needs the
       network (an iframe, a remote src) has no URL to link to; drop it.
       Scripts are stripped by the player's sanitizer, so a tweet's
       blockquote survives as its text. */
    if (/<(iframe|object|embed)\b|\bsrc=["']?(https?:)?\/\//i.test(url)) {
      warn('dropping network-dependent embed markup', '(no URL to link to)');
      delete slide.media;
      dropped++;
    }
    continue;
  }
  if (!isRemote(url)) continue;

  /* An image we can fetch becomes part of the tile. If that fails (or is
     switched off) it falls through to a link-out card like any other embed. */
  if (bundleImages && isBundleable(url)) {
    try {
      const img = await bundleImage(url, outDir);
      console.log(`  image bundled: ${url.slice(0, 80)} → ${img.path} (${(img.bytes / 1024).toFixed(0)} KiB)`);
      slide.media = { ...m, url: img.path, mimeType: img.mimeType, alt: m.alt ?? m.caption };
      bundled++;
      continue;
    } catch (e) {
      warn('could not bundle image, using a link card', url, e.message);
    }
  }
  const card = await makeLinkCard(url, outDir);
  const note = card.error ? ` (${card.error})` : '';
  console.log(`  card: ${card.provider} — ${card.title || '(no title)'}${card.hasThumb ? ' + thumbnail' : ''}${note}`);
  slide.media = { url: card.html, caption: m.caption, credit: m.credit };
  carded++;
}

await writeFile(path.join(outDir, 'data.json'), JSON.stringify(timeline));

let html = await readFile(path.join(outDir, 'index.html'), 'utf8');
if (haveFonts) {
  const css = await readFile(fontCss, 'utf8');
  await mkdir(path.join(outDir, 'fonts'), { recursive: true });
  await copyFile(fontCss, path.join(outDir, 'fonts', `${pairing}.css`));
  for (const m of css.matchAll(/url\(\.\/([^)]+\.woff2)\)/g)) {
    await copyFile(path.join(fontsDir, m[1]), path.join(outDir, 'fonts', m[1]));
  }
  html = html.replace('<!--FONTS-->', `<link rel="stylesheet" href="/fonts/${pairing}.css" />`);
} else {
  html = html.replace('<!--FONTS-->', '');
}
await writeFile(path.join(outDir, 'index.html'), html);

/* Manifest: descriptive fields only; atile fills in `resources`. */
const headline = plain(timeline.title?.text?.headline) || plain(timeline.events?.[0]?.text?.headline) || 'Timeline';
const description = plain(timeline.title?.text?.text).slice(0, 300);
const manifest = {
  name: headline.slice(0, 100),
  ...(description && { description }),
  sizing: { width: 640, height: 480, minWidth: 280, minHeight: 280 },
  categories: ['timeline'],
};
await writeFile(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

/*
 * Guard: any URL the tile would *load* at runtime that isn't its own file.
 * Plain https:// strings in text (links a user clicks, SVG/XML namespaces,
 * license comments) are fine, so only look where a loader would: src/href on
 * link/script/img/iframe, CSS url(), @import, and fetch()/import() of a URL.
 */
const walk = async dir => {
  const out = [];
  for (const e of await readdir(dir)) {
    const p = path.join(dir, e);
    (await stat(p)).isDirectory() ? out.push(...(await walk(p))) : out.push(p);
  }
  return out;
};
const loaders = [
  /<(?:link|script|img|iframe|source|video|audio)\b[^>]*\b(?:src|href)=["']https?:\/\//gi,
  /url\(\s*["']?https?:\/\//gi,
  /@import\s+["']https?:\/\//gi,
  /\b(?:fetch|import)\(\s*["'`]https?:\/\//gi,
];
/* html/css hits are fatal: they load on every run. JS hits are the player's
   media-card code (Bluesky, SoundCloud, Wikipedia), which can only run for
   remote media, and that was dropped above. Reported, not fatal. */
const problems = [];
const deadCode = new Set();
for (const f of await walk(outDir)) {
  if (!/\.(html|css|js)$/.test(f)) continue;
  const text = await readFile(f, 'utf8');
  for (const re of loaders) for (const m of text.matchAll(re)) {
    if (f.endsWith('.js')) {
      deadCode.add(text.slice(m.index, m.index + 60).match(/https?:\/\/(?:\$\{[^}]*\}\.)?[^/`"'$]*/)?.[0] ?? m[0]);
    } else {
      problems.push(`${path.relative(outDir, f)}: ${m[0].slice(0, 80)}`);
    }
  }
}

const files = await walk(outDir);
let bytes = 0;
for (const f of files) bytes += (await stat(f)).size;
console.log(`tile "${manifest.name}" → ${outDir}`);
console.log(`  ${files.length} files, ${(bytes / 1024).toFixed(0)} KiB${bundled ? `, ${bundled} images bundled` : ''}${carded ? `, ${carded} link cards` : ''}${dropped ? `, ${dropped} dropped` : ''}`);
if (deadCode.size) {
  console.log(`  note: bundle still contains unreachable fetches to ${[...deadCode].join(', ')}`);
}
if (problems.length) {
  console.error('\nremote loads found; a tile cannot make these requests:');
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
