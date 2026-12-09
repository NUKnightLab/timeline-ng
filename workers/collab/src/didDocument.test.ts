/**
 * The DID document the service publishes about itself.
 *
 * Not load-bearing in Phase 2 — nothing resolves it ([P26]) — so the point of
 * these is the thing that would be hardest to notice if it broke: an
 * environment publishing an identity that is not its own. Both would resolve,
 * both would look right, and the only symptom would be a token minted for the
 * wrong audience much later.
 *
 * Runs in workerd through the real entry point, so the routing and the lack
 * of authentication on it are tested too, not just the shape of the object.
 */
import { describe, it, expect } from 'vitest';
import { SELF, env } from 'cloudflare:test';

const WELL_KNOWN = 'https://drafts.invalid/.well-known/did.json';

interface DidDoc {
  id: string;
  service: { id: string; type: string; serviceEndpoint: string }[];
}

async function fetchDoc(): Promise<{ status: number; type: string | null; doc: DidDoc }> {
  const res = await SELF.fetch(WELL_KNOWN);
  return {
    status: res.status,
    type: res.headers.get('content-type'),
    doc: (await res.json()) as DidDoc,
  };
}

describe('the service DID document', () => {
  it('is served without a token, which is the whole point of it', async () => {
    const { status } = await fetchDoc();
    expect(status).toBe(200);
  });

  it('is served as application/did+json', async () => {
    const { type } = await fetchDoc();
    expect(type).toContain('application/did+json');
  });

  it('claims the DID this environment actually runs as, without the fragment', async () => {
    const { doc } = await fetchDoc();
    expect(doc.id).toBe(env.SERVICE_DID.split('#')[0]);
    expect(doc.id).not.toContain('#');
  });

  it('answers the service reference a rpc: audience names', async () => {
    // [P27]: the audience is `<did>#collab`, so a document with no service of
    // that id answers a question nobody asked.
    const { doc } = await fetchDoc();
    const fragment = env.SERVICE_DID.slice(env.SERVICE_DID.indexOf('#'));
    expect(fragment).toBe('#collab');
    expect(doc.service.map((s) => s.id)).toContain(fragment);
  });

  it('points at the host the DID is derived from', async () => {
    const { doc } = await fetchDoc();
    const host = doc.id.slice('did:web:'.length);
    expect(doc.service[0].serviceEndpoint).toBe(`https://${host}`);
  });

  it('is not reachable at another path', async () => {
    // The entry point's route list is exhaustive on purpose; a DID document
    // that also answered at `/did.json` would publish a second, unversioned
    // location for the service's identity.
    const res = await SELF.fetch('https://drafts.invalid/did.json');
    expect(res.status).toBe(404);
  });
});
