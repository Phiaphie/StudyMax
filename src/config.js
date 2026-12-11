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
    retentionDays: number('FILE_RETENTION_DAYS', 7, env),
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
    r2: {
      accountId: required('R2_ACCOUNT_ID'),
      accessKeyId: required('R2_ACCESS_KEY_ID'),
      secretAccessKey: required('R2_SECRET_ACCESS_KEY'),
      bucket: process.env.R2_BUCKET || 'studymax-files',
    },
    publicUrl: (process.env.PUBLIC_URL || `http://localhost:${process.env.PORT || 3000}`).replace(/\/+$/, ''),
    port: number('PORT', 3000),
    databasePath: process.env.DATABASE_PATH || './data/studymax.db',
    limits: loadLimits(),
  };
}
