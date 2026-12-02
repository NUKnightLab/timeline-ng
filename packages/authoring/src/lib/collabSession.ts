/**
 * Stage 0's network provider — docs/phase2-plan.md.
 *
 * Temporary by design. There is no promotion, no invitation and no access
 * control yet, so a collaboration session is entered by hand: open the app
 * with `?collab=<room>` against a dev build that has `VITE_COLLAB_URL` set,
 * and two browsers using the same room name share a document. Stage 2
 * replaces all of this with a promoted timeline and a real access check.
 *
 * **A collab session connects an empty document**, and attaches no local
 * persistence. That is [P13] in docs/phase1-sync-conflicts.md rather than a
 * shortcut: `y-indexeddb` and a network provider attached to the same `Y.Doc`
 * both load into it, and because internal slide keys are per-document random
 * (`newSlideKey`) while `unique_id` is derived from the headline, two browsers
 * that each built a document from the same published record hold the same
 * slides under different keys — so the merge yields every slide twice. The
 * rule is that a browser joining a server draft starts empty and lets the
 * provider fill it, and the cheapest way to not get that wrong later is to
 * not get it wrong now.
 *
 * One known wrinkle, harmless and worth naming: `createDoc()` stamps
 * `meta.schemaVersion` at construction, so an "empty" document is not quite
 * empty. Both browsers write the same key with the same value, so it
 * converges to the value either would have set. It stops being harmless the
 * day that stamp varies between clients.
 */
import type * as Y from 'yjs';
import { mintServiceAuth } from './atproto.svelte.ts';

/**
 * The subprotocol carrying the token, and the method it is minted for.
 *
 * A browser cannot set a header on a WebSocket, and a bearer credential has
 * no business in a URL, so it rides as the second subprotocol value. The
 * server echoes the first value back on the 101.
 */
const AUTH_PROTOCOL = 'atproto-service-auth';
const SERVICE_LXM = 'com.knightlab.drafts.connect';

/** What the provider resolves to, narrowed to what callers here need. */
export interface CollabSession {
  room: string;
  destroy: () => void;
}

/**
 * Why a session could not start, and whether the person can do anything.
 *
 * `needsAuthorization` is the interesting one: the account is signed in and
 * working, but its session predates the `rpc:` permission being added to the
 * client metadata ([P19]), and atproto has no way to widen an existing
 * session's scope — the authorization flow has to run again. Without the
 * distinction the message is accurate and useless, since "missing required
 * scope" tells someone nothing they can act on.
 */
export class CollabUnavailable extends Error {
  constructor(
    message: string,
    readonly needsAuthorization: boolean,
  ) {
    super(message);
    this.name = 'CollabUnavailable';
  }
}

/**
 * Does this failure mean "re-authorize", rather than something else?
 *
 * The PDS builds this error from `RpcPermission.scopeNeededFor()`, so it names
 * the exact scope string it wanted. Matching on the message is not lovely, but
 * the alternative is treating every mint failure as fatal, and this is the one
 * failure with an obvious remedy.
 */
function isMissingScope(cause: unknown): boolean {
  const text = cause instanceof Error ? cause.message : String(cause);
  return /missing required scope|insufficient access|invalid(_|\s)?scope/i.test(text);
}

/**
 * The base URL of the collaboration server, or undefined outside dev.
 *
 * Deliberately an env var with no production default: there is nothing
 * deployed to point it at, and a build that silently reached for one would be
 * worse than a build that cannot.
 */
const COLLAB_URL = import.meta.env.VITE_COLLAB_URL as string | undefined;

/** The service's own DID, which tokens are minted for. Differs per deployment. */
const COLLAB_DID = import.meta.env.VITE_COLLAB_DID as string | undefined;

/** Where the room is remembered across an OAuth redirect. */
const ROOM_KEY = 'tl-collab-room';

/**
 * The room named by `?collab=`, when collaboration is available at all.
 *
 * Returns null — meaning "behave exactly as before" — when the env var is
 * unset, so nothing about this reaches a normal build.
 *
 * **Falls back to session storage**, because signing in loses the query
 * string: the OAuth redirect comes back to a bare `redirect_uri`, so a person
 * who signs in from a collaboration session would otherwise land on the home
 * screen having lost the room they were in. The app already keeps
 * `tl-post-auth-view` and `tl-current-doc` across the same round trip; this is
 * the same idea for a session that has no draft id to restore.
 */
/** The close code the room uses for "you are not on this list any more". */
const REFUSED_CODE = 4403;

