/**
 * @vitest-environment happy-dom
 *
 * The rest of what collaborating does, with nobody available to test it by
 * hand: arriving late, dropping off, publishing while somebody types, and two
 * people deciding what the timeline is called.
 *
 * These were listed in docs/collaboration-findings.md as claims nobody had checked. The
 * relay is in relayRoom.testkit.ts; it can hold a peer's updates back, take a
 * peer offline, and let a new one arrive mid-session.
 */
import { describe, it, expect } from 'vitest';
import { ySyncPluginKey } from '@tiptap/y-tiptap';
import type { TimelineDoc } from './doc.svelte.ts';
import { listSlides } from './doc.ts';
import { room, bodyText, bodyHtml, shown } from './relayRoom.testkit.ts';

function type(tl: TimelineDoc, at: number, text: string) {
  tl.doc.transact(() => bodyText(tl).insert(at, text), ySyncPluginKey);
}

describe('arriving while the others are working', () => {
  it('opens on what the room has now, not on what it had', () => {
    const { peers, join } = room(2, '<p>step.</p>');
    const [a, b] = peers;

    type(a, 0, 'early ');
    type(b, 0, 'also ');
    const late = join();

    expect(bodyHtml(late)).toBe(bodyHtml(a));
    expect(shown(late)).toContain('early ');
    expect(shown(late)).toContain('also ');
  });

  it('hears what happens next, and is heard', () => {
    const { peers, join } = room(2, '<p>step.</p>');
    const [a, b] = peers;
    const late = join();

    type(a, 0, 'after ');
    expect(shown(late)).toContain('after ');

    type(late, 0, 'theirs ');
    expect(shown(a)).toContain('theirs ');
    expect(shown(b)).toContain('theirs ');
  });

  it('arrives in the middle of a burst without losing any of it', () => {
    const { peers, join, hold, deliver } = room(2, '<p>step.</p>');
    const [a, b] = peers;

    hold();
    type(a, 0, 'AAA');
    type(b, 0, 'BBB');
    // Joining takes a snapshot of peers who are each holding work the other
    // has not seen. Everyone has to end up in the same place anyway.
    const late = join();
    deliver();

    expect(bodyHtml(late)).toBe(bodyHtml(a));
    expect(bodyHtml(late)).toBe(bodyHtml(b));
    expect(bodyHtml(late)).toContain('AAA');
    expect(bodyHtml(late)).toContain('BBB');
  });
});

describe('losing the connection and getting it back', () => {
  it('keeps typing offline and merges it all on return', () => {
    const { peers, disconnect, reconnect } = room(2, '<p>step.</p>');
    const [a, b] = peers;

    disconnect(1);
    for (let i = 0; i < 40; i += 1) type(b, 0, 'b');
    for (let i = 0; i < 40; i += 1) type(a, 0, 'a');

    // While they are apart, neither has the other's work. That is the point.
    expect(bodyHtml(a)).not.toContain('b');
    expect(bodyHtml(b)).not.toContain('a');

    reconnect(1);

    expect(bodyHtml(a)).toBe(bodyHtml(b));
    expect(bodyHtml(a)).toContain('a'.repeat(40));
    expect(bodyHtml(a)).toContain('b'.repeat(40));
  });

  it('does not strand a slide added while away', () => {
    const { peers, disconnect, reconnect } = room(2, '<p>step.</p>');
    const [a, b] = peers;

    disconnect(1);
    b.addEvent({ unique_id: 'offline', text: { headline: 'Written on a train' } });
    a.addEvent({ unique_id: 'online', text: { headline: 'Written at a desk' } });
    reconnect(1);

    const ids = (tl: TimelineDoc) => listSlides(tl.doc).map((s) => s.event.unique_id).sort();
    expect(ids(a)).toEqual(['moon', 'offline', 'online']);
    expect(ids(b)).toEqual(ids(a));
  });

  it('leaves undo working on what was typed while offline', () => {
    const { peers, disconnect, reconnect } = room(2, '<p>step.</p>');
    const [a, b] = peers;

    disconnect(1);
    type(b, 0, 'offline ');
    reconnect(1);
    type(a, 0, 'theirs ');

    b.undo();

    expect(bodyHtml(b)).not.toContain('offline ');
    expect(bodyHtml(b)).toContain('theirs ');
    expect(bodyHtml(a)).toBe(bodyHtml(b));
  });
});

