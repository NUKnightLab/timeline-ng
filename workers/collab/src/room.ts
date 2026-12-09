/**
 * One Durable Object per promoted timeline — docs/phase2-plan.md Stage 0.
 *
 * Stage 0 is deliberately a throwaway: no authentication, no access control,
 * no R2, and a room name taken straight from the URL. What it is here to
 * settle is [R1] and [R4] — that a Durable Object can hold a Yjs document
 * under hibernation, and that the authoring editor accepts a change it did
 * not make.
 *
 * **Written against the hibernation API from the start** ([P2]). That is not
 * an optimization to retrofit: `ctx.acceptWebSocket()` lets the object be
 * evicted from memory while its sockets stay open, and an evicted object runs
 * its constructor again on the next message with every class field reset. A
 * server that keeps the document in a field and assumes it survives is
 * correct in `wrangler dev` and wrong in production the first time an editor
 * pauses to think — which, for this workload, is most of the time.
 *
 * So the document is reloaded from storage on each wake and the in-memory
 * copy is only ever a cache. See `#doc()`.
 */
import * as Y from 'yjs';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import * as syncProtocol from 'y-protocols/sync';
import { AUTH_PROTOCOL, DID_HEADER, EXPIRY_HEADER } from './authProtocol.ts';
import { cidForBytes, looksLikeBlobCid } from './mediaCid.ts';
import {
  asDeparted,
  asPresent,
  capabilitiesFor,
  withCollaborator,
  withoutCollaborator,
  OwnerCannotBeCollaborator,
  type Capabilities,
  type Membership,
  type Role,
} from './membership.ts';

/** y-websocket's two message kinds. Awareness is relayed, never interpreted. */
const MESSAGE_SYNC = 0;
const MESSAGE_AWARENESS = 1;

/** Storage key holding the compacted document as a single merged update. */
const DOC_KEY = 'doc';

/** Storage key holding who owns this draft and who was invited — Stage 2. */
const MEMBERSHIP_KEY = 'membership';

/** y-websocket's sync sub-types, needed to tell a request from a write. */
const SYNC_STEP1 = 0;

/**
 * Prefix for updates that have arrived since the last compaction.
 *
 * **Keys need only be unique, not ordered.** Yjs updates are commutative —
 * applying them in any order converges on the same document — so there is no
 * sequence number to keep, and therefore nothing that breaks when the object
 * is evicted and loses whatever counter it was holding.
 */
const PENDING_PREFIX = 'u:';

/**
 * How long after a change the room compacts its pending updates into one.
 *
 * This is a storage-shape optimization, not a durability mechanism: every
 * update is already durable before its message is acknowledged. Compaction
 * only bounds how many rows a busy room accumulates, so the delay can be
 * generous.
 */
const COMPACT_DELAY_MS = 10_000;

/**
 * Close code for a room the owner has stopped sharing.
 *
 * Application-defined, like 4401 and 4403, and distinct from both: this one
 * is not "come back with a new token" and not "you are not a collaborator",
 * but "there is nothing here any more". A client that retried any of them
 * would be wrong, and each needs its own sentence.
 */
const UNSHARED_CODE = 4404;

/**
 * The largest thing a collaborator can hand us.
 *
 * A sanity limit, not a policy: cameras produce files far larger than any
 * timeline needs, and [P18] says to normalize on ingest in the client, which
 * should mean nothing near this ever arrives. The cap is what stops a
 * mistake, or a bug in that resizing, from filling a bucket.
 */
const MAX_MEDIA_BYTES = 20 * 1024 * 1024;

/** What the room is given to reach its bucket. */
interface RoomEnv {
  MEDIA?: R2Bucket;
}

export class DraftRoom implements DurableObject {
  #cached: Y.Doc | null = null;

  constructor(
    private readonly ctx: DurableObjectState,
    private readonly env: RoomEnv,
  ) {}

