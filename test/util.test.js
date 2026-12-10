import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkUpload, cleanFileName, formatBytes, newFileId, extensionOf } from '../src/util.js';
import { loadLimits } from '../src/config.js';
import { contentDisposition } from '../src/storage.js';

const limits = loadLimits({ MAX_FILE_MB: '100', SERVER_QUOTA_MB: '2048' });
const MB = 1024 * 1024;

test('accepts a normal file', () => {
  assert.equal(checkUpload({ name: 'lecture.mp4', size: 50 * MB }, limits, 0), null);
});

test('rejects files over the size limit', () => {
  assert.match(checkUpload({ name: 'big.mp4', size: 101 * MB }, limits, 0), /limit is 100 MB/);
});

test('rejects blocked file types, case-insensitively', () => {
  assert.match(checkUpload({ name: 'virus.EXE', size: 10 }, limits, 0), /\.exe files/);
  assert.equal(checkUpload({ name: 'app.js', size: 10 }, limits, 0), null);
});

test('rejects when the server is out of space', () => {
  assert.match(checkUpload({ name: 'a.pdf', size: 2 * MB }, limits, 2047 * MB), /out of space/);
});

test('rejects empty files', () => {
  assert.match(checkUpload({ name: 'a.pdf', size: 0 }, limits, 0), /empty/);
});

test('cleans file names', () => {
  assert.equal(cleanFileName('../../etc/passwd'), 'passwd');
  assert.equal(cleanFileName('C:\\Users\\me\\notes.pdf'), 'notes.pdf');
  assert.equal(cleanFileName('bad\u0000name.txt'), 'badname.txt');
  assert.equal(cleanFileName(''), 'file');
});

test('formats sizes', () => {
  assert.equal(formatBytes(500), '500 B');
  assert.equal(formatBytes(1536), '1.5 KB');
  assert.equal(formatBytes(250 * MB), '250 MB');
});

test('file ids are short and unique enough', () => {
  const ids = new Set(Array.from({ length: 1000 }, () => newFileId()));
  assert.equal(ids.size, 1000);
  for (const id of ids) assert.match(id, /^[a-z2-9]{8}$/);
});

test('extension and download header', () => {
  assert.equal(extensionOf('notes.final.PDF'), 'pdf');
  assert.equal(extensionOf('README'), '');
  assert.equal(contentDisposition('résumé "v2".pdf'), `attachment; filename="r_sum_ _v2_.pdf"; filename*=UTF-8''r%C3%A9sum%C3%A9%20%22v2%22.pdf`);
});
