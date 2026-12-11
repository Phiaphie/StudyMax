import { openDatabase } from '../src/db.js';
import { loadLimits } from '../src/config.js';

// Pretend storage that keeps "uploaded" files in memory.
export function fakeStorage() {
  const objects = new Map(); // key -> size
  const contents = new Map(); // key -> { bytes, contentType }, for files saved by /merge and /convert
  return {
    objects,
    contents,
    async uploadUrl(key) { return `https://fake-storage.test/${key}?signed=1`; },
    async downloadUrl(key, name) { return `https://fake-storage.test/${key}?download=${encodeURIComponent(name)}`; },
    async stat(key) { return objects.has(key) ? { size: objects.get(key), contentType: null } : null; },
    async getBytes(key) { return contents.get(key)?.bytes; },
    async putBytes(key, bytes, contentType) { objects.set(key, bytes.length); contents.set(key, { bytes, contentType }); },
    async remove(key) { objects.delete(key); contents.delete(key); },
  };
}

export function setup(env = {}) {
  const store = openDatabase(':memory:');
  const storage = fakeStorage();
  const limits = loadLimits({ MAX_FILE_MB: '1', SERVER_QUOTA_MB: '3', ...env });
  return { store, storage, limits };
}

export function makeSession(store, overrides = {}) {
  const now = Date.now();
  const session = {
    token: `tok-${Math.random().toString(36).slice(2)}`,
    guildId: 'g1', channelId: 'c1', userId: 'u1', folderId: null,
    createdAt: now, expiresAt: now + 30 * 60 * 1000,
    ...overrides,
  };
  store.createSession(session);
  return session;
}
