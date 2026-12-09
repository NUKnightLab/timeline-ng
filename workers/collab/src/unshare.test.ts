/**
 * The owner stopping sharing, which is the only way a room's data ever goes.
 *
 * Nothing in this worker expires: no lifecycle rule on the bucket, no
 * retention alarm, and `#leave` only records that an owner departed. So the
 * claim under test is not a convenience but the whole of our deletion story,
 * and the parts worth being strict about are the ones that could silently
 * leave data behind — a compaction alarm that rewrites what was deleted, a
 * second page of media, a socket that reconnects into a room that is gone.
 */
import { describe, it, expect } from 'vitest';
import { env, runInDurableObject, runDurableObjectAlarm } from 'cloudflare:test';
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as encoding from 'lib0/encoding';
import { DID_HEADER, EXPIRY_HEADER } from './authProtocol.ts';

const OWNER = 'did:plc:owner';
const WRITER = 'did:plc:writer';
const MESSAGE_SYNC = 0;
const UNSHARED_CODE = 4404;

let roomCount = 0;
function freshRoom() {
  const name = `unshare-room-${(roomCount += 1)}`;
  const stub = () => env.DRAFT.get(env.DRAFT.idFromName(name));
  const url = (path: string) => `https://collab.invalid/draft/${name}${path}`;
  const headers = (did: string) => ({
    [DID_HEADER]: did,
    [EXPIRY_HEADER]: String(Math.floor(Date.now() / 1000) + 3600),
  });
  return {
    name,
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
  const closed: number[] = [];
  socket.addEventListener('close', (event) => { closed.push(event.code); });
  return { socket, closed };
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

/** Every storage key the room holds, which after un-sharing should be none. */
async function storedKeys(stub: () => DurableObjectStub): Promise<string[]> {
  return runInDurableObject(stub(), async (_instance, state) =>
    [...(await state.storage.list()).keys()],
  );
}

async function sharedRoom() {
  const room = freshRoom();
  await room.post('/promote', OWNER);
  await room.post('/collaborators', OWNER, { did: WRITER, role: 'write' });
  return room;
}

describe('stopping sharing', () => {
  it('is the owner\'s alone', async () => {
    const room = await sharedRoom();

    const refused = await room.post('/unshare', WRITER);

    expect(refused.status).toBe(403);
    // And the room is untouched, which is the half a status code does not say.
    expect(await storedKeys(room.stub)).toContain('membership');
  });

  it('leaves nothing in storage', async () => {
    const room = await sharedRoom();
    const { socket } = await connect(room, WRITER);
    socket.send(editMessage('a sentence somebody wrote'));
    await settle();
    expect(await storedKeys(room.stub)).not.toHaveLength(0);

    const response = await room.post('/unshare', OWNER);

    expect(response.status).toBe(200);
    expect(await storedKeys(room.stub)).toHaveLength(0);
  });

  it('closes the sockets of everyone in it, distinctly', async () => {
    const room = await sharedRoom();
    const writer = await connect(room, WRITER);
    const owner = await connect(room, OWNER);

    await room.post('/unshare', OWNER);
    await settle();

    // 4404 and not 4403: the editor says a different thing for each, and a
    // removed collaborator is told to ask for access back — advice that would
    // be cruel here, where there is nothing left to ask for.
    expect(writer.closed).toEqual([UNSHARED_CODE]);
    expect(owner.closed).toEqual([UNSHARED_CODE]);
  });

  it('refuses anyone who comes back afterwards', async () => {
    const room = await sharedRoom();
    await room.post('/unshare', OWNER);

    // Not an accident of the deletion: with membership gone the room is
    // unpromoted again, and an unpromoted draft grants nobody anything —
    // including the account that used to own it.
    expect((await room.upgrade(WRITER)).status).toBe(403);
    expect((await room.upgrade(OWNER)).status).toBe(403);
  });

  it('is not undone by a compaction that was already scheduled', async () => {
    const room = await sharedRoom();
    const { socket } = await connect(room, WRITER);
    socket.send(editMessage('a sentence somebody wrote'));
    await settle();

    await room.post('/unshare', OWNER);
    // `alarm()` serializes the in-memory document back into storage. Left
    // scheduled across the delete, it would write the document out again —
    // the room would be unreachable and the content would still be there.
    const ran = await runDurableObjectAlarm(room.stub());

    expect(ran).toBe(false);
    expect(await storedKeys(room.stub)).toHaveLength(0);
  });

  it('deletes the media with it', async () => {
    const room = await sharedRoom();
    const stored = await room.stub().fetch(
      `https://collab.invalid/draft/${room.name}/media`,
      {
        method: 'POST',
        headers: {
          [DID_HEADER]: WRITER,
          [EXPIRY_HEADER]: String(Math.floor(Date.now() / 1000) + 3600),
          'Content-Type': 'image/png',
        },
        body: new Uint8Array([1, 2, 3, 4]),
      },
    );
    expect(stored.status).toBe(201);
    const { cid } = (await stored.json()) as { cid: string };
    const prefix = await runInDurableObject(room.stub(), async (_i, state) => `${state.id.toString()}/`);
    expect((await env.MEDIA.list({ prefix })).objects).toHaveLength(1);

    await room.post('/unshare', OWNER);

    // The bucket is a different service from durable storage, so `deleteAll`
    // does not touch it: without the explicit sweep the bytes outlive every
    // other trace of the room, and nothing would ever name them again.
    expect((await env.MEDIA.list({ prefix })).objects).toHaveLength(0);
    void cid;
  });

  it('can be asked twice', async () => {
    const room = await sharedRoom();
    await room.post('/unshare', OWNER);

    // A retry after a dropped response, or a second tab. Reporting an error
    // for a room that is already gone would have the client explain a failure
    // to somebody who got exactly what they asked for.
    expect((await room.post('/unshare', OWNER)).status).toBe(200);
  });
});
