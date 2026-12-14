import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import mongoose from 'mongoose';
import * as Y from 'yjs';
import { io as ioClient } from '../../client/node_modules/socket.io-client/build/esm/index.js';
import app from '../src/app.js';
import { connectDB } from '../src/config/db.js';
import Document from '../src/models/Document.js';
import { attachSyncGateway } from '../src/realtime/syncGateway.js';
import { extractAstFromYDoc } from '../src/realtime/yjsAstBridge.js';

const TEST_DB_URI = 'mongodb://127.0.0.1:27017/syncdoc_realtime_test';

let httpServer;
let baseUrl;
let gateway;

function onceEvent(socket, eventName) {
  return new Promise((resolve) => {
    socket.once(eventName, resolve);
  });
}

test.before(async () => {
  await connectDB(TEST_DB_URI);
  await mongoose.connection.dropDatabase();
  httpServer = http.createServer(app);
  gateway = attachSyncGateway(httpServer, { persistDebounceMs: 120 });
  await new Promise((resolve) => httpServer.listen(0, resolve));
  const { port } = httpServer.address();
  baseUrl = `http://127.0.0.1:${port}`;
});

test.after(async () => {
  gateway?.io?.close();
  if (httpServer) {
    await new Promise((resolve) => httpServer.close(resolve));
  }
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test('Socket.IO Yjs sync enforces private key access, resolves concurrent edits, and manages localized block locks', async () => {
  const privateRes = await fetch(`${baseUrl}/api/documents`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: 'Private Collab Spec',
      visibility: 'private',
      accessKey: 'collab-secret-99',
    }),
  });
  const privateDoc = await privateRes.json();

  const intrudeSocket = ioClient(baseUrl, { transports: ['websocket'] });
  await onceEvent(intrudeSocket, 'connect');
  const errorPromise = onceEvent(intrudeSocket, 'sync:error');
  intrudeSocket.emit('join-document', {
    docId: privateDoc._id,
    accessKey: 'bad-key',
    user: { userId: 'intruder', name: 'Intruder' },
  });
  const syncErr = await errorPromise;
  assert.equal(syncErr.requiresKey, true);
  intrudeSocket.disconnect();

  const alice = ioClient(baseUrl, { transports: ['websocket'] });
  const bob = ioClient(baseUrl, { transports: ['websocket'] });
  await Promise.all([onceEvent(alice, 'connect'), onceEvent(bob, 'connect')]);

  const aliceInitPromise = onceEvent(alice, 'yjs:init');
  const bobInitPromise = onceEvent(bob, 'yjs:init');

  alice.emit('join-document', {
    docId: privateDoc._id,
    accessKey: 'collab-secret-99',
    user: { userId: 'alice-id', name: 'Alice' },
  });
  bob.emit('join-document', {
    docId: privateDoc._id,
    accessKey: 'collab-secret-99',
    user: { userId: 'bob-id', name: 'Bob' },
  });

  const [aliceInit, bobInit] = await Promise.all([aliceInitPromise, bobInitPromise]);

  const yAlice = new Y.Doc();
  const yBob = new Y.Doc();
  Y.applyUpdate(yAlice, new Uint8Array(aliceInit.update), 'remote');
  Y.applyUpdate(yBob, new Uint8Array(bobInit.update), 'remote');

  const firstBlockId = extractAstFromYDoc(yAlice).rootBlocks[0].blockId;
  const secondBlockId = extractAstFromYDoc(yAlice).rootBlocks[1].blockId;

  const lockStatePromise = onceEvent(bob, 'locks:state');
  alice.emit('block:lock', { blockId: firstBlockId });
  const locksAfterAlice = await lockStatePromise;
  assert.equal(locksAfterAlice.locks[firstBlockId].name, 'Alice');

  const deniedPromise = onceEvent(bob, 'block:lock-denied');
  bob.emit('block:lock', { blockId: firstBlockId });
  const denied = await deniedPromise;
  assert.equal(denied.blockId, firstBlockId);
  assert.equal(denied.holder.name, 'Alice');

  const bobLockPromise = onceEvent(alice, 'locks:state');
  bob.emit('block:lock', { blockId: secondBlockId });
  const locksAfterBob = await bobLockPromise;
  assert.equal(locksAfterBob.locks[secondBlockId].name, 'Bob');

  const aliceReceivesBob = onceEvent(alice, 'yjs:update');
  const bobReceivesAlice = onceEvent(bob, 'yjs:update');

  yAlice.on('update', (u, origin) => {
    if (origin === 'local') alice.emit('yjs:update', { update: u });
  });
  yBob.on('update', (u, origin) => {
    if (origin === 'local') bob.emit('yjs:update', { update: u });
  });

  const aliceBlockId = '11111111-1111-4111-8111-111111111111';
  const bobBlockId = '22222222-2222-4222-8222-222222222222';

  yAlice.transact(() => {
    const node = new Y.Map();
    node.set('blockId', aliceBlockId);
    node.set('type', 'paragraph');
    node.set('parentId', null);
    const t = new Y.Text();
    t.insert(0, 'Alice concurrent paragraph');
    node.set('content', t);
    node.set('attributes', new Y.Map());
    node.set('children', new Y.Array());
    yAlice.getMap('nodes').set(aliceBlockId, node);
    yAlice.getArray('rootIds').push([aliceBlockId]);
  }, 'local');

  yBob.transact(() => {
    const node = new Y.Map();
    node.set('blockId', bobBlockId);
    node.set('type', 'code');
    node.set('parentId', null);
    const t = new Y.Text();
    t.insert(0, 'const merged = true;');
    node.set('content', t);
    const attrs = new Y.Map();
    attrs.set('language', 'javascript');
    node.set('attributes', attrs);
    node.set('children', new Y.Array());
    yBob.getMap('nodes').set(bobBlockId, node);
    yBob.getArray('rootIds').push([bobBlockId]);
  }, 'local');

  const [bobDelta, aliceDelta] = await Promise.all([
    bobReceivesAlice,
    aliceReceivesBob,
  ]);
  Y.applyUpdate(yBob, new Uint8Array(bobDelta.update), 'remote');
  Y.applyUpdate(yAlice, new Uint8Array(aliceDelta.update), 'remote');

  const aliceMergedIds = extractAstFromYDoc(yAlice).rootBlocks.map((b) => b.blockId);
  const bobMergedIds = extractAstFromYDoc(yBob).rootBlocks.map((b) => b.blockId);
  assert.equal(aliceMergedIds.includes(aliceBlockId), true);
  assert.equal(aliceMergedIds.includes(bobBlockId), true);
  assert.deepEqual(aliceMergedIds, bobMergedIds);

  const persistedPromise = onceEvent(alice, 'doc:persisted');
  alice.emit('doc:flush');
  await persistedPromise;

  const saved = await Document.findById(privateDoc._id).lean();
  const savedIds = saved.rootBlocks.map((b) => b.blockId);
  assert.equal(savedIds.includes(aliceBlockId), true);
  assert.equal(savedIds.includes(bobBlockId), true);
  assert.deepEqual(
    saved.rootBlocks.map((b) => b.order),
    [0, 1, 2, 3]
  );

  const releasePromise = onceEvent(bob, 'locks:state');
  alice.disconnect();
  const locksAfterDisconnect = await releasePromise;
  assert.equal(locksAfterDisconnect.locks[firstBlockId], undefined);

  bob.disconnect();
  yAlice.destroy();
  yBob.destroy();
});
