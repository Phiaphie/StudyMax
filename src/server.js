// The small website: the upload page and the download links.
//
// How an upload works:
//   1. /upload in Discord makes a one-time link: PUBLIC_URL/u/<token>
//   2. The page asks us for a signed R2 link   (POST /api/sessions/<token>/start)
//   3. The browser sends the file straight to R2 (the file never passes through the bot)
//   4. The page tells us it's done             (POST /api/sessions/<token>/complete)
//   5. We check the file in R2, save it, and the bot posts a download card in Discord.
import express from 'express';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { checkUpload, cleanFileName, newFileId } from './util.js';

const PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url));

export function createServer({ store, storage, limits, onUploaded = async () => {}, log = console }) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '10kb' }));
  app.use((req, res, next) => {
    res.set('Referrer-Policy', 'no-referrer');
    res.set('X-Content-Type-Options', 'nosniff');
    next();
  });

  app.get('/', (req, res) => {
    res.type('text').send('StudyMax is running. Use /upload in Discord to share a file.');
  });

  app.get('/health', (req, res) => res.json({ ok: true }));

  // The upload page itself. The page reads the token from its own address.
  app.get('/u/:token', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.sendFile(join(PUBLIC_DIR, 'upload.html'));
  });

  // Tells the page whether the link still works, and what the limits are.
  app.get('/api/sessions/:token', (req, res) => {
    const session = store.getSession(req.params.token);
    const problem = sessionProblem(session);
    if (problem) return res.status(problem.status).json({ error: problem.message });
    const folder = session.folder_id ? store.getFolder(session.folder_id) : null;
    res.json({
      folder: folder?.name ?? null,
      maxFileBytes: limits.maxFileBytes,
      blockedExtensions: limits.blockedExtensions,
      expiresAt: session.expires_at,
    });
  });

  app.post('/api/sessions/:token/start', async (req, res, next) => {
    try {
      const session = store.getSession(req.params.token);
      const problem = sessionProblem(session);
      if (problem) return res.status(problem.status).json({ error: problem.message });

      const name = cleanFileName(req.body?.name);
      const size = Number(req.body?.size);
      const type = typeof req.body?.type === 'string' && /^[\w.+-]+\/[\w.+-]+$/.test(req.body.type)
        ? req.body.type
        : 'application/octet-stream';

      const used = store.guildUsage(session.guild_id).bytes;
      const error = checkUpload({ name, size }, limits, used);
      if (error) return res.status(400).json({ error });

      // If the page is retrying, throw away the half-finished earlier attempt.
      if (session.pending_key) await storage.remove(session.pending_key).catch(() => {});

      const key = `files/${session.guild_id}/${newFileId()}`;
      store.setPending(session.token, key, name, type);
      const uploadUrl = await storage.uploadUrl(key, type);
      res.json({ uploadUrl, contentType: type });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/sessions/:token/complete', async (req, res, next) => {
    try {
      const session = store.getSession(req.params.token);
      const problem = sessionProblem(session, { allowExpiredWithPending: true });
      if (problem) return res.status(problem.status).json({ error: problem.message });
      if (!session.pending_key) return res.status(400).json({ error: 'No upload was started with this link.' });

      const stat = await storage.stat(session.pending_key);
      if (!stat) return res.status(400).json({ error: "The file didn't arrive. Please try again." });

      const used = store.guildUsage(session.guild_id).bytes;
      const error = checkUpload({ name: session.pending_name, size: stat.size }, limits, used);
      if (error) {
        await storage.remove(session.pending_key).catch(() => {});
        return res.status(400).json({ error });
      }

      if (!store.markSessionUsed(session.token)) {
        return res.status(409).json({ error: 'This link was already used.' });
      }

      const now = Date.now();
      const file = {
        id: session.pending_key.split('/').pop(),
        guildId: session.guild_id,
        channelId: session.channel_id,
        uploaderId: session.user_id,
        folderId: session.folder_id,
        name: session.pending_name,
        size: stat.size,
        contentType: session.pending_type,
        storageKey: session.pending_key,
        createdAt: now,
        expiresAt: now + limits.retentionDays * 24 * 60 * 60 * 1000,
      };
      store.addFile(file);

      let posted = true;
      try {
        await onUploaded(store.getFile(file.id));
      } catch (err) {
        posted = false;
        log.warn?.(`Could not post download card for ${file.id}:`, err.message);
      }
      res.json({ ok: true, posted, downloadUrl: `/f/${file.id}`, fileId: file.id });
    } catch (err) {
      next(err);
    }
  });

  // Download links in Discord point here. We send people on to a fresh, short-lived R2 link,
  // so the Discord link keeps working until the file expires.
  app.get('/f/:id', async (req, res, next) => {
    try {
      const file = store.getFile(req.params.id);
      if (!file || file.expires_at <= Date.now()) {
        return res.status(404).type('text').send('This file was deleted or has expired.');
      }
      res.set('Cache-Control', 'no-store');
      res.redirect(302, await storage.downloadUrl(file.storage_key, file.name));
    } catch (err) {
      next(err);
    }
  });

  app.use((err, req, res, _next) => {
    log.error?.('Web server error:', err);
    res.status(500).json({ error: 'Something went wrong on our side. Please try again.' });
  });

  return app;
}

function sessionProblem(session, { allowExpiredWithPending = false } = {}) {
  if (!session) return { status: 404, message: "This upload link doesn't exist. Use /upload in Discord to get a new one." };
  if (session.used_at) return { status: 409, message: 'This link was already used. Use /upload again to share another file.' };
  const expired = session.expires_at <= Date.now();
  // A big upload can finish after the link's time runs out; let it complete if it started in time.
  if (expired && !(allowExpiredWithPending && session.pending_key)) {
    return { status: 410, message: 'This upload link has expired. Use /upload in Discord to get a new one.' };
  }
  return null;
}
