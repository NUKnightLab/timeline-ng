# Collaborative editing: what using it turned up

A log, kept apart from [roadmap.md](roadmap.md) because that is what it is. The roadmap says what
we mean to build; this says what we found once two people were in the same timeline — defects,
their causes, the ones still open, and the handful of judgement calls parked rather than guessed
at.

Entries are dated and left in place once written. A finding that was fixed says so rather than
being deleted, because the reason something broke is usually more useful than the fact that it
no longer does — several entries here are the fourth or fifth consequence of one earlier
decision, and that only reads as a pattern if the earlier ones are still visible.

For what stands between this and a pilot, see the opening of
[phase2-plan.md](phase2-plan.md). For the reasoning behind any `[Pn]` tag, see the same file.

---

## Collaboration, noticed while using it (2026-12-01)

From Joe's first real sessions as two accounts. The first three are judgements
about how collaborating should feel, parked rather than guessed at; the last
two are defects, kept here with them because they were found the same way.

**A collaborator may not know they are one.** Nothing on screen says "you are
editing somebody else's timeline" — the absences do the telling: no Publish
button, a Collaborate sheet that only lists. A modest banner would say it
outright. Against: the editor already carries a sync note, a fork note and a
connection note, and a fourth line that is permanently true is the kind of
thing people stop seeing. Worth deciding with a screen in front of you rather
than in the abstract.

**A third permission level: collaborators who can invite.** The model is
deliberately two levels for collaborators plus an owner
(`docs/phase2-plan.md` [P9], [P22]), and "can invite" would be the first thing
that is neither. It is a real need for a group of equals working on one
timeline; it also makes "who let that person in" a question the publication
log (§5, Phase 4) would need to answer.

**The subnav is crowded, and Collaborate made it worse.** One idea: collapse
the account control to an avatar, clicking through to handle and sign-out. The
alternative is an overflow menu for Preview/Share/Collaborate, which buries the
thing this release is for. Neither is urgent while the audience is a pilot.

Confirmed with a screenshot at a laptop width on 2026-12-01, and worse than
"crowded": the back button is clipped to "← Ba" and the title field has shrunk
to a few pixels, too small to read or edit. That part is a flex bug rather than
a layout judgement — the row lets both shrink without a floor — and can be
fixed on its own without settling the overflow-vs-avatar question. Doing so
would hide the crowding at this width rather than resolve it, which is an
argument for fixing it and an argument for not calling it done.

**Deleting a shared timeline abandons the room silently.** Alice deletes a
published timeline from her list; `deleteWholeTimeline` removes the record and
her local draft, and nothing else happens. Bob keeps a live editable draft, a
connected room, and a `meta.atUri` pointing at a record that no longer exists.
Reloading does not help him: his own `listRecords` never contained Alice's
record, so the "no longer in your account" state the owner gets cannot fire for
a collaborator. What he gets instead is the ownership message — "belongs to
alice.devnet.test … sign in as that account to publish changes to it" — which
is now false in its particulars, since there is nothing left to publish changes
to. Its second offer, publish this as a new timeline, happens to be exactly
right.

Three separable pieces. The first two are done (2026-12-01):

- ~~*Warn the owner first.*~~ The delete confirmation now asks the room how
  many collaborators there are and says what they lose, including that nothing
  will tell them. A promoted draft nobody was invited to says nothing, so the
  warning does not cry wolf.
- ~~*Tell the collaborator.*~~ On open, a shared draft this account does not
  own resolves its `atUri`; a `RecordNotFound` is reported in the alarm
  register rather than the usual calm one, and cannot be dismissed. Anything
  that is not a plain not-found says nothing, so being offline never reads as
  deletion.
- *Tell the room.* Still open, and the only version that reaches somebody
  already sitting in the editor — which is what "more insistent" really asked
  for. It needs a decision first about what deletion means for the room: the
  draft and the published record are different objects, and deleting one is
  not obviously an instruction to destroy the other.

Done with it (2026-12-01): **"Make this my own copy"**, offered on the alarm
line itself. It lifts the room's media into this account's repo, drops the
room, and clears the record bookkeeping, leaving an ordinary solo draft with
the ordinary Publish button. Detaching is what keeps [P28] out of it: a
collaborator publishing while still in the room would write their own `atUri`
into shared meta, where everyone else would read it as the room's.

Attribution was raised here first as a reason to go slow and is struck. The
record has four fields — `title`, `schemaVersion`, `timeline`, `createdAt` —
and no author among them: authorship is which repo it sits in, so the system
has only ever made one implicit claim and has never been able to represent
co-authorship at all. A fork transfers a claim that was already a
simplification rather than losing a richer one, which makes credit a content
decision, written into a slide like it would be in any other tool. §5's
publication log is about who published what and when inside a room; it is not
a credit system and was the wrong thing to point at.

What is real, and deliberately not treated as a blocker: republishing is
unilateral. The owner withdrew the timeline and a collaborator can put a copy
back up without them. It is not fixable — they have the bytes — and deleting a
record is unpublishing rather than revoking, which the owner has a separate
lever for. It argues for wording that makes the act deliberate, which is what
the button and the note after it do.

**A documentation page on collaborative editing.** Asked for while testing, 2026-12-01. The thing
that prompted it is worth keeping as the first entry: an owner with several collaborators cannot
hand the timeline to one of them, because a published timeline lives in its owner's repo and
ownership is therefore a DID rather than a setting. People will expect a transfer and the absence
needs explaining rather than discovering. `docs/phase2-plan.md` [P35a] has the reasoning; this page
is where a user-facing version of it goes, alongside what promotion does, what a collaborator can
and cannot do, and what happens when the owner leaves. Scope beyond that is open — it is a page
nobody has needed yet, and writing it before the shape of collaboration settles would date it.

**The never-published case is not covered at all, and it is the common one.**
Found by testing on 2026-12-01. Everything above is about deleting a published
*record*. Deleting a shared draft that was never published goes through an
entirely different path — `handleDeleteDraft`, with its undo card, no confirm
and no record anywhere — so Alice gets no warning, and Bob gets nothing,
because `checkPublished` returns at its first line when there is no `atUri` to
resolve. Bob keeps editing, keeps uploading media the room accepts, and cannot
publish, because he does not own the room. The work is live, shared, and
unpublishable by anyone.

