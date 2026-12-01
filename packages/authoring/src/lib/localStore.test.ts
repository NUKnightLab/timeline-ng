/**
 * @vitest-environment happy-dom
 *
 * The store that replaced a single localStorage slot. The behaviour worth
 * pinning is not that it writes — it is that nothing silently loses a draft:
 * the index tolerates being wrong, and the legacy key survives an upgrade.
 */
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import {
  LEGACY_DRAFT_KEY, commitDraftDeletions, dbNameFor, detachDraftFromRoom, forgetDraft, listDrafts,
  newDocId, noteDraft, persistDoc, removeDraftEntries, restoreDraftEntries, sweepPendingDeletions,
} from './localStore.ts';
import { migrateLegacyDraft } from './draftMigration.ts';
import { TimelineDoc } from './doc.svelte.ts';

beforeEach(() => localStorage.clear());

describe('the index', () => {
  it('lists nothing when empty', () => {
    expect(listDrafts()).toEqual([]);
  });

  it('lists most recently edited first', () => {
    noteDraft({ id: 'a', title: 'Older', editedAt: '2026-01-01T00:00:00.000Z' });
    noteDraft({ id: 'b', title: 'Newer', editedAt: '2026-06-01T00:00:00.000Z' });
    expect(listDrafts().map((d) => d.title)).toEqual(['Newer', 'Older']);
  });

  it('updates an entry rather than duplicating it', () => {
    noteDraft({ id: 'a', title: 'First name', editedAt: '2026-01-01T00:00:00.000Z' });
    noteDraft({ id: 'a', title: 'Renamed', editedAt: '2026-02-01T00:00:00.000Z' });
    expect(listDrafts()).toHaveLength(1);
    expect(listDrafts()[0].title).toBe('Renamed');
  });

  it('survives a corrupt index rather than throwing', () => {
    // The index is derived data; the documents are the real thing. Losing it
    // must degrade to an empty list, never to an unusable app.
    localStorage.setItem('tl-drafts-v1', 'not json at all');
    expect(listDrafts()).toEqual([]);
    noteDraft({ id: 'a', title: 'Recovered' });
    expect(listDrafts().map((d) => d.id)).toEqual(['a']);
  });

  it('ignores entries that are not drafts', () => {
    localStorage.setItem('tl-drafts-v1', JSON.stringify([{ nope: true }, { id: 'ok', title: 'x', editedAt: 'z' }]));
    expect(listDrafts().map((d) => d.id)).toEqual(['ok']);
  });

  it('keeps atUri only when there is one', () => {
    noteDraft({ id: 'a', title: 'Unpublished' });
    expect(listDrafts()[0]).not.toHaveProperty('atUri');
    noteDraft({ id: 'b', title: 'Published', atUri: 'at://did:plc:x/c/1' });
    expect(listDrafts().find((d) => d.id === 'b')?.atUri).toBe('at://did:plc:x/c/1');
  });
});

describe('documents round-trip through IndexedDB', () => {
  it('restores what was stored', async () => {
    const id = newDocId();
    const a = new TimelineDoc();
    const pa = (await persistDoc(id, a.doc)).provider!;
    a.load({ events: [{ unique_id: 'moon', text: { headline: 'The Moon Landing' } }], settings: {} });
    await pa.destroy();

    const b = new TimelineDoc();
    const pb = (await persistDoc(id, b.doc)).provider!;
    expect(b.events.map((e) => e.unique_id)).toEqual(['moon']);
    await pb.destroy();
  });

  it('keeps separate drafts separate', async () => {
    const [one, two] = [newDocId(), newDocId()];
    for (const [id, headline] of [[one, 'First'], [two, 'Second']] as const) {
      const d = new TimelineDoc();
      const p = (await persistDoc(id, d.doc)).provider!;
      d.load({ events: [{ unique_id: 's', text: { headline } }], settings: {} });
      await p.destroy();
    }
    const back = new TimelineDoc();
    const p = (await persistDoc(one, back.doc)).provider!;
    expect(back.events[0].text?.headline).toBe('First');
    await p.destroy();
  });

  it('forgetting a draft removes it from the list', async () => {
    const id = newDocId();
    noteDraft({ id, title: 'Doomed' });
    await forgetDraft(id);
    expect(listDrafts()).toEqual([]);
  });
});

