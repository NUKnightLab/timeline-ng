/**
 * The reactive bridge between the Yjs document and Svelte, per
 * docs/coauthoring.md §3.2 and docs/phase1-plan.md Stage 1.
 *
 * The document is the source of truth; this observes it and rebuilds plain
 * `$state` in the shapes the editor already uses. Components keep working
 * against ordinary objects and know nothing about Yjs — which is the point:
 * Phase 2 adds a network provider to the same document and nothing here or
 * above has to change.
 *
 * Rebuilding the whole snapshot on every change is deliberate. It costs a
 * re-derive per keystroke at timeline sizes measured in tens of slides, and it
 * buys an editor that cannot drift from the document.
 */
import * as Y from 'yjs';
import type { TLEvent, TLSettings, TLTimeline } from '@knight-lab/timeline-ng-core';
import {
  addSlide, createDoc, docToTimeline, enclosingFragment, hasTitleSlide, listSlides,
  loadTimeline, locateFragment, readMeta, readSettings, readSlide, removeSlide,
  overwriteSlide, setMirror, settingsMap, slidesMap, titleMap, writeDerivedTitle, writeMeta, writeSlide,
} from './doc.ts';
import { sameValue } from './doc.ts';
import type { DocMeta, SlideEntry } from './doc.ts';
import { RICH_TEXT_FIELDS } from './doc.ts';
import type { RichTextField } from './doc.ts';
import { fragmentToHtml, normalizeHtml, rebuildFragmentFromHtml, schemaFor } from './richtext.ts';
import { metaMap } from './doc.ts';
import { targetFor } from './historyTarget.ts';
import type { ChangedParentTypes, HistoryTarget } from './historyTarget.ts';
// The key y-prosemirror marks its own transactions with when someone types.
// Matched by identity, so it must be the same module instance Collaboration
// uses — which is why @tiptap/y-tiptap is pinned to the version it resolves.
import { ySyncPluginKey } from '@tiptap/y-tiptap';

/**
 * Marks the transactions this class makes to keep HTML mirrors in step with
 * their fragments. Two things depend on being able to recognise them: the
 * mirror pass itself, which must not re-trigger on its own writes, and Stage
 * 6's `UndoManager`, which must not offer derived state as something to undo.
 */
export const MIRROR_ORIGIN = Symbol('mirror');

/**
 * Origins for everything else that writes to the document.
 *
 * Y.UndoManager tracks transactions whose origin is in its set, and by default
 * that set is `{null}` — so every write made without an origin would become
 * something undo offers back. Loading a timeline would be undoable into an
 * empty document; recording a publish would be undoable into looking unpublished. So
 * every write here names what it is, and only USER_ORIGIN (plus typing, which
 * y-prosemirror marks with ySyncPluginKey) is tracked.
 */
export const USER_ORIGIN = Symbol('user');
const LOAD_ORIGIN = Symbol('load');
/** Facts *about* the document rather than content in it: publishedSnapshot, atUri. */
const BOOKKEEPING_ORIGIN = Symbol('bookkeeping');
/**
 * Values computed from other content, like the timeline title taken from the
 * title slide's headline. Untracked because undoing the source recomputes them,
 * and tracking that recomputation would clear the redo stack after every undo.
 */
const DERIVED_ORIGIN = Symbol('derived');

/**
 * Everything this browser's own author does, by origin.
 *
 * Used to tell "I typed that" from "that appeared" — see `foreignVersion`.
 * It is deliberately a list of what is *ours* rather than a test for what is
 * remote: a provider's origin is its own instance, so there is nothing stable
 * to match on, and a new local origin that someone forgets to add here shows
 * up as a harmless extra resync rather than a missed one.
 */
const LOCAL_ORIGINS: ReadonlySet<unknown> = new Set<unknown>([
  USER_ORIGIN,
  LOAD_ORIGIN,
  BOOKKEEPING_ORIGIN,
  DERIVED_ORIGIN,
  MIRROR_ORIGIN,
  ySyncPluginKey,
]);

/** Stack item meta key holding the HistoryTarget recorded when a change was captured. */
const TARGET = 'target';

/** The two rich-text fields, for callers wiring editors to them. */
export const HEADLINE_FIELD = RICH_TEXT_FIELDS.find((f) => f.mirrorField === 'headline')!;
export const BODY_FIELD = RICH_TEXT_FIELDS.find((f) => f.mirrorField === 'text')!;

