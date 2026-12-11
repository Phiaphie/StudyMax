// The study slash commands: /summarize, /practice-test and /quiz.
import {
  SlashCommandBuilder, InteractionContextType, MessageFlags, EmbedBuilder,
  ActionRowBuilder, ButtonBuilder, ButtonStyle, AttachmentBuilder,
} from 'discord.js';
import { AIError } from './ai.js';
import {
  readFileText, fitText, summaryPrompt, questionsPrompt, parseQuestions, StudyError,
} from './study.js';
import { newFileId } from './util.js';

const EPHEMERAL = MessageFlags.Ephemeral;
const COLOR = 0x57f287;
const LETTERS = ['A', 'B', 'C', 'D'];
const DAY = 24 * 60 * 60 * 1000;
// One AI request makes this many questions. Tests and quizzes pick from them,
// so the same file can be quizzed again and again without using more AI.
const QUESTION_POOL = 15;
const NO_MENTIONS = { parse: [] };

export function loadStudyLimits(env = process.env) {
  const n = (name, fallback) => {
    const v = Number(env[name]);
    return env[name] && Number.isFinite(v) && v > 0 ? v : fallback;
  };
  return {
    perUserPerDay: n('AI_REQUESTS_PER_USER_PER_DAY', 5),
    perDay: n('AI_REQUESTS_PER_DAY', 100),
    maxFileBytes: n('AI_MAX_FILE_MB', 20) * 1024 * 1024,
  };
}

const fileOption = (o) => o.setName('file').setDescription('File name or ID').setRequired(true).setAutocomplete(true);

export const studyCommandDefinitions = [
  new SlashCommandBuilder()
    .setName('summarize')
    .setDescription('Get a short summary of a shared PDF or text file')
    .addStringOption(fileOption)
    .addBooleanOption((o) => o.setName('share').setDescription('Post it in the channel for everyone (default: only you see it)')),

  new SlashCommandBuilder()
    .setName('practice-test')
    .setDescription('Make a multiple-choice practice test from a shared PDF or text file')
    .addStringOption(fileOption)
    .addIntegerOption((o) => o.setName('questions').setDescription('How many questions (default 10)').setMinValue(3).setMaxValue(QUESTION_POOL))
    .addBooleanOption((o) => o.setName('share').setDescription('Post it in the channel for everyone (default: only you see it)')),

  new SlashCommandBuilder()
    .setName('quiz')
    .setDescription('Quiz yourself on a shared PDF or text file, one question at a time')
    .addStringOption(fileOption)
    .addIntegerOption((o) => o.setName('questions').setDescription('How many questions (default 5)').setMinValue(3).setMaxValue(10)),
].map((c) => c.setContexts(InteractionContextType.Guild).toJSON());

