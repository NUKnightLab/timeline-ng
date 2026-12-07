/**
 * The CORS headers, which exist for the browser and for whatever gates the
 * host.
 *
 * Nothing here is about this service's own authentication — that is the Bearer
 * token, checked in `serviceAuth.ts`. These are about the two ways a request
 * can die before it arrives: an origin the Worker does not know, and a session
 * cookie the browser declines to send to a host behind Cloudflare Access.
 *
 * `Allow-Credentials` with a wildcard origin is the combination browsers
 * refuse outright, so the test that the origin is never `*` is the one worth
 * having — it would fail silently in the console, not here, if it regressed.
 */
import { describe, it, expect } from 'vitest';
import { SELF, env } from 'cloudflare:test';

const ALLOWED = env.ALLOWED_ORIGINS.split(',')[0];

function preflight(origin: string | null) {
  return SELF.fetch('https://drafts.invalid/draft/abc/membership', {
    method: 'OPTIONS',
    headers: origin ? { Origin: origin } : {},
  });
}

describe('preflight', () => {
  it('is answered without a token, because it cannot carry one', async () => {
    const res = await preflight(ALLOWED);
    expect(res.status).toBe(204);
  });

  it('names the asking origin rather than a wildcard', async () => {
    const res = await preflight(ALLOWED);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(ALLOWED);
    expect(res.headers.get('Access-Control-Allow-Origin')).not.toBe('*');
  });

  it('allows credentials, so a gated host can see its own cookie', async () => {
    const res = await preflight(ALLOWED);
    expect(res.headers.get('Access-Control-Allow-Credentials')).toBe('true');
  });

  it('allows the Authorization header the token travels in', async () => {
    const res = await preflight(ALLOWED);
    expect(res.headers.get('Access-Control-Allow-Headers')).toContain('Authorization');
  });

  it('varies on Origin, since the answer depends on it', async () => {
    const res = await preflight(ALLOWED);
    expect(res.headers.get('Vary')).toContain('Origin');
  });

  it('tells an unknown origin nothing it can use', async () => {
    const res = await preflight('https://not-ours.example');
    expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull();
    expect(res.headers.get('Access-Control-Allow-Credentials')).toBeNull();
  });
});
