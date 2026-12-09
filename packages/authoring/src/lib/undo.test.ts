/**
 * @vitest-environment happy-dom
 *
 * Undo with somebody else in the room.
 *
 * Undo is personal: it should take back what *I* did, and nothing else. In a
 * shared document that stops being obvious, because by the time I reach for
 * it somebody else has typed into the same paragraph, or deleted the slide I
 * was working on. The failure mode is quiet and bad — one person's undo
 * swallowing another person's sentence looks like data loss, not like undo.
 *
 * `Y.UndoManager` is built to scope itself by transaction origin and the
 * manager here is given `trackedOrigins` ([P?] in doc.svelte.ts). That is the
 * claim. Nothing had checked it. The relay is in relayRoom.testkit.ts.
 */
import { describe, it, expect } from 'vitest';
import * as Y from 'yjs';
import { ySyncPluginKey } from '@tiptap/y-tiptap';
import type { TimelineDoc } from './doc.svelte.ts';
import { listSlides } from './doc.ts';
import { room, bodyText, bodyHtml, shown } from './relayRoom.testkit.ts';

/**
 * Typing, as the editor does it.
 *
 * A bare `insert` has no origin, so the UndoManager ignores it and every test
 * here would pass by never recording anything. y-prosemirror marks what a
 * person types with `ySyncPluginKey`, which is one of the tracked origins.
 */
function type(tl: TimelineDoc, at: number, text: string) {
  tl.doc.transact(() => bodyText(tl).insert(at, text), ySyncPluginKey);
}

describe('what lands on my undo stack', () => {
  it('ignores what the other writer types', () => {
    const { peers } = room(2, '<p>step.</p>');
    const [a, b] = peers;

    type(b, 0, 'theirs ');

    expect(shown(a)).toContain('theirs ');
    expect(a.canUndo).toBe(false);
    expect(a.undoDepth).toBe(0);
  });

  it('ignores a slide the other writer adds or deletes', () => {
    const { peers } = room(2, '<p>step.</p>');
    const [a, b] = peers;

    const key = b.addEvent({ unique_id: 'theirs', text: { headline: 'Theirs' } });
    b.removeEvent(key);

    expect(a.undoDepth).toBe(0);
    expect(a.canUndo).toBe(false);
  });
});

describe('undoing with somebody else in the paragraph', () => {
  it('takes back my words and leaves theirs', () => {
    const { peers, hold, deliver } = room(2, '<p>step.</p>');
    const [a, b] = peers;

    hold();
    type(a, 0, 'mine ');
    type(b, 0, 'theirs ');
    deliver();

    a.undo();

    expect(bodyHtml(a)).not.toContain('mine ');
    expect(bodyHtml(a)).toContain('theirs ');
    expect(bodyHtml(b)).toBe(bodyHtml(a));
  });

  it('leaves what they typed after me, inside the words I am taking back', () => {
    const { peers } = room(2, '<p>step.</p>');
    const [a, b] = peers;

    type(a, 0, 'abcdef');
    // Into the middle of what A just wrote: undo has to remove A's six
    // characters without taking the one sitting between them.
    type(b, 3, 'Z');

    a.undo();

    expect(bodyHtml(a)).toContain('Z');
    expect(bodyHtml(a)).not.toContain('abc');
    expect(bodyHtml(b)).toBe(bodyHtml(a));
  });

  it('does not bring back what the other writer deleted', () => {
    const { peers } = room(2, '<p>keep this.</p>');
    const [a, b] = peers;

    type(a, 0, 'mine ');
    b.doc.transact(() => bodyText(b).delete(bodyText(b).length - 6, 5), ySyncPluginKey);
    expect(bodyHtml(a)).not.toContain('this');

    a.undo();

    // A's undo covers A's insertion. The other writer's deletion is not A's
    // to reverse, and resurrecting it would be undo putting words back that
    // somebody deliberately removed.
    expect(bodyHtml(a)).not.toContain('this');
    expect(bodyHtml(b)).toBe(bodyHtml(a));
  });
});

describe('both of us reaching for undo at once', () => {
  it('converges, and each takes back only their own', () => {
    const { peers, hold, deliver } = room(2, '<p>step.</p>');
    const [a, b] = peers;

    hold();
    type(a, 0, 'AAA');
    type(b, 0, 'BBB');
    deliver();

    hold();
    a.undo();
    b.undo();
    deliver();

    expect(bodyHtml(a)).toBe(bodyHtml(b));
    expect(bodyHtml(a)).toBe('<p>step.</p>');
  });

  it('keeps my redo usable after their edit arrives', () => {
    const { peers } = room(2, '<p>step.</p>');
    const [a, b] = peers;

    type(a, 0, 'mine ');
    a.undo();
    expect(a.canRedo).toBe(true);

    type(b, 0, 'theirs ');

    // A remote edit is not a reason to throw away my redo: the usual rule
    // that a new edit clears the stack is about *my* new edit.
    expect(a.canRedo).toBe(true);
    a.redo();
    expect(bodyHtml(a)).toContain('mine ');
    expect(bodyHtml(a)).toContain('theirs ');
  });
});

describe('undoing a slide deletion', () => {
  it('brings back the prose that was typed into it', () => {
    const { peers } = room(1, '<p>step.</p>');
    const [a] = peers;
    type(a, 0, 'typed ');

    a.removeEvent(listSlides(a.doc)[0].key);
    a.undo();

    // Not collaboration at all — one person, one browser. Undo restores a
    // slide from its HTML mirror rather than from the fragment, so while the
    // mirror was only written at publish boundaries this undo handed back a
    // slide with every keystroke since the last publish missing. See
    // `removeEvent`.
    expect(shown(a)).toContain('typed ');
  });

  it('brings back what the other writer had already contributed', () => {
    const { peers } = room(2, '<p>step.</p>');
    const [a, b] = peers;

    type(b, 0, 'theirs ');
    type(a, 0, 'mine ');
    expect(shown(a)).toContain('theirs ');

    a.removeEvent(listSlides(a.doc)[0].key);
    a.undo();

    expect(shown(a)).toContain('theirs ');
    expect(shown(a)).toContain('mine ');
    expect(shown(b)).toBe(shown(a));
  });

  it('brings the slide back for everybody', () => {
    const { peers, hold, deliver } = room(2, '<p>step.</p>');
    const [a, b] = peers;
    const key = listSlides(a.doc)[0].key;

    hold();
    a.removeEvent(key);
    type(b, 0, 'typed ');
    deliver();
    expect(listSlides(a.doc).length).toBe(0);

    a.undo();

    expect(listSlides(a.doc).length).toBe(1);
    expect(listSlides(b.doc).length).toBe(1);
    expect(shown(a)).toBe(shown(b));
  });

  it('cannot bring back what was typed at the same instant it was deleted', () => {
    const { peers, hold, deliver } = room(2, '<p>step.</p>');
    const [a, b] = peers;

    hold();
    a.removeEvent(listSlides(a.doc)[0].key);
    type(b, 0, 'midair ');
    deliver();

    a.undo();

    // Known, and asserted so that it stays known. Deleting writes down the
    // prose this document has; a collaborator's keystrokes still in flight
    // are not in it, and there is nothing at the moment of deletion that
    // could have written them down. Both peers agree on the result, so this
    // is lost work rather than a split document — and it is an argument for
    // telling a collaborator that a slide they are typing in has been
    // deleted, which is the open question in docs/collaboration-findings.md.
    expect(shown(a)).not.toContain('midair ');
    expect(shown(b)).toBe(shown(a));
  });
});