Underneath both cases is the same thing, now visible from two directions: **the
room's lifecycle is tied to nothing.** Deleting the record does not touch it.
Deleting the draft does not touch it. There is no owner-left state, so no
client can be told about one. The three pieces this needs:

- A server-side notion of the owner having gone, and a way for the owner's
  client to say so when it deletes either the record or the draft.
- ~~Warning the owner in the draft-delete path.~~ Done 2026-12-01, in the undo
  card: it was already the "are you sure" moment, already on screen, and the
  only one of the two delete paths that can still be taken back.
- Deciding what a room with no owner *is*. Letting it run means collaborators
  keep a live session nobody can publish from. Promoting someone means
  choosing who. Closing it means the owner can destroy other people's working
  copies by tidying up their own list, which is the one outcome that is
  clearly wrong.

The fork makes this less urgent than it looks — a collaborator who can see
that the owner has gone can already take the work — but only for the published
case, which is the one where they can see it.

Corrected the same day by testing: the fork first lifted the room's media into
the taker's repo, and the images went blank. A blob is not readable from a repo
until a record references it ([A6]) — the same fact `mediaUpload.svelte.ts` was
already built around for the owner's own uploads — so lifting early produces a
copy whose pictures nothing can show until it is published, which is the one
thing the taker has not done yet.

So a copy keeps the room's address as a place to *read* media from, and the
bytes move at publish, exactly as they do for the owner. That makes [P34] load
bearing rather than merely humane: a room that closed when its owner left would
take the images of every copy taken out of it. The address is kept separately
from `collabId`, which answers "is this shared" and must stay false here.

The hole that remains is [A7]'s: a copy left unpublished long enough for its
room to be reclaimed loses its images, and nothing warns about that.

**A revoked collaborator gets an empty editor, not a refusal.** Found
2026-12-02. Opening an invitation link for a room you have been removed from
puts you in an editor with no content and no explanation, rather than saying
you no longer have access. It is not a leak — nothing arrives, and the room
is what refuses — but silence is indistinguishable from a slow connection or
an empty timeline, and the obvious reading is that the timeline was deleted.
Two details make it worse than a missing message: the editor stays live, so if
the owner re-adds you while it is open the content simply appears; and
anything you typed into that empty editor while locked out is yours, so it
syncs in when they do. Nothing is corrupted by that — Yjs merges it as it
would any other offline edit — but neither party asked for it. The fix is for
the client to tell a refused connection apart from a slow one and say so.
Relevant to [A4]/[A7] (`docs/phase2-plan.md`), which ask what an unreachable
or ownerless room should look like from the editor; this is the same question
with a definite answer available.

Fixed the same day. The server was already refusing correctly — 403 on the
socket upgrade, 4403 on a socket open when the owner removes someone — and
the client was dropping that on the floor: `loadMembership` caught every
failure alike, so a definite refusal and a flaky connection produced the same
silence. A 403 is now told apart from the rest, the provider is destroyed
rather than left reconnecting, and the room is forgotten so a reload does not
rejoin. What is still true, and is the point of the fix: the editor you are
left holding is yours, and it is no longer anybody else's.

**Read-only is enforced and never shown.** Found 2026-12-02. A read-only
collaborator gets an editor that works: they type, the document changes in
front of them, and the room drops every update on the floor — `room.ts` line
260 returns without a reply for anything but the initial sync. Nothing on
screen says so. The Collaborate sheet is the only place the role appears, and
it does not update live, so even opening it can be wrong. Promote them to
write and everything they typed meanwhile syncs across at once, which is
arguably correct — Yjs has held it all along — but nobody chose it.

Silent refusal is the worst of the three options, and this one is not a bug to
patch in the client: it is a question about what read-only is for. Two
candidates, from Joe's testing. **Disable the editing controls**, which is
honest and makes the role legible, but leaves a reader in a chrome built
entirely for writing. **Allow only the preview**, which is closer to what a
reader actually wants, and implies read-only is a viewing mode rather than a
crippled editor — settings, media and the event list would all go with it.
Either way the role has to reach the editor, which it currently does not:
`loadMembership` keeps `can.publish` and discards `can.write`. The sheet not
updating live is a smaller, separate defect and should be fixed whichever way
this lands.

The home list is part of the same gap, raised 2026-12-02. A row already says
whose timeline it is, because `ownerDid`/`ownerHandle` are stamped on the
draft entry when membership answers; a role could be stamped the same way and
shown beside it. Being *removed* is the case that earns it most — the list is
where the choice to open something is made, and a row that still reads
"alice.devnet.test" sends someone into an editor to find out they are out.
That one is also cheap and unambiguous, because a refusal is a fact that does
not go stale on its own. A cached "read-only" is weaker: it is only the role
as of the last time the room was asked, and the owner can change it without
anyone opening the draft. Worth stamping the refusal now and treating the
role as part of whichever answer the question above gets.

**`Esc` should close the Collaborate sheet, and the other overlays with it.**
Found 2026-12-02, fixed the same day, and smaller than it looked. The real
dialogs — the conflict choice, the fork pull-list, the media editor, the
preview — take focus and already route `Esc` through `lib/modalDialog.ts`.
The two drawers under the subnav are not dialogs: they never take focus, so
only a window listener can hear the key, and Share had one while Collaborate
had been added without one. Both now share it, and both return focus to the
button that opened them. Worth remembering that the split is focus, not
appearance: anything added here that takes focus belongs on `modalDialog`,
and anything that does not belongs on the drawers' listener.

**The reader stage flashes as a collaborator's edits arrive.** Found
2026-12-02, still open. A read-only collaborator sees the player, and
`EditorView`'s preview effect reposts the whole timeline to the iframe on
every change, so the player is rebuilt from scratch rather than updated. An
editor never noticed because the preview sits behind a modal there; for a
reader it is the entire screen. [P43] reduced how often this fires — one
update per keystroke instead of one per collaborator — but the cause is
untouched: the fix is for the player not to rebuild when the slide it is
showing has not changed.

**A reader sees the editor for a frame on a cold start.** Found 2026-12-02,
fixed 2026-12-05 in `6e8feec`. `readerMode` was `!!collabId && collabCanWrite
=== false`, and `collabCanWrite` is `null` until the membership reply lands —
so "we do not know yet" rendered as the full editor. Two places were drawing
before the answer arrived: the editor pane and slide list were gated on
`!readerMode` rather than on `chromeHeld`, and a URL carrying a room started
on `home`, so somebody following an invitation saw "Make a timeline" first.
There is now an `opening` view that draws nothing. Verified by hand from
three entry points, signed-in and cold.

