import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../src/server.js';
import { setup, makeSession } from './helpers.js';

let ctx; let server; let base; let posted;

beforeEach(async () => {
  ctx = setup();
  posted = [];
  const app = createServer({ ...ctx, onUploaded: async (file) => { posted.push(file); }, log: {} });
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
afterEach(() => server.close());

const post = (path, body) => fetch(base + path, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}),
});

test('full upload flow saves the file and posts a card', async () => {
  const folderId = ctx.store.createFolder('g1', 'BIO 101', 'u1');
  const s = makeSession(ctx.store, { folderId });

  const info = await (await fetch(`${base}/api/sessions/${s.token}`)).json();
  assert.equal(info.folder, 'BIO 101');

  const page = await fetch(`${base}/u/${s.token}`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Share a file/);

  const start = await post(`/api/sessions/${s.token}/start`, { name: 'Lecture 3.pdf', size: 1000, type: 'application/pdf' });
  assert.equal(start.status, 200);
  const { uploadUrl, contentType } = await start.json();
  assert.equal(contentType, 'application/pdf');
  const key = new URL(uploadUrl).pathname.slice(1);
  assert.match(key, /^files\/g1\/[a-z2-9]{8}$/);

  ctx.storage.objects.set(key, 1000); // the browser uploads to storage
  const done = await post(`/api/sessions/${s.token}/complete`);
  assert.equal(done.status, 200);
  const body = await done.json();
  assert.equal(body.posted, true);

  assert.equal(posted.length, 1);
  assert.equal(posted[0].name, 'Lecture 3.pdf');
  assert.equal(posted[0].folder_name, 'BIO 101');
  assert.equal(posted[0].uploader_id, 'u1');

  const dl = await fetch(`${base}/f/${body.fileId}`, { redirect: 'manual' });
  assert.equal(dl.status, 302);
  assert.match(dl.headers.get('location'), /download=Lecture%203\.pdf/);

  // A link only works once.
  const again = await post(`/api/sessions/${s.token}/start`, { name: 'x.pdf', size: 10 });
  assert.equal(again.status, 409);
});

test('rejects too-big and blocked files before handing out an upload link', async () => {
  const s = makeSession(ctx.store);
  const big = await post(`/api/sessions/${s.token}/start`, { name: 'a.mp4', size: 2 * 1024 * 1024 });
  assert.equal(big.status, 400);
  const exe = await post(`/api/sessions/${s.token}/start`, { name: 'a.exe', size: 10 });
  assert.equal(exe.status, 400);
});

test('checks the real size in storage, not what the browser claimed', async () => {
  const s = makeSession(ctx.store);
  const { uploadUrl } = await (await post(`/api/sessions/${s.token}/start`, { name: 'a.zip', size: 10 })).json();
  const key = new URL(uploadUrl).pathname.slice(1);
  ctx.storage.objects.set(key, 5 * 1024 * 1024); // lied about the size
  const done = await post(`/api/sessions/${s.token}/complete`);
  assert.equal(done.status, 400);
  assert.equal(ctx.storage.objects.has(key), false);
  assert.equal(posted.length, 0);
});

test('complete fails if the file never arrived', async () => {
  const s = makeSession(ctx.store);
  await post(`/api/sessions/${s.token}/start`, { name: 'a.zip', size: 10 });
  const done = await post(`/api/sessions/${s.token}/complete`);
  assert.equal(done.status, 400);
});

test('expired and unknown links are refused', async () => {
  const s = makeSession(ctx.store, { expiresAt: Date.now() - 1 });
  assert.equal((await fetch(`${base}/api/sessions/${s.token}`)).status, 410);
  assert.equal((await fetch(`${base}/api/sessions/nope`)).status, 404);
});

test('unknown download links give 404', async () => {
  assert.equal((await fetch(`${base}/f/doesnotexist`)).status, 404);
});

test('refuses uploads once the whole storage is full', async () => {
  ctx.limits.totalStorageBytes = 100;
  ctx.store.addFile({ id: 'other111', guildId: 'g2', channelId: 'c9', uploaderId: 'u9', name: 'x.zip',
    size: 95, storageKey: 'kx', createdAt: Date.now() });
  const s = makeSession(ctx.store);
  const res = await post(`/api/sessions/${s.token}/start`, { name: 'a.pdf', size: 10 });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /storage is full/);
});

test('download links keep working for old files', async () => {
  ctx.store.addFile({ id: 'old22222', guildId: 'g1', channelId: 'c1', uploaderId: 'u1', name: 'old.pdf',
    size: 5, storageKey: 'files/g1/old22222', createdAt: Date.now() - 400 * 24 * 60 * 60 * 1000 });
  const dl = await fetch(`${base}/f/old22222`, { redirect: 'manual' });
  assert.equal(dl.status, 302);
});