describe('the legacy single draft', () => {
  const legacy = {
    title: 'Apollo',
    titleEvent: null,
    events: [{ unique_id: 'moon', text: { headline: 'The Moon Landing' } }],
    savedAt: '2026-03-01T00:00:00.000Z',
  };

  it('is carried across, not discarded', async () => {
    localStorage.setItem(LEGACY_DRAFT_KEY, JSON.stringify(legacy));
    const id = await migrateLegacyDraft();
    expect(id).not.toBeNull();

    expect(listDrafts().map((d) => d.title)).toEqual(['Apollo']);
    expect(listDrafts()[0].editedAt).toBe('2026-03-01T00:00:00.000Z');
    expect(localStorage.getItem(LEGACY_DRAFT_KEY)).toBeNull();

    const restored = new TimelineDoc();
    const p = (await persistDoc(id!, restored.doc)).provider!;
    expect(restored.events[0].unique_id).toBe('moon');
    expect(restored.title).toBe('Apollo');
    await p.destroy();
  });

  it('does nothing when there is no legacy draft', async () => {
    expect(await migrateLegacyDraft()).toBeNull();
    expect(listDrafts()).toEqual([]);
  });

  it('discards an empty legacy draft without creating one', async () => {
    localStorage.setItem(LEGACY_DRAFT_KEY, JSON.stringify({ ...legacy, events: [], titleEvent: null }));
    expect(await migrateLegacyDraft()).toBeNull();
    expect(listDrafts()).toEqual([]);
    expect(localStorage.getItem(LEGACY_DRAFT_KEY)).toBeNull();
  });

  it('names the database after the draft id', () => {
    expect(dbNameFor('abc')).toBe('tl-doc-abc');
  });
});

describe('when the browser will not store anything', () => {
  // Private windows, blocked storage, an exhausted quota. The editor has to
  // survive all of them — losing local persistence is a warning, not a crash.
  it('reports unavailability instead of throwing', async () => {
    const real = globalThis.indexedDB;
    // @ts-expect-error — deliberately removing a global to simulate the browser
    delete globalThis.indexedDB;
    try {
      const result = await persistDoc('any-id', new TimelineDoc().doc);
      expect(result.provider).toBeNull();
      expect(result.error).toBeTruthy();
    } finally {
      globalThis.indexedDB = real;
    }
  });

  it('refuses to drop the legacy draft it cannot store', async () => {
    // The dangerous case: removing tl-draft-v1 after failing to write the
    // document would destroy the only copy of someone's unsaved work.
    localStorage.setItem(LEGACY_DRAFT_KEY, JSON.stringify({
      title: 'Apollo', titleEvent: null,
      events: [{ unique_id: 'moon', text: { headline: 'The Moon Landing' } }],
    }));
    const real = globalThis.indexedDB;
    // @ts-expect-error — see above
    delete globalThis.indexedDB;
    try {
      await expect(migrateLegacyDraft()).rejects.toThrow(/cannot migrate/);
      expect(localStorage.getItem(LEGACY_DRAFT_KEY)).not.toBeNull();
    } finally {
      globalThis.indexedDB = real;
    }
  });
});

describe('whether a draft matches what was published', () => {
  it('survives being closed and reopened', async () => {
    // A draft now outlives the page that made it, so "does this still match the
    // PDS copy?" has to be stored with it. Held on the bridge, this answer was
    // lost on reload and every reopened draft looked unsaved.
    const id = newDocId();
    const a = new TimelineDoc();
    const pa = (await persistDoc(id, a.doc)).provider!;
    a.load({ events: [{ unique_id: 'moon', text: { headline: 'Moon' } }], settings: {} },
      { atUri: 'at://did:plc:x/c/1' });
    expect(a.clean).toBe(true);
    await pa.destroy();

    const b = new TimelineDoc();
    const pb = (await persistDoc(id, b.doc)).provider!;
    expect(b.clean).toBe(true);
    expect(b.atUri).toBe('at://did:plc:x/c/1');
    await pb.destroy();
  });

  it('reports dirty after an edit made in a later session', async () => {
    const id = newDocId();
    const a = new TimelineDoc();
    const pa = (await persistDoc(id, a.doc)).provider!;
    a.load({ events: [{ unique_id: 'moon' }], settings: {} });
    await pa.destroy();

    const b = new TimelineDoc();
    const pb = (await persistDoc(id, b.doc)).provider!;
    b.addEvent({ unique_id: 'sputnik' });
    expect(b.clean).toBe(false);
    await pb.destroy();
  });
});

