// One-time setup for a Backblaze B2 bucket:  npm run setup-storage
//
// Browsers are only allowed to upload straight to B2 if the bucket says so (this is called a
// "CORS rule"). Backblaze's website can't make an upload rule, so this script makes it for you.
//
// The key StudyMax uses day to day is limited to one bucket, and Backblaze doesn't let such keys
// change bucket settings. So the script asks you to paste your Master Application Key once. It is
// only used for this one request and is never saved.
import 'dotenv/config';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { fileURLToPath } from 'node:url';

const AUTH_URL = 'https://api.backblazeb2.com/b2api/v3/b2_authorize_account';

// Every request also needs a signature StudyMax makes, so allowing any website here is safe:
// it only lets a browser *try*; without a fresh signed link the bucket still says no.
export const CORS_RULES = [
  {
    corsRuleName: 'studymaxBrowserUploads',
    allowedOrigins: ['*'],
    allowedOperations: ['s3_put', 's3_get', 's3_head'],
    allowedHeaders: ['content-type'],
    maxAgeSeconds: 3600,
  },
];

class B2Error extends Error {
  constructor(status, body) {
    super(body?.message || `Backblaze said ${status}`);
    this.status = status;
    this.code = body?.code;
  }
}

async function call(fetchFn, url, init) {
  const res = await fetchFn(url, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new B2Error(res.status, body);
  return body;
}

// Sets the upload rule on the bucket. Returns { bucketType }.
export async function applyCorsRules({ keyId, applicationKey, bucketName, fetchFn = fetch }) {
  const auth = await call(fetchFn, AUTH_URL, {
    headers: { Authorization: `Basic ${Buffer.from(`${keyId}:${applicationKey}`).toString('base64')}` },
  });
  const apiUrl = auth.apiInfo?.storageApi?.apiUrl;
  const headers = { Authorization: auth.authorizationToken, 'Content-Type': 'application/json' };

  const { buckets = [] } = await call(fetchFn, `${apiUrl}/b2api/v3/b2_list_buckets`, {
    method: 'POST', headers, body: JSON.stringify({ accountId: auth.accountId, bucketName }),
  });
  const bucket = buckets.find((b) => b.bucketName === bucketName);
  if (!bucket) throw new Error(`There's no bucket called "${bucketName}" that this key can see. Check S3_BUCKET in .env.`);

  await call(fetchFn, `${apiUrl}/b2api/v3/b2_update_bucket`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ accountId: auth.accountId, bucketId: bucket.bucketId, corsRules: CORS_RULES }),
  });
  return { bucketType: bucket.bucketType };
}

async function main() {
  const bucketName = process.env.S3_BUCKET;
  if (!bucketName) {
    console.error('Set S3_BUCKET in your .env file first (see README, Step 3).');
    process.exit(1);
  }

  console.log(`Setting up the Backblaze bucket "${bucketName}" so browsers can upload to it.\n`);
  console.log('Paste your Master Application Key below. You get it on the Backblaze website under');
  console.log('Application Keys -> "Generate New Master Application Key". It is used once and not saved.\n');

  const rl = createInterface({ input: stdin, output: stdout });
  const keyId = (await rl.question('Master keyID: ')).trim();
  const applicationKey = (await rl.question('Master applicationKey: ')).trim();
  rl.close();

  try {
    const { bucketType } = await applyCorsRules({ keyId, applicationKey, bucketName });
    console.log('\n✅ Done! Browsers can now upload files to your bucket.');
    if (bucketType !== 'allPrivate') {
      console.log(`⚠️  Your bucket is "${bucketType}". Set it to Private on the Backblaze website so only StudyMax links can open files.`);
    }
  } catch (err) {
    console.error(`\n❌ That didn't work: ${err.message}`);
    if (err.status === 401) {
      console.error('Backblaze didn\'t accept that key. Copy the keyID and applicationKey again (no spaces), or make a new Master Application Key.');
    } else if (err.code === 'unauthorized' || err.status === 403) {
      console.error('This key isn\'t allowed to change bucket settings. Use the Master Application Key, not the StudyMax key.');
    }
    process.exit(1);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
