// Slash commands: what they look like in Discord, and what they do.
import {
  SlashCommandBuilder, PermissionFlagsBits, InteractionContextType, MessageFlags, ChannelType,
  EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
} from 'discord.js';
import {
  newToken, formatBytes, discordTimestamp, storageFullMessage, serverFullMessage,
} from './util.js';
import { studyCommandDefinitions, createStudyHandlers, loadStudyLimits } from './study-commands.js';

const EPHEMERAL = MessageFlags.Ephemeral; // only the person who ran the command sees the reply
const COLOR = 0x5865f2;
const MAX_FOLDER_NAME = 50;

// ---------- Command definitions (sent to Discord by `npm run register`) ----------

export const commandDefinitions = [
  new SlashCommandBuilder()
    .setName('upload')
    .setDescription('Get a private link to share a big file in this channel')
    .addStringOption((o) => o.setName('folder').setDescription('Class or project folder, e.g. BIO 101').setAutocomplete(true)),

  new SlashCommandBuilder()
    .setName('folder')
    .setDescription('Organize files by class or project')
    .addSubcommand((s) => s.setName('create').setDescription('Make a new folder')
      .addStringOption((o) => o.setName('name').setDescription('e.g. BIO 101').setRequired(true).setMaxLength(MAX_FOLDER_NAME)))
    .addSubcommand((s) => s.setName('list').setDescription("See this server's folders"))
    .addSubcommand((s) => s.setName('delete').setDescription('Remove a folder (its files are kept). Admins only.')
      .addStringOption((o) => o.setName('name').setDescription('Folder to remove').setRequired(true).setAutocomplete(true))),

  new SlashCommandBuilder()
    .setName('files')
    .setDescription("Find files shared in this server")
    .addStringOption((o) => o.setName('search').setDescription('Part of the file name'))
    .addStringOption((o) => o.setName('folder').setDescription('Only this folder').setAutocomplete(true))
    .addUserOption((o) => o.setName('uploader').setDescription('Only files from this person')),

  new SlashCommandBuilder()
    .setName('delete')
    .setDescription('Delete a file you shared (admins can delete any file)')
    .addStringOption((o) => o.setName('file').setDescription('File name or ID').setRequired(true).setAutocomplete(true)),

  new SlashCommandBuilder()
    .setName('report')
    .setDescription("Report a file that breaks the rules (piracy, cheating, malware…)")
    .addStringOption((o) => o.setName('file').setDescription('File name or ID').setRequired(true).setAutocomplete(true))
    .addStringOption((o) => o.setName('reason').setDescription("What's wrong with it").setRequired(true).setMaxLength(500)),

  new SlashCommandBuilder()
    .setName('settings')
    .setDescription('StudyMax settings for this server')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((s) => s.setName('show').setDescription('Show the current settings and storage use'))
    .addSubcommand((s) => s.setName('uploader-role').setDescription('Only people with this role can upload (leave empty for everyone)')
      .addRoleOption((o) => o.setName('role').setDescription('Role allowed to upload')))
    .addSubcommand((s) => s.setName('reports-channel').setDescription('Where /report messages go (leave empty to turn off)')
      .addChannelOption((o) => o.setName('channel').setDescription('A channel only moderators can see')
        .addChannelTypes(ChannelType.GuildText))),

  new SlashCommandBuilder()
    .setName('help')
    .setDescription('How to use StudyMax'),
].map((c) => c.setContexts(InteractionContextType.Guild).toJSON()).concat(studyCommandDefinitions);

// ---------- Download card ----------

export function downloadCard(file, publicUrl) {
  const url = `${publicUrl}/f/${file.id}`;
  const embed = new EmbedBuilder()
    .setColor(COLOR)
    .setTitle(`📄 ${truncate(file.name, 240)}`)
    .addFields(
      { name: 'Size', value: formatBytes(file.size), inline: true },
      { name: 'Folder', value: file.folder_name ?? 'None', inline: true },
      { name: 'Shared by', value: `<@${file.uploader_id}>`, inline: true },
      { name: 'Shared', value: discordTimestamp(file.created_at), inline: true },
      { name: 'File ID', value: `\`${file.id}\``, inline: true },
    )
    .setFooter({ text: 'Shared with StudyMax · /report if this file breaks the rules' });

  // Discord only allows button links to public https addresses. While testing on
  // http://localhost we put the link in the text instead.
  if (url.startsWith('https://')) {
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Download').setURL(url),
    );
    return { embeds: [embed], components: [row], allowedMentions: { parse: [] } };
  }
  embed.setDescription(`Download: ${url}`);
  return { embeds: [embed], allowedMentions: { parse: [] } };
}

