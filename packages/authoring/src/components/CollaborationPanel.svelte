<script lang="ts">
  /**
   * Promoting a timeline, and saying who may edit it.
   *
   * The copy here is [P7]: promotion is explicit, and the author is told what
   * it means before it happens. "Invite someone" quietly meaning "put my draft
   * on Knight Lab's servers" is defensible in a design document and
   * indefensible in a screenshot, so the three facts an author needs — the
   * draft leaves this browser, the published timeline is untouched, and solo
   * timelines are unaffected — are on the screen rather than in a help page.
   */
  import { getAuthState, resolveHandle, handleForDid, cachedHandle, rememberHandle } from '../lib/atproto.svelte.ts';
  import { promote, setCollaborator, removeCollaborator, type Role } from '../lib/collabApi.ts';

  interface Props {
    /** The id this timeline was promoted under, or null if it has not been. */
    collabId: string | null;
    /** Who may edit, by DID. Empty is normal — a promoted timeline need have nobody. */
    collaborators: Record<string, Role>;
    /**
     * Who owns this room.
     *
     * Never an entry in `collaborators` — ownership is a property of the
     * timeline, not a role someone was given ([P22]). But the heading asks who
     * can edit, and the owner plainly can, so the list composes the two rather
     * than reporting the data structure.
     */
    owner?: string | null;
    /** The owner has deleted their copy and gone — Stage 7. */
    ownerLeft?: boolean;
    /** Whether this account may change the list. The owner, and only them. */
    canInvite?: boolean;
    /** The link that gets an invited person into this room, once promoted. */
    inviteUrl?: string | null;
    onpromoted: (collabId: string, owner: string) => void;
    /** The owner ending the room. Absent for anyone who is not the owner. */
    onunshare?: () => Promise<void>;
    oncollaborators: (collaborators: Record<string, Role>) => void;
  }

  let { collabId, collaborators, ownerLeft = false, owner = null, canInvite = false, inviteUrl = null, onpromoted, onunshare, oncollaborators }: Props = $props();

  const auth = $derived(getAuthState());
  const signedIn = $derived(auth.status === 'signed-in');

  /**
   * Which row is the reader's own.
   *
   * The list names everyone by handle, and a handle you chose is not always a
   * handle you recognise at a glance in a column of them — least of all the
   * owner's row, which a collaborator reads as "somebody else" by default.
   */
  const myDid = $derived(auth.status === 'signed-in' ? auth.agent.did ?? null : null);

  /**
   * Handles for the DIDs on the list, resolved as they appear.
   *
   * A DID is the right thing to store and the wrong thing to show — nobody
   * recognises one. Resolution is best-effort and the row falls back to the
   * DID, so a renamed or unreachable account degrades to something ugly and
   * correct rather than to a blank.
   */
  let handles = $state<Record<string, string>>({});
  const shown = (did: string): string => handles[did] ?? cachedHandle(did) ?? did;

  $effect(() => {
    for (const did of [...(owner ? [owner] : []), ...Object.keys(collaborators)]) {
      if (handles[did]) continue;
      void handleForDid(did).then((found) => {
        if (found) handles = { ...handles, [did]: found };
      });
    }
  });

  let busy = $state(false);
  let error = $state<string | null>(null);
  let handle = $state('');

  let handleInput = $state<HTMLInputElement | null>(null);
  let handleFocused = false;

  /**
   * Put the caret where the next thing will be typed.
   *
   * Opening this sheet is almost always the first half of inviting somebody,
   * and the handle usually arrives by paste.
   *
   * Once, not on every change: re-rendering the list happens on every invite
   * and must not snatch the caret back mid-word. But not on mount either,
   * which is what this used to do — arriving here by clicking "Invite
   * collaborators" mounts the field while promotion is still in flight, so it
   * is `disabled`, and focusing a disabled input does nothing. Waiting for it
   * to be usable is the difference between the two ways in behaving alike.
   */
  $effect(() => {
    if (!handleInput) { handleFocused = false; return; }
    if (busy || handleFocused) return;
    handleFocused = true;
    handleInput.focus();
  });
  let copied = $state(false);

  /**
   * The link only works for somebody already on the list.
   *
   * Access is granted to an account, not to whoever holds the URL, so a link
   * sent before anyone is invited gets its recipient refused — and the author
   * finds out from them, not from here. Offering it is the mistake; the
   * control stays visible and inert so it is clear what it is waiting for.
   */
  const linkUsable = $derived(Object.keys(collaborators).length > 0);

  async function copyInvite() {
    if (!inviteUrl) return;
    try {
      await navigator.clipboard.writeText(inviteUrl);
      copied = true;
      setTimeout(() => (copied = false), 1500);
    } catch {
      error = 'Could not copy the link — select it and copy by hand.';
    }
  }
  let role = $state<Role>('write');

  async function run(work: () => Promise<void>) {
    busy = true;
    error = null;
    try {
      await work();
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
    } finally {
      busy = false;
    }
  }

  /**
   * Armed before it fires, rather than a browser `confirm()`.
   *
   * Un-sharing deletes other people's work off a server and cannot be undone,
   * so it needs a deliberate second action. It needs the *consequences* beside
   * it even more, and a native confirm cannot carry four lines of them — which
   * is the part a reader actually needs, since "stop sharing" sounds reversible
   * and is not.
   */
  let armed = $state(false);

  const stopSharing = () =>
    run(async () => {
      await onunshare?.();
      armed = false;
    });

  const share = () =>
    run(async () => {
      const { newCollabId } = await import('../lib/collabApi.ts');
      const id = newCollabId();
      const { owner } = await promote(id);
      onpromoted(id, owner);
    });

  const invite = () =>
    run(async () => {
      // Inviting one person is usually inviting two. Re-arming the effect
      // above puts the caret back in the field once the request lets go of
      // it — on the way out as much as on the way in, since a handle that
      // did not resolve is a typo somebody wants to fix where they typed it.
      handleFocused = false;
      const typed = handle.trim();
      const did = await resolveHandle(typed);
      if (!did) {
        error = `No account found for "${typed}".`;
        return;
      }
      // We already know what they are called; no need to ask the network back.
      if (!typed.startsWith('did:')) rememberHandle(did, typed);
      oncollaborators(await setCollaborator(collabId!, did, role));
      handle = '';
    });

  /**
   * Change what somebody may do, from the row itself.
   *
   * The same call as an invitation — the server overwrites the entry — so the
   * only thing this adds is saying so on screen. Without it the mechanic
   * exists and is invisible: the owner would have to invite the person again
   * with the other setting and hope that is what it does.
   */
  const setRole = (did: string, next: Role) =>
    run(async () => {
      oncollaborators(await setCollaborator(collabId!, did, next));
    });

  const remove = (did: string) =>
    run(async () => {
      oncollaborators(await removeCollaborator(collabId!, did));
    });
