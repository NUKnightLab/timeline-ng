/**
 * Reading the room's own map in a shared document.
 *
 * The server writes a handful of facts there — whether the owner has gone,
 * what this account's role is, and a counter that moves whenever the
 * collaborator list does — and they ride along with the sync already
 * happening rather than needing a channel of their own.
 *
 * Here rather than inline in the component because of one rule that is easy
 * to state, easy to forget, and expensive to get wrong: **a document outlives
 * its room**. A collaborator who takes their own copy keeps the whole
 * document, history included, and promoting that copy starts a new room that
 * already holds the old one's state. Everything the server writes is stamped
 * with the room it is about, and everything read here checks the stamp
 * ([P37a]). That check is the only thing standing between a fork and telling
 * its new collaborators that its owner has left.
 */

/** Just enough of a `Y.Map` to read, so a test needs no document. */
export interface RoomStateReader {
  get(key: string): unknown;
}

export type Role = 'write' | 'read';

export interface RoomFacts {
  /** The owner deleted their copy and left — Stage 7. */
  ownerLeft: boolean;
  /**
   * This account's role, or null when the room has not said.
   *
   * Null is not "no role": it means nothing has changed it since the
   * membership reply that opened the draft, which is the answer to use.
   */
  role: Role | null;
  /** Moves whenever the collaborator list does; null when never written. */
  roster: number | null;
}

/** Nothing of ours is in this map, so say so once rather than at each caller. */
const NOTHING: RoomFacts = { ownerLeft: false, role: null, roster: null };

export function readRoomState(
  map: RoomStateReader,
  room: string,
  did: string | null,
): RoomFacts {
  if (map.get('room') !== room) return NOTHING;
  const role = did ? map.get(`role:${did}`) : undefined;
  const roster = map.get('roster');
  return {
    ownerLeft: map.get('ownerLeft') === true,
    role: role === 'write' || role === 'read' ? role : null,
    roster: typeof roster === 'number' ? roster : null,
  };
}
