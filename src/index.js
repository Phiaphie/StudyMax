// Starts everything: the database, the upload website, the Discord bot and the cleanup job
// (which only clears out unused upload links; shared files are kept until someone deletes them).
import { loadConfig } from './config.js';
import { openDatabase } from './db.js';
import { createStorage } from './storage.js';
import { createServer } from './server.js';
import { createBot } from './bot.js';
import { startCleanupTimer } from './cleanup.js';

const config = loadConfig();
const store = openDatabase(config.databasePath);
const storage = createStorage(config.storage);
const { client, postDownloadCard } = createBot({ store, storage, limits: config.limits, publicUrl: config.publicUrl });

const app = createServer({ store, storage, limits: config.limits, onUploaded: postDownloadCard });
app.listen(config.port, () => {
  console.log(`Upload website running on port ${config.port} (public address: ${config.publicUrl})`);
});

startCleanupTimer({ store, storage });
await client.login(config.discord.token);
