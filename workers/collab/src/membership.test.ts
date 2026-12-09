import { describe, expect, it } from 'vitest';
import {
  capabilitiesFor,
  withCollaborator,
  withoutCollaborator,
  OwnerCannotBeCollaborator,
  asDeparted,
  asPresent,
  type Membership,
} from './membership.ts';

const OWNER = 'did:plc:owner';
const FRIEND = 'did:plc:friend';
const READER = 'did:plc:reader';
const STRANGER = 'did:plc:stranger';

const promoted: Membership = {
  owner: OWNER,
  collaborators: { [FRIEND]: 'write', [READER]: 'read' },
};

describe('capabilitiesFor', () => {
  // [P6]: the invariant worth testing, because every code path has to behave
  // when a timeline has been promoted and nobody invited.
  it('gives the owner everything, with no collaborators at all', () => {
    const alone: Membership = { owner: OWNER, collaborators: {} };
    expect(capabilitiesFor(alone, OWNER)).toEqual({
      read: true, write: true, publish: true, invite: true,
    });
  });

  it('gives a write collaborator everything but publishing and inviting', () => {
    expect(capabilitiesFor(promoted, FRIEND)).toEqual({
      read: true, write: true, publish: false, invite: false,
    });
  });

  it('gives a read collaborator only reading', () => {
    expect(capabilitiesFor(promoted, READER)).toEqual({
      read: true, write: false, publish: false, invite: false,
    });
  });

  it('gives a stranger nothing', () => {
    expect(capabilitiesFor(promoted, STRANGER)).toEqual({
      read: false, write: false, publish: false, invite: false,
    });
  });

  // This is "any draft id opens a room to anyone" being closed, which is the
  // reason the worker refuses to deploy until Stage 2.
  it('gives nobody anything on a draft that was never promoted', () => {
    expect(capabilitiesFor(null, OWNER).read).toBe(false);
    expect(capabilitiesFor(null, STRANGER).read).toBe(false);
  });

  // [P23]: a connection with no identity is expressible and currently worth
  // nothing. Phase 2 mints none; the public draft link would.
  it('gives an unidentified connection nothing, without throwing', () => {
    expect(capabilitiesFor(promoted, null)).toEqual({
      read: false, write: false, publish: false, invite: false,
    });
  });

  // [P22]: only one person can publish, and it is not a role anyone is given.
  it('lets exactly one person publish and invite', () => {
    const dids = [OWNER, FRIEND, READER, STRANGER];
    expect(dids.filter((d) => capabilitiesFor(promoted, d).publish)).toEqual([OWNER]);
    expect(dids.filter((d) => capabilitiesFor(promoted, d).invite)).toEqual([OWNER]);
  });
});

describe('changing the collaborator list', () => {
  it('adds and upgrades a collaborator without mutating the original', () => {
    const added = withCollaborator(promoted, STRANGER, 'read');
    expect(capabilitiesFor(added, STRANGER).read).toBe(true);
    expect(capabilitiesFor(promoted, STRANGER).read).toBe(false);

    const upgraded = withCollaborator(added, STRANGER, 'write');
    expect(capabilitiesFor(upgraded, STRANGER).write).toBe(true);
  });

  it('removes a collaborator, and tolerates removing one who was never there', () => {
    const removed = withoutCollaborator(promoted, FRIEND);
    expect(capabilitiesFor(removed, FRIEND).read).toBe(false);
    expect(() => withoutCollaborator(promoted, STRANGER)).not.toThrow();
  });

  // [P22] again, from the other side: the owner's rights must not be able to
  // come from the list, or removing the last collaborator becomes a question.
  it('refuses to make the owner a collaborator', () => {
    expect(() => withCollaborator(promoted, OWNER, 'read')).toThrow(OwnerCannotBeCollaborator);
  });
});

/**
 * Stage 7, [P36]. The flag says why a room can never be published from; it is
 * not an access-control change, and these pin that it stays out of the rules.
 */
describe('after the owner leaves', () => {
  const promoted: Membership = { owner: OWNER, collaborators: { [FRIEND]: 'write' } };
  const left: Membership = { ...promoted, ownerLeft: true };

  it('leaves every collaborator exactly as they were', () => {
    expect(capabilitiesFor(left, FRIEND)).toEqual(capabilitiesFor(promoted, FRIEND));
  });

  // [P34]: the room keeps running for the people in it. Closing it would let
  // an owner destroy other people's working copies by tidying their own list.
  it('keeps the room readable and writable', () => {
    expect(capabilitiesFor(left, FRIEND).read).toBe(true);
    expect(capabilitiesFor(left, FRIEND).write).toBe(true);
  });

  // [P35]: nobody is promoted, so nobody gains the right to publish. Each
  // collaborator takes their own copy instead.
  it('gives nobody the right to publish', () => {
    expect(capabilitiesFor(left, FRIEND).publish).toBe(false);
    expect(capabilitiesFor(left, FRIEND).invite).toBe(false);
    expect(capabilitiesFor(left, STRANGER).read).toBe(false);
  });

  it('still describes the departed owner as the owner', () => {
    // Ownership is a field, not a capability ([P22]); leaving does not vacate
    // it, and a room with no `owner` at all would be an unpromoted draft.
    expect(left.owner).toBe(OWNER);
    expect(capabilitiesFor(left, OWNER).publish).toBe(true);
  });
});

describe('leaving and coming back', () => {
  const promoted: Membership = { owner: OWNER, collaborators: { [FRIEND]: 'write' } };

  it('round-trips, so an undone deletion leaves no trace', () => {
    expect(asPresent(asDeparted(promoted))).toEqual(promoted);
  });

  it('tolerates being told twice, in either direction', () => {
    expect(asDeparted(asDeparted(promoted))).toEqual(asDeparted(promoted));
    expect(asPresent(promoted)).toEqual(promoted);
  });

  it("changes nobody's capabilities, in either direction", () => {
    for (const who of [OWNER, FRIEND, STRANGER]) {
      expect(capabilitiesFor(asDeparted(promoted), who)).toEqual(capabilitiesFor(promoted, who));
      expect(capabilitiesFor(asPresent(asDeparted(promoted)), who)).toEqual(capabilitiesFor(promoted, who));
    }
  });

  it('keeps the collaborator list intact across both', () => {
    expect(asDeparted(promoted).collaborators).toEqual(promoted.collaborators);
    expect(asPresent(asDeparted(promoted)).collaborators).toEqual(promoted.collaborators);
  });
});