**Deleting a slide reaches collaborators before the undo window closes.**
Raised 2026-12-02, not a defect so much as an unanswered question. The delete
is committed to the document at the click and the undo card is a local
affordance over it, so a collaborator sees the slide go and then come back if
undo is pressed. Holding the write until the window closes would make every
delete lag by five seconds for everyone else, and would break the undo-stack
mechanism the card depends on — the card restores through `Y.UndoManager`
when the deletion is still the next thing undo would do. Worth deciding
deliberately: the alternative worth considering is not delaying the write but
making the collaborator's view of a just-deleted slide say that it may come
back.

**Renaming a timeline does not reach collaborators until the field loses
focus.** Found 2026-12-03, behaving as built — **and settled the same day:
it stays on blur.** The subnav title input commits on `blur` and Enter, with
no `oninput`, unlike the title slide's headline, which is a merged fragment
and travels per keystroke. Making it live would not be a matter of adding
`oninput`: typing in that field sets `titleSetByUser`, which permanently
severs the title from the title slide's headline, so the first keystroke would
cut the link. That would mean separating "the title changed" from "the author
has taken the title over" — real work, to buy a smoother rendering of
something two people rarely do at once. Renaming is a deliberate, occasional
act, not continuous typing, so blur is the right granularity for it. Revisit
only if someone reports the jump as confusing.

**Two writers typing at the same instant has never been tested.** Noted
2026-12-04. Every collaborative test so far has been one person moving between
browsers, which exercises merging but never contention — the edits arrive in
sequence no matter how fast the tester switches windows. The mirror change of
2026-12-03 (`[P43]`) was aimed squarely at concurrent typing in one field, and
that is the one thing its testing could not cover. It is not a defect; it is a
gap in what we can say.

**Closed 2026-12-04** by `packages/authoring/src/lib/concurrency.test.ts`.
No server and no socket: the room relays updates and adds nothing to the
document, so peers wired together in a test are the same document layer under
the same traffic — and unlike a socket, a relay can hold a peer's updates
back, which is how contention gets produced on purpose instead of hoped for.
Seven tests: both contributions survive, the room converges whichever order
the updates land in, a reader's snapshot never goes empty mid-exchange, a
reader sees live prose with nobody publishing, traffic stays at one update per
keystroke regardless of how many are watching, and publishing mid-typing
carries the other writer's work without landing on top of it.

Checked against the bug rather than assumed: with the live-prose read backed
out of `doc.svelte.ts`, four of the seven fail. Two things turned up in the
writing that are worth keeping:

- **A joining peer must sync both ways.** Opening a document writes structs of
  the peer's own, seeding fragments from the mirror it arrived with. Until
  those reach the room, that peer's later edits depend on items nobody has, so
  they arrive and sit unapplied as pending — silently. The provider does sync
  both ways, so this is not a live defect, but a harness that pushed state
  only downward tested a peer whose typing never landed and still went green.
- **Client ids had to be pinned.** Two people inserting at the same spot is a
  tie, and Yjs breaks ties by client id, so with random ids the resulting text
  changes from run to run. One assertion passed on the dice before the ids
  were fixed.

## Collaborative behaviour still untested, now that there is a way (2026-12-04)

The relay harness above makes all of these reachable without a browser or a
second person. None is known to be broken; they are simply claims nobody has
checked. Roughly in order of how much a defect would cost:

- ~~**Undo under contention.**~~ Done 2026-12-04, `undo.test.ts`. The
  scoping holds: a collaborator's typing never lands on my stack, my undo
  takes back my words and leaves theirs — including words they typed into the
  middle of mine — my undo does not resurrect what they deleted, a remote edit
  does not cost me my redo, and two people undoing at once converge. **But
  looking for that turned up a defect of mine**, below.
- **Deleting a slide somebody else is typing in.** Partly answered while
  testing undo, and still open as a design question — see the defect below and
  the undo-window entry above.
- ~~**Joining mid-edit.**~~ Done 2026-12-04, `collabEdges.test.ts` — and it
  was broken. See below.
- ~~**A long disconnection.**~~ Done. Forty edits each side of a dropped
  socket merge on reconnect, a slide added while away is not stranded, and
  undo still works on what was typed offline.
- ~~**Publish and rebase while somebody types.**~~ Done. A publish records
  what it published and the document stays dirty when a collaborator's
  sentence lands after it — the alternative being the app believing that
  sentence had been published. A collaborator sees the same published state,
  since the snapshot is in the shared document.
- ~~**Removal mid-edit.**~~ Done 2026-12-04, `workers/collab/src/room.test.ts`,
  once there was a harness to do it with. Eleven tests in workerd against a
  real Durable Object with real sockets: an unpromoted draft and an uninvited
  account are both refused a socket; a read-only collaborator who sends an
  edit anyway has it reach neither the other people in the room nor storage,
  while still being able to ask what the document says; removal closes the
  socket with 4403, stops their edits reaching anyone, and refuses them a new
  socket; and demotion to read-only keeps the socket open while silencing it.
  A writer's edit in the same room is asserted to arrive, so none of it can
  pass on a room that relays nothing. Backing the capability check out fails
  three of them.

  Note for whoever adds more: the harness is `@cloudflare/vitest-plugin`, not
  `@cloudflare/vitest-pool-workers`, which has been renamed and deprecated —
  and which still peers on vitest 4, so taking the old name would have pinned
  this package a major version behind the rest of the repo. The plugin reads
  `wrangler.jsonc`, so a test room has the bindings and migrations the real
  one does. `Cloudflare.Env` is declared by hand in `src/cloudflare-test.d.ts`
  rather than generated: `wrangler types` now emits the whole runtime surface
  and wants `@cloudflare/workers-types` removed in exchange, which is a
  migration worth doing deliberately rather than as a side effect of this.
- ~~**The title and the title slide's headline.**~~ Done, and it was broken.
  See below.

## Three more defects, found by writing those tests (2026-12-04)

