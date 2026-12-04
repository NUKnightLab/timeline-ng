/**
 * @vitest-environment happy-dom
 *
 * Two people typing at the same instant.
 *
 * Every collaborative test before this one was a person moving between
 * browsers, which exercises merging but never contention: however fast the
 * tester switches windows, the edits still arrive in sequence. The mirror
 * change ([P43]) was aimed squarely at concurrent typing in one field, so
 * that was the one claim the testing could not reach. See docs/roadmap.md.
 *
 * No server and no socket. The room relays updates between peers and adds
 * nothing to the document, so a relay here is the same document layer under
 * the same traffic — and unlike a socket it can hold a peer's updates back,
 * which is how contention is produced on purpose rather than hoped for.
 */
import { describe, it, expect } from 'vitest';
import * as Y from 'yjs';
import { TimelineDoc } from './doc.svelte.ts';
import { listSlides, slideFragment, slidesMap, RICH_TEXT_FIELDS } from './doc.ts';
import { fragmentToHtml, schemaFor } from './richtext.ts';

const BODY = RICH_TEXT_FIELDS.find((f) => f.mirrorField === 'text')!;

/** Marks an update as having come off the wire, as the provider does. */
const REMOTE = 'remote';

function timelineWith(body: string) {
  return { events: [{ unique_id: 'moon', text: { headline: '<p>H</p>', text: body } }] };
}

function bodyText(tl: TimelineDoc): Y.XmlText {
  const key = listSlides(tl.doc)[0].key;
  const fragment = slideFragment(slidesMap(tl.doc).get(key)!, BODY);
  return (fragment.get(0) as Y.XmlElement).get(0) as Y.XmlText;
}

function bodyHtml(tl: TimelineDoc): string {
  const key = listSlides(tl.doc)[0].key;
  const fragment = slideFragment(slidesMap(tl.doc).get(key)!, BODY);
  return fragmentToHtml(fragment, schemaFor(BODY.options));
}

/** What a collaborator's screen is drawn from. */
function shown(tl: TimelineDoc): string {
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
function room(count: number, body: string) {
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

  peers.forEach((peer, from) => {
    peer.doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === REMOTE) return; // relaying a relay is how echo storms start
      traffic += 1;
      if (holding) queue.push({ from, update });
      else fanOut(from, update);
    });
  });

  function fanOut(from: number, update: Uint8Array) {
    peers.forEach((peer, to) => {
      if (to !== from) Y.applyUpdate(peer.doc, update, REMOTE);
    });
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
  };
}

describe('two writers typing into the same field at once', () => {
  it('keeps both contributions and agrees on the result', () => {
    const { peers, hold, deliver } = room(2, '<p>step.</p>');
    const [a, b] = peers;

    // Neither has seen the other's work yet — both are typing into "step."
    hold();
    'one small '.split('').forEach((c, i) => bodyText(a).insert(i, c));
    'That is '.split('').forEach((c, i) => bodyText(b).insert(i, c));
    deliver();

    expect(bodyHtml(a)).toBe(bodyHtml(b));
    expect(bodyHtml(a)).toContain('one small ');
    expect(bodyHtml(a)).toContain('That is ');
  });

  it('agrees however the room happens to order the updates', () => {
    const forward = room(2, '<p>step.</p>');
    forward.hold();
    'abc'.split('').forEach((c, i) => bodyText(forward.peers[0]).insert(i, c));
    'xyz'.split('').forEach((c, i) => bodyText(forward.peers[1]).insert(i, c));
    forward.deliver();

    const backward = room(2, '<p>step.</p>');
    backward.hold();
    'abc'.split('').forEach((c, i) => bodyText(backward.peers[0]).insert(i, c));
    'xyz'.split('').forEach((c, i) => bodyText(backward.peers[1]).insert(i, c));
    backward.deliver({ reverse: true });

    // Same edits, opposite delivery order. Convergence is not "both ended up
    // with something"; it is both rooms ending up with the same thing — which
    // is only a fair question because the client ids are pinned. See `room`.
    expect(bodyHtml(backward.peers[0])).toBe(bodyHtml(backward.peers[1]));
    expect(bodyHtml(backward.peers[0])).toBe(bodyHtml(forward.peers[0]));
  });

  it('never shows a collaborator an empty field mid-exchange', () => {
    const { peers, hold, deliver } = room(3, '<p>step.</p>');
    const [a, b, reader] = peers;
    const seen: string[] = [];
    // Read on every update, which is when a component would re-render.
    reader.doc.on('update', () => seen.push(shown(reader)));

    for (let round = 0; round < 8; round += 1) {
      hold();
      bodyText(a).insert(0, 'A');
      bodyText(b).insert(bodyText(b).length, 'B');
      deliver({ reverse: round % 2 === 1 });
    }

    expect(seen.length).toBeGreaterThan(0);
    // The blank-field bug: the snapshot still held a mirror written before the
    // edit, and for one render that mirror was the empty string.
    expect(seen.filter((html) => html === '' || html === '<p></p>')).toEqual([]);
    expect(shown(reader)).toBe(bodyHtml(a));
  });

  it('shows a reader the text without waiting for anyone to publish', () => {
    const { peers, hold, deliver } = room(3, '<p>step.</p>');
    const [a, b, reader] = peers;

    hold();
    bodyText(a).insert(0, 'one ');
    bodyText(b).insert(0, 'two ');
    deliver();

    // No flushMirrors anywhere: a reader is shown live prose, and the mirror
    // is only written at a publish boundary ([P43]).
    expect(shown(reader)).toContain('one ');
    expect(shown(reader)).toContain('two ');
  });

  it('costs one update per keystroke no matter how many people are watching', () => {
    const two = room(2, '<p>step.</p>');
    'hello'.split('').forEach((c, i) => bodyText(two.peers[0]).insert(i, c));

    const five = room(5, '<p>step.</p>');
    'hello'.split('').forEach((c, i) => bodyText(five.peers[0]).insert(i, c));

    // The shared mirror made every peer derive and rebroadcast its own
    // agreeing copy, so one person typing cost a round trip per collaborator
    // and the lag grew with the size of the room.
    expect(two.traffic).toBe(5);
    expect(five.traffic).toBe(5);
  });
});

describe('publishing while somebody else is still typing', () => {
  it('publishes the text as it stands, including the other writer', () => {
    const { peers, hold, deliver } = room(2, '<p>step.</p>');
    const [a, b] = peers;

    hold();
    bodyText(a).insert(0, 'one ');
    bodyText(b).insert(0, 'two ');
    deliver();

    a.flushMirrors();
    const published = a.timeline.events[0].text?.text;
    expect(published).toBe(bodyHtml(a));
    expect(published).toContain('one ');
    expect(published).toContain('two ');
  });

  it('leaves the other writer agreeing with what was published', () => {
    const { peers } = room(2, '<p>step.</p>');
    const [a, b] = peers;

    bodyText(a).insert(0, 'X');
    a.flushMirrors();
    bodyText(b).insert(bodyText(b).length, 'Y');

    // The mirror write is an edit like any other, so it reaches the other peer
    // — and must not land on top of their newer typing as a stale string.
    expect(shown(b)).toBe(bodyHtml(b));
    expect(shown(b)).toContain('X');
    expect(shown(b)).toContain('Y');
  });
});
