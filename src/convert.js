// File tools: merge files into one PDF, and convert between formats.
// Everything runs on the bot's own computer with free, open-source libraries:
//   pdf-lib      joins PDFs and turns pictures into PDF pages
//   sharp        reads and writes pictures (JPG, PNG, WebP, GIF, AVIF, TIFF)
//   pdfjs-dist   draws PDF pages as pictures (the same code Firefox uses to show PDFs)
//   LibreOffice  turns Word, PowerPoint and Excel files into PDF (optional, installed separately)
import { PDFDocument } from 'pdf-lib';
import sharp from 'sharp';
import { zipSync } from 'fflate';
import { execFile } from 'node:child_process';
import { mkdtemp, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { createRequire } from 'node:module';
import { extensionOf } from './util.js';

export const OFFICE_EXTENSIONS = ['doc', 'docx', 'odt', 'rtf', 'txt', 'ppt', 'pptx', 'odp', 'xls', 'xlsx', 'ods', 'csv'];
export const IMAGE_TARGETS = ['png', 'jpg', 'webp'];
export const MAX_PAGES_TO_IMAGES = 50;
const MAX_IMAGE_PIXELS = 50_000_000; // stops huge "decompression bomb" pictures

// A problem the person can fix (wrong file type, locked PDF…). The message is shown to them.
export class ToolError extends Error {}

const CONTENT_TYPES = {
  pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', zip: 'application/zip',
};
export const contentTypeFor = (ext) => CONTENT_TYPES[ext] ?? 'application/octet-stream';

// What kind of file is this? 'pdf', 'image', 'office' or null.
export async function detectKind(name, bytes) {
  if (bytes.subarray(0, 1024).includes('%PDF-')) return 'pdf';
  if (OFFICE_EXTENSIONS.includes(extensionOf(name))) return 'office';
  try {
    const meta = await sharp(bytes, { limitInputPixels: MAX_IMAGE_PIXELS }).metadata();
    if (meta.format && meta.format !== 'svg') return 'image';
  } catch { /* not a picture */ }
  return null;
}

const UNSUPPORTED = 'StudyMax can work with PDFs, pictures (JPG, PNG, WebP, GIF…) and Word, PowerPoint or Excel files.';

// Joins files into one PDF, in order. PDFs keep their pages, each picture becomes a page,
// and Office files are turned into PDF first.
export async function mergeToPdf(inputs, { office } = {}) {
  const out = await PDFDocument.create();
  for (const input of inputs) {
    const kind = await detectKind(input.name, input.bytes);
    if (kind === 'pdf') {
      await addPdfPages(out, input);
    } else if (kind === 'image') {
      await addImagePage(out, input.bytes);
    } else if (kind === 'office') {
      await addPdfPages(out, { name: input.name, bytes: await officeToPdf(input, office) });
    } else {
      throw new ToolError(`**${input.name}** isn't a file type I can merge. ${UNSUPPORTED}`);
    }
  }
  return Buffer.from(await out.save());
}

// Converts one file. `to` is 'pdf', 'png', 'jpg' or 'webp'.
// Returns { bytes, ext } where ext is the new file's extension ('zip' for many pages).
export async function convertFile(input, to, { office } = {}) {
  const kind = await detectKind(input.name, input.bytes);
  if (!kind) throw new ToolError(`I can't convert **${input.name}**. ${UNSUPPORTED}`);

  if (to === 'pdf') {
    if (kind === 'pdf') throw new ToolError('That file is already a PDF.');
    if (kind === 'image') return { bytes: await mergeToPdf([input]), ext: 'pdf' };
    return { bytes: await officeToPdf(input, office), ext: 'pdf' };
  }

  if (!IMAGE_TARGETS.includes(to)) throw new ToolError(`I can't make .${to} files.`);

  if (kind === 'image') {
    if (extensionOf(input.name) === to || (to === 'jpg' && extensionOf(input.name) === 'jpeg')) {
      throw new ToolError(`That file is already a .${to}.`);
    }
    return { bytes: await encodeImage(sharp(input.bytes, { limitInputPixels: MAX_IMAGE_PIXELS }), to), ext: to };
  }

  // PDF (or an Office file, via PDF) to pictures: one picture per page, zipped if there's more than one.
  const pdf = kind === 'pdf' ? input.bytes : await officeToPdf(input, office);
  const pages = await pdfToImages(pdf, to);
  if (pages.length === 1) return { bytes: pages[0], ext: to };
  const width = String(pages.length).length;
  const zip = {};
  pages.forEach((bytes, i) => { zip[`page-${String(i + 1).padStart(width, '0')}.${to}`] = bytes; });
  return { bytes: Buffer.from(zipSync(zip, { level: 0 })), ext: 'zip' };
}

// ---------- helpers ----------

async function addPdfPages(out, { name, bytes }) {
  let src;
  try {
    src = await PDFDocument.load(bytes, { updateMetadata: false });
  } catch (err) {
    if (/encrypt/i.test(err.message)) {
      throw new ToolError(`**${name}** is password-protected. Remove the password first, then try again.`);
    }
    throw new ToolError(`**${name}** looks damaged, so I couldn't read it.`);
  }
  const pages = await out.copyPages(src, src.getPageIndices());
  pages.forEach((p) => out.addPage(p));
}

// Puts a picture on its own page, the same size as the picture (like most "image to PDF" tools).
async function addImagePage(out, bytes) {
  // pdf-lib understands JPG and PNG; everything else is turned into PNG first.
  // .rotate() applies the phone's "this way up" flag so photos aren't sideways.
  const img = sharp(bytes, { limitInputPixels: MAX_IMAGE_PIXELS }).rotate();
  const meta = await sharp(bytes, { limitInputPixels: MAX_IMAGE_PIXELS }).metadata();
  const isPlainJpeg = meta.format === 'jpeg' && (!meta.orientation || meta.orientation === 1);
  const embedded = isPlainJpeg
    ? await out.embedJpg(bytes)
    : await out.embedPng(await img.png().toBuffer());
  // Scale big photos down to fit an A4-ish page width, keeping the shape.
  const scale = Math.min(1, 595 / embedded.width, 842 / embedded.height) || 1;
  const width = embedded.width * scale;
  const height = embedded.height * scale;
  const page = out.addPage([width, height]);
  page.drawImage(embedded, { x: 0, y: 0, width, height });
}

function encodeImage(pipeline, to) {
  if (to === 'png') return pipeline.rotate().png().toBuffer();
  if (to === 'webp') return pipeline.rotate().webp({ quality: 90 }).toBuffer();
  // JPG has no see-through areas, so fill them with white.
  return pipeline.rotate().flatten({ background: '#ffffff' }).jpeg({ quality: 90 }).toBuffer();
}

const require = createRequire(import.meta.url);
const PDFJS_DIR = dirname(require.resolve('pdfjs-dist/package.json'));

async function pdfToImages(bytes, to) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({
    data: new Uint8Array(bytes),
    standardFontDataUrl: join(PDFJS_DIR, 'standard_fonts/'),
    cMapUrl: join(PDFJS_DIR, 'cmaps/'),
    cMapPacked: true,
    isEvalSupported: false,
    verbosity: 0,
  });
  try {
    let doc;
    try {
      doc = await task.promise;
    } catch (err) {
      if (err?.name === 'PasswordException') throw new ToolError('That PDF is password-protected. Remove the password first, then try again.');
      throw new ToolError("That PDF looks damaged, so I couldn't read it.");
    }
    if (doc.numPages > MAX_PAGES_TO_IMAGES) {
      throw new ToolError(`That PDF has ${doc.numPages} pages. I can turn up to ${MAX_PAGES_TO_IMAGES} pages into pictures at once.`);
    }
    const images = [];
    for (let n = 1; n <= doc.numPages; n += 1) {
      const page = await doc.getPage(n);
      // About 150 dpi: sharp enough to read, small enough to share. Very large pages are capped.
      const base = page.getViewport({ scale: 1 });
      const scale = Math.min(150 / 72, 4000 / Math.max(base.width, base.height));
      const viewport = page.getViewport({ scale });
      const { canvas, context } = doc.canvasFactory.create(Math.ceil(viewport.width), Math.ceil(viewport.height));
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: context, viewport, canvas }).promise;
      images.push(await encodeImage(sharp(canvas.toBuffer('image/png')), to));
      page.cleanup();
    }
    return images;
  } finally {
    await task.destroy();
  }
}