All three fixed the same day, and all three with the same shape: *a path that
read the HTML mirror as though it were current.* `[P43]` made the mirror
publish-boundary state, and every reader of it inherited a staleness that had
not existed before. The undo defect above was the first of four.

**A collaborator joining mid-session saw prose from the last publish.** The
fragment arrives correct; the mirror arrives stale; nothing marked it, because
invalidation only knew about edits this document had watched happen — and on
an initial sync the fragments are new rather than modified. So somebody
opening an invitation into an hour-old editing session read an hour-old
paragraph, with no sign that it was old. Now the mirror is checked against the
fragment once per field, through the same serializer on both sides so that
prose nobody edited is not mistaken for prose that changed.

**Undo of a slide deletion restored the mirror but not the fragment.** Fixing
the mirror at the delete boundary (above) made the snapshot right while
leaving the fragment holding the pre-typing paragraph — so the text looked
restored and the next keystroke went into the old one. A restored slide now
has its fragments rebuilt from the mirror, which is the one moment the mirror
is the newer of the two, because deleting writes it down on purpose.

**A derived title could reopen the one-way door.** `writeMeta` takes a whole
`DocMeta` and writes all six keys from this peer's view of them, so a title
derived from the headline also asserted `titleSetByUser: false`. A peer that
had not yet heard the author turn that flag on turned it back off, and every
later headline edit would have overwritten the title they typed — permanently,
since the flag is what stops that. Derived titles now write the title alone.

What is left, and asserted so it stays known: which of two simultaneous titles
wins is last-writer-wins, as it is for any rename. It is recoverable — the
flag survives, so retyping the title once settles it for good.

## Undo of a slide deletion rolled prose back to the last publish (2026-12-04)

**Found and fixed the same day, by the undo tests above.** Not a collaboration
bug at all: one person, one browser. Type into a slide, delete the slide, undo
the deletion — and the slide came back with every keystroke since the last
publish missing.

Undo restores a deleted slide from its HTML mirror rather than from the
fragment; the fragment's own items do not come back. That was harmless while
the mirror was rewritten on a microtask after every edit, so the mirror was
never more than a tick out of date. `[P43]` moved the mirror to publish
boundaries only — correctly, for the reasons recorded there — and in doing so
turned a stale mirror from a theoretical state into the normal one. The hazard
was introduced by the fix for a different bug, which is worth remembering: the
cost was not in the change's own behaviour but in a second path that had been
quietly relying on the old one.

Deleting is now a mirror boundary, like publishing. One serialization of the
fragments actually edited, at a moment that is already a write.

**What it cannot cover**, asserted in the tests so it stays known: prose a
collaborator is typing at the instant of deletion has not arrived, so it is
not in the mirror and nothing at that moment could have written it down. Both
peers still agree on the result, so this is lost work rather than a split
document. It is a further argument for telling a collaborator that a slide
they are typing in has been deleted.

## What two people at two keyboards found (2026-12-04)

The tests above were written because nobody could test collaboration by hand.
Then we tested it by hand anyway — Joe as the owner, Claude driving a second
browser as a collaborator — and it found three defects in one sitting, none of
which any document-layer test could have seen. All three were in the editor
around the document rather than in the document.

- **The toolbar emptied on the first "Invite collaborators".** Promoting a
  draft set the owner's room but not their role, and since `[P44]` an unknown
  role holds the writer's chrome back. The person creating the room waited to
  be told they could write.
- **The title field could not be typed in.** It read its value from the shared
  title, so a collaborator editing the title slide's headline overwrote it
  keystroke by keystroke. Renaming a timeline while somebody edited the
  headline was not slow or lossy, it was impossible — the rename only says
  "set by hand" when it commits, so the headline kept deriving the whole time.
- **A glance at the title field claimed the title.** Any non-empty commit
  marked the title set by hand, and the field committed on blur whether or not
  anything was typed. Opening it and thinking better of it severed the title
  from the headline for good, silently.

The second and third compound: a field being overwritten, then blurred,
committed the *collaborator's* headline as the *owner's* rename.

Afterwards, on a fresh room, the thing H4 was for: with the title tracking the
headline, the owner renamed while the collaborator typed into the headline.
The rename survived, both screens agreed, and six further headline edits left
it alone. The one-way door holds in the app, not only in the tests.

**Worth remembering when deciding where to spend testing effort.** The suites
added today cover the document layer thoroughly and found four defects there.
Two people at two keyboards for half an hour found three more, in the layer the
suites cannot reach. Neither substitutes for the other.

## Hibernation, half-verified (2026-12-04)

`[P2]` built the room against the hibernation API on the reasoning that an
evicted object runs its constructor again with every field reset, and that an
editor is idle far more often than it types. That reasoning had never been
exercised: `wrangler dev` cannot force an eviction. With the Durable Object
harness in place, most of it now is — `workers/collab/src/hibernation.test.ts`.

**Verified.** An edit is in storage before its message is acknowledged, with
no alarm run — the regression test for the version that deferred the write
behind a timer and lost it. After the instance is torn down: the document is
still there, the membership still is, a read-only collaborator is still
refused on a fresh socket, and the compaction alarm is still scheduled,
because an alarm is the platform's and a timer was the instance's.

The one that matters most: edit, tear down, reconnect, edit again, **then
compact**. Compaction is where losing the in-memory document bites, because
it replaces the pending rows with one value serialized from what the room
currently believes — so a room that woke empty writes out only what it has
seen since and deletes the rows holding the rest. Worth recording that the
first version of this test passed against a deliberately broken room: it read
storage directly, where both edits survive regardless. It only became a test
of anything once it ran the compaction.

**Not verified, and still worth doing.** That a socket *outlives the object
holding it* and goes on working — the actual promise of the hibernation API.
These tests use `abortAllDurableObjects()`, which resets in-memory state but
closes sockets with it. The helper that hibernates sockets instead,
`evictDurableObject()`, hangs in this version of `@cloudflare/vitest-plugin`
— on a bare idle room with no sockets at all, under both `webSockets`
settings, so it is not something about this worker. Retry it when the plugin
updates.

*2026-12-09: the staging run below put the worker on Cloudflare's own
infrastructure, and a room came back whole after half an hour with nothing
attached. That closes the half of this that was about storage. It does not
close the half that was about eviction, because a client cannot see whether
an object was evicted or merely hibernating, and Cloudflare publishes no
signal for it.*

