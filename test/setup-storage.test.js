import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyCorsRules, CORS_RULES } from '../src/setup-storage.js';

// Pretend Backblaze, recording what the script asks for.
function fakeB2({ updateStatus = 200 } = {}) {
  const calls = [];
  const fetchFn = async (url, init = {}) => {
    calls.push({ url, body: init.body ? JSON.parse(init.body) : null, headers: init.headers });
    const reply = (status, body) => ({ ok: status < 300, status, json: async () => body });
    if (url.endsWith('b2_authorize_account')) {
      return reply(200, { accountId: 'acc1', authorizationToken: 'tok', apiInfo: { storageApi: { apiUrl: 'https://api004.example' } } });
    }
    if (url.endsWith('b2_list_buckets')) {
      return reply(200, { buckets: [{ bucketName: 'studymax-files', bucketId: 'bkt1', bucketType: 'allPrivate' }] });
    }
    if (url.endsWith('b2_update_bucket')) {
      return updateStatus === 200 ? reply(200, {}) : reply(updateStatus, { code: 'unauthorized', message: 'not allowed' });
    }
    return reply(404, {});
  };
  return { calls, fetchFn };
}

test('sets the browser upload rule on the right bucket', async () => {
  const b2 = fakeB2();
  const { bucketType } = await applyCorsRules({ keyId: 'k', applicationKey: 's', bucketName: 'studymax-files', fetchFn: b2.fetchFn });
  assert.equal(bucketType, 'allPrivate');
  assert.equal(b2.calls[0].headers.Authorization, `Basic ${Buffer.from('k:s').toString('base64')}`);
  const update = b2.calls.find((c) => c.url === 'https://api004.example/b2api/v3/b2_update_bucket');
  assert.equal(update.body.bucketId, 'bkt1');
  assert.deepEqual(update.body.corsRules, CORS_RULES);
  assert.ok(CORS_RULES[0].allowedOperations.includes('s3_put'));
});

test('explains a missing bucket and passes on refusals', async () => {
  await assert.rejects(applyCorsRules({ keyId: 'k', applicationKey: 's', bucketName: 'nope', fetchFn: fakeB2().fetchFn }), /no bucket called "nope"/);
  await assert.rejects(
    applyCorsRules({ keyId: 'k', applicationKey: 's', bucketName: 'studymax-files', fetchFn: fakeB2({ updateStatus: 401 }).fetchFn }),
    (err) => err.status === 401,
  );
});
