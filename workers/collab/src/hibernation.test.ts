/**
 * The room thrown out of memory, which is its normal condition.
 *
 * `ctx.acceptWebSocket()` lets the object be dropped while its sockets stay
 * open, and a woken object runs its constructor again with every class field
 * reset ([P2]). An editor pauses to think far more often than it types, so
 * this is not an edge case — it is most of the time, and until now it had
 * only ever been reasoned about, because `wrangler dev` cannot force it.
 *
 * **What this uses, and what it therefore does not cover.**
 * `abortAllDurableObjects()` tears the instance down and keeps durable
 * storage, which is the central hazard: every field is gone and the room has
 * to find everything it needs in storage. It is not hibernation, because it
 * closes the sockets too.
 *
 * `evictDurableObject()` is the one that hibernates sockets instead of
 * closing them, and it hangs in this version of the plugin — on a bare idle
 * room with no sockets at all, under both `webSockets` settings, so it is
 * not something about this worker. That leaves one claim still unverified:
 * that a socket outlives the object holding it and goes on working. Retry
 * the helper when the plugin updates; until then see docs/collaboration-findings.md.
 */
import { describe, it, expect } from 'vitest';
import { env, abortAllDurableObjects, runInDurableObject, runDurableObjectAlarm } from 'cloudflare:test';
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as encoding from 'lib0/encoding';
import { DID_HEADER, EXPIRY_HEADER } from './authProtocol.ts';

const OWNER = 'did:plc:owner';
const WRITER = 'did:plc:writer';
const READER = 'did:plc:reader';

const MESSAGE_SYNC = 0;
const DOC_KEY = 'doc';
const PENDING_PREFIX = 'u:';