export class TimelineDoc {
  readonly doc: Y.Doc = createDoc();

  #entries = $state<SlideEntry[]>([]);
  #titleEvent = $state<TLEvent | null>(null);
  #settings = $state<TLSettings>({});
  #meta = $state<DocMeta>({});

  readonly #timeline = $derived<TLTimeline>({
    ...(this.#titleEvent ? { title: this.#titleEvent } : {}),
    events: this.#entries.map((e) => e.event),
    settings: this.#settings,
  });

  /**
   * One undo stack for the whole timeline — docs/phase1-undo.md D1.
   *
   * Deliberately *not* handed to Tiptap. Collaboration accepts an existing
   * manager through `yUndoOptions`, but its plugin view calls
   * `undoManager.destroy()` whenever an editor unmounts, and headline and body
   * editors unmount every time a field closes or the slide changes. A shared
   * manager would be torn down most of the time. Each editor keeps a throwaway
   * manager of its own and routes Mod-z here instead — see RichTextEditor.
   */
  readonly #history: Y.UndoManager;
  #applyingHistory = false;
  #canUndo = $state(false);
  #canRedo = $state(false);

  /**
   * Serialized HTML per fragment, dropped the moment that fragment changes.
   *
   * This is the whole of the performance story for reading prose from the
   * fragment rather than from the mirror: a `#sync()` after one keystroke
   * re-serializes the one field that was typed into and takes every other
   * field off the cache. Weak, because a fragment outlives this map only when
   * its slide has been deleted, and then neither should be kept alive.
   */
  #proseCache = new WeakMap<Y.XmlFragment, string>();

  /**
   * Fragments whose mirror has been read against them and found to agree.
   *
   * `#dirtyProse` only knows about edits this document watched happen. Prose
   * typed before it joined the room is in the fragment and not in the mirror,
   * and nothing marks it — so a peer arriving mid-session would read a mirror
   * last written at the previous publish and show prose that had since been
   * rewritten. Checking costs one serialization per field, once.
   */
  #proseAgrees = new WeakSet<Y.XmlFragment>();

  /**
   * Fragments edited since the last `flushMirrors`, and so no longer described
   * by their mirror.
   *
   * Reading needs this, not just writing. A fragment that nobody has touched
   * is still exactly the HTML it was seeded from, and serializing it anyway
   * would round-trip it through ProseMirror — turning a headline stored as
   * `First` into `<p>First</p>` on a slide no one edited. That is not a
   * cosmetic difference: the snapshot is compared by value against the
   * published record to decide whether the document is dirty, and against
   * incoming changes to decide whether a row is still outstanding. So prose
   * comes from the mirror until there is a reason for it not to.
   */
  #dirtyProse = new Set<Y.XmlFragment>();

  /**
   * Bumped whenever the document changes other than by this author's typing.
   *
   * The snapshot below is reactive, so anything rendered from it — the slide
   * list, the timeline — already follows along. What does not is `EventEditor`,
   * whose fields are copies taken when it mounts; this is what tells it to
   * re-read. See docs/phase2-plan.md [P31].
   *
   * Undo counts, and that is not a special case: the UndoManager applies its
   * changes under its own origin, so "someone else edited this" and "you undid
   * something off-screen" are the same event to a field that is holding a stale
   * copy. One counter covers both.
   */
  #foreignVersion = $state(0);
  get foreignVersion(): number {
    return this.#foreignVersion;
  }

  #onUpdate = (_update: Uint8Array, origin: unknown) => {
    if (!LOCAL_ORIGINS.has(origin)) this.#foreignVersion += 1;
    this.#sync();
  };

  /**
   * Drop the cached HTML of every fragment this transaction touched.
   *
   * Yjs emits `afterTransaction` *before* `update` — verified, not assumed —
   * and `#onUpdate` is what rebuilds the snapshot. So invalidating here means
   * the snapshot is never built from prose that has already changed. The
   * microtask this replaces could not promise that: it wrote the mirror one
   * tick *after* the snapshot had been rebuilt from the old value, which is
   * why a remote edit could land as a blank field for a frame.
   *
   * Only the fragments that actually changed, which is the point: a whole-
   * document pass would serialize every field on the timeline per keystroke.
   */
  #onAfterTransaction = (tr: Y.Transaction) => {
    if (tr.origin === MIRROR_ORIGIN) return;
    for (const type of tr.changed.keys()) {
      const fragment = enclosingFragment(type);
      // A change that is not inside a fragment can still have brought
      // fragments with it: an initial sync arrives as changes to the maps,
      // with every fragment underneath them new rather than modified. So
      // what is dropped here is the *conclusion* that a mirror agrees, not
      // the cached HTML — the next read checks again.
      if (!fragment) { this.#proseAgrees = new WeakSet(); continue; }
      this.#dirtyProse.add(fragment);
      this.#proseCache.delete(fragment);
    }
  };

  constructor() {
    this.doc.on('update', this.#onUpdate);
    this.doc.on('afterTransaction', this.#onAfterTransaction);

    this.#history = new Y.UndoManager(
      [slidesMap(this.doc), titleMap(this.doc), settingsMap(this.doc), metaMap(this.doc)],
      {
        trackedOrigins: new Set<unknown>([USER_ORIGIN, ySyncPluginKey]),
        // y-prosemirror marks some of its own transactions — the initial render
        // of a fragment, for one — as not belonging in history. The manager it
        // would have created respects that; one supplied from outside does not
        // unless told to.
        captureTransaction: (tr) => tr.meta.get('addToHistory') !== false,
      },
    );

    // Record what each change touched *as it is captured*, because undo must
    // reveal its target before applying it and Yjs only reports what an undo
    // changed afterwards. A merged typing burst keeps its first target.
    const record = ({ stackItem, changedParentTypes }: { stackItem: { meta: Map<unknown, unknown> }; changedParentTypes: unknown }) => {
      if (stackItem.meta.has(TARGET)) return;
      const target = targetFor(this.doc, changedParentTypes as ChangedParentTypes);
      if (target) stackItem.meta.set(TARGET, target);
    };
    this.#history.on('stack-item-added', record);
    this.#history.on('stack-item-updated', record);
    for (const event of ['stack-item-added', 'stack-item-popped', 'stack-cleared'] as const) {
      this.#history.on(event, this.#refreshHistory);
    }

    this.#sync();
  }

  destroy(): void {
    this.#history.destroy();
    this.doc.off('update', this.#onUpdate);
    this.doc.off('afterTransaction', this.#onAfterTransaction);
    this.doc.destroy();
  }

  /**
   * The live HTML of one fragment-backed field, cached until it changes.
   *
   * An arrow property rather than a method so it can be handed to `readSlide`
   * as a plain function without binding games.
   */
  #prose = (slide: Y.Map<unknown>, field: RichTextField): string => {
    const fragment = slide.get(field.fragmentKey);
    if (!(fragment instanceof Y.XmlFragment)) return '';
    if (!this.#dirtyProse.has(fragment)) {
      const text = slide.get('text');
      const stored = text instanceof Y.Map ? text.get(field.mirrorField) : undefined;
      const mirror = typeof stored === 'string' ? stored : '';
      if (this.#proseAgrees.has(fragment)) return mirror;

      const schema = schemaFor(field.options);
      const live = fragmentToHtml(fragment, schema);
      // The stored string is returned rather than the serialized one whenever
      // they mean the same thing, because the snapshot is compared by value
      // against the published record: handing back a normalized copy of prose
      // nobody edited would make a clean document look dirty.
      if (live === mirror || live === normalizeHtml(mirror, schema)) {
        this.#proseAgrees.add(fragment);
        return mirror;
      }
      // The fragment says something the mirror does not. Somebody typed this
      // before we were here, so it is live prose and it is owed a mirror at
      // the next publish.
      this.#dirtyProse.add(fragment);
      this.#proseCache.set(fragment, live);
      return live;
    }
    const cached = this.#proseCache.get(fragment);
    if (cached !== undefined) return cached;
    const html = fragmentToHtml(fragment, schemaFor(field.options));
    this.#proseCache.set(fragment, html);
    return html;
  };

  #refreshHistory = () => {
    this.#canUndo = this.#history.undoStack.length > 0;
    this.#canRedo = this.#history.redoStack.length > 0;
  };

  /**
   * Write every fragment's HTML into its mirror, so the document can be read
   * as a timeline by something that does not know about fragments.
   *
   * Called at the publish boundaries and nowhere else — `markClean`, `rebase`
   * and `toTimeline` — which is the change [P43] makes. It used to run on a
   * microtask after every edit, and because each peer derived the mirror
   * independently, each peer also broadcast it: a single keystroke produced
   * one update for the fragment and one more per collaborator for the mirror
   * they all agreed on. Deriving here rather than in the editor is still what
   * makes the mirror correct under concurrent edits and under undo — see
   * richtext.ts and phase1-plan.md [P10].
   *
   * Still only the fragments that have actually been edited. A whole-document
   * pass would rewrite untouched prose into whatever ProseMirror serializes it
   * as, which changes the published record on slides nobody opened.
   */
  flushMirrors(): void {
    if (this.#dirtyProse.size === 0) return;
    const dirty = [...this.#dirtyProse];
    this.#dirtyProse.clear();
    this.doc.transact(() => {
      for (const fragment of dirty) {
        const located = locateFragment(fragment);
        if (!located) continue;   // the slide was deleted out from under it
        setMirror(located.slide, located.field.mirrorField, fragmentToHtml(fragment, schemaFor(located.field.options)));
      }
    }, MIRROR_ORIGIN);
  }

  #sync(): void {
    this.#entries = listSlides(this.doc, this.#prose);
    this.#titleEvent = hasTitleSlide(this.doc) ? readSlide(titleMap(this.doc), this.#prose) : null;
    this.#settings = readSettings(this.doc);
    this.#meta = readMeta(this.doc);
  }

  // ── Reading ─────────────────────────────────────────────────────────────────

  /** Slides in display order, without the title slide. */
  get events(): TLEvent[] { return this.#timeline.events; }
  get entries(): SlideEntry[] { return this.#entries; }
  get titleEvent(): TLEvent | null { return this.#titleEvent; }
  get settings(): TLSettings { return this.#settings; }
  get timeline(): TLTimeline { return this.#timeline; }

  get title(): string { return this.#meta.title ?? ''; }
  get titleSetByUser(): boolean { return this.#meta.titleSetByUser ?? false; }
  get atUri(): string | null { return this.#meta.atUri ?? null; }
  /** The version of the published record this document last agreed with. */
  get baseCid(): string | null { return this.#meta.baseCid ?? null; }
  /** When the published record was first written, for republishing to preserve. */
  get createdAt(): string | null { return this.#meta.createdAt ?? null; }

  get isEmpty(): boolean { return this.#entries.length === 0 && !this.#titleEvent; }

  /**
   * Whether the document matches the last publish or load.
   *
   * Derived rather than remembered — the editor used to set a `pdsClean` flag by
   * hand at every mutation site, which is the same information computed less
   * reliably. Comparing content rather than Yjs state means undoing back to the
   * saved text reports clean again, which the flag could not do.
   *
   * Structurally, not as JSON text. A settings map that gained its keys in a
   * different order than the record lists them serializes differently while
   * holding exactly the same settings, and string equality called that an
   * unpublished change: a draft that had just taken on the published version
   * still offered to publish it back. `sameValue` is the document's own notion
   * of whether a field changed, which is the one that should decide this.
   */
  get clean(): boolean {
    const saved = this.publishedSnapshot;
    return saved !== null && sameValue(this.#timeline, saved);
  }

  /**
   * A slide by its internal key, or the title slide.
   *
   * There is deliberately no lookup by `unique_id`. That field is author-facing
   * and editable, and nothing guarantees it is unique — two collaborators can
   * choose the same one at once, and uniqueness is only enforced as a
   * validation pass at publish. Identity is the key.
   */
  eventForKey(key: string | null): TLEvent | null {
    if (key === null) return null;
    if (key === 'title') return this.#titleEvent;
    return this.#entries.find((e) => e.key === key)?.event ?? null;
  }

  // ── History ─────────────────────────────────────────────────────────────────

  get canUndo(): boolean { return this.#canUndo; }
  get canRedo(): boolean { return this.#canRedo; }
  get undoDepth(): number { return this.#history.undoStack.length; }

  /**
   * True while an undo or redo is being applied.
   *
   * Undoing a change to a rich-text field updates its mounted editor
   * synchronously, which fires the editor's onchange, which re-emits the whole
   * slide from EventEditor's local copies of every *other* field. Those copies
   * are stale until the editor re-reads the document, so honouring that emit
   * would write undone values straight back — and, being a new tracked change,
   * clear the redo stack. Writes that arrive during this window are dropped.
   */
  get applyingHistory(): boolean { return this.#applyingHistory; }

  /** What undo would change next, so the editor can bring it into view first. */
  peekUndo(): HistoryTarget | null { return this.#peek(this.#history.undoStack); }
  peekRedo(): HistoryTarget | null { return this.#peek(this.#history.redoStack); }

  #peek(stack: Y.UndoManager['undoStack']): HistoryTarget | null {
    const item = stack[stack.length - 1];
    return (item?.meta.get(TARGET) as HistoryTarget | undefined) ?? null;
  }

  undo(): boolean { return this.#applyHistory(() => this.#history.undo()); }
  redo(): boolean { return this.#applyHistory(() => this.#history.redo()); }

  /** Slide keys, title included, as a set to compare across an undo. */
  #slideKeys(): string[] {
    const keys = [...slidesMap(this.doc).keys()];
    if (hasTitleSlide(this.doc)) keys.push('title');
    return keys;
  }

  #applyHistory(run: () => unknown): boolean {
    this.#applyingHistory = true;
    const before = new Set(this.#slideKeys());
    try {
      return run() !== null;
    } finally {
      this.#applyingHistory = false;
      this.#reseedRestoredSlides(before);
    }
  }

  /**
   * Put the prose back into a slide that undo has just brought back.
   *
   * Undo restores the slide's map and its HTML mirror, but not the fragment's
   * contents: the characters come back as a fragment holding whatever it held
   * when it was first built. So a restored slide arrives with a mirror that
   * is right and a fragment that is behind it, and typing into it would be
   * typing into the old paragraph.
   *
   * The mirror is the authority here, which is the opposite of everywhere
   * else, and for a reason that is specific to this moment: deleting writes
   * the mirror down deliberately (see `removeEvent`), so for a slide that has
   * just come back from a deletion the mirror is the newer of the two.
   *
   * Under MIRROR_ORIGIN, so rebuilding is not itself something to undo.
   */
  #reseedRestoredSlides(before: Set<string>): void {
    const restored = this.#slideKeys().filter((key) => !before.has(key));
    if (restored.length === 0) return;
    this.doc.transact(() => {
      for (const key of restored) {
        const slide = key === 'title' ? titleMap(this.doc) : slidesMap(this.doc).get(key);
        if (!slide) continue;
        const text = slide.get('text');
        for (const field of RICH_TEXT_FIELDS) {
          const fragment = slide.get(field.fragmentKey);
          if (!(fragment instanceof Y.XmlFragment)) continue;
          const stored = text instanceof Y.Map ? text.get(field.mirrorField) : undefined;
          const mirror = typeof stored === 'string' ? stored : '';
          const schema = schemaFor(field.options);
          if (fragmentToHtml(fragment, schema) === normalizeHtml(mirror, schema)) continue;
          rebuildFragmentFromHtml(mirror, schema, fragment);
          // By hand, because this runs under MIRROR_ORIGIN and the usual
          // invalidation skips those on purpose. The snapshot built during
          // the undo itself cached the prose as it stood a moment ago, which
          // is precisely what has just been replaced.
          this.#proseCache.delete(fragment);
          this.#dirtyProse.delete(fragment);
        }
      }
    }, MIRROR_ORIGIN);
  }

  /** End the current capture, so the next change starts a stack item of its own. */
  captureBoundary(): void {
    this.#history.stopCapturing();
  }

  /** The newest undoable change, as a handle a caller can recognise later. */
  latestUndoItem(): object | null {
    const stack = this.#history.undoStack;
    return stack[stack.length - 1] ?? null;
  }

  isNextUndo(item: object): boolean {
    const stack = this.#history.undoStack;
    return stack[stack.length - 1] === item;
  }

  /** Whether `item` is still undoable — false once it has been undone. */
  hasUndoItem(item: object): boolean {
    // Via a local: a private field cannot appear inside a `typeof` type query.
    const stack = this.#history.undoStack;
    return stack.includes(item as (typeof stack)[number]);
  }

  /**
   * Drop a change from undo history without applying it.
   *
   * For a change that was reverted some other way — the deleted-slide restore
   * row re-adds a slide as a new map, and leaving the deletion on the stack
   * would let Cmd-Z bring the original back as well, giving two copies.
   */
  forgetUndoItem(item: object): void {
    const stack = this.#history.undoStack;
    const at = stack.indexOf(item as (typeof stack)[number]);
    if (at !== -1) stack.splice(at, 1);
    this.#refreshHistory();
  }

  // ── Writing ─────────────────────────────────────────────────────────────────

  /** A user edit: tracked for undo, and ignored while history is being applied. */
  #user(write: () => void): void {
    if (this.#applyingHistory) return;
    this.doc.transact(write, USER_ORIGIN);
  }

  /** Replace the document. `clean` says whether the result counts as saved. */
  load(timeline: TLTimeline, meta: DocMeta = {}, opts: { clean?: boolean } = {}): void {
    this.doc.transact(() => loadTimeline(this.doc, timeline, meta), LOAD_ORIGIN);
    if (opts.clean ?? true) this.markClean();
    this.#history.clear();
  }

  /**
   * Record the current content as the saved one.
   *
   * Kept in the document rather than on this object, so that reopening a draft
   * from storage still knows whether it matches what was published.
   *
   * `baseCid` is the version of the record this content now agrees with, and a
   * caller recording a *publish* must pass it: the snapshot and the CID
   * describe the same moment or they answer their two questions about
   * different ones. It is omitted where the agreement is not with a record —
   * a local import, or a load whose meta already carries the CID it came with.
   */
  /**
   * Record the `createdAt` the document's record carries, so later publishes
   * can send it back rather than minting a new one. Written on the first
   * publish and on loading an existing record.
   */
  /**
   * Whether this browser's account owns the record this draft publishes to.
   *
   * False only inside a shared draft belonging to somebody else, and it gates
   * every write of *owner bookkeeping* — `atUri`, `baseCid`,
   * `publishedSnapshot`, `createdAt`. Those four are facts about the owner's
   * published record, not content, and in a shared document they would sync:
   * docs/phase2-plan.md [P28].
   *
   * This is not theoretical. A collaborator who published wrote a record into
   * their own repo and stamped its URI here, and the owner's draft then
   * reported that it belonged to another account. Hiding the button stops the
   * route people take; this stops the write.
   *
   * Deliberately defaults to true, so a solo draft — the overwhelming majority
   * — behaves exactly as before and nothing has to remember to set it.
   */
  ownsRecord = $state(true);

  setCreatedAt(createdAt: string): void {
    if (!this.ownsRecord) return;
    if (this.#meta.createdAt === createdAt) return;
    this.doc.transact(
      () => writeMeta(this.doc, { ...this.#meta, createdAt }),
      BOOKKEEPING_ORIGIN,
    );
  }

  markClean(baseCid?: string): void {
    this.flushMirrors();
    this.doc.transact(
      () => writeMeta(this.doc, {
        ...this.#meta,
        publishedSnapshot: JSON.stringify(this.#timeline),
        ...(baseCid ? { baseCid } : {}),
      }),
      BOOKKEEPING_ORIGIN,
    );
  }

  /**
   * Take on reconciled content, recording which published version it was
   * reconciled against.
   *
   * `published` is what the record holds now, and becomes the snapshot — the
   * base a later comparison works from. `content` is what the document should
   * hold, which is the same thing after a fast-forward and a merge of both
   * sides after [P9]. Cleanliness then falls out of comparing the two rather
   * than being asserted: a fast-forward is clean because the content *is* the
   * record, a merge is dirty because it is not, and neither case needs a flag
   * that could disagree with the content.
   *
   * The history goes, as it does on any load. A merge is not an edit the
   * author made, and undoing back through one would restore a document that
   * disagrees with the record it has just recorded agreement with.
   */
  adopt(content: TLTimeline, published: TLTimeline, baseCid: string): void {
    if (!this.ownsRecord) return;
    this.doc.transact(() => loadTimeline(this.doc, content, { ...this.#meta, baseCid }), LOAD_ORIGIN);
    this.rebase(published, baseCid);
    this.#history.clear();
  }


  /**
   * Record agreement with a published version without touching the content.
   *
   * What *Keep mine* needs: the document keeps every local edit, and the base
   * moves to the record as it is now, so the next publish swaps against that
   * version and replaces it knowingly rather than being refused. It stays
   * dirty, because the content and the record still differ — which is the
   * whole point of the choice.
   */
  rebase(published: TLTimeline, baseCid: string): void {
    if (!this.ownsRecord) return;
    this.flushMirrors();
    this.doc.transact(
      () => writeMeta(this.doc, { ...this.#meta, baseCid, publishedSnapshot: JSON.stringify(asStored(published)) }),
      BOOKKEEPING_ORIGIN,
    );
  }

  /**
   * The published version this document was last reconciled against.
   *
   * Parsed once per distinct snapshot rather than per read: `clean` is read on
   * every render, and the snapshot changes only on a publish or a
   * reconciliation.
   */
  get publishedSnapshot(): TLTimeline | null {
    const raw = this.#meta.publishedSnapshot ?? null;
    if (raw !== this.#snapshotRaw) {
      this.#snapshotRaw = raw;
      try {
        this.#snapshotParsed = raw === null ? null : (JSON.parse(raw) as TLTimeline);
      } catch {
        this.#snapshotParsed = null;
      }
    }
    return this.#snapshotParsed;
  }

  #snapshotRaw: string | null = null;
  #snapshotParsed: TLTimeline | null = null;

  /** Add a slide, returning the internal key it was stored under. */
  addEvent(event: TLEvent): string {
    let key = '';
    this.doc.transact(() => { key = addSlide(this.doc, event); }, USER_ORIGIN);
    return key;
  }

  setTitleSlide(event: TLEvent): void {
    this.#user(() => writeSlide(titleMap(this.doc), event));
  }

  /** A mirror boundary for the same reason as `removeEvent`. */
  removeTitleSlide(): void {
    this.flushMirrors();
    this.doc.transact(() => titleMap(this.doc).clear(), USER_ORIGIN);
  }

  /**
   * Write a whole slide by its internal key.
   *
   * A rename used to need the ID the slide had *before* the update, because the
   * new one matched nothing yet. Keying by an internal id removes the problem
   * rather than handling it: `unique_id` is now an ordinary field that changes
   * like any other.
   */
  updateEvent(key: string, updated: TLEvent): void {
    if (key === 'title') { this.setTitleSlide(updated); return; }
    const slide = slidesMap(this.doc).get(key);
    if (!slide) return;
    this.#user(() => writeSlide(slide, updated));
  }

  /**
   * Replace a slide wholesale, prose included.
   *
   * `updateEvent` cannot change rich text — by design, see `overwriteSlide`.
   * Bringing a slide over from a fork has to, so this is the write the
   * pull-list uses and ordinary editing does not.
   */
  replaceEvent(key: string, event: TLEvent): void {
    const slide = key === 'title' ? titleMap(this.doc) : slidesMap(this.doc).get(key);
    if (!slide) return;
    this.#user(() => overwriteSlide(slide, event));
  }

  /**
   * Delete a slide, after writing down what its prose currently says.
   *
   * Undo restores a deleted slide from its HTML mirror, not from the fragment
   * — the fragment's own items do not come back. So a stale mirror is a slide
   * that returns with its prose rolled back to whenever the mirror was last
   * written, which since [P43] is the last publish rather than the last
   * keystroke. Everything typed since would be quietly dropped by an undo
   * whose entire purpose is to put things back.
   *
   * Deleting is therefore a mirror boundary like publishing is. It costs one
   * serialization of the fragments actually edited, at a moment that is
   * already a write, and only for prose this document has seen: text a
   * collaborator is typing at this instant has not arrived yet and cannot be
   * written down. See docs/collaboration-findings.md.
   */
  removeEvent(key: string): void {
    this.flushMirrors();
    this.doc.transact(() => removeSlide(this.doc, key), USER_ORIGIN);
  }

  patchSettings(patch: Partial<TLSettings>): void {
    const map = settingsMap(this.doc);
    this.#user(() => {
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined) map.delete(k);
        else if (map.get(k) !== v) map.set(k, v);
      }
    });
  }

  /**
   * Record a setting the app produced rather than the author — today only the
   * share-preview image, generated and uploaded during a publish.
   *
   * Bookkeeping, not an edit: it is not the author's doing, so it has no place
   * on the undo stack, and the write must happen *before* the publish is
   * marked clean so that the snapshot describes what actually went out. While
   * it did not, every draft disagreed with its own record about
   * `settings.ogImage` from its first publish onwards — invisible until
   * something compared the two, and then visible as a conflict dialog claiming
   * the settings had changed on the other side every single time.
   */
  recordPublishedSettings(patch: Partial<TLSettings>): void {
    const map = settingsMap(this.doc);
    this.doc.transact(() => {
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined) map.delete(k);
        else if (!sameValue(map.get(k), v)) map.set(k, v);
      }
    }, BOOKKEEPING_ORIGIN);
  }

  /**
   * Set the timeline title.
   *
   * `derived` marks a title computed from the title slide's headline rather
   * than typed by the author. Those writes are untracked: undoing the headline
   * recomputes the title, and tracking that would clear the redo stack.
   */
  setTitle(title: string, setByUser: boolean, opts: { derived?: boolean } = {}): void {
    // A derived title writes the title and nothing else. See
    // `writeDerivedTitle`: asserting the whole of this peer's meta would
    // also assert that nobody has set a title by hand, which in a shared
    // document is a claim about somebody else.
    if (opts.derived) {
      this.doc.transact(() => writeDerivedTitle(this.doc, title || undefined), DERIVED_ORIGIN);
      return;
    }
    this.#user(() => writeMeta(this.doc, { ...this.#meta, title: title || undefined, titleSetByUser: setByUser }));
  }

  /**
   * Point the document at the record it publishes over, or at none.
   *
   * Clearing the URI clears the base CID with it. The CID is a claim about one
   * record, so keeping it after the document stops pointing at that record
   * would leave the next publish asserting a version belonging to something
   * else — which, since a fresh rkey has no record to swap against, would be
   * refused outright.
   */
  setAtUri(atUri: string | null): void {
    if (!this.ownsRecord) return;
    this.doc.transact(
      () => writeMeta(this.doc, {
        ...this.#meta,
        atUri: atUri ?? undefined,
        ...(atUri === null ? { baseCid: undefined, createdAt: undefined } : {}),
      }),
      BOOKKEEPING_ORIGIN,
    );
  }

  /** The document as a plain timeline, read straight from Yjs rather than the snapshot. */
  toTimeline(): TLTimeline {
    this.flushMirrors();
    return docToTimeline(this.doc);
  }

  /**
   * The fragment a rich-text editor binds to, addressed the way the editor
   * addresses slides — by `unique_id`, or `'title'`.
   *
   * `null` means this field has no fragment, which is not an error: a field
   * whose prose could not be represented without loss keeps plain HTML instead
   * (see `ensureFragments`). The editor falls back to editing that string, and
   * the only thing given up is merging.
   */
  fragmentFor(key: string | null, field: RichTextField): Y.XmlFragment | null {
    if (key === null) return null;
    const slide = key === 'title' ? titleMap(this.doc) : slidesMap(this.doc).get(key);
    if (!slide || slide.size === 0) return null;
    return slide.get(field.fragmentKey) instanceof Y.XmlFragment
      ? (slide.get(field.fragmentKey) as Y.XmlFragment)
      : null;
  }
}

/**
 * A timeline as this editor's document would hold it.
 *
 * The published record is raw JSON from the PDS; the editor's own snapshot has
 * been through `Y.Map`s and rich-text fragments, which settles key order and
 * normalizes prose. Comparing one against the other directly reports
 * differences that are not differences — which cost a fast-forward its
 * cleanliness, so a draft that exactly matched the record still said
 * "unpublished changes" and offered a pointless publish.
 *
 * So the record is put through an empty document first, and both sides of
 * every later comparison are in the same shape. The throwaway document is the
 * same class rather than a bare `Y.Doc`, because the thing being matched is
 * specifically `TimelineDoc`'s snapshot.
 */
export function asStored(timeline: TLTimeline): TLTimeline {
  const probe = new TimelineDoc();
  probe.load(timeline, {}, { clean: false });
  const stored = probe.timeline;
  probe.destroy();
  return stored;
}
