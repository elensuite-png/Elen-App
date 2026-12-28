/* Tests du backend Elen Docs : auth, documents, conflits, versions, validation, IA.
   Exécution : npm test (nécessite uniquement Node 20+). */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/index.mjs';

const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));

async function startMockAi(handler) {
  const calls = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', async () => {
      let body = null;
      try { body = JSON.parse(raw); } catch { /* ignore */ }
      const call = { method: req.method, url: req.url, headers: req.headers, body };
      calls.push(call);
      const out = await handler(call, calls.length);
      res.writeHead(out.status || 200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(out.body ?? {}));
    });
  });
  const port = await listen(server);
  return { server, port, calls, base: `http://127.0.0.1:${port}` };
}

async function startApp(env = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'elen-docs-test-'));
  const { app, config } = await createApp({ NODE_ENV: 'test', DATA_DIR: dataDir, ...env });
  const server = http.createServer(app);
  const port = await listen(server);
  return {
    base: `http://127.0.0.1:${port}`,
    dataDir,
    config,
    async close() {
      await new Promise((resolve) => server.close(resolve));
      await rm(dataDir, { recursive: true, force: true });
    }
  };
}

function client(base) {
  let cookie = '';
  let token = '';
  const call = async (method, path, { body, headers = {}, auth = true } = {}) => {
    const h = { Accept: 'application/json', ...headers };
    if (body !== undefined) h['Content-Type'] = 'application/json';
    if (auth && cookie) h.Cookie = cookie;
    if (auth && token) h.Authorization = `Bearer ${token}`;
    const res = await fetch(base + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) {
      const pair = setCookie.split(';')[0];
      cookie = pair.endsWith('=') ? '' : pair;
    }
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* texte */ }
    return { status: res.status, json, text, headers: res.headers };
  };
  return {
    call,
    get cookie() { return cookie; },
    set token(v) { token = v; },
    get token() { return token; }
  };
}

const register = (c, email = 'awa@example.ga', name = 'Awa Nkogo') =>
  c.call('POST', '/api/auth/register', { body: { name, email, password: 'motdepasse-solide' } });

const sampleDoc = () => ({
  type: 'doc',
  content: [
    { type: 'heading', attrs: { level: 1, textAlign: null }, content: [{ type: 'text', text: 'Rapport annuel' }] },
    { type: 'paragraph', attrs: { textAlign: null }, content: [{ type: 'text', marks: [{ type: 'bold' }], text: 'Introduction ' }, { type: 'text', text: 'générale.' }] }
  ]
});

