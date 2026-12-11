import type { TLEvent } from '@knight-lab/timeline-ng-core';

/** A record as returned by com.atproto.repo.listRecords. */
export interface RepoRecord {
  uri: string;
  cid: string;
  value: Record<string, unknown>;
}

/** Where the records came from; adapters need the PDS to build blob URLs. */
export interface SourceContext {
  did: string;
  pds: string;
  handle?: string;
  /** Injected so tests are deterministic; defaults to the current date. */
  now?: Date;
}

/** One candidate slide, plus what the checklist needs to show and order it. */
export interface Candidate {
  /** The at:// URI of the source record; also the checklist key. */
  id: string;
  adapterId: string;
  event: TLEvent;
  /** Sort key (ms since epoch) so the checklist and the output are chronological. */
  sortMs: number;
}

export interface Adapter {
  id: string;
  label: string;
  /** Collections this adapter reads; the repo needs at least one to be offered. */
  collections: string[];
  toCandidates(records: RepoRecord[], ctx: SourceContext): Candidate[];
}
