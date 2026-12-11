// Starts everything: the database, the upload website, the Discord bot and the cleanup job
// (which only clears out unused upload links; shared files are kept until someone deletes them).
import { loadConfig } from './config.js';
import { openDatabase } from './db.js';
import { createStorage } from './storage.js';
import { createServer } from './server.js';
import { createBot } from './bot.js';
import { startCleanupTimer } from './cleanup.js';
import { loadAIConfig, createAI } from './ai.js';

const config = loadConfig();
const store = openDatabase(config.databasePath);
const storage = createStorage(config.storage);
const ai = createAI(loadAIConfig());
console.log(ai.enabled ? `Study tools on (AI: ${ai.provider}).` : 'Study tools off (no AI key in .env).');
const { client, postDownloadCard } = createBot({ store, storage, limits: config.limits, publicUrl: config.publicUrl, ai });

const app = createServer({ store, storage, limits: config.limits, onUploaded: postDownloadCard });
app.listen(config.port, () => {
  console.log(`Upload website running on port ${config.port} (public address: ${config.publicUrl})`);
});

startCleanupTimer({ store, storage });
// Forget study usage and quizzes older than a week, and saved results for deleted files.
setInterval(() => store.cleanupStudyData(Date.now() - 7 * 24 * 60 * 60 * 1000), 60 * 60 * 1000);
await client.login(config.discord.token);
