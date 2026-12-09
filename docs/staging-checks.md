# Staging checks, 2026-12-08

The live run of the list in [phase2-plan.md](phase2-plan.md). That file says *why* each
one matters; this one is for ticking off while doing them. Fold the results into
[collaboration-findings.md](collaboration-findings.md) and delete this file when the run
is done.

Room A started ~14:23. Eviction check due ~14:58, token boundary ~15:18.

## Room B — the quick ones

- [x] **4. Publish state replication.** Collaborator edits, owner publishes. The
      collaborator's label should go clean with no reload, and back to "Unpublished
      changes" on their next edit. New code, never run outside local dev.
- [x] **5a. Media, small.** Collaborator uploads an image, owner sees it.
      *Passed 2026-12-08 with a 4.7 MB image. Slow, and the UI gave no useful sign of
      it — written up in the findings doc.*
- [x] **5b. Media, large.** *2026-12-08: a 10.8 MB image uploaded with no error and
      no warning, slowly — a 10.8 MB mp3. The owner sees it and can play it, so the
      bytes make the whole round trip. The slowness is the finding, not the size.*
      *The premise was wrong: the inbound body limit is set by the zone's Cloudflare
      plan, not the Workers plan, and is 100 MB on Free and Pro — so 10.8 MB was never
      near it. Over the limit is a 413. Reaching it needs ~100 MB, and with no size
      guard and no progress that would be a very long wait ending in a silent failure.*
- [x] **6. Network drop.** *2026-12-08: FAILED. Wifi off gave "your sign-in needs
      renewing" — `navigator.onLine` was still true, so the alarming branch won.
      Rewritten to need a 401/403 from the PDS before it says that; everything else,
      a thrown fetch included, is now `unreachable`. Re-run after the next deploy.*
      *2026-12-09: PASSED on staging (`index-CUvPJeVm.js`). The offline note is the
      grey one now, and it clears on its own when the network returns.*
      Wifi off mid-edit for a minute, then back. Expect the grey "Can't reach the
      server right now" note with no button, clearing by itself on return, and the
      offline edits merging rather than diverging.
- [ ] **7. Removal mid-session.** Owner removes a collaborator who is typing. Should
      stop cleanly on 4403 rather than retry in silence. This is the close-code path
      that changed today.

## Room A — the ones that need the clock

- [x] **8. Idle eviction (~14:58).** Type in one window after ~35 minutes idle. Does the
      other receive it? This is the check that failed this morning.
- [x] **9. Token boundary (~15:18).** Type again past the 3000-second token. Expect a
      brief "Reconnecting" that clears, with edits still crossing. This is today's 4401
      fix in the wild.
      *2026-12-08: both passed. 8 crossed after 32 minutes idle; 9 crossed after the
      3000-second token, with nothing visible. The message that trips the close is
      discarded by the room, so what carried the edit was Yjs resyncing on the new
      socket — no loss, a moment's delay.*
- [x] **10. Cold start.** Close every room A tab, wait 30 minutes, reopen. Document
      intact, collaborator list and roles right?
      *2026-12-09: PASSED. A fresh timeline was promoted, given a title slide and one
      event, and every tab closed at 10:31; reopened 11:02 with everything as expected.
      An empty room would have proved nothing, which is why it was given content first.*
      *What this does and doesn't show: the document survived 31 minutes with no socket
      attached, which covers hibernation for certain. Whether the DO was also evicted
      from memory is not observable from the client — Cloudflare gives no signal for it
      and the timing is theirs, not ours. So this is evidence the stored state is being
      written and read back, not proof that a cold start was exercised.*

## Found off the list

- [x] **Owner's edits invisible in Safari.** Found on devnet 2026-12-08 while running
      the token-rollover loop. Not a sync fault: incoming edits were deferred while a
      caret sat in a field, and only `focusout` paid the debt — which macOS Safari never
      fires when you click a button. Fixed, and re-tested in Safari on devnet the same
      day: the owner's edits now arrive without a click. See the findings doc.

## Not in this run

Owner-side publishing from an account whose PDS has no blob support. A collaborator
needs none — their media goes to the room's R2, and the owner's publish is what
re-uploads it — so `pds.rip` is fine on the collaborator side and untested on the owner
side.
