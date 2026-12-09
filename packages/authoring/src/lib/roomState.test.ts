import { describe, expect, it } from 'vitest';
import { readRoomState } from './roomState.ts';

const ROOM = 'room-1';
const ALICE = 'did:plc:alice';
const BOB = 'did:plc:bob';

const mapOf = (entries: Record<string, unknown>) => ({
  get: (key: string) => entries[key],
});

describe('readRoomState', () => {
  it('reads what its own room says', () => {
    const map = mapOf({ room: ROOM, ownerLeft: true, [`role:${ALICE}`]: 'read', roster: 7 });
    expect(readRoomState(map, ROOM, ALICE)).toEqual({ ownerLeft: true, role: 'read', roster: 7 });
  });

  // The bug this file exists for: a fork keeps the whole document, so a
  // promoted copy starts a new room already holding the old room's state.
  it('ignores everything another room wrote', () => {
    const map = mapOf({ room: 'the-old-room', ownerLeft: true, [`role:${ALICE}`]: 'read', roster: 7 });
    expect(readRoomState(map, ROOM, ALICE)).toEqual({ ownerLeft: false, role: null, roster: null });
  });

  it('ignores an unstamped value, which predates the stamp', () => {
    expect(readRoomState(mapOf({ ownerLeft: true }), ROOM, ALICE).ownerLeft).toBe(false);
  });

  it('reads only this account own role', () => {
    const map = mapOf({ room: ROOM, [`role:${BOB}`]: 'read' });
    expect(readRoomState(map, ROOM, ALICE).role).toBeNull();
    expect(readRoomState(map, ROOM, BOB).role).toBe('read');
  });

  it('has no role for a signed-out reader', () => {
    const map = mapOf({ room: ROOM, [`role:${ALICE}`]: 'write' });
    expect(readRoomState(map, ROOM, null).role).toBeNull();
  });

  // Null means "nothing has changed it", so the membership reply stands.
  it('distinguishes an absent role from a read-only one', () => {
    expect(readRoomState(mapOf({ room: ROOM }), ROOM, ALICE).role).toBeNull();
    expect(readRoomState(mapOf({ room: ROOM, [`role:${ALICE}`]: 'read' }), ROOM, ALICE).role).toBe('read');
  });

  it('refuses a role it does not recognise', () => {
    const map = mapOf({ room: ROOM, [`role:${ALICE}`]: 'admin' });
    expect(readRoomState(map, ROOM, ALICE).role).toBeNull();
  });

  it('refuses a roster that is not a number', () => {
    expect(readRoomState(mapOf({ room: ROOM, roster: 'soon' }), ROOM, ALICE).roster).toBeNull();
  });

  it('reports a departure withdrawn', () => {
    expect(readRoomState(mapOf({ room: ROOM, ownerLeft: false }), ROOM, ALICE).ownerLeft).toBe(false);
  });
});
