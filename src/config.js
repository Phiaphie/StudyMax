// Reads settings from environment variables (your .env file).
import 'dotenv/config';

const MB = 1024 * 1024;

function required(name) {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing ${name}. Copy .env.example to .env and fill it in (see README).`);
  }
  return value;
}

function number(name, fallback, env = process.env) {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive number, got "${raw}".`);
  }
  return value;
}

export function loadLimits(env = process.env) {
  return {
    maxFileBytes: number('MAX_FILE_MB', 100, env) * MB,
    serverQuotaBytes: number('SERVER_QUOTA_MB', 2048, env) * MB,
    // Total space StudyMax may use across every server. Backblaze B2's free tier is 10 GB,
    // so the default stops a little below that.
    totalStorageBytes: number('TOTAL_STORAGE_MB', 9000, env) * MB,
    uploadsPerUserPerHour: number('UPLOADS_PER_USER_PER_HOUR', 10, env),
    blockedExtensions: (env.BLOCKED_EXTENSIONS ?? 'exe,scr,bat,cmd,com,msi,vbs,ps1,apk,dll,lnk,hta')
      .split(',')
      .map((ext) => ext.trim().toLowerCase().replace(/^\./, ''))
      .filter(Boolean),
    // /merge and /convert: biggest total input, and how many times each person can use them per hour.
    toolsMaxBytes: number('TOOLS_MAX_MB', 50, env) * MB,
    toolsPerUserPerHour: number('TOOLS_PER_USER_PER_HOUR', 20, env),
    // How long an upload link from /upload stays valid.
    uploadLinkMinutes: 30,
  };
}

export function loadConfig() {
  return {
    discord: {
      token: required('DISCORD_TOKEN'),
      clientId: required('DISCORD_CLIENT_ID'),
      devGuildId: process.env.DISCORD_DEV_GUILD_ID || null,
    },
    storage: loadStorageConfig(),
    publicUrl: (process.env.PUBLIC_URL || `http://localhost:${process.env.PORT || 3000}`).replace(/\/+$/, ''),
    port: number('PORT', 3000),
    databasePath: process.env.DATABASE_PATH || './data/studymax.db',
    limits: loadLimits(),
  };
}

// Storage settings. Works with Backblaze B2, and with any other S3-compatible storage.
export function loadStorageConfig(env = process.env) {
  const need = (name) => {
    if (!env[name]) throw new Error(`Missing ${name}. Copy .env.example to .env and fill it in (see README).`);
    return env[name];
  };
  let endpoint = need('S3_ENDPOINT').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//.test(endpoint)) endpoint = `https://${endpoint}`;
  return {
    endpoint,
    region: env.S3_REGION || regionFromEndpoint(endpoint),
    accessKeyId: need('S3_ACCESS_KEY_ID'),
    secretAccessKey: need('S3_SECRET_ACCESS_KEY'),
    bucket: need('S3_BUCKET'),
  };
}

// "https://s3.us-west-004.backblazeb2.com" -> "us-west-004"
export function regionFromEndpoint(endpoint) {
  const match = /^https?:\/\/s3\.([a-z0-9-]+)\.backblazeb2\.com/i.exec(endpoint);
  return match ? match[1] : 'auto';
}
