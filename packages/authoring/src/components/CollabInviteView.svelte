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
  import AuthButton from './AuthButton.svelte';

  interface Props {
    /** Why joining failed, when the reason is worth repeating here. */
    reason?: string | null;
  }

  let { reason = null }: Props = $props();
</script>

<main class="invite">
  <div class="invite__card">
    <h1 class="invite__heading">You've been invited to edit a timeline</h1>

    <p class="invite__body">
      Sign in with your Atmosphere account to open it. Whoever invited you
      granted access to a particular account, so sign in as the one they
      invited — another will be turned away.
    </p>

    <div class="invite__action">
      <AuthButton restoreView="editor" />
    </div>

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

  /* The button sets its own size; this only stops it stretching full width. */
  .invite__action {
    display: flex;
  }

  .invite__reason {
    margin: 0;
    font-size: 0.88rem;
    color: #611a15;
  }
</style>
