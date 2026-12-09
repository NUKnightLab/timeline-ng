/**
 * Talking to the collaboration server about who may edit a draft.
 *
 * Separate from `collabSession.ts`, which owns the socket: this is the
 * ordinary-request half — promoting a timeline and managing its collaborator
 * list. Both authenticate the same way, with a short-lived service auth token
 * the PDS signs ([P4]).
 */
import { mintServiceAuth } from './atproto.svelte.ts';

const COLLAB_URL = import.meta.env.VITE_COLLAB_URL as string | undefined;
const COLLAB_DID = import.meta.env.VITE_COLLAB_DID as string | undefined;
const SERVICE_LXM = 'com.knightlab.drafts.connect';

/** Whether this build can talk to a collaboration server at all. */
export const collabAvailable = (): boolean => !!COLLAB_URL && !!COLLAB_DID;

/** A collaborator's level. The owner has none — see the worker's [P22]. */
export type Role = 'write' | 'read';

export class CollabRequestFailed extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'CollabRequestFailed';
  }
}

/**
 * A fresh id for a timeline about to be promoted.
 *
 * [P3] calls for a server-minted id, and its reasoning is about what the key
 * must *not* be: not the `at://` URI, which is a fact about one account's
 * repo, and not anything the browser already holds, since `newDocId()` is a
 * per-browser IndexedDB name. A random id generated here is neither of those,
 * and the server still decides who owns it — promotion is first-come and
 * refuses anyone but the owner afterwards — so the property that matters
 * survives without a round trip whose only job is to return a number.
 */
export const newCollabId = (): string => crypto.randomUUID();

/** The collaboration server speaks over HTTP on the same host as the socket. */
function httpBase(): string {
  return COLLAB_URL!.replace(/^ws/, 'http').replace(/\/$/, '');
}

/**
 * Service auth travels as a subprotocol on the socket, because a browser
 * cannot set headers there. An ordinary request has no such constraint and
 * uses `Authorization`, which is what it is for.
 *
 * Both of these are cross-origin — the app and the collaboration server are
 * different hosts — so the browser preflights them. That is invisible until
 * it is not: the socket handshake is exempt from CORS, so Stage 1 worked
 * perfectly and the first ordinary request failed as "NetworkError" with a
 * 401 in the worker's log from a preflight that carried no credentials.
 *
 * A route whose answer depends only on who is asking gets no body at all.
 * Sending `{}` to one cost nothing visible — the request still succeeded —
 * but the worker returns its answer without ever reading the stream, and the
 * runtime logs an uncaught TypeError for the unread body every time. The
 * `Authorization` header preflights these either way, so dropping
 * `Content-Type` with the body changes nothing about the round trip.
 *
 * `credentials: 'include'` is not about this service, which authenticates
 * with the token and reads no cookie. It is about whatever stands in front of
 * it: staging is behind Cloudflare Access, whose session cookie a browser
 * withholds from a cross-origin request unless asked for it explicitly. The
 * socket needs no equivalent — a WebSocket handshake carries cookies anyway,
 * which is the second time that exemption has decided something here.
 */
async function authorized(path: string, body?: unknown): Promise<Response> {
  const token = await mintServiceAuth(COLLAB_DID!, SERVICE_LXM);
  const sent = body === undefined ? {} : { body: JSON.stringify(body) };
  return fetch(`${httpBase()}${path}`, {
    method: 'POST',
    credentials: 'include',
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...sent,
  });
}

async function refuse(response: Response): Promise<never> {
  throw new CollabRequestFailed(await response.text(), response.status);
}

/** What the room says it stored, in the shape a `blobRef` needs. */
export interface StoredMedia {
  cid: string;
  size: number;
  mimeType: string;
}

/**
 * Put an image in the room rather than in this account's repo.
 *
 * Why not the PDS, even for the owner: an uploaded blob no record references
 * is not readable at all — `getBlob` refuses it until a record commits, which
 * [A6] established on devnet. So in a shared draft a PDS upload is invisible
 * to everyone except the browser that made it, which still has the bytes in
 * `blobCache`. The room is the only place collaborators can all see.
 *
 * The CID comes back rather than being computed here. It is the value a PDS
 * mints for the same bytes, so the `blobRef` written into the draft is already
 * the one the published record will carry.
 */
