import { describe, expect, it } from 'vitest';
import { validateTimeline } from '@knight-lab/timeline-ng-core';
import type { RepoRecord, SourceContext } from '../types.ts';
import { eventToCandidate, eventsAdapter } from './events.ts';
import { sifaAdapter } from './sifa.ts';
import { wallClock, parsePartialDate, defLabel } from './util.ts';

const ctx: SourceContext = {
  did: 'did:plc:abc',
  pds: 'https://pds.example',
  now: new Date('2026-12-11T00:00:00Z'),
};

const eventRec = (value: Record<string, unknown>): RepoRecord => ({
  uri: 'at://did:plc:abc/community.lexicon.calendar.event/3x',
  cid: 'bafy',
  value,
});

describe('wallClock', () => {
  it('renders the wall-clock time in the given zone', () => {
    expect(wallClock('2027-01-04T19:33:00.000Z', 'America/New_York')).toEqual({
      year: 2027, month: 1, day: 4, hour: 14, minute: 33,
    });
  });
  it('falls back to UTC for a bad zone and undefined for a bad date', () => {
    expect(wallClock('2027-01-04T19:33:00.000Z', 'Nope/Zone')?.hour).toBe(19);
    expect(wallClock('garbage')).toBeUndefined();
  });
});

describe('partial dates', () => {
  it('keeps the precision it was given', () => {
    expect(parsePartialDate('2015-10')).toEqual({ year: 2015, month: 10 });
    expect(parsePartialDate('2015')).toEqual({ year: 2015 });
    expect(parsePartialDate('2015-10-03')).toEqual({ year: 2015, month: 10, day: 3 });
    expect(parsePartialDate(undefined)).toBeUndefined();
  });
  it('labels lexicon defs', () => {
    expect(defLabel('id.sifa.defs#fullTime')).toBe('Full time');
  });
});

describe('events adapter', () => {
  const rec = eventRec({
    name: 'Big Walk <12p> Speedrun',
    description: 'Line one.\n\nSecond & final paragraph.',
    startsAt: '2027-01-04T19:33:00.000Z',
    endsAt: '2027-01-04T20:33:00.000Z',
    timezone: 'America/New_York',
    uris: [{ uri: 'https://www.twitch.tv/gamesdonequick', name: 'Games Done Quick' }],
    media: [
      { role: 'thumbnail', content: { ref: { $link: 'bafkreiimg' }, mimeType: 'image/png' } },
    ],
  });

  it('maps a record onto a span slide with media, links and a source link', () => {
    const c = eventToCandidate(rec, ctx)!;
    expect(c.event.start_date).toMatchObject({ hour: 14, minute: 33 });
    expect(c.event.end_date).toMatchObject({ hour: 15, minute: 33 });
    expect(c.event.text?.headline).toBe('Big Walk &lt;12p&gt; Speedrun');
    expect(c.event.text?.text).toContain('Second &amp; final paragraph.');
    expect(c.event.text?.text).toContain('href="https://www.twitch.tv/gamesdonequick"');
    expect(c.event.text?.text).not.toContain('pdsls.dev');
    expect(c.event.media?.url).toBe(
      'https://pds.example/xrpc/com.atproto.sync.getBlob?did=did%3Aplc%3Aabc&cid=bafkreiimg',
    );
  });

  it('skips records without a name or start, and drops a non-positive span', () => {
    expect(eventToCandidate(eventRec({ name: 'x' }), ctx)).toBeUndefined();
    const same = eventToCandidate(
      eventRec({ name: 'x', startsAt: '2027-01-04T19:00:00Z', endsAt: '2027-01-04T19:00:00Z' }),
      ctx,
    )!;
    expect(same.event.end_date).toBeUndefined();
  });

  it('sorts chronologically and produces a valid timeline', () => {
    const later = { ...rec, uri: 'at://did:plc:abc/community.lexicon.calendar.event/3y', value: { ...rec.value, startsAt: '2027-03-01T10:00:00Z', endsAt: undefined } };
    const out = eventsAdapter.toCandidates([later, rec], ctx);
    expect(out.map(c => c.id.slice(-2))).toEqual(['3x', '3y']);
    expect(validateTimeline({ events: out.map(c => c.event) }).valid).toBe(true);
  });
});

describe('sifa adapter', () => {
  const position: RepoRecord = {
    uri: 'at://did:plc:abc/id.sifa.profile.position/p1',
    cid: 'c',
    value: {
      title: 'Lead DevOps Engineer', company: 'Blake eLearning',
      startedAt: '2015-10', endedAt: '2018-03',
      employmentType: 'id.sifa.defs#fullTime', workplaceType: 'id.sifa.defs#hybrid',
    },
  };
  const current: RepoRecord = {
    uri: 'at://did:plc:abc/id.sifa.profile.position/p2',
    cid: 'c',
    value: { title: 'Principal SRE', company: 'Tricentis', startedAt: '2018-04' },
  };
  const education: RepoRecord = {
    uri: 'at://did:plc:abc/id.sifa.profile.education/e1',
    cid: 'c',
    value: { institution: 'University of Hard Knocks', fieldOfStudy: 'Life', startedAt: '1981-07' },
  };

  it('maps positions to month-precision spans and education alongside', () => {
    const out = sifaAdapter.toCandidates([current, position, education], ctx);
    expect(out.map(c => c.event.group)).toEqual(['Education', 'Work', 'Work']);
    const work = out[1]!.event;
    expect(work.start_date).toEqual({ year: 2015, month: 10 });
    expect(work.end_date).toEqual({ year: 2018, month: 3 });
    expect(work.text?.text).toContain('Full time · Hybrid');
    expect(validateTimeline({ events: out.map(c => c.event) }).valid).toBe(true);
  });

  it('runs an ongoing position to the current month, labelled Present', () => {
    const c = sifaAdapter.toCandidates([current], ctx)[0]!;
    expect(c.event.end_date).toEqual({ year: 2026, month: 12, display_date: 'Present' });
  });

  it('leaves education without an end date as a single point', () => {
    expect(sifaAdapter.toCandidates([education], ctx)[0]!.event.end_date).toBeUndefined();
  });
});