describe('fork provenance', () => {
  const forkedFrom = { atUri: 'at://did:plc:x/c/1', baseCid: 'bafyreibase', baseSnapshot: '{"events":[]}' };

  it('survives a routine write that knows nothing about it', () => {
    // Going home, or autosaving a title, rebuilds the entry. Losing the
    // ancestor there would turn the fork's reconciliation back into a two-way
    // diff that cannot tell the author's own work from anyone else's.
    const id = newDocId();
    noteDraft({ id, title: 'Spaceflight', clean: false, forkedFrom });
    noteDraft({ id, title: 'Spaceflight, revised', clean: false });

    expect(listDrafts().find((d) => d.id === id)?.forkedFrom).toEqual(forkedFrom);
  });

  it('holds no atUri, so one record still has exactly one draft', () => {
    const original = newDocId();
    const fork = newDocId();
    noteDraft({ id: original, title: 'Spaceflight', atUri: forkedFrom.atUri, clean: true });
    noteDraft({ id: fork, title: 'Spaceflight', clean: false, forkedFrom });

    const claims = listDrafts().filter((d) => d.atUri === forkedFrom.atUri);
    expect(claims.map((d) => d.id)).toEqual([original]);
  });
});

describe('deleting with an undo window', () => {
  /** Whether a draft's document is still on disk, index or no index. */
  async function hasDatabase(id: string): Promise<boolean> {
    const names = await indexedDB.databases();
    return names.some((d) => d.name === dbNameFor(id));
  }

  /** A draft with a real document behind it, so deletion has something to drop. */
  async function seed(id: string, extra: Record<string, unknown> = {}) {
    const doc = new TimelineDoc();
    const { provider } = await persistDoc(id, doc.doc);
    doc.load({ events: [{ unique_id: 'a', start_date: { year: 1969 }, text: { headline: 'A' } }] });
    await provider?.whenSynced;
    await provider?.destroy();
    doc.destroy();
    noteDraft({ id, title: id, ...extra } as never);
  }

  it('takes the row out at once and leaves the document alone', async () => {
    await seed('one');
    const removed = removeDraftEntries('one');

    expect(listDrafts()).toEqual([]);
    expect(removed.map((d) => d.id)).toEqual(['one']);
    // The half that makes undo possible: the row is gone, the document is not.
    expect(await hasDatabase('one')).toBe(true);
  });

  it('puts the entry back exactly as it was', async () => {
    await seed('one', { atUri: 'at://did:plc:x/c/one', clean: true });
    const before = listDrafts();
    restoreDraftEntries(removeDraftEntries('one'));
    expect(listDrafts()).toEqual(before);
  });

  it('drops the document only when the deletion is committed', async () => {
    await seed('one');
    await commitDraftDeletions(removeDraftEntries('one'));
    expect(await hasDatabase('one')).toBe(false);
  });

  it('takes the unmerged drafts with it, and brings them back together', async () => {
    const uri = 'at://did:plc:x/c/parent';
    await seed('parent', { atUri: uri });
    await seed('fork', { forkedFrom: { atUri: uri, baseCid: 'cid', baseSnapshot: '{}' } });

    const removed = removeDraftEntries('parent');
    expect(removed.map((d) => d.id).sort()).toEqual(['fork', 'parent']);
    expect(listDrafts()).toEqual([]);

    restoreDraftEntries(removed);
    expect(listDrafts().map((d) => d.id).sort()).toEqual(['fork', 'parent']);
  });

  it('finishes a deletion the page did not outlive', async () => {
    // The failure deferral would have instead: close the tab mid-window and
    // the row is already gone, so nothing would ever come back for the
    // document. The sweep is what makes deleting now the safe choice.
    await seed('one');
    removeDraftEntries('one');
    await sweepPendingDeletions();
    expect(await hasDatabase('one')).toBe(false);
  });

  it('leaves a document alone when undo got there first', async () => {
    await seed('one');
    restoreDraftEntries(removeDraftEntries('one'));
    await sweepPendingDeletions();
    expect(await hasDatabase('one')).toBe(true);
    expect(listDrafts().map((d) => d.id)).toEqual(['one']);
  });
});