export function createStudyHandlers({ store, storage, ai, studyLimits, resolveFile, fetchFn = fetch }) {
  const inFlight = new Map(); // same file + kind asked twice at once -> one AI request

  // Checks the daily limits. Returns an error message, or null if the request is allowed.
  function limitMessage(userId) {
    const since = Date.now() - DAY;
    if (store.countAIUsage(since, userId) >= studyLimits.perUserPerDay) {
      return `You've used your ${studyLimits.perUserPerDay} study requests for today. Try again tomorrow! (Files someone already studied don't count, so try one of those.)`;
    }
    if (store.countAIUsage(since) >= studyLimits.perDay) {
      return 'StudyMax has used its free study allowance for today. Please try again tomorrow.';
    }
    return null;
  }

  // Returns the saved result, or asks the AI (counting it toward the daily limits).
  async function getOrMake(interaction, file, kind, make) {
    const saved = store.getAIResult(file.id, kind);
    if (saved) return saved;
    const key = `${file.id}:${kind}`;
    if (inFlight.has(key)) return inFlight.get(key);

    const blocked = limitMessage(interaction.user.id);
    if (blocked) throw new StudyError(blocked);

    const job = (async () => {
      const text = await readFileText(file, storage, { maxBytes: studyLimits.maxFileBytes, fetchFn });
      store.addAIUsage(interaction.user.id, interaction.guildId);
      const result = await make(text);
      store.saveAIResult(file.id, kind, result);
      return result;
    })();
    inFlight.set(key, job);
    try {
      return await job;
    } finally {
      inFlight.delete(key);
    }
  }

  function makeSummary(text) {
    const { text: material, cut } = fitText(text, ai.maxInputChars);
    return ai.ask(summaryPrompt(material)).then((s) => JSON.stringify({ summary: s, cut }));
  }

  async function makeQuestions(text) {
    const { text: material, cut } = fitText(text, ai.maxInputChars);
    const questions = parseQuestions(await ai.ask(questionsPrompt(material, QUESTION_POOL), { json: true }), QUESTION_POOL);
    if (questions.length < 3) throw new AIError('bad-answer', 'The AI did not write usable questions.');
    return JSON.stringify({ questions, cut });
  }

  // Shared start for all three commands. Returns the file, or null after replying with why not.
  async function start(interaction, { isPublic }) {
    if (!ai.enabled) {
      await interaction.reply({ content: "Study tools aren't set up on this bot yet. The bot owner needs to add a free AI key (see the README).", flags: EPHEMERAL });
      return null;
    }
    const file = resolveFile(interaction, interaction.options.getString('file'));
    if (!file) {
      await interaction.reply({ content: "I couldn't find that file. Try its ID from the download card.", flags: EPHEMERAL });
      return null;
    }
    // Reading the file and asking the AI can take a while, so tell Discord we're working on it.
    await interaction.deferReply(isPublic ? {} : { flags: EPHEMERAL });
    return file;
  }

  async function explainError(interaction, err) {
    let message;
    if (err instanceof StudyError) message = err.message;
    else if (err instanceof AIError && err.kind === 'quota') message = 'The free AI is busy or out of requests right now. Please try again in a few minutes, or tomorrow.';
    else if (err instanceof AIError && err.kind === 'bad-answer') message = 'The AI gave an answer I could not use. Please try again.';
    else {
      console.error('Study tool error:', err);
      message = "Something went wrong while studying that file. Please try again later.";
    }
    await interaction.editReply({ content: `⚠️ ${message}`, embeds: [], components: [], allowedMentions: NO_MENTIONS });
  }

  const handlers = {
    async summarize(interaction) {
      const isPublic = interaction.options.getBoolean('share') ?? false;
      const file = await start(interaction, { isPublic });
      if (!file) return;
      try {
        const { summary, cut } = JSON.parse(await getOrMake(interaction, file, 'summary', makeSummary));
        const embed = new EmbedBuilder().setColor(COLOR)
          .setTitle(truncate(`📝 Summary: ${file.name}`, 256))
          .setDescription(truncate(summary, 4000))
          .setFooter({ text: footer(cut) });
        await interaction.editReply({ embeds: [embed], allowedMentions: NO_MENTIONS });
      } catch (err) {
        await explainError(interaction, err);
      }
    },

    async 'practice-test'(interaction) {
      const isPublic = interaction.options.getBoolean('share') ?? false;
      const count = interaction.options.getInteger('questions') ?? 10;
      const file = await start(interaction, { isPublic });
      if (!file) return;
      try {
        const { questions: pool, cut } = JSON.parse(await getOrMake(interaction, file, 'questions', makeQuestions));
        const questions = shuffle(pool).slice(0, count).map(shuffleChoices);
        const { embeds, attachment } = practiceTest(file.name, questions, cut);
        await interaction.editReply({ embeds, files: [attachment], allowedMentions: NO_MENTIONS });
      } catch (err) {
        await explainError(interaction, err);
      }
    },

    async quiz(interaction) {
      const count = interaction.options.getInteger('questions') ?? 5;
      const file = await start(interaction, { isPublic: false });
      if (!file) return;
      try {
        const { questions: pool } = JSON.parse(await getOrMake(interaction, file, 'questions', makeQuestions));
        const questions = shuffle(pool).slice(0, count).map(shuffleChoices);
        const quiz = { id: newFileId(10), userId: interaction.user.id, fileName: file.name, questions };
        store.createQuiz(quiz);
        await interaction.editReply({ ...quizQuestion(store.getQuiz(quiz.id)), allowedMentions: NO_MENTIONS });
      } catch (err) {
        await explainError(interaction, err);
      }
    },
  };

  // Someone clicked an answer button. Button ids look like quiz:<quizId>:<question number>:<choice>.
  async function onButton(interaction) {
    const [, quizId, pos, choice] = interaction.customId.split(':');
    const quiz = store.getQuiz(quizId);
    if (!quiz || quiz.user_id !== interaction.user.id) {
      return interaction.reply({ content: 'This quiz has ended. Start a new one with `/quiz`.', flags: EPHEMERAL });
    }
    const position = Number(pos);
    const question = quiz.questions[position];
    if (!question || !store.answerQuiz(quiz.id, position, Number(choice) === question.answer)) {
      return interaction.deferUpdate(); // an old or double click; nothing to do
    }
    const right = Number(choice) === question.answer;
    const feedback = right
      ? `✅ **Correct!** ${question.explanation}`
      : `❌ **Not quite.** The answer was **${LETTERS[question.answer]}. ${question.choices[question.answer]}**\n${question.explanation}`;
    const updated = store.getQuiz(quiz.id);
    return interaction.update({ ...quizQuestion(updated, feedback), allowedMentions: NO_MENTIONS });
  }

  return { handlers, onButton };
}

