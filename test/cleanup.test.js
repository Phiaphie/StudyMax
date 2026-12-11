import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runCleanup } from '../src/cleanup.js';
import { openDatabase } from '../src/db.js';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setup, makeSession } from './helpers.js';

function addFile(store, storage, id, createdAt = Date.now()) {
  const key = `files/g1/${id}`;
  storage.objects.set(key, 100);
  store.addFile({ id, guildId: 'g1', channelId: 'c1', uploaderId: 'u1', name: `${id}.pdf`, size: 100,
    storageKey: key, createdAt });
}

test('cleanup never deletes shared files, however old', async () => {
  const { store, storage } = setup();
  addFile(store, storage, 'ancient', Date.now() - 5 * 365 * 24 * 60 * 60 * 1000);
  addFile(store, storage, 'new');
  await runCleanup({ store, storage });
  assert.ok(store.getFile('ancient'));
  assert.ok(store.getFile('new'));
  assert.equal(storage.objects.has('files/g1/ancient'), true);
});

test('clears abandoned uploads after a day', async () => {
  const { store, storage } = setup();
  const s = makeSession(store, { expiresAt: Date.now() - 2 * 24 * 60 * 60 * 1000 });
  store.setPending(s.token, 'files/g1/half', 'x.zip', 'application/zip');
  storage.objects.set('files/g1/half', 50);
  await runCleanup({ store, storage });
  assert.equal(storage.objects.has('files/g1/half'), false);
  assert.equal(store.getSession(s.token), undefined);
});

test('deleting a folder keeps its files', () => {
  const { store } = setup();
  const folderId = store.createFolder('g1', 'CHEM 200', 'u1');
  store.addFile({ id: 'f1', guildId: 'g1', channelId: 'c1', uploaderId: 'u1', folderId, name: 'lab.pdf',
    size: 10, storageKey: 'k', createdAt: Date.now() });
  assert.equal(store.listFolders('g1')[0].file_count, 1);
  assert.ok(store.findFolder('g1', 'chem 200'), 'folder names ignore case');
  store.deleteFolder(folderId);
  assert.equal(store.getFile('f1').folder_id, null);
});

test('databases from the old version lose the expiry column and keep their files', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'studymax-')), 'old.db');
  const old = new DatabaseSync(path);
  old.exec(`CREATE TABLE files (id TEXT PRIMARY KEY, guild_id TEXT NOT NULL, channel_id TEXT NOT NULL,
    uploader_id TEXT NOT NULL, folder_id INTEGER, name TEXT NOT NULL, size INTEGER NOT NULL, content_type TEXT,
    storage_key TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);
    CREATE INDEX idx_files_expiry ON files (expires_at);
    INSERT INTO files VALUES ('keepme', 'g1', 'c1', 'u1', NULL, 'a.pdf', 5, NULL, 'k', 1, 2);`);
  old.close();

  const store = openDatabase(path);
  assert.ok(store.getFile('keepme'));
  assert.equal('expires_at' in store.getFile('keepme'), false);
  store.addFile({ id: 'new1', guildId: 'g1', channelId: 'c1', uploaderId: 'u1', name: 'b.pdf', size: 5,
    storageKey: 'k2', createdAt: Date.now() });
  assert.equal(store.totalUsage().files, 2);
});
