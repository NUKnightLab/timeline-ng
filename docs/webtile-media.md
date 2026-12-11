# Webtiles as a media type

**Status (2026-12-11): investigated, not started.** Nothing here is implemented. This records what
we learned about embedding *any* tile (not just our own timeline tiles) in a timeline slide, so the
work can be picked up without redoing the investigation. The opposite direction, publishing a
timeline *as* a tile, is shipped as a CLI; see [roadmap.md](roadmap.md) section 3 and
`packages/tile/README.md`.

## The goal

A slide's `media.url` can point at a tile: an `at://…/ing.dasl.masl/<rkey>` record, or an
[appmosphe.re](https://appmosphe.re/) page URL such as
`https://appmosphe.re/@knightlab.northwestern.edu/3n4bgmo4ej224`. The player runs it in a sandboxed
frame, like the other embed kinds.

Today such a URL would fall through `resolveMedia` to the catch-all `iframe` kind. An appmosphe.re
URL would load the *index page*, not the tile; an `at://` URI would not load at all.

## What a tile is (from dasl.ing/tiles.html and webtil.es/llms.txt)

- A record in collection `ing.dasl.masl`, key type `tid`. Fields: `cid` (DRISL CID of the manifest),
  `tile` (the MASL manifest), `createdAt`.
- Manifest: required `name` and `resources`; optional `description`, `icons`, `screenshots`,
  `sizing`, `categories`, `prev`. `resources` maps absolute paths to `{ src: <blob ref>,
  content-type, … }` and must contain `/`.
- `sizing`: `width`, `height`, `minWidth`, `minHeight`, `maxWidth`, `maxHeight`, `fit`. The
  Women in Computing tile is 640×480, min 280×280.
- Every resource is checked against its CID before use. A tile can make no network request.
- Address: `at://<did|handle>/ing.dasl.masl/<rkey>`.

## What we verified

**`dock/?tile=` does not take an `at://` URI.** Loading
`https://load.webtil.es/.well-known/web-tiles/dock/?tile=at://did:plc:…/ing.dasl.masl/…` returns
400 "Not a tile origin." The `tile=` value must be an origin the loader has already allocated.

**appmosphe.re does the resolving in page JavaScript.** Its rendered iframe is:

```html
<iframe src="https://load.webtil.es/.well-known/web-tiles/dock/?tile=fbimkvyjpwcopamcvpaz.webtil.es"
  sandbox="allow-scripts allow-same-origin allow-forms" credentialless
  allow="sync-xhr 'none'" style="width:640px;height:480px" title="Women in Computing">
```

`tile=` is a per-load random subdomain. The frame is the *output* of a load step, so an embedder
cannot construct its URL from the `at://` string. The loader must run in the embedding page.

**`@dasl/tile-loader` 5.1.0 is the loader.**
- `new TileMothership({ loadDomain })`, `.init()`, `.addLoader(new ATTileLoader())` (from
  `@dasl/tile-loader/at`), `await .loadTile(uri, { cid?, manifestCid? })`, then
  `tile.renderContent()` (the iframe) or `tile.renderCard()` (metadata only).
- `ATTileLoader` resolves handles and DIDs (plc.directory), calls `com.atproto.repo.getRecord` and
  `com.atproto.sync.getBlob`, and verifies CIDs.
- It registers **no service worker** in the host page. The worker runs on the loading server's
  origin inside the frame, so it cannot clash with the player or the embedding site.
- Size, unminified and gzipped: core 24 KB, `/at` 11 KB, `/link` 7 KB, `/size` 6 KB. Not yet bundled
  or minified, so the real cost is unmeasured.
- Browser only (DOM, `fetch`, iframes).
- Options worth knowing: `cidOrigins`, `startDeadline` (15 s, then an `error` event with reason
  `timeout`), a per-tile message/request `budget`, and `refuse` to strip browser features from the
  frame. A pinned load that finds a different tile fails with `record-changed`.
- Outbound links from a tile are requests to the host page; use `tileLinks` from `/link`. Nothing
  opens unless the host says so.

**Not verified.** Whether `dock` replaced the `host` path the guide documents. Whether the loader
works inside a Svelte component without side-effect problems. Its real bundle cost. Behaviour in
Firefox and Safari: only Chromium enforces `Connection-Allowlist`, so there a tile may reach its
author's network. No prototype has been run in the player.

## Shape of the work

1. **core:** add `{ kind: 'webtile'; uri: string }` to `ResolvedMedia`, detected ahead of the
   catch-all. Normalise `at://`, `appmosphe.re/@handle/rkey`, and a bare record reference to one
   `at://` URI. No new dependency; tests in `resolver.test.ts`.
2. **player:** a `webtile` branch in `MediaDisplay.svelte`. `await import('@dasl/tile-loader')` and
   `/at` only when a slide needs it, so other timelines pay nothing. Share one mothership. Show a
   card while loading and on failure (`error`, `timeout`, `record-changed`). Size the frame from the
   manifest `sizing` and the `/size` protocol. Route outbound links through `tileLinks`. Destroy the
   tile on slide change. Expose `loadDomain` as a player option.
3. **tile build (`packages/tile`):** an embedded tile cannot load from inside a tile, so a `webtile`
   slide becomes a link card, like the other embeds. The card can use the manifest `name`,
   `description` and first screenshot, fetched at build time, and link to the appmosphe.re page.
4. **authoring:** recognise the URL forms in `mediaInput.ts` and preview with a card in
   `MediaPreview.svelte`. Today `iframe` is treated there as "embed markup".
5. **housekeeping:** the media list in memory, user docs, and the `[Unreleased]` section of
   `packages/core/CHANGELOG.md` and `packages/player/CHANGELOG.md`.

Do a prototype before step 1: mount `at://did:plc:xcinm6zyywmiymjyz67qgm72/ing.dasl.masl/3n4bgmo4ej224`
in the player with the loader and see what it costs.

## Asks (judgeable without reading the code)

| | Question | Default if no view | What would change it |
|---|---|---|---|
| A1 | Should authors be able to **pin** a tile to the version they saw, so a later edit by the tile's owner cannot change what viewers see? | Off, with an authoring checkbox. | If tiles you embed are not yours, on by default is safer. |
| A2 | Which **tile host** does the player load from? | `load.webtil.es`, overridable by an option. | If depending on a third-party service is unacceptable, self-host `@dasl/tile-server`. |

## Decisions (engineering calls, recorded for visibility)

| | Decision | Why | What would overrule it |
|---|---|---|---|
| P1 | Use `@dasl/tile-loader` behind a dynamic `import()`; do not reimplement record fetch, CID verification and registration. | The iframe URL cannot be derived without it, and re-implementing verification is a security liability. | The prototype shows the bundle or its dependencies are unacceptable. |
| P2 | Make it a regular dependency of the player package, not an optional peer. | The dynamic import already keeps it out of the main bundle. | The player's install size becomes a complaint. |
| P3 | Normalise all URL forms to `at://` in core, and keep core dependency-free. | The resolver is shared by player, authoring and the tile build. | A tile address form other than `at://` appears. |
| P4 | Copy the sandbox and `credentialless` attributes the loader produces; do not hand-roll them. | The loader owns the containment model, and an embedder can only remove permissions. | None expected. |

## Related

- Prior art for async media kinds: Bluesky, Twitter and TikTok in `MediaDisplay.svelte`.
- The `at://` bullet in [roadmap.md](roadmap.md) (Media: fixes and small adds) covers `at://` URIs
  for other apps' records; the tile case is the same branch with a different loader.
- Publishing the other way: `packages/tile/README.md`. Authoring-side "publish as tile" stays
  deferred; this doc does not change that.
