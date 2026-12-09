/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect } from 'vitest';
import { flushSync } from 'svelte';
import type { TLEvent, TLTimeline } from '@knight-lab/timeline-ng-core';
import { TimelineDoc } from './doc.svelte.ts';
import { readMeta } from './doc.ts';

const moon: TLEvent = {
  unique_id: 'the-moon-landing',
  start_date: { year: 1969, month: 7, day: 20 },
  text: { headline: 'The Moon Landing' },
};
const sputnik: TLEvent = {
  unique_id: 'sputnik',
  start_date: { year: 1957, month: 10, day: 4 },
  text: { headline: 'Sputnik 1' },
};

describe('TimelineDoc snapshot', () => {
  it('reflects a load', () => {
    const t = new TimelineDoc();
    t.load({ title: { unique_id: 'title' }, events: [moon, sputnik], settings: { language: 'es' } });

    expect(t.events.map((e) => e.unique_id)).toEqual(['sputnik', 'the-moon-landing']);
    expect(t.titleEvent).toEqual({ unique_id: 'title' });
    expect(t.settings).toEqual({ language: 'es' });
  });

  it('updates synchronously after a mutation', () => {
    const t = new TimelineDoc();
    t.load({ events: [], settings: {} });

    t.addEvent(moon);
    expect(t.events).toHaveLength(1);

    t.removeEvent(t.entries[0].key);
    expect(t.events).toEqual([]);
  });

  it('keeps the internal key stable across a unique_id rename', () => {
    const t = new TimelineDoc();
    t.load({ events: [moon], settings: {} });
    const before = t.entries[0].key;

    t.updateEvent(t.entries[0].key, { ...moon, unique_id: 'apollo-11' });

    expect(t.entries[0].key).toBe(before);
    expect(t.events[0].unique_id).toBe('apollo-11');
  });
});

