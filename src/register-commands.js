// Tells Discord which slash commands StudyMax has. Run this once, and again whenever
// you change a command's name or options:  npm run register
import 'dotenv/config';
import { REST, Routes } from 'discord.js';
import { commandDefinitions } from './commands.js';

const token = process.env.DISCORD_TOKEN;
const clientId = process.env.DISCORD_CLIENT_ID;
const guildId = process.env.DISCORD_DEV_GUILD_ID;
if (!token || !clientId) {
  console.error('Set DISCORD_TOKEN and DISCORD_CLIENT_ID in your .env file first (see README).');
  process.exit(1);
}

const rest = new REST().setToken(token);
const route = guildId ? Routes.applicationGuildCommands(clientId, guildId) : Routes.applicationCommands(clientId);
await rest.put(route, { body: commandDefinitions });
console.log(guildId
  ? `Registered ${commandDefinitions.length} commands in your test server. They should appear right away.`
  : `Registered ${commandDefinitions.length} commands everywhere. They can take a few minutes to appear.`);
