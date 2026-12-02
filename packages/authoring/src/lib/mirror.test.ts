/**
 * @vitest-environment happy-dom
 *
 * The HTML mirror must never disagree with the fragment it is derived from:
 * the fragment is what authors edit, the mirror is what gets published, and a
 * divergence means shipping a paragraph nobody wrote. See phase1-plan.md [P10].
 */
import { describe, it, expect } from 'vitest';
import * as Y from 'yjs';
import { TimelineDoc } from './doc.svelte.ts';
import { listSlides, slideFragment, slidesMap, RICH_TEXT_FIELDS } from './doc.ts';
import { fragmentToHtml, schemaFor } from './richtext.ts';

const BODY_FIELD = RICH_TEXT_FIELDS.find((f) => f.mirrorField === 'text')!;

function timelineWith(headline: string, body: string) {
  return { events: [{ unique_id: 'moon', text: { headline, text: body } }] };
}

describe('fragments are seeded from the HTML a timeline arrives with', () => {
  it('parses existing prose into a fragment', () => {
    const tl = new TimelineDoc();
    tl.load(timelineWith('<p>The Moon Landing</p>', '<p>One <em>small</em> step.</p>'));
    const key = listSlides(tl.doc)[0].key;
    const fragment = slideFragment(slidesMap(tl.doc).get(key)!, BODY_FIELD);
    expect(fragmentToHtml(fragment, schemaFor(BODY_FIELD.options))).toBe('<p>One <em>small</em> step.</p>');
  });

  it('leaves the mirror untouched when nothing has been edited', () => {
    const tl = new TimelineDoc();
    tl.load(timelineWith('<p>Headline</p>', '<p>Body.</p>'));
    tl.flushMirrors();
    expect(tl.events[0].text).toEqual({ headline: '<p>Headline</p>', text: '<p>Body.</p>' });
  });
});

describe('editing a fragment updates the mirror', () => {
  it('follows a direct fragment edit', () => {
    const tl = new TimelineDoc();
    tl.load(timelineWith('<p>Headline</p>', '<p>One small step.</p>'));
    const key = listSlides(tl.doc)[0].key;
    const fragment = slideFragment(slidesMap(tl.doc).get(key)!, BODY_FIELD);

    const paragraph = fragment.get(0) as Y.XmlElement;
    (paragraph.get(0) as Y.XmlText).insert(0, 'That is ');
    tl.flushMirrors();

    expect(tl.events[0].text?.text).toBe('<p>That is One small step.</p>');
  });

  it('flushes on its own without being asked', async () => {
    const tl = new TimelineDoc();
    tl.load(timelineWith('<p>H</p>', '<p>Body.</p>'));
    const key = listSlides(tl.doc)[0].key;
    const fragment = slideFragment(slidesMap(tl.doc).get(key)!, BODY_FIELD);
    ((fragment.get(0) as Y.XmlElement).get(0) as Y.XmlText).insert(0, 'New ');

    await Promise.resolve();
    expect(tl.events[0].text?.text).toBe('<p>New Body.</p>');
  });

  it('is flushed before the document is read as a timeline', () => {
    const tl = new TimelineDoc();
    tl.load(timelineWith('<p>H</p>', '<p>Body.</p>'));
    const key = listSlides(tl.doc)[0].key;
    const fragment = slideFragment(slidesMap(tl.doc).get(key)!, BODY_FIELD);
    ((fragment.get(0) as Y.XmlElement).get(0) as Y.XmlText).insert(0, 'Saved ');

    // No explicit flush: publishing must not be able to ship a stale mirror.
    expect(tl.toTimeline().events[0].text?.text).toBe('<p>Saved Body.</p>');
  });
});