test('santé, inscription, session et déconnexion', async () => {
  const app = await startApp();
  try {
    const c = client(app.base);
    const health = await c.call('GET', '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.service, 'elen-docs');
    assert.equal(health.json.aiConfigured, false);
    assert.equal(health.headers.get('x-content-type-options'), 'nosniff');

    let r = await c.call('GET', '/api/documents');
    assert.equal(r.status, 401);
    assert.equal(r.json.code, 'UNAUTHENTICATED');

    r = await register(c, 'pas-un-email');
    assert.equal(r.status, 422);
    assert.equal(r.json.code, 'VALIDATION_ERROR');
    assert.ok(r.json.errors.email);

    r = await c.call('POST', '/api/auth/register', { body: { name: 'A', email: 'a@b.ga', password: 'court' } });
    assert.equal(r.status, 422);
    assert.ok(r.json.errors.name && r.json.errors.password);

    r = await register(c);
    assert.equal(r.status, 201);
    assert.equal(r.json.user.email, 'awa@example.ga');
    assert.equal(r.json.user.passwordHash, undefined);
    assert.equal(r.json.token, undefined);
    assert.match(r.headers.get('set-cookie'), /HttpOnly/);
    assert.match(r.headers.get('set-cookie'), /SameSite=Lax/);

    r = await register(client(app.base));
    assert.equal(r.status, 409);
    assert.equal(r.json.code, 'EMAIL_TAKEN');

    r = await c.call('GET', '/api/auth/me');
    assert.equal(r.status, 200);
    assert.equal(r.json.user.name, 'Awa Nkogo');

    const other = client(app.base);
    r = await other.call('POST', '/api/auth/login', { body: { email: 'awa@example.ga', password: 'mauvais-mot-de-passe' } });
    assert.equal(r.status, 401);
    assert.equal(r.json.code, 'INVALID_CREDENTIALS');

    r = await other.call('POST', '/api/auth/login', { body: { email: 'AWA@example.ga', password: 'motdepasse-solide' } });
    assert.equal(r.status, 200);
    assert.equal(r.json.user.email, 'awa@example.ga');

    r = await c.call('POST', '/api/auth/logout');
    assert.equal(r.status, 200);
    assert.equal(c.cookie, '');
    r = await c.call('GET', '/api/auth/me');
    assert.equal(r.status, 401);
  } finally {
    await app.close();
  }
});

test('session desktop : jeton Bearer, pas de cookie', async () => {
  const app = await startApp();
  try {
    const c = client(app.base);
    const r = await c.call('POST', '/api/auth/register', {
      headers: { 'X-Elen-Client': 'desktop' },
      body: { name: 'Brice Ondo', email: 'brice@example.ga', password: 'motdepasse-solide' }
    });
    assert.equal(r.status, 201);
    assert.equal(r.headers.get('set-cookie'), null);
    assert.equal(typeof r.json.token, 'string');
    c.token = r.json.token;
    const me = await c.call('GET', '/api/auth/me');
    assert.equal(me.status, 200);
    const logout = await c.call('POST', '/api/auth/logout');
    assert.equal(logout.status, 200);
    const after = await c.call('GET', '/api/auth/me');
    assert.equal(after.status, 401);
  } finally {
    await app.close();
  }
});

test('documents : création, lecture, conflit 409, versions, restauration, isolation, suppression', async () => {
  const app = await startApp();
  try {
    const c = client(app.base);
    await register(c);
    const other = client(app.base);
    await register(other, 'autre@example.ga', 'Autre Personne');

    let r = await c.call('POST', '/api/documents', { body: { title: '  Rapport   annuel  ', content: sampleDoc() } });
    assert.equal(r.status, 201);
    const doc = r.json.document;
    assert.equal(doc.title, 'Rapport annuel');
    assert.equal(doc.version, 1);
    assert.equal(doc.ownerId, undefined);
    assert.equal(doc.settings.pageSize, 'A4');
    assert.equal(doc.settings.footer.pageNumbers, true);

    r = await c.call('GET', '/api/documents');
    assert.equal(r.status, 200);
    assert.equal(r.json.documents.length, 1);
    assert.equal(r.json.documents[0].wordCount, 4);
    assert.match(r.json.documents[0].excerpt, /Rapport annuel/);

    // Un autre compte ne voit rien et ne peut pas ouvrir le document.
    r = await other.call('GET', '/api/documents');
    assert.equal(r.json.documents.length, 0);
    r = await other.call('GET', `/api/documents/${doc.id}`);
    assert.equal(r.status, 404);
    r = await other.call('PUT', `/api/documents/${doc.id}`, { body: { baseVersion: 1, title: 'Piraté', content: sampleDoc() } });
    assert.equal(r.status, 404);
    r = await other.call('DELETE', `/api/documents/${doc.id}`);
    assert.equal(r.status, 404);

    // Enregistrement normal : version 2, snapshot de la version 1.
    const content2 = sampleDoc();
    content2.content.push({ type: 'paragraph', content: [{ type: 'text', text: 'Deuxième paragraphe.' }] });
    r = await c.call('PUT', `/api/documents/${doc.id}`, { body: { baseVersion: 1, title: 'Rapport annuel 2026', content: content2, settings: { orientation: 'landscape', margins: { top: 10, right: 12, bottom: 10, left: 12 }, header: { enabled: true, text: 'Confidentiel' } } } });
    assert.equal(r.status, 200);
    assert.equal(r.json.document.version, 2);
    assert.equal(r.json.document.title, 'Rapport annuel 2026');
    assert.equal(r.json.document.settings.orientation, 'landscape');
    assert.equal(r.json.document.settings.footer.pageNumbers, true);

    // Conflit : baseVersion périmée → 409 avec l'état serveur complet.
    r = await c.call('PUT', `/api/documents/${doc.id}`, { body: { baseVersion: 1, title: 'Écrasement silencieux', content: sampleDoc() } });
    assert.equal(r.status, 409);
    assert.equal(r.json.code, 'CONFLICT');
    assert.equal(r.json.current.version, 2);
    assert.equal(r.json.current.title, 'Rapport annuel 2026');
    assert.equal(r.json.current.content.content.length, 3);
    // Rien n'a été écrasé.
    r = await c.call('GET', `/api/documents/${doc.id}`);
    assert.equal(r.json.document.version, 2);
    assert.equal(r.json.document.title, 'Rapport annuel 2026');

    // Version de base manquante ou invalide.
    r = await c.call('PUT', `/api/documents/${doc.id}`, { body: { title: 'x', content: sampleDoc() } });
    assert.equal(r.status, 422);

    // Historique : la version 1 est disponible avec son contenu d'origine.
    r = await c.call('GET', `/api/documents/${doc.id}/versions`);
    assert.equal(r.status, 200);
    assert.equal(r.json.currentVersion, 2);
    assert.equal(r.json.versions.length, 1);
    assert.equal(r.json.versions[0].version, 1);
    assert.equal(r.json.versions[0].title, 'Rapport annuel');
    r = await c.call('GET', `/api/documents/${doc.id}/versions/1`);
    assert.equal(r.status, 200);
    assert.equal(r.json.version.content.content.length, 2);
    assert.equal(r.json.version.title, 'Rapport annuel');
    const snapshot = r.json.version;
    r = await other.call('GET', `/api/documents/${doc.id}/versions`);
    assert.equal(r.status, 404);
    r = await c.call('GET', `/api/documents/${doc.id}/versions/99`);
    assert.equal(r.status, 404);

    // Restauration : le client renvoie le contenu de la v1 avec baseVersion = version courante.
    r = await c.call('PUT', `/api/documents/${doc.id}`, { body: { baseVersion: 2, title: snapshot.title, content: snapshot.content } });
    assert.equal(r.status, 200);
    assert.equal(r.json.document.version, 3);
    assert.equal(r.json.document.content.content.length, 2);
    r = await c.call('GET', `/api/documents/${doc.id}/versions`);
    assert.equal(r.json.versions.length, 2);
    assert.deepEqual(r.json.versions.map((v) => v.version), [2, 1]);

    // Suppression définitive.
    r = await c.call('DELETE', `/api/documents/${doc.id}`);
    assert.equal(r.status, 200);
    r = await c.call('GET', `/api/documents/${doc.id}`);
    assert.equal(r.status, 404);
    r = await c.call('GET', `/api/documents/${doc.id}/versions`);
    assert.equal(r.status, 404);
    r = await c.call('GET', '/api/documents');
    assert.equal(r.json.documents.length, 0);

    r = await c.call('GET', '/api/documents/pas-un-uuid');
    assert.equal(r.status, 404);

    // Création hors ligne : le client propose un UUID, rejouable sans doublon.
    const offlineId = randomUUID();
    r = await c.call('POST', '/api/documents', { body: { id: offlineId, title: 'Créé hors ligne', content: sampleDoc() } });
    assert.equal(r.status, 201);
    assert.equal(r.json.document.id, offlineId);
    assert.equal(r.json.document.version, 1);
    r = await c.call('POST', '/api/documents', { body: { id: offlineId, title: 'Doublon', content: sampleDoc() } });
    assert.equal(r.status, 409);
    assert.equal(r.json.code, 'ALREADY_EXISTS');
    assert.equal(r.json.current.title, 'Créé hors ligne');
    r = await other.call('POST', '/api/documents', { body: { id: offlineId, title: 'Vol', content: sampleDoc() } });
    assert.equal(r.status, 409);
    assert.equal(r.json.code, 'ID_CONFLICT');
    r = await c.call('POST', '/api/documents', { body: { id: 'pas-un-uuid', title: 'X', content: sampleDoc() } });
    assert.equal(r.status, 422);
  } finally {
    await app.close();
  }
});

test('validation du contenu et des réglages', async () => {
  const app = await startApp();
  try {
    const c = client(app.base);
    await register(c);
    const created = await c.call('POST', '/api/documents', { body: { title: 'Test', content: sampleDoc() } });
    assert.equal(created.status, 201);
    const id = created.json.document.id;
    let baseVersion = 1;
    const put = async (content, extra = {}) => {
      const res = await c.call('PUT', `/api/documents/${id}`, { body: { baseVersion, title: 'Test', content, ...extra } });
      if (res.status === 200) baseVersion = res.json.document.version;
      return res;
    };

    let r = await put({ type: 'doc', content: [{ type: 'script', content: [{ type: 'text', text: 'alert(1)' }] }] });
    assert.equal(r.status, 422);
    assert.equal(r.json.code, 'VALIDATION_ERROR');

    r = await put({ type: 'doc', content: [{ type: 'image', attrs: { src: 'javascript:alert(1)' } }] });
    assert.equal(r.status, 422);

    r = await put({ type: 'doc', content: [{ type: 'image', attrs: { src: 'https://exemple.test/image.png' } }] });
    assert.equal(r.status, 422, 'les images distantes ne sont pas acceptées');

    r = await put({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'lien', marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }] }] }] });
    assert.equal(r.status, 422);

    r = await put({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'ok', marks: [{ type: 'link', attrs: { href: 'https://elen.ga', onclick: 'x' } }] }] }] });
    assert.equal(r.status, 200);
    const mark = r.json.document.content.content[0].content[0].marks[0];
    assert.equal(mark.attrs.target, '_blank');
    assert.equal(mark.attrs.rel, 'noopener noreferrer nofollow');
    assert.equal(mark.attrs.onclick, undefined);

    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    r = await put({ type: 'doc', content: [{ type: 'image', attrs: { src: png, alt: 'pixel' } }] });
    assert.equal(r.status, 200);
    assert.equal(r.json.document.content.content[0].attrs.alt, 'pixel');

    // Réglages bornés et normalisés.
    r = await put(sampleDoc(), { settings: { orientation: 'diagonale', margins: { top: 999, left: -4 }, fontSize: 500, lineHeight: 0.1, header: { enabled: 'oui', text: 'a\nb\tc' }, footer: { pageNumbers: true } } });
    assert.equal(r.status, 200);
    const s = r.json.document.settings;
    assert.equal(s.orientation, 'portrait');
    assert.equal(s.margins.top, 60);
    assert.equal(s.margins.left, 5);
    assert.equal(s.fontSize, 36);
    assert.equal(s.lineHeight, 1);
    assert.equal(s.header.enabled, false);
    assert.equal(s.header.text, 'a b c');
    assert.equal(s.footer.enabled, false);
    assert.equal(s.footer.pageNumbers, true);

    r = await c.call('PUT', `/api/documents/${id}`, { body: { baseVersion: 999, title: 'Test', content: sampleDoc() } });
    assert.equal(r.status, 409);

    r = await c.call('POST', '/api/documents', { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: '{invalide' }) });
    assert.equal(r.status, 400);
    assert.equal(r.json.code, 'INVALID_JSON');

    r = await c.call('GET', '/api/inconnu');
    assert.equal(r.status, 404);
    assert.equal(r.json.code, 'NOT_FOUND');
  } finally {
    await app.close();
  }
});

