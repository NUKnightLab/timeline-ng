/**
 * The collaboration server's entry point — docs/phase2-plan.md Stages 0–1.
 *
 * Routes `/draft/<id>` to that draft's Durable Object, and only after the
 * connecting client has proved who it is ([P4]). Stage 2 adds promotion and
 * access control: this says *who you are*, not yet *whether you may*.
 *
 * Note what is absent from `package.json`: `@knight-lab/timeline-ng-core`.
 * The service syncs a Yjs document and knows nothing about timelines — [P25],
 * which is coauthoring.md §10.6's seam written as a dependency list.
 */
import { AUTH_PROTOCOL, DID_HEADER, EXPIRY_HEADER } from './authProtocol.ts';
import { resolveDid, type ResolveEnv } from './resolveDid.ts';
import { verifyServiceAuth } from './serviceAuth.ts';

export { DraftRoom } from './room.ts';

export interface Env extends ResolveEnv {
  DRAFT: DurableObjectNamespace;
  /**
   * Origins allowed to make ordinary requests, comma-separated.
   *
   * Only the HTTP half needs this — a WebSocket handshake is not subject to
   * CORS, which is why Stage 1 never met it and promotion did immediately.
   */
  ALLOWED_ORIGINS?: string;
  /** Our own DID. A token minted for anyone else is refused. */
  SERVICE_DID: string;
  /** The single `lxm` we accept — [P27]. */
  SERVICE_LXM: string;
}

