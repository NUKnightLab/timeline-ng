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
  shouldReconnect?: (event: { code: number }) => boolean;
  constructor(
    _base: string,
    _room: string,
    _doc: unknown,
    opts: { protocols: string[]; shouldReconnect?: (event: { code: number }) => boolean },
  ) {
    this.protocols = opts.protocols;
    this.shouldReconnect = opts.shouldReconnect;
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

/**
 * What the browser says about the network.
 *
 * Redefined rather than assigned: `navigator.onLine` is a getter, and the
 * session reads it live at the moment it decides what to call the gap.
 */
function offline(yes: boolean) {
  Object.defineProperty(window.navigator, 'onLine', {
    configurable: true,
    get: () => !yes,
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  mint = () => Promise.resolve('token-fresh');
  offline(false);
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

  it('says signed-out when re-minting is what is failing', async () => {
    const { seen, provider } = await session();
    // 401 from the PDS: it heard us and said no. That is the one case with a
    // remedy the reader can act on.
    mint = () => Promise.reject(Object.assign(new Error('Unauthorized'), { status: 401 }));
    provider.emit('disconnected');
    await vi.advanceTimersByTimeAsync(8_000);
    expect(seen).toEqual(['signed-out']);
  });

  it('blames the network, not the sign-in, when the browser says offline', async () => {
    const { seen, provider } = await session();
    mint = () => Promise.reject(new Error('NetworkError'));
    offline(true);
    provider.emit('disconnected');
    await vi.advanceTimersByTimeAsync(45_000);
    expect(seen).toEqual(['unreachable']);
  });

  it('blames the network even while the browser insists it is online', async () => {
    const { seen, provider } = await session();
    // Staging found this within the hour: wifi off, `onLine` still true —
    // another interface, a VPN, anything the browser cannot see — and the old
    // code called a thrown fetch a dead sign-in. A refusal has to be said out
    // loud by the PDS, not inferred from the absence of one.
    mint = () => Promise.reject(Object.assign(new Error('fetch failed'), { status: 1 }));
    offline(false);
    provider.emit('disconnected');
    await vi.advanceTimersByTimeAsync(45_000);
    expect(seen).toEqual(['unreachable']);
  });

  it('comes back from an expired token and stays away from a removal', async () => {
    const { provider } = await session();
    // y-websocket's own default calls the whole 4400-4499 range permanent,
    // which silently retired every session that reached its token's hour.
    expect(provider.shouldReconnect?.({ code: 4401 })).toBe(true);
    expect(provider.shouldReconnect?.({ code: 4403 })).toBe(false);
  });

  it('calls a gap that went offline midway unreachable, not stalled', async () => {
    const { seen, provider } = await session();
    provider.emit('disconnected');
    await vi.advanceTimersByTimeAsync(8_000);
    expect(seen).toEqual(['reconnecting']);
    // The network goes after the first check, which is the ordinary shape of
    // a flaky connection finally dropping.
    offline(true);
    await vi.advanceTimersByTimeAsync(37_000);
    expect(seen).toEqual(['reconnecting', 'unreachable']);
  });

  it('tries again by itself once the network is back', async () => {
    const { seen, provider } = await session();
    mint = () => Promise.reject(new Error('NetworkError'));
    offline(true);
    provider.emit('disconnected');
    await vi.advanceTimersByTimeAsync(8_000);
    expect(seen).toEqual(['unreachable']);

    offline(false);
    mint = () => Promise.resolve('fresh');
    window.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(0);
    // Reported before the attempt rather than after it: y-websocket emits one
    // `disconnected` per outage, so nothing else here would ever revisit it.
    expect(seen).toEqual(['unreachable', 'reconnecting']);
    expect(provider.connected).toBeGreaterThan(0);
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