  /**
   * The room's document.
   *
   * Reloaded from storage whenever the in-memory copy is missing, which is
   * every wake from hibernation as well as the first message after creation.
   * Callers must not hold the return value across an `await`.
   */
  async #doc(): Promise<Y.Doc> {
    if (this.#cached) return this.#cached;
    const doc = new Y.Doc();
    const stored = await this.ctx.storage.get<ArrayBuffer>(DOC_KEY);
    if (stored) Y.applyUpdate(doc, new Uint8Array(stored));
    // Anything written since the last compaction. Order does not matter.
    const pending = await this.ctx.storage.list<ArrayBuffer>({ prefix: PENDING_PREFIX });
    for (const value of pending.values()) Y.applyUpdate(doc, new Uint8Array(value));
    this.#cached = doc;
    return doc;
  }

  /**
   * Make an update durable, and make sure a compaction is coming.
   *
   * **Awaited, not deferred.** The first version of this debounced the write
   * behind `ctx.waitUntil(scheduler.wait(...))`, which loses data: a timer is
   * not durable, and a room that goes quiet — the normal case for an editor —
   * is evicted before it fires, taking the pending write with it. Local
   * Durable Object storage showed the symptom plainly: the room exercised by a
   * four-second script had a `doc` key, while the room edited through a
   * browser over several minutes had no storage at all.
   *
   * So the update is written before its message is acknowledged, and the
   * alarm only merges what has accumulated. Alarms, unlike timers, are
   * persisted by the platform and wake the object to run.
   */
  async #persist(update: Uint8Array): Promise<void> {
    await this.ctx.storage.put(PENDING_PREFIX + crypto.randomUUID(), update);
    if ((await this.ctx.storage.getAlarm()) === null) {
      await this.ctx.storage.setAlarm(Date.now() + COMPACT_DELAY_MS);
    }
  }

  /**
   * Merge the pending updates into the stored document.
   *
   * Purely housekeeping: the room reads the same either side of this, since
   * `#doc()` replays whatever has not been compacted yet. Deleting the pending
   * keys after the merge is what keeps a long editing session from growing an
   * unbounded number of rows.
   */
  async alarm(): Promise<void> {
    const doc = await this.#doc();
    const pending = await this.ctx.storage.list({ prefix: PENDING_PREFIX });
    await this.ctx.storage.put(DOC_KEY, Y.encodeStateAsUpdate(doc));
    if (pending.size) await this.ctx.storage.delete([...pending.keys()]);
  }

  /** Who owns this draft and who was invited, or null if never promoted. */
  async #membership(): Promise<Membership | null> {
    return (await this.ctx.storage.get<Membership>(MEMBERSHIP_KEY)) ?? null;
  }

  async fetch(request: Request): Promise<Response> {
    // Set by the entry point, which does not forward a request it has not
    // authenticated. A room is never reachable from outside it.
    const did = request.headers.get(DID_HEADER);
    const expiry = Number(request.headers.get(EXPIRY_HEADER));
    if (!did) return new Response('Unauthenticated.', { status: 401 });

    const url = new URL(request.url);
    /*
     * This room's name, as its clients know it.
     *
     * The object does not otherwise need it — a Durable Object is addressed
     * by id, not by name — but what it writes into the document does, because
     * a document is portable and a room is not. See `#announceOwnerLeft`.
     */
    const room = /^\/draft\/([A-Za-z0-9_-]{1,128})/.exec(url.pathname)?.[1] ?? '';
    if (url.pathname.endsWith('/promote')) return this.#promote(did);
    if (url.pathname.endsWith('/membership')) return this.#describe(did);
    if (url.pathname.endsWith('/media')) return this.#storeMedia(request, did);
    const media = /\/media\/([a-z2-7]+)$/.exec(url.pathname);
    if (media) return this.#serveMedia(did, media[1]);
    if (url.pathname.endsWith('/collaborators')) return this.#manageCollaborators(request, did, room);
    if (url.pathname.endsWith('/leave')) return this.#leave(did, room);
    if (url.pathname.endsWith('/unshare')) return this.#unshare(did);

    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('Expected a WebSocket upgrade.', { status: 426 });
    }
    if (!Number.isFinite(expiry)) return new Response('Unauthenticated.', { status: 401 });

    // The whole of "any draft id opens a room to anyone" being closed: an
    // unpromoted draft has no owner, so nobody has any capability on it.
    const can = capabilitiesFor(await this.#membership(), did);
    if (!can.read) return new Response('Not a collaborator on this draft.', { status: 403 });

    // Before the handshake, so the document this connection is about to sync
    // already says the right thing. The owner opening the room is direct
    // evidence of presence, which is the opposite of the inference [P38]
    // forbids: that rule is against concluding *departure* from silence.
    // An undone deletion arrives here, and so does an owner who announced and
    // then came back.
    if (can.publish) await this.#ownerIsHere(room);

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    // Not `server.accept()`. That keeps the object pinned in memory for as
    // long as the socket is open, which is the entire bill for this workload.
    //
    // The DID is a tag so it survives hibernation and `getWebSockets(did)`
    // can find a person's sockets — which is what Stage 2's access control
    // will revoke against. The expiry rides in the attachment beside it.
    this.ctx.acceptWebSocket(server, [did]);
    // Capabilities travel with the socket rather than being recomputed per
    // message: they were decided once, and an attachment survives hibernation.
    server.serializeAttachment({ did, expiry, can });

    /*
     * Ask the client what it has.
     *
     * The sync protocol is symmetric and both halves are needed. Answering the
     * client's step 1 moves what the room holds *to* the client; this is the
     * other direction, and without it a client that arrives with a document
     * already in hand is never asked for it. Content then only ever flows out
     * of the room, so promoting a finished timeline produces an empty room and
     * an author watching their work fail to arrive.
     *
     * Easy to miss in a test where both sides start empty and type afterwards:
     * every edit is an update, updates flow fine, and the gap only shows for a
     * client whose content predates the connection.
     */
    const doc = await this.#doc();
    const greeting = encoding.createEncoder();
    encoding.writeVarUint(greeting, MESSAGE_SYNC);
    syncProtocol.writeSyncStep1(greeting, doc);
    server.send(encoding.toUint8Array(greeting));

    // Echoing the subprotocol is not optional: a browser that offered one and
    // is answered without it fails the connection.
    return new Response(null, {
      status: 101,
      webSocket: client,
      headers: { 'Sec-WebSocket-Protocol': AUTH_PROTOCOL },
    });
  }

  async webSocketMessage(ws: WebSocket, raw: ArrayBuffer | string): Promise<void> {
    if (this.#expired(ws)) return;
    if (typeof raw === 'string') return; // y-websocket speaks binary only.
    const message = new Uint8Array(raw);
    const decoder = decoding.createDecoder(message);
    const kind = decoding.readVarUint(decoder);

    if (kind === MESSAGE_AWARENESS) {
      // Cursors and selections. The server has no opinion about them and no
      // reason to decode them; they are other clients' business.
      this.#broadcast(message, ws);
      return;
    }
    if (kind !== MESSAGE_SYNC) return;

    // A read-only collaborator may ask what the document is and may not say
    // what it should be. Checked before `readSyncMessage`, which applies as it
    // decodes — there is no "undo that" afterwards.
    const can = (ws.deserializeAttachment() as { can?: Capabilities } | null)?.can;
    if (!can?.write && decoding.peekVarUint(decoder) !== SYNC_STEP1) return;

    const doc = await this.#doc();
    const reply = encoding.createEncoder();
    encoding.writeVarUint(reply, MESSAGE_SYNC);

    // Collects what this message actually changed, so an update is relayed and
    // stored while a sync handshake is neither.
    const changes: Uint8Array[] = [];
    const onUpdate = (update: Uint8Array) => {
      changes.push(update);
    };
    doc.on('update', onUpdate);
    try {
      syncProtocol.readSyncMessage(decoder, reply, doc, null);
    } finally {
      doc.off('update', onUpdate);
    }

    // readSyncMessage writes a reply only when the peer asked for one —
    // length 1 is the bare message type with nothing after it.
    if (encoding.length(reply) > 1) {
      ws.send(encoding.toUint8Array(reply));
    }
    if (changes.length) {
      this.#broadcast(message, ws);
      // One row per message rather than per update, which matters because
      // rows-written is the tightest limit on the free plan (§10.8).
      await this.#persist(changes.length === 1 ? changes[0] : Y.mergeUpdates(changes));
    }
  }

  /**
   * Claim an unowned draft, or confirm an existing claim.
   *
   * Promotion is what brings a room into existence as far as access control is
   * concerned — [P6]: a Durable Object exists because a timeline was promoted,
   * never because it has collaborators. Idempotent for the owner so a retried
   * request cannot hand the draft to somebody else, and refused for anyone
   * else so a draft id cannot be claimed out from under its author.
   */
  async #promote(did: string): Promise<Response> {
    const existing = await this.#membership();
    if (existing) {
      const status = existing.owner === did ? 200 : 409;
      return Response.json({ owner: existing.owner, promoted: true }, { status });
    }
    const membership: Membership = { owner: did, collaborators: {} };
    await this.ctx.storage.put(MEMBERSHIP_KEY, membership);
    return Response.json({ owner: did, promoted: true }, { status: 201 });
  }

  /**
   * The room's media, held until the owner publishes.
   *
   * Everyone's, not just a collaborator's: in a shared draft the owner uploads
   * here too, because a blob no record references is unreadable and an owner
   * who uploaded to their own PDS would show everybody else a broken image.
   * [P14] said owner-versus-collaborator; the split is shared-versus-solo.
   *
   * §4.4: in the spaces design, publishing meant fetching each collaborator's
   * blobs from *their* PDS with a delegated credential and re-uploading them.
   * Here the bytes are already ours, so publish is one upload pass under the
   * owner's session — the largest piece of pure plumbing in the old plan,
   * gone.
   *
   * Stored under the CID the bytes hash to rather than the one the uploader
   * claimed. That is what makes the owner's re-upload safe: they are
   * publishing the image the record names, not whatever was filed under its
   * name. It is also [P12] — the same bytes give the same key here and the
   * same CID at the PDS, so version history costs one copy and revert is
   * exact rather than hopeful.
   */
  /** Where this room's media lives in the bucket. */
  #mediaKey(cid: string): string {
    return `${this.ctx.id.toString()}/${cid}`;
  }

  /**
   * Take a collaborator's image and say what it is called.
   *
   * **The server names it.** The client could compute the CID — it is a plain
   * sha-256 — but then two implementations would have to agree forever, and
   * the day they drifted the owner would publish a record naming bytes nobody
   * holds. Returning the name removes the question: there is one computation,
   * and the client is told its answer.
   *
   * That name is the CID a PDS mints for the same bytes ([P12]), so the
   * `blobRef` a collaborator writes into the draft is already the right one.
   * The owner re-uploads at publish and lands on the identical CID.
   */
  async #storeMedia(request: Request, did: string): Promise<Response> {
    const bucket = this.env.MEDIA;
    if (!bucket) return new Response('No media store configured.', { status: 503 });
    if (request.method !== 'POST') return new Response('Method not allowed.', { status: 405 });
    if (!capabilitiesFor(await this.#membership(), did).write) {
      return new Response('Read-only on this draft.', { status: 403 });
    }

    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.byteLength === 0) return new Response('Empty body.', { status: 400 });
    if (bytes.byteLength > MAX_MEDIA_BYTES) return new Response('Too large.', { status: 413 });

    const contentType = request.headers.get('Content-Type') ?? 'application/octet-stream';
    const cid = cidForBytes(bytes);
    await bucket.put(this.#mediaKey(cid), bytes, { httpMetadata: { contentType } });
    return Response.json({ cid, size: bytes.byteLength, mimeType: contentType }, { status: 201 });
  }

  /**
   * Hand back media by CID, to anyone who may read this draft.
   *
   * Both halves need it: a collaborator rendering the editor, and the owner
   * collecting bytes to re-upload at publish.
   */
  async #serveMedia(did: string, cid: string): Promise<Response> {
    const bucket = this.env.MEDIA;
    if (!bucket) return new Response('No media store configured.', { status: 503 });
    if (!looksLikeBlobCid(cid)) return new Response('Not a blob CID.', { status: 400 });
    if (!capabilitiesFor(await this.#membership(), did).read) {
      return new Response('Not a collaborator on this draft.', { status: 403 });
    }
    const object = await bucket.get(this.#mediaKey(cid));
    if (!object) return new Response('No such media.', { status: 404 });
    return new Response(object.body, {
      headers: {
        'Content-Type': object.httpMetadata?.contentType ?? 'application/octet-stream',
        // Content-addressed, so a given URL can never mean different bytes.
        'Cache-Control': 'public, max-age=31536000, immutable',
      },
    });
  }

  /**
   * Tell a member who owns this draft and what they themselves may do.
   *
   * The client needs this to stop offering what it must then refuse. A
   * collaborator shown a Publish button does not discover the rule when they
   * press it — they discover it afterwards, in the owner's draft, which now
   * points at a record in *their* repo.
   */
  async #describe(did: string): Promise<Response> {
    const membership = await this.#membership();
    const can = capabilitiesFor(membership, did);
    if (!can.read) return new Response('Not a collaborator on this draft.', { status: 403 });
    return Response.json({
      owner: membership!.owner,
      collaborators: membership!.collaborators,
      ownerLeft: membership!.ownerLeft === true,
      can,
    });
  }

  /**
   * The owner says they have gone — Stage 7.
   *
   * Announced by their client, never inferred from silence ([P38]): an absent
   * owner is not a departed one, and a room that decides this for itself gets
   * it wrong for somebody who shut a laptop. Both of the owner's delete paths
   * call this, because both take their local copy with them and neither
   * leaves a way back in ([P33a]).
   *
   * Idempotent, and it does not close anything. The room goes on serving the
   * people in it ([P34]); what changes is that it can now say why nobody will
   * ever publish from it.
   */
  async #leave(did: string, room: string): Promise<Response> {
    const membership = await this.#membership();
    // The owner's privilege, and only theirs — a collaborator leaving is
    // removing themselves from the list, which is a different thing and not
    // Phase 2's.
    if (!membership || did !== membership.owner) {
      return new Response('Only the owner may leave a draft.', { status: 403 });
    }
    if (membership.ownerLeft) return Response.json({ ok: true });

    await this.ctx.storage.put(MEMBERSHIP_KEY, asDeparted(membership));
    await this.#announceOwnerLeft(true, room);
    return Response.json({ ok: true });
  }

  /**
   * The owner stops sharing: the room and everything in it goes.
   *
   * This is the only path by which a draft's content ever leaves our servers.
   * Promotion writes a document and a bucket's worth of media to Cloudflare
   * and nothing expires — no lifecycle rule, no retention alarm, and `#leave`
   * only flags a departure. Without this, "shared" meant "ours to hold
   * indefinitely", which is not a thing the docs could honestly say.
   *
   * Distinct from `#leave`, which is the owner deleting *their copy* and
   * leaving the room standing for the people in it ([P34]). This ends the
   * room. The owner keeps their timeline — it is in their browser, and
   * un-sharing is what makes it an ordinary local one again.
   *
   * Order is the whole of it:
   *
   * 1. **Sockets first**, so nobody is still writing into a room being torn
   *    down. A close is not a promise that nothing more arrives, but it stops
   *    the normal case, and the storage goes before the next message could be
   *    persisted anyway.
   * 2. **The alarm next.** `alarm()` serializes the in-memory document back
   *    into storage; a compaction left scheduled across a `deleteAll` would
   *    rewrite the document we just deleted. The cached copy goes with it, so
   *    an alarm that somehow still runs has nothing to write.
   * 3. **Media**, which `deleteAll` does not touch: R2 is a different service
   *    and storage knows nothing about it. Deleting it after the rows would
   *    risk orphaning it if this throws halfway, so it goes first.
   * 4. **Storage last**, membership included, which is what makes the room
   *    unpromoted again: `capabilitiesFor(null, …)` grants nothing, so a
   *    socket arriving after this is refused like any other unpromoted draft.
   */
  async #unshare(did: string): Promise<Response> {
    const membership = await this.#membership();
    // Idempotent for the owner of a room already gone: a retried request, or
    // a second tab, should not read as an error the client has to explain.
    if (!membership) return Response.json({ ok: true });
    if (did !== membership.owner) {
      return new Response('Only the owner may stop sharing a draft.', { status: 403 });
    }

    for (const socket of this.ctx.getWebSockets()) {
      // 4404, not 4403: "there is no room any more" is a different thing from
      // "you are not allowed in this one", and the editor says something
      // different for each. Both are permanent, and neither is retried.
      socket.close(UNSHARED_CODE, 'this draft is no longer shared');
    }

    await this.ctx.storage.deleteAlarm();
    this.#cached = null;

    const bucket = this.env.MEDIA;
    if (bucket) {
      const prefix = `${this.ctx.id.toString()}/`;
      // Listing is paged, and a room with a lot of media has more than one
      // page. Stopping at the first would leave the rest behind for good,
      // since the key naming them is about to be the only record they existed.
      let cursor: string | undefined;
      for (;;) {
        const listed = await bucket.list({ prefix, cursor });
        if (listed.objects.length) await bucket.delete(listed.objects.map((o) => o.key));
        if (!listed.truncated) break;
        cursor = listed.cursor;
      }
    }

    await this.ctx.storage.deleteAll();
    return Response.json({ ok: true });
  }

  /**
   * The owner is connecting, so they have not gone after all.
   *
   * Deleting a draft is undoable in the authoring app, and the announcement
   * waits for that window to close — but the window is a client's timer, and
   * a tab closed mid-undo or a second browser still holding the draft can
   * both leave the room believing something the owner would contradict by
   * walking in. This is the contradiction, taken at face value.
   */
  async #ownerIsHere(room: string): Promise<void> {
    const membership = await this.#membership();
    if (!membership?.ownerLeft) return;
    await this.ctx.storage.put(MEMBERSHIP_KEY, asPresent(membership));
    await this.#announceOwnerLeft(false, room);
  }

  /**
   * Put the departure in the document, which is how open editors hear it.
   *
   * The alternative was a message of our own invention alongside the Yjs
   * protocol, which would need a second channel on both sides and would not
   * survive a client that was offline when it was sent. A key in the document
   * syncs to everyone by the mechanism already there, persists with it, and is
   * read by a client reconnecting a week later with no catch-up logic.
   *
   * Its own top-level map rather than the document's `meta`: `meta` holds the
   * record facts that are the owner's to write ([P28]), and this is the
   * server's. Nothing in TimelineDoc reads this map, so it is inert to
   * everything but the one component that asks.
   */
  async #announceOwnerLeft(left: boolean, room: string): Promise<void> {
    // Set to false rather than deleted, so a client holding `true` is told the
    // new value instead of being left with the old one by omission.
    await this.#writeRoomState(room, (state) => state.set('ownerLeft', left));
  }

  /**
   * Tell a collaborator their role changed, without waiting for them to ask.
   *
   * [P41]. The owner can promote or demote somebody who is sitting in the
   * editor, and a client that only learns its role when a draft opens shows
   * the wrong thing for as long as they stay. Keyed by DID and read by each
   * client for itself; this discloses nothing, since the Collaborate sheet
   * already lists every collaborator and role to everyone in the room.
   *
   * Only for somebody who still has access. Losing it closes their socket
   * (4403), which the client reads as a refusal — a role of "none" written
   * here would be a second way to say the same thing, arriving over a
   * connection that is already gone.
   */
  async #announceRole(did: string, role: Role, room: string): Promise<void> {
    await this.#writeRoomState(room, (state) => state.set(`role:${did}`, role));
  }

  /**
   * Write into the room's own map in the document, and tell everyone.
   *
   * Stamped with which room it is about, because a document outlives its
   * room: a collaborator who takes their own copy keeps the whole document,
   * history and all, and promoting that copy starts a *new* room holding the
   * old one's state. Without the stamp, everyone invited into the new room
   * was told its owner had left — which had happened, to a different room,
   * before they were there ([P37a]). Everything written here inherits that,
   * which is the reason this is one function rather than two.
   */
  async #writeRoomState(room: string, apply: (state: Y.Map<unknown>) => void): Promise<void> {
    const doc = await this.#doc();
    const changes: Uint8Array[] = [];
    const onUpdate = (update: Uint8Array) => { changes.push(update); };
    doc.on('update', onUpdate);
    try {
      const state = doc.getMap('room');
      state.set('room', room);
      apply(state);
    } finally {
      doc.off('update', onUpdate);
    }
    if (!changes.length) return;

    const update = changes.length === 1 ? changes[0] : Y.mergeUpdates(changes);
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_SYNC);
    syncProtocol.writeUpdate(encoder, update);
    this.#broadcast(encoding.toUint8Array(encoder), null);
    await this.#persist(update);
  }

  /**
   * Invite, change or remove a collaborator. The owner's privilege alone.
   */
  async #manageCollaborators(request: Request, did: string, room: string): Promise<Response> {
    const membership = await this.#membership();
    if (!capabilitiesFor(membership, did).invite) {
      return new Response('Only the owner may change who can collaborate.', { status: 403 });
    }
    let body: { did?: string; role?: Role | null };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return new Response('Expected a JSON body.', { status: 400 });
    }
    if (typeof body.did !== 'string' || !body.did.startsWith('did:')) {
      return new Response('Expected a DID.', { status: 400 });
    }

    let next: Membership;
    try {
      next = body.role
        ? withCollaborator(membership!, body.did, body.role)
        : withoutCollaborator(membership!, body.did);
    } catch (cause) {
      if (cause instanceof OwnerCannotBeCollaborator) {
        return new Response(cause.message, { status: 400 });
      }
      throw cause;
    }
    await this.ctx.storage.put(MEMBERSHIP_KEY, next);

    /*
     * Someone whose access just changed must not keep the socket they opened
     * under the old answer — [P5] applied to authorization rather than to
     * identity. Tags make their sockets findable without walking all of them.
     *
     * Both halves matter. Losing read closes the socket; being *downgraded*
     * from edit to read does not, and the capabilities were decided once at
     * connect and stored on the socket, so without rewriting them a demoted
     * collaborator keeps writing until they happen to reconnect. That is the
     * kind of gap that never shows up in testing, because the obvious thing
     * to try is removing someone.
     */
    const after = capabilitiesFor(next, body.did);
    for (const socket of this.ctx.getWebSockets(body.did)) {
      if (!after.read) {
        socket.close(4403, 'no longer a collaborator on this draft');
        continue;
      }
      const attachment = (socket.deserializeAttachment() ?? {}) as Record<string, unknown>;
      socket.serializeAttachment({ ...attachment, can: after });
    }
    // After the sockets, not before: the capability on the connection is what
    // makes the refusal true, and the document is only how the editor knows
    // to stop offering what would now be dropped.
    if (after.read && body.role) await this.#announceRole(body.did, body.role, room);
    // And tell everyone else the list moved. A role key only reaches the one
    // person it is about, so without this a collaborator's Collaborate sheet
    // keeps showing whoever was there when they opened the draft — including
    // after somebody is removed, which writes no role at all.
    await this.#writeRoomState(room, (state) => state.set('roster', Date.now()));
    return Response.json({ collaborators: next.collaborators });
  }

  /**
   * Close a socket whose token has run out, and say so distinctly.
   *
   * Checked on activity rather than by a timer, which is [P5] satisfied by the
   * shape of the thing: service auth tokens last an hour at most, so a client
   * has to re-mint anyway, and re-presenting one on reconnect *is* the
   * re-check. A timer would also not survive hibernation, which is the lesson
   * `#persist` already learned.
   */
  #expired(ws: WebSocket): boolean {
    const attachment = ws.deserializeAttachment() as { expiry?: number } | null;
    if (!attachment?.expiry || Date.now() / 1000 <= attachment.expiry) return false;
    // 4401: application-defined, and deliberately not 1008 — the client needs
    // to tell "get a new token and come back" from "you are not allowed here".
    ws.close(4401, 'service auth token expired');
    return true;
  }

  /**
   * Echo the close back, which is what ends a hibernatable socket's lifetime.
   *
   * Two things make the obvious one-liner throw on every disconnect. The codes
   * a peer may *send* are 1000 and 3000-4999 only: 1005 ("no status"), 1006
   * ("abnormal") and 1015 are what a browser reports locally for a close that
   * carried no code at all, and passing one back is a TypeError. And the
   * socket is often already gone by the time we are told it closed, which is
   * also a throw, for a state this call was only asking to reach.
   *
   * Neither failure can be acted on — the socket is closed either way — so the
   * only cost of letting them escape was an uncaught exception per departure,
   * logged where nobody reads until something else goes wrong.
   */
  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    const sendable = code === 1000 || (code >= 3000 && code <= 4999);
    try {
      ws.close(sendable ? code : 1000, reason);
    } catch {
      // Already closed. That is the outcome, not an error about it.
    }
  }

  /** Send to every socket except the one it came from, if it came from one. */
  #broadcast(message: Uint8Array, from: WebSocket | null): void {
    for (const socket of this.ctx.getWebSockets()) {
      if (socket === from) continue;
      try {
        socket.send(message);
      } catch {
        // A socket that is already gone is not this message's problem.
      }
    }
  }
}
