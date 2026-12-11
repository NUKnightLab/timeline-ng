import { describe, it, expect } from 'vitest';
import { fromTL3 } from './tl3.ts';

const TL3_SAMPLE = {
  title: {
    media: {
      url: 'https://example.com/img.jpg',
      caption: 'A caption',
      credit: 'Author',
    },
    text: {
      headline: 'My Timeline',
      text: '<p>An intro</p>',
    },
  },
  events: [
    {
      id: 'event-1',
      start_date: { year: '1969', month: '7', day: '20' },
      text: { headline: 'Moon Landing', text: '<p>Apollo 11</p>' },
      media: { url: 'https://youtube.com/watch?v=test', caption: 'Mission footage' },
    },
    {
      unique_id: 'event-2',
      start_date: { year: '1989' },
      end_date: { year: '1991' },
      text: { headline: 'Cold War ends', text: '' },
      group: 'History',
      background: { color: '#cccccc' },
    },
  ],
};

describe('fromTL3', () => {
  it('returns empty timeline for non-object input', () => {
    expect(fromTL3(null)).toEqual({ events: [] });
    expect(fromTL3('string')).toEqual({ events: [] });
  });

  it('converts a title slide', () => {
    const tl = fromTL3(TL3_SAMPLE);
    expect(tl.title).toBeDefined();
    expect(tl.title?.text?.headline).toBe('My Timeline');
    expect(tl.title?.media?.url).toBe('https://example.com/img.jpg');
    expect(tl.title?.media?.credit).toBe('Author');
  });

  it('converts events array', () => {
    const tl = fromTL3(TL3_SAMPLE);
    expect(tl.events).toHaveLength(2);
  });

  it('converts string year values to numbers', () => {
    const tl = fromTL3(TL3_SAMPLE);
    expect(tl.events[0].start_date?.year).toBe(1969);
    expect(tl.events[0].start_date?.month).toBe(7);
    expect(tl.events[0].start_date?.day).toBe(20);
  });

  it('maps id to unique_id', () => {
    const tl = fromTL3(TL3_SAMPLE);
    expect(tl.events[0].unique_id).toBe('event-1');
  });

  it('prefers unique_id over id', () => {
    const tl = fromTL3(TL3_SAMPLE);
    expect(tl.events[1].unique_id).toBe('event-2');
  });

  it('converts end_date', () => {
    const tl = fromTL3(TL3_SAMPLE);
    expect(tl.events[1].end_date?.year).toBe(1991);
  });

  it('converts group and background', () => {
    const tl = fromTL3(TL3_SAMPLE);
    expect(tl.events[1].group).toBe('History');
    expect(tl.events[1].background?.color).toBe('#cccccc');
  });

  it('drops events with no start_date', () => {
    const data = { events: [{ text: { headline: 'No date' } }] };
    const tl = fromTL3(data);
    expect(tl.events).toHaveLength(0);
  });

  it('handles empty text body gracefully', () => {
    const tl = fromTL3(TL3_SAMPLE);
    // event-2 has empty text string — headline still preserved
    expect(tl.events[1].text?.headline).toBe('Cold War ends');
  });
});

describe('settings passthrough', () => {
  it('carries a settings block through, since TL3 JSON has none of its own', () => {
    const tl = fromTL3({
      events: [{ start_date: { year: 2000 }, text: { headline: 'x' } }],
      settings: { language: 'es', theme: 'dark', fontPairing: 'playfair', highContrast: true, reverseOrder: true },
    });
    expect(tl.settings).toEqual({
      language: 'es', theme: 'dark', fontPairing: 'playfair', highContrast: true, reverseOrder: true,
    });
  });

  it('drops values it does not recognize rather than passing them to the player', () => {
    const tl = fromTL3({
      events: [{ start_date: { year: 2000 } }],
      settings: { theme: 'chartreuse', fontPairing: 'not-a-pairing', initialIndex: -3, reverseOrder: 'yes' },
    });
    expect(tl.settings).toBeUndefined();
  });

  it('leaves settings absent for a genuine TL3 file', () => {
    const tl = fromTL3({ events: [{ start_date: { year: 2000 } }] });
    expect(tl.settings).toBeUndefined();
  });
});

describe('fromTL3 slide ids', () => {
  it('rebuilds illegal ids from the headline', () => {
    const tl = fromTL3({
      events: [
        { unique_id: '1', start_date: { year: 2000 }, text: { headline: 'First Thing' } },
        { unique_id: '2', start_date: { year: 2001 }, text: { headline: 'Second Thing' } },
      ],
    });
    expect(tl.events.map(e => e.unique_id)).toEqual(['first-thing', 'second-thing']);
  });

  it('leaves legal ids alone', () => {
    const tl = fromTL3({
      events: [{ unique_id: 'kept-id', start_date: { year: 2000 }, text: { headline: 'First Thing' } }],
    });
    expect(tl.events[0].unique_id).toBe('kept-id');
  });
});

describe('media mimeType passthrough', () => {
  const blob = 'https://pds.example/xrpc/com.atproto.sync.getBlob?did=did%3Aplc%3Aabc&cid=bafk';
  it('keeps a media mimeType, which extensionless blob URLs depend on', () => {
    const tl = fromTL3({ events: [{ start_date: { year: 2000 }, media: { url: blob, mimeType: 'image/png' } }] });
    expect(tl.events[0]!.media?.mimeType).toBe('image/png');
  });
  it('drops a mimeType that is not a media type', () => {
    const tl = fromTL3({ events: [{ start_date: { year: 2000 }, media: { url: blob, mimeType: 'text/html' } }] });
    expect(tl.events[0]!.media?.mimeType).toBeUndefined();
  });
});
