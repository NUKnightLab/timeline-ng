/*
 * Build-time switch for the code that fetches live data for embedded media
 * (Bluesky/Twitter/SoundCloud/Flickr/Wikipedia cards, Wikimedia and Flickr
 * backgrounds).
 *
 * It is on everywhere except the tile build, which defines
 * __TL_REMOTE_CARDS__ as false: a webtile can't make network requests, so the
 * bundler drops this code instead of shipping it unreachable. When the
 * constant is not defined (every other build, tests), it stays on.
 */
declare const __TL_REMOTE_CARDS__: boolean | undefined;

export const REMOTE_CARDS: boolean =
  typeof __TL_REMOTE_CARDS__ === 'undefined' || __TL_REMOTE_CARDS__;
