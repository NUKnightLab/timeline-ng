#!/usr/bin/env node
/*
 * timeline-ng-tile — turn a timeline.json into a webtile source directory.
 *
 *   npx @knight-lab/timeline-ng-tile timeline.json [outDir] [--no-bundle-images]
 *
 * The player is prebuilt into ./template when this package is built, so
 * running it needs only Node: no bundler, no install of the player. We copy
 * the template, add data.json, the fonts the timeline's pairing needs and
 * manifest.json, and deal with remote media (below). The result is what
 * `atile publish -s <dir>` or Blastile's "Watch tile dir" expects.
 *
 * A tile can make no network request at runtime, so this also refuses to
 * finish if the output still names a remote URL it would try to load.
 */
import { readFile, writeFile, copyFile, mkdir, readdir, stat, rm, cp } from 'node:fs/promises';
import { existsSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { makeLinkCard } from '../lib/linkcards.mjs';
import { bundleImage, isBundleable } from '../lib/images.mjs';
import { loadSource, isRemoteSource } from '../lib/source.mjs';
import { localizeCss } from '../lib/css.mjs';
import { loadPairingFonts, loadGoogleFont, tokenOverrides } from '../lib/fonts.mjs';

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const templateDir = path.join(pkgRoot, 'template');

const USAGE = `usage: timeline-ng-tile <timeline> [outDir] [options]

  timeline             a timeline.json file, an at://did-or-handle/collection/rkey record
                       on a PDS, or an https:// URL serving timeline JSON
  outDir               where to write the tile (default: <timeline>-tile)
  --no-bundle-images   don't copy remote images into the tile; they become link cards
  --heading-font NAME  use a Google Fonts family for headlines (downloaded into the tile)
  --body-font NAME     use a Google Fonts family for body text
  --css FILE           add your own stylesheet; remote @import/url() are downloaded into the tile`;

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
  console.log(USAGE);
  process.exit(0);
}
const bundleImages = !args.includes('--no-bundle-images');
const option = name => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const headingFont = option('--heading-font');
const bodyFont = option('--body-font');
const cssArg = option('--css');
const [inputArg, outArg] = args.filter((a, i) => !a.startsWith('--') && !['--heading-font', '--body-font', '--css'].includes(args[i - 1]));
if (!inputArg) {
  console.error(USAGE);
  process.exit(2);
}
if (!existsSync(path.join(templateDir, 'index.html'))) {
  console.error('The player template is missing (run `pnpm --filter @knight-lab/timeline-ng-tile build` first).');
  process.exit(1);
}

/* Once we start writing outDir, a failure removes it: a half-built tile is
   useless and would otherwise block the retry (see the "previous tile" check). */
let wroteOutDir = false;
const fail = msg => {
  console.error(`error: ${msg}`);
  if (wroteOutDir) rmSync(outDir, { recursive: true, force: true });
  process.exit(1);
};

const remote = isRemoteSource(inputArg);
const input = remote ? inputArg : path.resolve(inputArg);
const outDir = path.resolve(outArg ?? (remote ? 'timeline-tile' : `${path.basename(input, path.extname(input))}-tile`));

let timeline;
try {
  timeline = remote ? await loadSource(inputArg) : JSON.parse(await readFile(input, 'utf8'));
} catch (e) {
  fail(`could not read ${inputArg}: ${e.message}`);
}
if (!Array.isArray(timeline?.events)) fail(`${inputArg} has no "events" array; is it a timeline?`);

let customCss;
if (cssArg) {
  try { customCss = await readFile(path.resolve(cssArg), 'utf8'); } catch (e) { fail(`could not read ${cssArg}: ${e.message}`); }
}

/* Don't wipe a directory that isn't a previous tile of ours. */
if (existsSync(outDir) && (await readdir(outDir)).length > 0 && !existsSync(path.join(outDir, 'manifest.json'))) {
  fail(`${outDir} exists and is not an empty directory or a previous tile; choose another outDir`);
}

