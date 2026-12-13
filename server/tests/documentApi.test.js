import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { v4 as uuidv4 } from 'uuid';
import app from '../src/app.js';
import { connectDB } from '../src/config/db.js';

const TEST_DB_URI = 'mongodb://127.0.0.1:27017/syncdoc_test_suite';

let server;
let baseUrl;

test.before(async () => {
  await connectDB(TEST_DB_URI);
  await mongoose.connection.dropDatabase();
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}`;
});

test.after(async () => {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test('full document CRUD lifecycle and pre-save AST validation via HTTP', async () => {
  const createRes = await fetch(`${baseUrl}/api/documents`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'API Architecture Spec', owner: 'Harsh' }),
  });
  assert.equal(createRes.status, 201);
  const created = await createRes.json();
  assert.equal(created.title, 'API Architecture Spec');
  assert.equal(created.rootBlocks.length, 2);
  assert.equal(created.rootBlocks[0].type, 'heading');
  assert.equal(created.rootBlocks[1].type, 'paragraph');

  const listRes = await fetch(`${baseUrl}/api/documents`);
  assert.equal(listRes.status, 200);
  const docs = await listRes.json();
  assert.equal(docs.length, 1);
  assert.equal(docs[0].blockCount, 2);
  assert.equal(docs[0].title, 'API Architecture Spec');

  const calloutId = uuidv4();
  const childCodeId = uuidv4();
  const invalidUpdateRes = await fetch(`${baseUrl}/api/documents/${created._id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      rootBlocks: [
        {
          blockId: childCodeId,
          type: 'code',
          content: 'console.log("bad");',
          parentId: null,
          order: 0,
          children: [
            {
              blockId: calloutId,
              type: 'paragraph',
              content: 'Should fail',
              parentId: childCodeId,
              order: 0,
              children: [],
            },
          ],
        },
      ],
    }),
  });
  assert.equal(invalidUpdateRes.status, 400);

  const validUpdateRes = await fetch(`${baseUrl}/api/documents/${created._id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: 'API Architecture Spec v2',
      rootBlocks: [
        {
          blockId: calloutId,
          type: 'callout',
          content: 'Nested container',
          parentId: null,
          order: 99,
          children: [
            {
              blockId: childCodeId,
              type: 'code',
              content: 'const ok = true;',
              attributes: { language: 'javascript' },
              parentId: calloutId,
              order: 77,
              children: [],
            },
          ],
        },
      ],
    }),
  });
  assert.equal(validUpdateRes.status, 200);
  const updated = await validUpdateRes.json();
  assert.equal(updated.version, 2);
  assert.equal(updated.rootBlocks[0].order, 0);
  assert.equal(updated.rootBlocks[0].children[0].order, 0);

  const getRes = await fetch(`${baseUrl}/api/documents/${created._id}`);
  assert.equal(getRes.status, 200);
  const fetched = await getRes.json();
  assert.equal(fetched.title, 'API Architecture Spec v2');
  assert.equal(fetched.rootBlocks[0].children[0].attributes.language, 'javascript');

  const delRes = await fetch(`${baseUrl}/api/documents/${created._id}`, {
    method: 'DELETE',
  });
  assert.equal(delRes.status, 200);

  const afterDelRes = await fetch(`${baseUrl}/api/documents/${created._id}`);
  assert.equal(afterDelRes.status, 404);
});
