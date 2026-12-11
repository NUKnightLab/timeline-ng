import type { Adapter } from '../types.ts';
import { eventsAdapter } from './events.ts';
import { sifaAdapter } from './sifa.ts';

/** Add an adapter here and it appears in the page for any repo that has its collections. */
export const ADAPTERS: Adapter[] = [eventsAdapter, sifaAdapter];
