<script lang="ts">
  /**
   * What somebody sees when they open an invitation without being signed in.
   *
   * This replaces the editor rather than sitting above it, which is the point.
   * A collaboration session attaches no local persistence and cannot reach the
   * server without an identity, so an editor shown here is one whose every
   * keystroke goes nowhere and is not even kept in this browser. A banner over
   * a working-looking editor invites exactly that.
   *
   * It also says what the invitation is tied to. Access is granted to an
   * account, so signing in as the wrong one gets a refusal that otherwise
   * reads as "the link is broken".
   */
  import { signIn } from '../lib/atproto.svelte.ts';

  interface Props {
    /** Why joining failed, when the reason is worth repeating here. */
    reason?: string | null;
  }

  let { reason = null }: Props = $props();

  let handle = $state('');
  let submitting = $state(false);

  /**
   * The form is here rather than behind the account button.
   *
   * On every other screen signing in is something you may want; on this one it
   * is the only thing to do, and putting the single next step behind a click
   * that looks like a menu makes people hunt for it. `restoreView` is 'editor'
   * because the room survives the redirect and reopens there.
   */
  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (!handle.trim() || submitting) return;
    submitting = true;
    try {
      await signIn(handle.trim(), 'editor');
    } finally {
      submitting = false;
    }
  }
</script>

<main class="invite">
  <div class="invite__card">
    <h1 class="invite__heading">You've been invited to edit a timeline</h1>

    <p class="invite__body">
      Sign in with your Atmosphere account to open it. Whoever invited you
      granted access to a particular account, so sign in as the one they
      invited — another will be turned away.
    </p>

    <form class="invite__form" onsubmit={submit}>
      <label class="invite__label" for="invite-handle">Your handle</label>
      <div class="invite__row">
        <input
          id="invite-handle"
          class="invite__input"
          bind:value={handle}
          placeholder="you.bsky.social"
          autocomplete="username"
          disabled={submitting}
        />
        <button class="button button-primary" type="submit" disabled={submitting || !handle.trim()}>
          {submitting ? 'Signing in…' : 'Sign in'}
        </button>
      </div>
    </form>

    <p class="invite__quiet">
      Don't have an account? You'll need one of your own first; an invitation
      doesn't create it.
    </p>

    {#if reason}
      <p class="invite__reason" role="alert">{reason}</p>
    {/if}
  </div>
</main>

<style>
  .invite {
    display: flex;
    align-items: center;
    justify-content: center;
    min-height: 60vh;
    padding: 2rem 1.25rem;
  }

  .invite__card {
    max-width: 32rem;
    display: flex;
    flex-direction: column;
    gap: 0.9rem;
  }

  .invite__heading {
    margin: 0;
    font-size: 1.35rem;
    line-height: 1.25;
  }

  .invite__body {
    margin: 0;
    line-height: 1.55;
  }

  .invite__quiet {
    margin: 0;
    font-size: 0.88rem;
    color: #5a6670;
  }

  .invite__form {
    display: flex;
    flex-direction: column;
    gap: 0.3rem;
  }

  .invite__label {
    font-size: 0.8rem;
    color: #5a6670;
  }

  .invite__row {
    display: flex;
    gap: 0.5rem;
    align-items: center;
  }

  .invite__input {
    flex: 1 1 16rem;
    min-width: 0;
    padding: 0.4rem 0.55rem;
    border: 1px solid #d0d7dd;
    border-radius: 4px;
    font: inherit;
  }

  .invite__reason {
    margin: 0;
    font-size: 0.88rem;
    color: #611a15;
  }
</style>