test('contrôle d’origine', async () => {
  const app = await startApp({ ALLOWED_ORIGINS: 'tauri://localhost' });
  try {
    const c = client(app.base);
    let r = await c.call('GET', '/api/health', { headers: { Origin: 'https://site-malveillant.test' } });
    assert.equal(r.status, 403);
    assert.equal(r.json.code, 'FORBIDDEN');
    r = await c.call('GET', '/api/health', { headers: { Origin: 'tauri://localhost' } });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('access-control-allow-origin'), 'tauri://localhost');
    // Origine = même hôte : autorisée (formulaire same-origin classique).
    const same = await c.call('GET', '/api/health', { headers: { Origin: app.base } });
    assert.equal(same.status, 200);
  } finally {
    await app.close();
  }
});

test('IA non configurée : actions visibles mais exécution refusée (503)', async () => {
  const app = await startApp();
  try {
    const c = client(app.base);
    await register(c);
    const actions = await c.call('GET', '/api/ai/actions');
    assert.equal(actions.status, 200);
    assert.equal(actions.json.configured, false);
    assert.ok(actions.json.actions.length >= 25);
    const ids = actions.json.actions.map((a) => a.id);
    for (const required of ['correct', 'translate', 'qa', 'gen_letter', 'gen_cv', 'gen_minutes', 'toc_headings', 'review_issues', 'expand'] ) {
      assert.ok(ids.includes(required), `action ${required}`);
    }
    const r = await c.call('POST', '/api/ai/run', { body: { action: 'correct', scope: 'selection', text: 'Bonjour' } });
    assert.equal(r.status, 503);
    assert.equal(r.json.code, 'AI_NOT_CONFIGURED');
    const anon = client(app.base);
    const denied = await anon.call('POST', '/api/ai/run', { body: { action: 'correct', scope: 'selection', text: 'Bonjour' } });
    assert.equal(denied.status, 401);
  } finally {
    await app.close();
  }
});