describe('publishing while somebody else is typing', () => {
  it('records what was published, not what arrived after', () => {
    const { peers, hold, deliver } = room(2, '<p>step.</p>');
    const [a, b] = peers;

    hold();
    // The owner publishes what they can see. The collaborator's sentence is
    // still in flight and is not in the record this snapshot describes.
    a.markClean('bafyOne');
    type(b, 0, 'late ');
    deliver();

    expect(shown(a)).toContain('late ');
    // Dirty is the honest answer: the document now holds something the
    // published record does not. Clean here would mean the app believing a
    // collaborator's sentence had been published when it had not.
    expect(a.clean).toBe(false);
    expect(a.publishedSnapshot?.events?.[0]?.text?.text).not.toContain('late ');
  });

  it('is clean when the publish really did cover everything', () => {
    const { peers } = room(2, '<p>step.</p>');
    const [a, b] = peers;

    type(b, 0, 'theirs ');
    a.markClean('bafyTwo');

    expect(a.clean).toBe(true);
    expect(a.publishedSnapshot?.events?.[0]?.text?.text).toContain('theirs ');
  });

  it('tells the collaborator the document is published too', () => {
    const { peers } = room(2, '<p>step.</p>');
    const [a, b] = peers;

    type(b, 0, 'theirs ');
    a.markClean('bafyThree');

    // The snapshot lives in the shared document, so a collaborator's view of
    // whether there is anything unpublished agrees with the owner's.
    expect(b.clean).toBe(true);
  });

  it('keeps a rebase from swallowing what is being typed through it', () => {
    const { peers, hold, deliver } = room(2, '<p>step.</p>');
    const [a, b] = peers;
    const published = { events: [{ unique_id: 'moon', text: { headline: '<p>H</p>', text: '<p>step.</p>' } }] };

    hold();
    a.rebase(published, 'bafyFour');
    type(b, 0, 'during ');
    deliver();

    expect(shown(a)).toContain('during ');
    expect(a.clean).toBe(false);
    expect(shown(b)).toBe(shown(a));
  });
});

describe('two people naming the timeline', () => {
  it('keeps the author’s title over a headline the other is editing', () => {
    const { peers, hold, deliver } = room(2, '<p>step.</p>');
    const [a, b] = peers;
    a.setTitleSlide({ unique_id: 'title', text: { headline: 'From the headline' } });

    hold();
    // One types a title of their own. The other's derived-title effect is
    // still running on the headline, because it has not heard yet.
    a.setTitle('Typed by hand', true);
    b.setTitle('From the headline', false, { derived: true });
    deliver();

    // The door stays shut. `titleSetByUser` severs the title from the headline
    // permanently, and a derived write that also asserted "nobody has set a
    // title by hand" would reopen it — after which every headline edit would
    // overwrite the title the author typed, for good.
    expect(a.titleSetByUser).toBe(true);
    expect(b.titleSetByUser).toBe(true);
    expect(a.title).toBe(b.title);
  });

  it('settles on one of the two titles, which may not be the typed one', () => {
    const { peers, hold, deliver } = room(2, '<p>step.</p>');
    const [a, b] = peers;

    hold();
    a.setTitle('Typed by hand', true);
    b.setTitle('From the headline', false, { derived: true });
    deliver();

    // Known, and asserted so it stays known. Which of two simultaneous titles
    // wins is last-writer-wins, as it is for any renaming — see the renaming
    // decision in docs/collaboration-findings.md. What matters is that it is recoverable:
    // the flag survives, so the author retypes the title once and no headline
    // edit takes it away again.
    expect(['Typed by hand', 'From the headline']).toContain(a.title);
    expect(b.title).toBe(a.title);
    expect(a.titleSetByUser).toBe(true);
  });

  it('agrees on the title when both derive it from the same headline', () => {
    const { peers, hold, deliver } = room(2, '<p>step.</p>');
    const [a, b] = peers;

    hold();
    a.setTitle('A headline', false, { derived: true });
    b.setTitle('A headline', false, { derived: true });
    deliver();

    expect(a.title).toBe(b.title);
    expect(a.titleSetByUser).toBe(false);
  });
});