const plain = html => (html ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
const isRemote = url => /^(https?:)?\/\//i.test(url ?? '');
let dropped = 0;

/* Fresh copy of the template. */
await rm(outDir, { recursive: true, force: true });
await cp(templateDir, outDir, { recursive: true });
wroteOutDir = true;

/*
 * Fonts, downloaded now because a tile can't load them later: the timeline's
 * pairing, plus any Google Fonts families asked for on the command line. A
 * pairing that fails to download stops the build; the tile would silently
 * fall back to system fonts.
 */
const pairing = timeline.settings?.fontPairing ?? 'georgia-helvetica';
const fontStylesheets = [];
const customStylesheets = [];
let fontFiles = 0;
try {
  /* Both faces overridden: the pairing's fonts would never be used. */
  const p = headingFont && bodyFont ? null : await loadPairingFonts(pairing, outDir);
  if (p) { fontStylesheets.push(p.css); fontFiles += p.files; }
  for (const family of new Set([headingFont, bodyFont].filter(Boolean))) {
    const g = await loadGoogleFont(family, outDir);
    fontStylesheets.push(g.css);
    fontFiles += g.files;
  }
} catch (e) {
  fail(`could not fetch fonts: ${e.message}`);
}
if (headingFont || bodyFont) {
  await writeFile(path.join(outDir, 'fonts', 'overrides.css'), tokenOverrides({ heading: headingFont, body: bodyFont }));
  fontStylesheets.push('overrides.css');
}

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
  if (!bg?.url || !isRemote(bg.url)) continue;
  try {
    if (!bundleImages || !(isBundleable(bg.url) || bg.mimeType?.startsWith('image/') || bg.blobRef)) throw new Error(bundleImages ? 'not an image URL' : 'bundling off');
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
  const url = m?.url?.trim();
  if (!url) continue;
  /* Media uploaded through the authoring app (a blobRef, hydrated to a getBlob
     URL by lib/source.mjs). Images are bundled below. Anything else has no page
     to link to, and bundling video/audio/pdf is not built yet. */
  if (m.blobRef && !m.mimeType?.startsWith('image/')) {
    warn('dropping uploaded', `${m.mimeType ?? 'file'} (not bundled yet)`);
    delete slide.media;
    dropped++;
    continue;
  }
  let target = url;
  let fallbackTitle;
  if (url.startsWith('<')) {
    /* An iframe has a src: that is the page to link to. Embed URLs
       (youtube.com/embed/ID, player.vimeo.com/video/ID) are mapped back to the
       page a person would visit, which is also what oEmbed understands.
       Other markup (a pull-quote) is fine as it is, unless it needs the
       network, in which case there is nothing to link to. Scripts are stripped
       by the player's sanitizer, so a tweet's blockquote survives as its text. */
    const frame = url.match(/<iframe\b[^>]*\bsrc=["']([^"']+)["']/i);
    if (frame) {
      target = frame[1].startsWith('//') ? `https:${frame[1]}` : frame[1];
      target = target
        .replace(/^https?:\/\/(?:www\.)?youtube(?:-nocookie)?\.com\/embed\/([\w-]+).*$/i, 'https://www.youtube.com/watch?v=$1')
        .replace(/^https?:\/\/player\.vimeo\.com\/video\/(\d+).*$/i, 'https://vimeo.com/$1');
      fallbackTitle = url.match(/<iframe\b[^>]*\btitle=["']([^"']+)["']/i)?.[1];
      if (!isRemote(target)) {
        warn('dropping iframe with a relative or non-http src', target);
        delete slide.media;
        dropped++;
        continue;
      }
    } else if (/<(object|embed)\b|\bsrc=["']?(https?:)?\/\//i.test(url)) {
      warn('dropping network-dependent embed markup', '(no URL to link to)');
      delete slide.media;
      dropped++;
      continue;
    } else {
      continue;
    }
  }
  if (!isRemote(target)) continue;

  /* An image we can fetch becomes part of the tile. If that fails (or is
     switched off) it falls through to a link-out card like any other embed. */
  if (target === url && bundleImages && (isBundleable(url) || m.mimeType?.startsWith('image/'))) {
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
  const card = await makeLinkCard(target, outDir, { fallbackTitle });
  const note = card.error ? ` (${card.error})` : '';
  console.log(`  card: ${card.provider} — ${card.title || '(no title)'}${card.hasThumb ? ' + thumbnail' : ''}${note}`);
  slide.media = { url: card.html, caption: m.caption, credit: m.credit };
  carded++;
}

await writeFile(path.join(outDir, 'data.json'), JSON.stringify(timeline));

let html = await readFile(path.join(outDir, 'index.html'), 'utf8');
if (customCss !== undefined) {
  try {
    /* The pairing sets these five tokens inline on .tl-player, which beats any
       stylesheet rule that isn't !important. Say so, rather than let a theme
       silently do nothing. */
    for (const m of customCss.matchAll(/(--tl-(?:font-heading|font-body|body-size|headline-size|headline-weight))\s*:([^;}]*)/g)) {
      if (!/!important/.test(m[2])) {
        console.warn(`  warning: ${m[1]} in ${cssArg} will be ignored: the font pairing sets it inline. Add !important, or set fontPairing to one that suits.`);
      }
    }
    const local = await localizeCss(customCss, outDir);
    await writeFile(path.join(outDir, 'custom.css'), local.css);
    customStylesheets.push('/custom.css');
    fontFiles += local.files;
  } catch (e) {
    fail(`${cssArg}: ${e.message}`);
  }
}
html = html.replace('<!--FONTS-->', fontStylesheets.map(f => `<link rel="stylesheet" href="/fonts/${f}" />`).join('\n    '));
/* Author CSS goes last in <head>, after the player's own stylesheet that Vite injects. */
html = html.replace('</head>', `${customStylesheets.map(f => `  <link rel="stylesheet" href="${f}" />\n`).join('')}  </head>`);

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
console.log(`  ${files.length} files, ${(bytes / 1024).toFixed(0)} KiB${fontFiles ? `, ${fontFiles} font/css files` : ''}${bundled ? `, ${bundled} images bundled` : ''}${carded ? `, ${carded} link cards` : ''}${dropped ? `, ${dropped} dropped` : ''}`);
if (deadCode.size) {
  console.log(`  note: bundle still contains unreachable fetches to ${[...deadCode].join(', ')}`);
}
if (problems.length) {
  console.error('\nremote loads found; a tile cannot make these requests:');
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}

console.log(`
next:
  preview   open ${outDir} in https://make.webtil.es/ ("Watch tile dir…")
  publish   npx -p @dasl/tiles atile login   (once), then
            npx -p @dasl/tiles atile publish -s ${outDir}`);
