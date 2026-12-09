# @timeline-ng/tile

Builds a timeline into a [webtile](https://webtil.es/llms.txt) source directory.

```sh
pnpm --filter @timeline-ng/tile build:tile <timeline.json> <outDir>
pnpm --filter @timeline-ng/tile build          # samples/hello.json → dist/
```

Preview the output in [Blastile](https://make.webtil.es/) ("Watch tile dir…"), then publish with
`atile publish -s <outDir>`.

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
- Network-dependent embed markup (an iframe) is dropped with a warning; plain markup is kept.

Pass `--no-bundle-images` to turn the image copying off — images then become link cards instead.
Copying a third-party image republishes it under the author's identity; hotlinking was already
their responsibility, but the author should choose it.

The bundle still carries the player's Bluesky/SoundCloud/Wikipedia card code; it is unreachable once
remote media is gone. See `docs/roadmap.md`, "Publish a timeline as a webtile".
