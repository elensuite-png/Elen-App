/* ==========================================================================
   ELEN DOCS — Serveur applicatif
   --------------------------------------------------------------------------
   API JSON + fichiers statiques compilés (dist/) sur une même origine.
   En développement, Vite (port 5173) sert l'interface et relaie /api ici.
   ========================================================================== */
import express from 'express';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadConfig, isAllowedOrigin } from './config.mjs';
import { JsonStore } from './store.mjs';
import { HttpError, httpError } from './http.mjs';
import { createAuth } from './auth.mjs';
import { createDocumentsRouter } from './documents.mjs';
import { createAiRouter } from './ai.mjs';

export async function createApp(env = process.env) {
  const config = loadConfig(env);
  const store = new JsonStore(config.dataDir);
  await store.init();
  const auth = createAuth({ store, config });

  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', 1);

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    next();
  });

  // CORS limité aux origines configurées (Vite en développement, Tauri, domaine public).
  app.use('/api', (req, res, next) => {
    const origin = req.headers.origin;
    if (!origin) return next();
    let sameOrigin = false;
    try {
      sameOrigin = new URL(origin).host === req.headers.host;
    } catch { /* origine invalide */ }
    const allowed = sameOrigin || isAllowedOrigin(config, origin);
    if (!allowed) return next(httpError(403, 'FORBIDDEN', 'Origine non autorisée.'));
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Elen-Client, Authorization');
    if (req.method === 'OPTIONS') return res.status(204).end();
    return next();
  });

  app.use('/api', express.json({ limit: '10mb' }));

  app.get('/api/health', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, service: 'elen-docs', aiConfigured: config.ai.configured });
  });
  app.use('/api/auth', auth.router);
  app.use('/api/documents', createDocumentsRouter({ store, auth }));
  app.use('/api/ai', createAiRouter({ config, auth }));
  app.use('/api', (req, res, next) => next(httpError(404, 'NOT_FOUND', 'Ressource introuvable.')));

  // Interface compilée (npm run build). En développement, Vite sert l'interface.
  const indexFile = join(config.distDir, 'index.html');
  if (existsSync(indexFile)) {
    app.use(express.static(config.distDir, {
      index: false,
      setHeaders(res, filePath) {
        if (/[\\/]assets[\\/]/.test(filePath)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        else res.setHeader('Cache-Control', 'no-cache');
      }
    }));
    app.use((req, res, next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return next();
      if (!String(req.headers.accept || '').includes('text/html')) return next();
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(indexFile);
    });
  } else {
    app.get('/', (req, res) => {
      res.status(503).type('text/plain; charset=utf-8').send("Interface non compilée. Exécutez « npm run build » puis relancez le serveur, ou utilisez « npm run dev ».");
    });
  }
  app.use((req, res, next) => next(httpError(404, 'NOT_FOUND', 'Page introuvable.')));

  // Gestionnaire d'erreurs unique : aucune trace interne renvoyée au client.
  // eslint-disable-next-line no-unused-vars
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    res.setHeader('Cache-Control', 'no-store');
    if (error instanceof HttpError) {
      for (const [key, value] of Object.entries(error.headers || {})) res.setHeader(key, value);
      return res.status(error.status).json({ ok: false, code: error.code, message: error.message, ...error.details });
    }
    if (error?.type === 'entity.too.large') {
      return res.status(413).json({ ok: false, code: 'PAYLOAD_TOO_LARGE', message: 'Requête trop volumineuse.' });
    }
    if (error instanceof SyntaxError && 'body' in error) {
      return res.status(400).json({ ok: false, code: 'INVALID_JSON', message: 'Corps de requête JSON invalide.' });
    }
    console.error('[elen-docs] erreur interne :', error?.message || error);
    return res.status(500).json({ ok: false, code: 'INTERNAL_ERROR', message: 'Erreur interne du serveur.' });
  });

  return { app, config, store };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const { app, config } = await createApp(process.env);
  const server = app.listen(config.port, config.host, () => {
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : config.port;
    console.log(`[elen-docs] API prête sur http://${config.host}:${port}`);
    console.log(`[elen-docs] Données : ${config.dataDir}`);
    console.log(`[elen-docs] IA : ${config.ai.configured ? `${config.ai.provider} / ${config.ai.model}` : `non configurée (${config.ai.reason})`}`);
  });
  const shutdown = () => server.close(() => process.exit(0));
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