/** The header is a comma-separated list, in the client's order of preference. */
function protocols(request: Request): string[] {
  return (request.headers.get('Sec-WebSocket-Protocol') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * The service auth token, however this request carried it.
 *
 * A browser cannot set headers on a WebSocket, so the socket smuggles the
 * token through the subprotocol. An ordinary request has no such constraint
 * and uses `Authorization`, which is what it is for — borrowing the socket's
 * trick there would be a header that means nothing to anyone reading it.
 */
function presentedToken(request: Request): string | null {
  const bearer = request.headers.get('Authorization');
  if (bearer?.startsWith('Bearer ')) return bearer.slice('Bearer '.length).trim() || null;
  const [marker, token] = protocols(request);
  return marker === AUTH_PROTOCOL && token ? token : null;
}

/** Which origins may call the ordinary endpoints. */
function corsHeaders(request: Request, env: Env): Record<string, string> {
  const origin = request.headers.get('Origin');
  const allowed = (env.ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!origin || !allowed.includes(origin)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Allow-Methods': 'GET, PUT, POST, OPTIONS',
    // Not because this service uses cookies — it does not, authentication is
    // the Bearer token. It is because staging sits behind Cloudflare Access,
    // which does, and the browser only sends that session cookie on a
    // cross-origin request made with `credentials: 'include'` — which it in
    // turn only accepts against a response carrying this header and a named
    // origin. The echo above is that named origin: `*` is forbidden with
    // credentials, and is why the allowlist was already the right shape.
    'Access-Control-Allow-Credentials': 'true',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const cors = corsHeaders(request, env);
    // Answered before anything else, and deliberately without authentication:
    // a preflight carries no credentials by definition, so demanding one is
    // how a working request becomes "NetworkError" with nothing in the log
    // but a 401 nobody asked for.
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

    const url = new URL(request.url);

    // Our own DID document, before authentication because the whole point of
    // it is that a stranger can read it.
    //
    // Not load-bearing in Phase 2 — nothing resolves it, since the PDS does
    // not check `aud` and we verify the user rather than ourselves ([P26]).
    // Served anyway: a 404 at a published `did:web` is a bad look, and Phase
    // 3 may want it.
    if (url.pathname === '/.well-known/did.json') {
      return new Response(JSON.stringify(serviceDidDocument(env), null, 2), {
        headers: { 'content-type': 'application/did+json', ...cors },
      });
    }

    // `/draft/<id>` upgrades to a socket; the rest are ordinary requests the
    // room answers. The list is exhaustive on purpose — a path the room
    // handles but this does not reach it is a 404 from the wrong place, which
    // reads as the room being gone.
    const match = /^\/draft\/([A-Za-z0-9_-]{1,128})(\/promote|\/collaborators|\/membership|\/leave|\/unshare|\/media|\/media\/[a-z2-7]+)?$/.exec(url.pathname);
    if (!match) return new Response('Not found.', { status: 404 });
    const isSocket = !match[2];
    if (isSocket && request.headers.get('Upgrade') !== 'websocket') {
      return new Response('Expected a WebSocket upgrade.', { status: 426 });
    }

    const token = presentedToken(request);
    if (!token) return new Response('Authentication required.', { status: 401, headers: cors });

    // Read the issuer before verifying anything, purely to know whose document
    // to fetch. Nothing is trusted until the signature checks out against it.
    const unverifiedIssuer = readIssuer(token);
    if (!unverifiedIssuer) return new Response('Malformed token.', { status: 401, headers: cors });

    const didDocument = await resolveDid(unverifiedIssuer, env);
    if (!didDocument) return new Response('Could not resolve the issuer.', { status: 401, headers: cors });

    const result = verifyServiceAuth({
      token,
      audience: env.SERVICE_DID,
      method: env.SERVICE_LXM,
      didDocument,
      now: Math.floor(Date.now() / 1000),
    });
    if (!result.ok) {
      // The reason is safe to return: everything in it is about the token the
      // caller just presented, and a client that cannot tell "expired" from
      // "wrong audience" cannot do the right thing about either.
      return new Response(result.reason, { status: 401, headers: cors });
    }

    // idFromName, not newUniqueId: the same draft id must reach the same
    // object from every browser, which is the whole point of a DO here.
    const id = env.DRAFT.idFromName(match[1]);
    const forwarded = new Request(request);
    forwarded.headers.set(DID_HEADER, result.did);
    forwarded.headers.set(EXPIRY_HEADER, String(result.claims.exp));
    const response = await env.DRAFT.get(id).fetch(forwarded);
    if (!Object.keys(cors).length || response.status === 101) return response;
    const withCors = new Response(response.body, response);
    for (const [k, v] of Object.entries(cors)) withCors.headers.set(k, v);
    return withCors;
  },
};

/**
 * The `did:web` document for `SERVICE_DID` — ours, not a caller's.
 *
 * Named apart from the handler's `didDocument`, which is the *issuer's*: that
 * one is a `const` inside `fetch`, so it shadowed a plainer name for the whole
 * scope and the first call hit its temporal dead zone. A 500 on the one route
 * that takes no token.
 *
 * Derived from that one var rather than written out per environment, so
 * staging cannot end up publishing production's identity — the failure that
 * would be hardest to notice, since both would resolve and look right.
 *
 * The `type` is ours to choose: no registered service type covers a draft
 * store, and nothing consumes this in Phase 2. The service `id` is the
 * fragment [P27] requires, so the document answers the reference that a
 * `rpc:` audience actually names.
 */
function serviceDidDocument(env: Env): unknown {
  const hash = env.SERVICE_DID.indexOf('#');
  const did = hash === -1 ? env.SERVICE_DID : env.SERVICE_DID.slice(0, hash);
  const fragment = hash === -1 ? '#collab' : env.SERVICE_DID.slice(hash);
  // did:web encodes the port as %3A and path segments as colons; a bare host
  // is all we ever use, so decoding is enough to get back to an origin.
  const host = decodeURIComponent(did.slice('did:web:'.length).split(':')[0]);
  return {
    '@context': ['https://www.w3.org/ns/did/v1'],
    id: did,
    service: [
      {
        id: fragment,
        type: 'KnightLabDraftStore',
        serviceEndpoint: `https://${host}`,
      },
    ],
  };
}

/** The `iss` claim, read without verifying. Only used to find the key. */
function readIssuer(token: string): string | null {
  const body = token.split('.')[1];
  if (!body) return null;
  try {
    const json = JSON.parse(
      new TextDecoder().decode(
        Uint8Array.from(atob(body.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)),
      ),
    ) as { iss?: unknown };
    return typeof json.iss === 'string' && json.iss.startsWith('did:') ? json.iss : null;
  } catch {
    return null;
  }
}