describe('clean', () => {
  it('starts clean after a load and dirties on edit', () => {
    const t = new TimelineDoc();
    t.load({ events: [moon], settings: {} });
    expect(t.clean).toBe(true);

    // Not a prose edit: those reach the document through the fragments, not
    // through updateEvent, which ignores its copy of the HTML entirely.
    t.updateEvent(t.entries[0].key, { ...moon, group: 'Missions' });
    expect(t.clean).toBe(false);
  });

  it('is dirty from the start when loaded as unsaved', () => {
    const t = new TimelineDoc();
    t.load({ events: [moon], settings: {} }, {}, { clean: false });
    expect(t.clean).toBe(false);
  });

  it('reports clean again once an edit is reversed', () => {
    // The old hand-set pdsClean flag could not do this: it only ever went one
    // way until a save. Comparing content means undo restores cleanliness.
    const t = new TimelineDoc();
    t.load({ events: [moon], settings: {} });

    t.updateEvent(t.entries[0].key, { ...moon, group: 'Missions' });
    expect(t.clean).toBe(false);

    t.updateEvent(t.entries[0].key, moon);
    expect(t.clean).toBe(true);
  });

  it('is clean again after markClean', () => {
    const t = new TimelineDoc();
    t.load({ events: [moon], settings: {} });
    t.addEvent(sputnik);
    expect(t.clean).toBe(false);

    t.markClean();
    expect(t.clean).toBe(true);
  });

  it('records the published version alongside the snapshot', () => {
    const t = new TimelineDoc();
    t.load({ events: [moon], settings: {} });
    t.addEvent(sputnik);

    t.markClean('bafyreibase');
    expect(t.clean).toBe(true);
    expect(t.baseCid).toBe('bafyreibase');
  });

  it('keeps the base CID when marking clean without one', () => {
    // A load whose meta already carried the CID: the snapshot is rewritten,
    // the agreement it describes is unchanged.
    const t = new TimelineDoc();
    t.load({ events: [moon], settings: {} }, { baseCid: 'bafyreibase' });

    t.markClean();
    expect(t.baseCid).toBe('bafyreibase');
  });

  it('drops the base CID when the document stops pointing at a record', () => {
    // Publishing as new mints a fresh rkey. A CID asserting a version of the
    // record it no longer points at would be refused by the PDS outright.
    const t = new TimelineDoc();
    t.load({ events: [moon], settings: {} }, { atUri: 'at://did:plc:x/c/1', baseCid: 'bafyreibase' });

    t.setAtUri(null);
    expect(t.baseCid).toBe(null);
  });

  it('carries the record\'s createdAt so republishing preserves it', () => {
    // Every publish used to restamp createdAt with the current time, so a
    // field named for when the timeline was created said when it was last
    // written instead — in public data, where anything reading the repo would
    // take it at face value.
    const t = new TimelineDoc();
    t.load({ events: [moon], settings: {} }, { atUri: 'at://did:plc:x/c/1', createdAt: '2026-07-24T00:00:00.000Z' });

    expect(t.createdAt).toBe('2026-07-24T00:00:00.000Z');
  });

  it('drops createdAt with the URI, since it belongs to the record left behind', () => {
    // Same reasoning as the base CID above: publishing as new mints a fresh
    // rkey, and carrying the old record's creation time onto a different
    // record would backdate it.
    const t = new TimelineDoc();
    t.load({ events: [moon], settings: {} }, { atUri: 'at://did:plc:x/c/1', createdAt: '2026-07-24T00:00:00.000Z' });

    t.setAtUri(null);
    expect(t.createdAt).toBe(null);
  });

  it('records the createdAt minted by a first publish', () => {
    const t = new TimelineDoc();
    t.load({ events: [moon], settings: {} });
    expect(t.createdAt).toBe(null);

    t.setCreatedAt('2026-11-14T10:00:00.000Z');
    expect(t.createdAt).toBe('2026-11-14T10:00:00.000Z');
  });

  it('is clean after adopting the published version as its own content', () => {
    const t = new TimelineDoc();
    t.load({ events: [moon], settings: {} });
    t.addEvent(sputnik);

    const published: TLTimeline = { events: [moon, { ...sputnik, group: 'Space race' }], settings: {} };
    t.adopt(published, published, 'bafyreinew');
    expect(t.clean).toBe(true);
    expect(t.baseCid).toBe('bafyreinew');
  });

  it('is dirty after adopting a merge, because the merge is not what is published', () => {
    // [P9]: the content holds both sides, the record holds only theirs, so
    // there is something left to publish and the editor must say so.
    const t = new TimelineDoc();
    t.load({ events: [moon], settings: {} });

    const published: TLTimeline = { events: [moon, sputnik], settings: {} };
    const merged: TLTimeline = { events: [moon, sputnik, { ...moon, unique_id: 'vostok' }], settings: {} };
    t.adopt(merged, published, 'bafyreinew');

    expect(t.clean).toBe(false);
    expect(t.baseCid).toBe('bafyreinew');
    // Sorted, because the snapshot is the document's own ordering — by date,
    // as the player renders it — not the order the record happened to list.
    expect(t.publishedSnapshot?.events.map((e) => e.unique_id).sort()).toEqual(['sputnik', 'the-moon-landing']);
  });

  it('moves the base without touching the content, for Keep mine', () => {
    const t = new TimelineDoc();
    t.load({ events: [moon], settings: {} }, { baseCid: 'bafyreibase' });
    t.addEvent(sputnik);

    t.rebase({ events: [{ ...moon, group: 'Apollo' }], settings: {} }, 'bafyreinew');

    expect(t.baseCid).toBe('bafyreinew');
    expect(t.entries.length).toBe(2);
    // Still dirty: that is what makes the next publish overwrite knowingly
    // rather than being refused again.
    expect(t.clean).toBe(false);
  });

  it('ignores meta when deciding cleanliness', () => {
    // atUri and the timeline title are document metadata, not content.
    const t = new TimelineDoc();
    t.load({ events: [moon], settings: {} });
    t.setAtUri('at://did:plc:x/com.knightlab.timeline/1');
    expect(t.clean).toBe(true);
  });
});

