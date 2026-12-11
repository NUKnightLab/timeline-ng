# What is in here

Two kinds of file. **How-to** documents describe how to do something today and are kept current.
**Design and history** documents record a decision and the reasoning behind it; they are dated,
left in place once the work ships, and are the reason code comments can cite a bare `[P12]` or
`[A6]` and mean something. Don't delete one because its work is finished — the identifiers in it
are referenced from source.

## How-to

| | |
|---|---|
| [atproto-devnet.md](atproto-devnet.md) | Running a local ATProto PDS with OAuth write scopes, for browser development. |
| [atmosphere-playground.md](atmosphere-playground.md) | The standalone page that builds a timeline shell (JSON) from a repo's public records: how it works, how to run and deploy it, and what the source survey found. |
| [publishing.md](publishing.md) | How the two npm packages are released. Tag push, not `npm publish`. |
| [phase1-sync-conflicts-by-hand.md](phase1-sync-conflicts-by-hand.md) | The sync-conflict scenarios as a sequence you can drive by hand. |

## Where things are going

| | |
|---|---|
| [roadmap.md](roadmap.md) | Accessibility and feature work, partly from a review of TimelineJS3's open issues. The canonical list. |
| [webtile-media.md](webtile-media.md) | Embedding any webtile (`at://…/ing.dasl.masl`, appmosphe.re URLs) as a media type. Investigated, not started: what the loader needs, what was verified, the plan. |
| [panproto-adapters.md](panproto-adapters.md) | Declarative adapters, and whether panproto should run them. Considered, not started: what it offers, why it does not fit yet, what to do first. |
| [collaboration-findings.md](collaboration-findings.md) | A running log of what using collaborative editing actually turned up — defects, causes, what is still open. Dated entries, left in place. |

## Design and history

| | |
|---|---|
| [coauthoring.md](coauthoring.md) | The design the collaboration work builds to. Phases, the CRDT choice, what is deferred. Questions are `Q`-numbered. |
| [phase1-plan.md](phase1-plan.md) | Shipped. Adopting Yjs for local editing. |
| [phase1-undo.md](phase1-undo.md) | Shipped. How undo behaves, and what would justify revisiting it. |
| [phase1-sync-conflicts.md](phase1-sync-conflicts.md) | Partly shipped. A local draft and a published record that have diverged. Proposals are `P`-numbered. |
| [phase2-plan.md](phase2-plan.md) | The collaboration server: Durable Objects, invites, access control, live cursors. Judgement calls are `P`-numbered, open questions `A`-numbered. |
| [spaces-coauthoring.md](spaces-coauthoring.md) | Not started, and probably not going to be. Why we did not build on Atproto Spaces — kept because a rejected design explains the current one. |

User-facing documentation is not here. It lives in
[`packages/authoring/public/docs/`](../packages/authoring/public/docs/) and is served by the
authoring app.