</script>

<section class="collab" aria-label="Collaboration">
  {#if !signedIn}
    <p class="collab__intro">Sign in to work on this timeline with other people.</p>
  {:else if !collabId}
    <h3 class="collab__heading">Work on this with other people</h3>
    <p class="collab__intro">
      To let someone else edit this timeline, its draft has to live on a Knight Lab
      server rather than only in this browser. That is how their changes reach you
      and yours reach them.
    </p>
    <p class="collab__intro collab__intro--quiet">
      Your published timeline is unaffected: it stays in your account, and you are
      still the only person who can publish it. Timelines you work on alone never
      leave this browser.
    </p>
    <!--
      "Invite collaborators" rather than "Share this draft": the second
      collides with the Share drawer, which is about links to the *published*
      timeline. It is also truer to the design — Phase 2 has one trigger for
      promotion, and it is inviting somebody ([P6], Q12).
    -->
    <button class="collab__btn collab__btn--go collab__btn--wide" onclick={share} disabled={busy}>
      {busy ? 'Setting up…' : 'Invite collaborators'}
    </button>
  {:else}
    <!--
      Not "who can edit this": the list holds three kinds of answer — the
      owner, people who can edit, and people who can only read — so a heading
      naming one of them misdescribes the other two.
    -->
    <h3 class="collab__heading">Who has access</h3>
    <ul class="collab__list">
      {#if owner}
        <li class="collab__row">
          <span class="collab__did" title={owner}>{shown(owner)}</span>
          {#if owner === myDid}<span class="collab__you">you</span>{/if}
          <!--
            The sheet listed the owner exactly as before while a banner above
            it said they had deleted the timeline. Both were true of what they
            described and together they read as a contradiction, which is what
            sent Stage 7's [P33] back to be struck.
          -->
          <span class="collab__role">{ownerLeft ? 'Owner · has left' : 'Owner'}</span>
        </li>
      {/if}
      {#each Object.entries(collaborators) as [did, theirRole] (did)}
        <li class="collab__row">
          <span class="collab__did" title={did}>{shown(did)}</span>
          {#if did === myDid}<span class="collab__you">you</span>{/if}
          {#if canInvite}
            <select
              class="collab__select collab__select--row"
              value={theirRole}
              disabled={busy}
              aria-label={`What ${shown(did)} can do`}
              onchange={(e) => setRole(did, (e.currentTarget as HTMLSelectElement).value as Role)}
            >
              <option value="write">Can edit</option>
              <option value="read">Can read</option>
            </select>
            <button class="collab__remove" onclick={() => remove(did)} disabled={busy}>Remove</button>
          {:else}
            <span class="collab__role">{theirRole === 'write' ? 'Can edit' : 'Can read'}</span>
          {/if}
        </li>
      {/each}
    </ul>

    {#if canInvite && Object.keys(collaborators).length === 0}
      <p class="collab__intro collab__intro--quiet">Nobody else yet. Invite someone below.</p>
    {/if}

    {#if canInvite}
    <div class="collab__invite">
      <label class="collab__label" for="collab-handle">Invite by handle</label>
      <!-- Enter is how a one-field form is submitted; the button is the
           visible way to do the same thing, not the only one. -->
      <input
        id="collab-handle"
        class="collab__input"
        bind:value={handle}
        placeholder="someone.bsky.social"
        disabled={busy}
        bind:this={handleInput}
        onkeydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); invite(); } }}
      />
      <select class="collab__select" bind:value={role} disabled={busy} aria-label="What they can do">
        <option value="write">Can edit</option>
        <option value="read">Can read</option>
      </select>
      <button class="collab__btn collab__btn--go" onclick={invite} disabled={busy || !handle.trim()}>
        Invite
      </button>
    </div>
    {/if}
    {#if canInvite && onunshare}
      <div class="collab__danger">
        {#if armed}
          <p class="collab__intro collab__intro--quiet">
            Stopping deletes the shared copy and everything in it from our
            servers, and cuts everyone you invited off from it. What they
            already have stays in their browser — this ends the sharing, it
            does not recall the copies. Images and audio added since you
            shared this — yours as much as anybody else's — live only in the
            shared copy until you publish, so they are deleted too. Publish
            first if you want to keep them. Your own copy of the timeline
            stays here.
          </p>
          <div class="collab__danger-row">
            <button class="collab__btn collab__btn--danger" onclick={stopSharing} disabled={busy}>
              {busy ? 'Stopping…' : 'Yes, stop sharing'}
            </button>
            <button class="collab__remove" onclick={() => (armed = false)} disabled={busy}>
              Cancel
            </button>
          </div>
        {:else}
          <button class="collab__remove" onclick={() => (armed = true)} disabled={busy}>
            Stop sharing this timeline
          </button>
        {/if}
      </div>
    {/if}

    {#if inviteUrl && canInvite && linkUsable}
      <!--
        Inviting someone grants them access; it does not tell them. There is no
        notification channel here by design (coauthoring.md §6.3), so the link
        is the message, and the author sends it however they already talk to
        the person.
      -->
      <div class="collab__invite">
        <label class="collab__label" for="collab-link">Send them this link</label>
        <input id="collab-link" class="collab__input" readonly value={inviteUrl} />
        <button class="collab__btn" onclick={copyInvite}>{copied ? 'Copied' : 'Copy'}</button>
      </div>
      <!--
        Inviting grants access and announces nothing. There is no notification
        channel by design (coauthoring.md §6.3), and until they open the link
        the timeline is not in their list either — so an author who invites and
        waits is waiting for something that will not happen.
      -->
      <p class="collab__intro collab__intro--quiet">
        Inviting doesn’t notify anyone. Send them the link — the timeline won’t
        appear in their own list until they’ve opened it once.
      </p>
    {/if}
  {/if}

  {#if error}
    <p class="collab__error" role="alert">{error}</p>
  {/if}
</section>

<style>
  /*
   * This panel is drawn inside `.share-panel`, which is `#1a1c1e`. It was
   * first written against a light ground and was unreadable there — dark grey
   * body copy and a near-black error line on near-black. The palette below is
   * the drawer's own, taken from the share sections beside it.
   */
  .collab {
    display: flex;
    flex-direction: column;
    gap: 0.6rem;
    /*
     * The drawer is as wide as the window, and nothing here wants to be. Without
     * a cap, a role sitting at `margin-left: auto` ends up an armspan from the
     * handle it describes, and a one-line URL becomes a field the width of a
     * desk. Reading measure, not available space.
     */
    max-width: 44rem;
  }

  .collab__heading {
    margin: 0;
    font-size: 0.75rem;
    font-weight: 600;
    color: #e5e7eb;
    text-transform: uppercase;
    letter-spacing: 0.06em;
  }

  .collab__intro {
    margin: 0;
    font-size: 0.8rem;
    line-height: 1.5;
    color: #d1d5db;
  }

  .collab__intro--quiet {
    color: #9ca3af;
  }

  .collab__list {
    margin: 0;
    padding: 0;
    list-style: none;
    display: flex;
    flex-direction: column;
    gap: 0.3rem;
  }

  .collab__row {
    display: flex;
    align-items: baseline;
    gap: 0.6rem;
    font-size: 0.78rem;
    color: #d1d5db;
  }

  .collab__did {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: #a3e635;
  }

  /* Never truncates with the handle beside it: it is the shorter fact and the
     one that stops the reader skimming past their own row. */
  .collab__you {
    flex: none;
    font-size: 0.68rem;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: #9ca3af;
  }

  /* Both sit where the role belongs, whether it is a label or a control. */
  .collab__select--row {
    margin-left: auto;
    font-size: 0.72rem;
    padding: 0.1rem 0.3rem;
  }

  .collab__role {
    margin-left: auto;
    color: #9ca3af;
    white-space: nowrap;
  }

  /*
   * The proportions of the share sheet's copy buttons, which these sit beside:
   * Orangeline sizes every <button> generously, so anything without an explicit
   * rule here towers over the controls it is grouped with.
   */
  .collab__btn,
  .collab__remove {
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

  .collab__btn:hover:not(:disabled),
  .collab__remove:hover:not(:disabled) { color: #ddd; border-color: #666; }

  /* Invite and promote are the actions this sheet exists for, so they carry
     the accent — at the size of everything around them. */
  .collab__btn--go {
    border-color: #2f6f3f;
    background: #2f6f3f;
    color: #fff;
  }

  .collab__btn--go:hover:not(:disabled) { background: #387f49; color: #fff; border-color: #387f49; }

  .collab__btn--wide { align-self: flex-start; padding: 0.3rem 0.8rem; }

  /* Set apart from the roster above it by a rule rather than by colour: the
     control is quiet until it is armed, and a red button sitting in the sheet
     unprompted reads as a warning about something already wrong. */
  .collab__danger {
    margin-top: 1rem;
    padding-top: 0.75rem;
    border-top: 1px solid #333;
  }

  .collab__danger-row {
    display: flex;
    gap: 0.5rem;
    align-items: center;
  }

  .collab__btn--danger {
    border-color: #7f2f2f;
    background: #7f2f2f;
    color: #fff;
  }

  .collab__btn--danger:hover:not(:disabled) {
    background: #8f3737;
    border-color: #8f3737;
    color: #fff;
  }

  .collab__btn:disabled { opacity: 0.5; cursor: not-allowed; }

  .collab__invite {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    /* Separate axes: the label sits on its own row, so one `gap` would set
       the distance to its own field by the same number that separates the
       controls beside each other. */
    column-gap: 0.4rem;
    row-gap: 0.15rem;
  }

  .collab__label {
    flex-basis: 100%;
    font-size: 0.65rem;
    line-height: 1.2;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: #6b7280;
  }

  .collab__input,
  .collab__select {
    background: #111;
    border: 1px solid #333;
    color: #e5e7eb;
    padding: 0.25rem 0.45rem;
    font-size: 0.75rem;
    font-family: inherit;
    border-radius: 2px;
  }

  .collab__input { flex: 1 1 12rem; min-width: 0; }

  .collab__input::placeholder { color: #6b7280; }

  .collab__input:disabled,
  .collab__remove:disabled,
  .collab__select:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  /*
   * Not the app's accent: on #1a1c1e that orange is the same note as the
   * primary button beside it, so an error read as another thing to press.
   */
  .collab__error {
    margin: 0;
    font-size: 0.78rem;
    color: #fca5a5;
  }
</style>
