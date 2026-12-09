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
/**
 * What the editor is allowed to say about the connection.
 *
 * Deliberately five states and not a boolean. `reconnecting` and `stalled`
 * differ only in how long it has been, which is the difference between "wait"
 * and "do something".
 *
 * The last two are both "re-minting threw", split by the only question whose
 * answer changes what the reader should do: did the PDS *refuse*, or did we
 * never reach it? Unreachable, the repair is to wait, and nothing on screen
 * is worth acting on. Refused, the likeliest reason is a session that has run
 * out, which the person fixes by signing in again.
 *
 * **The evidence has to be positive.** A first attempt read `navigator.onLine`
 * and called everything else a dead sign-in, which is backwards: `onLine` is
 * true whenever any interface exists, so a dropped wifi with a VPN or ethernet
 * still up — and anything else the browser cannot see — came out as "your
 * sign-in needs renewing". That was wrong on staging within the hour.
 *
 * So `signed-out` now needs the PDS to have said so: a 401, a 403, or a scope
 * complaint. Everything else, a thrown fetch included, is `unreachable`. The
 * asymmetry is deliberate — the alarming message is the one that costs
 * something when it is wrong.
 */
export type CollabConnection =
  | 'connected'
  | 'reconnecting'
  | 'stalled'
  | 'unreachable'
  | 'signed-out';

/**
 * How long a gap has to last before it is worth mentioning.
 *
 * y-websocket drops and remakes the socket as a matter of course — every time
 * a token reaches its hour, at minimum — and a note that flashes once an hour
 * teaches the reader to ignore notes. Eight seconds is longer than any healthy
 * reconnection and shorter than a paragraph.
 */
const GRACE_MS = 8_000;

/** Past this it is not a blip, whatever the cause. */
const STALL_MS = 45_000;

export interface CollabSession {
  room: string;
  /** Mint a fresh token and try again now, for a reader who asks. */
  retry: () => void;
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

/**
 * The room the owner has stopped sharing.
 *
 * Permanent in the same way 4403 is, and told apart from it because the
 * editor has two different things to say. "You were removed" invites asking
 * to be added back; "it is not shared any more" does not, and offering that
 * hope would be a small cruelty.
 */
const UNSHARED_CODE = 4404;

/** Why a room will not have us back. */
export type Refusal = 'removed' | 'unshared';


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
  onRefused?: (why: Refusal) => void,
  onConnection?: (state: CollabConnection) => void,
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
    /**
     * Which of our two close codes is worth coming back from.
     *
     * y-websocket's default treats the whole 4400-4499 range as permanent —
     * it stops reconnecting and emits `closed`. That is right for 4403, where
     * there is nothing to come back to, and wrong for 4401, which every long
     * session reaches the moment its token hits the hour. With the default in
     * place a tab that had been open for fifty minutes stopped reconnecting
     * for good while the UI went on accepting edits, which is the staging bug
     * this whole file has been chasing: the room was never lost, the client
     * had quietly given up on it.
     *
     * The re-mint below rides the ordinary reconnection, so allowing the
     * retry is the entire repair. Early attempts may still present the stale
     * token if the mint has not landed yet; the backoff outlasts that.
     */
    shouldReconnect: (event) => event.code !== REFUSED_CODE && event.code !== UNSHARED_CODE,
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
  // Starts `ok` because we got here holding a token the server accepted, and a
  // mint still in flight must keep reading that way: otherwise a slow PDS comes
  // out as a dead session.
  let minted: 'ok' | 'unreachable' | 'rejected' = 'ok';
  const refresh = (): Promise<void> =>
    mintServiceAuth(COLLAB_DID, SERVICE_LXM)
      .then((fresh) => {
        provider.protocols = [AUTH_PROTOCOL, fresh];
        minted = 'ok';
      })
      .catch((cause: unknown) => {
        minted = refused(cause) ? 'rejected' : 'unreachable';
      });

