// Deletes expired files and old upload links. Runs every hour.
export async function runCleanup({ store, storage, log = console, now = Date.now() }) {
  let removed = 0;
  // Delete in batches so a big backlog doesn't hold everything up.
  for (;;) {
    const batch = store.expiredFiles(now, 100);
    if (!batch.length) break;
    for (const file of batch) {
      try {
        await storage.remove(file.storage_key);
      } catch (err) {
        log.warn?.(`Could not delete ${file.storage_key} from storage:`, err.message);
      }
      store.deleteFile(file.id);
      removed += 1;
    }
  }

  // Upload links are kept a day after they expire (so late uploads can finish), then cleared,
  // along with any file that was sent to storage but never finished.
  const dayAgo = now - 24 * 60 * 60 * 1000;
  for (const { pending_key: key } of store.unusedPendingKeys(dayAgo)) {
    await storage.remove(key).catch(() => {});
  }
  store.deleteOldSessions(dayAgo);

  if (removed) log.log?.(`Cleanup: removed ${removed} expired file(s).`);
  return { removed };
}

export function startCleanupTimer(deps, everyMs = 60 * 60 * 1000) {
  const tick = () => runCleanup(deps).catch((err) => console.error('Cleanup failed:', err));
  tick();
  return setInterval(tick, everyMs);
}
