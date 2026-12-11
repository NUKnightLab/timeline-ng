# The atmosphere playground

A standalone page that builds the shell of a timeline from public records in an ATProto repo. You
enter a handle or DID, tick the records to keep, preview them, and download timeline JSON to import
into the authoring tool (**Make a timeline → From file**). It signs in to nothing and writes
nothing. It is deliberately not part of the authoring app.

- Source: `apps/atmo-playground/` (`@timeline-ng/playground`, private, not published to npm).
- Run: `pnpm playground`, then http://127.0.0.1:5320.
- Deploy: `scripts/deploy.sh stg|prd` syncs it to `ng/playground/` beside the embed. It carries
  `noindex` and is unlisted, not private: anyone with the URL can use it.
- Tests: `pnpm --filter @timeline-ng/playground test:run`.

## How it works

1. `atproto.ts` resolves the handle to a DID and PDS (public endpoints only), then `describeRepo`
   lists the repo's collections.
2. Each **adapter** in `src/adapters/` declares the collections it reads. The page offers only the
   adapters whose collections the repo has, and lists the repo's other collections that have none.
3. An adapter turns records into candidate slides. Spans use `end_date`; `group` becomes a row in
   the player's navigation.
4. The selection becomes `{ title, events }`, validated with core's `validateTimeline`.

Adapters today: calendar events (`community.lexicon.calendar.event` and Smoke Signal's
`events.smokesignal.calendar.event`) and Sifa positions and education (`id.sifa.profile.*`).
Adding one is a new file plus a line in `adapters/index.ts`.

Choices worth knowing:

- Event times are shown in the event's own timezone, not UTC or the viewer's.
- A Sifa position with no end date runs to the current month and is labelled "Present".
- The JSON carries **no source links**. Someone polishing the result would have to delete one per
  slide. The checklist links each row to its record on pdsls.dev instead.
- Event images use the PDS `getBlob` URL with `media.mimeType`. That URL has no file extension, so
  the player recognises it as an image only through the MIME type, which is why `fromTL3` was
  changed to keep that field on import.

## What we found about the sources (2026-12-11)

Measured while deciding what to build, by running `describeRepo` over several seed sets.

- **The 38 posters on bsky38.com** (40 handles on the page) have Bluesky posts and little else in
  common. Outside `app.bsky.*`, nothing is shared across more than ten repos, and the dated
  collections that exist (`fm.teal.*` plays, bookhive, popfeed, Tangled, Leaflet and standard.site
  documents) appear in two to four repos each. They are a poor test set for events and a reasonable
  one for posts.
- **Sifa's "profile of the day"** posts are a good seed: the account posts daily at 12:00 UTC with
  one @-mention. Paging back through its feed gave **178 featured profiles**; 177 have at least one
  position, averaging about ten positions and two education records. This is the deep source of
  date-range data.
- **atmo.rsvp** writes `community.lexicon.calendar.event`, with `name`, `description`, `startsAt`,
  `endsAt`, `timezone`, `mode`, `uris`, a thumbnail blob, and a `bskyPostRef`. Its `/events` page
  links each event as `/p/<did>/e/<rkey>`. There is no listing API we know of; to find organizers,
  scrape that page, or take a DID and `listRecords` its event collection.

Sifa position fields: `title`, `company`, `startedAt` and `endedAt` (`YYYY-MM`, end absent when
current), `employmentType`, `workplaceType`, `isPrimary`, `skills` (array of `at://` URIs).
Education: `institution`, `fieldOfStudy`, `startedAt`, optional `endedAt`.

## Not built

- **Curated Bluesky posts** (the only source every account has). Would need filters (has media, has
  link, minimum likes), and `createdAt` is when the post was made, not when anything happened.
- **Dense activity** (plays, reads, commits) would need aggregation.
- Smoke Signal's own NSID is read with the events adapter but was only checked against the community
  lexicon's record shape.
- Adapters as data rather than code: see [panproto-adapters.md](panproto-adapters.md).
- Authoring integration. Not planned; the JSON hand-off is the design.
