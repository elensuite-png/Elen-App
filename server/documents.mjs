/* ==========================================================================
   ELEN DOCS — Documents, versions et conflits
   --------------------------------------------------------------------------
   GET    /api/documents                       liste des documents du compte
   POST   /api/documents                       création
   GET    /api/documents/:id                   document complet
   PUT    /api/documents/:id                   enregistrement (baseVersion obligatoire)
   DELETE /api/documents/:id                   suppression définitive
   GET    /api/documents/:id/versions          historique (métadonnées)
   GET    /api/documents/:id/versions/:v       contenu d'une version
   --------------------------------------------------------------------------
   Un enregistrement dont baseVersion ne correspond pas à la version du
   serveur est refusé (409 CONFLICT) et renvoie l'état serveur : le client
   choisit explicitement quoi faire, rien n'est écrasé silencieusement.
   ========================================================================== */
import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import {
  UUID_RE, cleanTitle, countWords, emptyDocument, excerptOf,
  httpError, normalizeSettings, validateContent
} from './http.mjs';

const MAX_VERSIONS = 30;
const MAX_DOCS_PER_USER = 500;
const MAX_TITLE = 160;

const docPath = (id) => `documents/${id}.json`;
const versionPath = (id, version) => `versions/${id}/v${version}.json`;
const versionMetaPath = (id, version) => `versions/${id}/v${version}.meta.json`;

// Le propriétaire n'est jamais exposé dans les réponses API.
const toClient = ({ ownerId, ...doc }) => doc;

const parseVersion = (value) => {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 && n < 1_000_000 ? n : null;
};