export async function storeMedia(collabId: string, file: Blob): Promise<StoredMedia> {
  const token = await mintServiceAuth(COLLAB_DID!, SERVICE_LXM);
  const response = await fetch(`${httpBase()}/draft/${collabId}/media`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': file.type || 'application/octet-stream', Authorization: `Bearer ${token}` },
    body: file,
  });
  if (!response.ok) await refuse(response);
  return (await response.json()) as StoredMedia;
}

/** Fetch media the room holds — to render it, or to re-upload it at publish. */
export async function fetchMedia(collabId: string, cid: string): Promise<Blob | null> {
  const token = await mintServiceAuth(COLLAB_DID!, SERVICE_LXM);
  const response = await fetch(`${httpBase()}/draft/${collabId}/media/${cid}`, {
    credentials: 'include',
    headers: { Authorization: `Bearer ${token}` },
  });
  if (response.status === 404) return null;
  if (!response.ok) await refuse(response);
  return await response.blob();
}

/** The URL the editor can render directly, for media the room holds. */
export function mediaUrl(collabId: string, cid: string): string {
  return `${httpBase()}/draft/${collabId}/media/${cid}`;
}

export interface Capabilities {
  read: boolean;
  write: boolean;
  publish: boolean;
  invite: boolean;
}

export interface Membership {
  owner: string;
  collaborators: Record<string, Role>;
  /** The owner has deleted their copy and gone — Stage 7. */
  ownerLeft: boolean;
  /** What the signed-in account may do here. */
  can: Capabilities;
}

/**
 * Who owns this draft, and what this account may do with it.
 *
 * Asked so the app can stop offering what the server would refuse. A
 * collaborator shown a Publish button does not find out the rule when they
 * press it; they find out afterwards, from the owner, whose draft now points
 * at a record in the collaborator's repo.
 */
export async function membership(collabId: string): Promise<Membership> {
  const response = await authorized(`/draft/${collabId}/membership`);
  if (!response.ok) await refuse(response);
  return (await response.json()) as Membership;
}

/**
 * Tell the room its owner has gone.
 *
 * Called from both of the owner's delete paths, because both take their local
 * copy with them and neither leaves a way back in. Nothing downstream depends
 * on it succeeding — the deletion the author asked for has already happened,
 * and failing here means collaborators find out later rather than now — so
 * callers do not wait on it and do not report it.
 */
export async function leaveRoom(collabId: string): Promise<void> {
  const response = await authorized(`/draft/${collabId}/leave`);
  if (!response.ok) await refuse(response);
}

/**
 * Stop sharing: the owner ends the room and everything in it.
 *
 * The counterpart to `promote`, and the only way a draft's content ever
 * leaves our servers — nothing there expires on its own. Unlike `leaveRoom`,
 * whose failure callers deliberately ignore, this one is reported: an author
 * who asked for their data to be deleted and was told nothing would have no
 * reason to doubt it had been.
 */
export async function unshare(collabId: string): Promise<void> {
  const response = await authorized(`/draft/${collabId}/unshare`);
  if (!response.ok) await refuse(response);
}

export interface Promotion {
  owner: string;
  /** True when this call created it, false when it was already ours. */
  created: boolean;
}

/**
 * Claim a draft id on the server, making this account its owner.
 *
 * Idempotent for the owner, so a retry after a dropped response cannot lose
 * the timeline; refused with 409 if someone else got there first, which with
 * a random id means something has gone badly wrong rather than that two
 * people collided.
 */
export async function promote(collabId: string): Promise<Promotion> {
  const response = await authorized(`/draft/${collabId}/promote`);
  if (!response.ok) await refuse(response);
  const body = (await response.json()) as { owner: string };
  return { owner: body.owner, created: response.status === 201 };
}

/** Invite someone, or change what they may do. Owner only. */
export async function setCollaborator(
  collabId: string,
  did: string,
  role: Role,
): Promise<Record<string, Role>> {
  const response = await authorized(`/draft/${collabId}/collaborators`, { did, role });
  if (!response.ok) await refuse(response);
  return ((await response.json()) as { collaborators: Record<string, Role> }).collaborators;
}

/**
 * Remove a collaborator.
 *
 * The server closes any socket they are holding, so this takes effect on a
 * session already open rather than at their next connection.
 */
export async function removeCollaborator(
  collabId: string,
  did: string,
): Promise<Record<string, Role>> {
  const response = await authorized(`/draft/${collabId}/collaborators`, { did, role: null });
  if (!response.ok) await refuse(response);
  return ((await response.json()) as { collaborators: Record<string, Role> }).collaborators;
}
