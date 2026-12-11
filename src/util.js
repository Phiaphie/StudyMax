import { randomBytes } from 'node:crypto';

// Long, unguessable token for upload links.
export function newToken() {
  return randomBytes(24).toString('base64url');
}

// Short id for files, easy to type in /delete and /report.
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
export function newFileId(length = 8) {
  const bytes = randomBytes(length);
  let id = '';
  for (const b of bytes) id += ALPHABET[b % ALPHABET.length];
  return id;
}

export function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = -1;
  do { value /= 1024; unit += 1; } while (value >= 1024 && unit < units.length - 1);
  return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[unit]}`;
}

// Keep file names safe to show and to store: no paths, no control characters.
export function cleanFileName(name) {
  const base = String(name ?? '').split(/[\\/]/).pop();
  const cleaned = base.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 200);
  return cleaned || 'file';
}

export function extensionOf(name) {
  const match = /\.([^.]+)$/.exec(name);
  return match ? match[1].toLowerCase() : '';
}

// Checks a file before we hand out an upload link. Returns an error message, or null if it's fine.
// `usage` is { serverBytes, totalBytes }: what this Discord server uses, and what all servers use together.
export function checkUpload({ name, size }, limits, usage) {
  if (!Number.isInteger(size) || size <= 0) return 'That file looks empty.';
  if (size > limits.maxFileBytes) {
    return `That file is ${formatBytes(size)}. The limit is ${formatBytes(limits.maxFileBytes)} per file.`;
  }
  const ext = extensionOf(name);
  if (ext && limits.blockedExtensions.includes(ext)) {
    return `.${ext} files can't be shared, to keep everyone safe from viruses. Try zipping it, or share a different format.`;
  }
  if (usage.totalBytes + size > limits.totalStorageBytes) {
    return storageFullMessage();
  }
  if (usage.serverBytes + size > limits.serverQuotaBytes) {
    return serverFullMessage(usage.serverBytes, limits);
  }
  return null;
}

export function storageFullMessage() {
  return "StudyMax's storage is full right now, so new files can't be added. "
    + 'Files are kept until someone deletes them, so ask people to remove files they no longer need with /delete, then try again.';
}

export function serverFullMessage(usedBytes, limits) {
  return `This server has used all its space (${formatBytes(usedBytes)} of ${formatBytes(limits.serverQuotaBytes)}). `
    + 'Files are kept until someone deletes them, so remove files you no longer need with /delete to make room.';
}

export function discordTimestamp(ms, style = 'R') {
  return `<t:${Math.floor(ms / 1000)}:${style}>`;
}