export function createDocumentsRouter({ store, auth }) {
  const router = Router();
  router.use(auth.requireAuth);

  const ownedDoc = async (id, userId) => {
    if (!UUID_RE.test(String(id || ''))) throw httpError(404, 'NOT_FOUND', 'Document introuvable.');
    const doc = await store.readJson(docPath(id), null);
    if (!doc || doc.ownerId !== userId) throw httpError(404, 'NOT_FOUND', 'Document introuvable.');
    return doc;
  };

  const listAllDocs = async () => {
    const files = await store.listDir('documents');
    const docs = [];
    for (const file of files) {
      if (!file.endsWith('.json')) continue;
      try {
        const doc = await store.readJson(`documents/${file}`, null);
        if (doc && doc.id && UUID_RE.test(String(doc.id))) docs.push(doc);
      } catch {
        // Fichier illisible : ignoré, les autres documents restent accessibles.
      }
    }
    return docs;
  };

  const summaryOf = (doc) => ({
    id: doc.id,
    title: doc.title,
    excerpt: excerptOf(doc.content, 140),
    wordCount: countWords(doc.content),
    version: doc.version,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt
  });

  const pruneVersions = async (docId) => {
    const files = await store.listDir(`versions/${docId}`);
    const versions = [...new Set(
      files
        .map((name) => /^v(\d+)\.json$/.exec(name)?.[1])
        .filter(Boolean)
        .map(Number)
    )].sort((a, b) => a - b);
    const excess = versions.slice(0, Math.max(0, versions.length - MAX_VERSIONS));
    for (const version of excess) {
      await store.remove(versionPath(docId, version));
      await store.remove(versionMetaPath(docId, version));
    }
  };

  const snapshotLocked = async (doc) => {
    const meta = {
      version: doc.version,
      title: doc.title,
      wordCount: countWords(doc.content),
      createdAt: doc.updatedAt,
      restoredFrom: doc.restoredFrom || null
    };
    await store.writeJson(versionPath(doc.id, doc.version), {
      version: doc.version,
      title: doc.title,
      content: doc.content,
      settings: doc.settings,
      savedAt: doc.updatedAt
    });
    await store.writeJson(versionMetaPath(doc.id, doc.version), meta);
    await pruneVersions(doc.id);
  };

  const readSettings = (input) => normalizeSettings(input);

  /* ------------------------------ Liste ---------------------------------- */
  router.get('/', async (req, res) => {
    const docs = (await listAllDocs())
      .filter((doc) => doc.ownerId === req.user.id)
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    res.json({ ok: true, documents: docs.map(summaryOf) });
  });

  /* ---------------------------- Création --------------------------------- */
  router.post('/', async (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const existing = (await listAllDocs()).filter((doc) => doc.ownerId === req.user.id);
    if (existing.length >= MAX_DOCS_PER_USER) {
      throw httpError(422, 'LIMIT_REACHED', `Limite de ${MAX_DOCS_PER_USER} documents atteinte pour ce compte.`);
    }
    const content = validateContent(body.content === undefined ? emptyDocument() : body.content);
    const title = cleanTitle(body.title ?? 'Document sans titre').slice(0, MAX_TITLE);
    // Un identifiant peut être proposé par le client (création hors ligne) : il reste
    // un UUID et ne peut jamais écraser le document d'un autre compte.
    let id = randomUUID();
    if (body.id !== undefined) {
      if (!UUID_RE.test(String(body.id))) throw httpError(422, 'VALIDATION_ERROR', 'Identifiant de document invalide.');
      const existing = await store.readJson(docPath(body.id), null);
      if (existing) {
        if (existing.ownerId !== req.user.id) throw httpError(409, 'ID_CONFLICT', 'Cet identifiant de document est déjà utilisé.');
        return res.status(409).json({ ok: false, code: 'ALREADY_EXISTS', message: 'Ce document existe déjà sur le serveur.', current: toClient(existing) });
      }
      id = String(body.id);
    }
    const now = new Date().toISOString();
    const doc = {
      id,
      ownerId: req.user.id,
      title,
      content,
      settings: readSettings(body.settings),
      version: 1,
      createdAt: now,
      updatedAt: now
    };
    await store.withLock(`doc:${doc.id}`, async () => {
      const existing = await store.readJson(docPath(doc.id), null);
      if (existing) {
        if (existing.ownerId !== req.user.id) throw httpError(409, 'ID_CONFLICT', 'Cet identifiant de document est déjà utilisé.');
        throw httpError(409, 'ALREADY_EXISTS', 'Ce document existe déjà sur le serveur.');
      }
      await store.writeJson(docPath(doc.id), doc);
    });
    res.status(201).json({ ok: true, document: toClient(doc) });
  });

  /* --------------------------- Lecture ----------------------------------- */
  router.get('/:id', async (req, res) => {
    const doc = await ownedDoc(req.params.id, req.user.id);
    res.json({ ok: true, document: toClient(doc) });
  });

  /* ------------------------- Enregistrement ------------------------------ */
  router.put('/:id', async (req, res) => {
    const id = req.params.id;
    const baseVersion = parseVersion(req.body?.baseVersion);
    if (!baseVersion) {
      throw httpError(422, 'VALIDATION_ERROR', 'Version de base manquante.', { errors: { baseVersion: 'baseVersion (entier) requis.' } });
    }
    if (req.body?.content !== undefined) validateContent(req.body.content);

    const outcome = await store.withLock(`doc:${id}`, async () => {
      const current = await ownedDoc(id, req.user.id);
      if (current.version !== baseVersion) {
        return { conflict: current };
      }
      const next = {
        ...current,
        title: req.body.title === undefined ? current.title : cleanTitle(req.body.title).slice(0, MAX_TITLE),
        content: req.body.content === undefined ? current.content : req.body.content,
        settings: req.body.settings === undefined ? current.settings : readSettings(req.body.settings),
        version: current.version + 1,
        updatedAt: new Date().toISOString()
      };
      await snapshotLocked(current);
      await store.writeJson(docPath(id), next);
      return { doc: next };
    });

    if (outcome.conflict) {
      const current = outcome.conflict;
      return res.status(409).json({
        ok: false,
        code: 'CONFLICT',
        message: 'Ce document a été modifié ailleurs depuis votre dernière synchronisation.',
        current: { ...toClient(current), summary: summaryOf(current) }
      });
    }
    res.json({ ok: true, document: toClient(outcome.doc) });
  });

  /* ------------------------- Suppression --------------------------------- */
  router.delete('/:id', async (req, res) => {
    const id = req.params.id;
    await store.withLock(`doc:${id}`, async () => {
      await ownedDoc(id, req.user.id);
      await store.remove(docPath(id));
      await store.removeDir(`versions/${id}`);
    });
    res.json({ ok: true });
  });

  /* --------------------------- Versions ---------------------------------- */
  router.get('/:id/versions', async (req, res) => {
    const doc = await ownedDoc(req.params.id, req.user.id);
    const files = await store.listDir(`versions/${doc.id}`);
    const versions = [];
    for (const file of files) {
      const match = /^v(\d+)\.meta\.json$/.exec(file);
      if (!match) continue;
      const meta = await store.readJson(`versions/${doc.id}/${file}`, null);
      if (meta) versions.push(meta);
    }
    versions.sort((a, b) => b.version - a.version);
    res.json({ ok: true, currentVersion: doc.version, maxVersions: MAX_VERSIONS, versions });
  });

  router.get('/:id/versions/:version', async (req, res) => {
    const doc = await ownedDoc(req.params.id, req.user.id);
    const version = parseVersion(req.params.version);
    if (!version) throw httpError(404, 'NOT_FOUND', 'Version introuvable.');
    const snapshot = await store.readJson(versionPath(doc.id, version), null);
    if (!snapshot) throw httpError(404, 'NOT_FOUND', 'Cette version n’est plus disponible dans l’historique.');
    res.json({ ok: true, version: snapshot, currentVersion: doc.version });
  });

  return router;
}

export const DOCUMENT_LIMITS = { MAX_VERSIONS, MAX_DOCS_PER_USER };
