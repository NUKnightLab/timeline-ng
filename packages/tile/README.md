# @timeline-ng/tile

Turns a `timeline.json` into a [webtile](https://webtil.es/llms.txt) source directory. Needs only
Node 18+.

```sh
npx @knight-lab/timeline-ng-tile timeline.json [outDir] [--no-bundle-images] [--heading-font NAME] [--body-font NAME] [--css theme.css]
```

`outDir` defaults to `<timeline>-tile`. The build needs the network (fonts, images, link-card lookups). Then preview it in [Blastile](https://make.webtil.es/)
("Watch tile dir…") and publish with [`atile`](https://webtil.es/llms.txt):

```sh
npx -p @dasl/tiles atile login
npx -p @dasl/tiles atile publish -s timeline-tile
```

## Working on this package

`pnpm build` prebuilds the player into `template/` and writes `lib/fonts.json` (both gitignored),
which is why the published CLI needs no bundler and is only ~80 KB. After changing the player, core, or `src/`, rebuild the template; then
`pnpm sample` builds `samples/hello.json` into `dist/`.

## How it works

**Fonts** are downloaded at build time, not shipped:

- The timeline's `fontPairing` is fetched slice by slice from the URLs pinned in the repo's font
  manifest, each checked against its SHA-256 (a mismatch stops the build). `@font-face` rules keep
  their `unicode-range`, so a viewer loads only the scripts the text uses.
- `--heading-font` / `--body-font` take any [Google Fonts](https://fonts.google.com/) family. All its
  slices (every script) are downloaded, so a family with many scripts adds many files; mind your PDS's
  record size limit. These override the pairing's tokens with an `!important` rule, because the player
  sets its pairing inline. They are not hash-pinned. If both are given the pairing's fonts are skipped.
  The fallback stacks are Georgia/serif for headings and Helvetica/sans-serif for body.

**Custom CSS** (`--css theme.css`, for people comfortable writing it). The stylesheet is linked last, so
it follows the player's own. Theme with the player's `--tl-*` tokens (see
`packages/player/src/styles/base.css`); the example in `apps/example-custom-theme` shows the pattern.
Remote references are downloaded into the tile and rewritten: `@import` of a Google Fonts stylesheet
is inlined and its font files saved, `url(https://…)` fonts go to `fonts/`, images to `media/`
(3 MB cap). A reference that can't be fetched is an error, and the failed build removes its output
directory. Two gotchas:

- The player sets its font pairing as inline custom properties on `.tl-player`, so a rule that
  sets `--tl-font-heading`, `--tl-font-body`, `--tl-body-size`, `--tl-headline-size` or
  `--tl-headline-weight` needs `!important` to win. The build warns when it sees one without.
- The player also sets `data-tl-theme` on `.tl-player` itself, so light/dark overrides must target that
  element (or a descendant), not an ancestor.

A tile can make no network request at runtime, so the timeline is shipped as `/data.json` and
fonts are copied in from `packages/embed/public/fonts`. The script fails if the HTML or CSS names a
remote load.

**Remote media.** At build time (network allowed):

- **Images** — direct image URLs and Wikimedia files (file pages, `#/media/` viewer links,
  `upload.wikimedia.org`) are downloaded into `media/` and the slide points at the local copy.
  Wikimedia files are scaled to 1000px wide by the Wikimedia API, because originals can be tens of
  megabytes and a PDS caps blob size. Images over 3 MB, or that fail to download, fall back to a card.
- **Backgrounds** — bundled the same way; anything that isn't an image is dropped with a warning.
- **Everything else** (YouTube, Vimeo, SoundCloud, Google Maps, Wikipedia articles, …) becomes a
  link-out card: a title and thumbnail looked up now (oEmbed, the Wikipedia REST summary, or `og:`
  tags), with the thumbnail saved into `media/`. The card is an `<a>` rendered by the player as
  embed-markup and styled by `src/linkcard.css`. Lookups fail soft to a plainer card.
- An `<iframe>` embed becomes a link card for its `src` (YouTube and Vimeo embed URLs are mapped back to the watch page, and the iframe's `title` is the fallback card title). Plain markup such as a pull-quote is kept. `<object>`/`<embed>` and markup with a remote `src` are dropped with a warning, since there is nothing to link to.

Pass `--no-bundle-images` to turn the image copying off — images then become link cards instead.
Copying a third-party image republishes it under the author's identity; hotlinking was already
their responsibility, but the author should choose it.

The bundle still carries the player's Bluesky/SoundCloud/Wikipedia card code; it is unreachable once
remote media is gone. See `docs/roadmap.md`, "Publish a timeline as a webtile".
