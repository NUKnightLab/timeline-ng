# timeline-ng Roadmap

Based partly on an AI review of 200 open TimelineJS3 GitHub issues (harvested 2026-06-26) plus launch-planning notes.
Where TL3 issues are cited, the number links back to the original for detail.

---

## 1. Accessibility

**No closed-caption support for video.** `TLMedia` has no `captions`/`vtt` field, and
   the native `<video>` has no `<track>`; hosted embeds (YouTube etc.) rely on the
   platform's own CC UI. Needs a schema field + authoring UI + passthrough — **medium**
   complexity, candidate for a fast-follow rather than blocking launch. — TL3 #624

**Authoring app a11y: dialogs that never took focus, and placeholder links — done.**
   The three `href="#"` anchors are now `<button type="button">` — one in
   `HomeView.svelte` ("Clone our example timeline"), two in `EventEditor.svelte`
   ("Learn more"). Each already called `preventDefault` and acted in place, so they
   took focus and announced as links that went nowhere. Orangeline styles every
   `<button>`, so each carries an explicit reset back to link appearance rather than
   inheriting margin, text-transform and text-shadow it did not want.

   Both dialogs now take focus when they open, hold Tab and Shift-Tab, close on Escape
   and on a backdrop click, and hand focus back to whatever opened them — all of it
   from one place, `lib/modalDialog.ts`, used by `EventEditor.svelte`'s info modal and
   `EditorView.svelte`'s preview lightbox. Focus, not the markup, was the actual
   defect.

   This entry previously described the problem as `EditorView.svelte` having a
   `role="dialog"` with no `tabindex` and no keyboard dismissal. Both halves were
   wrong, and the dialog it named was the healthier of the two. The preview lightbox
   *was* dismissable all along — its Escape listener is on `window`, not on the
   dialog element. Meanwhile `EventEditor.svelte`'s modal, which the entry did not
   mention, already had `tabindex="-1"` and its own Escape handler — but nothing ever
   moved focus into it, so the handler listened from an element that never had focus
   and **Escape did nothing at all** unless you first happened to click inside the
   dialog. An attribute audit found the dialog with the missing attribute; the broken
   one was the dialog whose attributes were all present and inert.

   So the fix was focus management in both, not `tabindex` in one. Closing either
   dialog also used to drop focus to `<body>`, restarting Tab at the top of the
   document. Escape is now handled by the dialog itself in both, which let the
   `window` listener in `EditorView.svelte` narrow to the share drawer — that drawer
   is an inline panel that never takes focus, so a window listener is the only thing
   that could hear the key for it. Two `svelte-ignore` comments went with the change:
   both dialogs' interaction handlers now live in the action, so there is no inline
   handler left to warn about.

   **An action, not a `<Modal>` component.** The two dialogs share every piece of this
   behaviour and none of their markup. The info modal is a title, prose and a close
   button; the preview lightbox is a toolbar around a cross-origin iframe, binds its
   backdrop's `clientWidth` to decide which size presets are reachable, and has
   responsive rules that reach into that backdrop — put the backdrop in a component
   and one responsive layout spans two files with scoped styles in between. A
   component covering both would exist to share a `<div>`. Worth revisiting if a third
   dialog shaped like the info modal appears: at that point two of three share markup,
   and such a component would use this action internally.

   **The iframe is the interesting case.** The preview lightbox holds the player in a
   cross-origin iframe. Once focus is inside it the parent document sees only the
   iframe as `activeElement`; key presses within it are not observable, so Tabbing off
   the end of the player's own controls hands focus back to the parent *after* the
   iframe, skipping a keydown-based trap entirely. The iframe is deliberately left
   tabbable — a preview you cannot reach by keyboard is not much of a preview — and
   the leak is caught by a `focusin` listener on the document that pulls focus back
   when it lands outside the dialog. That handover does fire in the parent, which is
   what makes it recoverable. It also covers programmatic focus moves from elsewhere
   in the app, which a keydown handler equally cannot see.

   One known limit, unchanged by this work: with focus inside that iframe, Escape does
   not reach the parent, so it will not close the preview. Clicking outside the player
   first, or Tabbing out to the chrome, restores it.

   **The settings panel is a layer inside the lightbox, and behaves like one.** Escape
   works inwards: with the panel open it puts the panel away and leaves the preview up,
   and a second Escape then closes the preview. A click on the dark backdrop does not
   layer — it means the whole box, however much is open inside it — so `modalDialog`
   takes `onescape` separately from `onclose` rather than treating the two gestures as
   one.

   The toggle says `aria-expanded` rather than `aria-pressed`, since it governs
   whether the panel is there rather than holding a pressed state, and names the panel
   with `aria-controls` — only while open, because the panel is conditionally rendered
   and naming it when closed would point at an id that is not in the document.
   (`aria-pressed` stays correct on the rich-text editor's formatting buttons, which
   really are toggles.)

   Opening the panel moves focus to it, because tab order is document order and the
   panel renders last in the stage: without that, reaching it from the toggle meant
   Tabbing through the close button and the whole player first. Focus lands on the
   panel's container rather than its first control, since that control is its own close
   button and a stray Enter there would put away what you just opened — from the
   container, one Tab steps into the real controls. Closing the panel hands focus back
   to the toggle, which is not a nicety: the panel holds focus while open, and a focused
   element being unmounted drops focus to `<body>` without firing anything the dialog's
   focus guard can see, which would silently cost the dialog its Escape key again in
   exactly the way this entry started out describing.

