import { BrowserOAuthClient } from '@atproto/oauth-client-browser';
import type { OAuthSession } from '@atproto/oauth-client-browser';
import { Agent } from '@atproto/api';
import type { ATProtoBlobRef, TLEvent, TLMedia, TLSettings, TLTimeline } from '@knight-lab/timeline-ng-core';
import { TIMELINE_RECORD_VERSION } from '@knight-lab/timeline-ng-core';
import { collections, harvestSearchText, mergeSearchText } from './collections.ts';
import type { CollectionDef, ContextIndex, RecordRow } from './collections.ts';
import { clearMediaCache } from './mediaCache.ts';
import { stripHtml } from './text.ts';

// ── Config ──────────────────────────────────────────────────────────────────

const PLC_URL = import.meta.env.VITE_ATPROTO_PLC_URL as string | undefined;
const HANDLE_RESOLVER = import.meta.env.VITE_ATPROTO_HANDLE_RESOLVER as string | undefined;
const ALLOW_HTTP = import.meta.env.VITE_ATPROTO_ALLOW_HTTP === 'true';
const CLIENT_ID_ENV = import.meta.env.VITE_ATPROTO_CLIENT_ID as string | undefined;

const TIMELINE_COLLECTION = 'com.knightlab.timeline';

// ── Reactive session state ───────────────────────────────────────────────────

export type AuthState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'signed-in'; session: OAuthSession; agent: Agent; handle: string; avatar?: string }
  | { status: 'error'; error: string };

let _state = $state<AuthState>({ status: 'idle' });
export function getAuthState() { return _state; }

let _availableCollections = $state<CollectionDef[]>([]);
export function getAvailableCollections() { return _availableCollections; }

// ── Client singleton ─────────────────────────────────────────────────────────

/**
 * Scope for the loopback client devnet signs in with.
 *
 * The `rpc:` permission is what lets the app call `getServiceAuth` for the
 * collaboration server — granular scopes require one naming the exact
 * (lxm, aud) pair, and `transition:generic` (which would blanket-allow it)
 * is deliberately not used anywhere here. See docs/phase2-plan.md [P19].
 *
 * **The `%23collab` is load-bearing.** A `rpc:` permission's audience must be
 * an absolute DID *service reference* — `did#serviceId` — not a bare DID.
 * `RpcPermission.fromString` returns null for a bare one, and an unparseable
 * permission is dropped from the granted scope without comment, so the sign-in
 * appears to work and `getServiceAuth` then fails with "missing required
 * scope". The token's `aud` has to carry the same fragment to match.
 */
const DEVNET_SCOPE =
  'atproto repo:com.knightlab.timeline blob:*/* ' +
  'rpc:com.knightlab.drafts.connect?aud=did:web:drafts.devnet.internal%23collab';

function buildWriteLoopbackClientId(location: Location): string {
  const host = location.hostname === 'localhost' ? '127.0.0.1' : location.hostname;
  const port = location.port ? `:${location.port}` : '';
  const redirectUri = `http://${host}${port}/`;
  return `http://localhost?redirect_uri=${encodeURIComponent(redirectUri)}&scope=${encodeURIComponent(DEVNET_SCOPE)}`;
}

let _client: BrowserOAuthClient | null = null;

async function client(): Promise<BrowserOAuthClient> {
  if (_client) return _client;

  _client = await BrowserOAuthClient.load({
    clientId: CLIENT_ID_ENV ?? buildWriteLoopbackClientId(window.location),
    handleResolver: HANDLE_RESOLVER ?? 'https://bsky.social',
    plcDirectoryUrl: PLC_URL,
    allowHttp: ALLOW_HTTP,
    onDelete() {
      _state = { status: 'idle' };
    },
  });

  return _client;
}

function _applySession(session: OAuthSession) {
  const agent = new Agent(session);
  _state = { status: 'signed-in', session, agent, handle: session.sub };

  void _resolveProfile(session, agent);
  void _detectCollections(agent);
}

async function _detectCollections(agent: Agent): Promise<void> {
  const results = await Promise.allSettled(
    collections.map(def =>
      agent.com.atproto.repo.listRecords({ repo: agent.assertDid, collection: def.nsid, limit: 1 })
    )
  );
  _availableCollections = collections.filter((_, i) => {
    const r = results[i];
    return r.status === 'fulfilled' && r.value.data.records.length > 0;
  });
}

