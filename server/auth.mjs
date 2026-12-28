/* ==========================================================================
   ELEN DOCS — Authentification
   Mots de passe : scrypt + sel aléatoire. Sessions : jeton opaque haché
   (SHA-256) côté serveur, cookie HttpOnly pour le web, jeton Bearer stocké
   dans le stockage sécurisé natif pour l'application de bureau.
   ========================================================================== */
import { Router } from 'express';
import { createHash, randomBytes, randomUUID, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { EMAIL_RE, clientIp, httpError, parseCookies } from './http.mjs';

const scrypt = promisify(scryptCb);
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LEN = 64;
const COOKIE_NAME = 'elen_session';
const MS_DAY = 24 * 60 * 60 * 1000;

const sha256 = (value) => createHash('sha256').update(value).digest('hex');

async function hashPassword(password) {
  const salt = randomBytes(16);
  const derived = await scrypt(password, salt, KEY_LEN, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P });
  return `scrypt$${SCRYPT_N}$${salt.toString('base64')}$${derived.toString('base64')}`;
}

async function verifyPassword(password, stored) {
  try {
    const [scheme, n, saltB64, hashB64] = String(stored).split('$');
    if (scheme !== 'scrypt') return false;
    const salt = Buffer.from(saltB64, 'base64');
    const expected = Buffer.from(hashB64, 'base64');
    const derived = await scrypt(password, salt, expected.length, { N: Number(n), r: SCRYPT_R, p: SCRYPT_P });
    return derived.length === expected.length && timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function createLimiter(max, windowMs) {
  const buckets = new Map();
  return {
    consume(key) {
      const now = Date.now();
      const fresh = (buckets.get(key) || []).filter((time) => now - time < windowMs);
      if (fresh.length >= max) {
        buckets.set(key, fresh);
        return { allowed: false, retryAfter: Math.max(1, Math.ceil((windowMs - (now - fresh[0])) / 1000)) };
      }
      fresh.push(now);
      buckets.set(key, fresh);
      if (buckets.size > 5000) {
        for (const [bucketKey, times] of buckets) {
          const alive = times.filter((time) => now - time < windowMs);
          if (alive.length) buckets.set(bucketKey, alive);
          else buckets.delete(bucketKey);
        }
      }
      return { allowed: true, retryAfter: 0 };
    }
  };
}

export const publicUser = (user) => ({
  id: user.id,
  name: user.name,
  email: user.email,
  createdAt: user.createdAt
});

const cleanName = (value) =>
  String(value ?? '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

export function createAuth({ store, config }) {
  const loginIpLimit = createLimiter(40, 15 * 60 * 1000);
  const loginEmailLimit = createLimiter(10, 15 * 60 * 1000);
  const registerLimit = createLimiter(20, 60 * 60 * 1000);

  const readUsers = async () => (await store.readJson('users.json', {})) || {};
  const readSessions = async () => (await store.readJson('sessions.json', {})) || {};

  const mutateUsers = (fn) =>
    store.withLock('users', async () => {
      const users = (await store.readJson('users.json', {})) || {};
      const result = await fn(users);
      await store.writeJson('users.json', users);
      return result;
    });

  const isDesktopClient = (req) => String(req.headers['x-elen-client'] || '').toLowerCase() === 'desktop';

  const cookieFlags = () => `Path=/; HttpOnly; SameSite=Lax${config.cookieSecure ? '; Secure' : ''}`;

  const setSessionCookie = (res, token) => {
    res.setHeader('Set-Cookie', `${COOKIE_NAME}=${token}; ${cookieFlags()}; Max-Age=${config.sessionDays * 24 * 3600}`);
  };

  const clearSessionCookie = (res) => {
    res.setHeader('Set-Cookie', `${COOKIE_NAME}=; ${cookieFlags()}; Max-Age=0`);
  };

  const createSession = async (userId) => {
    const token = randomBytes(32).toString('base64url');
    const now = Date.now();
    await store.withLock('sessions', async () => {
      const sessions = (await store.readJson('sessions.json', {})) || {};
      for (const [key, session] of Object.entries(sessions)) {
        if (!session || typeof session.expiresAt !== 'number' || session.expiresAt <= now) delete sessions[key];
      }
      sessions[sha256(token)] = { userId, createdAt: now, expiresAt: now + config.sessionDays * MS_DAY };
      await store.writeJson('sessions.json', sessions);
    });
    return token;
  };

  const deleteSession = async (tokenHash) => {
    if (!tokenHash) return;
    await store.withLock('sessions', async () => {
      const sessions = (await store.readJson('sessions.json', {})) || {};
      if (sessions[tokenHash]) {
        delete sessions[tokenHash];
        await store.writeJson('sessions.json', sessions);
      }
    });
  };

  const readToken = (req) => {
    const header = req.headers.authorization;
    if (typeof header === 'string' && /^Bearer\s+/i.test(header)) {
      return { token: header.replace(/^Bearer\s+/i, '').trim(), via: 'bearer' };
    }
    const cookies = parseCookies(req.headers.cookie);
    if (cookies[COOKIE_NAME]) return { token: cookies[COOKIE_NAME], via: 'cookie' };
    return null;
  };

  const authenticate = async (req) => {
    const found = readToken(req);
    if (!found || !found.token || found.token.length > 200) return null;
    const tokenHash = sha256(found.token);
    const sessions = await readSessions();
    const session = sessions[tokenHash];
    if (!session || typeof session.expiresAt !== 'number' || session.expiresAt <= Date.now()) return null;
    const users = await readUsers();
    const user = users[session.userId];
    if (!user) return null;
    return { user, tokenHash, via: found.via };
  };

  const requireAuth = async (req, res, next) => {
    const auth = await authenticate(req);
    if (!auth) throw httpError(401, 'UNAUTHENTICATED', 'Connectez-vous pour continuer.');
    req.user = auth.user;
    req.auth = auth;
    next();
  };

  const finishLogin = (req, res, user, status = 200) => {
    return createSession(user.id).then((token) => {
      const desktop = isDesktopClient(req);
      if (!desktop) setSessionCookie(res, token);
      res.status(status).json({
        ok: true,
        user: publicUser(user),
        ...(desktop ? { token } : {})
      });
    });
  };

  const router = Router();

  router.post('/register', async (req, res) => {
    const ipLimit = registerLimit.consume(`ip:${clientIp(req)}`);
    if (!ipLimit.allowed) {
      throw httpError(429, 'RATE_LIMITED', 'Trop de créations de comptes depuis cette connexion. Réessayez plus tard.', {}, { 'Retry-After': String(ipLimit.retryAfter) });
    }
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const name = cleanName(body.name);
    const email = String(body.email ?? '').trim().toLowerCase();
    const password = typeof body.password === 'string' ? body.password : '';
    const errors = {};
    if (name.length < 2 || name.length > 80) errors.name = 'Indiquez un nom entre 2 et 80 caractères.';
    if (!EMAIL_RE.test(email) || email.length > 254) errors.email = 'Saisissez une adresse e-mail valide.';
    if (password.length < 8 || password.length > 200) errors.password = 'Le mot de passe doit contenir au moins 8 caractères.';
    if (Object.keys(errors).length) {
      throw httpError(422, 'VALIDATION_ERROR', 'Merci de corriger les champs signalés.', { errors });
    }

    const passwordHash = await hashPassword(password);
    const user = await mutateUsers((users) => {
      const exists = Object.values(users).some((u) => u.email === email);
      if (exists) {
        throw httpError(409, 'EMAIL_TAKEN', 'Un compte existe déjà avec cette adresse e-mail.', { errors: { email: 'Cette adresse est déjà utilisée.' } });
      }
      const created = {
        id: randomUUID(),
        name,
        email,
        passwordHash,
        createdAt: new Date().toISOString(),
        aiUsage: { day: '', count: 0 }
      };
      users[created.id] = created;
      return created;
    });

    await finishLogin(req, res, user, 201);
  });

  router.post('/login', async (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const email = String(body.email ?? '').trim().toLowerCase();
    const password = typeof body.password === 'string' ? body.password : '';

    const ipLimit = loginIpLimit.consume(`ip:${clientIp(req)}`);
    if (!ipLimit.allowed) {
      throw httpError(429, 'RATE_LIMITED', 'Trop de tentatives depuis cette connexion. Patientez quelques minutes.', {}, { 'Retry-After': String(ipLimit.retryAfter) });
    }
    if (EMAIL_RE.test(email)) {
      const emailLimit = loginEmailLimit.consume(`email:${email}`);
      if (!emailLimit.allowed) {
        throw httpError(429, 'RATE_LIMITED', 'Trop de tentatives pour ce compte. Patientez quelques minutes.', {}, { 'Retry-After': String(emailLimit.retryAfter) });
      }
    }

    if (!email || !password) {
      throw httpError(401, 'INVALID_CREDENTIALS', 'E-mail ou mot de passe incorrect.');
    }

    const users = await readUsers();
    const user = Object.values(users).find((candidate) => candidate.email === email);
    const valid = user ? await verifyPassword(password, user.passwordHash) : false;
    if (!user || !valid) {
      throw httpError(401, 'INVALID_CREDENTIALS', 'E-mail ou mot de passe incorrect.');
    }
    await finishLogin(req, res, user, 200);
  });

  router.post('/logout', async (req, res) => {
    const found = readToken(req);
    if (found?.token) await deleteSession(sha256(found.token));
    clearSessionCookie(res);
    res.json({ ok: true });
  });

  router.get('/me', requireAuth, (req, res) => {
    res.json({ ok: true, user: publicUser(req.user) });
  });

  /* Quota IA quotidien par utilisateur (compté uniquement en cas de succès). */
  const today = () => new Date().toISOString().slice(0, 10);

  const peekAiQuota = async (userId, limit) => {
    const users = await readUsers();
    const user = users[userId];
    if (!user) throw httpError(401, 'UNAUTHENTICATED', 'Connectez-vous pour continuer.');
    const usage = user.aiUsage && user.aiUsage.day === today() ? user.aiUsage : { day: today(), count: 0 };
    return { limit, used: usage.count, remaining: Math.max(0, limit - usage.count), allowed: usage.count < limit };
  };

  const recordAiUsage = async (userId) => {
    await mutateUsers((users) => {
      const user = users[userId];
      if (!user) return;
      const day = today();
      const usage = user.aiUsage && user.aiUsage.day === day ? user.aiUsage : { day, count: 0 };
      usage.count += 1;
      user.aiUsage = usage;
    });
  };

  return { router, requireAuth, authenticate, peekAiQuota, recordAiUsage };
}
