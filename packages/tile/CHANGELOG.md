# Changelog

All notable changes to `@knight-lab/timeline-ng-tile` are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.0]

First release: `npx @knight-lab/timeline-ng-tile timeline.json` builds a timeline into a
[webtile](https://webtil.es/) source directory.

- Reads a local `timeline.json`, or an `at://` / `https://` timeline.
- Remote images and backgrounds are bundled into the tile; embeds (YouTube, Vimeo, Bluesky, …) become
  link cards, since a tile can't make network requests.
- Fonts are downloaded at build time (`--heading-font`, `--body-font` take any Google Fonts family).
- `--css` adds a custom stylesheet, with remote `@import`s and `url()`s inlined.
- Writes `manifest.json` and fails the build if the output would load anything remote.
