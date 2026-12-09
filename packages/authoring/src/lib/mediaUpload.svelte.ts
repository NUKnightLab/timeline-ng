/**
 * Where an image goes, and where it is read back from.
 *
 * One decision in one place, because the editor asks it from six: a shared
 * draft keeps media in the room, a solo one keeps it in the author's repo.
 *
 * **Not owner versus collaborator**, which is what docs/phase2-plan.md [P14]
 * said. A blob no record references is not readable at all — `getBlob` refuses
 * it until a record commits, which [A6] established against devnet — so an
 * owner who uploads to their own PDS inside a shared draft produces an image
 * only their own browser can see, because only their browser has it in
 * `blobCache`. Collaborators would get a broken picture until the owner
 * published. [P14]'s reasoning was that solo authoring must not touch the
 * server, and that still holds: a draft nobody shared never reaches us.
 */
import type { ATProtoBlobRef, TLEvent, TLTimeline } from '@knight-lab/timeline-ng-core';
import { extractCid, getCachedBlobUrl, localOrPdsBlobUrl, uploadBlob } from './atproto.svelte.ts';
import { fetchMedia, storeMedia } from './collabApi.ts';

/**
 * Object URLs for room-held media, by CID.
 *
 * Reactive because resolving one is a fetch and the editor asks synchronously
 * while it renders. A component gets '' the first time and the real URL when
 * this fills in, rather than every caller having to be async.
 *
 * Why a fetch at all: the room refuses an unauthenticated read, and an
 * `<img src>` cannot carry a bearer token. Making the endpoint public would
 * trade that for letting anyone holding a CID read a private draft's images.
 */
const resolved = $state<Record<string, string>>({});
const pending = new Set<string>();

/**
 * Put `file` wherever this draft's media belongs, and return the reference.
 *
 * The `blobRef` is the same shape either way, and in the shared case already
 * carries the CID the published record will use — the room names media the
 * way a PDS would ([P12]), so the owner's re-upload at publish lands on the
 * identical value.
 */
export async function uploadMedia(file: Blob, collabId: string | null): Promise<ATProtoBlobRef> {
  if (!collabId) return uploadBlob(file);
  const stored = await storeMedia(collabId, file);
  return {
    $type: 'blob',
    ref: { $link: stored.cid },
    mimeType: stored.mimeType,
    size: stored.size,
  } as ATProtoBlobRef;
}

/**
 * The URL to render a blob from, as far as it is known right now.
 *
 * A locally cached object URL wins wherever one exists: it is the only thing
 * that shows an image to the browser that just uploaded it, since neither a
 * PDS blob nor a freshly stored object is readable by the time the editor
 * repaints.
 */
export function mediaSrc(cid: string, collabId: string | null): string {
  const cached = getCachedBlobUrl(cid);
  if (cached) return cached;
  if (!collabId) return localOrPdsBlobUrl(cid);
  if (resolved[cid]) return resolved[cid];
  void resolve(cid, collabId);
  return '';
}

async function resolve(cid: string, collabId: string): Promise<void> {
  if (pending.has(cid)) return;
  pending.add(cid);
  try {
    const blob = await fetchMedia(collabId, cid);
    if (blob) resolved[cid] = URL.createObjectURL(blob);
  } catch {
    // A picture that will not load is better than an editor that will not
    // open; the slide shows its empty state.
  } finally {
    pending.delete(cid);
  }
}

/**
 * Every blob the timeline references, by CID.
 *
 * Media and background, on the title slide and on each event. The settings'
 * `ogImage` is deliberately absent: the publishing browser generates and
 * uploads a fresh poster into its own repo on the way out, so it is never
 * something the room holds.
 */
function referencedCids(timeline: TLTimeline): string[] {
  const cids = new Set<string>();
  const take = (ev: TLEvent | undefined) => {
    for (const ref of [ev?.media?.blobRef, ev?.background?.blobRef]) {
      const cid = ref ? extractCid(ref.ref) : '';
      if (cid) cids.add(cid);
    }
  };
  take(timeline.title);
  for (const ev of timeline.events) take(ev);
  return [...cids];
}

/**
 * Put the room's media into the publishing account's repo.
 *
 * Without this, publishing a timeline a collaborator added a picture to fails
 * outright: the record names a blob the owner's PDS has never seen, and
 * `putRecord` refuses the whole write with `BlobNotFound` — verified on devnet
 * as [A6] before any of this was built. It is not a broken image; it is a
 * publish that does not happen.
 *
 * Nothing here rewrites the record. Both sides name media by the sha-256 of
 * its bytes ([P12]), so re-uploading produces the CID the draft already
 * carries and the `blobRef` a collaborator wrote is correct as it stands. That
 * is the whole reason the room names media the way a PDS does.
 *
 * A CID the room does not hold is skipped rather than treated as missing: it
 * is a blob already in this repo from a publish that predates the sharing, and
 * a record references it, so the PDS still has it.
 */
export async function liftRoomMediaIntoRepo(
  timeline: TLTimeline,
  collabId: string,
): Promise<{ lifted: number }> {
  let lifted = 0;
  for (const cid of referencedCids(timeline)) {
    const blob = await fetchMedia(collabId, cid);
    if (!blob) continue;
    const ref = await uploadBlob(blob);
    if (extractCid(ref.ref) !== cid) {
      // The bytes the room gave back do not hash to the name they were filed
      // under, which the room itself refuses to let happen. Publishing a
      // record naming a blob this repo does not have would fail anyway; say
      // which image rather than leaving BlobNotFound to explain it.
      throw new Error(`Media ${cid} came back from the collaboration server as different bytes.`);
    }
    lifted += 1;
  }
  return { lifted };
}