**TimeNav has no roving tabindex.** Every marker (`tl-nav__label` button in
   `TimeNav.svelte`) is its own native tab stop, and its keydown handler only handles
   Enter/Space — no arrow/Home/End marker-to-marker navigation. For a timeline with many
   events this is a lot of individual Tab presses just to get through the nav. TL3 solved
   this with a single tab stop for the whole nav region plus arrow/Home/End hopping
   between markers (with focus-restoration if the active marker changes underneath) —
   **medium-large** complexity, deferred. — TL3 #763/#766

   **Settle the mark-vs-label question as part of this, not before it.** Today the
   label is the event's control where one renders, and the mark (`tl-nav__dot` /
   `tl-nav__span-bar`) takes that role only where no label stands in for it, so the
   nav offers exactly one tab stop per event either way. The marks are the better
   *control*: there is always exactly one per event, so "N events, N stops" becomes an
   invariant instead of something conditional on layout state. That conditional has
   already cost us one bug — marks whose labels the packer had placed stayed
   `aria-hidden` when the drawer had no rows at all, leaving 2-3 of 13 events
   reachable by neither keyboard nor screen reader (fixed in `da5d07b`) — and it also
   means focus is destroyed today if a relayout drops the label a reader is sitting
   on.

   The labels are the better *affordance*, and that is the whole cost: to a screen
   reader the two are already interchangeable, because `ariaLabel` is built once per
   event and the identical string is set on both. The asymmetry is for sighted
   keyboard users, who get a legible chip from a label and a 12px circle from a dot
   — and note there is no `:focus-visible` rule for either mark today, only for
   `tl-nav__label` and the drawer handle, so the compact case where marks already are
   the control has no visible focus treatment at all.

   What resolves both: the mark carries role, name and focus, and focusing it
   surfaces its label — the width expansion, halo and raised z-index the label
   already has on hover, driven by focus on the mark. The label becomes
   presentational.

   Deliberately not done as its own change. This work replaces per-event tab stops
   with one region stop plus arrow keys, at which point the primary unit has to be
   the thing that always exists — the mark — with the label highlighting as the
   reader arrows along. Landing mark-as-primary first would mean building mark focus
   styling twice, and the per-event stop count is a problem whichever element owns
   it.

**Tab order: slide content before prev/next arrows — done.** `SlidePlayer.svelte` now
   renders the prev/next/fullscreen buttons before the slide loop inside
   `.tl-player__stage`, so Tab reaches the nav controls before any in-slide links (arrows
   → fullscreen → in-slide links), matching TL3's ordering. (Absolute positioning means
   the DOM reorder doesn't affect visual layout.) `pauseSlide`'s lookup of the active
   slide element was switched from `stage.children[index]` to
   `stage.querySelectorAll(':scope > .tl-slide')[index]` since it can no longer assume
   slides are the stage's first children. — TL3 #763

