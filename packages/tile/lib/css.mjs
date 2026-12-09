/*
 * Author-supplied CSS (--css theme.css), made safe for a tile.
 *
 * A tile can't load anything remote, so every remote reference in the
 * stylesheet is fetched now and rewritten to a file inside the tile:
 *
 *   @import url(https://fonts.googleapis.com/…)   → fetched and inlined; its
 *                                                   own url()s are handled too
 *   url(https://…/face.woff2)                      → fonts/<hash>.woff2
 *   url(https://…/bg.jpg)                          → media/<hash>.jpg
 *
 * The audience is a command-line practitioner, so a reference that can't be
 * fetched is an error, not a quiet degradation: they should know the tile
 * would render without it.
 */
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { get, MAX_IMAGE_BYTES } from './images.mjs';

const CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const KINDS = {
  'font/woff2': ['fonts', 'woff2'], 'font/woff': ['fonts', 'woff'], 'font/ttf': ['fonts', 'ttf'], 'font/otf': ['fonts', 'otf'],
  'application/font-woff2': ['fonts', 'woff2'], 'application/font-woff': ['fonts', 'woff'],
  'image/jpeg': ['media', 'jpg'], 'image/png': ['media', 'png'], 'image/webp': ['media', 'webp'],
  'image/gif': ['media', 'gif'], 'image/svg+xml': ['media', 'svg'], 'image/avif': ['media', 'avif'],
};
const URL_RE = /url\(\s*(["']?)(https?:\/\/[^)"']+)\1\s*\)/gi;
/* A URL may contain ';' (Google's do), so match to the closing quote or paren, not to a ';'. */
const IMPORT_RE = /@import\s+(?:url\(\s*(?:(["'])(https?:\/\/[^"']+)\1|(https?:\/\/[^)\s"']+))\s*\)|(["'])(https?:\/\/[^"']+)\4)\s*([^;]*);/gi;

async function replaceAsync(text, re, fn) {
  const jobs = [];
  text.replace(re, (...m) => { jobs.push(fn(...m)); return ''; });
  const results = await Promise.all(jobs);
  let i = 0;
  return text.replace(re, () => results[i++]);
}

async function fetchFile(url, outDir) {
  const res = await get(url, { timeout: 30000 });
  const type = res.headers.get('content-type')?.split(';')[0].trim().toLowerCase() ?? '';
  const ext = url.match(/\.(woff2?|ttf|otf)(?:[?#]|$)/i)?.[1].toLowerCase();
  const [dir, extension] = KINDS[type] ?? (ext ? ['fonts', ext] : [null]);
  if (!dir) throw new Error(`unsupported content type ${type || '(none)'}`);
  const body = Buffer.from(await res.arrayBuffer());
  if (dir === 'media' && body.length > MAX_IMAGE_BYTES) throw new Error(`image too large (${(body.length / 1024).toFixed(0)} KiB)`);
  const name = `${createHash('sha256').update(body).digest('hex').slice(0, 16)}.${extension}`;
  await mkdir(path.join(outDir, dir), { recursive: true });
  await writeFile(path.join(outDir, dir, name), body);
  return `/${dir}/${name}`;
}

/** Returns { css, files } with every remote reference replaced by a path in the tile. */
export async function localizeCss(css, outDir, depth = 0) {
  if (depth > 3) throw new Error('@import nesting too deep');
  let files = 0;

  /* Imports first: inline them, then handle what they reference. */
  css = await replaceAsync(css, IMPORT_RE, async (_m, _q1, quotedUrl, bareUrl, _q2, plainUrl, media) => {
    const url = quotedUrl ?? bareUrl ?? plainUrl;
    let res;
    try { res = await get(url, { headers: { 'user-agent': CHROME } }); } catch (e) { throw new Error(`@import ${url}: ${e.message}`); }
    const inner = await localizeCss(await res.text(), outDir, depth + 1);
    files += inner.files;
    return media.trim() ? `@media ${media.trim()} {\n${inner.css}\n}` : inner.css;
  });

  css = await replaceAsync(css, URL_RE, async (_m, _q, url) => {
    try {
      const local = await fetchFile(url, outDir);
      files++;
      return `url(${local})`;
    } catch (e) {
      throw new Error(`url(${url}): ${e.message}`);
    }
  });
  return { css, files };
}
