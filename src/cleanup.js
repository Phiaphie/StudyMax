// Clears out old upload links once an hour. Shared files are never deleted here:
// they stay until the person who shared them (or a server admin) uses /delete.
export async function runCleanup({ store, storage, now = Date.now() }) {
  // Upload links are kept a day after they expire (so late uploads can finish), then cleared,
  // along with any file that was sent to storage but never finished.
  const dayAgo = now - 24 * 60 * 60 * 1000;
  let cleared = 0;
  for (const { pending_key: key } of store.unusedPendingKeys(dayAgo)) {
    await storage.remove(key).catch(() => {});
    cleared += 1;
  }
  store.deleteOldSessions(dayAgo);
  return { cleared };
}

export function startCleanupTimer(deps, everyMs = 60 * 60 * 1000) {
  const tick = () => runCleanup(deps).catch((err) => console.error('Cleanup failed:', err));
  tick();
  return setInterval(tick, everyMs);
}
