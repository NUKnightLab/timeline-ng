/*
 * Fetch a remote image at build time and save it into the tile's media/ dir.
 *
 * A tile can't load a remote <img>, but the build can: the bytes become a
 * resource of the tile, addressed by content hash so the same image used
 * twice is stored once.
 */
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const TIMEOUT_MS = 15000;
export const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
const WIDTH = 1000; // wider than a slide's media column; Wikimedia is asked to scale down to it

const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/svg+xml': 'svg', 'image/avif': 'avif' };
export const IMAGE_URL = /\.(jpe?g|gif|png|svg|webp|avif)(\?.*)?$/i;

export async function get(url, init = {}) {
  const res = await fetch(url, {
    redirect: 'follow',
    signal: AbortSignal.timeout(init.timeout ?? TIMEOUT_MS),
    headers: { 'user-agent': 'timeline-ng-tile-build', ...init.headers },
  });
  if (!res.ok) throw new Error(String(res.status));
  return res;
}

/** Download `url` into <outDir>/media/. Returns { path, mimeType, bytes }. */
export async function saveImage(url, outDir, maxBytes = MAX_IMAGE_BYTES) {
  const res = await get(url);
  const mimeType = res.headers.get('content-type')?.split(';')[0].trim() ?? '';
  const ext = EXT[mimeType];
  if (!ext) throw new Error(`not an image (${mimeType || 'no content-type'})`);
  const body = Buffer.from(await res.arrayBuffer());
  if (body.length > maxBytes) throw new Error(`too large (${(body.length / 1024).toFixed(0)} KiB)`);
  const name = `${createHash('sha256').update(body).digest('hex').slice(0, 16)}.${ext}`;
  await mkdir(path.join(outDir, 'media'), { recursive: true });
  await writeFile(path.join(outDir, 'media', name), body);
  return { path: `/media/${name}`, mimeType, bytes: body.length };
}

/*
 * Wikimedia: a file page, an image-viewer fragment, or an upload.wikimedia.org
 * URL all name a File: title. Ask that wiki's API for the file, scaled to
 * WIDTH when it is wider (an original can be tens of megabytes).
 */
function wikimediaFile(url) {
  let m = url.match(/^https?:\/\/(commons\.wikimedia|[a-z-]+\.wikipedia)\.org\/wiki\/([^/?#]+:[^?#]+)/i);
  if (m) return { host: `${m[1]}.org`, title: decodeURIComponent(m[2]) };
  m = url.match(/#\/media\/([^/?]+:[^?]+)/i);
  if (m) {
    const lang = url.match(/^https?:\/\/([a-z-]+)\.wikipedia\.org/i)?.[1];
    return { host: lang ? `${lang}.wikipedia.org` : 'commons.wikimedia.org', title: decodeURIComponent(m[1]) };
  }
  m = url.match(/^https?:\/\/upload\.wikimedia\.org\/wikipedia\/([a-z-]+)\/(?:thumb\/)?[0-9a-f]\/[0-9a-f]{2}\/([^/?#]+)/i);
  if (m) {
    return {
      host: m[1] === 'commons' ? 'commons.wikimedia.org' : `${m[1]}.wikipedia.org`,
      title: `File:${decodeURIComponent(m[2])}`,
    };
  }
  return null;
}

export const isWikimediaFile = url => !!wikimediaFile(url);

async function wikimediaImageUrl({ host, title }) {
  const api = `https://${host}/w/api.php?action=query&format=json&origin=*&prop=imageinfo&iiprop=url|size|mime&iiurlwidth=${WIDTH}&titles=${encodeURIComponent(title)}`;
  const j = await (await get(api)).json();
  const info = Object.values(j.query?.pages ?? {})[0]?.imageinfo?.[0];
  if (!info) throw new Error('file not found');
  return info.width > WIDTH && info.thumburl ? info.thumburl : info.url;
}

/** Can the build turn this remote URL into an image resource? */
export const isBundleable = url => isWikimediaFile(url) || IMAGE_URL.test(url);

/** Bundle a remote image (Wikimedia file or direct image URL). Throws on failure. */
export async function bundleImage(url, outDir) {
  const wm = wikimediaFile(url);
  return saveImage(wm ? await wikimediaImageUrl(wm) : url, outDir);
}