export function collabRoom(search = window.location.search): string | null {
  if (!COLLAB_URL) return null;
  const fromUrl = new URLSearchParams(search).get('collab');
  let room = fromUrl;
  if (!room) {
    try {
      room = sessionStorage.getItem(ROOM_KEY);
    } catch {
      room = null;
    }
  }
  // The server accepts this character set and nothing else; failing here
  // gives a clearer error than a socket that closes without saying why.
  if (!room || !/^[A-Za-z0-9_-]{1,128}$/.test(room)) return null;
  try {
    sessionStorage.setItem(ROOM_KEY, room);
  } catch {
    // A browser that will not store this still works; it just cannot survive
    // a sign-in round trip, which is the thing the storage is for.
  }
  if (fromUrl) stripRoomFromUrl();
  return room;
}

/**
 * Take `?collab=` out of the address bar once it has been remembered.
 *
 * An invitation link is a one-time instruction — join this room — and leaving
 * it in the URL turns it into a standing one. Reloading, and the back and
 * forward buttons, all re-run the join; the invited browser already has a
 * draft for the room by then, and any hiccup matching it to this one makes a
 * second. That is how somebody ends up with four copies of one timeline and
 * no way to tell which is which.
 *
 * It also makes leaving possible at all. The lookup above reads the URL
 * before the stored room, so while the parameter is there `forgetCollabRoom`
 * forgets something that is handed straight back on the next read.
 *
 * `replaceState` rather than `pushState`: the link and the stripped URL are
 * the same place, and a back button that returns to the invitation would be
 * the problem again with an extra step.
 */
function stripRoomFromUrl(): void {
  try {
    const url = new URL(window.location.href);
    if (!url.searchParams.has('collab')) return;
    url.searchParams.delete('collab');
    window.history.replaceState(window.history.state, '', url.toString());
  } catch {
    // An environment without history is one where the parameter is harmless.
  }
}

/** Forget the room, so leaving a collaboration session actually leaves it. */
export function forgetCollabRoom(): void {
  try {
    sessionStorage.removeItem(ROOM_KEY);
  } catch {
    // Nothing was stored; nothing to forget.
  }
  // Belt and braces: normally the parameter went at join time, but a session
  // restored from a bookmarked invitation can still be carrying one, and
  // leaving with it in place does not leave.
  stripRoomFromUrl();
}

/**
 * Attach a websocket provider to `doc` for `room`.
 *
 * The import is dynamic so that `y-websocket` stays out of the bundle for
 * every build that does not set `VITE_COLLAB_URL`.
 */
export async function attachCollab(
  doc: Y.Doc,
  room: string,
  onRefused?: () => void,
): Promise<CollabSession> {
  if (!COLLAB_DID) throw new Error('VITE_COLLAB_DID is not set.');
  const { WebsocketProvider } = await import('y-websocket');
  // y-websocket joins its two arguments with a slash, so the base carries the
  // route and the room name is the last segment: `…/draft/<room>`.
  const base = `${COLLAB_URL!.replace(/\/$/, '')}/draft`;

  let token: string;
  try {
    token = await mintServiceAuth(COLLAB_DID, SERVICE_LXM);
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    throw new CollabUnavailable(message, isMissingScope(cause));
  }

  const provider = new WebsocketProvider(base, room, doc, {
    protocols: [AUTH_PROTOCOL, token],
  });

  /**
   * Re-mint before reconnecting.
   *
   * Tokens last at most an hour and the server closes a socket once its token
   * expires (4401), so a long editing session *will* reconnect. y-websocket
   * reads `provider.protocols` afresh on each attempt, which makes replacing
   * the token in place the whole mechanism — and is why [P5] needs no timer.
   *
   * A failure here leaves the previous token in place: it may still be valid,
   * and a reconnect that is refused is a better outcome than one that never
   * happens because minting threw.
   */
  const refresh = () => {
    void mintServiceAuth(COLLAB_DID, SERVICE_LXM)
      .then((token) => {
        provider.protocols = [AUTH_PROTOCOL, token];
      })
      .catch(() => {});
  };
  provider.on('status', (event: { status: string }) => {
    if (event.status === 'disconnected') refresh();
  });

  /**
   * The room putting us out, as opposed to the connection dropping.
   *
   * The server closes a removed collaborator's socket with 4403, and a socket
   * whose token has run out with 4401. They look identical to y-websocket,
   * which reconnects from both — right for the second, where re-minting is
   * the whole repair, and wrong for the first, where there is nothing to come
   * back to and retrying forever is how a removal comes out as silence.
   *
   * Only the close is watched, not the refused upgrade: a browser is not told
   * why a websocket handshake failed, by design, so the 403 that refuses a
   * fresh join has to be read from the membership request instead.
   */
  provider.on('connection-close', (event: CloseEvent | null) => {
    if (event?.code === REFUSED_CODE) onRefused?.();
  });

  return {
    room,
    destroy: () => provider.destroy(),
  };
}
