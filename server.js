

import path from 'node:path';
import fs from 'node:fs/promises';
import http from 'node:http';
import express from 'express';
import cookieParser from 'cookie-parser';
import { Server as SocketServer } from 'socket.io';

import { config, assertConfig } from './src/config.js';
import { initDb } from './src/db_setup.js';
import { sessionMiddleware, readSession } from './src/auth.js';
import { attachIo } from './src/realtime.js';
import { loadIndexes } from './src/ai/vector_store.js';
import { verifyModels } from './src/ai/client.js';
import { persist as persistEmbeddings } from './src/ai/embeddings.js';
import { kick, stop as stopQueue } from './src/services/queue.js';
import { shutdownOcr } from './src/extract/text.js';

import { router as coreRoutes } from './src/routes/core.js';
import { router as documentRoutes } from './src/routes/documents.js';
import { router as talentRoutes } from './src/routes/talent.js';

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');

app.use(express.json({ limit: '4mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());
app.use(sessionMiddleware);

app.get('/api/health', (_req, res) => res.json({ ok: true, at: new Date().toISOString() }));

app.use('/api', coreRoutes);
app.use('/api', documentRoutes);
app.use('/api', talentRoutes);

const staticOptions = { maxAge: '1h', index: false };

app.get('/login', (_req, res) => res.sendFile(path.join(config.paths.public, 'login.html')));
app.get('/login.html', (_req, res) => res.redirect('/login'));

const shell = (_req, res) => res.sendFile(path.join(config.paths.public, 'index.html'));
const guardShell = (req, res, next) => (readSession(req) ? next() : res.redirect('/login'));

app.get('/', guardShell, shell);
app.get('/index.html', guardShell, shell);

app.get('/documents.html', guardShell, (_req, res) =>
  res.sendFile(path.join(config.paths.public, 'documents.html')));

app.use(express.static(config.paths.public, staticOptions));

app.use((req, res) => {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ success: false, error: 'Endpoint non trovato.' });
  }
  res.status(404).sendFile(path.join(config.paths.public, 'login.html'));
});

app.use((err, req, res, _next) => {
  console.error('[express] unhandled error:', err);
  if (res.headersSent) return;
  res.status(500).json({ success: false, error: 'Errore interno del server.' });
});

async function main() {
  assertConfig();

  for (const dir of [config.paths.uploads, config.paths.outputs, config.paths.vectors]) {
    await fs.mkdir(dir, { recursive: true });
  }

  await initDb();
  loadIndexes();

  const models = await verifyModels();
  if (models.ok) {
    console.log(`[ai] ${config.openai.model} + ${config.openai.embeddingModel} OK`);
  } else {
    console.warn(`\n[ai] ATTENZIONE: ${models.reason}`);
    console.warn('[ai] Caricamenti, ricerca e matching falliranno finché non è risolto.\n');
  }

  const server = http.createServer(app);
  const io = new SocketServer(server, {
    cors: { origin: false },
    path: '/socket.io',
  });
  attachIo(io);

  server.listen(config.port, () => {
    console.log(`\n  TALENTFLOW AI — http://localhost:${config.port}`);
    console.log(`  uploads : ${config.paths.uploads}`);
    console.log(`  outputs : ${config.paths.outputs}`);
    console.log(`  vectors : ${config.paths.vectors}\n`);
  });

  kick();

  const shutdown = async (signal) => {
    console.log(`\n[server] ${signal} received, shutting down`);
    stopQueue();
    persistEmbeddings();
    await shutdownOcr();
    server.close(() => process.exit(0));

    setTimeout(() => process.exit(0), 8000).unref();
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('[server] failed to start:', err);
  process.exit(1);
});
