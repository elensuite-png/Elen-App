/* ==========================================================================
   ELEN DOCS — Configuration serveur
   Toutes les valeurs sensibles viennent de l'environnement (jamais du frontend).
   ========================================================================== */
import { resolve } from 'node:path';

const toInt = (value, fallback, min, max) => {
  const n = Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
};

export const AI_PROVIDERS = ['openai', 'anthropic'];

const DESKTOP_ORIGINS = [
  'tauri://localhost',
  'http://tauri.localhost',
  'https://tauri.localhost'
];

const DEV_ORIGINS = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:4173',
  'http://127.0.0.1:4173',
  ...DESKTOP_ORIGINS
];

export function loadConfig(env = process.env) {
  const isProd = env.NODE_ENV === 'production';
  const provider = String(env.AI_PROVIDER || '').trim().toLowerCase();
  const apiKey = String(env.AI_API_KEY || '').trim();
  const model = String(env.AI_MODEL || '').trim();
  const baseUrl = String(env.AI_BASE_URL || '').trim();
  const allowed = String(env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const aiProvided = Boolean(provider || apiKey || model);
  const aiReasons = [];
  if (aiProvided) {
    if (!AI_PROVIDERS.includes(provider)) aiReasons.push('AI_PROVIDER doit valoir "openai" ou "anthropic"');
    if (!apiKey) aiReasons.push('AI_API_KEY manquante');
    if (!model) aiReasons.push('AI_MODEL manquant');
  }

  return {
    isProd,
    port: toInt(env.PORT, 3000, 0, 65535),
    host: env.HOST || (isProd ? '0.0.0.0' : '127.0.0.1'),
    dataDir: resolve(env.DATA_DIR || './data'),
    distDir: resolve(env.DIST_DIR || './dist'),
    cookieSecure: env.COOKIE_SECURE === '1' || isProd,
    sessionDays: 30,
    trustProxy: env.TRUST_PROXY === '1',
    allowedOrigins: [...new Set([...(allowed.length ? allowed : DEV_ORIGINS), ...DESKTOP_ORIGINS])],
    ai: {
      provider,
      apiKey,
      model,
      baseUrl,
      // Configuré uniquement si le fournisseur, la clé et le modèle sont présents.
      configured: aiProvided && aiReasons.length === 0,
      reason: aiProvided ? (aiReasons.length ? aiReasons.join(' ; ') : null) : 'Service IA non configuré sur ce serveur.',
      dailyLimit: toInt(env.AI_DAILY_LIMIT, 40, 1, 1000),
      maxOutputTokens: toInt(env.AI_MAX_OUTPUT_TOKENS, 1400, 128, 8000),
      maxContextChars: toInt(env.AI_MAX_CONTEXT_CHARS, 24000, 1000, 200000),
      timeoutMs: toInt(env.AI_TIMEOUT_MS, 110000, 1000, 120000),
      temperature: 0.3
    }
  };
}

export function isAllowedOrigin(config, origin) {
  if (!origin) return false;
  if (config.allowedOrigins.includes('*')) return true;
  return config.allowedOrigins.includes(origin);
}