  /**
   * Saying it out loud, which is the part that was missing.
   *
   * A session that lost the room used to look exactly like one that had it:
   * the provider reconnected forever behind a UI with no opinion, so a tab
   * left open overnight went on accepting edits that reached nobody. Nothing
   * here changes what the provider does — it only makes the state legible.
   *
   * Reported on a delay rather than on the event, because the event is
   * routine and the state is not.
   */
  let reported: CollabConnection = 'connected';
  let graceTimer: ReturnType<typeof setTimeout> | undefined;
  let stallTimer: ReturnType<typeof setTimeout> | undefined;

  const report = (next: CollabConnection) => {
    if (next === reported) return;
    reported = next;
    onConnection?.(next);
  };

  /**
   * The browser's own answer, which is worth something only when it says no.
   *
   * Kept as one of the triggers rather than the test: false is reliable, true
   * says nothing, and the error from the mint is the better witness either way.
   */
  const offline = () => typeof navigator !== 'undefined' && navigator.onLine === false;

  /**
   * Did the PDS refuse us, as opposed to never hearing from us?
   *
   * `XRPCError.status` is the HTTP code for anything that got a response and
   * `ResponseType.Unknown` (1) for a fetch that threw, which is what being
   * offline looks like from here. Only a refusal names a remedy.
   */
  const refused = (cause: unknown): boolean => {
    if (isMissingScope(cause)) return true;
    const status = (cause as { status?: unknown } | null)?.status;
    return status === 401 || status === 403;
  };

  const quiet = () => {
    clearTimeout(graceTimer);
    clearTimeout(stallTimer);
    graceTimer = stallTimer = undefined;
  };

  provider.on('status', (event: { status: string }) => {
    if (event.status === 'connected') {
      quiet();
      report('connected');
      return;
    }
    if (event.status !== 'disconnected') return;

    void refresh();
    if (graceTimer) return; // Already counting; a retry loop must not restart it.

    graceTimer = setTimeout(() => {
      // `minting` is read here rather than in the catch so a failure that the
      // old token survives never flashes an alarm: by now the reconnection has
      // had its eight seconds to succeed and has not.
      if (offline() || minted === 'unreachable') return report('unreachable');
      report(minted === 'rejected' ? 'signed-out' : 'reconnecting');
    }, GRACE_MS);
    stallTimer = setTimeout(() => {
      if (reported !== 'reconnecting') return;
      // Re-read rather than trusted from eight seconds ago: a connection that
      // was merely slow then and is offline now would otherwise be told to
      // try again, which is the one thing a machine with no network cannot do.
      report(offline() || minted === 'unreachable' ? 'unreachable' : 'stalled');
    }, STALL_MS);
  });

  /**
   * The room putting us out, as opposed to the connection dropping.
   *
   * The server closes a removed collaborator's socket with 4403, and a socket
   * whose token has run out with 4401. `shouldReconnect` above is what keeps
   * them apart — the library's own default retires both — and this is the
   * other half: the room is gone for good, so the editor has to be told, or a
   * removal comes out as silence.
   *
   * Only the close is watched, not the refused upgrade: a browser is not told
   * why a websocket handshake failed, by design, so the 403 that refuses a
   * fresh join has to be read from the membership request instead.
   */
  provider.on('connection-close', (event: CloseEvent | null) => {
    if (event?.code === REFUSED_CODE) onRefused?.('removed');
    else if (event?.code === UNSHARED_CODE) onRefused?.('unshared');
  });

  /**
   * Coming back from offline, which nothing else here would notice.
   *
   * y-websocket emits `disconnected` once per lost connection, not once per
   * failed attempt, so an outage produces a single status event and then
   * silence. Without this the state stays `offline` until some later
   * reconnection happens to succeed — which, with the socket already closed
   * and the backoff grown, can be a while after the network is back.
   */
  const woken = () => {
    if (reported !== 'unreachable') return;
    report('reconnecting');
    void refresh().then(() => provider.connect());
  };
  if (typeof window !== 'undefined') window.addEventListener('online', woken);

  return {
    room,
    retry: () => {
      void refresh().then(() => provider.connect());
    },
    destroy: () => {
      quiet();
      if (typeof window !== 'undefined') window.removeEventListener('online', woken);
      provider.destroy();
    },
  };
}
