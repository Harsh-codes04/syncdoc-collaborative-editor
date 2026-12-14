import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { v4 as uuidv4 } from 'uuid';
import app from '../src/app.js';
import { connectDB } from '../src/config/db.js';
import { sanitizeCodeText, sanitizePlainText } from '../src/utils/sanitizer.js';

const TEST_DB_URI = 'mongodb://127.0.0.1:27017/syncdoc_security_test';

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

test('DOMPurify sanitizer strips XSS fragments while keeping clean prose and TypeScript code intact', () => {
  assert.equal(
    sanitizePlainText('<img src=x onerror=alert(1)>Hello <script>evil()</script>World'),
    'Hello World'
  );
  assert.equal(
    sanitizePlainText('R&D Spec: 1 < 2 && 3 > 1'),
    'R&D Spec: 1 < 2 && 3 > 1'
  );
  assert.equal(
    sanitizeCodeText('const list: Array<string> = []; <script>alert(1)</script>'),
    'const list: Array<string> = []; alert(1)'
  );
});

test('strips XSS payloads on save, hides security headers, and blocks NoSQL operator queries', async () => {
  const res = await fetch(`${baseUrl}/api/documents`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: '<script>alert(1)</script>Security Spec',
      owner: '<img src=x onerror=alert(9)>Alice',
      rootBlocks: [
        {
          blockId: uuidv4(),
          type: 'paragraph',
          content: 'Safe <svg onload=alert(1)></svg>text',
          attributes: { $ne: 'hacked', note: '<b>clean</b>' },
          parentId: null,
          order: 0,
          children: [],
        },
      ],
    }),
  });

  assert.equal(res.status, 201);
  assert.equal(res.headers.get('x-powered-by'), null);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');

  const doc = await res.json();
  assert.equal(doc.title, 'Security Spec');
  assert.equal(doc.owner, 'Alice');
  assert.equal(doc.rootBlocks[0].content, 'Safe text');
  assert.equal(doc.rootBlocks[0].attributes.note, 'clean');
  assert.equal(doc.rootBlocks[0].attributes.$ne, undefined);
  assert.equal(doc.__v, undefined);
  assert.equal(doc.accessKeyHash, undefined);
  assert.equal(doc.accessSalt, undefined);

  const sqliRes = await fetch(`${baseUrl}/api/documents?$where=1`);
  assert.equal(sqliRes.status, 400);
});

test('private documents stay hidden from listings and reject unauthorized access without leaking content', async () => {
  const createRes = await fetch(`${baseUrl}/api/documents`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: 'Top Secret Architecture',
      visibility: 'private',
      accessKey: 'secret-pass-42',
    }),
  });

  assert.equal(createRes.status, 201);
  const created = await createRes.json();
  assert.equal(created.visibility, 'private');
  assert.equal(created.accessKeyHash, undefined);
  assert.equal(created.accessSalt, undefined);

  const listRes = await fetch(`${baseUrl}/api/documents`);
  assert.equal(listRes.status, 200);
  const listed = await listRes.json();
  assert.equal(
    listed.some((item) => item._id === created._id),
    false
  );

  const unauthGet = await fetch(`${baseUrl}/api/documents/${created._id}`);
  assert.equal(unauthGet.status, 403);
  const unauthBody = await unauthGet.json();
  assert.equal(unauthBody.title, undefined);
  assert.equal(unauthBody.rootBlocks, undefined);
  assert.equal(unauthBody.requiresKey, true);

  const wrongUnlock = await fetch(`${baseUrl}/api/documents/${created._id}/unlock`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ accessKey: 'wrong-key' }),
  });
  assert.equal(wrongUnlock.status, 403);

  const validUnlock = await fetch(`${baseUrl}/api/documents/${created._id}/unlock`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ accessKey: 'secret-pass-42' }),
  });
  assert.equal(validUnlock.status, 200);
  const unlocked = await validUnlock.json();
  assert.equal(unlocked.authorized, true);
  assert.equal(unlocked.document.title, 'Top Secret Architecture');

  const authGet = await fetch(`${baseUrl}/api/documents/${created._id}`, {
    headers: { 'x-doc-access-key': 'secret-pass-42' },
  });
  assert.equal(authGet.status, 200);
});
