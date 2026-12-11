import type { TLDateInput } from '@knight-lab/timeline-ng-core';
export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Plain text with blank-line paragraph breaks → escaped <p> blocks. */
export function paragraphs(text: string): string {
  return text
    .split(/\n{2,}/)
    .map(p => p.trim())
    .filter(Boolean)
    .map(p => `<p>${escapeHtml(p).replace(/\n/g, '<br>')}</p>`)
    .join('');
}

export function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v : undefined;
}

/** "id.sifa.defs#fullTime" → "Full time". */
export function defLabel(v: unknown): string | undefined {
  const s = str(v);
  if (!s) return undefined;
  const tail = s.includes('#') ? s.slice(s.indexOf('#') + 1) : s;
  const words = tail.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Accepts YYYY, YYYY-MM or YYYY-MM-DD. */
export function parsePartialDate(s: unknown): TLDateInput | undefined {
  const m = typeof s === 'string' ? /^(-?\d{1,6})(?:-(\d{2}))?(?:-(\d{2}))?/.exec(s) : null;
  if (!m) return undefined;
  const out: TLDateInput = { year: Number(m[1]) };
  if (m[2]) out.month = Number(m[2]);
  if (m[3]) out.day = Number(m[3]);
  return out;
}

export function partialDateMs(d: TLDateInput): number {
  return Date.UTC(d.year, (d.month ?? 1) - 1, d.day ?? 1, d.hour ?? 0, d.minute ?? 0);
}

/**
 * Wall-clock components of an instant in an IANA zone, so an event that
 * starts "7pm in New York" shows 7pm rather than the viewer's or UTC's hour.
 * Falls back to UTC for a missing or unrecognized zone.
 */
export function wallClock(iso: string, timeZone?: string): TLDateInput | undefined {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return undefined;
  const parts = (tz: string) =>
    new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
    }).formatToParts(new Date(t));
  let p: Intl.DateTimeFormatPart[];
  try {
    p = parts(timeZone || 'UTC');
  } catch {
    p = parts('UTC');
  }
  const n = (type: string) => Number(p.find(x => x.type === type)?.value);
  return { year: n('year'), month: n('month'), day: n('day'), hour: n('hour'), minute: n('minute') };
}
