import { loadTimeline } from './atproto.ts';
import { extractOgData } from './og-data.ts';
import { renderPreviewPage, renderErrorPage } from './render.ts';

export interface Env {
  EMBED_BASE_URL: string;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    const isImage = url.pathname === '/ng/share/image';
    if (url.pathname !== '/ng/share' && !isImage) {
      return new Response('Not found', { status: 404 });
    }

    const src = url.searchParams.get('src');
    if (!src) {
      return new Response(renderErrorPage('Missing "src" parameter.'), {
        status: 400,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    }

    const plcDirectory = url.searchParams.get('plc') ?? undefined;
    const handleResolver = url.searchParams.get('resolver') ?? undefined;

    if (isImage) return proxyImage(src, { plcDirectory, handleResolver });

    const embedUrl = new URL(env.EMBED_BASE_URL);
    embedUrl.searchParams.set('src', src);
    if (plcDirectory) embedUrl.searchParams.set('plc', plcDirectory);
    if (handleResolver) embedUrl.searchParams.set('resolver', handleResolver);

    const result = await loadTimeline(src, { plcDirectory, handleResolver });

    if (!result.ok) {
      return new Response(renderErrorPage('This timeline could not be loaded.'), {
        status: 502,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    }

    const debug = url.searchParams.has('debug');
    const og = extractOgData(result.timeline);
    // Crawlers (Slack, iMessage) reject PDS blob URLs: the PDS serves them as
    // attachments with a sandbox CSP. Point og:image at our own proxy instead.
    if (og.image) {
      const proxied = new URL(url.origin + '/ng/share/image');
      proxied.searchParams.set('src', src);
      if (plcDirectory) proxied.searchParams.set('plc', plcDirectory);
      if (handleResolver) proxied.searchParams.set('resolver', handleResolver);
      og.image = proxied.toString();
    }
    const html = renderPreviewPage(og, url.toString(), embedUrl.toString(), { debug }, {
      atUri: result.atUri,
      authorDid: result.authorDid,
    });

    return new Response(html, {
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': debug ? 'no-store' : 'public, max-age=300',
      },
    });
  },
};

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/** Serves the timeline's OG image with crawler-friendly headers. */
async function proxyImage(
  src: string, cfg: { plcDirectory?: string; handleResolver?: string },
): Promise<Response> {
  const notFound = () => new Response('Not found', { status: 404 });
  const result = await loadTimeline(src, cfg);
  if (!result.ok) return notFound();
  const imageUrl = extractOgData(result.timeline).image;
  if (!imageUrl) return notFound();

  let target: URL;
  try { target = new URL(imageUrl); } catch { return notFound(); }
  if (target.protocol !== 'https:') return notFound();

  // Ask Cloudflare to downscale; if resizing is unavailable or fails, fall
  // back to the original bytes.
  let upstream = await fetch(target.toString(), {
    cf: { image: { width: 1200, fit: 'scale-down' } },
  } as RequestInit).catch(() => null);
  if (!upstream?.ok || !upstream.headers.get('content-type')?.startsWith('image/')) {
    upstream = await fetch(target.toString()).catch(() => null);
  }
  const type = upstream?.headers.get('content-type') ?? '';
  if (!upstream?.ok || !/^image\/(png|jpe?g|gif|webp)/.test(type)) return notFound();
  const len = Number(upstream.headers.get('content-length') ?? 0);
  if (len > MAX_IMAGE_BYTES) return notFound();

  return new Response(upstream.body, {
    headers: {
      'content-type': type,
      'cache-control': 'public, max-age=86400',
    },
  });
}
