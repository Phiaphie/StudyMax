import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PermissionsBitField, PermissionFlagsBits } from 'discord.js';
import { createHandlers, downloadCard } from '../src/commands.js';
import { setup } from './helpers.js';

// A pretend Discord interaction, just enough for the handlers.
function fakeInteraction({ command, sub = null, options = {}, userId = 'u1', admin = false, roles = [] }) {
  const replies = [];
  return {
    replies,
    commandName: command,
    guildId: 'g1',
    channelId: 'c1',
    user: { id: userId },
    member: { roles },
    memberPermissions: new PermissionsBitField(admin ? PermissionFlagsBits.ManageGuild : 0n),
    options: {
      getSubcommand: () => sub,
      getString: (n) => options[n] ?? null,
      getUser: (n) => options[n] ?? null,
      getRole: (n) => options[n] ?? null,
      getChannel: (n) => options[n] ?? null,
    },
    reply: async (r) => { replies.push(r); },
  };
}

function make(publicUrl = 'https://studymax.example') {
  const ctx = setup();
  return { ...ctx, ...createHandlers({ ...ctx, publicUrl }) };
}

test('/upload gives a one-time link and remembers the folder', async () => {
  const h = make();
  h.store.createFolder('g1', 'BIO 101', 'u1');
  const i = fakeInteraction({ command: 'upload', options: { folder: 'bio 101' } });
  await h.handlers.upload(i);
  const token = /\/u\/([\w-]+)/.exec(i.replies[0].content)[1];
  const session = h.store.getSession(token);
  assert.equal(session.channel_id, 'c1');
  assert.equal(h.store.getFolder(session.folder_id).name, 'BIO 101');
  assert.ok(i.replies[0].components, 'https links get a button');
});

test('/upload refuses unknown folders and enforces the hourly limit', async () => {
  const h = make();
  const bad = fakeInteraction({ command: 'upload', options: { folder: 'Nope' } });
  await h.handlers.upload(bad);
  assert.match(bad.replies[0].content, /no folder/);

  for (let n = 0; n < h.limits.uploadsPerUserPerHour; n++) await h.handlers.upload(fakeInteraction({ command: 'upload' }));
  const extra = fakeInteraction({ command: 'upload' });
  await h.handlers.upload(extra);
  assert.match(extra.replies[0].content, /last hour/);
});

test('uploader role setting limits who can upload', async () => {
  const h = make();
  h.store.setUploaderRole('g1', 'r-students');
  const no = fakeInteraction({ command: 'upload' });
  await h.handlers.upload(no);
  assert.match(no.replies[0].content, /role/);
  const yes = fakeInteraction({ command: 'upload', roles: ['r-students'] });
  await h.handlers.upload(yes);
  assert.match(yes.replies[0].content, /upload link/);
});

test('only the uploader or an admin can delete a file', async () => {
  const h = make();
  h.storage.objects.set('k1', 10);
  h.store.addFile({ id: 'abc12345', guildId: 'g1', channelId: 'c1', uploaderId: 'u1', name: 'notes.pdf',
    size: 10, storageKey: 'k1', createdAt: Date.now() });

  const other = fakeInteraction({ command: 'delete', userId: 'u2', options: { file: 'abc12345' } });
  await h.handlers.delete(other);
  assert.match(other.replies[0].content, /only delete files you shared/);
  assert.ok(h.store.getFile('abc12345'));

  const owner = fakeInteraction({ command: 'delete', options: { file: 'notes' } });
  await h.handlers.delete(owner);
  assert.match(owner.replies[0].content, /Deleted/);
  assert.equal(h.store.getFile('abc12345'), undefined);
  assert.equal(h.storage.objects.has('k1'), false);
});

test('/folder create and list', async () => {
  const h = make();
  await h.handlers.folder(fakeInteraction({ command: 'folder', sub: 'create', options: { name: '  CS   101 ' } }));
  const dup = fakeInteraction({ command: 'folder', sub: 'create', options: { name: 'cs 101' } });
  await h.handlers.folder(dup);
  assert.match(dup.replies[0].content, /already exists/);
  const list = fakeInteraction({ command: 'folder', sub: 'list' });
  await h.handlers.folder(list);
  assert.match(list.replies[0].embeds[0].data.description, /CS 101/);
});

test('download card uses a button for https and plain text for localhost', () => {
  const file = { id: 'abc12345', name: 'Lecture.mp4', size: 300 * 1024 * 1024, folder_name: 'BIO 101',
    uploader_id: 'u1', created_at: Date.now() };
  const live = downloadCard(file, 'https://studymax.example');
  assert.equal(live.components[0].components[0].data.url, 'https://studymax.example/f/abc12345');
  const local = downloadCard(file, 'http://localhost:3000');
  assert.equal(local.components, undefined);
  assert.match(local.embeds[0].data.description, /localhost:3000\/f\/abc12345/);
});

test('/delete keeps the file if storage is unreachable', async () => {
  const h = make();
  h.store.addFile({ id: 'zzz22222', guildId: 'g1', channelId: 'c1', uploaderId: 'u1', name: 'a.pdf',
    size: 10, storageKey: 'k9', createdAt: Date.now() });
  h.storage.remove = async () => { throw new Error('offline'); };
  const i = fakeInteraction({ command: 'delete', options: { file: 'zzz22222' } });
  const original = console.error;
  console.error = () => {};
  try { await h.handlers.delete(i); } finally { console.error = original; }
  assert.match(i.replies[0].content, /couldn't reach/);
  assert.ok(h.store.getFile('zzz22222'));
});

test('/upload explains when the whole storage is full', async () => {
  const h = make();
  h.limits.totalStorageBytes = 50;
  h.store.addFile({ id: 'big11111', guildId: 'g2', channelId: 'c1', uploaderId: 'u9', name: 'big.zip',
    size: 50, storageKey: 'kb', createdAt: Date.now() });
  const i = fakeInteraction({ command: 'upload' });
  await h.handlers.upload(i);
  assert.match(i.replies[0].content, /storage is full/);
  assert.match(i.replies[0].content, /\/delete/);
});

test('upload message says files stay until deleted', async () => {
  const h = make();
  const i = fakeInteraction({ command: 'upload' });
  await h.handlers.upload(i);
  assert.match(i.replies[0].content, /stays until you delete it/);
  assert.doesNotMatch(i.replies[0].content, /days/);
});
