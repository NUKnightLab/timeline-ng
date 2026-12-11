import type { RepoRecord, SourceContext } from './types.ts';

const PUBLIC_API = 'https://public.api.bsky.app';
const PLC = 'https://plc.directory';

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} — ${url}`);
  return (await res.json()) as T;
}

/** Handle or DID in, DID + PDS out. No sign-in: everything here is public. */
export async function resolveIdentity(input: string): Promise<SourceContext> {
  const raw = input.trim().replace(/^@/, '');
  if (!raw) throw new Error('Enter a handle or DID.');

  let did = raw;
  if (!raw.startsWith('did:')) {
    const r = await getJson<{ did: string }>(
      `${PUBLIC_API}/xrpc/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(raw)}`,
    );
    did = r.did;
  }

  const docUrl = did.startsWith('did:web:')
    ? `https://${did.slice('did:web:'.length)}/.well-known/did.json`
    : `${PLC}/${did}`;
  const doc = await getJson<{
    alsoKnownAs?: string[];
    service?: { id: string; serviceEndpoint: string }[];
  }>(docUrl);

  const pds = doc.service?.find(s => s.id === '#atproto_pds')?.serviceEndpoint;
  if (!pds) throw new Error(`No PDS listed in the DID document for ${did}.`);
  const handle = doc.alsoKnownAs?.find(a => a.startsWith('at://'))?.slice('at://'.length);
  return { did, pds, handle };
}

export async function describeRepo(ctx: SourceContext): Promise<string[]> {
  const r = await getJson<{ collections: string[] }>(
    `${ctx.pds}/xrpc/com.atproto.repo.describeRepo?repo=${encodeURIComponent(ctx.did)}`,
  );
  return r.collections;
}

/** Page through a collection, newest-first as the PDS returns it, up to `max` records. */
export async function listAll(
  ctx: SourceContext,
  collection: string,
  max = 500,
): Promise<RepoRecord[]> {
  const out: RepoRecord[] = [];
  let cursor: string | undefined;
  while (out.length < max) {
    const url =
      `${ctx.pds}/xrpc/com.atproto.repo.listRecords?repo=${encodeURIComponent(ctx.did)}` +
      `&collection=${encodeURIComponent(collection)}&limit=100` +
      (cursor ? `&cursor=${encodeURIComponent(cursor)}` : '');
    const page = await getJson<{ records: RepoRecord[]; cursor?: string }>(url);
    out.push(...page.records);
    cursor = page.cursor;
    if (!cursor || page.records.length === 0) break;
  }
  return out.slice(0, max);
}

export function blobUrl(ctx: SourceContext, cid: string): string {
  return `${ctx.pds}/xrpc/com.atproto.sync.getBlob?did=${encodeURIComponent(ctx.did)}&cid=${encodeURIComponent(cid)}`;
}

/** Link to a generic record browser, so every slide can point back at its source. */
export function sourceLink(atUri: string): string {
  return `https://pdsls.dev/${atUri}`;
}
