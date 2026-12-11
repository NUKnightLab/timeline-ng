import type { TLEvent } from '@knight-lab/timeline-ng-core';
import type { Adapter, Candidate, RepoRecord, SourceContext } from '../types.ts';
import {
  defLabel,
  escapeHtml,
  paragraphs,
  parsePartialDate,
  partialDateMs,
  str,
} from './util.ts';

/*
 * Sifa profile records: positions and education. Dates are partial strings
 * (YYYY-MM), which map straight onto TLDateInput's variable precision. A
 * position with no end date is ongoing, so its span runs to the current month
 * and is labelled "Present" rather than showing today's date as if it were a
 * fact in the record.
 */
export const POSITION = 'id.sifa.profile.position';
export const EDUCATION = 'id.sifa.profile.education';

export function positionToCandidate(rec: RepoRecord, ctx: SourceContext): Candidate | undefined {
  const v = rec.value;
  const start = parsePartialDate(v.startedAt);
  const title = str(v.title);
  const company = str(v.company);
  if (!start || !(title || company)) return undefined;

  let end = parsePartialDate(v.endedAt);
  if (!end) {
    const now = ctx.now ?? new Date();
    end = { year: now.getUTCFullYear(), month: now.getUTCMonth() + 1, display_date: 'Present' };
  }

  const facts = [defLabel(v.employmentType), defLabel(v.workplaceType)].filter(Boolean);
  let html = title && company ? `<p><strong>${escapeHtml(title)}</strong></p>` : '';
  if (facts.length) html += `<p>${escapeHtml(facts.join(' · '))}</p>`;
  const description = str(v.description);
  if (description) html += paragraphs(description);

  const event: TLEvent = {
    start_date: start,
    end_date: end,
    text: { headline: escapeHtml(company ?? title!), text: html },
    group: 'Work',
  };
  return { id: rec.uri, adapterId: 'sifa', event, sortMs: partialDateMs(start) };
}

export function educationToCandidate(rec: RepoRecord): Candidate | undefined {
  const v = rec.value;
  const start = parsePartialDate(v.startedAt);
  const institution = str(v.institution);
  if (!start || !institution) return undefined;
  const end = parsePartialDate(v.endedAt);

  const what = [str(v.degree), str(v.fieldOfStudy)].filter(Boolean).join(', ');
  let html = what ? `<p><strong>${escapeHtml(what)}</strong></p>` : '';
  const description = str(v.description);
  if (description) html += paragraphs(description);

  const event: TLEvent = {
    start_date: start,
    ...(end ? { end_date: end } : {}),
    text: { headline: escapeHtml(institution), text: html },
    group: 'Education',
  };
  return { id: rec.uri, adapterId: 'sifa', event, sortMs: partialDateMs(start) };
}

export const sifaAdapter: Adapter = {
  id: 'sifa',
  label: 'Sifa positions & education',
  collections: [POSITION, EDUCATION],
  toCandidates(records, ctx) {
    return records
      .map(r =>
        r.uri.includes(`/${EDUCATION}/`) ? educationToCandidate(r) : positionToCandidate(r, ctx),
      )
      .filter((c): c is Candidate => !!c)
      .sort((a, b) => a.sortMs - b.sortMs);
  },
};