// ---------- Handlers ----------

export function createHandlers({ store, storage, limits, publicUrl, ai = { enabled: false }, studyLimits = loadStudyLimits(), fetchFn }) {
  function isAdmin(interaction) {
    return interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild) ?? false;
  }

  function canUpload(interaction) {
    const { uploader_role_id: roleId } = store.getSettings(interaction.guildId);
    if (!roleId || isAdmin(interaction)) return true;
    const roles = interaction.member?.roles;
    // `roles` is a manager on cached members and an array of ids otherwise.
    return Array.isArray(roles) ? roles.includes(roleId) : Boolean(roles?.cache?.has(roleId));
  }

  // Lets people type a file's name or its ID.
  function resolveFile(interaction, value) {
    const byId = store.getFile(value);
    if (byId && byId.guild_id === interaction.guildId) return byId;
    const matches = store.listFiles(interaction.guildId, { search: value, limit: 2 });
    return matches.length === 1 ? store.getFile(matches[0].id) : null;
  }

  const handlers = {
    async upload(interaction) {
      if (!canUpload(interaction)) {
        return interaction.reply({ content: "An admin has limited uploads in this server to a certain role, and you don't have it.", flags: EPHEMERAL });
      }
      const hourAgo = Date.now() - 60 * 60 * 1000;
      if (store.countRecentSessions(interaction.user.id, hourAgo) >= limits.uploadsPerUserPerHour) {
        return interaction.reply({ content: `You've asked for ${limits.uploadsPerUserPerHour} upload links in the last hour. Please wait a bit and try again.`, flags: EPHEMERAL });
      }

      let folder = null;
      const folderName = interaction.options.getString('folder');
      if (folderName) {
        folder = store.findFolder(interaction.guildId, folderName.trim());
        if (!folder) {
          return interaction.reply({ content: `There's no folder called **${escape(folderName)}**. Make it first with \`/folder create\`.`, flags: EPHEMERAL });
        }
      }

      if (store.totalUsage().bytes >= limits.totalStorageBytes) {
        return interaction.reply({ content: storageFullMessage(), flags: EPHEMERAL });
      }
      const usage = store.guildUsage(interaction.guildId);
      if (usage.bytes >= limits.serverQuotaBytes) {
        return interaction.reply({ content: serverFullMessage(usage.bytes, limits), flags: EPHEMERAL });
      }

      const now = Date.now();
      const token = newToken();
      store.createSession({
        token,
        guildId: interaction.guildId,
        channelId: interaction.channelId,
        userId: interaction.user.id,
        folderId: folder?.id,
        createdAt: now,
        expiresAt: now + limits.uploadLinkMinutes * 60 * 1000,
      });

      const link = `${publicUrl}/u/${token}`;
      const lines = [
        `**Your upload link** (works once, for ${limits.uploadLinkMinutes} minutes):`,
        link,
        '',
        `Max ${formatBytes(limits.maxFileBytes)} per file. Your file stays until you delete it with \`/delete\`.`,
      ];
      if (folder) lines.push(`It will be filed under **${escape(folder.name)}**.`);
      lines.push("Don't share this link: anything uploaded with it is posted as you.");
      const reply = { content: lines.join('\n'), flags: EPHEMERAL };
      if (link.startsWith('https://')) {
        reply.components = [new ActionRowBuilder().addComponents(
          new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Open upload page').setURL(link),
        )];
      }
      return interaction.reply(reply);
    },

    async folder(interaction) {
      const sub = interaction.options.getSubcommand();

      if (sub === 'create') {
        if (!canUpload(interaction)) {
          return interaction.reply({ content: "You don't have the role needed to add files or folders here.", flags: EPHEMERAL });
        }
        const name = interaction.options.getString('name').trim().replace(/\s+/g, ' ');
        if (!name) return interaction.reply({ content: 'Folder names can\'t be empty.', flags: EPHEMERAL });
        if (store.findFolder(interaction.guildId, name)) {
          return interaction.reply({ content: `**${escape(name)}** already exists.`, flags: EPHEMERAL });
        }
        if (store.listFolders(interaction.guildId).length >= 100) {
          return interaction.reply({ content: 'This server already has 100 folders. Delete some first.', flags: EPHEMERAL });
        }
        store.createFolder(interaction.guildId, name, interaction.user.id);
        return interaction.reply({ content: `📁 Created **${escape(name)}**. Use \`/upload folder:${name}\` to add files to it.`, allowedMentions: { parse: [] } });
      }

      if (sub === 'list') {
        const folders = store.listFolders(interaction.guildId);
        if (!folders.length) {
          return interaction.reply({ content: 'No folders yet. Make one with `/folder create`, e.g. `/folder create name:BIO 101`.', flags: EPHEMERAL });
        }
        const embed = new EmbedBuilder().setColor(COLOR).setTitle('📁 Folders')
          .setDescription(folders.map((f) => `**${escape(f.name)}**: ${f.file_count} file${f.file_count === 1 ? '' : 's'}, ${formatBytes(f.total_size)}`).join('\n').slice(0, 4000));
        return interaction.reply({ embeds: [embed], flags: EPHEMERAL });
      }

      if (sub === 'delete') {
        if (!isAdmin(interaction)) {
          return interaction.reply({ content: 'Only server admins (Manage Server permission) can delete folders.', flags: EPHEMERAL });
        }
        const name = interaction.options.getString('name');
        const folder = store.findFolder(interaction.guildId, name.trim());
        if (!folder) return interaction.reply({ content: `There's no folder called **${escape(name)}**.`, flags: EPHEMERAL });
        store.deleteFolder(folder.id);
        return interaction.reply({ content: `Deleted the folder **${escape(folder.name)}**. Its files are still available, just not in a folder.`, flags: EPHEMERAL });
      }
    },

    async files(interaction) {
      const search = interaction.options.getString('search');
      const folderName = interaction.options.getString('folder');
      const uploader = interaction.options.getUser('uploader');

      let folderId = null;
      if (folderName) {
        const folder = store.findFolder(interaction.guildId, folderName.trim());
        if (!folder) return interaction.reply({ content: `There's no folder called **${escape(folderName)}**.`, flags: EPHEMERAL });
        folderId = folder.id;
      }

      const files = store.listFiles(interaction.guildId, { search, folderId, uploaderId: uploader?.id, limit: 15 });
      if (!files.length) {
        return interaction.reply({ content: 'No files found. Share one with `/upload`.', flags: EPHEMERAL });
      }
      const lines = files.map((f) => {
        const link = `${publicUrl}/f/${f.id}`;
        const name = link.startsWith('https://') ? `[${escape(truncate(f.name, 80))}](${link})` : `**${escape(truncate(f.name, 80))}** ${link}`;
        return `${name}\n-# ${formatBytes(f.size)} · ${f.folder_name ? escape(f.folder_name) + ' · ' : ''}<@${f.uploader_id}> · ${discordTimestamp(f.created_at)} · \`${f.id}\``;
      });
      const embed = new EmbedBuilder().setColor(COLOR)
        .setTitle(files.length === 15 ? 'Latest 15 matching files' : `${files.length} file${files.length === 1 ? '' : 's'}`)
        .setDescription(lines.join('\n').slice(0, 4000));
      return interaction.reply({ embeds: [embed], flags: EPHEMERAL, allowedMentions: { parse: [] } });
    },

    async delete(interaction) {
      const file = resolveFile(interaction, interaction.options.getString('file'));
      if (!file) return interaction.reply({ content: "I couldn't find that file. Try its ID from the download card.", flags: EPHEMERAL });
      if (file.uploader_id !== interaction.user.id && !isAdmin(interaction)) {
        return interaction.reply({ content: 'You can only delete files you shared. Server admins can delete any file.', flags: EPHEMERAL });
      }
      try {
        await storage.remove(file.storage_key);
      } catch (err) {
        console.error(`Could not delete ${file.storage_key} from storage:`, err);
        return interaction.reply({ content: "I couldn't reach the file storage to delete that file. Nothing was removed; please try again in a minute.", flags: EPHEMERAL });
      }
      store.deleteFile(file.id);
      return interaction.reply({ content: `🗑️ Deleted **${escape(file.name)}**. Its download link no longer works.`, flags: EPHEMERAL });
    },

    async report(interaction) {
      const file = resolveFile(interaction, interaction.options.getString('file'));
      if (!file) return interaction.reply({ content: "I couldn't find that file. Try its ID from the download card.", flags: EPHEMERAL });
      const reason = interaction.options.getString('reason');
      store.addReport(file.id, interaction.guildId, interaction.user.id, reason);

      const { report_channel_id: channelId } = store.getSettings(interaction.guildId);
      if (channelId) {
        try {
          const channel = await interaction.client.channels.fetch(channelId);
          await channel.send({
            content: [
              `🚩 **File reported** by <@${interaction.user.id}>`,
              `File: **${escape(file.name)}** (\`${file.id}\`), shared by <@${file.uploader_id}> in <#${file.channel_id}>`,
              `Reason: ${escape(reason)}`,
              `To remove it: \`/delete file:${file.id}\``,
            ].join('\n'),
            allowedMentions: { parse: [] },
          });
        } catch (err) {
          console.warn('Could not post report:', err.message);
        }
      }
      return interaction.reply({ content: "Thanks, the report was sent to this server's moderators.", flags: EPHEMERAL });
    },

    async settings(interaction) {
      if (!isAdmin(interaction)) {
        return interaction.reply({ content: 'Only server admins (Manage Server permission) can change settings.', flags: EPHEMERAL });
      }
      const sub = interaction.options.getSubcommand();
      if (sub === 'uploader-role') {
        const role = interaction.options.getRole('role');
        store.setUploaderRole(interaction.guildId, role?.id ?? null);
        return interaction.reply({ content: role ? `Only people with <@&${role.id}> (and admins) can upload now.` : 'Everyone can upload now.', flags: EPHEMERAL, allowedMentions: { parse: [] } });
      }
      if (sub === 'reports-channel') {
        const channel = interaction.options.getChannel('channel');
        store.setReportChannel(interaction.guildId, channel?.id ?? null);
        return interaction.reply({ content: channel ? `Reports will be posted in <#${channel.id}>.` : 'Reports channel turned off. Reports are still saved.', flags: EPHEMERAL });
      }
      const settings = store.getSettings(interaction.guildId);
      const usage = store.guildUsage(interaction.guildId);
      const embed = new EmbedBuilder().setColor(COLOR).setTitle('StudyMax settings').addFields(
        { name: 'Who can upload', value: settings.uploader_role_id ? `<@&${settings.uploader_role_id}> and admins` : 'Everyone' },
        { name: 'Reports channel', value: settings.report_channel_id ? `<#${settings.report_channel_id}>` : 'Not set (use `/settings reports-channel`)' },
        { name: 'Storage used', value: `${formatBytes(usage.bytes)} of ${formatBytes(limits.serverQuotaBytes)} (${usage.files} files)` },
        { name: 'Limits', value: `${formatBytes(limits.maxFileBytes)} per file · files are kept until someone deletes them` },
      );
      return interaction.reply({ embeds: [embed], flags: EPHEMERAL });
    },

    async help(interaction) {
      const embed = new EmbedBuilder().setColor(COLOR).setTitle('StudyMax: share big files with your class').setDescription([
        '`/upload` gives you a private link. Upload your file there and a download card appears in the channel.',
        '`/upload folder:BIO 101` files it under a class.',
        '`/folder create` · `/folder list` organize files by class or project.',
        '`/files` finds files by name, folder or uploader.',
        '`/delete` removes a file you shared. Files stay until you delete them.',
        '`/report` flags a file that breaks the rules.',
        '',
        '**Study tools** (PDF and text files):',
        '`/summarize` gives you the key points of a file.',
        '`/practice-test` makes a multiple-choice test with an answer key.',
        '`/quiz` quizzes you one question at a time and gives you a score.',
        '',
        `Free plan: up to ${formatBytes(limits.maxFileBytes)} per file. Please delete files you no longer need so there's room for everyone.`,
      ].join('\n'));
      return interaction.reply({ embeds: [embed], flags: EPHEMERAL });
    },
  };

  // Suggestions that appear while someone is typing an option.
  async function autocomplete(interaction) {
    const focused = interaction.options.getFocused(true);
    let choices = [];
    if (focused.name === 'folder' || (interaction.commandName === 'folder' && focused.name === 'name')) {
      choices = store.searchFolders(interaction.guildId, focused.value).map((f) => ({ name: f.name, value: f.name }));
    } else if (focused.name === 'file') {
      choices = store.searchFiles(interaction.guildId, focused.value)
        .map((f) => ({ name: truncate(`${f.name} (${f.id})`, 100), value: f.id }));
    }
    await interaction.respond(choices.slice(0, 25));
  }

  const study = createStudyHandlers({ store, storage, ai, studyLimits, resolveFile, fetchFn });
  Object.assign(handlers, study.handlers);

  return { handlers, autocomplete, onButton: study.onButton };
}

function truncate(text, max) {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

// Stops file and folder names from breaking Discord formatting.
function escape(text) {
  return String(text).replace(/([\\*_`~|>\[\]()#-])/g, '\\$1').replace(/@/g, '@\u200b');
}