## describeRepo only answers for repos its PDS hosts (2026-12-08)

A collaborator on staging saw neither "Owned by …" nor the button explaining
who may publish — just the inert "Unpublished changes" text. Nothing in the
console, and a hard reload changed nothing.

`handleForDid` called `describeRepo({ repo: did })` on `_state.agent`, which is
bound to the *reader's* own PDS, and a PDS answers `describeRepo` only for
repos it hosts. On the devnet every account lives in one container, so this
always worked and looked correct. On the real network an owner and a
collaborator are routinely on different PDSes, so it returns `RepoNotFound`,
the `catch` turns that into `null`, and every piece of UI gated on
`ownerHandle` silently disappears.

Resolved publicly instead: the DID document from the PLC directory (or
`/.well-known/did.json` for `did:web`), then the claimed handle verified by
resolving it back and requiring the same DID. `alsoKnownAs` is self-asserted,
so without that check anyone could display themselves as anyone. The agent
stays as a fallback. Verified against the live network: a real `did:plc`
round-trips, a document with no `alsoKnownAs` and a nonexistent DID both come
back `null`.

**Swept for others, 2026-12-08, and it is the only one.** Every other call on
`_state.agent` either names the reader's own repo (`agent.assertDid` or
`session.sub`) or is a read that the PDS proxies. Measured rather than
reasoned, against two live Bluesky PDS hosts: asking
`puffball.us-east.host.bsky.network` about a DID hosted on
`enoki.us-east.host.bsky.network` gives

- `com.atproto.repo.describeRepo` -> **400 `RepoNotFound`**
- `com.atproto.repo.getRecord` -> **200**, proxied

So `recordExists`, `readTimelineFromUri` and `getCollectionItem` are all fine
with a foreign repo, and `describeRepo` was a genuine special case rather than
the first of a family. The one write that takes a URI-derived repo,
`deleteTimeline`, is only ever reached from a row that came out of
`listTimelines`, which lists the reader's own repo.

The lesson still holds for the next thing we add: **the devnet puts every
account on one PDS, so a call that assumes a shared PDS passes there and fails
in the atmosphere.** What this sweep adds is that the assumption is only
dangerous for the handful of endpoints a PDS refuses to proxy.

## Staging is behind Cloudflare Access (2026-12-07)

The first deploy of `workers/collab` went out to staging and worked — Wrangler
created `timeline-collab-staging`, attached `drafts.knilab.com` as a custom
domain, and the DNS and certificate came up within seconds. Nothing in the
Worker is wrong.

It is just unreachable. Every request to `https://drafts.knilab.com/` returns a
302 to `knightlab.cloudflareaccess.com`. `timeline.knilab.com` does the same, and
`timeline.knightlab.com` does not, so this is not about our Worker: **the
`knilab.com` zone is gated behind Cloudflare Access**, sensibly, because it is
the staging environment. `drafts.knilab.com` inherited that the moment it
existed.

Three things follow, and the plan accounts for none of them.

**Production should be unaffected.** `timeline.knightlab.com` answers 200 with no
redirect, so `drafts.knightlab.com` ought to come up public. Worth confirming on
the first production deploy rather than assuming, since one host answering
publicly does not prove the absence of a policy that could name another.

**A bypass is one way out, but not the only one, and the first draft of this
entry was wrong to say otherwise.** Joe asked the right question — does a staff
member's own browser not carry its Access session into all of this? — and
mostly it does. Checking Cloudflare's docs rather than reasoning from the shape
of it:

- **The session cookie would be sent.** `CF_Authorization` on the application
  domain defaults to `SameSite: None`, so a request from `timeline.knilab.com`
  to `drafts.knilab.com` carries it. Ordinary fetches work for anyone logged in.
- **WebSockets are undocumented.** Cloudflare has no page on Access and
  WebSockets — the URL where one would live is a 404. Handshakes get no
  preflight and would carry the cookie, so they probably work, but that is
  inference, and the earlier claim that they *cannot* was invention.
- **CORS preflight is a documented hard block.** `OPTIONS` returns 403
  "regardless of whether you have logged in", because "the browser never
  includes cookies with OPTIONS requests, by design". Every non-socket route
  here sends `Authorization`, which forces a preflight, so promotion,
  collaborators, membership, leave and media all fail — for a logged-in staff
  member, in a browser that is otherwise fully authenticated.
- **`did:web` stays broken** for anything that is not a browser, since a
  resolver has no session, ever. [P26] already says the document is not
  load-bearing in Phase 2, so this blocks nothing today.
- **Access does not strip `Authorization`.** Asserted in the first draft of this
  entry; not documented anywhere, and apparently untrue except where an
  application opts into reading service tokens from that header.

So there are two ways forward, and the choice is about staging, not about the
protocol. **Configure CORS on the Access application** — Allow-Origin
`https://timeline.knilab.com`, Allow-Credentials, and `Authorization` in
Allow-Headers — and Access answers preflights itself while everything else
rides the cookie; staging stays staff-only, which is the point of it. Or
**Bypass the hostname**, which is simpler, and makes the service reachable to
anyone though not usable: every route but the DID document still demands an
atproto service-auth token ([P4], [P27]).

Two things to watch whichever way it goes. Access's configured preflight
response means the `OPTIONS` request "never reaches your origin", so the
Worker's own CORS handling is bypassed for preflight and the two configurations
have to agree — a second copy of `ALLOWED_ORIGINS`, living in a dashboard. And
the policies page says Bypass "will not function" when a Worker intercepts the
request; whether that describes this shape, where the Worker *is* the origin on
a custom domain, is unclear and worth finding out by trying rather than
assuming.

**Decided (2026-12-07): a dedicated Access application for
`drafts.knilab.com`**, carrying the same policy as the wildcard plus the CORS
settings, so configuring CORS for this service does not loosen preflight rules
across all of staging.

Two corrections to the above, from the docs rather than from guessing at the
dashboard. The CORS block is not in the "Add an application" wizard's early
steps: it is on the **Additional settings** tab at the end of creation, or
afterwards under **Edit > Advanced settings > Cross-Origin Resource Sharing
(CORS) settings**. And that block offers a toggle, **Bypass options requests to
origin**, which is the better fit here: `OPTIONS` reaches the Worker, which
already answers it from `ALLOWED_ORIGINS`, so the duplicate-config hazard
flagged above never arises. Cloudflare's caveat on the toggle — use it "only if
you have CORS enforcement established in your origin server" — is the condition
we already meet.

