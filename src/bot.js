// The Discord side: logs in and answers slash commands.
import { Client, Events, GatewayIntentBits, MessageFlags } from 'discord.js';
import { createHandlers, downloadCard } from './commands.js';

export function createBot({ store, storage, limits, publicUrl, ai }) {
  // Only the "Guilds" intent: StudyMax never reads people's messages.
  const client = new Client({ intents: [GatewayIntentBits.Guilds] });
  const { handlers, autocomplete, onButton } = createHandlers({ store, storage, limits, publicUrl, ai });

  client.once(Events.ClientReady, (c) => {
    console.log(`Logged in to Discord as ${c.user.tag}, in ${c.guilds.cache.size} server(s).`);
  });

  client.on(Events.InteractionCreate, async (interaction) => {
    if (!interaction.inGuild()) return;
    try {
      if (interaction.isAutocomplete()) return await autocomplete(interaction);
      if (interaction.isButton() && interaction.customId.startsWith('quiz:')) return await onButton(interaction);
      if (!interaction.isChatInputCommand()) return;
      const handler = handlers[interaction.commandName];
      if (handler) await handler(interaction);
    } catch (err) {
      console.error(`Error in ${interaction.commandName ? `/${interaction.commandName}` : interaction.customId ?? '?'}:`, err);
      if (interaction.isRepliable() && !interaction.replied && !interaction.deferred) {
        await interaction.reply({ content: 'Something went wrong. Please try again.', flags: MessageFlags.Ephemeral }).catch(() => {});
      }
    }
  });

  // Called by the web server when an upload finishes.
  async function postDownloadCard(file) {
    const channel = await client.channels.fetch(file.channel_id);
    if (!channel?.isTextBased()) throw new Error('Channel not found');
    await channel.send(downloadCard(file, publicUrl));
  }

  return { client, postDownloadCard };
}
