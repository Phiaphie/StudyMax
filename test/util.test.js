import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkUpload, cleanFileName, formatBytes, newFileId, extensionOf } from '../src/util.js';
import { loadLimits, loadStorageConfig, regionFromEndpoint } from '../src/config.js';
import { contentDisposition } from '../src/storage.js';

const limits = loadLimits({ MAX_FILE_MB: '100', SERVER_QUOTA_MB: '2048' });
const MB = 1024 * 1024;
const EMPTY = { serverBytes: 0, totalBytes: 0 };

test('accepts a normal file', () => {
  assert.equal(checkUpload({ name: 'lecture.mp4', size: 50 * MB }, limits, EMPTY), null);
});

test('rejects files over the size limit', () => {
  assert.match(checkUpload({ name: 'big.mp4', size: 101 * MB }, limits, EMPTY), /limit is 100 MB/);
});

test('rejects blocked file types, case-insensitively', () => {
  assert.match(checkUpload({ name: 'virus.EXE', size: 10 }, limits, EMPTY), /\.exe files/);
  assert.equal(checkUpload({ name: 'app.js', size: 10 }, limits, EMPTY), null);
});

test('rejects when the server is out of space', () => {
  const msg = checkUpload({ name: 'a.pdf', size: 2 * MB }, limits, { serverBytes: 2047 * MB, totalBytes: 2047 * MB });
  assert.match(msg, /used all its space/);
  assert.match(msg, /\/delete/);
});

test('rejects when the whole storage (all servers) is full', () => {
  const msg = checkUpload({ name: 'a.pdf', size: 2 * MB }, limits, { serverBytes: 0, totalBytes: 8999 * MB });
  assert.match(msg, /storage is full/);
});

test('reads B2 settings and works out the region', () => {
  const cfg = loadStorageConfig({
    S3_ENDPOINT: 's3.us-west-004.backblazeb2.com/', S3_ACCESS_KEY_ID: 'id', S3_SECRET_ACCESS_KEY: 'secret', S3_BUCKET: 'b',
  });
  assert.equal(cfg.endpoint, 'https://s3.us-west-004.backblazeb2.com');
  assert.equal(cfg.region, 'us-west-004');
  assert.equal(regionFromEndpoint('https://example.r2.cloudflarestorage.com'), 'auto');
  assert.throws(() => loadStorageConfig({}), /S3_ENDPOINT/);
});

test('rejects empty files', () => {
  assert.match(checkUpload({ name: 'a.pdf', size: 0 }, limits, EMPTY), /empty/);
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
