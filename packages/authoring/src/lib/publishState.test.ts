/**
 * @vitest-environment happy-dom
 *
 * What a collaborator can know about publishing.
 *
 * Stage 5 shipped owner-only publishing and the owner's three states, and left
 * the collaborator's half out: they saw "Published ✓" when the document was
 * clean and nothing at all when it was not. The toolbar now says which, and
 * these are the claims that line rests on — that a collaborator reads `clean`
 * correctly without asking the server anything, because the snapshot it is
 * compared against travels through the room like any other edit.
 *
 * See docs/collaboration-findings.md and [P16] in docs/phase2-plan.md.
 */
import { describe, it, expect } from 'vitest';
import { ySyncPluginKey } from '@tiptap/y-tiptap';
import type { TimelineDoc } from './doc.svelte.ts';
import { room, bodyText } from './relayRoom.testkit.ts';

function type(tl: TimelineDoc, at: number, text: string) {
  tl.doc.transact(() => bodyText(tl).insert(at, text), ySyncPluginKey);
}

/**
 * The owner publishing. `markClean` is what the real publish path calls once
 * the record is written; the write itself is not what a collaborator sees.
 */
function publishes(owner: TimelineDoc) {
  owner.markClean('bafy-published');
}

describe('a collaborator reading the publish state', () => {
  it('sees the draft go clean when the owner publishes', () => {
    const { peers } = room(2, '<p>step.</p>');
    const [owner, friend] = peers;

    type(friend, 0, 'mine ');
    expect(friend.clean).toBe(false);

    publishes(owner);

    expect(friend.clean).toBe(true);
    expect(owner.clean).toBe(true);
  });

  it('sees it go dirty again the moment anyone types', () => {
    const { peers } = room(2, '<p>step.</p>');
    const [owner, friend] = peers;
    publishes(owner);

    type(friend, 0, 'after ');

    expect(friend.clean).toBe(false);
  });

  it('counts the owner typing as unpublished too — it is one document', () => {
    const { peers } = room(2, '<p>step.</p>');
    const [owner, friend] = peers;
    publishes(owner);

    type(owner, 0, 'theirs ');

    expect(friend.clean).toBe(false);
  });

  it('is not fooled by its own lack of write access to the record', () => {
    // What App.svelte sets on a collaborator. It stops this client writing
    // record metadata; it must not stop it reading whether the record is
    // current, which is the whole state the toolbar now shows.
    const { peers } = room(2, '<p>step.</p>');
    const [owner, friend] = peers;
    friend.ownsRecord = false;

    publishes(owner);
    expect(friend.clean).toBe(true);

    type(friend, 0, 'still mine ');
    expect(friend.clean).toBe(false);
  });

  it('reports unpublished to somebody who joins after the work was done', () => {
    // The case the old UI got most wrong: arrive late, see nothing in the
    // toolbar, and have no way to tell the draft is ahead of the record.
    const { peers, join } = room(2, '<p>step.</p>');
    const [owner, friend] = peers;
    publishes(owner);
    type(friend, 0, 'unpublished ');

    const late = join();

    expect(late.clean).toBe(false);
  });

  it('agrees with the owner while the room is partitioned', () => {
    // Held updates are the interesting case: the collaborator should report on
    // the document as they have it, not claim a cleanliness they cannot know.
    const { peers, hold, deliver } = room(2, '<p>step.</p>');
    const [owner, friend] = peers;
    publishes(owner);

    hold();
    type(friend, 0, 'offline ');
    expect(friend.clean).toBe(false);
    // The owner has not heard it yet, so from where they sit nothing has
    // changed since the publish.
    expect(owner.clean).toBe(true);

    deliver();
    expect(owner.clean).toBe(false);
    expect(friend.clean).toBe(false);
  });
});
