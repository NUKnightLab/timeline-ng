import type { TLEvent } from '@knight-lab/timeline-ng-core';
import { blobUrl } from '../atproto.ts';
import type { Adapter, Candidate, RepoRecord, SourceContext } from '../types.ts';
import { escapeHtml, paragraphs, str, wallClock } from './util.ts';

/*
 * Calendar events. Written by atmo.rsvp and others to the community lexicon,
 * and by Smoke Signal to its own NSID with a near-identical shape — so one
 * adapter reads both, leniently: only `name` and `startsAt` are required.
 */
export const EVENT_COLLECTIONS = [
  'community.lexicon.calendar.event',
  'events.smokesignal.calendar.event',
];

interface NamedLink {
  uri?: string;
  name?: string;
}

function thumbnailCid(value: Record<string, unknown>): { cid: string; mimeType?: string } | undefined {
  const media = value.media;
  if (!Array.isArray(media)) return undefined;
  const pick =
    media.find(m => m?.role === 'thumbnail' || m?.role === 'header') ??
    media.find(m => m?.content?.ref?.$link);
  const content = pick?.content;
  const cid = content?.ref?.$link;
  return typeof cid === 'string' ? { cid, mimeType: str(content.mimeType) } : undefined;
}

export function eventToCandidate(rec: RepoRecord, ctx: SourceContext): Candidate | undefined {
  const v = rec.value;
  const name = str(v.name);
  const startsAt = str(v.startsAt);
  if (!name || !startsAt) return undefined;

  const tz = str(v.timezone);
  const start = wallClock(startsAt, tz);
  if (!start) return undefined;
  const endsAt = str(v.endsAt);
  const end = endsAt ? wallClock(endsAt, tz) : undefined;

  let html = '';
  const description = str(v.description);
  if (description) html += paragraphs(description);

  const links = (Array.isArray(v.uris) ? (v.uris as NamedLink[]) : []).filter(l => str(l?.uri));
  if (links.length) {
    html +=
      '<ul>' +
      links
        .map(l => `<li><a href="${escapeHtml(l.uri!)}">${escapeHtml(l.name || l.uri!)}</a></li>`)
        .join('') +
      '</ul>';
  }

  const event: TLEvent = {
    start_date: start,
    ...(end && Date.parse(endsAt!) > Date.parse(startsAt) ? { end_date: end } : {}),
    text: { headline: escapeHtml(name), text: html },
    group: 'Events',
  };

  const thumb = thumbnailCid(v);
  if (thumb) {
    event.media = { url: blobUrl(ctx, thumb.cid), mimeType: thumb.mimeType, alt: name };
  }

  return { id: rec.uri, adapterId: 'events', event, sortMs: Date.parse(startsAt) };
}

export const eventsAdapter: Adapter = {
  id: 'events',
  label: 'Calendar events',
  collections: EVENT_COLLECTIONS,
  toCandidates(records, ctx) {
    return records
      .map(r => eventToCandidate(r, ctx))
      .filter((c): c is Candidate => !!c)
      .sort((a, b) => a.sortMs - b.sortMs);
  },
};