test('IA configurée : appels réels au fournisseur, sanitization, quota, erreurs', async () => {
  const SECRET = 'sk-test-secret-ne-doit-jamais-fuiter';
  let mode = 'ok';
  const mock = await startMockAi((call, n) => {
    const user = call.body?.messages?.at(-1)?.content || '';
    if (mode === 'busy') return { status: 429, body: { error: { message: 'rate limit' } } };
    if (mode === 'bad-translate') return { body: { choices: [{ message: { content: 'pas du json' } }] } };
    if (mode === 'empty') return { body: { choices: [{ message: { content: '   ' } }] } };
    if (user.includes('Segments (JSON')) {
      return { body: { choices: [{ message: { content: '```json\n{"segments":["Hello <strong>world</strong>","Second line"]}\n```' } }] } };
    }
    if (user.includes('<h2>') || user.includes('fragment HTML')) {
      return { body: { choices: [{ message: { content: '<h1 onclick="alert(1)">Titre</h1><p style="color:red">Bonjour <script>alert(1)</script><strong>monde</strong></p><iframe src="x"></iframe>' } }] } };
    }
    if (user.includes('Corrige l')) {
      return { body: { choices: [{ message: { content: 'Bonjour, comment allez-vous ?' } }] }, usage: { prompt_tokens: 20, completion_tokens: 8 } };
    }
    return { body: { choices: [{ message: { content: `Réponse du fournisseur n°${n}` } }] } };
  });
  const app = await startApp({
    AI_PROVIDER: 'openai',
    AI_API_KEY: SECRET,
    AI_MODEL: 'modele-test',
    AI_BASE_URL: `${mock.base}/v1`,
    AI_DAILY_LIMIT: '8',
    AI_MAX_CONTEXT_CHARS: '4000'
  });
  try {
    const c = client(app.base);
    await register(c);
    const actions = await c.call('GET', '/api/ai/actions');
    assert.equal(actions.json.configured, true);
    assert.equal(actions.json.provider, 'openai');
    assert.equal(actions.json.model, 'modele-test');
    assert.equal(actions.json.limits.dailyLimit, 8);
    assert.equal(actions.text.includes(SECRET), false, 'aucune clé dans la réponse');
    assert.ok(actions.json.actions.find((a) => a.id === 'correct').scopes.includes('selection'));

    // Correction : le fournisseur reçoit le texte et la clé, le client reçoit le résultat.
    let r = await c.call('POST', '/api/ai/run', { body: { action: 'correct', scope: 'selection', text: 'Bonjour comment allez vous' } });
    assert.equal(r.status, 200);
    assert.equal(r.json.kind, 'plain');
    assert.equal(r.json.result.text, 'Bonjour, comment allez-vous ?');
    assert.equal(r.json.meta.provider, 'openai');
    assert.equal(r.json.meta.quota.used, 1);
    assert.equal(r.json.meta.quota.remaining, 7);
    assert.equal(r.text.includes(SECRET), false);
    const first = mock.calls.at(-1);
    assert.equal(first.url, '/v1/chat/completions');
    assert.equal(first.headers.authorization, `Bearer ${SECRET}`);
    assert.equal(first.body.model, 'modele-test');
    assert.match(first.body.messages[0].content, /n'invente jamais/);
    assert.match(first.body.messages[1].content, /Bonjour comment allez vous/);
    assert.match(first.body.messages[1].content, /uniquement le texte transformé/);

    // Régénération HTML : balises autorisées uniquement, sans attributs ni script.
    r = await c.call('POST', '/api/ai/run', { body: { action: 'gen_letter', scope: 'none', options: { brief: 'Lettre de demande de congé' } } });
    assert.equal(r.status, 200);
    assert.equal(r.json.kind, 'html');
    assert.equal(r.json.result.html.includes('<script'), false);
    assert.equal(r.json.result.html.includes('onclick'), false);
    assert.equal(r.json.result.html.includes('iframe'), false);
    assert.equal(r.json.result.html.includes('<h1'), false);
    assert.match(r.json.result.html, /^<h2>Titre<\/h2><p>Bonjour <strong>monde<\/strong><\/p>$/);

    // Traduction par segments.
    r = await c.call('POST', '/api/ai/run', {
      body: { action: 'translate', scope: 'selection', segments: ['Bonjour <strong>le monde</strong>', 'Deuxième ligne'], options: { targetLanguage: 'en' } }
    });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.result.segments, ['Hello <strong>world</strong>', 'Second line']);
    assert.match(mock.calls.at(-1).body.messages[1].content, /Langue cible : anglais/);

    // Question / réponse.
    r = await c.call('POST', '/api/ai/run', { body: { action: 'qa', scope: 'document', text: 'Le rapport sera remis le 12 mars.', options: { question: 'Quand ?' } } });
    assert.equal(r.status, 200);
    assert.match(r.json.result.text, /Réponse du fournisseur/);
    assert.equal(r.json.meta.quota.used, 4);

    // Validation : portée interdite, option manquante, texte vide, contexte trop long.
    r = await c.call('POST', '/api/ai/run', { body: { action: 'correct', scope: 'none', text: 'x' } });
    assert.equal(r.status, 422);
    r = await c.call('POST', '/api/ai/run', { body: { action: 'correct', scope: 'selection', text: '   ' } });
    assert.equal(r.status, 422);
    assert.equal(r.json.code, 'NO_TEXT');
    r = await c.call('POST', '/api/ai/run', { body: { action: 'adapt', scope: 'selection', text: 'Bonjour' } });
    assert.equal(r.status, 422);
    assert.ok(r.json.errors.audience);
    r = await c.call('POST', '/api/ai/run', { body: { action: 'gen_letter', scope: 'none', options: {} } });
    assert.equal(r.status, 422);
    assert.ok(r.json.errors.brief);
    r = await c.call('POST', '/api/ai/run', { body: { action: 'correct', scope: 'document', text: 'a'.repeat(4001) } });
    assert.equal(r.status, 422);
    assert.equal(r.json.code, 'CONTEXT_TOO_LARGE');
    r = await c.call('POST', '/api/ai/run', { body: { action: 'correct', scope: 'selection', text: 'x', segments: ['a'] } });
    // (texte trop court accepté : seule la portée et la taille comptent pour « correct »)
    assert.equal(r.status, 200);
    r = await c.call('POST', '/api/ai/run', { body: { action: 'inconnue', scope: 'selection', text: 'x' } });
    assert.equal(r.status, 422);
    r = await c.call('POST', '/api/ai/run', { body: { action: 'translate', scope: 'selection', segments: ['<script>alert(1)</script>'], options: { targetLanguage: 'en' } } });
    assert.equal(r.status, 422);
    r = await c.call('POST', '/api/ai/run', { body: { action: 'translate', scope: 'selection', segments: ['Bonjour'], options: { targetLanguage: 'xx' } } });
    assert.equal(r.status, 422);

    // Réponse inexploitable du fournisseur → erreur claire, rien d'appliqué.
    mode = 'bad-translate';
    r = await c.call('POST', '/api/ai/run', { body: { action: 'translate', scope: 'selection', segments: ['Bonjour', 'Monde'], options: { targetLanguage: 'en' } } });
    assert.equal(r.status, 502);
    assert.equal(r.json.code, 'AI_BAD_RESPONSE');
    assert.equal(r.json.ok, false);
    mode = 'empty';
    r = await c.call('POST', '/api/ai/run', { body: { action: 'correct', scope: 'selection', text: 'Bonjour' } });
    assert.equal(r.status, 502);
    assert.equal(r.json.code, 'AI_BAD_RESPONSE');

    // Quota quotidien (8) : 6 requêtes facturées par le fournisseur avant ce bloc
    // (la réponse vide n'est pas comptée), on refait des appels réussis jusqu'à la limite.
    mode = 'ok';
    let lastStatus = 200;
    let quotaHit = false;
    for (let i = 0; i < 6; i += 1) {
      r = await c.call('POST', '/api/ai/run', { body: { action: 'correct', scope: 'selection', text: 'Bonjour' } });
      lastStatus = r.status;
      if (r.status === 429) { quotaHit = true; break; }
    }
    assert.equal(quotaHit, true, 'quota atteint');
    assert.equal(lastStatus, 429);
    assert.equal(r.json.code, 'AI_QUOTA_REACHED');

    // Le fournisseur peut limiter : 429 amont → 503 AI_BUSY.
    const app2 = await startApp({ AI_PROVIDER: 'openai', AI_API_KEY: 'k', AI_MODEL: 'm', AI_BASE_URL: `${mock.base}/v1` });
    try {
      const c2 = client(app2.base);
      await register(c2);
      mode = 'busy';
      r = await c2.call('POST', '/api/ai/run', { body: { action: 'correct', scope: 'selection', text: 'Bonjour' } });
      assert.equal(r.status, 503);
      assert.equal(r.json.code, 'AI_BUSY');
    } finally {
      await app2.close();
    }
  } finally {
    await app.close();
    await new Promise((resolve) => mock.server.close(resolve));
  }
});

