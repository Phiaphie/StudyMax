// Slash commands: what they look like in Discord, and what they do.
import {
  SlashCommandBuilder, PermissionFlagsBits, InteractionContextType, MessageFlags, ChannelType,
  EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
} from 'discord.js';
import {
  newToken, newFileId, formatBytes, discordTimestamp, storageFullMessage, serverFullMessage, checkUpload, cleanFileName,
} from './util.js';
import { mergeToPdf, convertFile, contentTypeFor, ToolError } from './convert.js';
import { studyCommandDefinitions, createStudyHandlers, loadStudyLimits } from './study-commands.js';

const EPHEMERAL = MessageFlags.Ephemeral; // only the person who ran the command sees the reply
const COLOR = 0x5865f2;
const MAX_FOLDER_NAME = 50;
const MERGE_SHARED_SLOTS = 5;
const MERGE_ATTACH_SLOTS = 3;
const MAX_TOOL_JOBS_AT_ONCE = 2; // merging and converting use a lot of memory, so only a couple run at a time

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

  (() => {
    const merge = new SlashCommandBuilder()
      .setName('merge')
      .setDescription('Join PDFs, pictures or Word/PowerPoint files into one PDF');
    for (let n = 1; n <= MERGE_SHARED_SLOTS; n += 1) {
      merge.addStringOption((o) => o.setName(`file${n}`).setDescription(`${ordinal(n)} file already shared here (name or ID)`).setAutocomplete(true));
    }
    for (let n = 1; n <= MERGE_ATTACH_SLOTS; n += 1) {
      merge.addAttachmentOption((o) => o.setName(`attach${n}`).setDescription(`Or attach a file from your device (goes after the shared files)`));
    }
    return merge
      .addStringOption((o) => o.setName('name').setDescription('Name for the new PDF').setMaxLength(100))
      .addStringOption((o) => o.setName('folder').setDescription('Put the new PDF in this folder').setAutocomplete(true));
  })(),

  new SlashCommandBuilder()
    .setName('convert')
    .setDescription('Turn a file into a PDF or pictures (Word, PowerPoint, PDF, JPG, PNG…)')
    .addStringOption((o) => o.setName('to').setDescription('What to turn it into').setRequired(true).addChoices(
      { name: 'PDF', value: 'pdf' },
      { name: 'PNG picture(s)', value: 'png' },
      { name: 'JPG picture(s)', value: 'jpg' },
      { name: 'WebP picture(s)', value: 'webp' },
    ))
    .addStringOption((o) => o.setName('file').setDescription('A file already shared here (name or ID)').setAutocomplete(true))
    .addAttachmentOption((o) => o.setName('attach').setDescription('Or attach a file from your device'))
    .addStringOption((o) => o.setName('folder').setDescription('Put the new file in this folder').setAutocomplete(true)),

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

  // ---------- /merge and /convert ----------

  let jobsRunning = 0;
  const toolUses = new Map(); // user id -> times they used a tool in the last hour

  function toolLimitReached(userId) {
    const hourAgo = Date.now() - 60 * 60 * 1000;
    const recent = (toolUses.get(userId) ?? []).filter((t) => t > hourAgo);
    toolUses.set(userId, recent);
    return recent.length >= limits.toolsPerUserPerHour;
  }

  // Shared by /merge and /convert: checks, downloads the files, runs `work`, saves the result
  // as a new file and posts its download card in the channel.
  async function runTool(interaction, picks, work) {
    if (!canUpload(interaction)) {
      return interaction.reply({ content: "An admin has limited new files in this server to a certain role, and you don't have it.", flags: EPHEMERAL });
    }
    if (toolLimitReached(interaction.user.id)) {
      return interaction.reply({ content: `You've used /merge and /convert ${limits.toolsPerUserPerHour} times in the last hour. Please wait a bit and try again.`, flags: EPHEMERAL });
    }

    // Find the shared files first, so mistakes get an instant answer.
    const sources = [];
    let total = 0;
    for (const pick of picks) {
      if (pick.shared) {
        const file = resolveFile(interaction, pick.shared);
        if (!file) {
          return interaction.reply({ content: `I couldn't find **${escape(pick.shared)}**. Pick it from the list, or use its ID from the download card.`, flags: EPHEMERAL });
        }
        sources.push({ file });
        total += file.size;
      } else {
        sources.push({ attachment: pick.attachment });
        total += pick.attachment.size;
      }
    }
    if (total > limits.toolsMaxBytes) {
      return interaction.reply({ content: `Those files add up to ${formatBytes(total)}. /merge and /convert can handle up to ${formatBytes(limits.toolsMaxBytes)} at a time.`, flags: EPHEMERAL });
    }

    // The new file goes in the folder they picked, or else the folder of the first shared file.
    let folderId = sources.find((s) => s.file?.folder_id)?.file.folder_id ?? null;
    const folderName = interaction.options.getString('folder');
    if (folderName) {
      const folder = store.findFolder(interaction.guildId, folderName.trim());
      if (!folder) return interaction.reply({ content: `There's no folder called **${escape(folderName)}**. Make it first with \`/folder create\`.`, flags: EPHEMERAL });
      folderId = folder.id;
    }

    if (jobsRunning >= MAX_TOOL_JOBS_AT_ONCE) {
      return interaction.reply({ content: "I'm busy with other files right now. Please try again in a minute.", flags: EPHEMERAL });
    }

    jobsRunning += 1;
    toolUses.get(interaction.user.id).push(Date.now());
    try {
      // Discord wants an answer within 3 seconds, so say "thinking…" while we work.
      await interaction.deferReply({ flags: EPHEMERAL });
      const inputs = [];
      for (const source of sources) {
        inputs.push(source.file
          ? { name: source.file.name, bytes: await storage.getBytes(source.file.storage_key) }
          : { name: cleanFileName(source.attachment.name), bytes: await downloadAttachment(source.attachment) });
      }

      const result = await work(inputs);
      const usage = { serverBytes: store.guildUsage(interaction.guildId).bytes, totalBytes: store.totalUsage().bytes };
      const problem = checkUpload({ name: result.name, size: result.bytes.length }, limits, usage);
      if (problem) return interaction.editReply({ content: `The new file couldn't be saved. ${problem}` });

      const id = newFileId();
      const storageKey = `files/${interaction.guildId}/${id}`;
      const contentType = contentTypeFor(result.ext);
      await storage.putBytes(storageKey, result.bytes, contentType);
      store.addFile({
        id,
        guildId: interaction.guildId,
        channelId: interaction.channelId,
        uploaderId: interaction.user.id,
        folderId,
        name: result.name,
        size: result.bytes.length,
        contentType,
        storageKey,
        createdAt: Date.now(),
      });

      await interaction.editReply({ content: `✅ ${result.note} The download card is below.` });
      return interaction.followUp(downloadCard(store.getFile(id), publicUrl));
    } catch (err) {
      const message = err instanceof ToolError
        ? err.message
        : 'Something went wrong while working on your files. Please try again.';
      if (!(err instanceof ToolError)) console.error(`Error in /${interaction.commandName}:`, err);
      return interaction.editReply({ content: message }).catch(() => {});
    } finally {
      jobsRunning -= 1;
    }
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

    async merge(interaction) {
      const picks = [];
      for (let n = 1; n <= MERGE_SHARED_SLOTS; n += 1) {
        const value = interaction.options.getString(`file${n}`);
        if (value) picks.push({ shared: value });
      }
      for (let n = 1; n <= MERGE_ATTACH_SLOTS; n += 1) {
        const attachment = interaction.options.getAttachment(`attach${n}`);
        if (attachment) picks.push({ attachment });
      }
      if (picks.length < 2) {
        return interaction.reply({ content: 'Pick at least 2 files to merge: shared files with `file1`, `file2`… or attach them with `attach1`, `attach2`…', flags: EPHEMERAL });
      }
      return runTool(interaction, picks, async (inputs) => {
        const bytes = await mergeToPdf(inputs);
        const wanted = interaction.options.getString('name')?.trim();
        const name = wanted ? withExtension(cleanFileName(wanted), 'pdf') : `${baseName(inputs[0].name)}-merged.pdf`;
        return { bytes, name, ext: 'pdf', note: `Merged ${inputs.length} files into one PDF.` };
      });
    },

    async convert(interaction) {
      const shared = interaction.options.getString('file');
      const attachment = interaction.options.getAttachment('attach');
      if (Boolean(shared) === Boolean(attachment)) {
        return interaction.reply({ content: 'Pick one file: a shared one with `file:`, or attach one with `attach:`.', flags: EPHEMERAL });
      }
      const to = interaction.options.getString('to');
      return runTool(interaction, [shared ? { shared } : { attachment }], async ([input]) => {
        const { bytes, ext } = await convertFile(input, to);
        const pages = ext === 'zip';
        return {
          bytes,
          ext,
          name: pages ? `${baseName(input.name)}-pages.zip` : `${baseName(input.name)}.${ext}`,
          note: pages ? `Converted every page to ${to.toUpperCase()}. They're in a zip file.` : `Converted to ${to.toUpperCase()}.`,
        };
      });
    },

    async help(interaction) {
      const embed = new EmbedBuilder().setColor(COLOR).setTitle('StudyMax: share big files with your class').setDescription([
        '`/upload` gives you a private link. Upload your file there and a download card appears in the channel.',
        '`/upload folder:BIO 101` files it under a class.',
        '`/folder create` · `/folder list` organize files by class or project.',
        '`/files` finds files by name, folder or uploader.',
        '`/delete` removes a file you shared. Files stay until you delete them.',
        '`/report` flags a file that breaks the rules.',
        '`/merge` joins PDFs, pictures or Word files into one PDF.',
        '`/convert` turns Word, PowerPoint or pictures into PDF, or a PDF into pictures.',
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
    } else if (/^file\d?$/.test(focused.name)) {
      choices = store.searchFiles(interaction.guildId, focused.value)
        .map((f) => ({ name: truncate(`${f.name} (${f.id})`, 100), value: f.id }));
    }
    await interaction.respond(choices.slice(0, 25));
  }

  const study = createStudyHandlers({ store, storage, ai, studyLimits, resolveFile, fetchFn });
  Object.assign(handlers, study.handlers);

  return { handlers, autocomplete, onButton: study.onButton };
}

async function downloadAttachment(attachment) {
  const res = await fetch(attachment.url);
  if (!res.ok) throw new ToolError(`I couldn't download **${escape(attachment.name)}** from Discord. Please try again.`);
  return Buffer.from(await res.arrayBuffer());
}

function baseName(name) {
  return name.replace(/\.[^.]+$/, '') || 'file';
}

function withExtension(name, ext) {
  return name.toLowerCase().endsWith(`.${ext}`) ? name : `${name}.${ext}`;
}

function ordinal(n) {
  return ['First', 'Second', 'Third', 'Fourth', 'Fifth'][n - 1] ?? `File ${n}:`;
}

function truncate(text, max) {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

// Stops file and folder names from breaking Discord formatting.
function escape(text) {
  return String(text).replace(/([\\*_`~|>\[\]()#-])/g, '\\$1').replace(/@/g, '@\u200b');
}
