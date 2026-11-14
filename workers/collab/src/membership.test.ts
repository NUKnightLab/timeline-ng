import { describe, expect, it } from 'vitest';
import {
  capabilitiesFor,
  withCollaborator,
  withoutCollaborator,
  OwnerCannotBeCollaborator,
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
