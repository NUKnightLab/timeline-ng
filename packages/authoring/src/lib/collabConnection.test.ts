/**
 * @vitest-environment happy-dom
 *
 * What the editor is allowed to say about the socket.
 *
 * The bug this exists to stop came back from staging: a tab left open
 * overnight went on accepting edits that reached nobody, because a provider
 * reconnecting forever and a provider connected look identical from outside.
 * The reporting is on timers, so the only way to pin it is to drive the clock.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

type Handler = (event: { status: string }) => void;

/** The provider, reduced to the two things the session actually uses. */
class FakeProvider {
  static last: FakeProvider | null = null;
  protocols: string[];
  connected = 0;
  destroyed = 0;
  #handlers: Handler[] = [];
  constructor(_base: string, _room: string, _doc: unknown, opts: { protocols: string[] }) {
    this.protocols = opts.protocols;
    FakeProvider.last = this;
  }
  on(event: string, handler: Handler) { if (event === 'status') this.#handlers.push(handler); }
  connect() { this.connected += 1; }
  destroy() { this.destroyed += 1; }
  emit(status: string) { for (const h of this.#handlers) h({ status }); }
}

vi.mock('y-websocket', () => ({ WebsocketProvider: FakeProvider }));

let mint: () => Promise<string>;
vi.mock('./atproto.svelte.ts', () => ({
  mintServiceAuth: () => mint(),
}));

async function load() {
  vi.stubEnv('VITE_COLLAB_URL', 'ws://collab.test');
  vi.stubEnv('VITE_COLLAB_DID', 'did:web:collab.test#collab');
  vi.resetModules();
  return import('./collabSession.ts');
}

/** Attach, and collect every state the session reports. */
async function session() {
  const { attachCollab } = await load();
  const seen: string[] = [];
  const s = await attachCollab({} as never, 'room-1', undefined, (state) => seen.push(state));
  return { s, seen, provider: FakeProvider.last! };
}

beforeEach(() => {
  vi.useFakeTimers();
  mint = () => Promise.resolve('token-fresh');
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  FakeProvider.last = null;
});

describe('connection reporting', () => {
  it('says nothing about a gap that closes inside the grace period', async () => {
    const { seen, provider } = await session();
    provider.emit('disconnected');
    await vi.advanceTimersByTimeAsync(3_000);
    provider.emit('connected');
    await vi.advanceTimersByTimeAsync(60_000);
    // The hourly token reconnect looks exactly like this. A note here would
    // fire once an hour and teach the reader to ignore notes.
    expect(seen).toEqual([]);
  });

  it('reports reconnecting once the gap outlasts the grace period', async () => {
    const { seen, provider } = await session();
    provider.emit('disconnected');
    await vi.advanceTimersByTimeAsync(8_000);
    expect(seen).toEqual(['reconnecting']);
  });

  it('escalates to stalled, then clears on reconnection', async () => {
    const { seen, provider } = await session();
    provider.emit('disconnected');
    await vi.advanceTimersByTimeAsync(45_000);
    expect(seen).toEqual(['reconnecting', 'stalled']);
    provider.emit('connected');
    expect(seen).toEqual(['reconnecting', 'stalled', 'connected']);
  });

  it('calls it expired when re-minting is what is failing', async () => {
    const { seen, provider } = await session();
    mint = () => Promise.reject(new Error('session is gone'));
    provider.emit('disconnected');
    await vi.advanceTimersByTimeAsync(8_000);
    // Not "reconnecting": this one will never fix itself, because every
    // attempt presents a token the server has already refused.
    expect(seen).toEqual(['expired']);
  });

  it('does not call a slow mint an expired one', async () => {
    const { seen, provider } = await session();
    let release: (t: string) => void = () => {};
    mint = () => new Promise((resolve) => { release = resolve; });
    provider.emit('disconnected');
    await vi.advanceTimersByTimeAsync(8_000);
    expect(seen).toEqual(['reconnecting']);
    release('token-fresh');
    await vi.advanceTimersByTimeAsync(0);
    expect(seen).toEqual(['reconnecting']);
  });

  it('does not restart the clock each time the provider retries', async () => {
    const { seen, provider } = await session();
    provider.emit('disconnected');
    await vi.advanceTimersByTimeAsync(5_000);
    provider.emit('disconnected');
    await vi.advanceTimersByTimeAsync(5_000);
    // 10s of being disconnected is 10s, however many attempts it took.
    expect(seen).toEqual(['reconnecting']);
  });

  it('retry mints a fresh token and reconnects', async () => {
    const { s, provider } = await session();
    s.retry();
    await vi.advanceTimersByTimeAsync(0);
    expect(provider.protocols[1]).toBe('token-fresh');
    expect(provider.connected).toBe(1);
  });

  it('destroy stops the timers, so a torn-down session reports nothing', async () => {
    const { s, seen, provider } = await session();
    provider.emit('disconnected');
    s.destroy();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(seen).toEqual([]);
    expect(provider.destroyed).toBe(1);
  });
});