test('IA : fournisseur Anthropic interchangeable', async () => {
  const mock = await startMockAi(() => ({
    body: { content: [{ type: 'text', text: 'Texte amélioré.' }], usage: { input_tokens: 10, output_tokens: 3 } }
  }));
  const app = await startApp({ AI_PROVIDER: 'anthropic', AI_API_KEY: 'sk-ant-test', AI_MODEL: 'claude-test', AI_BASE_URL: mock.base });
  try {
    const c = client(app.base);
    await register(c);
    const r = await c.call('POST', '/api/ai/run', { body: { action: 'improve', scope: 'selection', text: 'Bonjour' } });
    assert.equal(r.status, 200);
    assert.equal(r.json.result.text, 'Texte amélioré.');
    assert.equal(r.json.meta.provider, 'anthropic');
    const call = mock.calls[0];
    assert.equal(call.url, '/v1/messages');
    assert.equal(call.headers['x-api-key'], 'sk-ant-test');
    assert.equal(call.headers['anthropic-version'], '2023-06-01');
    assert.equal(call.body.system.includes('assistant de rédaction'), true);
    assert.equal(call.body.messages[0].role, 'user');
    assert.ok(call.body.max_tokens > 0);
  } finally {
    await app.close();
    await new Promise((resolve) => mock.server.close(resolve));
  }
});

test('IA : configuration incomplète signalée clairement', async () => {
  const app = await startApp({ AI_PROVIDER: 'openai', AI_API_KEY: '', AI_MODEL: 'm' });
  try {
    const c = client(app.base);
    await register(c);
    const actions = await c.call('GET', '/api/ai/actions');
    assert.equal(actions.json.configured, false);
    assert.match(actions.json.reason, /AI_API_KEY/);
    const r = await c.call('POST', '/api/ai/run', { body: { action: 'correct', scope: 'selection', text: 'x' } });
    assert.equal(r.status, 503);
    assert.equal(r.json.code, 'AI_NOT_CONFIGURED');
    assert.match(r.json.message, /AI_API_KEY/);
  } finally {
    await app.close();
  }
});
