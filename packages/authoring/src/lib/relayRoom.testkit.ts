/**
 * A room of Yjs peers for tests, with a relay that can be held back.
 *
 * Not collected by vitest — the default pattern takes `*.test.ts` only — so
 * this is a helper, not a suite. It lives here rather than inside one test
 * file because more than one suite needs contention: see concurrency.test.ts
 * and undo.test.ts.
 *
 * No server and no socket. The room relays updates between peers and adds
 * nothing to the document, so peers wired together here are the same document
 * layer under the same traffic — and unlike a socket, a relay can hold a
 * peer's updates back, which is how contention gets produced on purpose
 * rather than hoped for.
 */
import * as Y from 'yjs';
import { TimelineDoc } from './doc.svelte.ts';
import { listSlides, slideFragment, slidesMap, RICH_TEXT_FIELDS } from './doc.ts';
import { fragmentToHtml, schemaFor } from './richtext.ts';

/** Marks an update as having come off the wire, as the provider does. */
export const REMOTE = 'remote';

export const BODY = RICH_TEXT_FIELDS.find((f) => f.mirrorField === 'text')!;

export function timelineWith(body: string) {
  return { events: [{ unique_id: 'moon', text: { headline: '<p>H</p>', text: body } }] };
}

export function bodyText(tl: TimelineDoc): Y.XmlText {
  const key = listSlides(tl.doc)[0].key;
  const fragment = slideFragment(slidesMap(tl.doc).get(key)!, BODY);
  return (fragment.get(0) as Y.XmlElement).get(0) as Y.XmlText;
}

export function bodyHtml(tl: TimelineDoc): string {
  const key = listSlides(tl.doc)[0].key;
  const fragment = slideFragment(slidesMap(tl.doc).get(key)!, BODY);
  return fragmentToHtml(fragment, schemaFor(BODY.options));
}

/** What a collaborator's screen is drawn from. */
export function shown(tl: TimelineDoc): string {
  return tl.timeline.events[0].text?.text ?? '';
}

/**
 * A room of peers that all start from one document.
 *
 * `live` delivers each update as it is made. `hold` buffers instead, so both
 * peers go on typing against a document that does not yet have the other's
 * work — which is what two people typing at once actually is. `deliver`
 * releases what has piled up, optionally in the wrong order, since a room
 * with two sockets gives no guarantee about whose update lands first.
 */
export function room(count: number, body: string) {
  const peers: TimelineDoc[] = [];
  const first = new TimelineDoc();
  // Fixed, not random. Two people inserting at the same spot is a tie, and
  // Yjs breaks ties by client id — so with the ids Yjs picks, the text these
  // tests end up with changes from run to run, and a comparison between two
  // rooms passes or fails on the dice. Pinning them makes the outcome a
  // property of the edits. It costs nothing: the ids are arbitrary anyway,
  // and every peer in a real room has a distinct one just the same.
  first.doc.clientID = 1001;
  first.load(timelineWith(body));
  peers.push(first);
  for (let i = 1; i < count; i += 1) {
    const peer = new TimelineDoc();
    peer.doc.clientID = 1001 + i;
    Y.applyUpdate(peer.doc, Y.encodeStateAsUpdate(first.doc), REMOTE);
    peers.push(peer);
  }

  // Both ways, which is not fussiness. Opening a document writes structs of
  // the peer's own — seeding fragments from the mirror it arrived with — and
  // until those reach everybody else, that peer's later edits depend on items
  // nobody has, so they arrive and sit unapplied as pending. The provider
  // syncs in both directions on join; a harness that only pushed the room's
  // state down would quietly test a peer whose typing never lands.
  for (const from of peers) {
    const state = Y.encodeStateAsUpdate(from.doc);
    for (const to of peers) if (to !== from) Y.applyUpdate(to.doc, state, REMOTE);
  }

  let holding = false;
  const queue: { from: number; update: Uint8Array }[] = [];
  let traffic = 0;
  /** Peers whose socket is down: they neither send nor hear until they are back. */
  const offline = new Set<number>();

  function listen(peer: TimelineDoc, from: number) {
    peer.doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === REMOTE) return; // relaying a relay is how echo storms start
      traffic += 1;
      // An offline peer's keystrokes are not buffered by the room: they are
      // in that browser and nowhere else until it reconnects and syncs.
      if (offline.has(from)) return;
      if (holding) queue.push({ from, update });
      else fanOut(from, update);
    });
  }

  peers.forEach(listen);

  function fanOut(from: number, update: Uint8Array) {
    peers.forEach((peer, to) => {
      if (to === from || offline.has(to)) return;
      Y.applyUpdate(peer.doc, update, REMOTE);
    });
  }

  /** What the provider does on connect: state in both directions, then live. */
  function sync(index: number) {
    const peer = peers[index];
    for (const other of peers) {
      if (other === peer) continue;
      Y.applyUpdate(peer.doc, Y.encodeStateAsUpdate(other.doc), REMOTE);
      Y.applyUpdate(other.doc, Y.encodeStateAsUpdate(peer.doc), REMOTE);
    }
  }

  return {
    peers,
    hold() { holding = true; },
    deliver({ reverse = false } = {}) {
      holding = false;
      const pending = reverse ? [...queue].reverse() : [...queue];
      queue.length = 0;
      for (const { from, update } of pending) fanOut(from, update);
    },
    get traffic() { return traffic; },

    /** Somebody opens the link while the room is already in use. */
    join(): TimelineDoc {
      const peer = new TimelineDoc();
      peer.doc.clientID = 1001 + peers.length;
      const index = peers.length;
      peers.push(peer);
      sync(index);
      listen(peer, index);
      return peer;
    },

    /** Their socket drops. They keep typing; nobody hears it, and they hear nothing. */
    disconnect(index: number) { offline.add(index); },

    /** Back, with the two-way handshake a reconnecting provider performs. */
    reconnect(index: number) {
      offline.delete(index);
      sync(index);
    },
  };
}

