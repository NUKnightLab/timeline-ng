/**
 * @vitest-environment happy-dom
 *
 * Two people typing at the same instant.
 *
 * Every collaborative test before this one was a person moving between
 * browsers, which exercises merging but never contention: however fast the
 * tester switches windows, the edits still arrive in sequence. The mirror
 * change ([P43]) was aimed squarely at concurrent typing in one field, so
 * that was the one claim the testing could not reach. See docs/collaboration-findings.md.
 *
 * The relay these run on is in relayRoom.testkit.ts.
 */
import { describe, it, expect } from 'vitest';
import { room, bodyText, bodyHtml, shown } from './relayRoom.testkit.ts';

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