**Working, 2026-12-07.** Two Access applications on `drafts.knilab.com`: one
for the host, carrying the staff policy and **Bypass options requests to
origin**; one for `.well-known/*`, carrying a single **Bypass / Everyone**
policy. Verified from an unauthenticated shell:

- `GET /.well-known/did.json` -> 200, `content-type: application/did+json`,
  `id: did:web:drafts.knilab.com`.
- `OPTIONS /authorized` with an `Origin` of `https://timeline.knilab.com` -> 204
  carrying the Worker's own CORS headers, origin echoed specifically and
  `Access-Control-Allow-Credentials: true`. Before the change this was a 403.
- `GET /` -> still 302 to Access, which is the point: staging stays staff-only.

One thing cost a round trip and is worth knowing. A policy's Action defaults to
**Allow**, and Allow with an Everyone selector still demands a login — anyone
may enter, but only after authenticating. Only **Bypass** skips Access. The
symptom is a 302 to the login page from an application that is plainly matching
the right path.

A third bypass turned out to be needed, on the other host, and it had nothing
to do with collaboration. `https://timeline.knilab.com/ng/client-metadata.json`
was behind Access too. The PDS fetches that document server-side during
sign-in, with no session and no way to get one, so it was reading a login page
instead of a client registration. Staging OAuth could never have worked against
real ATProto; nothing had exercised it end to end to notice. A Bypass/Everyone
application on that exact path (no wildcard) fixes it, and the document is
public by design — production has always served its twin to anyone.

What stays gated afterwards is the authoring app itself at
`timeline.knilab.com/ng/`, which is right for staff-to-staff testing and wrong
for any pilot with an outside collaborator. That is a question for the pilot,
not for Phase 2.

Setting that up turned out not to be the whole job, and the rest was ours.

- **The cookie still would not have been sent.** Access's CORS setting answers
  the preflight; the request after it is a separate thing, and a browser
  withholds cookies from a cross-origin fetch unless asked. None of the three
  calls in `collabApi.ts` asked. They now pass `credentials: 'include'`, and
  the Worker answers with `Access-Control-Allow-Credentials`, which the browser
  requires before it will hand such a response to the page. The origin was
  already echoed from an allowlist rather than `*`, which had to be true
  already: that combination is refused outright, and only in the console.
- **A deployed build had no collaboration in it at all.** `collabAvailable()`
  is false unless `VITE_COLLAB_URL` and `VITE_COLLAB_DID` are set, and
  `scripts/deploy.sh` set neither — so stg and prd builds would have shipped
  with no Collaborate button and nothing to notice missing. The client metadata
  for both environments already carried the right `rpc:` scope, which is what
  made the gap easy to miss: the half that needed a decision was done, and the
  half that was only wiring was not.

The dashboard values mirror the Worker's own: origin
`https://timeline.knilab.com`, methods `GET, POST, PUT, OPTIONS`, headers
`Authorization, Content-Type`, credentials on. They are a second copy of
`ALLOWED_ORIGINS` living in a dashboard, because a configured preflight
response "never reaches your origin" — worth knowing before someone changes one
and not the other.

**Decided (2026-12-07): `/.well-known/` is public.** The DID document was
behind the gate like everything else, and a `did:web` resolver never has a
session — so a third Access application, scoped to
`drafts.knilab.com/.well-known/`, carries a Bypass policy. The more specific
path wins. [P26] calls the document not load-bearing in Phase 2, so this is
tidiness rather than a blocker, but a published `did:web` answering with an SSO
redirect is the exact bad look that paragraph wanted to avoid.

The caveat raised here first — that Bypass "will not function" when a Worker
intercepts the request — was overstated, and reading the sentence rather than
remembering it settles it. The documented limitation is about "Bypass policies
*which contain device posture check rules*". Ours has one selector, Everyone,
and no posture check, so it does not apply. Nor is there a "public application"
type to prefer instead: Bypass with Everyone is the documented way to make a
path public, and the policies page gives this exact shape — an application
scoped to a host and path, with Action Bypass and Include Everyone.

Both applications are the **public hostname** kind (the dashboard calls it
*Public DNS*), not the *Workers* kind, even though the origin is a Worker.
`drafts.knilab.com` has a DNS record in an active zone and resolves publicly,
which is the docs' definition of a public hostname application; the existing
wildcard already gates it by hostname, which proves it matches that way; and
path-scoped applications are documented only for the public type, which the
`/.well-known/` one needs. What the *Workers* destination type is for is not
documented anywhere we could find — a gap worth knowing about rather than a
decision we made.

Two things Bypass costs, from the same page: requests under it "are not
logged", and "security settings revert to the defaults configured for the
zone". For a static DID document, both are fine.

Item 3 of the plan's *Pick up here* — hibernation where eviction is
Cloudflare's decision — stays blocked until staging is reachable end to end.

---

## y-websocket retires a 4401, so a session died at its token's hour (2026-12-08)

The room was never lost. The client gave up on it.

y-websocket 3.1.0 decides whether a close is worth retrying with:

```js
const defaultShouldReconnect = (event) => !(event.code >= 4400 && event.code < 4500)
```

The room closes an expired token's socket with **4401**, deliberately distinct from 4403 so a
client can tell "re-mint and come back" from "you are not welcome". Both sit inside that range.
So the provider set `shouldConnect = false` and stopped reconnecting *for good*, while the editor
went on accepting edits that reached nobody. Tokens are minted for 3000 seconds, so every session
reached this at the fifty-minute mark. It is the overnight desync, and it is also what a tab left
idle for half an hour was showing.

Fixed by passing `shouldReconnect: (event) => event.code !== REFUSED_CODE`, which keeps 4403
terminal and lets 4401 ride the ordinary reconnection — the re-mint was already wired to it.

**Three things this hid, each found by looking for the first.**

- One of the three `attachCollab` call sites passed no connection callback: the one that runs when
  an owner turns collaboration on from the editor. That session reported its state to nobody for
  its whole life, so the note could never appear for the person who created the room.
- The `expired` state had one trigger — re-minting threw — and told everyone it reached that their
  sign-in needed renewing. The likeliest reason that call throws is no network. Split into
  `offline` and `signed-out`, and `signed-out` now carries the sign-in rather than a "Try again"
  that cannot help.
