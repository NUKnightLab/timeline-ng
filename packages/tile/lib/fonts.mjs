/*
 * Fonts, fetched at build time and saved into the tile (a tile can't load
 * them at runtime).
 *
 * Two sources:
 *
 * 1. A TimelineJS pairing (settings.fontPairing). lib/fonts.json, generated
 *    by scripts/build-template.mjs from the repo's font manifest, lists every
 *    unicode-range slice with its gstatic URL and SHA-256. We download them
 *    all and refuse a file whose bytes differ from the pinned hash, as the
 *    repo's own mirror does. The @font-face rules keep their unicode-range,
 *    so a viewer still only loads the scripts the text uses.
 *
 * 2. Any other Google Fonts family (--heading-font / --body-font). Nothing
 *    pins these, so they are taken as Google serves them today.
 */
import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { get } from './images.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const slug = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const sha256 = buf => createHash('sha256').update(buf).digest('hex');

/* Run `fn` over `items`, a few at a time. */
async function pool(items, fn, size = 6) {
  const queue = [...items];
  await Promise.all(Array.from({ length: size }, async () => {
    while (queue.length) await fn(queue.shift());
  }));
}

async function download(url) {
  return Buffer.from(await (await get(url, { timeout: 30000 })).arrayBuffer());
}

async function save(outDir, name, buf) {
  await mkdir(path.join(outDir, 'fonts'), { recursive: true });
  await writeFile(path.join(outDir, 'fonts', name), buf);
}

/** A pairing's fonts → fonts/<id>.css. Returns { css, files } or null for a system-font pairing. */
export async function loadPairingFonts(id, outDir) {
  const all = JSON.parse(await readFile(path.join(here, 'fonts.json'), 'utf8'));
  const families = all[id];
  if (!families || !Object.keys(families).length) return null;

  const rules = [];
  const jobs = [];
  for (const [family, faces] of Object.entries(families)) {
    for (const f of faces) {
      const name = `${slug(family)}-${f.weight}${f.style === 'italic' ? 'i' : ''}-${f.script}.woff2`;
      jobs.push({ f, name });
      rules.push(
        `@font-face {\n  font-family: '${family}';\n  font-style: ${f.style};\n  font-weight: ${f.weight};\n` +
        `  font-display: swap;\n  src: url(./${name}) format('woff2');\n` +
        (f.unicodeRange ? `  unicode-range: ${f.unicodeRange};\n` : '') + '}',
      );
    }
  }
  await pool(jobs, async ({ f, name }) => {
    const buf = await download(f.url);
    if (f.sha256 && sha256(buf) !== f.sha256) {
      throw new Error(`${name}: bytes differ from the pinned SHA-256; upstream may have republished`);
    }
    await save(outDir, name, buf);
  });
  await save(outDir, `${id}.css`, `/* ${id}: slices keep their unicode-range. */\n\n${rules.join('\n\n')}\n`);
  return { css: `${id}.css`, files: jobs.length };
}

/* Google serves woff2 slices (with unicode-range) to a modern browser, TTF to anything else. */
const CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

async function googleCss(family) {
  const name = encodeURIComponent(family).replace(/%20/g, '+');
  /* Ask for regular + bold, with italics; fall back when the family lacks them. */
  for (const spec of [`:ital,wght@0,400;0,700;1,400;1,700`, `:wght@400;700`, '']) {
    try {
      return await (await get(`https://fonts.googleapis.com/css2?family=${name}${spec}&display=swap`, {
        headers: { 'user-agent': CHROME },
      })).text();
    } catch { /* try the next spec */ }
  }
  throw new Error(`"${family}" was not found on Google Fonts`);
}

/** Any Google Fonts family → fonts/<slug>.css. */
export async function loadGoogleFont(family, outDir) {
  const css = await googleCss(family);
  const jobs = [];
  const out = css.replace(/url\((https:\/\/fonts\.gstatic\.com\/[^)]+\.woff2)\)/g, (_, url) => {
    const name = `${slug(family)}-${sha256(Buffer.from(url)).slice(0, 10)}.woff2`;
    jobs.push({ url, name });
    return `url(./${name})`;
  });
  if (!jobs.length) throw new Error(`no woff2 files in Google's stylesheet for "${family}"`);
  await pool(jobs, async ({ url, name }) => save(outDir, name, await download(url)));
  await save(outDir, `${slug(family)}.css`, out);
  return { css: `${slug(family)}.css`, files: jobs.length };
}

/**
 * Typography overrides. The player sets its pairing as inline custom
 * properties on .tl-player, so only an !important rule outranks them.
 */
export function tokenOverrides({ heading, body }) {
  const decl = [];
  if (heading) decl.push(`  --tl-font-heading: '${heading}', Georgia, Times, serif !important;`);
  if (body) decl.push(`  --tl-font-body: '${body}', 'Helvetica Neue', Helvetica, Arial, sans-serif !important;`);
  return `.tl-player {\n${decl.join('\n')}\n}\n`;
}