describe('title metadata', () => {
  it('round-trips an explicit title', () => {
    const t = new TimelineDoc();
    t.setTitle('Spaceflight', true);
    expect(t.title).toBe('Spaceflight');
    expect(t.titleSetByUser).toBe(true);
  });

  it('treats an empty title as unset', () => {
    const t = new TimelineDoc();
    t.setTitle('Spaceflight', true);
    t.setTitle('', false);
    expect(t.title).toBe('');
    expect(t.titleSetByUser).toBe(false);
  });

  it('does not emit a document update when the title is rewritten unchanged', () => {
    // App.svelte derives the timeline title from the title slide's headline in an
    // effect that also writes it back. Without this, that effect would loop.
    const t = new TimelineDoc();
    t.setTitle('Spaceflight', false);

    let updates = 0;
    t.doc.on('update', () => { updates += 1; });
    t.setTitle('Spaceflight', false);

    expect(updates).toBe(0);
  });
});

describe('reactivity', () => {
  it('drives a $derived that reads the snapshot', () => {
    const t = new TimelineDoc();
    t.load({ events: [moon], settings: {} });

    const cleanup = $effect.root(() => {
      const headlines = $derived(t.events.map((e) => e.text?.headline));
      let seen: (string | undefined)[] = [];
      $effect(() => { seen = headlines; });
      flushSync();
      expect(seen).toEqual(['The Moon Landing']);

      t.addEvent(sputnik);
      flushSync();
      expect(seen).toEqual(['Sputnik 1', 'The Moon Landing']);
    });
    cleanup();
  });
});

describe('identity is the internal key, not unique_id', () => {
  // `unique_id` is author-facing and editable, and nothing makes it unique:
  // two collaborators can pick the same one at the same time, and uniqueness is
  // only enforced as a validation pass at publish. Anything that treated it as
  // identity — the editor's selection, list keying, "which slide am I writing
  // to" — would address the wrong slide, or two slides at once.
  it('keeps duplicate-named slides separately addressable', () => {
    const t = new TimelineDoc();
    t.load({ events: [], settings: {} });
    const a = t.addEvent({ unique_id: 'apollo', text: { headline: 'First' } });
    const b = t.addEvent({ unique_id: 'apollo', text: { headline: 'Second' } });

    expect(a).not.toBe(b);
    expect(t.eventForKey(a)?.text?.headline).toBe('First');
    expect(t.eventForKey(b)?.text?.headline).toBe('Second');

    // Not prose: `writeSlide` ignores the fields the fragments own, so a
    // headline changes through its fragment and never through here.
    t.updateEvent(b, { unique_id: 'apollo', group: 'Missions' });
    expect(t.eventForKey(a)?.group).toBeUndefined();
    expect(t.eventForKey(b)?.group).toBe('Missions');
    expect(t.eventForKey(a)?.text?.headline).toBe('First');

    t.removeEvent(a);
    expect(t.entries.map((e) => e.key)).toEqual([b]);
  });

  it('survives a rename mid-word, which is what lets the ID field commit on input', () => {
    const t = new TimelineDoc();
    t.load({ events: [], settings: {} });
    const key = t.addEvent({ unique_id: 'm', text: { headline: 'Moon' } });

    for (const id of ['mo', 'moo', 'moon', 'moon-l', 'moon-landing']) {
      t.updateEvent(key, { unique_id: id, text: { headline: 'Moon' } });
      expect(t.entries.map((e) => e.key)).toEqual([key]);
    }
    expect(t.eventForKey(key)?.unique_id).toBe('moon-landing');
  });
});

