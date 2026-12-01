/**
 * @vitest-environment happy-dom
 *
 * An invitation link is a one-time instruction, and the bug worth pinning is
 * what happens when it is treated as a standing one: reload, back and forward
 * all re-run the join, and leaving a room cannot take.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

/**
 * Loaded fresh each time: `COLLAB_URL` is read once at module scope, so the
 * env has to be in place before the import rather than after it.
 */
async function load() {
  vi.stubEnv('VITE_COLLAB_URL', 'ws://collab.test');
  vi.resetModules();
  return import('./collabSession.ts');
}

function at(url: string) {
  window.history.replaceState(null, '', url);
}

beforeEach(() => { sessionStorage.clear(); at('/'); });
afterEach(() => vi.unstubAllEnvs());

describe('collabRoom', () => {
  it('takes the room from the link and remembers it', async () => {
    const { collabRoom } = await load();
    at('/?collab=room-abc');
    expect(collabRoom()).toBe('room-abc');
  });

  it('strips the parameter once it has been remembered', async () => {
    const { collabRoom } = await load();
    at('/?collab=room-abc');
    collabRoom();
    expect(window.location.search).toBe('');
  });

  it('still knows the room after the link is gone', async () => {
    const { collabRoom } = await load();
    at('/?collab=room-abc');
    collabRoom();
    // What a reload does: same tab, stored room, no parameter.
    expect(collabRoom()).toBe('room-abc');
  });

  it('keeps everything else in the URL', async () => {
    const { collabRoom } = await load();
    at('/?collab=room-abc&foo=bar');
    collabRoom();
    expect(window.location.search).toBe('?foo=bar');
  });

  it('leaves a room it was never given', async () => {
    const { collabRoom } = await load();
    at('/?foo=bar');
    expect(collabRoom()).toBeNull();
    expect(window.location.search).toBe('?foo=bar');
  });

  it('refuses a room id outside the accepted character set', async () => {
    const { collabRoom } = await load();
    at('/?collab=' + encodeURIComponent('../elsewhere'));
    expect(collabRoom()).toBeNull();
  });
});

describe('forgetCollabRoom', () => {
  it('actually leaves, rather than handing the room straight back', async () => {
    const { collabRoom, forgetCollabRoom } = await load();
    at('/?collab=room-abc');
    expect(collabRoom()).toBe('room-abc');

    forgetCollabRoom();

    expect(collabRoom()).toBeNull();
  });

  it('leaves even when the URL still carries an invitation', async () => {
    const { collabRoom, forgetCollabRoom } = await load();
    at('/?collab=room-abc');
    // Without the parameter going too, the next read reinstates the room and
    // the person is back in the session they just walked out of.
    forgetCollabRoom();
    expect(collabRoom()).toBeNull();
    expect(window.location.search).toBe('');
  });
});