describe('the case an editor-derived mirror would get wrong', () => {
  it('matches the merge when two authors edit one paragraph', () => {
    // Each client would have computed the mirror from its own view and written
    // it to the same string key, so last-write-wins would leave the published
    // paragraph disagreeing with the merged fragment both editors display.
    const a = new TimelineDoc();
    a.load(timelineWith('<p>H</p>', '<p>One small step.</p>'));

    const b = new TimelineDoc();
    Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));

    const fragOf = (tl: TimelineDoc) =>
      slideFragment(slidesMap(tl.doc).get(listSlides(tl.doc)[0].key)!, BODY_FIELD);

    const aText = (fragOf(a).get(0) as Y.XmlElement).get(0) as Y.XmlText;
    aText.insert(0, 'That is ');
    const bText = (fragOf(b).get(0) as Y.XmlElement).get(0) as Y.XmlText;
    bText.insert(bText.length, ' For a man.');

    Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc));
    Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
    a.flushMirrors();
    b.flushMirrors();

    const html = a.toTimeline().events[0].text?.text;
    expect(b.toTimeline().events[0].text?.text).toBe(html);
    expect(html).toBe(fragmentToHtml(fragOf(a), schemaFor(BODY_FIELD.options)));
    expect(html).toContain('That is ');
    expect(html).toContain('For a man.');
  });
});

/**
 * The mirror is written at publish time and not before — phase2-plan.md [P43].
 *
 * It used to be rewritten on a microtask after every edit, which made a
 * keystroke cost two updates instead of one. In a room that was worse than it
 * sounds: every peer derived the mirror for itself, so each one broadcast its
 * own agreeing copy, and one person typing cost a round trip per collaborator.
 */
describe('editing does not write the mirror', () => {
  const editBody = (tl: TimelineDoc) => {
    const key = listSlides(tl.doc)[0].key;
    const fragment = slideFragment(slidesMap(tl.doc).get(key)!, BODY_FIELD);
    ((fragment.get(0) as Y.XmlElement).get(0) as Y.XmlText).insert(0, 'X');
  };

  it('costs exactly one update per edit, with nothing on the microtask after', async () => {
    const tl = new TimelineDoc();
    tl.load(timelineWith('<p>H</p>', '<p>Body.</p>'));

    let updates = 0;
    tl.doc.on('update', () => { updates += 1; });
    editBody(tl);
    await Promise.resolve();
    await Promise.resolve();

    expect(updates).toBe(1);
  });

  it('does not echo a mirror write back when the edit arrived from elsewhere', async () => {
    const a = new TimelineDoc();
    a.load(timelineWith('<p>H</p>', '<p>Body.</p>'));
    const b = new TimelineDoc();
    Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));

    editBody(a);
    let fromB = 0;
    b.doc.on('update', () => { fromB += 1; });
    Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
    await Promise.resolve();
    await Promise.resolve();

    // Applying a remote update raises `update` on the receiving doc once.
    // Anything beyond that is this peer rebroadcasting derived state.
    expect(fromB).toBe(1);
  });

  it('shows the new prose in the snapshot without waiting for a flush', () => {
    const a = new TimelineDoc();
    a.load(timelineWith('<p>H</p>', '<p>Body.</p>'));
    const b = new TimelineDoc();
    Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));

    editBody(a);
    Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));

    // Synchronously, with no microtask in between: the window where the
    // snapshot still held the pre-edit mirror is what showed a collaborator a
    // blank field mid-keystroke.
    expect(b.timeline.events[0].text?.text).toContain('XBody.');
  });

  it('writes the mirror at the publish boundary', () => {
    const tl = new TimelineDoc();
    tl.load(timelineWith('<p>H</p>', '<p>Body.</p>'));
    const key = listSlides(tl.doc)[0].key;
    editBody(tl);

    const stored = () => (slidesMap(tl.doc).get(key)!.get('text') as Y.Map<unknown>).get('text');
    expect(stored()).toBe('<p>Body.</p>');
    expect(tl.toTimeline().events[0].text?.text).toContain('XBody.');
    expect(stored()).toContain('XBody.');
  });
});
