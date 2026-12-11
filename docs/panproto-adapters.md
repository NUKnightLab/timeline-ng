# Declarative adapters, and whether panproto should run them

**Status (2026-12-11): considered, not started. No action planned.** This records an analysis of
[panproto](https://panproto.dev/book/) as a way to outsource and formalize the adapters that turn
records in other lexicons into timeline events. It is from reading the book, not from running
panproto: nothing here was tried against the engine, and the WASM size and browser behaviour are
unmeasured.

## Where adapters are today

The [atmosphere playground](atmosphere-playground.md) has two adapters in
`apps/atmo-playground/src/adapters/`: calendar events and Sifa positions/education. Each is plain
TypeScript that maps one record to a `TLEvent`. Adding a source means writing code, so only we can
do it.

The appeal of formalizing them is the same as for the locale files: a mapping that is *data* is
something a contributor can supply without touching the app. The question is whether panproto is
the right engine for that data.

## What panproto offers

- Lexicon (schema) diffing, and migrations between schema versions.
- **Lenses**: two-way mappings between a source and a target schema, written as JSON, YAML or Nickel
  documents (`rename_field`, `apply_expr`, `compute_field`, and others).
- A value-rewrite expression language: arithmetic, string operations (`Split`, `Slice`, `Replace`,
  `Contains`, `++`), lists, records, conditionals. 60 builtins. No I/O.
- A TypeScript SDK, `@panproto/core`: a WASM engine for Node 20+ and for the browser through Vite.
- A breaking-change gate for CI.

## Why it does not fit the adapters yet

1. **The target is not a lexicon.** Timeline JSON is not an ATProto lexicon, and the book lists
   cross-protocol translation as a current limitation needing a repository-level bridge. Once a
   timeline *event* lexicon exists, lexicon-to-lexicon mapping stays inside one protocol, which is
   the supported path. That lexicon is the prerequisite for everything below. (A record-level
   lexicon already exists at `lexicons/com.knightlab.timeline.json`; it is a repo artifact, not a
   published one.)
2. **Dates.** The expression language has no date, time or timezone builtins. Partial dates such as
   Sifa's `2015-10` could be done with `Split` and `StrToInt`. The events adapter converts a UTC
   `startsAt` to the event's own wall-clock time with `Intl`, and that cannot be expressed.
3. **Context and escaping.** Turning a blob into a URL needs the PDS and DID, which are outside the
   record. Escaping HTML and building paragraphs would be chains of `Replace`. The book describes
   resolver hooks for context-dependent builtins on the Rust evaluator; we could not tell whether
   the TypeScript path can register custom builtins.
4. **One record at a time.** A lens maps a record to a record. Anything needing several records, such
   as Sifa positions referencing skill records, is out of reach.
5. **Its main feature goes unused.** The point of a lens is round-tripping edits back to the source.
   Adapters only ever go forward, so the machinery would be carried for nothing.
6. **Maturity.** The book refers to fixes for complements taken by "0.78.0 or before", and value
   transforms are not included in `chain.toJson()`, so a stored adapter would have to be the whole
   lens document or the compiled artifact. Pre-1.0 and moving fast is a poor property for a
   dependency inside a published package.

## Where panproto fits better

- **Record-version migrations.** Published timeline records already carry `TIMELINE_RECORD_VERSION`.
  Migrating one version of the record to the next is same-protocol, structural and two-way, which is
  what lenses are for.
- **Breaking-change checks on our own lexicon**, in CI, with no runtime dependency.

## If this is picked up

In order:

1. Define the timeline event lexicon.
2. Reshape each adapter into a **field-mapping table plus a small registry of named transforms**
   (for example `isoToWallClock`, `blobUrl`, `partialDate`, `text`). That gives a declarative,
   contributable format now, keeps code as the escape hatch for what the table cannot say, and makes
   a later move to panproto (or anything else) a change of engine, not of design.
3. Try panproto for lexicon diffing and record-version migration before trying it for adapters.
4. Revisit it for adapters once it has date support or hookable builtins.

The cheapest experiment that would settle the adapter question: write the Sifa *position* adapter as
a lens document and see how far the expression language gets. Positions have no timezone problem,
so a failure there would be informative. Not done.

## Open

- Does the TypeScript SDK allow custom builtins or a resolver? (Would remove objection 3.)
- What does the WASM engine cost in bundle size and load time in the browser?
- Would a contributor rather write a lens document than a mapping table? Unknown until someone is
  asked.
