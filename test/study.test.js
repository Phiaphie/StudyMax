import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PermissionsBitField } from 'discord.js';
import { createHandlers } from '../src/commands.js';
import { createAI, loadAIConfig } from '../src/ai.js';
import { loadStudyLimits } from '../src/study-commands.js';
import { readFileText, parseQuestions, studyFormat } from '../src/study.js';
import { setup } from './helpers.js';

const NOTES = 'Photosynthesis turns light energy into chemical energy. '.repeat(10)
  + 'Chlorophyll is the green pigment in chloroplasts that absorbs light. '.repeat(5);

// A tiny but real PDF with one line of text per page.
function makePdf(lines) {
  const objects = [];
  const pageIds = lines.map((_, i) => 4 + i * 2);
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${lines.length} >>`;
  objects[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
  lines.forEach((line, i) => {
    const stream = `BT /F1 10 Tf 20 700 Td (${line}) Tj ET`;
    objects[4 + i * 2] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`;
    objects[5 + i * 2] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  });
  let out = '%PDF-1.4\n';
  const offsets = [];
  for (let id = 1; id < objects.length; id += 1) {
    offsets[id] = out.length;
    out += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xref = out.length;
  out += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id += 1) out += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

const QUESTIONS = Array.from({ length: 15 }, (_, n) => ({
  question: `Question ${n + 1} about photosynthesis?`,
  choices: ['Right', 'Wrong 1', 'Wrong 2', 'Wrong 3'],
  answer: 0,
  explanation: 'Because the notes say so.',
}));

// Pretends to be Gemini, and serves the "uploaded" files from storage.
function fakeFetch({ files, aiCalls, aiStatus = 200 }) {
  return async (url, init) => {
    if (String(url).startsWith('https://fake-r2.test/')) {
      const key = decodeURIComponent(new URL(url).pathname.slice(1));
      return new Response(files.get(key));
    }
    aiCalls.push(JSON.parse(init.body));
    if (aiStatus !== 200) return new Response('{"error":"quota"}', { status: aiStatus });
    const json = JSON.parse(init.body).generationConfig.responseMimeType === 'application/json';
    const text = json ? JSON.stringify({ questions: QUESTIONS }) : '**Overview** Plants make food from light.';
    return Response.json({ candidates: [{ content: { parts: [{ text }] } }] });
  };
}

function fakeInteraction({ command, options = {}, userId = 'u1' }) {
  const i = {
    replies: [], edits: [], updates: [], deferred: false,
    commandName: command, guildId: 'g1', channelId: 'c1',
    user: { id: userId }, member: { roles: [] },
    memberPermissions: new PermissionsBitField(0n),
    options: {
      getString: (n) => options[n] ?? null,
      getBoolean: (n) => options[n] ?? null,
      getInteger: (n) => options[n] ?? null,
    },
    reply: async (r) => { i.replies.push(r); },
    deferReply: async (r) => { i.deferred = r; },
    editReply: async (r) => { i.edits.push(r); },
    update: async (r) => { i.updates.push(r); },
    deferUpdate: async () => { i.updates.push('noop'); },
  };
  return i;
}

function make({ aiStatus, env = {} } = {}) {
  const ctx = setup();
  const files = new Map();
  const aiCalls = [];
  const fetchFn = fakeFetch({ files, aiCalls, aiStatus });
  const ai = createAI(loadAIConfig({ AI_PROVIDER: 'gemini', AI_API_KEY: 'test-key' }), { fetchFn });
  const studyLimits = loadStudyLimits({ AI_REQUESTS_PER_USER_PER_DAY: '2', ...env });
  const h = createHandlers({ ...ctx, publicUrl: 'https://studymax.example', ai, studyLimits, fetchFn });

  function addFile(id, name, bytes) {
    files.set(`k/${id}`, bytes);
    ctx.store.addFile({
      id, guildId: 'g1', channelId: 'c1', uploaderId: 'u1', name, size: bytes.length,
      storageKey: `k/${id}`, createdAt: Date.now(), expiresAt: Date.now() + 1e9,
    });
  }
  return { ...ctx, ...h, files, aiCalls, addFile };
}