- `onLine` was read once, eight seconds in. A connection that was merely slow then and offline at
  forty-five seconds escalated to "Still disconnected — Try again". Re-read at the stall mark.

**The lesson is narrower than "read the library".** Close codes in the 4000-4999 range are
application-defined *by the WebSocket spec*, and we used that freedom correctly. What we missed is
that a library sitting in the middle may have its own policy over the same range, and ours
happened to collide with it. Worth checking the next time a private code is chosen for anything.

**How to exercise it without the wait:** `VITE_COLLAB_TOKEN_LIFETIME=90 pnpm authoring` mints
ninety-second tokens, so the whole expiry path runs in a minute and a half. `?collabState` opens a
picker for the notes themselves. Both are dev-only.

---

## A big upload looks like a hang (2026-12-08)

Found while running the staging media check with a 4.7 MB image, which took long
enough that the first reading was "nothing is happening."

Something *is* shown. `EventEditor` sets `uploadStatus = 'uploading'` and the dropzone
swaps its contents for one line of text. But:

- `.dropzone-spinner { font-size: 0.85rem; color: #888; }` — it is named spinner and is
  not one. Static grey text, no motion, in a box that otherwise looks inert.
- No progress, determinate or otherwise. `uploadMedia` is a single `await`; nothing
  reports bytes sent.
- **No size guard anywhere.** Neither `EventEditor` nor `mediaUpload` looks at
  `file.size`, so a file of any size is attempted with no warning, and the first hint
  that it was a lot is how long the grey text sits there.

A collaborator's upload goes to the room's R2 over a real network rather than to
IndexedDB, so this is the first place where a slow upload is the normal case rather
than an edge one. The same code path has always been there; the collaboration server
is what made it slow enough to notice.

Three fixes, cheapest first: say the file's size in the message, animate the thing that
is already called a spinner, and warn above some threshold before starting. Real
progress needs the upload swapped off `fetch` onto something that reports it.

**Not a bug, noticed alongside it:** the console shows `RecordNotFound` for
`app.bsky.actor.profile/self` when a collaborator has no Bluesky profile record. That is
`handleForDid`'s best-effort avatar lookup failing as designed, and it is already caught.
It does mean the console is noisiest exactly when a collaborator is least like a Bluesky
user, which is the opposite of helpful.

---

## `navigator.onLine` is not a network test (2026-12-08)

The split made this morning used `onLine` to decide whether a failed token mint meant
"no network" or "dead session". Staging disproved it within the hour: wifi off, and the
editor still said *your sign-in needs renewing*.

`onLine` is false only when the browser believes it has no connectivity at all. Another
interface, a VPN tunnel that is up but going nowhere, a captive portal — any of them
leave it true while nothing reaches the network. Reading it as "online, therefore the
PDS refused us" turns every one of those into a demand that the person re-authenticate.

The repair is to require positive evidence for the alarming state. `XRPCError.status`
carries the HTTP code for anything that got a response and `ResponseType.Unknown` (1)
for a fetch that threw, so:

- 401, 403, or a scope complaint -> `signed-out`, which offers the sign-in
- anything else, including a thrown fetch -> `unreachable`, which offers nothing and
  says only that the server cannot be reached

`onLine` stays as one trigger of `unreachable`, since false is reliable; it is no longer
the test. **The general rule: infer the reassuring state from weak evidence and the
alarming one only from strong.** The cost of the two mistakes is not symmetric.

Worth noting the first version of this state was written *to fix* the same class of
error — an `expired` message that blamed the sign-in for every mint failure. The split
narrowed it and kept the shape of the mistake. It took a real network drop to find that.

---

## Safari made a latent staleness bug reliable (2026-12-08)

Found on devnet with a second browser: edits made by the owner did not reach a
collaborator in macOS Safari until the collaborator clicked into a field. The other
direction was fine, and Chrome was fine, which made it look like a Safari sync problem.

It is not a sync problem. `EventEditor` defers an incoming resync while the author is
typing — [P31], and necessary, since `resyncFrom` assigns every field and would
otherwise delete half a sentence under someone's cursor. The flaw is in what counted as
typing:

```ts
const authorIsTyping = () => isAuthorTyping(rootEl, document.activeElement)
```

That is not "is typing", it is "has a caret parked in a field", and nothing expired it.
The only thing that paid the owed resync was `focusout` on the panel root.

**Why Safari.** macOS Safari does not move focus to a button when it is clicked. So
after typing in a field, clicking almost anywhere leaves that input as
`document.activeElement` — no `focusout`, the debt never comes due, and incoming edits
pile up unseen until the author clicks into another field.

**Every browser has the hole**, and Safari only makes it the common case: stop typing
anywhere, leave the caret where it is, and remote edits stop arriving, silently, reading
as the other person having gone quiet.

Fixed by making focus necessary and not sufficient — `stillTyping` also wants a
keystroke inside `TYPING_GRACE_MS` (2.5s) — and by paying an owed resync on a timer
rather than only on `focusout`.

**What this says about the test plan.** No unit test would have found it, and neither
would devnet with two windows of the same browser. It took two people, two browser
engines and a real room. Worth remembering when deciding what a pilot has to cover.

The better long-term shape is for `resyncFrom` to skip only the focused field instead of
deferring the whole panel, which would make the window unnecessary. Not done here.

**Re-tested in Safari the same day and the symptom is gone.** Also worth recording, since
it bounds how bad the deferral window can be: every text field commits on each keystroke
(`oninput={() => buildAndEmit()}`, and per change in the rich-text fields), so the
author's words are already in the document while they type. A resync therefore reassigns
the same strings and changes nothing. The deferral protects the caret and selection, not
the text — and a field whose value genuinely moves underneath the author is one somebody
else is editing, which field-level last-write-wins settles whatever the window is.

## The staging run, end to end (2026-12-09)

Ten checks over two days against `timeline.knilab.com/ng/`, two people, two
browsers, real network. Writing down what it established, because the value of
a test run is mostly in what it lets you stop worrying about.