describe('cleanliness is about content, not its spelling', () => {
  it('ignores the order a settings map happens to hold its keys in', () => {
    // A record lists settings in one order and the document acquired them in
    // another. Comparing serialized text called that an unpublished change,
    // so a draft that had just adopted the published version offered to
    // publish it straight back.
    const t = new TimelineDoc();
    t.load({ events: [moon], settings: { theme: 'auto', language: 'en' } });

    const sameSettingsOtherOrder: TLTimeline = {
      events: [moon],
      settings: { language: 'en', theme: 'auto' },
    };
    t.adopt(sameSettingsOtherOrder, sameSettingsOtherOrder, 'bafyreinew');

    expect(t.clean).toBe(true);
  });
});

describe('foreignVersion', () => {
  // The distinction the editor needs: "I typed that" versus "that appeared".
  // See docs/phase2-plan.md [P31].
  //
  // These edit `group` rather than a headline on purpose: `writeSlide` ignores
  // rich text when a fragment owns the field, so an edit through this API that
  // only touches prose is a no-op — which looks exactly like a counter that
  // does not work.
  const edited = (group: string): TLEvent => ({ ...moon, group });

  it('does not move when this author edits', () => {
    const doc = new TimelineDoc();
    doc.load({ events: [moon] });
    flushSync();
    const before = doc.foreignVersion;

    doc.updateEvent(doc.entries[0].key, edited('mine'));
    flushSync();

    expect(doc.entries[0].event.group).toBe('mine');
    expect(doc.foreignVersion).toBe(before);
  });

  it('moves when an update arrives from somewhere else', async () => {
    const Y = await import('yjs');
    const mine = new TimelineDoc();
    const theirs = new TimelineDoc();
    mine.load({ events: [moon] });
    flushSync();

    // Put the two in step, then let the other one edit through the same API a
    // second browser would use.
    Y.applyUpdate(theirs.doc, Y.encodeStateAsUpdate(mine.doc));
    theirs.updateEvent(theirs.entries[0].key, edited('theirs'));

    const before = mine.foreignVersion;
    Y.applyUpdate(mine.doc, Y.encodeStateAsUpdate(theirs.doc), 'some-remote-provider');
    flushSync();

    expect(mine.foreignVersion).toBeGreaterThan(before);
    expect(mine.entries[0].event.group).toBe('theirs');
  });

  it('moves on undo, which is the same problem wearing a different hat', () => {
    const doc = new TimelineDoc();
    doc.load({ events: [moon] });
    flushSync();

    doc.updateEvent(doc.entries[0].key, edited('mine'));
    flushSync();
    const afterEdit = doc.foreignVersion;

    expect(doc.undo()).toBe(true);
    flushSync();

    // The UndoManager applies under its own origin, so a field holding a stale
    // copy learns about an off-screen undo the same way it learns about a
    // collaborator.
    expect(doc.foreignVersion).toBeGreaterThan(afterEdit);
  });
});

describe('ownsRecord', () => {
  // [P28]. A collaborator who publishes writes a record into their own repo;
  // stamping its URI here would tell the owner's draft it belongs to someone
  // else, because `meta` is shared like everything else in the document.
  const published: TLTimeline = { events: [moon] };

  it('keeps owner bookkeeping out of a draft this account does not own', () => {
    const doc = new TimelineDoc();
    doc.load({ events: [moon] });
    flushSync();

    doc.ownsRecord = false;
    doc.setAtUri('at://did:plc:someone-else/com.knightlab.timeline/abc');
    doc.setCreatedAt('2026-01-01T00:00:00.000Z');
    doc.rebase(published, 'bafyfake');
    flushSync();

    expect(doc.atUri).toBeNull();
    expect(readMeta(doc.doc).createdAt).toBeUndefined();
    expect(readMeta(doc.doc).baseCid).toBeUndefined();
  });

  it('is on by default, so a solo draft is untouched', () => {
    const doc = new TimelineDoc();
    doc.load({ events: [moon] });
    doc.setAtUri('at://did:plc:me/com.knightlab.timeline/abc');
    flushSync();

    expect(doc.atUri).toBe('at://did:plc:me/com.knightlab.timeline/abc');
  });
});
