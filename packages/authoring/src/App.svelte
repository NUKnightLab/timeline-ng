<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import type { TLEvent, TLTimeline, TLSettings } from '@knight-lab/timeline-ng-core';
  import { toTL3CSV, assignSlideIds } from '@knight-lab/timeline-ng-core';
  import { getAuthState, publishTimeline, signOut, uploadBlob, blobUrl, extractCid, listTimelines, getTimeline } from './lib/atproto.svelte.ts';
  import { initAuth, signIn } from './lib/atproto.svelte.ts';
  import { generatePoster } from './lib/poster.ts';
  import CollabInviteView from './components/CollabInviteView.svelte';
  import { collabRoom, attachCollab, forgetCollabRoom, CollabUnavailable, type CollabSession, type CollabConnection, type Refusal } from './lib/collabSession.ts';
  import { CollabRequestFailed, leaveRoom, membership, unshare } from './lib/collabApi.ts';
  import { collabAvailable, membership as fetchMembership } from './lib/collabApi.ts';
  import { liftRoomMediaIntoRepo } from './lib/mediaUpload.svelte.ts';
  import { getCurrentDid, handleForDid, recordExists } from './lib/atproto.svelte.ts';
  import { readRoomState } from './lib/roomState.ts';
  import { listDrafts, newDocId, noteDraft, forgetDraft, forgetDraftWithForks, persistDoc, readDraftTimeline,
    removeDraftEntries, restoreDraftEntries, commitDraftDeletions, sweepPendingDeletions,
    detachDraftFromRoom, stopSharingDraft } from './lib/localStore.ts';
  import type { DraftSummary } from './lib/localStore.ts';
  import { applyPull, applyPullField, declinePull, declinePullField, incomingList, outstanding, pullList } from './lib/pullList.ts';
  import { ownerOf } from './lib/timelineRows.ts';
  import type { PullEntry } from './lib/pullList.ts';
  import { migrateLegacyDraft } from './lib/draftMigration.ts';
  import type { IndexeddbPersistence } from 'y-indexeddb';
  import { TimelineDoc, HEADLINE_FIELD, BODY_FIELD } from './lib/doc.svelte.ts';
  import { requestHistory } from './lib/historyBus.ts';
  import { stripHtml } from './lib/text.ts';
  import { reconcile } from './lib/reconcile.ts';
  import type { ThreeWay } from './lib/threeWay.ts';
  import HomeView from './components/HomeView.svelte';
  import type { DeletedShare } from './components/HomeView.svelte';
  import EditorView from './components/EditorView.svelte';
  import ConflictChoice from './components/ConflictChoice.svelte';
  import ForkPullList from './components/ForkPullList.svelte';

  // ── Synchronous OAuth restore check (must run before first render) ───────────

  /** Which draft the editor has open, so a redirect or reload can return to it. */
  const CURRENT_DOC_KEY = 'tl-current-doc';

  const _restoreFlag = sessionStorage.getItem('tl-post-auth-restore');
  const _restoreView = sessionStorage.getItem('tl-post-auth-view');
  const _restoreDocId = sessionStorage.getItem(CURRENT_DOC_KEY);
  const _startInEditor = _restoreFlag === '1' && _restoreView === 'editor' && !!_restoreDocId;
  if (_restoreFlag) {
    sessionStorage.removeItem('tl-post-auth-restore');
    sessionStorage.removeItem('tl-post-auth-view');
  }

  // ── View ─────────────────────────────────────────────────────────────────────

  /**
   * `opening` is the same idea as `roleUnknown` in EditorView ([P44]): a URL
   * carrying a room is going to the editor or to the invitation, and which one
   * is not known until auth answers. Starting on `home` meant painting the
   * home screen — "Make a timeline" and all — in front of somebody who had
   * followed an invitation. Nothing is drawn until the answer arrives.
   *
   * `collabRoom()` reads the URL and sessionStorage synchronously; the startup
   * effect below asks the same function, so the two cannot disagree.
   */
  let view = $state<'home' | 'editor' | 'collab-invite' | 'opening'>(
    _startInEditor ? 'editor' : collabRoom() ? 'opening' : 'home',
  );

  // ── Editor state ─────────────────────────────────────────────────────────────

  const DEFAULT_SETTINGS: TLSettings = { language: 'en', theme: 'auto', initialIndex: 0, reverseOrder: false };

  // The Yjs document is the source of truth; everything below reads a plain
  // snapshot of it. See lib/doc.svelte.ts and docs/coauthoring.md §3.2.
  //
  // Reassigned when a different draft is opened, rather than reloaded in place:
  // a Yjs document carries its whole history, so pouring a second timeline into
  // the same one would persist both into that draft's store.
  let tldoc = $state(new TimelineDoc());
  let docId = $state<string | null>(null);
  let provider: IndexeddbPersistence | null = null;
  /** Stage 0's network provider, when the app was opened with `?collab=`. */
  let collab: CollabSession | null = null;
  /** Why a collaboration session could not start — almost always "not signed in". */
  let collabError = $state<string | null>(null);
  /**
   * The room has refused us, as opposed to not having answered yet.
   *
   * Worth its own flag rather than a message in `collabError`, because the
   * two want opposite things from the reader: a connection error is a wait,
   * and this is not. An editor that simply stays empty is the worst of both
   * — indistinguishable from a slow link or a deleted timeline, and the
   * obvious reading is the wrong one.
   */
  let collabRefused = $state(false);
  /** Which refusal, once there is one: the editor says a different thing for each. */
  let collabRefusal = $state<Refusal>('removed');
  /**
   * A connection state asked for by hand, for looking at the notes.
   *
   * `?collabState=reconnecting|stalled|expired` pins the note open so its
   * wording and tone can be read without living out a fifty-minute token.
   * Dev builds only — `import.meta.env.DEV` is replaced with a literal at
   * build time, so this branch is not in a deployed bundle at all.
   *
   * Pinned, not seeded: while it is set, a real session's reports are
   * ignored, or an attach that succeeds would wipe the state a moment after
   * it was asked for.
   */
  const DEV_STATES = ['reconnecting', 'stalled', 'unreachable', 'signed-out'] as const;

  /** Whether `?collabState` was asked for at all, and what it pinned. */
  function askedCollabState(): CollabConnection | null | undefined {
    if (!import.meta.env.DEV || typeof location === 'undefined') return undefined;
    const params = new URLSearchParams(location.search);
    if (!params.has('collabState')) return undefined;
    const asked = params.get('collabState');
    return (DEV_STATES as readonly string[]).includes(asked ?? '')
      ? (asked as CollabConnection)
      : null;
  }

  /** Shown for the whole session once asked for, so the picker can be used. */
  let devStates = $state(askedCollabState() !== undefined);
  let pinnedCollab = $state<CollabConnection | null>(askedCollabState() ?? null);

  function forcedCollabState(): CollabConnection | null {
    return pinnedCollab;
  }

  /** Pin a state, or go back to reporting what the socket is really doing. */
  function pinCollab(state: CollabConnection | null) {
    pinnedCollab = state;
    collabConnection = state ?? 'connected';
  }

  /**
   * What the socket is doing, as far as the reader needs to know.
   *
   * Starts and resets to `connected` because the note this feeds is about
   * losing a connection that existed: a session that never starts is
   * `collabError`, and saying both would be two notes for one fact.
   */
  let collabConnection = $state<CollabConnection>(forcedCollabState() ?? 'connected');
  /**
   * Whether this account may write here. `null` until the room has said.
   *
   * Not derived from `collabIsOwner`: an owner always may, but so may a
   * collaborator with the write role, and the two answers come apart exactly
   * where it matters. Null rather than false while unknown, so the editor can
   * wait instead of flashing the reader's view at somebody who may write.
   */
  let collabCanWrite = $state<boolean | null>(null);
  /** Set when the only thing wrong is a session that predates the rpc: scope. */
  let collabNeedsAuth = $state(false);
  /** This timeline's room, once promoted, and who may edit it. */
  let collabId = $state<string | null>(null);
  let collaborators = $state<Record<string, 'write' | 'read'>>({});
  /**
   * Whether this account owns the room it is in.
   *
   * Null until asked, and only meaningful while `collabId` is set — a solo
   * draft has no owner but its author, so everything stays available.
   */
  let collabIsOwner = $state<boolean | null>(null);
  /** The DID that owns the room. Shown in the list; never an entry in it ([P22]). */
  let collabOwner = $state<string | null>(null);
  /**
   * The owner has gone — Stage 7.
   *
   * Read from two places that answer at different times. `/membership` is
   * right on open and after a reload; the document's `room` map is what
   * arrives while somebody is sitting in the editor, which is the case this
   * exists for. Neither alone covers both.
   */
  let collabOwnerLeft = $state(false);
  /** A room kept only as a place to read media from, after leaving it. */
  let mediaFrom = $state<string | null>(null);
  /**
   * Where this draft's images are read from, which outlives being in the room.
   *
   * A blob is not readable from a repo until a record references it ([A6]), so
   * a copy taken out of a room cannot show its own pictures from the account
   * it was lifted into — not until it is published. Until then the room is the
   * only place they can be seen.
   */
  const mediaRoom = $derived(collabId ?? mediaFrom);
  let _unwatchRoom: (() => void) | null = null;

  /**
   * Follow the room's own state in the document.
   *
   * Its own map, written by the server: nothing in TimelineDoc reads it, so it
   * rides along with the sync already happening and costs no second channel.
   */
  function watchRoomState(room: string) {
    _unwatchRoom?.();
    let lastRoster: number | null = null;
    const map = tldoc.doc.getMap('room');
    // Only this room's word about itself. A document outlives its room — a
    // copy taken out of one and promoted starts a new room carrying the old
    // one's state — so an unstamped or differently stamped value is about
    // somewhere else and says nothing here.
    const read = () => {
      // The stamp check lives in readRoomState, with the tests for it.
      const facts = readRoomState(map, room, getCurrentDid());
      collabOwnerLeft = facts.ownerLeft;
      // [P41]: the owner can promote or demote somebody sitting in the editor,
      // and this is how they hear about it without reconnecting or asking.
      // A null role is not "no role" — it means nothing has changed it since
      // the membership reply that opened the draft, which still stands.
      if (facts.role) collabCanWrite = facts.role === 'write';
      // The list moved, so whatever the Collaborate sheet shows is old. A role
      // key only reaches the person it is about; this reaches everyone, and
      // covers the removal that writes no role at all. The first read only
      // records where the counter stands — the membership reply that opened
      // this draft is already as fresh as a refetch would be.
      if (facts.roster !== null && facts.roster !== lastRoster) {
        const first = lastRoster === null;
        lastRoster = facts.roster;
        if (!first) void loadMembership(room);
      }
    };
    read();
    map.observe(read);
    _unwatchRoom = () => map.unobserve(read);
  }

  /*
   * Keep the document's view of ownership in step with the server's.
   *
   * [P28]: the four record facts in `meta` are the owner's and would sync to
   * everyone. A solo draft is always owned, which is why the flag defaults to
   * true and only a shared draft ever turns it off.
   */
  $effect(() => {
    tldoc.ownsRecord = !collabId || collabIsOwner !== false;
  });

  /**
   * Keep a room somebody was invited to, so the link is needed only once.
   *
   * Without this a collaborator holds nothing: the session keeps no local
   * copy, so the home screen has no row for it and losing the invitation
   * means losing the way back in.
   *
   * Persisting is safe here and would not have been a moment earlier. [P13]
   * forbids *attaching* a document this browser built independently — same
   * slides under different internal keys, merging to doubles. What is stored
   * now descends from the room, so reopening it merges the way the owner's own
   * promoted draft does. The order is the whole of it: connect empty, take the
   * room's copy, then keep that.
   */
  async function keepJoinedRoom(room: string) {
    if (listDrafts().some((d) => d.collabId === room)) {
      const existing = listDrafts().find((d) => d.collabId === room)!;
      docId = existing.id;
      sessionStorage.setItem(CURRENT_DOC_KEY, existing.id);
      await attach(existing.id);
      drafts = listDrafts();
      return;
    }
    const id = newDocId();
    docId = id;
    sessionStorage.setItem(CURRENT_DOC_KEY, id);
    await attach(id);
    noteDraft({ id, title: tldoc.title, collabId: room });
    drafts = listDrafts();
  }

  /**
   * The membership request now in flight, so other work can wait for it.
   *
   * Loading membership deliberately does not block the editor opening, which
   * means anything that *reads* `collabIsOwner` has to wait for it or it reads
   * a null that means "not asked yet" and is easy to mistake for an answer.
   */
  let membershipReady: Promise<void> | null = null;

  /**
   * Which run of the collaboration state this is.
   *
   * Bumped wherever that state is torn down and rebuilt — opening a draft,
   * joining a room, leaving one. A reset is synchronous and complete, but it
   * cannot reach a request already in flight: that request resolves afterwards
   * and its continuation is holding values from before the reset while reading
   * shared state from after it. Comparing the counter is how a continuation
   * asks whether the world it was written for still exists.
   *
   * It is a counter rather than a comparison against `collabId` because
   * leaving a room and coming back to it is a real sequence, and the id would
   * compare equal across a teardown that invalidated everything else.
   */
  let collabGeneration = 0;

  /** Start the load if nobody has, and hand back something to wait on. */
  function ensureMembership(id: string): Promise<void> {
    if (!membershipReady) membershipReady = loadMembership(id);
    return membershipReady;
  }

  /** Learn where we stand, so the app stops offering what the server refuses. */
  async function loadMembership(id: string) {
    const gen = collabGeneration;
    // The draft this answer gets filed against, read now rather than whenever
    // the request happens to return. `docId` is live: by then it can be a
    // different draft, and writing this room's id onto it would send that
    // draft to the wrong room every time it was opened afterwards.
    const forDoc = docId;
    try {
      const m = await fetchMembership(id);
      if (gen !== collabGeneration) return;
      collaborators = m.collaborators;
      collabOwner = m.owner;
      collabIsOwner = m.can.publish;
      // Kept, not discarded: until [P40] this was thrown away, so the editor
      // could not tell a reader from a writer and a read-only collaborator
      // typed into a room that dropped every update without a word.
      collabCanWrite = m.can.write;
      // Or-ed, never assigned: the document may already have told us, and a
      // membership reply that predates the departure must not take it back.
      if (m.ownerLeft) collabOwnerLeft = true;
      // Name the owner on the home row rather than "another account". That
      // was a gap, not a precaution: nothing knew whose it was until the room
      // could be asked.
      if (!m.can.publish && forDoc) {
        // The DID first and unconditionally: it is what makes the row say
        // "somebody else's" at all, and it is already in hand. The handle is
        // a second request that can fail, and failing it should cost the
        // name, not the fact.
        noteDraft({ id: forDoc, title: tldoc.title, collabId: id, ownerDid: m.owner });
        drafts = listDrafts();
        const handle = await handleForDid(m.owner);
        // A second request, so a second chance to have been left behind.
        if (gen !== collabGeneration) return;
        if (handle) {
          noteDraft({ id: forDoc, title: tldoc.title, collabId: id, ownerHandle: handle, ownerDid: m.owner });
          drafts = listDrafts();
        }
      }
    } catch (cause) {
      // Leave it unknown rather than guessing generous: publishing stays off
      // until we have been told we may.
      if (gen !== collabGeneration) return;
      collabIsOwner = false;
      // Settled, even though nothing was learned. `collabCanWrite === null`
      // has to mean "no answer yet" and nothing else, because the editor
      // holds its chrome back while it is null ([P44]) — and a question that
      // is never answered would hold it back for good. Writing is the safe
      // guess: the room enforces the role on the connection ([P42]), so a
      // reader who gets the writer's chrome here is exactly where everybody
      // was before [P40], not somewhere new.
      collabCanWrite = true;
      // A 403 is the room's answer, not a failure to get one. Every other
      // failure stays quiet and keeps retrying, which is right for a dropped
      // connection and wrong for this.
      if (cause instanceof CollabRequestFailed && cause.status === 403) refuseRoom();
    }
  }

  /**
   * Stop pretending to be in a room we have been put out of.
   *
   * The socket is dropped rather than left retrying. y-websocket reconnects
   * for as long as it exists, so a refused session that keeps its provider is
   * one the owner can silently re-open by re-adding the person — and, worse,
   * anything typed into the empty editor meanwhile syncs in when they do.
   * Nothing is corrupted by that; Yjs merges it like any offline edit. But
   * neither party asked for it, and a refusal that quietly becomes an
   * invitation again is not a refusal.
   *
   * The room is forgotten too, so a reload does not silently rejoin. Coming
   * back is the invitation link's job, which is what it is for.
   */
  /**
   * A refusal handler tied to the session that asked for it.
   *
   * The close can arrive at any time, including after this draft has been
   * closed and another opened, and acting on it then would put a note about
   * somewhere else on screen.
   */
  function refusalFor(gen: number): (why: Refusal) => void {
    return (why) => { if (gen === collabGeneration) refuseRoom(why); };
  }

  /** Guarded the same way: a stale session must not narrate the live one. */
  function connectionFor(gen: number): (state: CollabConnection) => void {
    return (state) => {
      if (forcedCollabState()) return;
      if (gen === collabGeneration) collabConnection = state;
    };
  }

  function refuseRoom(why: Refusal = 'removed'): void {
    collabRefused = true;
    collabRefusal = why;
    collab?.destroy();
    collab = null;
    forgetCollabRoom();
  }

  /**
   * The link that gets an invited person into this room.
   *
   * The same `?collab=` the dev harness used, now doing the job it was always
   * going to do: inviting someone grants access without telling them, and
   * there is no notification channel by design (coauthoring.md §6.3), so the
   * author sends this however they already talk to the person.
   */
  const collabInviteUrl = $derived(
    collabId ? `${window.location.origin}${window.location.pathname}?collab=${collabId}` : null,
  );

  /** Set when the browser will not store drafts locally — see persistDoc. */
  let persistWarning = $state<string | null>(null);

  let drafts = $state<DraftSummary[]>([]);

  /**
   * Which slide the editor is on: an internal slide key, or `'title'`.
   *
   * Not a `unique_id`. That is an author-facing, editable field with no
   * uniqueness guarantee once two people can edit at once, so it cannot serve
   * as identity — see TimelineDoc.eventForKey.
   */
  let selectedId = $state<string | null>(null);
  let publishStatus = $state<string | null>(null);
  let publishTone = $state<'ok' | 'warn'>('ok');

  /**
   * The collision from Scripts 5 and 6, held until the author settles it.
   *
   * The editor stays behind the dialog rather than being replaced by it: what
   * is behind it is their own draft, which is useful context for the choice and
   * is not at risk from looking at it.
   */
  let conflict = $state<{
    analysis: ThreeWay;
    published: TLTimeline;
    publishedCid: string;
    publishedAt?: string;
    occasion: 'open' | 'publish';
  } | null>(null);

  /**
   * The quiet line from Scripts 3, 7 and 8, and from an automatic merge.
   *
   * Dismissible and not a prompt: each of these is something that happened, not
   * something to decide. But they are said rather than hidden — Script 8's rule
   * that the editor must never claim to be in sync when it has not checked cuts
   * both ways, so a change it made on the author's behalf is announced too.
   */
  let syncNote = $state<string | null>(null);
  /**
   * Whether that note is a report or an alarm.
   *
   * Only one thing raises it — the record a shared draft publishes to having
   * been deleted out from under its collaborators — and that is deliberately
   * the one note here that is neither dismissible nor the same calm blue as
   * "updated from another browser". Everything else leaves it alone, and
   * `checkPublished` puts it back at the start of every run, so the alarm
   * cannot outlive the condition that raised it.
   */
  let syncTone = $state<'info' | 'alarm'>('info');

  /** Set while the open draft is a fork: it holds no claim on a record ([P10]). */
  let forkOf = $state<DraftSummary['forkedFrom'] | null>(null);

  /**
   * The open pull-list, while a fork of the working document is being
   * reconciled ([P12]). `fork` is that document's content, read once and kept
   * so each pull can recompute the list without touching IndexedDB again —
   * the fork does not change while this is open; the working document does.
   */
  let pull = $state<{
    /** Which question the panel is asking — see ForkPullList's `mode`. */
    mode: 'fork' | 'incoming' | 'arrived';
    /** Set for a fork; null while reviewing what arrived, which has no second document. */
    forkId: string | null;
    base: TLTimeline | null;
    fork: TLTimeline | null;
    entries: PullEntry[];
    unmatchable: number;
  } | null>(null);

  /**
   * What a merge or fast-forward brought in, kept so it can be reviewed.
   *
   * Held from the moment it lands until the draft is closed or another check
   * replaces it: the note offers a review, and the review has to still have
   * the before-state when it is taken up a minute later. `reading` is a
   * fast-forward, where nothing local was at risk and the list is only worth
   * looking at.
   */
  let incoming = $state<{ entries: PullEntry[]; reading: boolean } | null>(null);

  /**
   * What each fork of the open timeline still has to offer.
   *
   * The draft index cannot answer this. It records that a fork exists, not
   * whether anything in it is still outstanding — and a fork that has been
   * worked through survives until someone deletes it. Counting drafts made
   * the editor insist there were edits to bring across when the pull-list,
   * once opened, had nothing in it. So each fork is read and compared, and
   * `outstanding` is what the banner speaks from.
   */
  let forkOffers = $state<{
    id: string;
    base: TLTimeline | null;
    fork: TLTimeline | null;
    outstanding: number;
  }[]>([]);
  /** Bumped after each undo or redo; the slide editor re-reads its fields when it moves. */


  const timelineTitle = $derived(tldoc.title);
  const titleEvent = $derived(tldoc.titleEvent);
  const events = $derived(tldoc.events);
  const settings = $derived(tldoc.settings);
  const atUri = $derived(tldoc.atUri);
  const pdsClean = $derived(tldoc.clean);

  // ── Draft ────────────────────────────────────────────────────────────────────


  /**
   * The slide the restore row can bring back. `stackItem` is the deletion's
   * entry in undo history, so the row can restore through undo when nothing has
   * happened since — see undoDelete.
   */
  let deletedItem = $state<{ event: TLEvent; isTitle: boolean; sortedIndex: number; stackItem: object | null } | null>(null);

  /**
   * A deleted draft, and where its row was, while undo is still on offer.
   * `entries` is the draft plus any unmerged drafts that went with it; the
   * first is the one the card names.
   */
  let deletedDrafts = $state<{ entries: DraftSummary[]; index: number } | null>(null);
  let deletedDraftsLeaving = $state(false);
  let _draftUndoTimer: ReturnType<typeof setTimeout> | null = null;
  /** Long enough to notice the row went and reach for the card. */
  const UNDO_WINDOW = 8000;
  let deletedItemLeaving = $state(false);
  let _undoTimer: ReturnType<typeof setTimeout> | null = null;

  // ── Derived ──────────────────────────────────────────────────────────────────

  const auth = $derived(getAuthState());

  /**
   * The handle to record alongside a draft's `atUri`, for the row that has
   * to say whose timeline it is.
   *
   * Only the signed-in account's own handle is known here without a lookup,
   * which is also the only case that needs recording: a draft only ever
   * gains an `atUri` from publishing or from opening a record in the account
   * signed in at the time.
   */
  function handleFor(uri: string | null | undefined): string | undefined {
    if (!uri || auth.status !== 'signed-in') return undefined;
    return uri.split('/')[2] === auth.session.sub ? auth.handle : undefined;
  }

  // The document already orders slides by date, so there is nothing left to sort.
  const sortedEvents = $derived(events);
  const timeline = $derived<TLTimeline>(tldoc.timeline);

  // Null when this field has no fragment — a slide whose prose could not be
  // represented without loss keeps plain HTML, and the editor edits that
  // instead. See ensureFragments.
  const headlineFragment = $derived(tldoc.fragmentFor(selectedId, HEADLINE_FIELD));
  const bodyFragment = $derived(tldoc.fragmentFor(selectedId, BODY_FIELD));

  const selectedEvent = $derived(tldoc.eventForKey(selectedId));

  const isEditingTitle = $derived(selectedId === 'title');

  /**
   * Publishing belongs to the owner alone — [P22], §4.2.
   *
   * A shared draft whose owner we are not takes this away entirely rather than
   * failing at the end: a collaborator's publish writes a record into *their*
   * repo and then stamps that record's URI into the shared document, so the
   * owner's own draft comes to believe it belongs to somebody else.
   */
  const canPublish = $derived(
    auth.status === 'signed-in' &&
      (events.length > 0 || !!titleEvent) &&
      (!collabId || collabIsOwner === true),
  );

  // ── Keeping the drafts list current ───────────────────────────────────────────
  //
  // The document persists itself — that is what y-indexeddb is for, and there is
  // no longer any "save the draft" step. What still needs writing is the *index*
  // the home screen lists from, which holds a title and a timestamp so drafts
  // can be shown without opening every one of them.

  let _indexTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * Update this draft's index entry, unless it has been deleted.
   *
   * `noteDraft` writes whatever it is given, which is right for the callers
   * that are creating a draft and wrong for the two that are only keeping an
   * existing one current. Those run on a timer and on the way out of the
   * editor, and both can land *after* the draft was deleted — putting the row
   * back, now carrying an `atUri` whose record is gone, so the list reports
   * "no longer in your account" about something the author deleted on purpose.
   *
   * Every caller that legitimately creates an entry does so before the editor
   * opens, so an open draft with nothing in the index is a deleted one.
   */
  function updateDraftEntry(summary: Parameters<typeof noteDraft>[0]): boolean {
    if (!listDrafts().some((d) => d.id === summary.id)) return false;
    noteDraft(summary);
    return true;
  }

  $effect(() => {
    if (view !== 'editor' || docId === null) return;
    const id = docId;
    const title = timelineTitle;
    const uri = atUri;
    const hasContent = !!titleEvent || events.length > 0;
    // Tracked, so marking clean on publish rewrites the index entry too.
    const clean = pdsClean;
    void settings;

    if (_indexTimer !== null) clearTimeout(_indexTimer);
    if (!hasContent) return;

    _indexTimer = setTimeout(() => {
      _indexTimer = null;
      updateDraftEntry({ id, title, atUri: uri ?? undefined, clean, baseCid: tldoc.baseCid ?? undefined, ownerHandle: handleFor(uri) });
      drafts = listDrafts();
    }, 600);

    return () => {
      if (_indexTimer !== null) { clearTimeout(_indexTimer); _indexTimer = null; }
    };
  });


  // Auto-sync title from title slide headline when user hasn't set one explicitly.
  // The equality check matters: this effect both reads the document and writes
  // back into it, and Y.Map.set emits an update even for an unchanged value.
  $effect(() => {
    if (tldoc.titleSetByUser) return;
    const fromHeadline = stripHtml(tldoc.titleEvent?.text?.headline);
    // Derived, so untracked: undoing the headline recomputes this, and a
    // tracked recomputation would clear the redo stack after every such undo.
    if (fromHeadline !== tldoc.title) tldoc.setTitle(fromHeadline, false, { derived: true });
  });

  // A selection can outlive its slide: undo removing a slide that was added, and
  // in Phase 2 a collaborator deleting one. Fall back to a slide that exists
  // rather than leaving the editor pointed at nothing.
  $effect(() => {
    if (view !== 'editor' || selectedId === null) return;
    if (tldoc.eventForKey(selectedId)) return;
    const remaining = tldoc.entries;
    selectedId = remaining[remaining.length - 1]?.key ?? (tldoc.titleEvent ? 'title' : null);
  });

  // ── Opening, closing and swapping drafts ──────────────────────────────────────

  /** Detach persistence and let the current document go. */
  async function closeDraft() {
    if (_indexTimer !== null) { clearTimeout(_indexTimer); _indexTimer = null; }
    // Whatever the last reconciliation said was about the draft being closed.
    syncNote = null;
    conflict = null;
    pull = null;
    incoming = null;
    forkOffers = [];
    if (provider) {
      await provider.destroy();
      provider = null;
    }
    if (collab) {
      collab.destroy();
      collab = null;
    }
    tldoc.destroy();
    docId = null;
    sessionStorage.removeItem(CURRENT_DOC_KEY);
  }

  /** Attach local persistence, tolerating a browser that will not store anything. */
  async function attach(id: string) {
    const result = await persistDoc(id, tldoc.doc);
    provider = result.provider;
    persistWarning = result.error;
  }

  /** Start a new draft holding `timeline`. */
  async function createDraft(
    timeline: TLTimeline,
    meta: { title?: string; titleSetByUser?: boolean; atUri?: string; baseCid?: string; createdAt?: string },
    opts: { clean?: boolean } = {},
  ) {
    await closeDraft();
    tldoc = new TimelineDoc();
    tldoc.load(timeline, meta, opts);

    const id = newDocId();
    docId = id;
    sessionStorage.setItem(CURRENT_DOC_KEY, id);
    await attach(id);
    noteDraft({ id, title: tldoc.title, atUri: meta.atUri, clean: tldoc.clean, baseCid: tldoc.baseCid ?? undefined, ownerHandle: handleFor(meta.atUri) });
    drafts = listDrafts();

    selectedId = tldoc.titleEvent ? 'title' : (tldoc.entries[0]?.key ?? null);
    forkOf = null;
    view = 'editor';
  }

  /**
   * Reopen a stored draft.
   *
   * The document is left empty and filled by the persistence provider, rather
   * than loaded and then attached: attaching merges, so seeding it first would
   * duplicate everything the store already holds.
   */
  async function openDraft(id: string) {
    await closeDraft();
    tldoc = new TimelineDoc();
    docId = id;
    sessionStorage.setItem(CURRENT_DOC_KEY, id);
    await attach(id);

    selectedId = tldoc.titleEvent ? 'title' : (tldoc.entries[0]?.key ?? null);
    const summary = listDrafts().find((d) => d.id === id);
    forkOf = summary?.forkedFrom ?? null;
    view = 'editor';

    /*
     * Rejoin a room this draft was already promoted into.
     *
     * Attaching the stored document is right here and would be wrong for a
     * browser arriving on an invite link ([P13]): this draft and the room
     * share a history, so Yjs merges them, where two documents built
     * independently from the same published record hold the same slides under
     * different internal keys and would merge to every slide twice.
     */
    collabId = summary?.collabId ?? null;
    mediaFrom = summary?.mediaFrom ?? null;
    collaborators = {};
    collabIsOwner = null;
    collabOwner = null;
    membershipReady = null;
    collabOwnerLeft = false;
    collabRefused = false;
    collabConnection = forcedCollabState() ?? 'connected';
    collabCanWrite = null;
    collabGeneration += 1;
    if (collabId) void ensureMembership(collabId);
    collabError = null;
    collabNeedsAuth = false;
    if (collabId) {
      watchRoomState(collabId);
      void attachCollab(tldoc.doc, collabId, refusalFor(collabGeneration), connectionFor(collabGeneration))
        .then((session) => (collab = session))
        .catch((cause) => {
          collabError = cause instanceof Error ? cause.message : String(cause);
          collabNeedsAuth = cause instanceof CollabUnavailable && cause.needsAuthorization;
        });
    }

    // A fork says what it is in a line that stays, not a dismissible note:
    // publishing is disabled here and will never be enabled, so the
    // explanation has to outlast a glance ([P10]). EditorView draws it.
    if (forkOf) return;

    // After the editor is up, not before: the comparison is two requests and
    // nothing about it should hold up opening a draft the author already has.
    void checkPublished('open');
    void assessForks();
  }

  /**
   * Take the work with you, when the timeline it belonged to has been deleted.
   *
   * Deleting a record is unpublishing, not revoking: the owner has a separate
   * lever for removing a collaborator and did not pull it. So this is allowed.
   * What it is not is a second claim on the same timeline — that record is
   * gone — which is why this makes a plain draft of this account's own rather
   * than anything that remembers the room.
   *
   * Detaching is what keeps [P28] out of it. A collaborator publishing while
   * still in the room would write their own `atUri` into shared meta, where
   * everyone else would read it as the room's. With the room dropped, nothing
   * downstream is a special case: the document is owned, the Publish button
   * is the ordinary one, and media resolves from this account's repo.
   *
   * The media does *not* cross here, which is the correction to the first
   * version of this: it lifted the bytes into this account's repo and the
   * images went blank, because a blob is not readable from a repo until a
   * record references it ([A6], and the header of `mediaUpload.svelte.ts`
   * says so about the owner's own uploads). Lifting early produces a copy
   * whose pictures nothing can show until it is published.
   *
   * So the copy keeps the room's address as a place to read from, and the
   * bytes move at publish, exactly as they do for the owner. Until then the
   * room is the only place those images exist in readable form — which is
   * also the reason [P34] keeps an ownerless room running.
   */
  async function forkDeletedTimeline() {
    if (!collabId || !docId) return;
    const room = collabId;
    const id = docId;

    collab?.destroy();
    collab = null;
    forgetCollabRoom();
    collabId = null;
    collaborators = {};
    collabIsOwner = null;
    collabOwner = null;
    collabError = null;
    collabNeedsAuth = false;
    membershipReady = null;
    collabGeneration += 1;

    // Owned now, so the record bookkeeping is writable; `setAtUri(null)` takes
    // `baseCid` and `createdAt` with it, since all three described a record in
    // another account's repo.
    tldoc.ownsRecord = true;
    tldoc.setAtUri(null);
    // The stamp makes stale state harmless; clearing it keeps the document
    // from carrying a claim about a room it is no longer in at all.
    tldoc.doc.getMap('room').clear();
    detachDraftFromRoom(id);
    mediaFrom = room;
    drafts = listDrafts();

    publishStatus = '';
    syncTone = 'info';
    syncNote = 'This is your own copy now, and nothing is published from it yet. Publishing puts it in your account, under your name.';
  }

  /**
   * Say that the owner has gone, as soon as anything knows it.
   *
   * An effect rather than a line in `checkPublished`, because the two cases
   * arrive differently: a deleted *record* is found by asking, and a departure
   * is pushed into the document while somebody is typing. Only the owner's
   * absence is worth saying — the owner themselves never sees this — and
   * `collabIsOwner === false` is the test, since null still means unknown.
   */
  let _sayingOwnerLeft = false;

  $effect(() => {
    if (collabOwnerLeft && collabIsOwner === false) {
      const whose = untrack(() => drafts.find((d) => d.id === docId)?.ownerHandle);
      syncNote = `${whose ? `“${whose}”` : 'The owner'} has deleted their copy and left this timeline. `
        + 'It stays in your list and you can keep editing it with anyone else here. '
        + 'To publish it, make it your own copy.';
      syncTone = 'alarm';
      _sayingOwnerLeft = true;
      return;
    }
    // Withdrawn, which happens when the owner turns out to be here after all
    // — an undone deletion, or a client that announced and then came back.
    // Only this note is cleared, and only if this is what put it up.
    if (!untrack(() => _sayingOwnerLeft)) return;
    _sayingOwnerLeft = false;
    syncNote = null;
    syncTone = 'info';
  });

  // ── Reconciling with the published record ─────────────────────────────────────

  /**
   * Compare the open draft with the record it publishes over, and act.
   *
   * Runs on open and on a refused publish, and nowhere else: checking in the
   * background while a draft is open is useful and possible, but polling is its
   * own decision (docs/phase1-sync-conflicts.md, *Deliberately not decided
   * here*).
   *
   * Returns whether the author is now being asked something, so a publish that
   * triggered this can stop rather than reporting its own failure over the top
   * of the question.
   */
  async function checkPublished(occasion: 'open' | 'publish'): Promise<'clear' | 'asked'> {
    // A departure outranks anything this function has to report, and is the
    // one note it does not own: clearing the tone here would wipe it.
    if (!collabOwnerLeft) syncTone = 'info';
    const uri = tldoc.atUri;
    if (!uri) return 'clear';

    // Script 8. No claim either way — the editor must not show "in sync" when
    // it has not checked, and must not invent a conflict either.
    if (auth.status !== 'signed-in') {
      syncNote = 'Signed out, so this could not be checked against the version in your account.';
      return 'clear';
    }

    // Before asking this account about it at all: a draft can belong to
    // another account, because one browser can hold work for more than one
    // identity. Nothing in this account's repo is evidence about that record,
    // and the Script 7 message below would be two wrong statements — that it
    // left an account it was never in, and that publishing would put it back,
    // when publishing offers to make a *new* timeline here instead.
    // A shared draft this account does not own is not this account's to
    // reconcile. The message below would be advice for a different situation —
    // sign in as them, or publish a copy — when the right answer is that the
    // owner publishes and the collaborator does not.
    if (collabId) {
      // Waiting, rather than reading the flag as it stands. The load is
      // started beside the editor and does not hold it up, so on open this
      // ran first and saw null — which means "not asked yet", not "we own
      // it" — fell through to the ownership message below, and told a
      // collaborator to sign in as somebody else or publish a copy they have
      // no button for. Reloading reset the flag and lost the same race, which
      // is what made it look like a settled verdict rather than a timing bug.
      const gen = collabGeneration;
      await ensureMembership(collabId);
      // The draft can be closed or swapped while that request is out, and a
      // verdict written then would be about a draft nobody is looking at.
      if (gen !== collabGeneration) return 'clear';
      if (collabIsOwner === false) {
        // Already said, and better: the room told us why, not just that the
        // record is missing.
        if (collabOwnerLeft) return 'clear';
        // Deleting the published record does not touch the room, so nothing
        // tells a collaborator it happened: their draft stays editable, their
        // room stays live, and the owner's own "no longer in your account"
        // check cannot fire here, because it is computed from *this* account's
        // records and this record was never in them. Asking the repo directly
        // is the only way a collaborator finds out.
        const still = await recordExists(uri);
        if (gen !== collabGeneration) return 'clear';
        if (still === false) {
          const whose = drafts.find((d) => d.id === docId)?.ownerHandle;
          // Not "you have lost it": the room is untouched and so is this copy.
          // What is gone is the published timeline and every link to it, which
          // is the part nobody else is in a position to tell them.
          syncNote = `${whose ? `“${whose}”` : 'The owner'} deleted this timeline. It is no longer published, and its embeds and share links have stopped working. Your copy here is untouched — you can keep editing, and everyone still in the room sees it — but there is nothing to publish it back to.`;
          syncTone = 'alarm';
        }
        return 'clear';
      }
    }

    const owner = ownerOf(uri);
    if (owner && owner !== auth.session.sub) {
      // The handle is on the index entry, not in the document: it is about
      // the record this draft publishes to, not about its contents.
      const whose = drafts.find((d) => d.id === docId)?.ownerHandle;
      syncNote = `This timeline belongs to ${whose ? `“${whose}”` : 'another account'}, not to the account you are signed in as. `
        + 'Sign in as that account to publish changes to it, or publish this as a new timeline here.';
      return 'clear';
    }

    // One cheap request first: the list carries each record's CID, so the
    // common case — nothing changed — costs no content fetch at all.
    const listed = await listTimelines();
    const row = listed.find((r) => r.uri === uri);

    // Script 7. The record is gone; the draft stays and says so. Nothing is
    // deleted, and publishing will write it back.
    if (!row) {
      syncNote = 'This timeline is no longer in your account. Publishing will put it back.';
      return 'clear';
    }
    if (row.cid === tldoc.baseCid) return 'clear';

    const fetched = await getTimeline(uri);
    if (!fetched) {
      syncNote = 'The version in your account could not be read, so this was not compared against it.';
      return 'clear';
    }
    // The same normalization the editor applies to anything it imports, so the
    // two sides are matched on ids assigned the same way. `assignSlideIds` is
    // deterministic from the headline, so a slide both copies already hold
    // keeps one id across both.
    assignSlideIds(fetched.timeline);
    // Learned once, here, rather than in each branch below: whichever way this
    // resolves, the draft points at this record, and republishing it should
    // keep the moment it was created rather than restamp it. The branches that
    // re-enter the editor carry it through `enterEditor` instead, because they
    // replace the document this would write to.
    if (fetched.createdAt) tldoc.setCreatedAt(fetched.createdAt);

    const outcome = reconcile({
      localClean: tldoc.clean,
      baseCid: tldoc.baseCid,
      publishedCid: row.cid,
      base: tldoc.publishedSnapshot,
      mine: tldoc.toTimeline(),
      published: fetched.timeline,
    });

    switch (outcome.kind) {
      case 'fast-forward': {
        // Script 3. Nothing local is at risk, so there is no decision to hand
        // over — but the content did change under them, so it is said, and
        // now it can be looked at.
        const before = tldoc.toTimeline();
        tldoc.adopt(outcome.published, outcome.published, row.cid);
        selectedId = tldoc.titleEvent ? 'title' : (tldoc.entries[0]?.key ?? null);
        const list = incomingList(before, tldoc.toTimeline());
        incoming = { entries: list.entries, reading: true };
        syncNote = `Updated to the version published from another browser. ${named(list.entries)}`;
        return 'clear';
      }
      case 'merged': {
        // [P9]. The two sides touched different things, so no field has two
        // values and there is nothing to choose between — but a change
        // arriving unseen and unundoable is its own surprise, so what landed
        // is named and can be put back a row at a time.
        const before = tldoc.toTimeline();
        tldoc.adopt(outcome.timeline, outcome.published, row.cid);
        selectedId = tldoc.titleEvent ? 'title' : (tldoc.entries[0]?.key ?? null);
        const list = incomingList(before, tldoc.toTimeline());
        incoming = { entries: list.entries, reading: false };
        syncNote = `${named(list.entries)} ${list.entries.length === 1 ? 'It is' : 'They are'} in this timeline now, alongside your own unpublished changes.`;
        return 'clear';
      }
      case 'conflict':
        conflict = {
          analysis: outcome.analysis,
          published: outcome.published ?? fetched.timeline,
          publishedCid: row.cid,
          ...(row.createdAt ? { publishedAt: row.createdAt } : {}),
          occasion,
        };
        return 'asked';
      default:
        return 'clear';
    }
  }

  /** *Keep mine*: the next publish overwrites the newer version knowingly. */
  function keepMine() {
    const c = conflict;
    if (!c) return;
    conflict = null;
    tldoc.rebase(c.published, c.publishedCid);
    syncNote = 'Keeping your version. Publishing will replace the one in your account.';
  }

  /** *Use the published version*: the local edits go. */
  function usePublished() {
    const c = conflict;
    if (!c) return;
    conflict = null;
    tldoc.adopt(c.published, c.published, c.publishedCid);
    selectedId = tldoc.titleEvent ? 'title' : (tldoc.entries[0]?.key ?? null);
    syncNote = 'Using the version from your account. Your unpublished changes are gone.';
  }

  /**
   * *Keep both*: this draft becomes a fork and the published version opens as
   * the working timeline.
   *
   * The draft that already exists becomes the fork, rather than the fork being
   * written as a new one. It is already persisted, it already holds the local
   * edits and their whole Yjs history, and the working document is the one with
   * the `atUri` — which is what the published version becomes. Inverting it
   * would mean building a second document by hand and hoping it reached storage
   * before being closed.
   */
  async function keepBoth(reconcile: boolean) {
    const c = conflict;
    if (!c) return;
    conflict = null;
    const forkId = docId;
    const uri = tldoc.atUri;
    const baseCid = tldoc.baseCid;
    const snapshot = tldoc.publishedSnapshot;

    if (forkId && uri && baseCid) {
      // No longer a claim on the record: [P4]'s one-draft-per-record invariant
      // must keep finding exactly one draft for this uri, and that is about to
      // be the new one.
      tldoc.setAtUri(null);
      noteDraft({
        id: forkId,
        title: tldoc.title,
        clean: false,
        forkedFrom: { atUri: uri, baseCid, baseSnapshot: JSON.stringify(snapshot ?? null) },
      });
    }

    const tl = c.published;
    await enterEditor({
      title: tldoc.title,
      titleSetByUser: tldoc.titleSetByUser,
      titleEvent: tl.title ?? null,
      events: tl.events,
      atUri: uri ?? undefined,
      baseCid: c.publishedCid,
      createdAt: c.publishedAt,
      clean: true,
      settings: tl.settings,
    });
    // Straight into the pull-list when that is what was asked for. The fork is
    // already in `drafts` by now — `createDraft` relists them — so the same
    // lookup the editor's note uses finds it.
    await assessForks();
    if (reconcile) {
      await reviewFork();
      return;
    }
    // Said outright when this came from a refused publish, and said so that
    // it explains the tick rather than arguing with it: "Published ✓"
    // reappears in the subnav the moment this document adopts the record,
    // truthfully, because the document now *is* the record. Read straight
    // after pressing Publish, that looks like a receipt for the publish that
    // was just turned down — so the note names what the tick is about (this
    // timeline) and what it is not (anything of yours).
    syncNote = c.occasion === 'publish'
      ? 'Nothing of yours was published. You are now looking at the published version; your edits are kept as an unmerged draft, listed on the home screen under this timeline.'
      : 'Your edits are kept as an unmerged draft, listed on the home screen under this timeline.';
  }

  /**
   * Headlines for the contested slides, so the dialog can name them rather
   * than count them.
   *
   * Read from the published version: a contested slide exists on both sides
   * by definition, and the published one is the copy the dialog already
   * holds. The headline may itself be what differs, in which case naming the
   * slide by one side's version is still better than "the same 2 slides" —
   * and the panel behind *Keep both* shows both.
   */
  function contestedNames(c: { analysis: ThreeWay; published: TLTimeline }): Record<string, string> {
    const out: Record<string, string> = {};
    const byId = new Map((c.published.events ?? []).map((ev) => [ev.unique_id, ev]));
    for (const collision of c.analysis.collisions) {
      const headline = byId.get(collision.id)?.text?.headline;
      const plain = (headline ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
      if (plain) out[collision.id] = plain;
    }
    return out;
  }

  function dismissConflict() {
    conflict = null;
    syncNote = 'Left as it is. Publishing will be refused until this is settled.';
  }

  // ── What arrived ─────────────────────────────────────────────────────────────

  /**
   * The changes by name, for the note.
   *
   * "Merged 3 changes" tells someone that something happened to their
   * document and nothing about what — and the analysis that could have said
   * was computed and thrown away. Three names is the most a subnav line can
   * carry; past that it says how many more.
   */
  function named(entries: PullEntry[]): string {
    if (!entries.length) return 'Nothing changed that this timeline did not already have.';
    const names = entries.slice(0, 3).map((e) => e.label);
    const rest = entries.length - names.length;
    const list = names.length === 1
      ? names[0]
      : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
    const tail = rest ? `${list}, and ${rest} more` : list;
    return `${entries.length === 1 ? 'One change' : `${entries.length} changes`} published from another browser: ${tail}.`;
  }

  function reviewIncoming() {
    const list = incoming;
    if (!list) return;
    pull = {
      mode: list.reading ? 'arrived' : 'incoming',
      forkId: null,
      base: null,
      fork: null,
      entries: list.entries,
      unmatchable: 0,
    };
  }

  /** Put one incoming change back the way it was — an ordinary, undoable edit. */
  function putBack(entry: PullEntry) {
    applyPull(tldoc, entry);
    recomputeIncoming();
  }

  function putBackField(entry: PullEntry, key: string) {
    applyPullField(tldoc, entry, key);
    recomputeIncoming();
  }

  /**
   * Drop the rows that now match what they are offering.
   *
   * The same rule as the fork list — a row is gone once the document holds
   * its version — so putting a change back removes its row, and undoing that
   * brings the row back.
   */
  function recomputeIncoming() {
    if (!incoming) return;
    const working = tldoc.toTimeline();
    const entries = incoming.entries.filter((e) => outstanding(e, working));
    incoming = { ...incoming, entries };
    if (pull && pull.mode !== 'fork') pull = { ...pull, entries };
  }

  // ── Reconciling a fork ───────────────────────────────────────────────────────

  /**
   * Forks of the timeline that is open, which is what gives the editor
   * something to offer.
   *
   * A fork names the record it came from and holds no `atUri` of its own, so
   * this is the reverse of the lookup the home screen does to nest them.
   */
  const forksOfOpen = $derived(
    atUri && !forkOf ? drafts.filter((d) => d.forkedFrom?.atUri === atUri) : [],
  );

  /**
   * Read every fork of the open timeline and work out what it still has.
   *
   * Runs when a timeline is opened and after anything that could change the
   * answer, not continuously: the comparison is against the working document,
   * which moves on every keystroke, and a banner that flickered as you typed
   * would be worse than one that is a moment stale. A fork that cannot be
   * read, or was kept without its ancestor, counts as outstanding — the panel
   * is where that gets explained, and silence would hide the copy entirely.
   */
  async function assessForks() {
    const summaries = forksOfOpen;
    const working = tldoc.toTimeline();
    const offers = await Promise.all(
      summaries.map(async (summary) => {
        const base = summary.forkedFrom
          ? (JSON.parse(summary.forkedFrom.baseSnapshot) as TLTimeline | null)
          : null;
        const fork = await readDraftTimeline(summary.id);
        return {
          id: summary.id,
          base,
          fork,
          outstanding: base && fork ? pullList(base, fork, working).entries.length : 1,
        };
      }),
    );
    // Opening another draft while these reads were in flight would otherwise
    // leave the new timeline wearing the old one's forks.
    if (summaries !== forksOfOpen) return;
    forkOffers = offers;
  }

  /**
   * The timeline a fork came from, when this browser still has it.
   *
   * Without it there is nowhere to reconcile into: the record may exist in
   * the account, but the pull-list works against an open working document.
   */
  const forkParent = $derived.by(() => {
    const uri = forkOf?.atUri;
    if (!uri) return null;
    return drafts.find((d) => d.atUri === uri && !d.forkedFrom) ?? null;
  });

  /**
   * From inside a fork, go to the timeline it belongs to and open the
   * pull-list there.
   *
   * A fork could previously be opened and read but offered no way onward,
   * which left the reconciliation to be found by going back to the home
   * screen and guessing which row started it.
   */
  async function resolveFork() {
    const parent = forkParent;
    if (!parent) {
      syncNote = 'The timeline these edits came from is not in this browser, so there is nothing to sort them into. Open it from your account first.';
      return;
    }
    await openDraft(parent.id);
    await assessForks();
    await reviewFork();
  }

  /** Forks with something left to give, which is what the editor's line speaks for. */
  const forksOutstanding = $derived(forkOffers.filter((o) => o.outstanding > 0));
  /** Forks already worked through: nothing to bring across, only to delete. */
  const forksSettled = $derived(forkOffers.filter((o) => o.outstanding === 0));

  /**
   * Open the pull-list for a fork.
   *
   * More than one fork of a timeline is possible — *Keep both* twice — and
   * rare. They are reconciled one at a time, oldest first, because each pull
   * changes the working document and so changes what the next fork still has
   * to offer.
   */
  async function reviewFork() {
    const offer = forksOutstanding[0] ?? forkOffers[0];
    if (!offer) return;
    // Without the ancestor there is nothing to attribute changes to, and the
    // panel would be a two-way diff that cannot tell the author's own work
    // from the record's. Forks have carried it since they existed ([P11]).
    if (!offer.base) {
      syncNote = 'That draft was kept without the version it came from, so its edits cannot be told apart from this timeline\'s own. Open it and copy what you need across.';
      return;
    }
    if (!offer.fork) {
      syncNote = 'That draft could not be read from this browser\'s storage.';
      return;
    }
    pull = {
      mode: 'fork',
      forkId: offer.id,
      base: offer.base,
      fork: offer.fork,
      ...pullList(offer.base, offer.fork, tldoc.toTimeline()),
    };
  }

  /** Recompute from the fork already in hand — the working document moved, not it. */
  function recomputePull() {
    if (!pull?.fork || !pull.base) return;
    pull = { ...pull, ...pullList(pull.base, pull.fork, tldoc.toTimeline()) };
  }

  function bringOver(entry: PullEntry) {
    applyPull(tldoc, entry);
    recomputePull();
    void assessForks();
  }

  /**
   * Settle a row by keeping what this timeline has.
   *
   * The decision lives in the fork's recorded ancestor, which is why it has
   * to be written back to the draft index: it must survive a reload, and the
   * list itself remembers nothing. See `declinePull`.
   */
  function keepHere(entry: PullEntry) {
    const current = pull;
    if (!current?.fork || !current.base || !current.forkId) return;
    const base = declinePull(current.base, current.fork, entry);
    const summary = drafts.find((d) => d.id === current.forkId);
    if (!summary?.forkedFrom) return;
    noteDraft({
      ...summary,
      forkedFrom: { ...summary.forkedFrom, baseSnapshot: JSON.stringify(base) },
    });
    drafts = listDrafts();
    pull = { ...current, base, ...pullList(base, current.fork, tldoc.toTimeline()) };
    void assessForks();
  }

  /** One field of a row ([P6]) — the same transaction, assembled from both sides. */
  function bringField(entry: PullEntry, key: string) {
    applyPullField(tldoc, entry, key);
    recomputePull();
    void assessForks();
  }

  /**
   * The other half of that line: settle it the published way.
   *
   * `keepHere` for one field. Recorded in the ancestor the same way, so it
   * stays settled, and like `keepHere` it is not a document edit — Cmd-Z does
   * not bring the line back.
   */
  function keepPublishedField(entry: PullEntry, key: string) {
    const current = pull;
    if (!current?.fork || !current.base || !current.forkId) return;
    const base = declinePullField(current.base, current.fork, entry, key);
    const summary = drafts.find((d) => d.id === current.forkId);
    if (!summary?.forkedFrom) return;
    noteDraft({
      ...summary,
      forkedFrom: { ...summary.forkedFrom, baseSnapshot: JSON.stringify(base) },
    });
    drafts = listDrafts();
    pull = { ...current, base, ...pullList(base, current.fork, tldoc.toTimeline()) };
    void assessForks();
  }

  async function forgetFork() {
    const id = pull?.forkId;
    pull = null;
    if (!id) return;
    await forgetDraft(id);
    drafts = listDrafts();
    await assessForks();
    syncNote = 'The draft is deleted. Everything outstanding in it was settled first.';
  }

  /**
   * Delete the copies that have nothing left to give, from the editor's line.
   *
   * The pull-list offers this too, but reaching it means opening a panel that
   * would be empty — the one case where the panel has nothing to say that the
   * line has not said already.
   */
  async function forgetSettledForks() {
    const ids = forksSettled.map((o) => o.id);
    if (!ids.length) return;
    for (const id of ids) await forgetDraft(id);
    drafts = listDrafts();
    await assessForks();
    syncNote = ids.length === 1
      ? 'The draft is deleted. Nothing in it was outstanding.'
      : 'Those drafts are deleted. Nothing in them was outstanding.';
  }

  async function openFork() {
    const id = pull?.forkId;
    pull = null;
    if (id) await openDraft(id);
  }

  // ── Init ─────────────────────────────────────────────────────────────────────

  onMount(() => {
    void (async () => {
      // Any draft left in the old single-slot key becomes a draft in the new
      // store. It throws only when the browser cannot store anything, in which
      // case the legacy key is deliberately left where it is.
      try {
        await migrateLegacyDraft();
      } catch (cause) {
        persistWarning = cause instanceof Error ? cause.message : String(cause);
      }
      drafts = listDrafts();

      // Documents whose deletion the last session did not outlive. Nothing in
      // the list can reach them; this is the storage they were still holding.
      void sweepPendingDeletions();

      // Stage 0/1 only: `?collab=<room>` joins a shared document instead of
      // opening a local draft, and takes nothing from the drafts store. See
      // lib/collabSession.ts for why it must start from an empty document.
      //
      // Auth is awaited first, not raced: since Stage 1 the server requires a
      // service auth token, and minting one needs a signed-in session. The
      // ordinary startup path below deliberately does not wait — only this one
      // has a hard dependency on identity.
      const room = collabRoom();
      if (room) {
        // Caught, because `view` is `opening` until this resolves and a
        // rejection here would leave a blank page with nothing to click.
        // Whatever went wrong, the state below is read as signed-out and the
        // invitation screen is what a signed-out visitor should see anyway.
        try {
          await initAuth();
        } catch {
          /* fall through to the signed-in check */
        }
        // Somebody following an invitation without a session gets told what
        // this is, not an editor. A collaboration session keeps nothing
        // locally and cannot reach the server without an identity, so an
        // editor here is one whose every keystroke is discarded.
        if (getAuthState().status !== 'signed-in') {
          view = 'collab-invite';
          return;
        }
        view = 'editor';
        collabId = room;
        collabIsOwner = null;
        collabOwner = null;
        membershipReady = null;
        collabOwnerLeft = false;
        collabRefused = false;
        collabConnection = forcedCollabState() ?? 'connected';
        collabCanWrite = null;
        collabGeneration += 1;
        try {
          watchRoomState(room);
          collab = await attachCollab(tldoc.doc, room, refusalFor(collabGeneration), connectionFor(collabGeneration));
          await keepJoinedRoom(room);
        } catch (cause) {
          collabError = cause instanceof Error ? cause.message : String(cause);
          collabNeedsAuth = cause instanceof CollabUnavailable && cause.needsAuthorization;
        }
        // After `keepJoinedRoom`, not before it: this is the one path that has
        // no draft open yet, and `loadMembership` records the owner's handle
        // against the draft that asked for it. Started any earlier, there is
        // no draft to record it against, and the home row says "another
        // account" about somebody whose handle we had and threw away.
        void ensureMembership(room);
        return;
      }

      // Returning from an OAuth redirect, reopen whatever was being edited.
      if (_startInEditor && _restoreDocId) await openDraft(_restoreDocId);

      // Dev only: the notes the picker pins are editor chrome, so landing on
      // the home screen and making the reader click through is friction with
      // no purpose. An empty draft is enough to read a note against, and
      // `goHome` forgets an empty draft rather than listing it.
      if (devStates && view !== 'editor') await enterEditor();
    })();

    if (!collabRoom()) void initAuth();
  });

  // ── Navigation ────────────────────────────────────────────────────────────────

  function uid(): string {
    return 'e' + Math.random().toString(36).slice(2, 9);
  }

  async function enterEditor(opts: { title?: string; titleSetByUser?: boolean; titleEvent?: TLEvent | null; events?: TLEvent[]; atUri?: string; baseCid?: string; createdAt?: string; clean?: boolean; settings?: TLSettings } = {}) {
    await createDraft(
      {
        ...(opts.titleEvent ? { title: opts.titleEvent } : {}),
        events: opts.events ?? [],
        settings: opts.settings ?? { ...DEFAULT_SETTINGS },
      },
      { title: opts.title, titleSetByUser: opts.titleSetByUser ?? false, atUri: opts.atUri, baseCid: opts.baseCid, createdAt: opts.createdAt },
      { clean: opts.clean ?? true },
    );
  }

  async function goHome() {
    dismissDeletedItem();

    // An empty draft is not worth listing; anything with content stays, because
    // the document has already persisted itself and this is where it lives.
    const id = docId;
    const empty = !titleEvent && events.length === 0;
    if (id !== null && !empty) updateDraftEntry({ id, title: timelineTitle, atUri: atUri ?? undefined, clean: pdsClean });

    await closeDraft();
    if (id !== null && empty) await forgetDraft(id);

    drafts = listDrafts();
    // Leaving means leaving: the room is remembered across a sign-in redirect,
    // so without this a reload would drop the author back into a session they
    // just walked out of.
    forgetCollabRoom();
    collabError = null;
    collabNeedsAuth = false;
    collabId = null;
    mediaFrom = null;
    collaborators = {};
    collabIsOwner = null;
    membershipReady = null;
    collabOwnerLeft = false;
    collabRefused = false;
    collabConnection = forcedCollabState() ?? 'connected';
    collabCanWrite = null;
    _unwatchRoom?.();
    _unwatchRoom = null;
    collabGeneration += 1;
    view = 'home';
  }

  /**
   * Re-run the authorization flow for the account already signed in.
   *
   * atproto cannot widen an existing session's scope, so the only way to gain
   * the `rpc:` permission is to authorize again — [P20]'s re-consent, as a
   * button rather than as advice. The room survives the redirect, so this
   * returns to the session it was clicked from.
   */
  async function handleReauthorize() {
    const auth = getAuthState();
    if (auth.status !== 'signed-in') return;
    await signIn(auth.handle, 'editor');
  }

  /**
   * Finish promoting: remember the room, and join it with the work already here.
   *
   * The promoter attaches its *existing* document rather than an empty one.
   * That is not a contradiction of [P13] — that rule is for a browser joining
   * a draft the server already holds, where loading both sides yields every
   * slide twice. Here the room is empty and this browser is the only copy, so
   * attaching is how the content gets there at all.
   */
  async function handlePromoted(id: string, owner: string) {
    collabId = id;
    collaborators = {};
    collabIsOwner = true; // we just claimed it
    // And so can write, which has to be said rather than waited for. Until
    // the role is known the editor holds the writer's chrome back ([P44]) —
    // right for somebody opening an invitation, wrong here, where the person
    // promoting the draft is the one who just created the room. Leaving it
    // null emptied their toolbar until membership answered.
    collabCanWrite = true;
    collabOwner = owner;
    // Promotion builds the collaboration state rather than tearing it down,
    // but it is still a new run of it, and the flag it sets by hand is one an
    // older request could otherwise land on top of. Every place that assigns
    // this state wholesale bumps, so the rule has no exceptions to remember.
    membershipReady = null;
    collabConnection = forcedCollabState() ?? 'connected';
    collabGeneration += 1;
    if (docId) noteDraft({ id: docId, title: timelineTitle, collabId: id, atUri: atUri ?? undefined, clean: pdsClean });
    drafts = listDrafts();
    try {
      collab = await attachCollab(tldoc.doc, id, refusalFor(collabGeneration), connectionFor(collabGeneration));
      collabError = null;
      collabNeedsAuth = false;
    } catch (cause) {
      collabError = cause instanceof Error ? cause.message : String(cause);
      collabNeedsAuth = cause instanceof CollabUnavailable && cause.needsAuthorization;
    }
    void owner;
  }

  /**
   * Stop sharing: the undo of promotion, as far as one is possible.
   *
   * The server call goes first and nothing local changes if it fails. The
   * opposite order would be worse than useless — an author told their draft
   * was no longer shared, with the room still standing and their collaborators
   * still in it, is worse off than one told it did not work.
   *
   * What survives is the timeline itself: it is in this browser, and
   * everything the room held has already been merged into it. What does not
   * survive is media nobody has published yet — anybody's, this account's
   * included, since in a shared draft every upload goes to the room — which
   * lives only there. The sheet says so before asking.
   */
  async function handleUnshare(): Promise<void> {
    const room = collabId;
    const id = docId;
    if (!room || !id) return;
    await unshare(room);

    collab?.destroy();
    collab = null;
    forgetCollabRoom();
    collabId = null;
    collaborators = {};
    collabIsOwner = null;
    collabOwner = null;
    collabOwnerLeft = false;
    collabCanWrite = null;
    collabError = null;
    collabNeedsAuth = false;
    membershipReady = null;
    collabConnection = forcedCollabState() ?? 'connected';
    // Every wholesale assignment of this state bumps, so a reply to the room
    // we just left cannot narrate the solo draft that replaced it.
    collabGeneration += 1;

    // The stamp the room wrote about itself. Left in place it would travel
    // with the document — into an export, into a fork — describing a room
    // that no longer exists.
    tldoc.doc.getMap('room').clear();
    stopSharingDraft(id);
    mediaFrom = null;
    drafts = listDrafts();

    syncTone = 'info';
    syncNote = 'This timeline is yours alone again. Nobody else can reach it, and the shared copy has been deleted from our servers.';
  }

  async function handleSignOut() {
    // No confirmation about losing work any more: drafts persist locally on
    // their own and are listed on the home screen, so signing out costs the
    // session and nothing else. atUri stays on the document, which is what
    // links a draft back to the record it should overwrite when published again.
    if (view === 'editor') await goHome();
    void signOut();
  }

  // ── Home actions ─────────────────────────────────────────────────────────────

  // Nothing here asks "this will discard your current draft, continue?" any
  // more. Drafts coexist now, so starting or importing one costs nothing.

  async function handleNew() {
    await enterEditor();
  }

  async function handleImport(tl: TLTimeline) {
    // Legacy files (and older published records) can arrive with missing or illegal
    // slide IDs; normalize before they reach the editor rather than flagging them.
    assignSlideIds(tl);
    const te = tl.title ?? null;
    await enterEditor({ titleEvent: te, events: tl.events, clean: false, settings: tl.settings });
  }

  async function handleOpenRecord(
    uri: string,
    result: { title?: string; cid?: string; createdAt?: string; timeline: TLTimeline },
    opts: { replaceDraftId?: string } = {},
  ) {
    // Asked for the published copy in place of a local draft: that draft has
    // to go, or the next line would find it and reopen the very edits the
    // reader just chose to drop.
    if (opts.replaceDraftId) {
      await forgetDraft(opts.replaceDraftId);
      drafts = listDrafts();
    }

    // Reopen this record's existing draft rather than starting another one.
    // Every draft carries the `atUri` it would publish over, so two drafts of
    // one record are two claims on the same thing: whichever is opened last
    // wins the next publish, silently. The home screen asks before it gets
    // here when the draft has unpublished edits; this is the backstop that
    // keeps the one-draft-per-record invariant whatever the caller does, and
    // reads from the store so it cannot act on a stale copy of the list.
    const existing = listDrafts().find((d) => d.atUri === uri);
    if (existing) {
      await openDraft(existing.id);
      return;
    }

    const tl = result.timeline;
    assignSlideIds(tl);
    const te = tl.title ?? null;
    // The record's CID travels with its content: this draft agrees with that
    // version of it, and nothing later can establish which version it was.
    await enterEditor({ title: result.title, titleSetByUser: !!result.title, titleEvent: te, events: tl.events, atUri: uri, baseCid: result.cid, createdAt: result.createdAt, clean: true, settings: tl.settings });
  }

  async function handleOpenDraft(id: string) {
    await openDraft(id);
  }

  /**
   * Delete a draft, and with it any unmerged draft of it.
   *
   * An unmerged draft only means something next to the timeline it came from:
   * merging it needs that timeline open as the working document. Left behind,
   * it became a row nothing could ever be merged into, warning about a
   * timeline "above" that was no longer there. So the delete takes it too,
   * and the undo card says so.
   *
   * No confirmation. A question before the fact asks someone to predict what
   * they are about to lose; an undo card after it shows them. It is the
   * pattern a deleted slide already uses, and it suits this one for the same
   * reason: deleting a draft of a published timeline costs unpublished edits
   * and nothing else, which is a recoverable amount of wrong.
   *
   * Deliberately not deferral. The deletion really happens — the entries go
   * now and the documents follow when the window closes — because a deferred
   * deletion that the tab outlives is a thing the author asked for that
   * silently never happened. Undo restores instead of cancelling, and
   * `sweepPendingDeletions` finishes anything a closed tab interrupted.
   */
  /**
   * How many other people lose a shared draft, asked while undo is still up.
   *
   * The published-timeline delete asks before the click, because it has a
   * confirmation to ask in. This path has none — only the undo card — so the
   * card is where it gets said. That is not second best: the card is already
   * the "are you sure" moment, it is already on screen, and it is the only one
   * of the two that can be taken back.
   */
  let deletedDraftShared = $state<DeletedShare>(null);

  function handleDeleteDraft(id: string, index: number) {
    // A second delete while a card is up commits the first rather than losing
    // track of it: one card, one offer.
    commitDeletedDrafts();
    deletedDraftShared = null;
    const entry = drafts.find((d) => d.id === id);
    const sharedRoom = entry?.collabId;
    if (sharedRoom) {
      // Said at once where the draft already knows whose it is, because the
      // card is only up for the length of the undo window and a warning that
      // arrives after the offer has gone was never a warning.
      const whose = entry?.ownerHandle ?? null;
      if (entry?.ownerDid) deletedDraftShared = { kind: 'guest', owner: whose };
      void membership(sharedRoom).then(
        (m) => {
          if (deletedDrafts?.entries[0]?.id !== id) return;
          deletedDraftShared = m.can.publish
            ? { kind: 'host', others: Object.keys(m.collaborators).length }
            // A guest whose owner has already gone is not rejoining a going
            // concern, and the editor has already told them so.
            : m.ownerLeft
              ? { kind: 'orphan' }
              : { kind: 'guest', owner: whose };
        },
        () => { if (deletedDrafts?.entries[0]?.id === id) deletedDraftShared = { kind: 'unknown' }; },
      );
    }
    // The deleted draft may still be what a reload would reopen, and reopening
    // it is how it comes back: the editor writes the index on the way out.
    // Undo restores the entry, not this, which is right — the card is on the
    // home screen, so that is where undoing leaves you.
    if (sessionStorage.getItem(CURRENT_DOC_KEY) === id) sessionStorage.removeItem(CURRENT_DOC_KEY);
    const entries = removeDraftEntries(id);
    if (!entries.length) return;
    drafts = listDrafts();
    // The row's own position, passed by the list that drew it — the card goes
    // where the row was, so nothing below it moves.
    deletedDrafts = { entries, index };
    deletedDraftsLeaving = false;
    _draftUndoTimer = setTimeout(() => {
      // Fades where it stands first, so the list does not jump while someone
      // is still looking at it.
      deletedDraftsLeaving = true;
      _draftUndoTimer = setTimeout(commitDeletedDrafts, 350);
    }, UNDO_WINDOW);
  }

  /** Let the deletion through: the documents go, and the card with them. */
  function commitDeletedDrafts() {
    if (_draftUndoTimer !== null) { clearTimeout(_draftUndoTimer); _draftUndoTimer = null; }
    const pending = deletedDrafts;
    deletedDrafts = null;
    deletedDraftsLeaving = false;
    if (!pending) return;
    // Here and not at the click. Both delete paths take the owner's local copy
    // with them and leave no way back in, so both are departures ([P33a]) —
    // but only once the undo window has closed. Telling the room at the click
    // announced a departure that had not happened, and undo put the draft back
    // for the owner while leaving everyone else looking at a timeline its
    // owner had supposedly abandoned.
    //
    // The server refuses this from anyone but the owner, so it can be sent
    // without asking first; the deletion has already happened, so nothing
    // waits on it or reports it.
    for (const entry of pending.entries) {
      if (entry.collabId) void leaveRoom(entry.collabId).catch(() => {});
    }
    void commitDraftDeletions(pending.entries);
  }

  /** Put the draft back, documents untouched because they were never dropped. */
  function undoDeleteDraft() {
    if (_draftUndoTimer !== null) { clearTimeout(_draftUndoTimer); _draftUndoTimer = null; }
    const pending = deletedDrafts;
    deletedDrafts = null;
    deletedDraftsLeaving = false;
    if (!pending) return;
    restoreDraftEntries(pending.entries);
    drafts = listDrafts();
  }

  // ── Editor actions ────────────────────────────────────────────────────────────

  function addEvent() {
    selectedId = tldoc.addEvent({ unique_id: uid() });
  }

  function addTitleSlide() {
    tldoc.setTitleSlide({ unique_id: 'title' });
    selectedId = 'title';
  }

  function updateEvent(updated: TLEvent) {
    // No special case for a rename any more: `unique_id` is an ordinary field
    // and a slide's identity does not move when it changes.
    if (selectedId !== null) tldoc.updateEvent(selectedId, updated);
  }

  function deleteEvent(key: string) {
    // A capture boundary either side makes the deletion a stack item of its own.
    // Without one, deleting within half a second of an edit merges into that
    // edit, and restoring the slide would revert the edit as well.
    tldoc.captureBoundary();
    if (key === 'title') {
      const event = titleEvent!;
      tldoc.removeTitleSlide();
      deletedItem = { event, isTitle: true, sortedIndex: -1, stackItem: tldoc.latestUndoItem() };
      selectedId = tldoc.entries[0]?.key ?? null;
    } else {
      const sortedIndex = tldoc.entries.findIndex(e => e.key === key);
      const event = tldoc.eventForKey(key)!;
      tldoc.removeEvent(key);
      deletedItem = { event, isTitle: false, sortedIndex, stackItem: tldoc.latestUndoItem() };
      if (selectedId === key) {
        const remaining = tldoc.entries;
        selectedId = remaining.length > 0 ? remaining[remaining.length - 1].key : null;
      }
    }
    tldoc.captureBoundary();
    deletedItemLeaving = false;
    if (_undoTimer !== null) clearTimeout(_undoTimer);
    _undoTimer = setTimeout(() => {
      deletedItemLeaving = true;
      _undoTimer = setTimeout(() => { deletedItem = null; deletedItemLeaving = false; _undoTimer = null; }, 350);
    }, 4650);
  }

  function updateSettings(patch: Partial<TLSettings>) {
    tldoc.patchSettings(patch);
  }

  /** Take down the restore row and stop its countdown. */
  function dismissDeletedItem() {
    if (_undoTimer !== null) { clearTimeout(_undoTimer); _undoTimer = null; }
    deletedItem = null;
    deletedItemLeaving = false;
  }

  function undoDelete() {
    if (!deletedItem) return;
    if (_undoTimer !== null) { clearTimeout(_undoTimer); _undoTimer = null; }
    deletedItemLeaving = false;
    const { event, isTitle, stackItem } = deletedItem;
    deletedItem = null;

    // Still the next thing undo would do? Then restore through undo itself: the
    // slide returns under its original key, gets revealed and flashed (D7), and
    // history stays truthful.
    if (stackItem && tldoc.isNextUndo(stackItem)) {
      requestHistory('undo');
      return;
    }

    // Otherwise other edits have happened since. Re-add the slide as a new one,
    // and drop the deletion from history — or Cmd-Z could later bring the
    // original back as well, leaving two copies.
    if (stackItem) tldoc.forgetUndoItem(stackItem);
    if (isTitle) {
      tldoc.setTitleSlide(event);
      selectedId = 'title';
    } else {
      selectedId = tldoc.addEvent(event);
    }
  }

  // Clear "Published ✓" as soon as the data is dirtied; errors auto-dismiss separately
  $effect(() => { if (!pdsClean) publishStatus = null; });

  /** A fork holds no claim on a record, so it cannot publish until that is settled ([P10]). */
  const canPublishHere = $derived(canPublish && !forkOf);

  function handleTitleChange(t: string) {
    tldoc.setTitle(t, t.trim() !== '');
  }

  async function handlePublish() {
    // A cached draft's atUri can point at a record owned by a different
    // account than the one currently signed in (e.g. sign out, then sign
    // back in as someone else and restore the draft). Reusing that rkey
    // wouldn't overwrite the original record — it would silently write a
    // new one under the current account — so ask instead of guessing.
    if (atUri && auth.status === 'signed-in') {
      const ownerDid = atUri.split('/')[2];
      if (ownerDid && ownerDid !== auth.session.sub) {
        const publishAsNew = window.confirm(
          'This timeline was published under a different account. Publish it as a new timeline in your current account?'
        );
        if (!publishAsNew) return;
        tldoc.setAtUri(null);
      }
    }

    // An unmerged draft is not part of what goes out, and the moment it is
    // easiest to believe otherwise is this one. It is said here rather than
    // afterwards because the point of saying it is the decision, not the
    // record of one — and only while something in that draft is still
    // outstanding, so a draft already worked through is silent.
    if (forksOutstanding.length) {
      const anyway = window.confirm(
        'This publishes the timeline as it stands. Your unmerged draft is not part of it, and stays where it is.\n\nPublish anyway?'
      );
      if (!anyway) return;
    }

    publishStatus = 'Publishing…';
    publishTone = 'ok';

    // Auto-generate a share-preview poster from the current title slide.
    // Best-effort: on any failure, keep whatever ogImage already existed
    // rather than losing it over a transient generation/upload error.
    let ogImage = settings.ogImage;
    // A reference that cannot be read is let go of here rather than carried
    // along. `publishTimeline` drops it from the record anyway, so keeping it
    // in the document would leave the draft and its own record permanently
    // disagreeing about the settings — which is how the broken reference
    // announced itself: as "and the settings" in every conflict dialog.
    if (ogImage && !extractCid(ogImage.blobRef?.ref)) ogImage = undefined;
    try {
      const poster = await generatePoster(timeline);
      if (poster) {
        ogImage = { blobRef: await uploadBlob(poster) };
      }
    } catch {
      // best-effort, see above
    }
    const timelineToPublish: TLTimeline = { ...timeline, settings: { ...settings, ogImage } };

    /*
     * Media a collaborator added lives on the collaboration server, and the
     * record about to be written names it. A PDS refuses a record referencing
     * a blob that account did not upload ([A6]), so without this the whole
     * publish fails with BlobNotFound rather than producing a broken image.
     *
     * Nothing is rewritten: both sides name media by the hash of its bytes
     * ([P12]), so the re-upload lands on the CID the record already carries.
     */
    if (mediaRoom) {
      try {
        await liftRoomMediaIntoRepo(timelineToPublish, mediaRoom);
      } catch (cause) {
        publishStatus = cause instanceof Error ? cause.message : String(cause);
        publishTone = 'warn';
        return;
      }
    }

    const result = await publishTimeline(
      timelineToPublish,
      { title: timelineTitle, createdAt: tldoc.createdAt ?? undefined },
      atUri ?? undefined,
      tldoc.baseCid ?? undefined,
    );
    if (result.ok) {
      tldoc.setAtUri(result.uri);
      // Before anything else that writes meta: setAtUri clears createdAt when
      // the URI is cleared, and the first publish is where the record's own
      // value comes into existence. Without recording it here, the next
      // publish in this session would mint a different one.
      tldoc.setCreatedAt(result.createdAt);
      // What went out, before recording that it did: the poster is generated
      // here and uploaded, so without this the document never learns which
      // share image its own record holds.
      tldoc.recordPublishedSettings({ ogImage });
      // The CID the PDS just minted, recorded with the snapshot it describes.
      tldoc.markClean(result.cid);
      publishStatus = 'Published ✓';
      // Whatever the last reconciliation had to say, publishing is the thing
      // it was asking for — "publish again to include your own" outlives its
      // usefulness the moment they do.
      syncNote = null;
    } else if (result.conflict) {
      // The write was refused, not failed: something published over this
      // record since this draft last agreed with it, and the PDS declined to
      // let that work be overwritten. Nothing here is lost — the draft is
      // untouched and still holds everything.
      //
      // Script 6. The same comparison as Script 5, which may merge the two
      // sides on its own; only a real collision reaches the author, and then
      // the dialog says what did not happen, so the status line does not
      // repeat it underneath.
      publishStatus = null;
      const asked = await checkPublished('publish');
      if (asked === 'clear' && !syncNote) {
        publishStatus = 'Not published: this timeline changed in your account since you last loaded it.';
        publishTone = 'warn';
      }
    } else {
      publishStatus = `Publish failed: ${result.error}`;
      publishTone = 'warn';
      setTimeout(() => { publishStatus = null; }, 4000);
    }
  }

  function slugify(text: string): string {
    return text
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
  }

  function handleExport() {
    const blob = new Blob([JSON.stringify(timeline, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const slug = slugify(timelineTitle) || 'timeline';
    const date = new Date().toISOString().split('T')[0];
    a.download = `${slug}-${date}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  // CSV can only carry plain URLs — swap any blobRef-backed media/background
  // for its durable PDS blob URL (not the local preview blob: URL some
  // in-progress uploads carry) so uploaded images survive the round trip.
  function resolveBlobRefsForExport(ev: TLEvent): TLEvent {
    const mediaCid = ev.media?.blobRef ? extractCid(ev.media.blobRef.ref) : '';
    const bgCid = ev.background?.blobRef ? extractCid(ev.background.blobRef.ref) : '';
    return {
      ...ev,
      ...(mediaCid ? { media: { ...ev.media, url: blobUrl(mediaCid) } } : {}),
      ...(bgCid ? { background: { ...ev.background, url: blobUrl(bgCid) } } : {}),
    };
  }

  function handleExportCSV() {
    const csvTimeline: TLTimeline = {
      ...(titleEvent ? { title: resolveBlobRefsForExport(titleEvent) } : {}),
      events: sortedEvents.map(resolveBlobRefsForExport),
    };
    const blob = new Blob([toTL3CSV(csvTimeline)], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const slug = slugify(timelineTitle) || 'timeline';
    const date = new Date().toISOString().split('T')[0];
    a.download = `${slug}-${date}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }
</script>

{#if view === 'opening'}
  <!-- Deliberately empty. See `view`. -->
{:else if view === 'collab-invite'}
  <CollabInviteView />
{:else if view === 'home'}
  <HomeView
    {drafts}
    {persistWarning}
    onopendraft={handleOpenDraft}
    ondeletedraft={handleDeleteDraft}
    {deletedDrafts}
    {deletedDraftsLeaving}
    {deletedDraftShared}
    onundodeletedraft={undoDeleteDraft}
    onforgetdraft={(id) => {
      // Same reason as handleDeleteDraft: a forgotten draft must not be what
      // the next reload reopens. This path is the published-timeline delete,
      // which takes the local copy with it and offers no undo.
      if (sessionStorage.getItem(CURRENT_DOC_KEY) === id) sessionStorage.removeItem(CURRENT_DOC_KEY);
      const room = drafts.find((d) => d.id === id)?.collabId;
      if (room) void leaveRoom(room).catch(() => {});
      void forgetDraftWithForks(id).then(() => { drafts = listDrafts(); });
    }}
    onnew={handleNew}
    onimport={handleImport}
    onopen={handleOpenRecord}
    onsignout={handleSignOut}
  />
{:else}
  <EditorView
    {collabError}
    {collabRefused}
    {collabRefusal}
    onunshare={handleUnshare}
    {collabConnection}
    onreconnect={() => collab?.retry()}
    {collabCanWrite}
    {collabNeedsAuth}
    onreauthorize={handleReauthorize}
    collabEnabled={collabAvailable()}
    {collabId}
    {collaborators}
    {mediaRoom}
    {collabOwner}
    {collabOwnerLeft}
    canInvite={collabIsOwner === true}
    {collabInviteUrl}
    onpromoted={handlePromoted}
    oncollaborators={(next) => (collaborators = next)}
    {timelineTitle}
    {titleEvent}
    entries={tldoc.entries}
    {selectedId}
    {selectedEvent}
    {isEditingTitle}
    {timeline}
    {atUri}
    {pdsClean}
    {publishStatus}
    {publishTone}
    onreviewincoming={incoming?.entries.length ? reviewIncoming : null}
    forkCount={forksOutstanding.length}
    settledForkCount={forksSettled.length}
    onreviewfork={reviewFork}
    onforgetsettledforks={forgetSettledForks}
    forkParentTitle={forkOf ? (forkParent?.title ?? null) : null}
    isFork={!!forkOf}
    onresolvefork={resolveFork}
    canPublish={canPublishHere}
    {syncNote}
    {syncTone}
    ondismissnote={syncTone === 'alarm' ? undefined : () => (syncNote = null)}
    onforkdeleted={syncTone === 'alarm' ? forkDeletedTimeline : undefined}
    {deletedItem}
    {deletedItemLeaving}
    {settings}
    {headlineFragment}
    {bodyFragment}
    onback={goHome}
    onsignout={handleSignOut}
    ontitlechange={handleTitleChange}
    onselect={(id) => (selectedId = id)}
    onadd={addEvent}
    onaddtitle={addTitleSlide}
    ondelete={deleteEvent}
    onupdate={updateEvent}
    onpublish={handlePublish}
    onexport={handleExport}
    onexportcsv={handleExportCSV}
    onundo={undoDelete}
    onsettingschange={updateSettings}
    onpeekhistory={(direction) => (direction === 'undo' ? tldoc.peekUndo() : tldoc.peekRedo())}
    onapplyhistory={(direction) => {
      const pendingDeletion = deletedItem?.stackItem ?? null;
      const changed = direction === 'undo' ? tldoc.undo() : tldoc.redo();
      if (!changed) return false;
      // A pull is an ordinary undoable edit, so undoing one puts the row back
      // on offer. Neither the open panel nor the subnav line watches the
      // document, so both are told here — without this, undo left the list
      // claiming a row had been dealt with.
      recomputePull();
      void assessForks();
      // Undo has just brought the slide back itself, so the restore row is
      // offering to do it again — and clicking it would leave a second copy.
      if (pendingDeletion && !tldoc.hasUndoItem(pendingDeletion)) dismissDeletedItem();
      return true;
    }}
    documentRevision={tldoc.foreignVersion}
  />
{/if}

{#if pull}
  <!--
    `loading` is about reading a fork out of its own database, which is the
    only mode that does it — an incoming list is computed from the document
    already open. Tested as `fork === null` alone, every incoming panel
    reported itself as still loading, because a null fork is that mode's
    normal state, and so showed nothing at all.
  -->
  <ForkPullList
    mode={pull.mode}
    entries={pull.entries}
    unmatchable={pull.unmatchable}
    loading={pull.mode === 'fork' && pull.fork === null}
    onbring={pull.mode === 'fork' ? bringOver : putBack}
    onbringfield={pull.mode === 'fork' ? bringField : putBackField}
    onkeephere={keepHere}
    onkeeppublishedfield={keepPublishedField}
    onforget={forgetFork}
    onopenfork={openFork}
    onclose={() => (pull = null)}
  />
{/if}

<!--
  Dev only: the connection notes, on demand.
  `?collabState` opens this; `?collabState=stalled` opens it pinned. While a
  state is pinned the real session's reports are ignored, so an attach that
  succeeds cannot wipe the thing being looked at. `import.meta.env.DEV` is a
  literal at build time, so none of this is in a deployed bundle.
-->
{#if import.meta.env.DEV && devStates}
  <aside class="devstates">
    <span class="devstates-title">Connection note</span>
    {#each DEV_STATES as state (state)}
      <button
        class="devstates-btn"
        class:devstates-on={pinnedCollab === state}
        onclick={() => pinCollab(state)}
      >{state}</button>
    {/each}
    <button
      class="devstates-btn"
      class:devstates-on={pinnedCollab === null}
      onclick={() => pinCollab(null)}
    >live</button>
  </aside>
{/if}

{#if conflict}
  <ConflictChoice
    analysis={conflict.analysis}
    occasion={conflict.occasion}
    publishedAt={conflict.publishedAt}
    names={contestedNames(conflict)}
    onkeepmine={keepMine}
    onusepublished={usePublished}
    onkeepboth={keepBoth}
    ondismiss={dismissConflict}
  />
{/if}

<style>
  /*
   * Flat selectors and explicit margins: Orangeline styles bare buttons, and
   * a dev tool that drifts with the theme is one more thing to wonder about.
   */
  .devstates {
    position: fixed;
    right: 0.75rem;
    bottom: 0.75rem;
    z-index: 9999;
    display: flex;
    align-items: center;
    gap: 0.25rem;
    padding: 0.35rem 0.5rem;
    border: 1px solid #cbd5e1;
    border-radius: 0.3rem;
    background: #ffffff;
    box-shadow: 0 1px 6px rgba(15, 23, 42, 0.18);
    font-size: 0.72rem;
  }

  .devstates-title {
    margin: 0 0.35rem 0 0;
    color: #64748b;
    text-transform: uppercase;
    letter-spacing: 0.05em;
  }

  .devstates-btn {
    margin: 0;
    padding: 0.2rem 0.45rem;
    border: 1px solid #cbd5e1;
    border-radius: 0.2rem;
    background: #f8fafc;
    color: #334155;
    font-size: 0.72rem;
    text-transform: none;
    text-shadow: none;
    cursor: pointer;
  }

  .devstates-on {
    border-color: #0f766e;
    background: #0f766e;
    color: #ffffff;
  }
</style>