test('reads text out of a PDF', async () => {
  const h = make();
  h.addFile('pdf1', 'notes.pdf', makePdf(['Photosynthesis turns light energy into chemical energy. '.repeat(3), 'Chlorophyll is the green pigment that absorbs light. '.repeat(3)]));
  const text = await readFileText(h.store.getFile('pdf1'), h.storage, { maxBytes: 1e6, fetchFn: fakeFetch({ files: h.files, aiCalls: [] }) });
  assert.match(text, /Photosynthesis turns light/);
  assert.match(text, /Chlorophyll/);
});

test('only PDFs and text files are supported', () => {
  assert.equal(studyFormat('a.PDF'), 'pdf');
  assert.equal(studyFormat('notes.md'), 'text');
  assert.equal(studyFormat('slides.pptx'), null);
});

test('/summarize answers privately and saves the result so asking again is free', async () => {
  const h = make();
  h.addFile('txt1', 'notes.txt', Buffer.from(NOTES));
  const first = fakeInteraction({ command: 'summarize', options: { file: 'txt1' } });
  await h.handlers.summarize(first);
  assert.ok(first.deferred.flags, 'private by default');
  assert.match(first.edits[0].embeds[0].data.description, /Plants make food/);
  assert.match(h.aiCalls[0].contents[0].parts[0].text, /Photosynthesis/);

  const again = fakeInteraction({ command: 'summarize', options: { file: 'txt1', share: true } });
  await h.handlers.summarize(again);
  assert.deepEqual(again.deferred, {}, 'share posts for everyone');
  assert.equal(h.aiCalls.length, 1, 'second time uses the saved summary');
  assert.equal(h.store.countAIUsage(0, 'u1'), 1);
});

test('unsupported files get a clear message and use no AI', async () => {
  const h = make();
  h.addFile('ppt1', 'slides.pptx', Buffer.from('x'));
  const i = fakeInteraction({ command: 'summarize', options: { file: 'ppt1' } });
  await h.handlers.summarize(i);
  assert.match(i.edits[0].content, /only study \*\*PDF\*\*/);
  assert.equal(h.aiCalls.length, 0);
  assert.equal(h.store.countAIUsage(0), 0);
});

test('/practice-test makes questions, an answer key and a file', async () => {
  const h = make();
  h.addFile('txt1', 'notes.txt', Buffer.from(NOTES));
  const i = fakeInteraction({ command: 'practice-test', options: { file: 'txt1', questions: 4 } });
  await h.handlers['practice-test'](i);
  const [test, key] = i.edits[0].embeds;
  assert.equal((test.data.description.match(/\*\*\d+\./g) ?? []).length, 4);
  assert.match(key.data.description, /1\. \|\|[ABCD]\|\|/);
  assert.equal(i.edits[0].files.length, 1);
});

test('/quiz asks one question at a time and keeps score', async () => {
  const h = make();
  h.addFile('txt1', 'notes.txt', Buffer.from(NOTES));
  const i = fakeInteraction({ command: 'quiz', options: { file: 'txt1', questions: 3 } });
  await h.handlers.quiz(i);
  let message = i.edits[0];
  for (let n = 0; n < 3; n += 1) {
    const buttons = message.components[0].components.map((b) => b.data);
    assert.equal(buttons.length, 4);
    // Pick the button whose choice text is "Right" on the first two questions, wrong on the last.
    const desc = message.embeds.at(-1).data.description;
    const rightLetter = /\*\*([ABCD])\.\*\* Right/.exec(desc)[1];
    const want = n < 2 ? rightLetter : ['A', 'B', 'C', 'D'].find((l) => l !== rightLetter);
    const button = buttons.find((b) => b.label === want);
    const click = fakeInteraction({});
    click.customId = button.custom_id;
    await h.onButton(click);
    message = click.updates[0];

    // Clicking the same old button again changes nothing.
    const doubleClick = fakeInteraction({});
    doubleClick.customId = button.custom_id;
    await h.onButton(doubleClick);
    assert.equal(doubleClick.updates[0], 'noop');
  }
  assert.match(message.embeds[0].data.description, /Not quite/);
  assert.match(message.embeds.at(-1).data.title, /2 \/ 3/);
  assert.deepEqual(message.components, []);
});

