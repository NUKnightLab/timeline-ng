/**
 * The CID a PDS would give these bytes — docs/phase2-plan.md [P12].
 *
 * atproto blobs are CIDv1, raw codec, sha2-256. Computing the same value here
 * is what makes the draft store a *content-addressed mirror* of the blob store
 * rather than a second naming scheme that has to be mapped: the owner
 * re-uploads the bytes at publish and the PDS mints the identical CID, so the
 * record the collaborator wrote is already correct.
 *
 * It is also the check that lets the owner trust what they re-upload. Bytes
 * are stored under the CID they hash to and not the one the uploader claimed,
 * so a client cannot file one image under another's name and have the owner
 * publish it.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { base32 } from '@scure/base';

/** CIDv1 · raw (0x55) · sha2-256 (0x12) · 32 bytes (0x20). */
const PREFIX = Uint8Array.of(0x01, 0x55, 0x12, 0x20);

/** Multibase 'b' is base32 lower-case with no padding. */
export function cidForBytes(bytes: Uint8Array): string {
  const digest = sha256(bytes);
  const cid = new Uint8Array(PREFIX.length + digest.length);
  cid.set(PREFIX, 0);
  cid.set(digest, PREFIX.length);
  return 'b' + base32.encode(cid).replace(/=+$/, '').toLowerCase();
}

/**
 * Is this a CID we would ever have stored?
 *
 * Checked before the value reaches R2 as a key, since it arrives in a URL from
 * a client. The shape is fixed — 'b' plus base32 of a 36-byte identifier — so
 * anything else is refused rather than normalized.
 */
export function looksLikeBlobCid(value: string): boolean {
  return /^bafkrei[a-z2-7]{52}$/.test(value);
}
