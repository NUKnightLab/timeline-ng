<script lang="ts">
  import type { TLEvent, TLTimeline, TLSettings } from '@knight-lab/timeline-ng-core';
  import CollaborationPanel from './CollaborationPanel.svelte';
  import type * as Y from 'yjs';
  import type { SlideEntry } from '../lib/doc.ts';
  import { fly } from 'svelte/transition';
  import { tick } from 'svelte';
  import { setHistoryHandler } from '../lib/historyBus.ts';
  import type { HistoryDirection } from '../lib/historyBus.ts';
  import type { HistoryTarget } from '../lib/historyTarget.ts';
  import type { CollabConnection, Refusal } from '../lib/collabSession.ts';

  import EventList from './EventList.svelte';
  import EventEditor from './EventEditor.svelte';
  import AppNavbar from './AppNavbar.svelte';
  import AuthButton from './AuthButton.svelte';
  import HelpLink from './HelpLink.svelte';
  import SettingsPanel from './SettingsPanel.svelte';
  import { modalDialog } from '../lib/modalDialog.ts';
  import { getAuthState, cachedHandle, handleForDid } from '../lib/atproto.svelte.ts';
  import { getPairing, DEFAULT_PAIRING } from '@knight-lab/timeline-ng-core';


  interface Props {
    timelineTitle: string;
    titleEvent: TLEvent | null;
    /** Slides in display order, each with the internal key that identifies it. */
    entries: SlideEntry[];
    /** An internal slide key, or `'title'`. Never a `unique_id`. */
    selectedId: string | null;
    selectedEvent: TLEvent | null;
    isEditingTitle: boolean;
    timeline: TLTimeline;
    atUri: string | null;
    pdsClean: boolean;
    publishStatus: string | null;
    /** Whether that status is good news. A refusal in success green reads as a success. */
    publishTone?: 'ok' | 'warn';
    /**
     * What reconciling with the published record did, or could not do
     * (Scripts 3, 7 and 8, and an automatic merge). A statement, not a prompt.
     */
    syncNote?: string | null;
    /** 'alarm' for a note that reports something broken rather than something done. */
    syncTone?: 'info' | 'alarm';
    /** Offered when the timeline this draft belonged to has been deleted. */
    onforkdeleted?: () => void;
    /**
     * Why this editor is not connected to a collaboration session, when it was
     * asked to join one. Temporary, with `?collab=` — see lib/collabSession.ts.
     */
    collabError?: string | null;
    /** The room refused us — not a connection to wait on. */
    collabRefused?: boolean;
    /** Which refusal it was, which decides what the note says. */
    collabRefusal?: Refusal;
    /** The owner ending the room. Absent for anyone who is not the owner. */
    onunshare?: () => Promise<void>;
    /** What the socket is doing — see `CollabConnection` in collabSession.ts. */
    collabConnection?: CollabConnection;
    /** Mint a fresh token and try the room again, for a reader who asks. */
    onreconnect?: () => void;
    /** Whether this account may write here; null until the room has said. */
    collabCanWrite?: boolean | null;
    /** True when authorizing again would fix it, which turns the note into an offer. */
    collabNeedsAuth?: boolean;
    onreauthorize?: () => void;
    /**
     * Whether this build can reach a collaboration server at all.
     *
     * False in every build without VITE_COLLAB_URL, which is all of them so
     * far — and the control is absent rather than disabled, because a button
     * that can never work is worse than no button.
     */
    collabEnabled?: boolean;
    /** Set once this timeline has been promoted — docs/phase2-plan.md [P3]. */
    collabId?: string | null;
    collaborators?: Record<string, 'write' | 'read'>;
    /** Who owns the room, for the list. Not a collaborator — [P22]. */
    collabOwner?: string | null;
    /** The owner has deleted their copy and gone — Stage 7. */
    collabOwnerLeft?: boolean;
    /**
     * Where images are read from — the room, or a room this draft only reads.
     *
     * Separate from `collabId` on purpose: that answers "is this shared", and
     * a copy taken out of a room is not, while still needing the room to show
     * its pictures until it is published.
     */
    mediaRoom?: string | null;
    /** Whether this account may change who can edit. The owner, and only them. */
    canInvite?: boolean;
    /** The link that gets an invited person into this room. */
    collabInviteUrl?: string | null;
    onpromoted?: (collabId: string, owner: string) => void;
    oncollaborators?: (collaborators: Record<string, 'write' | 'read'>) => void;
    ondismissnote?: () => void;
    /**
     * Offered beside the note when a merge or fast-forward brought something
     * in: the note names what arrived, this opens it row by row.
     */
    onreviewincoming?: (() => void) | null;
    /**
     * How many copies kept aside by *Keep both* still hold something this
     * timeline does not ([P12]). Nearly always 0 or 1.
     */
    forkCount?: number;
    /**
     * Copies that have been worked through and hold nothing outstanding.
     * They are not a task any more, only something to delete, so they get a
     * different sentence rather than being counted with the rest.
     */
    settledForkCount?: number;
    onreviewfork?: () => void;
    onforgetsettledforks?: () => void;
    /** Set when the open draft is itself a copy kept aside from a timeline. */
    isFork?: boolean;
    /** That timeline's name, when this browser still has it. */
    forkParentTitle?: string | null;
    onresolvefork?: () => void;
    canPublish: boolean;
    deletedItem: { event: TLEvent; isTitle: boolean; sortedIndex: number } | null;
    deletedItemLeaving: boolean;
    settings: TLSettings;
    onback: () => void;
    onsignout: () => void;
    ontitlechange: (title: string) => void;
    onselect: (id: string) => void;
    onadd: () => void;
    onaddtitle: () => void;
    ondelete: (id: string) => void;
    onupdate: (event: TLEvent) => void;
    onpublish: () => void;
    onexport: () => void;
    onexportcsv: () => void;
    onundo: () => void;
    /** What undo or redo would change next — read before applying, so it can be revealed first. */
    onpeekhistory: (direction: HistoryDirection) => HistoryTarget | null;
    /** Apply an undo or redo. Returns whether anything changed. */
    onapplyhistory: (direction: HistoryDirection) => boolean;
    /** Bumped after each undo or redo, so the slide editor re-reads its fields. */
    documentRevision: number;
    headlineFragment?: Y.XmlFragment | null;
    bodyFragment?: Y.XmlFragment | null;
    onsettingschange: (patch: Partial<TLSettings>) => void;
  }

  let {
    timelineTitle, titleEvent, entries, selectedId, selectedEvent, isEditingTitle,
    timeline, atUri, pdsClean, publishStatus, publishTone = 'ok', syncNote = null, syncTone = 'info', collabError = null, collabRefused = false, collabRefusal = 'removed', onunshare, collabConnection = 'connected', onreconnect, collabCanWrite = null, collabNeedsAuth = false, onreauthorize,
    collabEnabled = false, collabId = null, collaborators = {}, collabOwner = null, collabOwnerLeft = false, mediaRoom = null, canInvite = false, collabInviteUrl = null, onpromoted, oncollaborators, ondismissnote, onforkdeleted,
    onreviewincoming = null,
    forkCount = 0, settledForkCount = 0, onreviewfork, onforgetsettledforks,
    isFork = false, forkParentTitle = null, onresolvefork,
    canPublish, deletedItem, deletedItemLeaving, settings,
    headlineFragment = null, bodyFragment = null,
    onback, onsignout, ontitlechange, onselect, onadd, onaddtitle, ondelete, onupdate, onpublish, onexport, onexportcsv, onundo,
    onsettingschange, onpeekhistory, onapplyhistory, documentRevision,
  }: Props = $props();

  /**
   * The timeline's own font tokens, as an inline style declaration.
   *
   * The pairing data lives in core and already carries the `--tl-*` values the
   * player uses, so the editor can set prose in the face it will be published
   * in without importing any player CSS — and the two cannot drift, because
   * they read the same source. Custom properties inherit, so declaring them on
   * the shell reaches every editor below it.
   */
  const fontTokens = $derived(
    Object.entries(
      (getPairing(settings.fontPairing) ?? getPairing(DEFAULT_PAIRING)!).tokens,
    )
      .map(([k, v]) => `${k}:${v}`)
      .join(';'),
  );

  /* Every slide ID except the one being edited — so the editor can offer a
     generated ID that will not collide with a slide the author already has. */
  /** Nothing to choose from, as opposed to nothing chosen — see [P32]. */
  const isTimelineEmpty = $derived(entries.length === 0 && titleEvent === null);

  const otherSlideIds = $derived(
    [titleEvent?.unique_id, ...entries.map(e => e.event.unique_id)]
      .filter((id): id is string => !!id && id !== selectedEvent?.unique_id),
  );

  const SIZE_PRESETS: { label: string; width: number }[] = [
    { label: 'Small', width: 300 },
    { label: 'Mobile', width: 375 },
    { label: 'Tablet', width: 600 },
    { label: 'Desktop', width: 1100 },
  ];

  const _embedMeta = document.querySelector('meta[name="tl-embed-base"]')?.getAttribute('content');
  const EMBED_BASE = (_embedMeta && !_embedMeta.startsWith('__')) ? _embedMeta : 'http://127.0.0.1:5200/';
  const EMBED_ORIGIN = (() => { try { return new URL(EMBED_BASE).origin; } catch { return EMBED_BASE; } })();
  const _shareMeta = document.querySelector('meta[name="tl-share-base"]')?.getAttribute('content');
  const SHARE_BASE = (_shareMeta && !_shareMeta.startsWith('__')) ? _shareMeta : 'http://localhost:8787/ng/share';
  const previewUrl = `${EMBED_BASE}?preview`;
  const EMBED_PLC = import.meta.env.VITE_ATPROTO_PLC_URL as string | undefined;
  const EMBED_RESOLVER = import.meta.env.VITE_ATPROTO_HANDLE_RESOLVER as string | undefined;

  const auth = $derived(getAuthState());

  let showEventList = $state(false);
  let showPreview = $state(false);
  /**
   * Read-only is a viewing mode, not a disabled editor ([P40]).
   *
   * Greying the controls out would leave a reader in chrome built entirely
   * for writing: an event list whose purpose is reordering, a settings panel
   * they cannot apply, a media tab that uploads to nowhere. What a reader
   * wants is the timeline, which the preview already renders.
   *
   * Only once the room has said. `collabCanWrite` is null until membership
   * answers, and defaulting to the reader's view in the meantime would flash
   * it at everybody who opens a shared draft.
   */
  const readerMode = $derived(!!collabId && collabCanWrite === false);

  /**
   * In a room, before the room has said what this account may do ([P44]).
   *
   * Guessing either way shows somebody a screen that is about to be replaced.
   * Guessing writer — what this did until now — is the worse of the two: a
   * reader opening a draft got the full editor for a frame, offering to
   * publish and invite, and then watched it be taken away. So neither is
   * guessed. The stage stays empty and the subnav keeps only what both roles
   * have, which means the answer, when it lands, only ever *adds* controls.
   * Nothing appears and then vanishes.
   *
   * This can only ever be brief: every path out of `loadMembership` settles
   * `collabCanWrite`, including the failures.
   */
  const roleUnknown = $derived(!!collabId && collabCanWrite === null);

  /** Whether to withhold the writer's chrome — reading, or not yet knowing. */
  const chromeHeld = $derived(readerMode || roleUnknown);

  /**
   * The owner's handle for the reader's line and for a collaborator's
   * "only X can publish", since `collabOwner` is a DID.
   *
   * Resolved here rather than taken from the draft entry: a reader who joined
   * from an invitation has no entry yet the first time this renders, and a
   * DID on screen where a name belongs is worse than a beat of nothing.
   */
  let ownerHandle = $state<string | null>(null);
  $effect(() => {
    const did = collabOwner;
    if (!did) { ownerHandle = null; return; }
    ownerHandle = cachedHandle(did) ?? null;
    if (ownerHandle) return;
    let current = true;
    void handleForDid(did).then((found) => { if (current && found) ownerHandle = found; });
    return () => { current = false; };
  });
  let previewIframeEl = $state<HTMLIFrameElement | null>(null);
  let previewIframeReady = $state(false);
  let showSettingsPanel = $state(false);
  let settingsPanelEl = $state<HTMLDivElement | null>(null);
  let settingsToggleEl = $state<HTMLButtonElement | null>(null);
  /** Shared by the panel and the `aria-controls` on the toggle that opens it. */
  const SETTINGS_PANEL_ID = 'preview-settings-panel';
  let previewWidth = $state<number | null>(null);
  let previewPlayerEl = $state<HTMLDivElement | null>(null);
  let backdropWidth = $state(0);

  /**
   * Put the settings panel away, leaving the preview up.
   *
   * Focus goes back to the toggle because it has to go somewhere: the panel
   * holds focus while it is open, and a focused element being unmounted drops
   * focus to `<body>` without firing anything the dialog's own focus guard
   * could notice — which would quietly take the dialog's Escape key away
   * again, the same way it was broken before.
   */
  function closeSettingsPanel() {
    showSettingsPanel = false;
    settingsToggleEl?.focus();
  }

  /**
   * Opening the panel moves focus to it, so the next Tab steps into its
   * controls rather than walking the rest of the chrome and the player first —
   * the panel renders last in the stage, so in document order it sits behind
   * the close button and the iframe.
   *
   * The container, not its first control: that control is the panel's own close
   * button, and landing on it means a stray Enter puts away the thing you just
   * opened.
   */
  $effect(() => {
    if (showSettingsPanel) settingsPanelEl?.focus();
  });

  // What "Full" actually resolves to given the current window — presets wider
  // than this wouldn't render any differently, so don't offer them as if they
  // were a distinct, reachable size (e.g. "Desktop" on a tablet-width editor).
  const availableBoxWidth = $derived(backdropWidth > 0 ? Math.min(1200, backdropWidth - 64) : 1200);
  const visiblePresets = $derived(SIZE_PRESETS.filter(p => p.width <= availableBoxWidth));

  $effect(() => {
    // `readerMode` keeps the same iframe mounted outside the modal, so the
    // teardown that belongs to closing the preview would blank it.
    if (!showPreview && !readerMode) {
      previewIframeReady = false;
      showSettingsPanel = false;
      previewWidth = null;
    }
  });

  // If the window shrinks while a preset wider than what now fits is active
  // (e.g. "Desktop" selected, then the browser is resized down), fall back to
  // Full rather than leaving the player clamped/clipped at a stale width.
  $effect(() => {
    if (previewWidth !== null && previewWidth > availableBoxWidth) {
      previewWidth = null;
    }
  });

  function startResize(e: PointerEvent) {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = previewPlayerEl?.getBoundingClientRect().width ?? 800;
    const handle = e.currentTarget as HTMLElement;
    handle.setPointerCapture(e.pointerId);

    function onMove(ev: PointerEvent) {
      const delta = ev.clientX - startX;
      previewWidth = Math.max(280, Math.min(1200, Math.round(startWidth + delta)));
    }
    function onUp() {
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onUp);
    }
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onUp);
  }

  $effect(() => {
    if (!previewIframeReady || !previewIframeEl) return;
    previewIframeEl.contentWindow?.postMessage(
      { type: 'tl-preview', timeline: $state.snapshot(timeline), initialIndex: previewStartIndex },
      EMBED_ORIGIN
    );
  });

  // Escape closes either drawer. They are inline panels rather than dialogs:
  // neither takes focus, so a listener on the window is the only thing that
  // could hear the key. The real dialogs here — the conflict choice, the pull
  // list, the media editor — take focus and handle their own Escape through
  // `modalDialog`, which also reaches them when focus is on something inside.
  //
  // The preview used to be dismissed from here too, and that was all that kept
  // Escape working for it; it now takes focus and uses `modalDialog` as well.
  //
  // Focus goes back to the button that opened the drawer. A drawer that never
  // took focus has not moved it, but the key still has to leave the reader
  // somewhere deliberate, and the control they pressed is where they were.
  $effect(() => {
    if (!showShare && !showCollab && !showWhy) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const opener = showCollab ? collabButtonEl : showWhy ? whyButtonEl : shareButtonEl;
      showShare = false;
      showCollab = false;
      showWhy = false;
      opener?.focus();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  });
  let showShare = $state(false);
  let collabButtonEl = $state<HTMLButtonElement | null>(null);
  let shareButtonEl = $state<HTMLButtonElement | null>(null);
  let showCollab = $state(false);
  let warnBack = $state(false);
  /** Whether the collaborator has asked who may publish. See the subnav. */
  let showWhy = $state(false);
  let whyButtonEl = $state<HTMLButtonElement | null>(null);
  /*
   * The drawer would otherwise outlive the button that opened it: publish, or
   * be promoted, while it is open and the state goes away, leaving an
   * explanation of a situation that has ended.
   */
  $effect(() => { if (pdsClean || canPublish) showWhy = false; });
  let copiedEmbed = $state<'uri' | 'iframe' | 'aturi' | null>(null);
  let editingTitle = $state(false);
  let titleInputEl = $state<HTMLInputElement | null>(null);

  /**
   * What is in the field while it is being typed in.
   *
   * Held here rather than read from `timelineTitle`, because that is shared:
   * until the author commits, nothing has said the title was set by hand, so
   * a collaborator editing the title slide's headline goes on deriving a new
   * title from it — and each one landed in this input and overwrote what was
   * half-typed in it. Renaming a timeline while somebody else edited the
   * headline was not slow or lossy, it was impossible.
   *
   * The draft starts from the title as it stood when editing began and is the
   * field's only source afterwards. Incoming titles still change what the
   * rest of the app shows; they just stop reaching into this one field while
   * somebody is using it.
   */
  let titleDraft = $state('');

  function startEditingTitle() {
    titleDraft = timelineTitle;
    editingTitle = true;
  }

  $effect(() => { if (editingTitle) titleInputEl?.focus(); });

  function commitTitle(val: string) {
    editingTitle = false;
    // Clicking into the field and out again is not renaming, and it used to
    // commit the title as it stood. Any non-empty commit marks the title as
    // set by hand, which severs it from the title slide's headline for good
    // — so opening this field and thinking better of it quietly took the
    // headline off the title, with nothing typed and nothing shown.
    if (val.trim() === timelineTitle.trim()) return;
    ontitlechange(val.trim());
  }

  const previewStartIndex = $derived.by(() => {
    if (selectedId === 'title' && titleEvent) return 0;
    const idx = entries.findIndex(e => e.key === selectedId);
    if (idx === -1) return 0;
    return titleEvent ? idx + 1 : idx;
  });

  function openPreview() {
    showShare = false;
    showPreview = true;
  }

  function openSettings() {
    showShare = false;
    showPreview = true;
    showSettingsPanel = true;
  }

  // ── Undo and redo: reveal, then apply, then flash ────────────────────────────
  //
  // docs/phase1-undo.md. Everything that decides *where* a change is shown lives
  // here, because this component owns the panels and hands out the selection.

  /**
   * Pause between bringing something into view and changing it. (feel)
   *
   * 250ms was too quick to follow: the slide changed and the edit vanished as
   * one motion. Only applied when the view actually had to move — undoing in
   * the field you are already typing in stays immediate.
   */
  const REVEAL_PAUSE_MS = 450;
  let historyBusy = false;

  function slideExists(key: string): boolean {
    return key === 'title' ? !!titleEvent : entries.some((e) => e.key === key);
  }

  /** The on-screen element that shows a target, trying the edit control before its read-only view. */
  function revealElementFor(target: HistoryTarget): HTMLElement | null {
    const q = (sel: string) => document.querySelector<HTMLElement>(sel);
    if (target.kind === 'settings') {
      const panel = q('.settings-panel');
      if (!panel) return null;
      // The field wrapper, not the control: a native <select> barely shows a
      // background change, and the whole panel flashing says only that
      // *something* changed.
      if (target.setting) {
        return panel.querySelector<HTMLElement>(`[data-setting="${target.setting}"]`) ?? panel;
      }
      return panel;
    }
    if (target.kind === 'title') return q('.subnav-title-btn') ?? q('.subnav-title-input');
    if (target.field === 'slide') return q(`[data-slide-id="${target.slideKey}"]`);

    const panel = document.getElementById('event-editor-panel');
    const at = (sel: string) => panel?.querySelector<HTMLElement>(sel) ?? null;
    switch (target.field) {
      case 'headline':   return at('#headline-rte') ?? at('.slide-h');
      case 'body':       return at('#body-rte') ?? at('.slide-body-text');
      case 'caption':    return at('#caption-rte') ?? at('.slide-caption-text') ?? at('.slide-media-col');
      case 'credit':     return at('#credit-rte') ?? at('.slide-credit-text') ?? at('.slide-media-col');
      case 'alt':        return at('#media-alt') ?? at('.slide-media-col');
      case 'media':      return at('.slide-media-col');
      case 'date':       return at('.field-panel-body--date') ?? at('.slide-date-summary');
      case 'background': return at('#bg-color-text');
      case 'slideId':    return at('#slide-id');
      case 'group':      return at('#group');
      default:           return panel;
    }
  }

  function isInView(el: HTMLElement): boolean {
    const r = el.getBoundingClientRect();
    return r.top >= 0 && r.bottom <= (window.innerHeight || document.documentElement.clientHeight);
  }

  function flash(el: HTMLElement | null | undefined) {
    if (!el) return;
    el.classList.remove('tl-history-flash');
    void el.offsetWidth;   // restart the animation when the same element flashes twice
    el.classList.add('tl-history-flash');
    // A timer rather than animationend: with reduced motion there is no animation
    // to end, and the outline that replaces it would otherwise stay forever.
    setTimeout(() => el.classList.remove('tl-history-flash'), 800);
  }

  async function performHistory(direction: HistoryDirection) {
    // Holding Cmd-Z auto-repeats. Each step waits on a reveal, so overlapping
    // them would apply changes against a view that has not caught up.
    if (historyBusy) return;
    historyBusy = true;
    try {
      const target = onpeekhistory(direction);

      // A change with no recognisable place still applies; there is just
      // nothing to bring into view. An empty stack applies nothing — D10.
      if (!target) {
        onapplyhistory(direction);
        return;
      }

      // Restoring a deleted slide, or redoing an added one: it does not exist
      // yet, so there is nothing to reveal until the change has been applied.
      if (target.kind === 'slide' && target.field === 'slide' && !slideExists(target.slideKey)) {
        showPreview = false;
        showShare = false;
        if (!onapplyhistory(direction)) return;
        onselect(target.slideKey);   // D7
        await tick();
        flash(revealElementFor(target));
        return;
      }

      let moved = false;

      // D9: overlays close first — except the one holding the target. Settings
      // live inside the preview overlay, so revealing a settings change means
      // opening it, where every other target means closing it.
      if (target.kind === 'settings') {
        if (!showPreview || !showSettingsPanel) { openSettings(); moved = true; }
      } else if (showPreview || showShare) {
        showPreview = false;
        showShare = false;
        moved = true;
      }

      if (target.kind === 'slide' && target.slideKey !== selectedId) {
        onselect(target.slideKey);
        moved = true;
      }

      await tick();
      const before = revealElementFor(target);
      if (before && !isInView(before)) {
        const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        before.scrollIntoView({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' });
        moved = true;
      }
      if (moved) {
        // Mark the target before changing it, as well as after. An undo that
        // empties a field leaves nothing to flash once it has been applied, so
        // without this the moment of the change is invisible.
        flash(before);
        await new Promise((resolve) => setTimeout(resolve, REVEAL_PAUSE_MS));
      }

      if (!onapplyhistory(direction)) return;
      await tick();

      // Look again: re-reading fields can replace the element that was shown.
      const after = revealElementFor(target) ?? before;
      flash(after);
      // D4: focus follows only when the view had to move to find the change.
      if (moved) after?.focus?.({ preventScroll: true });
    } finally {
      historyBusy = false;
    }
  }

  $effect(() => {
    const unregister = setHistoryHandler((direction) => {
      void performHistory(direction);
      return true;
    });

    const onKey = (e: KeyboardEvent) => {
      // A rich-text field already took it: Tiptap's keymap runs first, calls
      // requestHistory, and ProseMirror marks the event handled.
      if (e.defaultPrevented) return;
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      const key = e.key.toLowerCase();
      const direction: HistoryDirection | null =
        key === 'z' ? (e.shiftKey ? 'redo' : 'undo') :
        key === 'y' && !e.shiftKey ? 'redo' :
        null;
      if (!direction) return;
      // D1: one stack. A plain input's native undo would be a second, private
      // one that knows nothing of the rest of the timeline.
      e.preventDefault();
      void performHistory(direction);
    };

    window.addEventListener('keydown', onKey);
    return () => {
      unregister();
      window.removeEventListener('keydown', onKey);
    };
  });

  const embedUrl = $derived.by(() => {
    if (!atUri) return '';
    const p = new URLSearchParams({ src: atUri });
    if (EMBED_PLC) p.set('plc', EMBED_PLC);
    if (EMBED_RESOLVER) p.set('resolver', EMBED_RESOLVER);
    return `${EMBED_BASE}?${p}`;
  });

  // Points at the OG-preview worker rather than the embed page directly —
  // this is the URL meant to be pasted/shared standalone (Slack, social,
  // email), where social-preview meta tags matter. The iframe snippet above
  // still embeds the player directly; nested-iframe OG tags aren't seen by
  // crawlers anyway, so there's nothing to gain by routing that through here.
  const shareUrl = $derived.by(() => {
    if (!atUri) return '';
    const p = new URLSearchParams({ src: atUri });
    if (EMBED_PLC) p.set('plc', EMBED_PLC);
    if (EMBED_RESOLVER) p.set('resolver', EMBED_RESOLVER);
    return `${SHARE_BASE}?${p}`;
  });

  const iframeCode = $derived(
    atUri ? `<iframe src="${embedUrl}" width="100%" height="650" frameborder="0" allowfullscreen></iframe>` : ''
  );

  function handleBack() {
    if (!pdsClean && atUri && auth.status === 'signed-in') {
      warnBack = true;
      setTimeout(() => { warnBack = false; onback(); }, 1500);
    } else {
      onback();
    }
  }

  function copyEmbed(text: string, which: 'uri' | 'iframe' | 'aturi') {
    void navigator.clipboard.writeText(text).then(() => {
      copiedEmbed = which;
      setTimeout(() => { copiedEmbed = null; }, 2000);
    });
  }
</script>

<!--
  The timeline's own font tokens, so the editor sets prose in the face it will
  be published in. The pairing data lives in core and already carries the
  `--tl-*` values the player uses, so this needs no player CSS and cannot drift
  from it — the two read the same source. Custom properties inherit, so
  declaring them here reaches every editor below.
-->
<div
  class="editor-shell"
  class:show-eventlist={showEventList}
  class:show-share={showShare}
  style={fontTokens}
>

  <!-- ── Navbar ─────────────────────────────────────────────────────────────── -->
  <AppNavbar />

  <!-- ── Sub-nav ──────────────────────────────────────────────────────────── -->
  <nav class="subnav" aria-label="Editor actions">
    <button class="btn-back" onclick={handleBack}>← Back</button>
    <span class="subnav-divider" aria-hidden="true">|</span>
    {#if chromeHeld}
      <span class="subnav-title-btn subnav-title-btn--static">
        <span class="title-text">{timelineTitle || 'Untitled timeline'}</span>
      </span>
    {:else if editingTitle}
      <input
        class="subnav-title-input"
        bind:this={titleInputEl}
        bind:value={titleDraft}
        placeholder="Untitled timeline"
        onblur={() => commitTitle(titleDraft)}
        onkeydown={(e) => { if (e.key === 'Enter') commitTitle(titleDraft); if (e.key === 'Escape') editingTitle = false; }}
      />
    {:else}
      <button class="subnav-title-btn" onclick={startEditingTitle} title="Click to edit title">
        <span class="title-text">{timelineTitle || 'Untitled timeline'}</span><span class="title-pencil" aria-hidden="true">✎</span>
      </button>
    {/if}
    {#if warnBack}
      <!--
        The same claim as the home screen's note, and false for the same
        reason once a draft is shared: it is on a server too.
      -->
      <span class="warn-back" role="alert">
        {collabId ? 'Unpublished changes' : 'Unpublished changes — kept in this browser'}
      </span>
    {/if}
    <div class="subnav-actions">
      {#if roleUnknown}
        <!-- Nothing yet. See `roleUnknown`: the answer only adds controls. -->
      {:else if readerMode}
        <!--
          What is left when nothing can be written: who else is here, and the
          download, which is the one thing a reader can take away. Publishing,
          settings, the event list and Preview all go — Preview because the
          whole screen is now the preview, so offering it again would open a
          modal over itself.
        -->
        <span class="reader-badge">Read-only</span>
        <!--
          Who owns it, said rather than looked up. The Collaborate sheet is
          where a writer manages access; a reader cannot change any of it, and
          the one fact in there they actually want is this one. Share goes too
          — its links are for a published timeline and its export is a copy
          nobody needs to hoard while they still have access.
        -->
        {#if ownerHandle}
          <span class="reader-owner">Owned by {ownerHandle}</span>
        {/if}
      {:else}
      <button class="btn-events" onclick={() => { showEventList = !showEventList; showShare = false; }}>
        Events ▾
      </button>
      <button class="btn-settings" onclick={openSettings} title="Timeline settings — published with your timeline" aria-label="Settings">
        <span aria-hidden="true">⚙</span><span class="btn-settings__label">Settings</span>
      </button>
      <button class="btn-preview" onclick={openPreview}>
        Preview
      </button>
      {#if publishStatus}
        <span class="publish-status" class:publish-status--warn={publishTone === 'warn'}>{publishStatus}</span>
      {:else if pdsClean && atUri && auth.status === 'signed-in'}
        <span class="publish-status">Published ✓</span>
      {:else}
        <!--
          Absent rather than disabled inside somebody else's shared draft.
          Only the owner publishes (§4.2, [P22]), and a greyed Publish reads as
          "not yet" — a thing to come back to — when the answer is that it is
          not this person's to do. Elsewhere it stays visible and disabled,
          because there "sign in" really is the missing step.
        -->
        {#if !collabId || canPublish}
          <button class="btn-publish" onclick={onpublish} disabled={!canPublish}
            title={canPublish ? 'Publish to your account' : 'Sign in to publish'}>
            {atUri ? 'Publish changes' : 'Publish'}
          </button>
        {:else}
          <!--
            [P16], the half of Stage 5 that was missing. A collaborator who
            cannot publish used to get "Published ✓" when the document was
            clean and *nothing at all* when it was not — so the one person
            whose work might be sitting unpublished was the one person with no
            way to tell. Hiding the button was right; hiding the state was not.

            A state, not a count, per [P16]: how far ahead the draft is changes
            with every keystroke and would say nothing a collaborator can act
            on. Whether it is ahead at all is the whole question.

            This is honest without a round trip. `publishedSnapshot` lives in
            the document's own meta map, so the owner's `markClean` replicates
            through the room like any other edit, and `clean` is already
            computed against it here.

            Not shown to a read-only collaborator: they are in the branch above,
            where the screen is the player and nothing they could do depends on
            the answer.
          -->
          {#if ownerHandle}
            <!--
              Spelling out who may publish beside the state cost more subnav
              width than it was worth, and it is the answer to a question the
              state raises rather than part of the state. So it is a drawer,
              and deliberately the same drawer Share and Collaborate use: a
              third idiom for one sentence would be the inconsistency, not the
              economy. `title` carries it for a pointer as well.
            -->
            <button
              class="btn-why"
              bind:this={whyButtonEl}
              onclick={() => { showPreview = false; showShare = false; showCollab = false; showWhy = !showWhy; }}
              aria-expanded={showWhy}
              aria-controls="publish-why-note"
              title={`Only ${ownerHandle} can publish`}
            >{atUri ? 'Unpublished changes' : 'Not published yet'}<span class="btn-share__arrow" aria-hidden="true"> ▾</span></button>
          {:else}
            <!-- No handle resolved yet: a state, with nothing to open onto. -->
            <span class="publish-status publish-status--pending">
              {atUri ? 'Unpublished changes' : 'Not published yet'}
            </span>
          {/if}
        {/if}
      {/if}
      {/if}
      <!--
        Separate from Share, which is about links to the *published* timeline.
        This one is about who may edit the draft — different audience, different
        lifetime, and conflating them is how "share" comes to mean two things.
      -->
      {#if collabEnabled && !collabRefused && !chromeHeld}
      <button class="button button-complement btn-collab"
        bind:this={collabButtonEl}
        onclick={() => { showPreview = false; showShare = false; showWhy = false; showCollab = !showCollab; }}
        aria-pressed={showCollab}>
        Collaborate<span class="btn-share__arrow" aria-hidden="true"> ▾</span>
      </button>
      {/if}
      {#if !chromeHeld}
      <button class="button button-complement btn-share"
        bind:this={shareButtonEl}
        onclick={() => { showPreview = false; showCollab = false; showWhy = false; showShare = !showShare; }}
        aria-pressed={showShare}
        disabled={entries.length === 0 && !titleEvent}>
        Share<span class="btn-share__arrow" aria-hidden="true"> ▾</span>
      </button>
      {/if}
    </div>
    <div class="subnav-auth">
      <AuthButton {onsignout} />
    </div>
  </nav>

  <!--
    Like .fork-note, this is a state rather than an event: the session is not
    connected and will not become connected on its own, so there is nothing to
    dismiss. It sits above the others because nothing below it is reaching
    anyone else while it is up.
  -->
  {#if collabRefused}
    <!--
      Said before the connection note, and instead of it: a refused session
      also fails to connect, and "not connected" would invite the reader to
      wait for something that is not coming.
    -->
    <div class="collab-note collab-note--refused" role="alert">
      {#if collabRefusal === 'unshared'}
        <!--
          Deliberately not "you have been removed": nobody singled this reader
          out, and the room is gone rather than closed to them. Telling them to
          ask for access back would send them to ask for something that no
          longer exists.
        -->
        <span>
          This timeline is no longer shared. The copy on screen is yours to keep,
          but it reaches nobody else now and the shared version has been deleted.
          Images anyone added that were never published may no longer load.
        </span>
      {:else}
        <span>
          You have been removed from this timeline. The copy on screen is yours,
          but it reaches nobody else now and only its owner can publish it. If
          the removal was not meant, ask them to add you back: this timeline
          stays in your list, and opening it again once you are re-added
          reconnects it.
        </span>
      {/if}
    </div>
  {:else if collabError}
    <div class="collab-note" role="alert">
      {#if collabNeedsAuth}
        <!--
          The raw message here names a scope string, which is true and no use
          to anyone. One sentence, saying what is missing and that the button
          fixes it — no reassurance nobody asked for, and nothing about acting
          "on your behalf", which describes the mechanism and alarms the reader.
        -->
        <span>Not connected — collaborating needs one more permission from your account.</span>
        {#if onreauthorize}
          <button class="collab-note__action" onclick={onreauthorize}>Grant permission</button>
        {/if}
      {:else}
        <span>Not connected to the collaboration session — {collabError}</span>
      {/if}
    </div>
  {:else if collabConnection !== 'connected'}
    <!--
      Last in the chain because the three above describe a session that never
      started, and this one a session that did and then stopped. Saying both
      would be two notes for one fact.

      Each says where the work is before it says what is wrong: "still here"
      is the thing the reader needs first, and it is true in all three cases —
      Yjs keeps editing local and merges on reconnection, so there is nothing
      to stop doing.
    -->
    {@const waiting = collabConnection === 'reconnecting' || collabConnection === 'unreachable'}
    <div
      class="collab-note"
      class:collab-note--waiting={waiting}
      role={waiting ? 'status' : 'alert'}
    >
      {#if collabConnection === 'reconnecting'}
        <span>Reconnecting — your edits are safe here and will catch up.</span>
      {:else if collabConnection === 'unreachable'}
        <!--
          Says what we know and no more. The token call threw rather than being
          refused, which covers a dropped network, a PDS that is down, and a
          VPN that is up but going nowhere — naming any one of them would be a
          guess, and the reader's move is the same for all three. No button:
          nothing here would fix it, and the session retries by itself.
        -->
        <span>
          Can't reach the server right now — your edits are safe here and will
          catch up when it is back.
        </span>
      {:else if collabConnection === 'signed-out'}
        <!--
          The one state whose repair is not "wait" and not "try again". Asking
          somebody to retry a connection that is refusing their credentials
          sends them looking for a sign-in button that is in a menu they have
          no reason to open, so the note carries the sign-in itself.
        -->
        <span>
          Disconnected: your sign-in needs renewing. Your edits are safe on this
          device but are reaching nobody until you sign in again.
        </span>
      {:else}
        <span>
          Still disconnected. Your edits are safe on this device but are
          reaching nobody, and you will not see anyone else's.
        </span>
      {/if}
      {#if collabConnection === 'signed-out' && onreauthorize}
        <button class="collab-note__action" onclick={onreauthorize}>Sign in again</button>
      {:else if collabConnection === 'stalled' && onreconnect}
        <button class="collab-note__action" onclick={onreconnect}>Try again</button>
      {/if}
    </div>
  {/if}

  <!--
    A line under the subnav rather than a modal: each of these is something
    that already happened, so there is nothing to confirm. Full width because
    the subnav is where the short status belongs and this one is a sentence.
  -->
  {#if syncNote}
    <!--
      `alert` rather than `status` when it is an alarm: this is the one note
      here that is not a report of something already handled, and a screen
      reader should not have to wait for a lull to hear it.
    -->
    <div class="sync-note" class:sync-note--alarm={syncTone === 'alarm'} role={syncTone === 'alarm' ? 'alert' : 'status'}>
      <span>{syncNote}</span>
      {#if onreviewincoming}
        <button class="sync-note__action" onclick={onreviewincoming}>See what changed</button>
      {/if}
      <!--
        The way out, on the line that reports the problem. Named for what it
        produces rather than for the mechanism: "fork" is our word, and the
        person reading this wants to know they get to keep their work.
      -->
      {#if onforkdeleted}
        <button class="sync-note__action" onclick={onforkdeleted}>Make this my own copy</button>
      {/if}
      {#if ondismissnote}
        <button class="sync-note__close" onclick={ondismissnote} aria-label="Dismiss">×</button>
      {/if}
    </div>
  {/if}

  <!--
    A fork is work this timeline does not have yet, so it stays on screen
    rather than being a note that can be dismissed: the only ways out are
    bringing it over or deleting the copy.
  -->
  <!--
    Three states, because the one line used to cover all of them and was
    wrong in two: a copy with work in it, a copy already worked through, and
    being inside a copy looking out.
  -->
  {#if isFork}
    <div class="fork-note">
      <span>
        This is an unmerged draft of
        {forkParentTitle ? `"${forkParentTitle}"` : 'a timeline you have published'}. It can never
        be published from here — what is in it counts once it is merged into the published
        timeline.
      </span>
      {#if onresolvefork}
        <button class="fork-note__action" onclick={onresolvefork}>Go sort it out</button>
      {/if}
    </div>
  {:else if forkCount && onreviewfork}
    <div class="fork-note">
      <!--
        Says what is outstanding and what ends it. Where the draft is kept is
        not the part that needs acting on — what does is that it is not in
        this timeline and will not be until each edit in it is settled.
      -->
      <span>
        {forkCount === 1
          ? 'You have an unmerged draft of this timeline'
          : `You have ${forkCount} unmerged drafts of this timeline`}
        — sort {forkCount === 1 ? 'it' : 'them'} out, or throw {forkCount === 1 ? 'it' : 'them'} away.
      </span>
      <button class="fork-note__action" onclick={onreviewfork}>
        Sort {forkCount === 1 ? 'it' : 'them'} out
      </button>
    </div>
  {:else if settledForkCount && onforgetsettledforks}
    <!--
      Nothing outstanding, so this is not a task — only a copy nobody needs.
      Opening the pull-list to be told that would be a detour, so the delete
      is offered here.
    -->
    <div class="fork-note fork-note--settled">
      <span>
        {settledForkCount === 1
          ? 'Your unmerged draft is settled — every edit in it has been answered.'
          : `${settledForkCount} unmerged drafts are settled — every edit in them has been answered.`}
      </span>
      <button class="fork-note__action" onclick={onforgetsettledforks}>
        {settledForkCount === 1 ? 'Delete it' : 'Delete them all'}
      </button>
    </div>
  {/if}

  <!-- ── Publish drawer ──────────────────────────────────────────────────────── -->
  <!--
    Nothing to manage once the room has refused us: the sheet can only ask the
    server who is here, and the server will not say. Shown anyway it is a
    heading over an empty list, which reads as "nobody is collaborating"
    rather than "you may not ask".
  -->
  {#if showCollab && collabEnabled && !collabRefused}
    <div class="share-panel">
      <CollaborationPanel
        {collabId}
        {collaborators}
        owner={collabOwner}
        ownerLeft={collabOwnerLeft}
        {canInvite}
        inviteUrl={collabInviteUrl}
        onpromoted={(id, owner) => { onpromoted?.(id, owner); }}
        {onunshare}
        oncollaborators={(next) => { oncollaborators?.(next); }}
      />
    </div>
  {/if}

  {#if showWhy && ownerHandle}
    <div class="share-panel" id="publish-why-note">
      <p class="why-note">
        <strong class="why-note__lede">Only {ownerHandle} can publish this timeline.</strong>
        Your changes are saved in the shared draft and everyone editing can see them.
      </p>
    </div>
  {/if}

  {#if showShare}
    <div class="share-panel">

      <!-- Section 1: how to share what is published -->
      <div class="share-section">
        <h3 class="share-section__title">Share</h3>
        {#if atUri && auth.status === 'signed-in'}
          {#if !pdsClean}
            <p class="share-section__warn">Unpublished changes — publish again to update the public version.</p>
          {/if}
          <div class="share-code-row">
            <span class="share-code-label">Embed</span>
            <code class="share-code">{iframeCode}</code>
            <button class="btn-copy" onclick={() => copyEmbed(iframeCode, 'iframe')}>
              {copiedEmbed === 'iframe' ? 'Copied!' : 'Copy'}
            </button>
          </div>
          <div class="share-code-row">
            <span class="share-code-label">Direct link</span>
            <code class="share-code">{shareUrl}</code>
            <button class="btn-copy" onclick={() => copyEmbed(shareUrl, 'uri')}>
              {copiedEmbed === 'uri' ? 'Copied!' : 'Copy'}
            </button>

          </div>
          <div class="share-code-row">
            <span class="share-code-label">AT URI</span>
            <code class="share-code">{atUri}</code>
            <button class="btn-copy" onclick={() => copyEmbed(atUri!, 'aturi')}>
              {copiedEmbed === 'aturi' ? 'Copied!' : 'Copy'}
            </button>
          </div>
        {:else if auth.status === 'signed-in'}
          <p class="share-section__body"><strong>Publish</strong> your timeline to the <HelpLink doc="atmosphere">ATmosphere network</HelpLink> to get a link and an embed snippet. Anyone with the link will be able to read it.</p>
        {:else}
          <p class="share-section__body"><HelpLink doc="atmosphere">Sign in</HelpLink> to publish your timeline. You'll get a direct link to view it and an embed snippet to use anywhere.</p>
        {/if}
      </div>

      <!-- Sections 3 & 4: download tiles, side by side at reasonably wide views -->
      <div class="share-section-row">
        <div class="share-section">
          <h3 class="share-section__title">Download as JSON</h3>
          <p class="share-section__body">Download a portable copy of your timeline data. You can self-host the player on your own site without needing a atmosphere account — see the <HelpLink doc="self-hosting">self-hosting guide</HelpLink> for setup instructions.</p>
          <button class="btn-download" onclick={onexport}>Download JSON</button>
        </div>

        <div class="share-section">
          <h3 class="share-section__title">Download as CSV</h3>
          <p class="share-section__body">Don't have a server, don't want an atmosphere account? Import this download into a blank Google Sheet, then use File → Share → "Publish to the web" to get a link — paste that into <strong>From URL</strong> on the home page to get an embed code or direct link.</p>
          <button class="btn-download" onclick={onexportcsv}>Download CSV</button>
        </div>
      </div>

    </div>
  {/if}

  <!-- ── Preview lightbox ────────────────────────────────────────────────────── -->
  {#if showPreview}
    <div class="preview-backdrop" role="dialog" aria-modal="true" aria-label="Timeline preview"
      tabindex="-1"
      use:modalDialog={{
        onclose: () => (showPreview = false),
        onescape: () => (showSettingsPanel ? closeSettingsPanel() : (showPreview = false)),
      }}
      bind:clientWidth={backdropWidth}>
      <div class="preview-box">
        <div class="preview-box__chrome">
          <span class="preview-drawer__label">Preview</span>
          {#if !pdsClean && atUri && auth.status === 'signed-in'}
            <span class="preview-drawer__warn">Unpublished changes</span>
          {/if}
          <div class="preview-size-presets" role="group" aria-label="Preview width">
            {#each visiblePresets as preset (preset.label)}
              <button
                type="button"
                class="preview-size-btn"
                class:active={previewWidth === preset.width}
                onclick={() => (previewWidth = preset.width)}
              >{preset.label}</button>
            {/each}
            <button
              type="button"
              class="preview-size-btn"
              class:active={previewWidth === null}
              onclick={() => (previewWidth = null)}
            >Full</button>
          </div>
          <div class="preview-chrome-right">
            <!--
              A disclosure, not a toggle button: it governs whether a panel is
              there, so `aria-expanded` rather than `aria-pressed`. `aria-controls`
              only while open — the panel is conditionally rendered, so naming it
              when it is closed would point at an id that is not in the document.
            -->
            <button
              type="button"
              class="preview-settings-toggle"
              class:active={showSettingsPanel}
              aria-expanded={showSettingsPanel}
              aria-controls={showSettingsPanel ? SETTINGS_PANEL_ID : undefined}
              bind:this={settingsToggleEl}
              onclick={() => (showSettingsPanel ? closeSettingsPanel() : (showSettingsPanel = true))}
            >⚙ {showSettingsPanel ? 'Hide settings' : 'Settings'}</button>
            <span class="preview-chrome-sep" aria-hidden="true"></span>
            <button class="preview-drawer__close" onclick={() => (showPreview = false)} aria-label="Close preview" title="Close preview">✕ Preview</button>
          </div>
        </div>
        <div class="preview-box__stage" class:settings-open={showSettingsPanel}>
          <div
            class="preview-box__player"
            class:sized={previewWidth !== null}
            style={previewWidth !== null ? `width: ${previewWidth}px` : ''}
            bind:this={previewPlayerEl}
          >
            <iframe
              bind:this={previewIframeEl}
              src={previewUrl}
              title="Timeline preview"
              class="preview-iframe"
              onload={() => (previewIframeReady = true)}
              allowfullscreen
            ></iframe>
            <!-- svelte-ignore a11y_no_static_element_interactions -->
            <div class="preview-resize-handle" onpointerdown={startResize} aria-hidden="true"></div>
          </div>
          {#if showSettingsPanel}
            <!-- tabindex so opening the panel can put focus here; not a tab stop
                 itself, so Tab from here steps straight into its controls. -->
            <div class="preview-box__settings" tabindex="-1"
              id={SETTINGS_PANEL_ID}
              bind:this={settingsPanelEl}
              transition:fly={{ x: 240, duration: 180 }}>
              <SettingsPanel
                {settings}
                onchange={onsettingschange}
                onclose={closeSettingsPanel}
              />
            </div>
          {/if}
        </div>
      </div>
    </div>
  {/if}

  <!-- ── Main ──────────────────────────────────────────────────────────────── -->
  <main class="app-main" class:app-main--reader={readerMode}>
    {#if roleUnknown}
      <!--
        Deliberately empty. The alternative is a spinner or an "opening…"
        line, which is itself a thing that appears and then goes — for a wait
        that is normally one request on the same machine. An empty stage under
        a subnav that is already drawn reads as the page still arriving.
      -->
    {:else if readerMode}
      <!--
        [P40]. Not the preview modal and not the editor with its controls
        turned off: the timeline, rendered, with nothing around it that writes.
        The same iframe and the same postMessage as the preview — a reader
        should see exactly what a visitor would — mounted here instead of in a
        dialog, because there is nothing behind it to go back to.
      -->
      <div class="reader-stage">
        <div class="reader-stage__player">
          <iframe
            bind:this={previewIframeEl}
            src={previewUrl}
            title={timelineTitle || 'Timeline'}
            class="preview-iframe"
            onload={() => (previewIframeReady = true)}
            allowfullscreen
          ></iframe>
        </div>
      </div>
    {:else if showEventList}
      <div class="eventlist-panel">
        <EventList
          {titleEvent}
          {entries}
          {selectedId}
          panelId="event-editor-panel"
          {deletedItem}
          {deletedItemLeaving}
          onselect={(id) => { onselect(id); showEventList = false; }}
          onadd={() => { onadd(); showEventList = false; }}
          onaddtitle={() => { onaddtitle(); showEventList = false; }}
          ondelete={ondelete}
          onundo={onundo}
        />
      </div>
    {/if}
    <!--
      `chromeHeld`, not `!readerMode`: while the role is unknown this block is
      the editor, and rendering it early is how a reader got a slide list and
      an empty-timeline prompt for a frame. See `roleUnknown`.
    -->
    {#if !chromeHeld}
    <aside class="app-sidebar">
      <EventList
        {titleEvent}
        {entries}
        {selectedId}
        panelId="event-editor-panel"
        {deletedItem}
        {deletedItemLeaving}
        onselect={onselect}
        onadd={onadd}
        onaddtitle={onaddtitle}
        ondelete={ondelete}
        onundo={onundo}
      />
    </aside>

    <div
      class="app-editor"
      id="event-editor-panel"
      role="tabpanel"
      aria-labelledby={selectedId ? `filmstrip-tab-${selectedId}` : undefined}
      tabindex="0"
    >
      {#if selectedEvent !== null}
        {#key selectedId}
          <EventEditor
            event={selectedEvent}
            isTitle={isEditingTitle}
            index={isEditingTitle ? undefined : entries.findIndex(e => e.key === selectedId)}
            takenIds={otherSlideIds}
            onchange={onupdate}
            ondelete={() => selectedId && ondelete(selectedId)}
            {headlineFragment}
            {bodyFragment}
            {documentRevision}
            collabId={mediaRoom}
          />
        {/key}
      {:else if isTimelineEmpty}
        <div class="editor-empty">
          <div class="editor-empty__inner">
            <p class="intro">Get started by adding slides to your timeline.</p>
            {#if titleEvent === null}
              <button class="button button-secondary" onclick={onaddtitle}>+ Add title slide</button>
            {/if}
            <button class="button button-primary" onclick={onadd}>+ Add first event</button>
          </div>
        </div>
      {:else}
        <!--
          Slides exist; none is open. This used to show the same "get started"
          invitation as an empty timeline, because the branch was keyed on
          selection rather than on the document — which is merely odd with one
          author and exactly wrong for a collaborator, whose first sight of a
          timeline somebody else filled would be an offer to start it. [P32].
        -->
        <div class="editor-empty">
          <div class="editor-empty__inner">
            <p class="intro">Choose a slide on the left to edit it.</p>
          </div>
        </div>
      {/if}
    </div>
    {/if}
  </main>


</div>

<style>
  /* box-sizing and html/body/app height are set in index.html or main.ts, not here */

  .editor-shell {
    display: flex;
    flex-direction: column;
    height: 100vh;
    font-family: 'Apres RE', system-ui, sans-serif;
    background: #f8f8f8;
  }

  /* ── Sub-nav ─────────────────────────────────────────────────── */
  .subnav {
    display: flex;
    align-items: center;
    padding: 0 1.25rem;
    gap: 0.75rem;
    background: #e5e7eb;
    border-bottom: 1px solid #d1d5db;
    min-height: 38px;
  }

  .subnav button { margin-bottom: 0; text-transform: none; font-weight: normal; }

  .btn-back {
    background: transparent;
    border: 1px solid #9ca3af;
    color: #374151;
    padding: 0.2rem 0.6rem;
    font-size: 0.8rem;
    font-family: inherit;
    cursor: pointer;
    border-radius: 2px;
    white-space: nowrap;
  }
  .btn-back:hover { border-color: #374151; color: #111; }

  .subnav-divider { color: #9ca3af; user-select: none; }

  .subnav-title-btn {
    font-size: 0.85rem;
    color: #374151;
    font-weight: 400;
    letter-spacing: 0.02em;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    flex: 1;
    min-width: 0;
    max-width: 340px;
    background: none;
    border: 1px solid transparent;
    border-radius: 2px;
    padding: 0.15rem 0.35rem;
    cursor: text;
    font-family: inherit;
    text-align: left;
  }
  .subnav-title-btn:hover { border-color: #9ca3af; background: #fff; }

  .subnav-title-btn { display: flex; align-items: center; gap: 0.25rem; }

  .title-text {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    flex: 1;
    min-width: 0;
  }

  .title-pencil {
    font-size: 0.9rem;
    opacity: 0.35;
    flex-shrink: 0;
    margin-left: auto;
    display: inline-block;
    transform: scaleX(-1);
  }
  .subnav-title-btn:hover .title-pencil { opacity: 0.65; }

  .subnav-title-input {
    font-size: 0.85rem;
    color: #111;
    font-weight: 400;
    font-family: inherit;
    letter-spacing: 0.02em;
    flex: 1;
    min-width: 0;
    max-width: 340px;
    border: 1px solid #374151;
    border-radius: 2px;
    padding: 0.15rem 0.35rem;
    background: #fff;
    outline: none;
  }

  .warn-back {
    font-size: 0.75rem;
    color: #92400e;
    white-space: nowrap;
    flex-shrink: 0;
  }

  .subnav-actions { margin-left: auto; display: flex; align-items: center; gap: 0.5rem; }
  .subnav-actions button { white-space: nowrap; }

  .subnav-auth { display: flex; align-items: center; }

  /* ── Events button (mobile only) ─────────────────────────────── */
  .btn-events {
    display: none;
    background: #e5e7eb;
    border: 1px solid #9ca3af;
    color: #374151;
    padding: 0.25rem 0.6rem;
    font-size: 0.8rem;
    font-family: inherit;
    font-weight: normal;
    text-transform: none;
    cursor: pointer;
    border-radius: 2px;
    margin: 0;
    white-space: nowrap;
  }
  .btn-events:hover { background: #d1d5db; }

  /* ── Event list panel ────────────────────────────────────────── */
  .eventlist-panel {
    background: #fff;
    overflow-y: auto;
  }

  .btn-preview {
    background: #df4e13;
    border: 1px solid #df4e13;
    color: #fff;
    padding: 0.25rem 0.75rem;
    font-size: 0.8rem;
    font-family: inherit;
    cursor: pointer;
    border-radius: 2px;
    position: relative;
  }
  .btn-preview:hover { background: #c44310; border-color: #c44310; }

  .btn-settings {
    display: inline-flex;
    align-items: center;
    gap: 0.35em;
    background: #e5e7eb;
    border: 1px solid #9ca3af;
    color: #374151;
    padding: 0.25rem 0.75rem;
    font-size: 0.8rem;
    font-family: inherit;
    cursor: pointer;
    border-radius: 2px;
  }
  .btn-settings:hover { background: #d1d5db; }

  .btn-publish {
    background: #24a549;
    border: 1px solid #1f9040;
    color: #fdfffd;
    padding: 0.25rem 0.75rem;
    font-size: 0.8rem;
    font-family: inherit;
    cursor: pointer;
    border-radius: 2px;
  }
  .btn-publish:hover:not(:disabled) { background: #1f9040; }
  .btn-publish:disabled { opacity: 0.35; cursor: default; }

  /*
   * Both subnav drawers, one rule. Orangeline styles every <button> with its
   * own padding and font-size, so a control without an explicit size here does
   * not inherit its neighbours' — it inherits Orangeline's, and stands a head
   * taller than everything beside it.
   */
  .btn-share,
  .btn-collab {
    padding: 0.25rem 0.75rem;
    font-size: 0.8rem;
  }
  .btn-share[aria-pressed="true"],
  .btn-collab[aria-pressed="true"] { filter: brightness(0.85); }

  .publish-status {
    font-size: 0.78rem;
    color: #15803d;
    white-space: nowrap;
  }

  /*
   * Anything that did not publish. Amber rather than the success green, and
   * allowed to wrap: a refusal has a reason to give, and `nowrap` pushed the
   * Publish, Share and account controls off the end of the subnav entirely —
   * so the one message telling you something needs deciding also took away
   * everything you could do about it.
   */
  .publish-status--warn {
    color: #b45309;
    white-space: normal;
    max-width: 32ch;
    line-height: 1.25;
  }

  /*
   * A collaborator's unpublished work. Amber like a refusal, because it is the
   * same news — something is not public yet — but `nowrap`, since this one is
   * a state rather than a reason and has nothing to explain.
   */
  .publish-status--pending {
    color: #b45309;
    white-space: nowrap;
  }

  /*
   * Shaped like the buttons either side of it. The first attempt stripped the
   * chrome so it still read as the status text it replaced, which left one
   * bare run of text in a row of bordered controls — it looked like something
   * had failed to render. The chassis is `.btn-settings`, down to the padding:
   * an outlined amber button sat next to the orange Preview read as a weaker
   * sibling of it, an action competing with the actions. Grey puts it back
   * among the quiet controls and leaves the amber on the label, which is the
   * only part that is telling you something.
   *
   * `.subnav button` already drops Orangeline's margin, text-transform and
   * weight; `text-shadow` is the one it does not.
   */
  .btn-why {
    background: #e5e7eb;
    border: 1px solid #9ca3af;
    color: #b45309;
    padding: 0.25rem 0.75rem;
    font-size: 0.8rem;
    font-family: inherit;
    cursor: pointer;
    border-radius: 2px;
    white-space: nowrap;
    text-shadow: none;
  }
  .btn-why:hover { background: #d1d5db; }
  .btn-why[aria-expanded="true"] { background: #d1d5db; }

  /*
   * One line in the sheet Share and Collaborate open into, so it inherits the
   * dark panel rather than introducing a pale one. Capped: a full-width line
   * of 0.85rem text across a desktop subnav is a long way for an eye to go
   * back on, and there are only two sentences.
   */
  .why-note {
    margin: 0;
    color: #d8dcdf;
    font-size: 0.85rem;
    line-height: 1.45;
    max-width: 62ch;
  }
  /* Its own line: the answer first, then what it means for your work. */
  .why-note__lede {
    display: block;
    color: #fff;
    font-weight: 600;
  }

  .sync-note {
    display: flex;
    align-items: baseline;
    gap: 0.75rem;
    padding: 0.5rem 1.25rem;
    background: #eef3f8;
    border-bottom: 1px solid #d3dde6;
    font-size: 0.82rem;
    color: #2d4356;
  }

  /*
   * Borrowed from .collab-note rather than a third red: both say the same
   * thing — what you are doing is not reaching where you think it is.
   */
  .sync-note--alarm {
    background: #fdecea;
    border-bottom-color: #f5c6c0;
    color: #611a15;
  }

  /*
   * The same line as .fork-note and .sync-note, in the register that says
   * something is wrong rather than pending: nothing this person types is
   * reaching anybody.
   */
  .reader-owner {
    font-size: 0.82rem;
    color: #b9bdc1;
    white-space: nowrap;
  }

  .reader-badge {
    padding: 0.2rem 0.6rem;
    border: 1px solid #3a3d40;
    border-radius: 999px;
    font-size: 0.78rem;
    color: #b9bdc1;
    white-space: nowrap;
  }

  .subnav-title-btn--static {
    cursor: default;
  }

  .collab-note {
    display: flex;
    align-items: baseline;
    gap: 0.75rem;
    padding: 0.5rem 1.25rem;
    background: #fdecea;
    border-bottom: 1px solid #f5c6c0;
    font-size: 0.82rem;
    color: #611a15;
  }

  /* Waiting is not an alarm. Same shelf, same height, no red: a gap that is
     about to close should not look like the one that will not. */
  .collab-note--waiting {
    background: #f3f4f6;
    border-bottom-color: #d1d5db;
    color: #374151;
  }

  .collab-note__action {
    margin: 0 0 0 auto;
    padding: 0.2rem 0.6rem;
    background: #fff;
    border: 1px solid #e0a9a2;
    border-radius: 4px;
    font: inherit;
    color: #611a15;
    cursor: pointer;
    white-space: nowrap;
  }

  .collab-note__action:hover {
    background: #fff6f5;
  }

  /*
   * Distinct from .sync-note on purpose: that reports something that already
   * happened, this one is work still waiting. Warmer, and with no dismiss.
   */
  .fork-note {
    display: flex;
    align-items: baseline;
    gap: 0.75rem;
    padding: 0.5rem 1.25rem;
    background: #fdf6e3;
    border-bottom: 1px solid #e8dcb8;
    font-size: 0.82rem;
    color: #6b5420;
  }

  /* Nothing outstanding: a loose end to tidy, not a warning. */
  .fork-note--settled {
    background: #f3f5f7;
    border-bottom-color: #dde3e8;
    color: #4a5560;
  }

  .fork-note__action {
    margin: 0 0 0 auto;
    padding: 0.2rem 0.6rem;
    background: #fff;
    border: 1px solid #d9c893;
    border-radius: 4px;
    font: inherit;
    font-size: 0.78rem;
    color: #6b5420;
    text-transform: none;
    text-shadow: none;
    cursor: pointer;
  }

  .fork-note__action:hover,
  .fork-note__action:focus-visible {
    background: #fbf0d4;
    border-color: #c0ab6d;
  }

  .sync-note__action {
    margin: 0 0 0 auto;
    padding: 0.2rem 0.6rem;
    flex: none;
    background: #fff;
    border: 1px solid #b7c6d4;
    border-radius: 4px;
    font: inherit;
    font-size: 0.78rem;
    color: #2d4356;
    text-transform: none;
    text-shadow: none;
    cursor: pointer;
  }

  .sync-note__action:hover,
  .sync-note__action:focus-visible {
    background: #e3ecf4;
    border-color: #8ea4b8;
  }

  .sync-note__action ~ .sync-note__close {
    margin-left: 0;
  }

  .sync-note__close {
    /* `auto` only when it is alone; the action takes it otherwise. */
    margin: 0 0 0 auto;
    padding: 0 0.25rem;
    background: none;
    border: 0;
    color: inherit;
    font-size: 1rem;
    line-height: 1;
    cursor: pointer;
    text-shadow: none;
  }

  /* ── Publish drawer ──────────────────────────────────────────── */
  .share-panel {
    background: #1a1c1e;
    border-bottom: 1px solid #2a2c2e;
    padding: 1rem 1.25rem;
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    overflow-y: auto;
    min-width: 0;
    min-height: 0;
  }

  .share-section {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    padding: 0.75rem;
    background: #222426;
    border-radius: 4px;
    border: 1px solid #2e3033;
  }

  .share-section-row {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
  }

  .share-section-row > .share-section {
    flex: 1 1 280px;
  }

  .share-section__title {
    font-size: 0.75rem;
    font-weight: 600;
    color: #e5e7eb;
    margin: 0;
    text-transform: uppercase;
    letter-spacing: 0.06em;
  }

  .share-section__body {
    font-size: 0.78rem;
    color: #9ca3af;
    margin: 0;
    line-height: 1.5;
  }

  .share-section__body strong { color: #d1d5db; font-weight: 600; }

  .share-section__warn {
    font-size: 0.78rem;
    color: #fbbf24;
    margin: 0 0 0.5rem;
    font-weight: 600;
  }

  .share-code-row {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    margin-top: 0.25rem;
  }

  .share-code-label {
    font-size: 0.65rem;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: #6b7280;
    white-space: nowrap;
    flex-shrink: 0;
  }

  .share-code {
    font-size: 0.7rem;
    color: #a3e635;
    background: #111;
    padding: 0.2rem 0.4rem;
    border-radius: 2px;
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: 'Courier New', monospace;
  }

  .btn-copy {
    background: transparent;
    border: 1px solid #444;
    color: #888;
    padding: 0.15rem 0.5rem;
    font-size: 0.72rem;
    font-family: inherit;
    cursor: pointer;
    border-radius: 2px;
    white-space: nowrap;
    flex-shrink: 0;
  }
  .btn-copy:hover { border-color: #888; color: #fff; }

  .btn-download {
    align-self: flex-start;
    background: transparent;
    border: 1px solid #4b5563;
    color: #d1d5db;
    padding: 0.2rem 0.6rem;
    font-size: 0.78rem;
    font-family: inherit;
    cursor: pointer;
    border-radius: 2px;
    margin-top: auto;
  }
  .btn-download:hover { border-color: #9ca3af; color: #fff; }

  /* ── Main two-column ─────────────────────────────────────────── */
  .app-main {
    display: grid;
    grid-template-columns: 200px minmax(0, 1fr);
    overflow: hidden;
    flex: 1;
    min-height: 0;
  }

  /*
   * The reader's screen: the timeline and nothing else. Deliberately not the
   * editor grid — no sidebar column to leave empty, because an empty column
   * is a missing thing rather than an absent one.
   *
   * It has to follow `.app-main`, not precede it: same specificity, so source
   * order decides, and written above it the grid won and put the whole player
   * in the 200px sidebar track.
   */
  .app-main--reader {
    display: block;
    overflow: auto;
    background: #0e1012;
  }

  .reader-stage {
    display: flex;
    justify-content: center;
    padding: 1.25rem;
    min-height: 100%;
    box-sizing: border-box;
  }

  .reader-stage__player {
    flex: 1 1 auto;
    max-width: 1200px;
    display: flex;
    /* The player sizes itself to its box; without a height it collapses. */
    min-height: 32rem;
  }

  .reader-stage__player .preview-iframe {
    flex: 1 1 auto;
    border: 1px solid #2a2c2e;
    border-radius: 6px;
    background: #fff;
  }

  /*
   * Says the role rather than marking the absences. Everything a reader
   * cannot do is simply not there, which is quiet enough to read as a bug;
   * this is the one place the mode is named.
   */

  .app-sidebar {
    background: #fff;
    border-right: 1px solid #e8e8e8;
    overflow-y: auto;
  }

  .app-editor {
    overflow-y: auto;
    overflow-x: hidden;
    min-width: 0;
    background: #fff;
  }

  /* ── Empty state ─────────────────────────────────────────────── */
  .editor-empty {
    display: flex;
    align-items: center;
    justify-content: center;
    height: 100%;
    padding: 2rem;
  }

  .editor-empty__inner {
    text-align: center;
    max-width: 320px;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.75rem;
  }

  .editor-empty__inner .intro { font-size: 1.1rem; font-weight: 600; color: #1d1f21; margin: 0; }
  .editor-empty__inner p { color: #646464; margin: 0; font-size: 0.9rem; }

  /* ── Preview modal ───────────────────────────────────────────── */
  .preview-backdrop {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.75);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 200;
    padding: 2rem;
    box-sizing: border-box;
  }

  .preview-box {
    width: min(1200px, 100%);
    height: min(800px, 100%);
    background: #111;
    display: grid;
    grid-template-rows: auto 1fr;
    border-radius: 4px;
    overflow: hidden;
    box-shadow: 0 24px 64px rgba(0, 0, 0, 0.6);
  }

  .preview-box__chrome {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    padding: 0.25rem 1rem;
    min-height: 32px;
    background: #1d1f21;
    border-bottom: 2px solid #df4e13;
    flex-shrink: 0;
    box-sizing: border-box;
  }
  /* Orangeline's global button style adds a margin-bottom to every <button>;
     reset it here since these buttons live outside .subnav's own reset. */
  .preview-box__chrome button { margin: 0; }

  .preview-drawer__label {
    font-size: 0.72rem;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: #9ca3af;
  }

  .preview-drawer__warn {
    font-size: 0.72rem;
    color: #fbbf24;
  }

  .preview-chrome-right {
    display: flex;
    align-items: center;
    gap: 0.35rem;
    margin-left: auto;
  }

  /*
   * The settings toggle and the preview's close button used to sit adjacent,
   * and once the settings panel opened beneath it the close button read as
   * that panel's dismiss control — one mis-click away from losing the whole
   * preview. The panel now carries its own close, and these two are separated
   * and labeled so neither is mistaken for the other.
   */
  .preview-chrome-sep {
    width: 1px;
    align-self: stretch;
    margin: 0 0.4rem;
    background: #3a3a3a;
  }

  .preview-drawer__close {
    background: none;
    border: 1px solid #444;
    color: #9ca3af;
    font-size: 0.75rem;
    font-family: inherit;
    padding: 0.1rem 0.4rem;
    cursor: pointer;
    border-radius: 2px;
    line-height: 1.4;
  }
  .preview-drawer__close:hover { border-color: #9ca3af; color: #fff; }

  .preview-size-presets {
    display: flex;
    gap: 0.25rem;
    margin-left: auto;
  }

  .preview-size-btn {
    background: none;
    border: 1px solid #444;
    color: #9ca3af;
    font-size: 0.7rem;
    font-family: inherit;
    padding: 0.15rem 0.45rem;
    cursor: pointer;
    border-radius: 2px;
    white-space: nowrap;
  }
  .preview-size-btn:hover { border-color: #9ca3af; color: #fff; }
  .preview-size-btn.active { background: #13a4df; border-color: #13a4df; color: #fff; }

  /* Pill shape, not the presets' rectangle — stays visually distinct from the
     presets regardless of state. Shape never changes between rest/active/hover,
     only color, so toggling it doesn't visually jump. */
  .preview-settings-toggle {
    background: rgba(19, 164, 223, 0.14);
    border: 1px solid #13a4df;
    color: #6dcdf0;
    font-size: 0.7rem;
    font-weight: 600;
    font-family: inherit;
    padding: 0.2rem 0.75rem;
    cursor: pointer;
    border-radius: 999px;
    white-space: nowrap;
    transition: background-color 0.15s ease, color 0.15s ease;
  }
  .preview-settings-toggle:hover { background: rgba(19, 164, 223, 0.28); color: #fff; }
  .preview-settings-toggle.active { background: #13a4df; color: #fff; }

  .preview-box__stage {
    position: relative;
    display: flex;
    overflow: hidden;
    min-height: 0;
  }

  .preview-box__player {
    position: relative;
    flex: 1 1 auto;
    min-width: 0;
    height: 100%;
  }
  .preview-box__player.sized {
    flex: 0 0 auto;
    margin: 0 auto;
  }

  /* Floats on top of the player rather than shrinking it, so opening settings
     doesn't change the width being previewed (defeats device-size testing). */
  .preview-box__settings {
    position: absolute;
    top: 0;
    right: 0;
    bottom: 0;
    width: 240px;
    box-shadow: -8px 0 24px rgba(0, 0, 0, 0.45);
    z-index: 6;
  }

  .preview-resize-handle {
    position: absolute;
    top: 0;
    right: -4px;
    bottom: 0;
    width: 8px;
    cursor: ew-resize;
    z-index: 5;
    touch-action: none;
  }
  .preview-resize-handle::after {
    content: '';
    position: absolute;
    top: 50%;
    right: 2px;
    width: 3px;
    height: 32px;
    margin-top: -16px;
    background: #555;
    border-radius: 2px;
  }
  .preview-resize-handle:hover::after { background: #13a4df; }

  .preview-iframe {
    width: 100%;
    height: 100%;
    border: none;
    display: block;
  }

  /* ── Responsive ──────────────────────────────────────────────── */
  @media (max-width: 640px) {
    .editor-shell { height: 100dvh; }

    /* Subnav: back+title on row 1, actions on row 2 */
    .subnav {
      flex-wrap: wrap;
      padding: 0.2rem 0.75rem;
      min-height: unset;
      gap: 0.2rem 0.5rem;
    }

    .subnav-divider { display: none; }

    .subnav-title-btn,
    .subnav-title-input { max-width: none; }

    /* Auth stays in row 1, pushed right */
    .subnav-auth {
      order: 1;
      margin-left: auto;
    }

    /* Actions wrap to row 2 */
    .subnav-actions {
      order: 2;
      margin-left: 0;
      width: 100%;
      border-top: 1px solid #d1d5db;
      padding: 0.2rem 0;
      gap: 0.35rem;
      overflow-x: auto;
    }

    /* Trim button labels so the row stays on one line rather than wrapping */
    .btn-settings__label { display: none; }
    .btn-share__arrow { display: none; }
    .subnav-actions button { padding-left: 0.5rem; padding-right: 0.5rem; }

    /* Hide sidebar — event list lives in the subnav dropdown */
    .app-sidebar { display: none; }
    .app-main { grid-template-columns: 1fr; }

    .btn-events { display: block; }

    /* When publish is open, hide main and let the drawer fill the remaining space */
    .show-share .app-main { display: none; }
    .show-share .share-panel { flex: 1; }

    /* Event list overlays left half of main */
    .app-main { position: relative; }
    .eventlist-panel {
      position: absolute;
      left: 0;
      top: 0;
      width: 50%;
      height: 100%;
      border-right: 1px solid #e8e8e8;
      box-shadow: 4px 0 12px rgba(0, 0, 0, 0.12);
      z-index: 5;
    }

    /* Fix Orangeline uppercase on empty-state buttons */
    .editor-empty__inner .button {
      text-transform: none;
      margin: 0;
      width: 100%;
    }

    /* Preview: device presets/drag handle are meaningless on an already
       phone-width editor — hide them and stack the settings panel instead
       of squeezing the player into a sliver. */
    .preview-backdrop { padding: 0; }
    .preview-box { border-radius: 0; }
    .preview-size-presets { display: none; }
    .preview-resize-handle { display: none; }
    .preview-box__player.sized { width: auto !important; }

    /* A floating panel would cover almost the whole phone-width preview, so
       put it back in normal flow, stacked below the player. */
    .preview-box__stage.settings-open {
      flex-direction: column;
    }
    .preview-box__settings {
      position: static;
      width: auto;
      box-shadow: none;
      flex: 0 0 auto;
      max-height: 45%;
    }
  }
</style>
