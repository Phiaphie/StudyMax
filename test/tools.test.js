import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import sharp from 'sharp';
import { unzipSync } from 'fflate';
import { PermissionsBitField } from 'discord.js';
import { createHandlers } from '../src/commands.js';
import { mergeToPdf, convertFile, findLibreOffice, ToolError } from '../src/convert.js';
import { setup } from './helpers.js';

// ---------- sample files ----------

async function samplePdf(pages) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let n = 1; n <= pages; n++) doc.addPage([300, 400]).drawText(`Page ${n}`, { x: 40, y: 300, size: 24, font });
  return Buffer.from(await doc.save());
}

const samplePng = () => sharp({ create: { width: 40, height: 30, channels: 4, background: '#3366ff80' } }).png().toBuffer();
const pageCount = async (bytes) => (await PDFDocument.load(bytes)).getPageCount();

// ---------- the converter on its own ----------

test('merges PDFs and pictures into one PDF, in order', async () => {
  const out = await mergeToPdf([
    { name: 'a.pdf', bytes: await samplePdf(2) },
    { name: 'photo.png', bytes: await samplePng() },
    { name: 'b.pdf', bytes: await samplePdf(3) },
  ], { office: null });
  assert.equal(await pageCount(out), 6);
});

test('converts pictures to PDF and to other picture types', async () => {
  const png = await samplePng();
  const pdf = await convertFile({ name: 'photo.png', bytes: png }, 'pdf', { office: null });
  assert.equal(pdf.ext, 'pdf');
  assert.equal(await pageCount(pdf.bytes), 1);

  const jpg = await convertFile({ name: 'photo.png', bytes: png }, 'jpg', { office: null });
  assert.equal(jpg.ext, 'jpg');
  assert.equal((await sharp(jpg.bytes).metadata()).format, 'jpeg');
});

test('turns a one-page PDF into a picture, and a longer one into a zip of pictures', async () => {
  const one = await convertFile({ name: 'one.pdf', bytes: await samplePdf(1) }, 'png', { office: null });
  assert.equal(one.ext, 'png');
  assert.equal((await sharp(one.bytes).metadata()).format, 'png');

  const many = await convertFile({ name: 'three.pdf', bytes: await samplePdf(3) }, 'jpg', { office: null });
  assert.equal(many.ext, 'zip');
  assert.deepEqual(Object.keys(unzipSync(many.bytes)), ['page-1.jpg', 'page-2.jpg', 'page-3.jpg']);
});

test('explains problems in plain words', async () => {
  await assert.rejects(convertFile({ name: 'a.pdf', bytes: await samplePdf(1) }, 'pdf', { office: null }), /already a PDF/);
  await assert.rejects(convertFile({ name: 'x.bin', bytes: Buffer.from('hello') }, 'pdf', { office: null }), ToolError);
  await assert.rejects(convertFile({ name: 'essay.docx', bytes: Buffer.from('PK') }, 'pdf', { office: null }), /LibreOffice isn't installed/);
});

test('converts Word files to PDF when LibreOffice is installed', { timeout: 120_000 }, async (t) => {
  const office = await findLibreOffice();
  if (!office) return t.skip('LibreOffice is not installed on this computer');
  const out = await convertFile({ name: 'notes.txt', bytes: Buffer.from('Hello from StudyMax') }, 'pdf', { office });
  assert.equal(await pageCount(out.bytes), 1);
});

// ---------- the /merge and /convert commands ----------

function fakeInteraction({ command, options = {}, userId = 'u1' }) {
  const replies = [];
  const followUps = [];
  return {
    replies, followUps,
    commandName: command,
    guildId: 'g1',
    channelId: 'c1',
    user: { id: userId },
    member: { roles: [] },
    memberPermissions: new PermissionsBitField(0n),
    options: {
      getString: (n) => options[n] ?? null,
      getAttachment: (n) => options[n] ?? null,
    },
    reply: async (r) => { replies.push(r); },
    deferReply: async () => { replies.push({ deferred: true }); },
    editReply: async (r) => { replies.push(r); },
    followUp: async (r) => { followUps.push(r); },
  };
}

function make() {
  const ctx = setup({ MAX_FILE_MB: '10', SERVER_QUOTA_MB: '30' });
  const h = { ...ctx, ...createHandlers({ ...ctx, publicUrl: 'https://studymax.example' }) };
  h.share = async (id, name, bytes, folderId = null) => {
    await ctx.storage.putBytes(`files/g1/${id}`, bytes, 'application/pdf');
    ctx.store.addFile({ id, guildId: 'g1', channelId: 'c1', uploaderId: 'u1', folderId, name, size: bytes.length,
      storageKey: `files/g1/${id}`, createdAt: Date.now(), expiresAt: Date.now() + 1e7 });
  };
  return h;
}

const attachment = (name, bytes) => ({ name, size: bytes.length, url: `data:application/octet-stream;base64,${bytes.toString('base64')}` });

test('/merge joins shared files and attachments and posts a download card', async () => {
  const h = make();
  const folderId = h.store.createFolder('g1', 'BIO 101', 'u1');
  await h.share('aaaa1111', 'Lecture 1.pdf', await samplePdf(2), folderId);
  const i = fakeInteraction({ command: 'merge', options: {
    file1: 'aaaa1111',
    attach1: attachment('diagram.png', await samplePng()),
    name: 'Unit 1 notes',
  } });
  await h.handlers.merge(i);

  assert.match(i.replies.at(-1).content, /Merged 2 files/);
  const card = i.followUps[0].embeds[0].data;
  assert.match(card.title, /Unit 1 notes\.pdf/);
  const [file] = h.store.listFiles('g1', { search: 'Unit 1' });
  assert.equal(file.folder_name, 'BIO 101', 'goes in the same folder as the first file');
  assert.equal(file.content_type, 'application/pdf');
  assert.equal(await pageCount(h.storage.contents.get(file.storage_key).bytes), 3);
});

test('/merge needs two files and refuses unknown ones', async () => {
  const h = make();
  const one = fakeInteraction({ command: 'merge', options: { file1: 'x' } });
  await h.handlers.merge(one);
  assert.match(one.replies[0].content, /at least 2/);

  const missing = fakeInteraction({ command: 'merge', options: { file1: 'nope', file2: 'nada' } });
  await h.handlers.merge(missing);
  assert.match(missing.replies[0].content, /couldn't find/);
});

test('/convert makes a new file and explains when it can\'t', async () => {
  const h = make();
  await h.share('bbbb2222', 'Slides.pdf', await samplePdf(2));
  const i = fakeInteraction({ command: 'convert', options: { file: 'bbbb2222', to: 'png' } });
  await h.handlers.convert(i);
  assert.match(i.followUps[0].embeds[0].data.title, /Slides-pages\.zip/);

  const same = fakeInteraction({ command: 'convert', options: { file: 'bbbb2222', to: 'pdf' } });
  await h.handlers.convert(same);
  assert.match(same.replies.at(-1).content, /already a PDF/);
  assert.equal(same.followUps.length, 0);

  const both = fakeInteraction({ command: 'convert', options: { to: 'pdf' } });
  await h.handlers.convert(both);
  assert.match(both.replies[0].content, /Pick one file/);
});

test('/merge and /convert refuse files that are too big to work on', async () => {
  const h = make();
  const big = { name: 'huge.pdf', size: 60 * 1024 * 1024, url: 'data:,' };
  const i = fakeInteraction({ command: 'convert', options: { attach: big, to: 'png' } });
  await h.handlers.convert(i);
  assert.match(i.replies[0].content, /up to 50 MB/);
});