async function _resolveProfile(session: OAuthSession, agent: Agent): Promise<void> {
  try {
    const [repoResp, profileResp] = await Promise.allSettled([
      agent.com.atproto.repo.describeRepo({ repo: session.sub }),
      agent.com.atproto.repo.getRecord({ repo: session.sub, collection: 'app.bsky.actor.profile', rkey: 'self' }),
    ]);

    if (_state.status !== 'signed-in' || _state.session !== session) return;

    const handle = repoResp.status === 'fulfilled' ? repoResp.value.data.handle : _state.handle;

    let avatar: string | undefined;
    if (profileResp.status === 'fulfilled') {
      // getRecord decodes blob refs into BlobRef instances (ref becomes a CID object, not { $link }) — see uploadBlob() below
      const rec = profileResp.value.data.value as { avatar?: { ref?: { toString(): string } } };
      const cid = rec.avatar?.ref?.toString();
      if (cid) {
        const base = session.server.issuer.replace(/\/$/, '');
        avatar = `${base}/xrpc/com.atproto.sync.getBlob?did=${session.sub}&cid=${encodeURIComponent(cid)}`;
      }
    }

    _state = { ..._state, handle, avatar };
  } catch {
    // profile resolution is best-effort
  }
}

// ── Public API ───────────────────────────────────────────────────────────────

/** DID of the signed-in user, or null. Used to scope browser-local caches. */
export function getCurrentDid(): string | null {
  return _state.status === 'signed-in' ? _state.session.sub : null;
}

export function clearAuthError(): void {
  if (_state.status === 'error') _state = { status: 'idle' };
}

export async function initAuth(): Promise<void> {
  _state = { status: 'loading' };
  try {
    const c = await client();
    const result = await c.init();
    if (result) {
      _applySession(result.session);
    } else {
      _state = { status: 'idle' };
    }
  } catch (err) {
    _state = { status: 'error', error: String(err) };
  }
}

export async function signIn(handle: string, restoreView: 'home' | 'editor' = 'editor'): Promise<void> {
  _state = { status: 'loading' };
  try {
    const c = await client();
    // OAuth navigates away and back; remember which screen to land on so
    // signing in from Home doesn't drop the user into the editor.
    sessionStorage.setItem('tl-post-auth-restore', '1');
    sessionStorage.setItem('tl-post-auth-view', restoreView);
    await c.signIn(handle);
    // Browser navigates away; nothing more to do here.
  } catch (err) {
    sessionStorage.removeItem('tl-post-auth-restore');
    sessionStorage.removeItem('tl-post-auth-view');
    _state = { status: 'error', error: String(err) };
  }
}

export async function signOut(): Promise<void> {
  if (_state.status !== 'signed-in') return;
  const { session } = _state;
  clearMediaCache(session.sub);
  _state = { status: 'idle' };
  _availableCollections = [];
  try {
    const c = await client();
    await c.revoke(session.sub);
  } catch {
    // Already signed out locally; ignore network errors.
  }
}

// ── PDS persistence ──────────────────────────────────────────────────────────