// ---------- What the messages look like ----------

function quizQuestion(quiz, feedback = null) {
  const total = quiz.questions.length;
  const embeds = [];
  if (feedback) embeds.push(new EmbedBuilder().setColor(0x99aab5).setDescription(truncate(feedback, 4000)));

  if (quiz.position >= total) {
    const pct = Math.round((quiz.score / total) * 100);
    const cheer = pct === 100 ? 'Perfect score! 🎉' : pct >= 70 ? 'Nice work! 💪' : 'Keep studying, you got this! 📚';
    embeds.push(new EmbedBuilder().setColor(COLOR)
      .setTitle(`🏁 Quiz finished: ${quiz.score} / ${total} (${pct}%)`)
      .setDescription(`${cheer}\nRun \`/quiz\` again for a new mix of questions.`)
      .setFooter({ text: truncate(quiz.file_name, 200) }));
    return { embeds, components: [] };
  }

  const q = quiz.questions[quiz.position];
  embeds.push(new EmbedBuilder().setColor(COLOR)
    .setTitle(`Question ${quiz.position + 1} of ${total}`)
    .setDescription(`**${q.question}**\n\n${q.choices.map((c, i) => `**${LETTERS[i]}.** ${c}`).join('\n')}`)
    .setFooter({ text: `Score: ${quiz.score} · ${truncate(quiz.file_name, 150)}` }));
  const row = new ActionRowBuilder().addComponents(q.choices.map((_, i) => new ButtonBuilder()
    .setCustomId(`quiz:${quiz.id}:${quiz.position}:${i}`)
    .setLabel(LETTERS[i])
    .setStyle(ButtonStyle.Primary)));
  return { embeds, components: [row] };
}

function practiceTest(fileName, questions, cut) {
  const blocks = questions.map((q, n) => `**${n + 1}. ${q.question}**\n${q.choices.map((c, i) => `${LETTERS[i]}. ${c}`).join('\n')}`);
  // Discord allows about 6,000 characters of embeds per message; the full test is in the attached file.
  let shown = '';
  let shownCount = 0;
  for (const block of blocks) {
    if (shown.length + block.length + 2 > 3800) break;
    shown += `${block}\n\n`;
    shownCount += 1;
  }
  if (shownCount < blocks.length) shown += `*…the rest is in the attached file.*`;

  const key = questions.map((q, n) => `${n + 1}. ||${LETTERS[q.answer]}||`).join('  ');
  const embeds = [
    new EmbedBuilder().setColor(COLOR).setTitle(truncate(`🧪 Practice test: ${fileName}`, 256)).setDescription(shown.trim()),
    new EmbedBuilder().setColor(0x99aab5).setTitle('Answer key (click to reveal)').setDescription(truncate(key, 1500))
      .setFooter({ text: footer(cut) }),
  ];

  const lines = [`Practice test: ${fileName}`, '', ...questions.flatMap((q, n) => [
    `${n + 1}. ${q.question}`, ...q.choices.map((c, i) => `   ${LETTERS[i]}. ${c}`), '',
  ]), '----- Answer key -----', '', ...questions.map((q, n) => `${n + 1}. ${LETTERS[q.answer]}. ${q.explanation}`)];
  const attachment = new AttachmentBuilder(Buffer.from(lines.join('\n'), 'utf8'), { name: 'practice-test.txt' });
  return { embeds, attachment };
}

function footer(cut) {
  return (cut ? 'This file is long, so only the first part was used. · ' : '')
    + 'Made by AI from this file. It can make mistakes, so check with your notes.';
}

function shuffle(list) {
  const copy = [...list];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

// Moves the right answer to a random letter so it isn't always "A".
function shuffleChoices(q) {
  const order = shuffle([0, 1, 2, 3]);
  return { ...q, choices: order.map((i) => q.choices[i]), answer: order.indexOf(q.answer) };
}

function truncate(text, max) {
  const s = String(text);
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}
