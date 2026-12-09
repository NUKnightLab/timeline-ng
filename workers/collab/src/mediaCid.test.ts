import { describe, expect, it } from 'vitest';
import { cidForBytes, looksLikeBlobCid } from './mediaCid.ts';

describe('cidForBytes', () => {
  // The value a PDS mints for the same bytes. Taken from the devnet run in
  // docs/phase2-plan.md — a 1x1 PNG uploaded through com.atproto.repo
  // .uploadBlob came back as this, and the whole scheme rests on us agreeing.
  const onePixelPng = Uint8Array.from(
    atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='),
    (c) => c.charCodeAt(0),
  );

  it('agrees with what the PDS minted for the same bytes', () => {
    expect(cidForBytes(onePixelPng)).toBe('bafkreidlp6sdj6jkroakvmbntpy2clsj77foijheae5byt3iwz7d2k542a');
  });

  it('is stable, and different for different bytes', () => {
    expect(cidForBytes(onePixelPng)).toBe(cidForBytes(onePixelPng));
    expect(cidForBytes(Uint8Array.of(1, 2, 3))).not.toBe(cidForBytes(Uint8Array.of(1, 2, 4)));
  });

  it('produces something that passes its own shape check', () => {
    expect(looksLikeBlobCid(cidForBytes(onePixelPng))).toBe(true);
  });
});

describe('looksLikeBlobCid', () => {
  it.each([
    '',
    '../../etc/passwd',
    'bafkrei',
    'BAFKREIDLP6SDJ6JKROAKVMBNTPY2CLSJ77FOIJHEAE5BYT3IWZ7D2K542A',
    'bafybeidlp6sdj6jkroakvmbntpy2clsj77foijheae5byt3iwz7d2k542a',
  ])('refuses %j', (value) => {
    expect(looksLikeBlobCid(value)).toBe(false);
  });
});