// ---------- LibreOffice (Word / PowerPoint / Excel to PDF) ----------

// Finds LibreOffice once. Returns the command to run, or null if it isn't installed.
let officeCommand;
export async function findLibreOffice(env = process.env) {
  if (officeCommand !== undefined) return officeCommand;
  const candidates = [
    env.LIBREOFFICE_PATH,
    'soffice',
    'libreoffice',
    '/Applications/LibreOffice.app/Contents/MacOS/soffice',
    'C:\\Program Files\\LibreOffice\\program\\soffice.exe',
  ].filter(Boolean);
  for (const cmd of candidates) {
    try {
      await run(cmd, ['--version'], 20_000);
      officeCommand = cmd;
      return cmd;
    } catch { /* try the next one */ }
  }
  officeCommand = null;
  return null;
}

export async function officeToPdf({ name, bytes }, office) {
  const cmd = office === undefined ? await findLibreOffice() : office;
  if (!cmd) {
    throw new ToolError('Word, PowerPoint and Excel conversions are turned off on this bot (LibreOffice isn\'t installed). PDFs and pictures still work.');
  }
  const dir = await mkdtemp(join(tmpdir(), 'studymax-'));
  try {
    const ext = extensionOf(name) || 'docx';
    const inputPath = join(dir, `input.${ext}`);
    await writeFile(inputPath, bytes);
    // Each conversion gets its own LibreOffice profile, so two can run at once.
    await run(cmd, [
      `-env:UserInstallation=file://${dir.replace(/\\/g, '/').replace(/^([A-Za-z]):/, '/$1:')}/profile`,
      '--headless', '--norestore', '--convert-to', 'pdf', '--outdir', dir, inputPath,
    ], 120_000);
    const pdfName = (await readdir(dir)).find((f) => f.endsWith('.pdf'));
    if (!pdfName) throw new ToolError(`I couldn't convert **${name}**. It may be damaged or password-protected.`);
    return await readFile(join(dir, pdfName));
  } catch (err) {
    if (err instanceof ToolError) throw err;
    throw new ToolError(`I couldn't convert **${name}**. It may be damaged, password-protected, or too big to convert quickly.`);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

function run(cmd, args, timeout) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout, windowsHide: true }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });
}