let roomCount = 0;
function freshRoom() {
  const name = `hibernation-room-${(roomCount += 1)}`;
  // Re-derived on every use rather than held. A stub taken before the object
  // was torn down keeps throwing afterwards, which is a property of the test
  // harness and not of the room — but it does mean a cached stub turns every
  // assertion after an abort into the same unrelated error.
  const stub = () => env.DRAFT.get(env.DRAFT.idFromName(name));
  const url = (path: string) => `https://collab.invalid/draft/${name}${path}`;
  const headers = (did: string) => ({
    [DID_HEADER]: did,
    [EXPIRY_HEADER]: String(Math.floor(Date.now() / 1000) + 3600),
  });
  return {
    stub,
    post: (path: string, did: string, body?: unknown) =>
      stub().fetch(url(path), {
        method: 'POST',
        headers: { ...headers(did), 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    upgrade: (did: string) =>
      stub().fetch(url(''), { headers: { ...headers(did), Upgrade: 'websocket' } }),
  };
}

async function connect(room: ReturnType<typeof freshRoom>, did: string) {
  const response = await room.upgrade(did);
  const socket = response.webSocket;
  if (!socket) throw new Error(`No socket for ${did}: ${response.status}`);
  socket.accept();
  const received: unknown[] = [];
  const closed: number[] = [];
  socket.addEventListener('message', (event) => { received.push(event.data); });
  socket.addEventListener('close', (event) => { closed.push(event.code); });
  return { socket, received, closed };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

function editMessage(text: string): Uint8Array {
  const doc = new Y.Doc();
  doc.getText('body').insert(0, text);
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MESSAGE_SYNC);
  syncProtocol.writeUpdate(encoder, Y.encodeStateAsUpdate(doc));
  return encoding.toUint8Array(encoder);
}

/**
 * The document as storage alone describes it.
 *
 * Rebuilt here the way the room rebuilds it on waking — the compacted value
 * plus whatever has not been merged yet — because that is the claim under
 * test: that everything needed to carry on is in storage and nothing is only
 * in a field.
 */
async function storedDoc(stub: () => DurableObjectStub): Promise<Y.Doc> {
  const { doc: compacted, pending } = await runInDurableObject(stub(), async (_instance, state) => ({
    doc: await state.storage.get<ArrayBuffer>(DOC_KEY),
    pending: [...(await state.storage.list<ArrayBuffer>({ prefix: PENDING_PREFIX })).values()],
  }));
  const doc = new Y.Doc();
  if (compacted) Y.applyUpdate(doc, new Uint8Array(compacted));
  for (const update of pending) Y.applyUpdate(doc, new Uint8Array(update));
  return doc;
}

async function roomWithCollaborators() {
  const room = freshRoom();
  await room.post('/promote', OWNER);
  await room.post('/collaborators', OWNER, { did: WRITER, role: 'write' });
  await room.post('/collaborators', OWNER, { did: READER, role: 'read' });
  return room;
}

describe('an edit is durable before it is acknowledged', () => {
  it('is in storage without waiting for the compaction', async () => {
    const room = await roomWithCollaborators();
    const writer = await connect(room, WRITER);
    await settle();

    writer.socket.send(editMessage('written down at once'));
    await settle();

    // The first version of this deferred the write behind a timer, which a
    // room that goes quiet is evicted before firing — taking the edit with
    // it. Nothing here runs the alarm.
    expect((await storedDoc(room.stub)).getText('body').toString()).toContain('written down at once');
  });
});

describe('the room is thrown out of memory', () => {
  it('still has the document afterwards', async () => {
    const room = await roomWithCollaborators();
    const writer = await connect(room, WRITER);
    await settle();
    writer.socket.send(editMessage('survives being torn down'));
    await settle();

    await abortAllDurableObjects();

    expect((await storedDoc(room.stub)).getText('body').toString()).toContain('survives being torn down');
  });

  it('does not lose the earlier edits when the next one arrives', async () => {
    const room = await roomWithCollaborators();
    const first = await connect(room, WRITER);
    await settle();
    first.socket.send(editMessage('before the pause. '));
    await settle();

    await abortAllDurableObjects();

    const second = await connect(room, WRITER);
    await settle();
    second.socket.send(editMessage('after the pause.'));
    await settle();

    // Compaction is where this bites, and why it is here rather than in its
    // own test. Up to this point both edits are separate rows and survive
    // whatever the room believes. Compaction replaces those rows with one
    // value serialized from the room's *in-memory* document — so a room that
    // woke with an empty document instead of reloading one writes out only
    // what it has seen since, deletes the rows holding the rest, and looks
    // perfectly healthy doing it. This is the bug [P2] is written against.
    expect(await runDurableObjectAlarm(room.stub())).toBe(true);

    const text = (await storedDoc(room.stub)).getText('body').toString();
    expect(text).toContain('before the pause.');
    expect(text).toContain('after the pause.');
  });

  it('still refuses a read-only collaborator on a new socket', async () => {
    const room = await roomWithCollaborators();
    await abortAllDurableObjects();

    const watcher = await connect(room, OWNER);
    const reader = await connect(room, READER);
    await settle();
    const before = watcher.received.length;

    reader.socket.send(editMessage('a reader after the pause'));
    await settle();

    // The membership that decided this is in storage, not in the instance
    // that read it.
    expect(watcher.received.length).toBe(before);
    expect((await storedDoc(room.stub)).getText('body').toString()).toBe('');
  });

  it('still knows who the owner is', async () => {
    const room = await roomWithCollaborators();
    await abortAllDurableObjects();

    const membership = await room.post('/membership', READER);
    expect(membership.status).toBe(200);
    expect(await membership.json()).toMatchObject({ owner: OWNER });
  });
});

describe('compaction', () => {
  it('merges the pending updates and keeps what they said', async () => {
    const room = await roomWithCollaborators();
    const writer = await connect(room, WRITER);
    await settle();
    writer.socket.send(editMessage('one. '));
    await settle();
    writer.socket.send(editMessage('two.'));
    await settle();

    const pendingBefore = await runInDurableObject(room.stub(), async (_i, state) =>
      (await state.storage.list({ prefix: PENDING_PREFIX })).size);
    expect(pendingBefore).toBeGreaterThan(1);

    expect(await runDurableObjectAlarm(room.stub())).toBe(true);

    const after = await runInDurableObject(room.stub(), async (_i, state) => ({
      pending: (await state.storage.list({ prefix: PENDING_PREFIX })).size,
      doc: await state.storage.get<ArrayBuffer>(DOC_KEY),
    }));
    expect(after.pending).toBe(0);
    expect(after.doc).toBeTruthy();

    const text = (await storedDoc(room.stub)).getText('body').toString();
    expect(text).toContain('one.');
    expect(text).toContain('two.');
  });

  it('is scheduled by the edit itself, so an evicted room still gets one', async () => {
    const room = await roomWithCollaborators();
    const writer = await connect(room, WRITER);
    await settle();
    writer.socket.send(editMessage('schedules its own tidying'));
    await settle();

    await abortAllDurableObjects();

    // An alarm is persisted by the platform and wakes the object to run it;
    // a timer belongs to an instance that no longer exists.
    const alarm = await runInDurableObject(room.stub(), (_i, state) => state.storage.getAlarm());
    expect(alarm).not.toBeNull();
  });
});
