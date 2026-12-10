import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runCleanup } from '../src/cleanup.js';
import { setup, makeSession } from './helpers.js';

function addFile(store, storage, id, expiresAt) {
  const key = `files/g1/${id}`;
  storage.objects.set(key, 100);
  store.addFile({ id, guildId: 'g1', channelId: 'c1', uploaderId: 'u1', name: `${id}.pdf`, size: 100,
    storageKey: key, createdAt: Date.now(), expiresAt });
}

test('removes expired files from storage and the database, keeps the rest', async () => {
  const { store, storage } = setup();
  addFile(store, storage, 'old', Date.now() - 1000);
  addFile(store, storage, 'new', Date.now() + 100000);
  const { removed } = await runCleanup({ store, storage, log: {} });
  assert.equal(removed, 1);
  assert.equal(store.getFile('old'), undefined);
  assert.ok(store.getFile('new'));
  assert.equal(storage.objects.has('files/g1/old'), false);
  assert.equal(storage.objects.has('files/g1/new'), true);
});

test('clears abandoned uploads after a day', async () => {
  const { store, storage } = setup();
  const s = makeSession(store, { expiresAt: Date.now() - 2 * 24 * 60 * 60 * 1000 });
  store.setPending(s.token, 'files/g1/half', 'x.zip', 'application/zip');
  storage.objects.set('files/g1/half', 50);
  await runCleanup({ store, storage, log: {} });
  assert.equal(storage.objects.has('files/g1/half'), false);
  assert.equal(store.getSession(s.token), undefined);
});

test('deleting a folder keeps its files', () => {
  const { store } = setup();
  const folderId = store.createFolder('g1', 'CHEM 200', 'u1');
  store.addFile({ id: 'f1', guildId: 'g1', channelId: 'c1', uploaderId: 'u1', folderId, name: 'lab.pdf',
    size: 10, storageKey: 'k', createdAt: Date.now(), expiresAt: Date.now() + 1000 });
  assert.equal(store.listFolders('g1')[0].file_count, 1);
  assert.ok(store.findFolder('g1', 'chem 200'), 'folder names ignore case');
  store.deleteFolder(folderId);
  assert.equal(store.getFile('f1').folder_id, null);
});