test("someone else can't answer your quiz", async () => {
  const h = make();
  h.addFile('txt1', 'notes.txt', Buffer.from(NOTES));
  const i = fakeInteraction({ command: 'quiz', options: { file: 'txt1' } });
  await h.handlers.quiz(i);
  const click = fakeInteraction({ userId: 'u2' });
  click.customId = i.edits[0].components[0].components[0].data.custom_id;
  await h.onButton(click);
  assert.match(click.replies[0].content, /ended/);
});

test('daily limits stop new AI requests', async () => {
  const h = make();
  for (const id of ['a', 'b', 'c']) h.addFile(id, `${id}.txt`, Buffer.from(NOTES));
  for (const id of ['a', 'b']) await h.handlers.summarize(fakeInteraction({ command: 'summarize', options: { file: id } }));
  const third = fakeInteraction({ command: 'summarize', options: { file: 'c' } });
  await h.handlers.summarize(third);
  assert.match(third.edits[0].content, /used your 2 study requests/);
  assert.equal(h.aiCalls.length, 2);

  // Already-studied files still work.
  const old = fakeInteraction({ command: 'summarize', options: { file: 'a' } });
  await h.handlers.summarize(old);
  assert.ok(old.edits[0].embeds);
});

test('the whole-bot daily limit applies to everyone', async () => {
  const h = make({ env: { AI_REQUESTS_PER_DAY: '1' } });
  for (const id of ['a', 'b']) h.addFile(id, `${id}.txt`, Buffer.from(NOTES));
  await h.handlers.summarize(fakeInteraction({ command: 'summarize', options: { file: 'a' }, userId: 'u1' }));
  const other = fakeInteraction({ command: 'summarize', options: { file: 'b' }, userId: 'u2' });
  await h.handlers.summarize(other);
  assert.match(other.edits[0].content, /free study allowance for today/);
});

test('when the free AI says "too many requests", people get a friendly message', async () => {
  const h = make({ aiStatus: 429 });
  h.addFile('txt1', 'notes.txt', Buffer.from(NOTES));
  const i = fakeInteraction({ command: 'summarize', options: { file: 'txt1' } });
  await h.handlers.summarize(i);
  assert.match(i.edits[0].content, /free AI is busy or out of requests/);
  assert.equal(h.aiCalls.length, 1, 'no automatic retries');
});

test('study tools explain themselves when no AI key is set', async () => {
  const ctx = setup();
  const h = createHandlers({ ...ctx, publicUrl: 'https://x.example', ai: createAI(loadAIConfig({})) });
  const i = fakeInteraction({ command: 'quiz', options: { file: 'x' } });
  await h.handlers.quiz(i);
  assert.match(i.replies[0].content, /aren't set up/);
});

test('AI settings: provider must be known and needs a key', () => {
  assert.equal(loadAIConfig({}).provider, 'none');
  assert.equal(loadAIConfig({ AI_API_KEY: 'k' }).provider, 'gemini');
  assert.equal(loadAIConfig({ AI_PROVIDER: 'groq', AI_API_KEY: 'k' }).maxInputChars, 18_000);
  assert.equal(loadAIConfig({ AI_PROVIDER: 'gemini', AI_API_KEY: '' }).provider, 'none', 'no key: study tools off');
  assert.throws(() => loadAIConfig({ AI_PROVIDER: 'paid-thing', AI_API_KEY: 'k' }), /must be one of/);
});

test('broken questions from the AI are dropped', () => {
  const raw = '```json\n' + JSON.stringify({ questions: [
    QUESTIONS[0],
    { question: 'no choices', choices: [], answer: 0 },
    { ...QUESTIONS[1], answer: 7 },
  ] }) + '\n```';
  assert.equal(parseQuestions(raw, 10).length, 1);
  assert.deepEqual(parseQuestions('not json', 10), []);
});
