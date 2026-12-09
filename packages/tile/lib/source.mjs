/*
 * Read a timeline from somewhere other than a local file: an at:// record on
 * a PDS, or an http(s) URL serving timeline JSON.
 *
 * Mirrors packages/player/src/lib/loader.ts (same resolution, same blob
 * hydration) in plain Node, so this package needs no bundler or dependency to
 * do it. Media uploaded through the authoring app is stored as a `blobRef`;
 * here it becomes a getBlob URL, which the build then downloads into the tile
 * like any other remote file.
 */
import { get } from './images.mjs';

const PLC = 'https://plc.directory';
const RESOLVER = 'https://bsky.social';

export const isRemoteSource = s => /^(at|https?):\/\//i.test(s);

async function json(url) {
  return (await get(url)).json();
}

async function resolvePds(did) {
  const doc = did.startsWith('did:plc:')
    ? await json(`${PLC}/${did}`)
    : did.startsWith('did:web:')
      ? await json(`https://${did.slice('did:web:'.length)}/.well-known/did.json`)
      : (() => { throw new Error(`unsupported DID method: ${did}`); })();
  const svc = doc.service?.find(s => s.id === '#atproto_pds');
  if (!svc) throw new Error('no PDS service endpoint in the DID document');
  return svc.serviceEndpoint;
}

const cidOf = ref => (ref && typeof ref === 'object' && '$link' in ref ? ref.$link : String(ref ?? ''));

function hydrate(slide, pds, did) {
  const blobUrl = ref => `${pds}/xrpc/com.atproto.sync.getBlob?did=${did}&cid=${encodeURIComponent(cidOf(ref))}`;
  const out = { ...slide };
  if (slide.media?.blobRef) {
    out.media = { ...slide.media, url: blobUrl(slide.media.blobRef.ref), mimeType: slide.media.blobRef.mimeType };
  }
  if (slide.background?.blobRef) {
    out.background = { ...slide.background, url: blobUrl(slide.background.blobRef.ref), mimeType: slide.background.blobRef.mimeType };
  }
  return out;
}

export async function loadSource(source) {
  if (/^at:\/\//i.test(source)) {
    const m = source.match(/^at:\/\/([^/]+)\/([^/]+)\/([^/]+)$/);
    if (!m) throw new Error(`not a valid at:// record URI: ${source}`);
    const [, authority, collection, rkey] = m;
    const did = authority.startsWith('did:')
      ? authority
      : (await json(`${RESOLVER}/xrpc/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(authority)}`)).did;
    const pds = await resolvePds(did);
    const record = await json(
      `${pds}/xrpc/com.atproto.repo.getRecord?repo=${encodeURIComponent(did)}&collection=${encodeURIComponent(collection)}&rkey=${encodeURIComponent(rkey)}`,
    );
    const t = record.value?.timeline;
    if (!t) throw new Error('that record has no timeline field');
    return {
      ...t,
      events: (t.events ?? []).map(e => hydrate(e, pds, did)),
      ...(t.title ? { title: hydrate(t.title, pds, did) } : {}),
    };
  }
  const text = await (await get(source)).text();
  try { return JSON.parse(text); } catch {
    throw new Error('that URL did not return JSON (a published Google Sheet is not supported here yet)');
  }
}
