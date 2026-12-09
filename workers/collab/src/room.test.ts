/**
 * What the room refuses, refused by the room itself.
 *
 * Access control here is not a function anyone can call: it is a check inside
 * a socket message handler on a stateful object, and the only honest question
 * to ask it is whether an edit reached the other people in the room. So these
 * run in workerd against a real Durable Object, with real sockets — see
 * vitest.config.ts, and docs/collaboration-findings.md for why this went untested until now.
 *
 * The entry point authenticates and the room authorizes ([P4]); these call
 * the room directly with the headers the entry point would have set, which is
 * the seam between the two and not a way around either.
 */
import { describe, it, expect } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as encoding from 'lib0/encoding';
import { DID_HEADER, EXPIRY_HEADER } from './authProtocol.ts';

const OWNER = 'did:plc:owner';
const WRITER = 'did:plc:writer';
const READER = 'did:plc:reader';
const STRANGER = 'did:plc:stranger';

const MESSAGE_SYNC = 0;

let roomCount = 0;
/** A room nobody else is using, so one test cannot see another's edits. */
function freshRoom() {
  const name = `test-room-${(roomCount += 1)}`;
  const stub = env.DRAFT.get(env.DRAFT.idFromName(name));
  const url = (path: string) => `https://collab.invalid/draft/${name}${path}`;

  const headers = (did: string) => ({
    [DID_HEADER]: did,
    // Far enough out that nothing here expires mid-test.
    [EXPIRY_HEADER]: String(Math.floor(Date.now() / 1000) + 3600),
  });

  return {
    name,
    stub,
    post: (path: string, did: string, body?: unknown) =>
      stub.fetch(url(path), {
        method: 'POST',
        headers: { ...headers(did), 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    upgrade: (did: string) =>
      stub.fetch(url(''), { headers: { ...headers(did), Upgrade: 'websocket' } }),
  };
}

/** A socket plus everything it has been sent since it opened. */
async function connect(room: ReturnType<typeof freshRoom>, did: string) {
  const response = await room.upgrade(did);
  const socket = response.webSocket;
  if (!socket) throw new Error(`No socket for ${did}: ${response.status} ${await response.text()}`);
  socket.accept();

  const received: unknown[] = [];
  const closed: { code: number; reason: string }[] = [];
  socket.addEventListener('message', (event) => { received.push(event.data); });
  socket.addEventListener('close', (event) => { closed.push({ code: event.code, reason: event.reason }); });
  return { socket, received, closed };
}

/** Let the object finish what the last message set going. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

/** One Yjs update, framed the way a client frames it. */
function editMessage(text: string): Uint8Array {
  const doc = new Y.Doc();
  doc.getText('body').insert(0, text);
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MESSAGE_SYNC);
  syncProtocol.writeUpdate(encoder, Y.encodeStateAsUpdate(doc));
  return encoding.toUint8Array(encoder);
}

async function roomWithCollaborators() {
  const room = freshRoom();
  expect((await room.post('/promote', OWNER)).status).toBe(201);
  await room.post('/collaborators', OWNER, { did: WRITER, role: 'write' });
  await room.post('/collaborators', OWNER, { did: READER, role: 'read' });
  return room;
}

describe('who may open a socket at all', () => {
  it('refuses everyone on a draft that was never promoted', async () => {
    const room = freshRoom();
    const response = await room.upgrade(OWNER);
    // [P6]: the object exists because a draft was promoted, and an id alone
    // is not a key to it.
    expect(response.status).toBe(403);
  });

  it('refuses somebody who was never invited', async () => {
    const room = await roomWithCollaborators();
    expect((await room.upgrade(STRANGER)).status).toBe(403);
  });

  it('lets a reader in', async () => {
    const room = await roomWithCollaborators();
    const response = await room.upgrade(READER);
    expect(response.status).toBe(101);
  });
});

describe('a read-only collaborator who types anyway', () => {
  it('does not reach anybody else', async () => {
    const room = await roomWithCollaborators();
    const watcher = await connect(room, WRITER);
    const reader = await connect(room, READER);
    await settle();
    const before = watcher.received.length;

    reader.socket.send(editMessage('a reader wrote this'));
    await settle();

    // Nothing of theirs is relayed. A client can be told it is read-only and
    // ignore it, or be an older build, or not be the editor at all.
    expect(watcher.received.length).toBe(before);
  });

  it('does not reach the stored document either', async () => {
    const room = await roomWithCollaborators();
    const reader = await connect(room, READER);
    await settle();

    const beforeKeys = await runInDurableObject(room.stub, (_i, state) => state.storage.list());
    reader.socket.send(editMessage('a reader wrote this'));
    await settle();
    const afterKeys = await runInDurableObject(room.stub, (_i, state) => state.storage.list());

    // Checked before the message is decoded, because decoding applies as it
    // reads — there is no undoing it afterwards.
    expect(afterKeys.size).toBe(beforeKeys.size);
  });

  it('while a writer in the same room does reach them', async () => {
    const room = await roomWithCollaborators();
    const watcher = await connect(room, READER);
    const writer = await connect(room, WRITER);
    await settle();
    const before = watcher.received.length;

    writer.socket.send(editMessage('a writer wrote this'));
    await settle();

    // The control. Without it, the two tests above would pass just as well
    // on a room that relayed nothing to anyone.
    expect(watcher.received.length).toBeGreaterThan(before);
  });

  it('may still ask what the document says', async () => {
    const room = await roomWithCollaborators();
    const reader = await connect(room, READER);
    await settle();

    // Reading is the whole point of being a reader, and the first thing any
    // client does is ask. Refusing the write must not refuse the question.
    expect(reader.received.length).toBeGreaterThan(0);
    expect(reader.closed).toEqual([]);
  });
});

describe('being removed while connected', () => {
  it('closes the socket with 4403', async () => {
    const room = await roomWithCollaborators();
    const writer = await connect(room, WRITER);
    await settle();

    await room.post('/collaborators', OWNER, { did: WRITER, role: null });
    await settle();

    // 4403 is "you are not a collaborator", as distinct from 4401, which is
    // "your token has expired, come back with a new one".
    expect(writer.closed.map((c) => c.code)).toEqual([4403]);
  });

  it('stops their edits reaching the room', async () => {
    const room = await roomWithCollaborators();
    const owner = await connect(room, OWNER);
    const writer = await connect(room, WRITER);
    await settle();

    await room.post('/collaborators', OWNER, { did: WRITER, role: null });
    await settle();
    const before = owner.received.length;

    try {
      writer.socket.send(editMessage('sent after being removed'));
    } catch {
      /* the socket may already be closed, which is the same answer */
    }
    await settle();

    expect(owner.received.length).toBe(before);
  });

  it('refuses them a new socket afterwards', async () => {
    const room = await roomWithCollaborators();
    await room.post('/collaborators', OWNER, { did: WRITER, role: null });

    expect((await room.upgrade(WRITER)).status).toBe(403);
  });
});

describe('being demoted to read-only while connected', () => {
  it('keeps the socket but stops relaying their edits', async () => {
    const room = await roomWithCollaborators();
    const watcher = await connect(room, OWNER);
    const writer = await connect(room, WRITER);
    await settle();

    await room.post('/collaborators', OWNER, { did: WRITER, role: 'read' });
    await settle();
    const before = watcher.received.length;

    writer.socket.send(editMessage('sent after being demoted'));
    await settle();

    // Not closed: they are still welcome, just not to write. The capability
    // rides on the socket, so demotion has to reach the socket already open.
    expect(writer.closed).toEqual([]);
    expect(watcher.received.length).toBe(before);
  });
});