**Held up.** Publish state replicates to a collaborator with no reload. Media
crosses in both directions, including a 10.8 MB file. A room idle for 32
minutes still carries an edit. A token rolling over at its hour costs a moment
and nothing else. A room with every tab closed for 31 minutes comes back whole.
Removing a collaborator mid-keystroke drops them cleanly and leaves them there,
rather than retrying in silence — the 4403 path, and the one most exposed to
the close-code change that went in the day before.

**Did not hold up, and was fixed in the run.** Two of the ten failed first
time, both in the connection notes rather than in sync: a token's expiry read
as a dead session, and a dropped network read as a lapsed sign-in. Neither lost
an edit. Both told the author something false about why their work had stopped
moving, which is its own kind of damage — an author who believes their sign-in
has lapsed goes and signs in again, which fixes nothing and costs them the
belief that the app knows what is happening to it.

**What the run cannot tell us.** Whether a Durable Object was evicted from
memory or was only hibernating; the client sees the same thing either way. So
the cold-start check is evidence that stored state round-trips, not proof that
a cold start happened. The distinction matters only if this misbehaves in
production, at which point it is worth remembering that it was never actually
measured.

**Left untested, deliberately.** Owner-side publishing from an account whose
PDS has no blob support. A collaborator needs none — their media goes to the
room's R2 and the owner's publish is what re-uploads it — so `pds.rip` is fine
on the collaborator side and unknown on the owner side.

## Shared meant "ours indefinitely" (2026-12-09)

Writing the user-facing collaboration page turned up the gap, which is a point
in favour of writing user documentation before shipping rather than after: the
sentence that would not go down honestly was about retention.

Nothing in the worker expired anything. No R2 lifecycle rule, no retention
alarm — the only alarm is compaction, which merges pending updates and never
deletes a document. `#leave`, the closest thing to a departure, records that
the owner has gone and leaves the room serving. So promotion was a one-way
door: a draft's content and every file uploaded to it stayed on our servers
for good, and no sequence of actions available to an author removed them.

Our own About Atmosphere page meanwhile told people "Knight Lab does not store
your timeline data, your uploaded media, or your credentials." True of a solo
timeline, false of a shared one, and the feature making it false was the one
about to ship.

`#unshare` is the fix: owner-only, closes every socket with 4404, deletes the
room's media from R2, cancels the compaction alarm, and deletes all storage —
which also makes the room unpromoted, so anyone arriving afterwards is refused
like any other unpromoted draft.

**Order is the substance of it.** The alarm has to go before the storage, and
the cached document with it: `alarm()` serializes the in-memory document back
into storage, so a compaction left scheduled across a `deleteAll` would write
the document out again, leaving a room nobody can reach holding everything it
held before. The media has to go before the storage too, since `deleteAll`
knows nothing about R2 and a throw halfway through would otherwise orphan the
bytes with nothing left to name them.

**What it cost the author, and what it saves them.** Un-sharing destroys media
nobody has published yet, because until publish those bytes exist only in the
room. That is everyone's media, the owner's included: the split is shared
versus solo, not owner versus collaborator, since a blob no record references
is unreadable and an owner uploading to their own PDS mid-collaboration would
show everybody else a broken image. The confirmation says so and tells them to
publish first. Lifting the media into the owner's repo automatically would be
better and is not obviously correct — an unreferenced blob on a PDS is garbage
collected, so lifting without publishing may not keep anything — so it is left
as a decision the author makes with the facts in front of them.

## Nothing collects orphaned room media (2026-12-09, open)

Noticed while writing the un-sharing docs, and not fixed.

Media uploaded to a room is written to R2 under the room's prefix and is never
deleted except by `#unshare`. Publishing does not delete it, and should not:
`liftRoomMediaIntoRepo` copies the bytes into the owner's PDS while the shared
draft goes on referencing the room's copy, so a purge at publish would blank
out images for everyone still editing. Publishing is not an ending.

The gap is **orphans**. Upload an image, then delete the slide or swap the
picture, and the bytes stay under the room's prefix with nothing referencing
them. Nothing sweeps by reference, so a room worked on for months accumulates
every image anyone ever tried. It is invisible from the app, unbounded, and
the kind of thing discovered from a bill.

A sweep is not hard in principle: `referencedCids()` already walks a timeline
for exactly this, and the compaction alarm is a natural place to run one —
delete objects under the room's prefix that the document no longer names. The
care is around undo. An image whose slide was deleted thirty seconds ago may
be about to come back, so a sweep that deletes the moment a reference
disappears turns undo into a broken image. It wants a grace period, which
means remembering when a CID was last referenced rather than only whether it
is referenced now.

Not urgent while no one is using this in production, which is why it is
written down rather than built. The clock on it starts at the first pilot,
not at the Worker deploy.


## Production is deployed, and waiting on one re-consent (2026-12-09)

`timeline-collab-production` serves `drafts.knightlab.com`. Everything the
server side of a pilot needs is now live and verified from outside:

- `GET /.well-known/did.json` returns the `did:web:drafts.knightlab.com`
  document with the `#collab` service entry, which is the audience the
  `rpc:` scope names. A mismatch here is the failure [P27] warns about.
- `POST /draft/.../unshare` unauthenticated gives 401 from the Worker.
- A preflight from `https://timeline.knightlab.com` gets the CORS headers;
  one from any other origin gets none.
- The `knightlab-drafts-media` bucket was already there, created alongside
  the staging one on 2026-12-07.

**Production is not behind Cloudflare Access, and that is the difference
that matters.** `GET /` returns the Worker's own 404 rather than a 302 to
`knightlab.cloudflareaccess.com`. The three Access applications staging
needed were never about collaboration; they were about `knilab.com` being
gated as a whole, because it is the staff zone. None of that work carries
over, and none of it needs repeating here.

**What is left is a single deploy of the app, and it is a re-consent
event.** The live `client-metadata.json` at `timeline.knightlab.com` still
reads:

    atproto repo:com.knightlab.timeline blob:*/*

with no `rpc:` permission. `packages/authoring/public/client-metadata.prd.json`
in the repo has carried the `rpc:` scope since `754c0f5`, so the next
`scripts/deploy.sh prd` publishes it, and every existing user is asked to
approve the new scope the next time their session needs authorizing — [P20],
which staging went through without incident. Nothing collaborative works in
production until that happens: the Worker is reachable but no client is
minting tokens for it. The ordering is deliberate rather than accidental —
the service has to exist and resolve before anyone consents to talking to
it, which it now does.
