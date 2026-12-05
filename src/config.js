
import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, '..');

const bool = (v, fallback = false) => {
  if (v === undefined || v === null || v === '') return fallback;
  return ['1', 'true', 'yes', 'y', 'on'].includes(String(v).trim().toLowerCase());
};

const abs = (p, fallback) => path.resolve(ROOT, p || fallback);

export const config = {
  port: Number(process.env.PORT || 8000),

  db: {
    server: process.env.DB_SERVER || 'localhost',
    port: process.env.DB_PORT ? Number(process.env.DB_PORT) : undefined,
    database: process.env.DB_NAME || 'talentflow',
    user: process.env.DB_USER || 'sa',
    password: process.env.DB_PASSWORD || '',
    instanceName: process.env.DB_INSTANCE || undefined,
    encrypt: bool(process.env.DB_ENCRYPT, false),
    trustServerCertificate: bool(process.env.DB_TRUST_SERVER_CERTIFICATE, true),
  },

  openai: {
    apiKey: process.env.OPENAI_API_KEY || '',

    model: process.env.OPENAI_MODEL || 'gpt-4o-mini',

    embeddingModel: process.env.EMBEDDING_MODEL || 'text-embedding-3-small',
  },

  reclassifyDocuments: bool(process.env.RECLASSIFY_DOCUMENTS, true),
  reclassifyMinConfidence: Number(process.env.RECLASSIFY_MIN_CONFIDENCE || 0.7),

  thresholds: {
    skillMatch: Number(process.env.SKILL_MATCH_THRESHOLD || 0.45),
    chunkMinScore: Number(process.env.CHUNK_MIN_SCORE || 0.15),
  },

  auth: {
    secret: process.env.SESSION_SECRET || '',

    ttlHours: Number(process.env.SESSION_TTL_HOURS || 12),
    cookieName: 'talentflow_session',
    initialUser: process.env.INITIAL_ADMIN_USER || '',
    initialPassword: process.env.INITIAL_ADMIN_PASSWORD || '',
  },

  paths: {
    uploads: abs(process.env.UPLOAD_DIR, 'storage/uploads'),
    outputs: abs(process.env.OUTPUT_DIR, 'storage/outputs'),
    vectors: abs(process.env.VECTOR_STORE_PATH, 'storage/vectors'),
    public: path.join(ROOT, 'public'),
  },

  upload: {
    maxFiles: 30,
    maxFileSizeMb: 50,
    allowedExtensions: ['.pdf', '.docx', '.jpg', '.jpeg', '.png', '.bmp', '.tiff', '.tif', '.webp'],
  },

  logLevel: (process.env.LOG_LEVEL || 'info').toLowerCase(),
};

export function assertConfig() {
  const missing = [];
  if (!config.db.password) missing.push('DB_PASSWORD');
  if (!config.auth.secret) missing.push('SESSION_SECRET');
  if (missing.length) {
    throw new Error(
      `Missing required environment variables: ${missing.join(', ')}. Copy .env.example to .env and fill it in.`
    );
  }
  if (!config.openai.apiKey) {
    console.warn('[config] OPENAI_API_KEY is not set — AI parsing, search and matching will be disabled.');
  }
}