---
## 2. Feature Roadmap (Post-Launch / Someday-Maybe)

Everything below is a candidate, not a commitment. Rated by **Value** (impact if built) and
**Complexity** (rough effort), with a priority call. TL3 issue numbers are for reference/test
cases, not requirements to match TL3 behavior exactly.

### Group & marker theming — High value, Medium-Large complexity

The most-requested TL3 gap (#847, #489, #798). Rough UX direction: an auto-suggest/create
text box for assigning an event to a group (encourages consistent naming across slides),
paired with a GitHub-tag-style color picker. Marker colors would not be independently
settable — instead, a slide's background color could optionally propagate to its marker via
a toggle next to the background-color control ("marker too?"). Background *images*
propagating to markers is out of scope (too visually noisy at marker scale).

### Custom typography — Medium value, Medium complexity

No per-timeline font override exists today (`TLSettings` has no font field; the player
always uses its built-in font stack). Would need a schema field, a font-picker/loader in
`SettingsPanel.svelte`, and CSS custom-property plumbing through the player. Also affects
the poster/`og:image` generator (`packages/authoring/src/lib/poster.ts`) — it currently
hardcodes `system-ui` for headline/description text via Canvas 2D, so once custom fonts
exist, the poster would need to load/apply the same font (e.g. via `FontFace`) to stay in
sync with the real timeline's look, or explicitly fall back with that tradeoff understood.

### Eras — High value, Large complexity, **needs a design pass first**

Not yet implemented at all. TL3 issues (#292 unbounded/ongoing eras, #229 overlap, #321
background colors, #838 same start/end date) define roughly what a full implementation
needs. **Do not start building against the TL3 schema** — sketch UX prototypes first, since
this is a big enough feature that the shape is worth getting right before investing.
Unbounded/ongoing eras (#292) may turn out to be covered by event durations + an end title
slide instead of a distinct era feature — worth resolving together.

### Ending title slide — Medium-High value, Small-Medium complexity

Mirror of the existing opening title slide, shown at the end (#204). Pairs naturally with a
`start_at_end` option (#547) for "open at the last event."

### RTL layout support — Medium value, Medium complexity

i18n infrastructure (flat JSON + `Intl.DateTimeFormat`) should already support this; layout
(slide direction, TimeNav direction) is untested and likely needs CSS logical-property
work. — TL3 #828

### Deep link to event by ID — Medium value, Small-Medium complexity

`start_at_slide_id`-equivalent + URL-based navigation (#473, #676). Natural companion to
hash-bookmark cleanup (#382, #341).

### Auto-advance / play mode — Medium value, Medium complexity

Kiosk/presentation use case (#882, #280). Needs a pause-on-interaction story and to respect
`prefers-reduced-motion`.

### Uncertainty / fuzzy dates — Medium value (scholarly/journalism niche), Small-Medium complexity

Substantially covered now that the `display_date` field is authorable (see Decided/Resolved
below) rather than needing a distinct "uncertainty marker" UI. — TL3 #499

### Quick search / locate headline from TimeNav — Medium value, Medium complexity

Useful once timelines get long. — TL3 #631

### Swipe left/right to navigate on touch devices — Medium-High value, Small-Medium complexity

`SlidePlayer.svelte`'s stage has no touch/swipe handling today — only the prev/next
arrow buttons and keyboard arrows advance slides. On a phone or tablet, swiping the
slide itself feels like the natural gesture and is what TL3 lacked too. `TimeNav.svelte`
already uses pointer events for its own drag-to-scrub interaction, so there's a working
pattern in the codebase to follow; the main design question is distinguishing a
horizontal swipe from vertical scroll and from taps on in-slide links/media (e.g. a
horizontal-distance/velocity threshold before treating it as navigation, rather than
capturing every touch).

### Navigator marks had no hover feedback — done.

Both marks now take `--tl-color-nav-marker-hover` under the pointer, the same
token the label already used and the only one each skin calibrates against its
own nav background. A dot and a span bar are the same thing to a reader — this
event, on the timeline — so they answer the pointer the same way; the bar says
it across both borders and the rule between them, since that is what draws it.
An active mark holds its own colour on hover, as the active label does, rather
than trading the one signal saying which slide you are on for something the
cursor already says.

This entry previously described it as a span-bar question, on the grounds that
the dots already had a colour change. They did not: `.tl-nav__dot` had no
`:hover` rule at all, only a `background` transition on its `::before` that
nothing ever triggered. So the bar was not the odd one out — the label was the
only mark in the navigator that responded to hover, and the fix was to give
both marks the feedback rather than to pick an opacity for one of them.

`--tl-nav-span-bar-hover-opacity` still applies and still defaults to the
resting `0.75`, so a theme that was already lifting the bar's opacity keeps
doing so; it is simply no longer the only thing hover has to work with.

### Media: fixes and small adds — Low-Medium complexity each, do opportunistically

- **YouTube start/end params — done.** `resolveMedia` parses `t`/`start`/`end`, including
  `1h2m3s`-style durations; regression tests added in `resolver.test.ts` (#779).
- **Wikipedia image caption/credit prefill — done.** Confirming a `wikipediaimage` URL in
  `EventEditor.svelte` (`confirmUrl` → `maybePrefillFromWikipedia`) now fetches
  `extmetadata` from the Commons/Wikipedia `imageinfo` API and, only for fields still
  blank, fills `caption` from `ImageDescription` and `credit` with a link back to the
  file's description page, labeled `"<Artist> via Wikimedia Commons"` (or `"...via
  Wikipedia"`) when an `Artist` field is present, else just the site name. The `Artist`
  field reliably reflects the actual creator rather than whoever technically uploaded the
  file — confirmed against a file whose `Permission` metadata shows it was uploaded by a
  bot/reviewer distinct from the Flickr photographer named in `Artist`. New helper:
  `packages/authoring/src/lib/wikipediaPrefill.ts`. Also fixed two related timing bugs:
  (1) `confirmUrl()` used to set `editingMedia = false` synchronously, closing the whole
  media editor (and unmounting the caption/credit rich-text fields) before the prefill
  fetch resolved, so filled-in values only became visible after reopening the editor —
  `confirmUrl` no longer closes the panel itself; a new `confirmUrlAndClose` (Done button,
  blur-outside-the-editor) does the confirm-then-close. (2) The prefill lookup was gated
  behind an explicit confirm (Enter/Tab/Done) while `MediaPreview.svelte`'s own image-src
  fetch (`wikiImagePromise`) fires reactively off `resolved.kind` the instant the URL
  parses as recognizable — two redundant calls to nearly the same MediaWiki API on two
  different triggers, which is why the image would appear well before the caption/credit
  did. `maybePrefillMediaText` is now driven by the same reactive signal (an `$effect` on
  `mediaInput.resolved.kind`) instead of being called from `confirmUrl`, so caption/credit
  land alongside the image preview with no confirm step needed at all. Verified live: typing
  the URL and never pressing Enter/Tab/Done still fills Caption and Credit in place a
  couple seconds after the preview image appears, and re-editing the same URL after
  hand-editing the caption left the author's text alone.
- **Flickr caption/credit prefill — done.** Confirming a `flickr` URL now also runs through
  `maybePrefillMediaText`, calling the new `fetchFlickrPrefill`
  (`packages/authoring/src/lib/flickrPrefill.ts`, JSONP-based like the player's own
  `fetchFlickrOEmbed` since Flickr's oEmbed endpoint has no CORS headers). Fills blank
  `caption` from the oEmbed `title` and blank `credit` with a link labeled by
  `author_name` back to the photo page. Verified live (#827).
- **`width`/`height` on `<img>` tags — done where the source API provides real dimensions**
  (#673). Wikipedia article thumbnails, Wikipedia file lookups (needed `iiprop=size` added
  to the MediaWiki query — `url` alone doesn't return dimensions), Flickr oEmbed, and
  Bluesky embedded images/video now set explicit `width`/`height` from the fetched
  metadata. The plain author-supplied `image` kind (a bare URL with no metadata fetch)
  still has no intrinsic size available and is unchanged — closing that gap needs either a
  schema field populated at authoring/upload time or a dimension-probing fetch, which is
  more than "small complexity."
- OpenStreetMap embed — not in TL3 either; reasonable new addition, low complexity.
- Google Slides / Facebook public video / MathJax — niche, evaluate on request. MathJax
  may already be reachable through the existing HTML/blockquote embed path.
- **Media editor: split into independently toggleable sub-fields — Medium complexity,
  not started.** `EventEditor.svelte`'s media editing is currently one monolithic
  `editingMedia` flag covering URL, caption, credit, and alt text together — closing any
  one of them (e.g. confirming the URL) collapses the whole panel, unlike headline/body
  which already have independent `editingHeadline`/`editingBody` open state. Worth
  revisiting once there's a second reason to touch this (e.g. another prefill source, or
  a caption-only quick-edit request) so the caption/credit fields can stay open and
  editable independent of the URL field's own confirm/close cycle, and vice versa.
- **Decided against: autoplay on YouTube/video links** (#625) — user-hostile, not adding.
- **`at://` URIs directly in `media.url`** (Currents/Grain/Plyr and similar ATProto apps) —
  maybe. `resolveMedia` has no `at://` branch today; the in-progress repo browser
  (`collections.ts`) resolves records client-side rather than storing at-URIs in JSON.
  Would need an `at://` parsing branch plus sharing the per-app record-shape knowledge with
  `core`/`player`, following the existing async-resolve pattern (Bluesky/Twitter/TikTok).
  Notably the only path for Grain/Plyr, which have no confirmed web-view URL to fall back on.

### Opening a published timeline twice made two drafts — fixed, with one case left open

Opening a record from "In your account" used to mint a fresh local draft every time:
`createDraft` calls `newDocId()` unconditionally, and `noteDraft` dedupes by draft id,
which a new draft never collides on. Open the same timeline twice and the home screen
listed it twice, both "edited just now", both carrying the same `atUri` — two claims on
one published record, where whichever was opened last silently won the next publish.

Not a Yjs merge problem, though the comments nearby explain why it looked like one. A
fresh `Y.Doc` per draft is deliberate: a document carries its whole history, so pouring
a second timeline into an existing one persists both, and `openDraft` attaches to an
empty doc because attaching merges. That is a reason not to reuse a *document*, not a
reason to skip looking for an existing *draft*. `handleOpenRecord` now checks
`listDrafts()` for one carrying this `atUri` and reopens it.

**Left open: the stale case.** If the record was published from another browser since,
the local draft is older than what is in the account, and reopening it shows the older
content without saying so. `listTimelines` already returns each record's `createdAt`
and every draft has an `editedAt`, so the comparison is available — what is missing is
the decision about what to do with it: warn, offer both, or let the newer one win.
Related, and removed by the same fix: there is now no way to pull a fresh copy from
the published version and abandon local edits, which the duplicate drafts used to
provide by accident.

### Authoring vocabulary pass — done

"PDS" appeared in eight user-facing strings. The audience is people who reached for
Google Sheets, so the term is wrong in a label — but two of the eight deliberately
*define* it, which is why this was not a find-and-replace.

The six labels now say what the author did or where the thing is, not what the
infrastructure is called: the `PDS · image` badge is `Uploaded · image`, "Stored on
your personal data server (PDS)." is "Stored with your account, not on our servers.",
"Publish to your PDS" and "Reload from your PDS" say "your account", and the upload
help line says "stored with your account". The two glossary entries in the sign-in
modal keep the term, since explaining it is their whole job — one introduces it with
its expansion, the other uses it once in the sentence about migrating providers.

The save/publish split went with it. A write to the account is "publish", never
"save": the persistence warning said "Save to your account to keep it" and now says
"Publish"; the glossary's "Save your timeline" is "Publish your timeline". The home
screen's own headings were settled separately — see [P14] in
[phase1-sync-conflicts.md](phase1-sync-conflicts.md), which replaced "In this browser"
and "In your account" with one list whose rows say where each timeline stands.

### Renaming a timeline may read as "Save as" — Low priority, unconfirmed

Changing the display name in the editor subnav edits the title of the timeline you are
already in. Someone used to desktop software could take it for "Save as" and expect a
second, separately-named copy, then find their original gone — and the draft index
lists drafts by title, so the old name genuinely disappears from the home screen.

Unlikely enough to leave alone for now, and worth confirming against a real user before
designing for it. If it turns out to bite, the cheap answer is wording near the field
rather than a new concept; a real duplicate command is a different feature.

### Component testing — Infrastructure, Medium complexity

There are no Svelte component tests. The suite covers `lib/` thoroughly — documents,
history, persistence, media resolution, the focus trap's own logic — and stops at the
component boundary, so everything about how a component actually behaves when mounted
is verified by hand or not at all.

What that costs is specific rather than theoretical. The dialog work landed with its
tabbable-set and wrap logic tested and its *wiring* untested: whether opening the
settings panel from the subnav resolves focus in the right order, whether an error
banner appears when an open fails, whether a row re-enables after a failure. Those are
the parts that broke, and the parts no test watches. The blob-ref regression is the
same shape — a crash on a path with no coverage between the store and the screen.

`@testing-library/svelte` with the existing happy-dom setup is the obvious starting
point. The first one is the expensive one: mounting a component means confronting the
auth module, `import.meta.env`, IndexedDB persistence and the OAuth client, so part of
this work is deciding what gets faked and where that seam lives. Worth doing on a
component with few dependencies first — `SettingsPanel` or `DatePicker` — rather than
starting with `EditorView`.

### Alternative calendars & generalized timespans — Low priority, Large complexity, speculative

Two distinct asks with no TL3 issue numbers, from community requests: (a) non-Gregorian
calendar support (Jewish, Islamic, etc.), (b) timespans not anchored to specific dates
("processes" rather than events). Both need real research before sizing — flagging so
they're not forgotten, not because they're near-term.

### Config knobs (disable minor ticks, remove TimeNav, TimeNav-only mode, fill-frame title slide, logarithmic/non-linear scale) — Low priority individually, Small complexity each

Bucket of TL3 config options (#674, #542, #448, #300, #662, #394) with no strong signal yet.
Revisit if a specific request materializes rather than building speculatively.

### Undated / interstitial slides — Low priority, Medium complexity, deferred

Slides with no date, placeable anywhere (not just as the title slide). Problem: TimeNav is a
time axis, so an undated slide has no coordinate — would need to float, pin to an adjacent
event, or hide from the scrubber. Needs its own design pass; not worth building without
demonstrated demand.

### IIFE / `<script src>` standalone bundle — Low priority, Small complexity, deferred

TL3-legacy consumption pattern. Modern consumers should use npm or the iframe embed. If
demand shows up, it's a second ~20-line Vite config that doesn't touch the npm packages or
embed page.

### Collaboration, noticed while using it (2026-12-01)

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
still open. `readerMode` is `!!collabId && collabCanWrite === false`, and
`collabCanWrite` is `null` until the membership reply lands — so "we do not
know yet" currently renders as the full editor. It needs to render neither
until the room has answered. Only on a fresh load; a role change while the
editor is open switches cleanly.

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

### Collaborative behaviour still untested, now that there is a way (2026-12-04)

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

### Three more defects, found by writing those tests (2026-12-04)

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

### Undo of a slide deletion rolled prose back to the last publish (2026-12-04)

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

### What two people at two keyboards found (2026-12-04)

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

### Hibernation, half-verified (2026-12-04)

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
updates. Nothing here has run on Cloudflare's own infrastructure either,
where eviction is their decision and the pauses are real ones; that still
waits on there being an environment to deploy to, which is the same thing
blocking `pnpm --filter @timeline-ng/collab deploy`.