function generateRkey(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

function rkeyFromUri(uri: string): string {
  return uri.split('/').at(-1) ?? generateRkey();
}

/**
 * Writing a timeline to the PDS. Called publishing, not saving: an atproto repo
 * is public, so the record is readable by anyone the moment this succeeds.
 */
export type PublishResult =
  | { ok: true; uri: string; cid: string; createdAt: string }
  /**
   * The record changed under us. Distinguished from an ordinary failure
   * because it is the only one where nothing is wrong with what we sent: the
   * write was refused to protect someone else's version.
   */
  | { ok: false; conflict: true; error: string }
  | { ok: false; conflict?: false; error: string };

/**
 * Mint a short-lived service auth token naming `aud`.
 *
 * This is how the collaboration server learns who someone is without us ever
 * handing it a credential that can act on their behalf — docs/phase2-plan.md
 * [P4]. The PDS signs the token with the account's own repo key; the server
 * checks that signature against the DID document and nothing else.
 *
 * `lxm` is not optional in practice: the PDS caps a method-less token at one
 * minute, and the server refuses one outright because it would authenticate
 * its bearer for anything.
 *
 * Requires the session to hold an `rpc:<lxm>?aud=<aud>` permission. Granular
 * scopes do not grant RPC by default, so a session authorized before that
 * permission was added to the client metadata will fail here — see [P20] on
 * re-consent.
 */
/**
 * How long a minted token lasts, and how to make that short on purpose.
 *
 * Fifty minutes is the real value. The whole re-mint path — the server's
 * 4401, the client's reconnection, the note the reader sees — therefore takes
 * the better part of an hour to reach, which is long enough that it went
 * untested until a tab left open overnight tested it for us. In a dev build
 * `VITE_COLLAB_TOKEN_LIFETIME=90` runs the same path in ninety seconds.
 *
 * Dev only: a deployed build has the literal 3000 here and no branch.
 */
const TOKEN_LIFETIME_S = (() => {
  if (!import.meta.env.DEV) return 3_000;
  const asked = Number(import.meta.env.VITE_COLLAB_TOKEN_LIFETIME);
  return Number.isFinite(asked) && asked > 0 ? asked : 3_000;
})();

export async function mintServiceAuth(
  aud: string,
  lxm: string,
  lifetimeSeconds = TOKEN_LIFETIME_S,
): Promise<string> {
  if (_state.status !== 'signed-in') throw new Error('Not signed in.');
  const { agent } = _state;
  const resp = await agent.com.atproto.server.getServiceAuth({
    aud,
    lxm,
    // The ceiling is an hour; staying under it leaves room for clock skew
    // without the PDS refusing with BadExpiration.
    exp: Math.floor(Date.now() / 1000) + lifetimeSeconds,
  });
  return resp.data.token;
}

/**
 * The handle an account currently goes by, for showing a person to a person.
 *
 * The inverse of `resolveHandle`, and deliberately best-effort: a handle can
 * change, an account can go away, and the network can be down. Every caller
 * falls back to the DID, which is ugly and always right — the same trade
 * `DraftSummary.ownerHandle` already makes.
 *
 * Cached for the session because a collaborator list re-renders far more
 * often than anybody renames themselves.
 */
const _handleByDid = new Map<string, string>();

export function cachedHandle(did: string): string | undefined {
  return _handleByDid.get(did);
}

/** Remember a handle we already know, so the list can show it immediately. */
export function rememberHandle(did: string, handle: string): void {
  _handleByDid.set(did, handle.replace(/^@/, ''));
}

/**
 * The handle in a DID document, verified against the directory that issued it.
 *
 * `alsoKnownAs` is whatever the DID's controller put there, so taking it at
 * face value would let anyone display themselves as anyone. Resolving the
 * claimed handle back and requiring it to name the same DID is what makes it
 * a fact rather than an assertion; a mismatch returns nothing, and the caller
 * falls back to the DID.
 */
async function publicHandleForDid(did: string): Promise<string | null> {
  const plc = PLC_URL ?? 'https://plc.directory';
  const resolver = HANDLE_RESOLVER ?? 'https://bsky.social';

  let doc: { alsoKnownAs?: string[] };
  if (did.startsWith('did:plc:')) {
    const resp = await fetch(`${plc}/${encodeURIComponent(did)}`);
    if (!resp.ok) return null;
    doc = await resp.json() as { alsoKnownAs?: string[] };
  } else if (did.startsWith('did:web:')) {
    const host = decodeURIComponent(did.slice('did:web:'.length).split(':')[0]);
    const resp = await fetch(`https://${host}/.well-known/did.json`);
    if (!resp.ok) return null;
    doc = await resp.json() as { alsoKnownAs?: string[] };
  } else {
    return null;
  }

  const claimed = doc.alsoKnownAs?.find((a) => a.startsWith('at://'))?.slice('at://'.length);
  if (!claimed) return null;

  const check = await fetch(
    `${resolver}/xrpc/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(claimed)}`,
  );
  if (!check.ok) return null;
  const { did: resolved } = await check.json() as { did?: string };
  return resolved === did ? claimed : null;
}

/**
 * Resolved publicly, not through the signed-in account's own PDS.
 *
 * This used to call `describeRepo` on `_state.agent`, which is bound to the
 * *reader's* PDS — and a PDS answers `describeRepo` only for repos it hosts.
 * On the devnet every account lives in one container, so it always worked; on
 * the real network a collaborator and an owner are routinely on different
 * PDSes and it returns `RepoNotFound` every time. The symptom was a
 * collaborator seeing neither "Owned by …" nor the button explaining who may
 * publish, with nothing in the console and nothing a reload could fix.
 *
 * The agent stays as a fallback for the case the public path cannot serve:
 * an account on the same PDS whose directory entry is unreachable.
 */
export async function handleForDid(did: string): Promise<string | null> {
  const known = _handleByDid.get(did);
  if (known) return known;

  try {
    const found = await publicHandleForDid(did);
    if (found) {
      _handleByDid.set(did, found);
      return found;
    }
  } catch {
    // Fall through to the agent.
  }

  if (_state.status !== 'signed-in') return null;
  try {
    const resp = await _state.agent.com.atproto.repo.describeRepo({ repo: did });
    const handle = resp.data.handle;
    if (handle) _handleByDid.set(did, handle);
    return handle ?? null;
  } catch {
    return null;
  }
}

/**
 * Turn a handle into the DID that identifies the account for good.
 *
 * Invitations are typed as handles because that is what people know each
 * other by, and stored as DIDs because a handle is a label its owner can
 * change — an invitation that stopped applying when someone renamed
 * themselves would be a quiet way to lose access.
 */
export async function resolveHandle(handle: string): Promise<string | null> {
  if (_state.status !== 'signed-in') throw new Error('Not signed in.');
  const cleaned = handle.trim().replace(/^@/, '');
  if (!cleaned) return null;
  if (cleaned.startsWith('did:')) return cleaned;
  try {
    const resp = await _state.agent.com.atproto.identity.resolveHandle({ handle: cleaned });
    return resp.data.did;
  } catch {
    return null;
  }
}

export async function uploadBlob(file: Blob): Promise<ATProtoBlobRef> {
  if (_state.status !== 'signed-in') throw new Error('Not signed in.');
  const { agent } = _state;
  const buf = await file.arrayBuffer();
  const resp = await agent.com.atproto.repo.uploadBlob(new Uint8Array(buf), { encoding: file.type });
  const blob = resp.data.blob;
  // blob.ref is normally a CID class instance rather than the plain { $link }
  // a record holds, so it has to be converted explicitly — but not with
  // `toString()`, which is how `"[object Object]"` got into records: the same
  // response reaches us with its prototype stripped often enough to matter,
  // and a stripped CID stringifies to exactly that.
  const cid = extractCid(blob.ref);
  // The blob is on the PDS either way; what is refused here is attaching a
  // reference nothing can resolve. A failed upload is visible and retried. A
  // record published with a broken reference is public and silently wrong.
  if (!cid) throw new Error('The upload succeeded but the server returned a blob reference this could not read.');
  return {
    $type: 'blob',
    ref: { $link: cid },
    mimeType: blob.mimeType,
    size: blob.size,
  };
}

/** Construct the CDN URL for a blob stored on this user's PDS. */
export function blobUrl(cid: string): string {
  if (_state.status !== 'signed-in' || !cid) return '';
  const base = _state.session.server.issuer.replace(/\/$/, '');
  return `${base}/xrpc/com.atproto.sync.getBlob?did=${_state.session.sub}&cid=${encodeURIComponent(cid)}`;
}

export { cacheLocalBlobUrl, getCachedBlobUrl } from './blobCache.ts';
import { getCachedBlobUrl } from './blobCache.ts';

export function localOrPdsBlobUrl(cid: string): string {
  return getCachedBlobUrl(cid) ?? blobUrl(cid);
}

/**
 * A cid that could address a blob, as opposed to any other string.
 *
 * Base32 CIDv1 and base58 CIDv0 are both long and alphanumeric, which is
 * enough to tell either from the one value that must never reach a record:
 * the string `"[object Object]"`.
 */
function isCidLike(value: string): boolean {
  return /^[A-Za-z0-9]{32,}$/.test(value);
}

/**
 * The cid out of whatever form a blob reference's `ref` has arrived in.
 *
 * Four forms reach this, and the difference is not cosmetic — writing the
 * wrong one into a record publishes a reference to a blob that does not
 * exist:
 *
 * - `{ $link }`, which is what a record stores and what we write;
 * - a `CID` class instance, which is what `@atproto/api` decodes a response
 *   into;
 * - `{ '/': cid }`, `CID.toJSON()` — and what a CID becomes once it has been
 *   through `structuredClone` or a JSON round trip, which is the fate of
 *   anything held in the collaborative document;
 * - a CID whose prototype is gone and which kept no `'/'`: unusable.
 *
 * That last form is why this cannot end at `String(ref)`. Such an object
 * stringifies to `"[object Object]"`, and that string was reaching published
 * records as `settings.ogImage.blobRef.ref.$link` — a share image addressing
 * nothing. The result is checked rather than trusted for the same reason: a
 * draft that already holds the broken value would otherwise keep publishing
 * it, since `"[object Object]"` is a perfectly good string sitting in a
 * perfectly good `$link`.
 *
 * An empty return means "no usable reference", which every caller already has
 * a branch for. A plausible-looking lie is what there was no branch for.
 */
export function extractCid(ref: unknown): string {
  if (!ref) return '';
  if (typeof ref === 'string') return isCidLike(ref) ? ref : '';
  if (typeof ref !== 'object') return '';
  const obj = ref as Record<string, unknown>;
  for (const key of ['$link', '/'] as const) {
    const value = obj[key];
    if (typeof value === 'string') return isCidLike(value) ? value : '';
  }
  const stringified = String(ref);
  return isCidLike(stringified) ? stringified : '';
}

/**
 * A blob reference in the plain `{ $link }` form the record itself stores.
 *
 * `uploadBlob` writes that form and the record holds it, but a `getRecord`
 * response decodes it back into `BlobRef` and `CID` class instances. The
 * declared type says `ref: { $link: string }` and the cast on
 * `resp.data.value` lets the difference through, so nothing catches it at
 * compile time.
 *
 * It matters because this object is stored verbatim in the collaborative
 * document, and `Y.Map.set` switches on `value.constructor`: a plain object is
 * accepted and anything else is rejected outright with "Unexpected content
 * type". A `BlobRef` landing there threw inside `writeGroup`, which meant
 * opening any published timeline with an uploaded image failed before the
 * editor was ever shown.
 */
export function plainBlobRef(blobRef: ATProtoBlobRef): ATProtoBlobRef {
  return {
    $type: 'blob',
    ref: { $link: extractCid(blobRef.ref) },
    mimeType: blobRef.mimeType,
    size: blobRef.size,
  };
}

function hydrateBlobRefs(events: TLEvent[], base: string, did: string): TLEvent[] {
  return events.map(ev => {
    const cidUrl = (cid: string) => cid ? `${base}/xrpc/com.atproto.sync.getBlob?did=${did}&cid=${encodeURIComponent(cid)}` : '';
    const media = ev.media?.blobRef ? plainBlobRef(ev.media.blobRef) : undefined;
    const background = ev.background?.blobRef ? plainBlobRef(ev.background.blobRef) : undefined;
    return {
      ...ev,
      ...(media ? { media: { ...ev.media, blobRef: media, url: cidUrl(media.ref.$link), mimeType: media.mimeType } } : {}),
      ...(background ? { background: { ...ev.background, blobRef: background, url: cidUrl(background.ref.$link) } } : {}),
    };
  });
}

function stripBlobUrls(events: TLEvent[]): TLEvent[] {
  return events.map(ev => {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const media = ev.media?.blobRef ? (({ url: _u, mimeType: _m, ...rest }) => rest)(ev.media) : ev.media;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const background = ev.background?.blobRef ? (({ url: _u, ...rest }) => rest)(ev.background) : ev.background;
    return { ...ev, ...(media !== ev.media ? { media } : {}), ...(background !== ev.background ? { background } : {}) };
  });
}

function hydrateOgImage(settings: TLSettings | undefined, base: string, did: string): TLSettings | undefined {
  const raw = settings?.ogImage?.blobRef;
  if (!raw) return settings;
  // Normalised before the cid check, not after: settings are written into a
  // Y.Map too, and a class instance nested in there does not throw the way a
  // top-level one does — it is encoded as whatever its internal fields happen
  // to be, which would quietly replace a usable reference with rubbish and
  // publish that back.
  const blobRef = plainBlobRef(raw);
  const cid = blobRef.ref.$link;
  if (!cid) return { ...settings, ogImage: { ...settings.ogImage, blobRef } };
  return {
    ...settings,
    ogImage: {
      ...settings.ogImage,
      blobRef,
      url: `${base}/xrpc/com.atproto.sync.getBlob?did=${did}&cid=${encodeURIComponent(cid)}`,
    },
  };
}

/** Exported for the test that pins the self-healing behaviour below. */
export function stripOgImageUrl(settings: TLSettings | undefined): TLSettings | undefined {
  if (!settings?.ogImage?.blobRef) return settings;
  // A reference that cannot be read is dropped rather than published again.
  // Drafts that already hold the broken one are the reason: the poster is
  // regenerated on every publish, but only best-effort, so a generation that
  // fails would otherwise carry the old garbage back out to the record.
  if (!extractCid(settings.ogImage.blobRef.ref)) {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { ogImage: _og, ...rest } = settings;
    return rest;
  }
  if (!settings.ogImage.url) return settings;
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { url: _u, ...ogImage } = settings.ogImage;
  return { ...settings, ogImage };
}

/**
 * Whether a thrown error is the PDS refusing a compare-and-swap.
 *
 * The XRPC client throws an error carrying the lexicon's error name rather
 * than a status code we could match on, and the shape is not in its public
 * types, so this reads the named field. Verified against the reference
 * implementation on 2026-11-02: an `InvalidSwapError`, status 400, `error`
 * exactly `'InvalidSwap'`, and a message of the form `Record was at
 * bafy…` — which notably does *not* contain the error name, so the
 * message test below never fires there and is only a fallback for an
 * implementation that reports it differently. An `InvalidRequest` from a
 * malformed write does not match either, which is the point: a bug in what we
 * sent must not be mistaken for someone else's work being protected.
 */
function isSwapFailure(err: unknown): boolean {
  const named = (err as { error?: unknown })?.error;
  if (typeof named === 'string' && named === 'InvalidSwap') return true;
  return /InvalidSwap/i.test(String(err));
}

/**
 * @param baseCid The version of the record this draft last agreed with, passed
 * to the PDS as `swapRecord` so the write is refused if anything has published
 * over it since. Omitted for a first publish — the rkey is freshly generated,
 * so there is nothing to swap against — and omitted for drafts made before the
 * base CID was recorded, which have no version to assert and are left with the
 * old last-write-wins behaviour until their next successful publish gives them
 * one.
 */
export async function publishTimeline(
  timeline: TLTimeline,
  meta: { title?: string; createdAt?: string },
  existingUri?: string,
  baseCid?: string,
): Promise<PublishResult> {
  if (_state.status !== 'signed-in') {
    return { ok: false, error: 'Not signed in.' };
  }
  const { agent } = _state;
  const rkey = existingUri ? rkeyFromUri(existingUri) : generateRkey();

  try {
    const cleanTimeline: TLTimeline = {
      ...timeline,
      events: stripBlobUrls(timeline.events),
      ...(timeline.title ? { title: stripBlobUrls([timeline.title])[0] } : {}),
      ...(timeline.settings ? { settings: stripOgImageUrl(timeline.settings) } : {}),
    };
    // Preserved across republishes where the document knows it, so the field
    // means what it says. A document that has never published, or one made
    // before this was recorded, stamps now — the behaviour every publish had
    // before this change.
    const createdAt = meta.createdAt ?? new Date().toISOString();
    const resp = await agent.com.atproto.repo.putRecord({
      repo: agent.assertDid,
      collection: TIMELINE_COLLECTION,
      rkey,
      record: {
        $type: TIMELINE_COLLECTION,
        ...(meta.title ? { title: meta.title } : {}),
        schemaVersion: TIMELINE_RECORD_VERSION,
        timeline: cleanTimeline,
        createdAt,
      },
      ...(baseCid ? { swapRecord: baseCid } : {}),
    });
    return { ok: true, uri: resp.data.uri, cid: resp.data.cid, createdAt };
  } catch (err) {
    if (isSwapFailure(err)) {
      return { ok: false, conflict: true, error: 'The published version changed since this draft last agreed with it.' };
    }
    return { ok: false, error: String(err) };
  }
}

// ── Repo browser ─────────────────────────────────────────────────────────────

export type CollectionMediaItem = {
  uri: string;
  nsid: string;
  media: TLMedia;
  label?: string;
  prefill?: { caption?: string; credit?: string };
  webUrl?: string;
  /** Lowercased blob of every searchable string in the source record. */
  searchText?: string;
};

/** Max records enumerated per collection, so a huge repo can't hang the browser. */
export const MAX_COLLECTION_RECORDS = 3000;

const LIST_PAGE_SIZE = 100; // listRecords caps at 100

function toMediaItem(
  def: CollectionDef,
  uri: string,
  value: unknown,
  handle: string,
): CollectionMediaItem | null {
  const media = def.extractMedia(value);
  if (!media) return null;
  const label = def.extractLabel?.(value) ?? undefined;
  const prefill = def.extractPrefill?.(value) ?? undefined;
  const webUrl = def.webUrl?.(uri, handle) ?? undefined;
  return {
    uri,
    nsid: def.nsid,
    media,
    label,
    prefill,
    webUrl,
    searchText: harvestSearchText(value, def.label),
  };
}

export async function getCollectionItem(uri: string): Promise<CollectionMediaItem | null> {
  if (_state.status !== 'signed-in') return null;
  const parts = uri.split('/');
  const repo = parts[2];
  const nsid = parts[3];
  const rkey = parts[4];
  if (!repo || !nsid || !rkey) return null;
  const def = collections.find(c => c.nsid === nsid);
  if (!def) return null;
  const { agent } = _state;
  const handle = _state.handle;
  try {
    const resp = await agent.com.atproto.repo.getRecord({ repo, collection: nsid, rkey });
    return toMediaItem(def, uri, resp.data.value, handle);
  } catch {
    return null;
  }
}

export async function listCollectionMedia(
  nsid: string,
  cursor?: string,
): Promise<{ items: CollectionMediaItem[]; cursor?: string }> {
  if (_state.status !== 'signed-in') return { items: [] };
  const def = collections.find(c => c.nsid === nsid);
  if (!def) return { items: [] };
  const { agent } = _state;
  const handle = _state.handle;
  const resp = await agent.com.atproto.repo.listRecords({
    repo: agent.assertDid,
    collection: nsid,
    limit: LIST_PAGE_SIZE,
    cursor,
  });
  const items = resp.data.records.flatMap(r => {
    const item = toMediaItem(def, r.uri as string, r.value, handle);
    return item ? [item] : [];
  });
  return { items, cursor: resp.data.cursor };
}

/** Enumerate a whole collection as raw records, for context joins. */
async function listAllRecords(
  nsid: string,
  shouldContinue?: () => boolean,
): Promise<RecordRow[]> {
  if (_state.status !== 'signed-in') return [];
  const { agent } = _state;
  const rows: RecordRow[] = [];
  let cursor: string | undefined;

  for (;;) {
    if (shouldContinue && !shouldContinue()) break;
    const resp = await agent.com.atproto.repo.listRecords({
      repo: agent.assertDid,
      collection: nsid,
      limit: LIST_PAGE_SIZE,
      cursor,
    });
    for (const r of resp.data.records) rows.push({ uri: r.uri as string, value: r.value });
    cursor = resp.data.cursor;
    if (!cursor || rows.length >= MAX_COLLECTION_RECORDS) break;
  }

  return rows;
}

/**
 * Enumerate a collection's `contextCollections` and join them into a per-media
 * ContextIndex. Best-effort: any failure just means less searchable text.
 */
async function fetchCollectionContext(
  def: CollectionDef,
  shouldContinue?: () => boolean,
): Promise<ContextIndex | null> {
  if (!def.contextCollections?.length || !def.buildContext) return null;
  try {
    const pairs = await Promise.all(
      def.contextCollections.map(async nsid =>
        [nsid, await listAllRecords(nsid, shouldContinue)] as const
      )
    );
    if (shouldContinue && !shouldContinue()) return null;
    return def.buildContext(Object.fromEntries(pairs));
  } catch {
    return null;
  }
}

function applyContext(items: CollectionMediaItem[], index: ContextIndex): CollectionMediaItem[] {
  return items.map(item => {
    const ctx = index.get(item.uri);
    if (!ctx) return item;
    return {
      ...item,
      searchText: mergeSearchText(item.searchText ?? '', ctx.text),
      // The record's own label wins; context only fills a gap.
      label: item.label ?? ctx.label,
    };
  });
}

/**
 * Walk every page of a collection. The repo browser filters client-side, so it
 * needs the whole collection rather than a page at a time; pages are handed to
 * `onPage` as they land so the grid can fill in while later pages are still in
 * flight. Any `contextCollections` are enumerated concurrently and folded in at
 * the end, so context text costs latency but not time-to-first-thumbnail. Pass
 * `shouldContinue` to abandon the walk when the user switches collections.
 */
export async function fetchAllCollectionMedia(
  nsid: string,
  opts: {
    onPage?: (items: CollectionMediaItem[]) => void;
    shouldContinue?: () => boolean;
  } = {},
): Promise<{ items: CollectionMediaItem[]; truncated: boolean; aborted: boolean }> {
  const def = collections.find(c => c.nsid === nsid);
  const contextPromise = def
    ? fetchCollectionContext(def, opts.shouldContinue)
    : Promise.resolve(null);
  // The media walk is what the user is waiting on; never let a context failure
  // surface as an unhandled rejection while it's in flight.
  contextPromise.catch(() => null);

  const all: CollectionMediaItem[] = [];
  let cursor: string | undefined;
  let truncated = false;

  for (;;) {
    if (opts.shouldContinue && !opts.shouldContinue()) {
      return { items: all, truncated, aborted: true };
    }
    const page = await listCollectionMedia(nsid, cursor);
    all.push(...page.items);
    if (page.items.length) opts.onPage?.(page.items);
    cursor = page.cursor;
    if (!cursor) break;
    if (all.length >= MAX_COLLECTION_RECORDS) {
      truncated = true;
      break;
    }
  }

  const context = await contextPromise;
  if (opts.shouldContinue && !opts.shouldContinue()) {
    return { items: all, truncated, aborted: true };
  }

  return {
    items: context ? applyContext(all, context) : all,
    truncated,
    aborted: false,
  };
}

export type TimelineListItem = {
  uri: string;
  /**
   * The record's content hash, which changes exactly when its content does.
   * A row can compare this against the base CID of the local draft carrying
   * the same `atUri` and say whether the published copy has moved on, without
   * fetching the record. `createdAt` cannot answer that: it is rewritten on
   * every publish, so it is an update time wearing the wrong name, and clocks
   * skew besides. It is for display only.
   */
  cid: string;
  title: string;
  createdAt: string;
};

export async function listTimelines(): Promise<TimelineListItem[]> {
  if (_state.status !== 'signed-in') return [];
  const { agent } = _state;
  try {
    const resp = await agent.com.atproto.repo.listRecords({
      repo: agent.assertDid,
      collection: TIMELINE_COLLECTION,
      limit: 50,
    });
    return resp.data.records.map(r => {
      const val = r.value as { title?: string; timeline?: { title?: { text?: { headline?: string } } }; createdAt?: string };
      const title = val.title
        || stripHtml(val.timeline?.title?.text?.headline ?? '')
        || 'Untitled';
      return { uri: r.uri, cid: r.cid, title, createdAt: val.createdAt ?? '' };
    });
  } catch {
    return [];
  }
}

export async function deleteTimeline(uri: string): Promise<{ ok: true } | { ok: false; error: string }> {
  if (_state.status !== 'signed-in') return { ok: false, error: 'Not signed in.' };
  const { agent } = _state;
  const m = uri.match(/^at:\/\/([^/]+)\/([^/]+)\/([^/]+)$/);
  if (!m) return { ok: false, error: 'Invalid URI' };
  const [, repo, collection, rkey] = m;
  try {
    await agent.com.atproto.repo.deleteRecord({ repo, collection, rkey });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

/**
 * Is the record behind this URI still there?
 *
 * Three answers, not two. A collaborator's draft points at a record in
 * somebody else's repo, and "gone" is a thing worth telling them — but only
 * when we actually know it. A network failure that read as deletion would be
 * the most alarming possible way to say "offline", so anything that is not a
 * plain not-found comes back unknown and says nothing.
 */
export async function recordExists(uri: string): Promise<boolean | 'unknown'> {
  if (_state.status !== 'signed-in') return 'unknown';
  const { agent } = _state;
  const m = uri.match(/^at:\/\/([^/]+)\/([^/]+)\/([^/]+)$/);
  if (!m) return 'unknown';
  const [, repo, collection, rkey] = m;
  try {
    await agent.com.atproto.repo.getRecord({ repo, collection, rkey });
    return true;
  } catch (err) {
    // The repo being gone is a different event from the record being deleted
    // — the whole account went — and gets no opinion here rather than a
    // message about a timeline.
    return (err as { error?: string })?.error === 'RecordNotFound' ? false : 'unknown';
  }
}

export async function getTimeline(uri: string): Promise<{ title?: string; cid?: string; createdAt?: string; timeline: TLTimeline } | null> {
  if (_state.status !== 'signed-in') return null;
  const { agent } = _state;
  const m = uri.match(/^at:\/\/([^/]+)\/([^/]+)\/([^/]+)$/);
  if (!m) return null;
  const [, repo, collection, rkey] = m;
  try {
    const resp = await agent.com.atproto.repo.getRecord({ repo, collection, rkey });
    const val = resp.data.value as { title?: string; timeline?: TLTimeline; createdAt?: string };
    const tl = val.timeline;
    if (!tl) return null;
    const base = _state.session.server.issuer.replace(/\/$/, '');
    const did = _state.session.sub;
    return {
      ...(val.title ? { title: val.title } : {}),
      // Carried out so the draft this seeds can record which version it agreed
      // with; without it the draft has nothing to compare against later.
      // Optional in the lexicon, so a PDS that omits it leaves the draft with
      // no base — the same position as a draft made before this was recorded,
      // and the same consequence: no compare-and-swap on its next publish.
      ...(resp.data.cid ? { cid: resp.data.cid } : {}),
      // Carried out for the same reason as the CID: a draft seeded from this
      // record has to republish it without restamping when it was created.
      ...(val.createdAt ? { createdAt: val.createdAt } : {}),
      timeline: {
        ...tl,
        events: hydrateBlobRefs(tl.events, base, did),
        ...(tl.title ? { title: hydrateBlobRefs([tl.title], base, did)[0] } : {}),
        ...(tl.settings ? { settings: hydrateOgImage(tl.settings, base, did) } : {}),
      },
    };
  } catch {
    return null;
  }
}
