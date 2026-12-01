/**
 * Who may do what with a promoted draft — docs/phase2-plan.md Stage 2.
 *
 * Pure decisions, kept away from the Durable Object so they can be read and
 * tested as rules rather than as a sequence of storage calls.
 *
 * Three of the plan's decisions are structural here rather than enforced by
 * convention:
 *
 * - **[P22] The owner is not a collaborator.** Ownership is a field, not an
 *   entry in the list with a special role. That is what lets a promoted
 *   timeline with no collaborators be described at all, which [P6] needs — and
 *   it keeps "can the owner remove themselves" from being a question.
 * - **[P9] Two levels, and they are levels for collaborators.** The owner is
 *   not a third.
 * - **[P23] Connections are authorized by capability, not identity.** Nothing
 *   downstream asks "is this the owner"; it asks what this connection may do.
 *   An anonymous reader on a public draft link is then a capability with no
 *   DID behind it, which Phase 2 never mints but must be able to express —
 *   otherwise adding it later is a rewrite of this file's callers.
 */

/** What a collaborator was invited as. The owner has no entry — [P22]. */
export type Role = 'write' | 'read';

export interface Membership {
  /** The DID recorded when the timeline was promoted — [P21]. */
  owner: string;
  /** Everyone invited since, by DID. Empty is normal and must work — [P6]. */
  collaborators: Record<string, Role>;
  /**
   * The owner has deleted their copy and gone — Stage 7, [P36].
   *
   * Deliberately not an input to `capabilitiesFor`. The room keeps running
   * for the people in it ([P34]) and nobody is promoted ([P35]), so no
   * capability changes: `publish` was the owner's alone and stays unheld.
   * What this is for is the clients, which otherwise have no way to say why
   * the timeline they are editing can never be published.
   *
   * Absent on every room promoted before Stage 7, which reads as false.
   */
  ownerLeft?: boolean;
}

/**
 * What a connection is allowed to do.
 *
 * `publish` is here although Phase 2 publishes from the owner's browser
 * ([P1]), because the question "who may publish this" is already decided and
 * writing it down costs nothing. Phase 3 reads it; nothing else should.
 */
export interface Capabilities {
  read: boolean;
  write: boolean;
  publish: boolean;
  /** May change the collaborator list. The owner, and only the owner. */
  invite: boolean;
}

const NOTHING: Capabilities = { read: false, write: false, publish: false, invite: false };

/**
 * What this DID may do with this draft.
 *
 * Takes a DID rather than a request so there is nothing to mock: the caller
 * has already proved who it is ([P4]), and this decides what that is worth.
 * A DID of `null` is a connection with no identity — nothing today, and the
 * seam [P23] asks for.
 */
export function capabilitiesFor(membership: Membership | null, did: string | null): Capabilities {
  // An unpromoted draft has no owner and therefore no one who may touch it.
  // This is the whole of "any id opens a room" being closed.
  if (!membership) return NOTHING;
  if (!did) return NOTHING;

  if (did === membership.owner) {
    return { read: true, write: true, publish: true, invite: true };
  }

  const role = membership.collaborators[did];
  if (role === 'write') return { read: true, write: true, publish: false, invite: false };
  if (role === 'read') return { read: true, write: false, publish: false, invite: false };

  return NOTHING;
}

/**
 * The owner has gone, and has come back — Stage 7.
 *
 * Here rather than in the Durable Object for the reason at the top of this
 * file: it is a decision about what a membership *is*, and it has two
 * properties worth testing without a room around it. It changes nobody's
 * capabilities ([P36]), and it round-trips — a room whose owner leaves and
 * returns is indistinguishable from one they never left, which is what makes
 * an undone deletion recoverable rather than merely forgiven.
 */
export function asDeparted(membership: Membership): Membership {
  return { ...membership, ownerLeft: true };
}

/** The owner is demonstrably here, so they have not gone. */
export function asPresent(membership: Membership): Membership {
  const { ownerLeft: _gone, ...stays } = membership;
  return stays;
}

/** Nobody is a collaborator on their own timeline — [P22]. */
export class OwnerCannotBeCollaborator extends Error {
  constructor() {
    super('The owner already has every capability; adding them as a collaborator would create a second answer.');
    this.name = 'OwnerCannotBeCollaborator';
  }
}

/**
 * Add or change a collaborator.
 *
 * Returns a new membership rather than mutating, so a caller cannot half-apply
 * a change and then fail to store it.
 */
export function withCollaborator(membership: Membership, did: string, role: Role): Membership {
  if (did === membership.owner) throw new OwnerCannotBeCollaborator();
  return { ...membership, collaborators: { ...membership.collaborators, [did]: role } };
}

/** Remove a collaborator. Removing someone who is not there is not an error. */
export function withoutCollaborator(membership: Membership, did: string): Membership {
  const { [did]: _removed, ...rest } = membership.collaborators;
  return { ...membership, collaborators: rest };
}
