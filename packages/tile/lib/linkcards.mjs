/*
 * Turn a remote media URL into a link-out card.
 *
 * A tile cannot load a YouTube iframe or call an oEmbed API, but it may show
 * an ordinary <a href="https://…"> (the host decides what following it does).
 * So at BUILD time — where network is allowed — we look up a title and a
 * thumbnail, save the thumbnail into the tile, and replace the media with a
 * small block of markup. The player already renders a media `url` that starts
 * with "<" as sanitized HTML, so no player change is needed; the look comes
 * from src/linkcard.css.
 *
 * Every lookup fails soft: no title or thumbnail just means a plainer card.
 */
import { get, saveImage } from './images.mjs';

const MAX_THUMB_BYTES = 400 * 1024;

const PROVIDERS = [
  [/(^|\.)youtube\.com$|(^|\.)youtu\.be$/, 'YouTube'],
  [/(^|\.)vimeo\.com$/, 'Vimeo'],
  [/(^|\.)dailymotion\.com$/, 'Dailymotion'],
  [/(^|\.)soundcloud\.com$/, 'SoundCloud'],
  [/(^|\.)spotify\.com$/, 'Spotify'],
  [/(^|\.)wikipedia\.org$|(^|\.)wikimedia\.org$/, 'Wikipedia'],
  [/(^|\.)google\.com$/, 'Google'],
  [/(^|\.)bsky\.app$/, 'Bluesky'],
  [/(^|\.)(twitter|x)\.com$/, 'X / Twitter'],
  [/(^|\.)tiktok\.com$/, 'TikTok'],
  [/(^|\.)flickr\.com$/, 'Flickr'],
  [/(^|\.)wistia\.(com|net)$/, 'Wistia'],
];

const OEMBED = [
  [/(^|\.)youtube\.com$|(^|\.)youtu\.be$/, u => `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(u)}`],
  [/(^|\.)vimeo\.com$/, u => `https://vimeo.com/api/oembed.json?url=${encodeURIComponent(u)}`],
  [/(^|\.)dailymotion\.com$/, u => `https://www.dailymotion.com/services/oembed?format=json&url=${encodeURIComponent(u)}`],
  [/(^|\.)soundcloud\.com$/, u => `https://soundcloud.com/oembed?format=json&url=${encodeURIComponent(u)}`],
  [/(^|\.)spotify\.com$/, u => `https://open.spotify.com/oembed?url=${encodeURIComponent(u)}`],
];

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const decode = s => s
  .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'")
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>');

/* Page <title> and og: tags: the fallback for anything without an oEmbed. */
async function scrape(url) {
  const html = (await (await get(url)).text()).slice(0, 200_000);
  const meta = prop => {
    const m = html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]*content=["']([^"']*)["']`, 'i'))
      ?? html.match(new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${prop}["']`, 'i'));
    return m ? decode(m[1]) : undefined;
  };
  const title = meta('og:title') ?? html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1];
  const image = meta('og:image');
  return { title: title && decode(title).trim(), thumbnail: image && new URL(image, url).href };
}

async function lookup(url, host) {
  const wiki = url.match(/^https?:\/\/([a-z-]+)\.wikipedia\.org\/wiki\/([^?#]+)$/i);
  if (wiki) {
    const j = await (await get(`https://${wiki[1]}.wikipedia.org/api/rest_v1/page/summary/${wiki[2]}`)).json();
    return { title: j.title, description: j.extract, thumbnail: j.thumbnail?.source };
  }
  const oe = OEMBED.find(([re]) => re.test(host));
  if (oe) {
    try {
      const j = await (await get(oe[1](url))).json();
      return { title: j.title, thumbnail: j.thumbnail_url };
    } catch { /* fall through to scraping */ }
  }
  return scrape(url);
}

/** Returns { html, thumbnail?: boolean, looked: boolean } for one remote URL. */
export async function makeLinkCard(url, outDir, { fallbackTitle } = {}) {
  const host = new URL(url).hostname.replace(/^www\./, '');
  const provider = PROVIDERS.find(([re]) => re.test(host))?.[1] ?? host;

  let info = {};
  try { info = await lookup(url, host); } catch (e) { info = { error: e.message }; }

  let thumbPath;
  if (info.thumbnail) {
    try { thumbPath = (await saveImage(info.thumbnail, outDir, MAX_THUMB_BYTES)).path; } catch (e) { info.thumbError = e.message; }
  }

  const title = (info.title || fallbackTitle || '').trim();
  const html =
    `<a class="tl-linkcard" href="${esc(url)}">` +
    (thumbPath ? `<span class="tl-linkcard__thumb"><img src="${thumbPath}" alt=""></span>` : '') +
    `<span class="tl-linkcard__body">` +
    `<span class="tl-linkcard__provider">${esc(provider)}</span>` +
    `<span class="tl-linkcard__title">${esc(title || url)}</span>` +
    (info.description ? `<span class="tl-linkcard__desc">${esc(info.description.slice(0, 200))}</span>` : '') +
    `<span class="tl-linkcard__host">${esc(host)} ↗</span>` +
    `</span></a>`;
  return { html, provider, title, hasThumb: !!thumbPath, error: info.error ?? info.thumbError };
}