describe('noteDraft keeps what its callers do not know about', () => {
  // The index is written by routine things — autosaving a title, going home —
  // which pass only what they know. A field they omit must survive, or it is
  // lost the first time somebody types.
  it('keeps collabId through a write that does not mention it', () => {
    const id = newDocId();
    noteDraft({ id, title: 'Shared', collabId: 'room-abc' });
    noteDraft({ id, title: 'Shared, retitled' });

    const entry = listDrafts().find((d) => d.id === id);
    expect(entry?.collabId).toBe('room-abc');
    expect(entry?.title).toBe('Shared, retitled');
  });

  it('still lets a caller set one', () => {
    const id = newDocId();
    noteDraft({ id, title: 'Solo' });
    expect(listDrafts().find((d) => d.id === id)?.collabId).toBeUndefined();

    noteDraft({ id, title: 'Solo', collabId: 'room-xyz' });
    expect(listDrafts().find((d) => d.id === id)?.collabId).toBe('room-xyz');
  });
});

// The one caller whose purpose is to leave. It exists as its own door so that
// the preservation rule above needs no exceptions, and so that nothing does
// this by forgetting a field.
describe('detachDraftFromRoom', () => {
  it('drops the room and everything describing the other account\'s record', () => {
    const id = newDocId();
    noteDraft({
      id, title: 'Alice\'s timeline', collabId: 'room-abc',
      atUri: 'at://did:plc:alice/com.knightlab.timeline/xyz',
      baseCid: 'bafyreiold', ownerHandle: 'alice.devnet.test', clean: true,
    });

    detachDraftFromRoom(id);

    const entry = listDrafts().find((d) => d.id === id);
    expect(entry?.collabId).toBeUndefined();
    expect(entry?.atUri).toBeUndefined();
    expect(entry?.baseCid).toBeUndefined();
    expect(entry?.ownerHandle).toBeUndefined();
    // Not published from here yet, whatever it was in step with before.
    expect(entry?.clean).toBe(false);
  });

  // The bug this closes: a copy taken out of a room showed no images. Lifting
  // the bytes into the new account first did not help — a blob is not readable
  // from a repo until a record references it — so the room stays readable
  // until the copy is published.
  it('keeps the room as a place to read media from', () => {
    const id = newDocId();
    noteDraft({ id, title: 'Shared', collabId: 'room-abc' });

    detachDraftFromRoom(id);

    const entry = listDrafts().find((d) => d.id === id);
    expect(entry?.collabId).toBeUndefined();
    expect(entry?.mediaFrom).toBe('room-abc');
  });

  it('survives a routine write, like every other thing a caller may not know', () => {
    const id = newDocId();
    noteDraft({ id, title: 'Shared', collabId: 'room-abc' });
    detachDraftFromRoom(id);

    noteDraft({ id, title: 'Shared, retitled' });
    expect(listDrafts().find((d) => d.id === id)?.mediaFrom).toBe('room-abc');
  });

  it('records nothing to read from when there was no room', () => {
    const id = newDocId();
    noteDraft({ id, title: 'Solo' });
    detachDraftFromRoom(id);
    expect(listDrafts().find((d) => d.id === id)?.mediaFrom).toBeUndefined();
  });

  it('keeps the draft, its title and its place in the list', () => {
    const id = newDocId();
    noteDraft({ id, title: 'Keep me', collabId: 'room-abc', editedAt: '2026-06-01T00:00:00.000Z' });
    noteDraft({ id: 'other', title: 'Older', editedAt: '2026-01-01T00:00:00.000Z' });

    detachDraftFromRoom(id);

    expect(listDrafts().map((d) => d.title)).toEqual(['Keep me', 'Older']);
  });

  it('does nothing to a draft that is not there', () => {
    noteDraft({ id: 'a', title: 'Solo' });
    detachDraftFromRoom('missing');
    expect(listDrafts().map((d) => d.id)).toEqual(['a']);
  });

  it('leaves a later write unable to put the room back by accident', () => {
    const id = newDocId();
    noteDraft({ id, title: 'Was shared', collabId: 'room-abc' });
    detachDraftFromRoom(id);

    // The preservation rule reads from the entry, and the entry no longer has
    // one: a routine write cannot resurrect what this removed.
    noteDraft({ id, title: 'Was shared, retitled' });
    expect(listDrafts().find((d) => d.id === id)?.collabId).toBeUndefined();
  });
});
